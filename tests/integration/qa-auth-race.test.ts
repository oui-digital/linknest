import { afterAll, beforeEach, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import bcrypt from "bcryptjs";
import { NextRequest } from "next/server";

const control = vi.hoisted(() => ({
  afterLookup: undefined as (() => Promise<void>) | undefined,
  beforeActivationLock: undefined as (() => Promise<void>) | undefined,
  closeDb: undefined as (() => Promise<void>) | undefined,
}));

// Exercise the real registration action and adapter against disposable
// Postgres. Only request context, email delivery and the scheduling point
// inside password hashing are controlled; authentication data is not mocked.
vi.mock("@/lib/db", async () => {
  const { createTestDb, warmPool } = await import("./helpers");
  const { db, pool } = createTestDb();
  await warmPool(pool);
  control.closeDb = () => pool.end();
  return { db };
});
vi.mock("next/headers", () => ({
  headers: async () => new Headers({ "x-real-ip": "198.51.100.10" }),
}));
vi.mock("@/lib/auth", () => ({ signIn: vi.fn() }));
vi.mock("@/lib/email", () => ({
  sendExistingAccountNotice: vi.fn(),
  sendVerificationEmail: vi.fn(),
}));
// The verify route passes no hooks; inject the test-only one that runs just
// before activation takes the user row lock. Everything else is the real code.
vi.mock("@/lib/signup-admission", async () => {
  const actual = await vi.importActual<typeof import("@/lib/signup-admission")>(
    "@/lib/signup-admission",
  );
  return {
    ...actual,
    activateVerifiedEmail: (...[db, input]: Parameters<typeof actual.activateVerifiedEmail>) =>
      actual.activateVerifiedEmail(db, input, {
        beforeLock: async () => control.beforeActivationLock?.(),
      }),
  };
});
vi.mock("bcryptjs", async () => {
  const actual = await vi.importActual<typeof import("bcryptjs")>("bcryptjs");
  return {
    ...actual,
    default: {
      ...actual.default,
      hash: async (password: string, rounds: number) => {
        await control.afterLookup?.();
        return actual.default.hash(password, rounds);
      },
    },
  };
});

import { db } from "@/lib/db";
import { accounts, users, verificationTokens } from "@/lib/db/schema";
import {
  confirmEmailVerification,
  loginWithPassword,
  registerWithPassword,
  sendMagicLink,
} from "@/lib/actions/auth";
import { signIn } from "@/lib/auth";
import { createAuthAdapter } from "@/lib/auth-adapter";
import { generateVerificationToken } from "@/lib/tokens";
import { sendVerificationEmail } from "@/lib/email";
import { GET as verifyEmail } from "@/app/api/auth/verify-email/route";
import { seedUser, truncateAll } from "./helpers";

/**
 * Press the "Verify email" button: run the Server Action and return the URL
 * it redirects to. redirect() throws; its digest carries the target.
 */
async function pressVerify(email: string, token: string): Promise<string> {
  const form = new FormData();
  form.set("email", email);
  form.set("token", token);
  try {
    await confirmEmailVerification(form);
  } catch (error) {
    const digest = (error as { digest?: unknown }).digest;
    if (typeof digest === "string" && digest.startsWith("NEXT_REDIRECT")) {
      return digest.split(";")[2]!;
    }
    throw error;
  }
  throw new Error("confirmEmailVerification returned without redirecting");
}

beforeEach(async () => {
  control.afterLookup = undefined;
  control.beforeActivationLock = undefined;
  await truncateAll(db);
});
afterAll(async () => { await control.closeDb?.(); });

it("registration cannot install a password after a concurrent magic-link activation", async () => {
  const user = await seedUser(db, {
    email: "qa-owner@example.test",
    emailCanonical: "qa-owner@example.test",
    password: "unverified-placeholder",
  });
  const adapter = createAuthAdapter(db);

  // Registration has already observed emailVerified=null when hashing starts.
  // The actual mailbox owner activates via magic link before registration saves.
  control.afterLookup = async () => {
    await adapter.updateUser({ id: user.id, emailVerified: new Date() });
  };

  const form = new FormData();
  form.set("email", user.email);
  form.set("name", "QA pending registration");
  form.set("password", "qa-stranger-chosen-password");
  await registerWithPassword({}, form);

  const [saved] = await db.select().from(users).where(eq(users.id, user.id));
  expect(saved.emailVerified).not.toBeNull();
  const strangerPasswordWorks = saved.password
    ? await bcrypt.compare("qa-stranger-chosen-password", saved.password)
    : false;
  expect(strangerPasswordWorks).toBe(false);
});

it("a validated verification link cannot activate credentials replaced before activation", async () => {
  const user = await seedUser(db, {
    email: "qa-verification-owner@example.test",
    emailCanonical: "qa-verification-owner@example.test",
    password: await bcrypt.hash("qa-owner-original-password", 12),
  });
  const originalToken = await generateVerificationToken(user.email);

  // The owner has clicked their real link. A registration commits a
  // replacement password/token before the route acquires its user lock to
  // mark the account verified. Neither validation nor writes are mocked.
  control.beforeActivationLock = async () => {
    const form = new FormData();
    form.set("email", user.email);
    form.set("name", "QA concurrent registration");
    form.set("password", "qa-unverified-replacement-password");
    await registerWithPassword({}, form);
  };

  const location = await pressVerify(user.email, originalToken.token);

  // The registration spent the owner's token, so the old link activates nothing.
  expect(location).toContain("error=expired-token");

  const [saved] = await db.select().from(users).where(eq(users.id, user.id));
  const replacementActivated = Boolean(saved.emailVerified && saved.password)
    && await bcrypt.compare("qa-unverified-replacement-password", saved.password!);
  expect(replacementActivated).toBe(false);
});

// ─── Accounts established through OAuth ─────────────────────────────────────
// Auth.js creates Google and GitHub users with email_verified NULL, so
// "unverified" alone does not mean "nobody owns this row yet".

async function seedGoogleUser(email: string) {
  const user = await seedUser(db, {
    email,
    emailCanonical: email,
    name: "Real Owner",
    signupMethod: "google",
  });
  await db.insert(accounts).values({
    userId: user.id,
    type: "oidc",
    provider: "google",
    providerAccountId: `google-${user.id}`,
  });
  return user;
}

it("password signup leaves an account established through OAuth untouched", async () => {
  vi.mocked(sendVerificationEmail).mockClear();
  const owner = await seedGoogleUser("qa-google-owner@example.test");

  const form = new FormData();
  form.set("email", owner.email);
  form.set("name", "QA stranger-chosen name");
  form.set("password", "qa-stranger-chosen-password");
  const response = await registerWithPassword({}, form);

  // Answered like any other already-registered address: no error, no email.
  expect(response.error).toBeUndefined();
  expect(response.success).toBeTruthy();

  const [saved] = await db.select().from(users).where(eq(users.id, owner.id));
  expect(saved.name).toBe("Real Owner");
  expect(saved.password).toBeNull();
  expect(saved.emailVerified).toBeNull();

  // No link exists that could arm a password on this account.
  expect(sendVerificationEmail).not.toHaveBeenCalled();
  const tokens = await db
    .select()
    .from(verificationTokens)
    .where(eq(verificationTokens.identifier, owner.email));
  expect(tokens).toHaveLength(0);
});

it("registration backs off when OAuth links the account while the password is hashing", async () => {
  vi.mocked(sendVerificationEmail).mockClear();
  // createUser has committed for a Google sign-up; linkAccount has not run yet.
  const user = await seedUser(db, {
    email: "qa-linking-owner@example.test",
    emailCanonical: "qa-linking-owner@example.test",
    name: "Real Owner",
  });
  const adapter = createAuthAdapter(db);

  // Registration has already seen an unestablished row when hashing starts.
  control.afterLookup = async () => {
    await adapter.linkAccount({
      userId: user.id,
      type: "oidc",
      provider: "google",
      providerAccountId: "google-qa-linking",
    });
  };

  const form = new FormData();
  form.set("email", user.email);
  form.set("name", "QA stranger-chosen name");
  form.set("password", "qa-stranger-chosen-password");
  await registerWithPassword({}, form);

  const [saved] = await db.select().from(users).where(eq(users.id, user.id));
  expect(saved.name).toBe("Real Owner");
  expect(saved.password).toBeNull();
  expect(sendVerificationEmail).not.toHaveBeenCalled();
});

it("linking a first OAuth account discards a password nobody verified", async () => {
  // A password signup landed between createUser and linkAccount.
  const user = await seedUser(db, {
    email: "qa-pending-then-linked@example.test",
    emailCanonical: "qa-pending-then-linked@example.test",
    password: await bcrypt.hash("qa-stranger-chosen-password", 12),
  });
  const pending = await generateVerificationToken(user.email);
  const adapter = createAuthAdapter(db);

  await adapter.linkAccount({
    userId: user.id,
    type: "oidc",
    provider: "google",
    providerAccountId: "google-qa-pending",
  });

  // The stale verify link still marks the address verified, but there is no
  // password left for it to arm.
  await pressVerify(user.email, pending.token);

  const [saved] = await db.select().from(users).where(eq(users.id, user.id));
  expect(saved.password).toBeNull();
});

// ─── Opening a verification link changes nothing ────────────────────────────
// Mail scanners and link previewers fetch every URL in a message. Only the
// button on /verify-email activates an account.

it("opening a verification link (old or new URL) leaves the account unverified", async () => {
  const user = await seedUser(db, {
    email: "qa-scanned-link@example.test",
    emailCanonical: "qa-scanned-link@example.test",
    password: await bcrypt.hash("qa-pending-password", 12),
  });
  const { token } = await generateVerificationToken(user.email);
  const query = new URLSearchParams({ token, email: user.email });

  // Links in emails sent before the change point at the API route: it only
  // forwards to the page, keeping the query.
  const res = await verifyEmail(new NextRequest(`http://localhost/api/auth/verify-email?${query}`));
  expect(res.status).toBe(303);
  const forwarded = new URL(res.headers.get("location")!);
  expect(forwarded.pathname).toBe("/verify-email");
  expect(forwarded.searchParams.get("token")).toBe(token);
  expect(forwarded.searchParams.get("email")).toBe(user.email);

  // The page itself renders a form and does not touch the database.
  const { default: VerifyEmailPage } = await import("@/app/(main)/(auth)/verify-email/page");
  await VerifyEmailPage({ searchParams: Promise.resolve({ token, email: user.email }) });

  const [saved] = await db.select().from(users).where(eq(users.id, user.id));
  expect(saved.emailVerified).toBeNull();
  const tokens = await db
    .select()
    .from(verificationTokens)
    .where(eq(verificationTokens.identifier, user.email));
  expect(tokens).toHaveLength(1);

  // The button activates it, once.
  expect(await pressVerify(user.email, token)).toBe("/login?verified=true");
  expect(await pressVerify(user.email, token)).toContain("error=expired-token");
  const [verified] = await db.select().from(users).where(eq(users.id, user.id));
  expect(verified.emailVerified).not.toBeNull();
});

it("a stranger's pending password does not survive the owner signing in by magic link", async () => {
  vi.mocked(sendVerificationEmail).mockClear();

  // A stranger registers a password for an address that has no account yet.
  const form = new FormData();
  form.set("email", "qa-new-mailbox@example.test");
  form.set("name", "QA stranger");
  form.set("password", "qa-stranger-chosen-password");
  await registerWithPassword({}, form);
  const [pending] = await db
    .select()
    .from(users)
    .where(eq(users.email, "qa-new-mailbox@example.test"));
  expect(pending.password).not.toBeNull();

  // The owner's mail scanner opens the verification link. Nothing happens.
  const { to, token } = vi.mocked(sendVerificationEmail).mock.calls[0]![0];
  const query = new URLSearchParams({ token, email: to });
  await verifyEmail(new NextRequest(`http://localhost/api/auth/verify-email?${query}`));

  // The owner later signs in with a magic link, which activates the row and
  // discards the password nobody verified.
  await createAuthAdapter(db).updateUser({ id: pending.id, emailVerified: new Date() });

  const [saved] = await db.select().from(users).where(eq(users.id, pending.id));
  expect(saved.emailVerified).not.toBeNull();
  expect(saved.password).toBeNull();
});

it("the button refuses a malformed token without touching the database", async () => {
  const user = await seedUser(db, { email: "qa-malformed@example.test" });
  expect(await pressVerify(user.email, "not-a-token")).toBe("/login?error=invalid-token");
  const [saved] = await db.select().from(users).where(eq(users.id, user.id));
  expect(saved.emailVerified).toBeNull();
});

// ─── Malformed Server Action calls ──────────────────────────────────────────
// Actions are public endpoints. A hand-built request can call one with any
// arguments: `[{}]` reaches the action as formData === undefined, `[{}, {}]`
// as a plain object. Each must refuse cleanly, before touching anything.

it("every signup action refuses a call without form data, writing nothing", async () => {
  vi.mocked(signIn).mockClear();
  vi.mocked(sendVerificationEmail).mockClear();
  const malformed = [undefined, {}, "email=a@example.test", null] as unknown as FormData[];

  for (const formData of malformed) {
    for (const [name, action] of [
      ["registerWithPassword", registerWithPassword],
      ["loginWithPassword", loginWithPassword],
      ["sendMagicLink", sendMagicLink],
    ] as const) {
      const result = await action({}, formData);
      expect(result.error, `${name}(${String(formData)})`).toMatch(/Invalid request/);
      expect(result.success, name).toBeUndefined();
    }
    expect(await pressVerifyWith(formData)).toBe("/login?error=invalid-token");
  }

  expect(signIn).not.toHaveBeenCalled();
  expect(sendVerificationEmail).not.toHaveBeenCalled();
  expect(await db.select().from(users)).toHaveLength(0);
});

async function pressVerifyWith(formData: FormData): Promise<string> {
  try {
    await confirmEmailVerification(formData);
  } catch (error) {
    const digest = (error as { digest?: unknown }).digest;
    if (typeof digest === "string" && digest.startsWith("NEXT_REDIRECT")) {
      return digest.split(";")[2]!;
    }
    throw error;
  }
  throw new Error("confirmEmailVerification returned without redirecting");
}
