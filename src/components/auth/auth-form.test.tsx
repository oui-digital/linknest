// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next-auth/react", () => ({ signIn: vi.fn() }));
vi.mock("@sentry/nextjs", () => ({ captureException: vi.fn() }));
vi.mock("@/lib/actions/auth", () => ({
  sendMagicLink: vi.fn(),
  loginWithPassword: vi.fn(),
  registerWithPassword: vi.fn(),
}));

import { loginWithPassword, registerWithPassword, sendMagicLink } from "@/lib/actions/auth";
import { AuthForm } from "./auth-form";

const turnstileOff = { enabled: false, siteKey: null };

afterEach(cleanup);
beforeEach(() => {
  vi.mocked(sendMagicLink).mockReset();
  vi.mocked(loginWithPassword).mockReset();
  vi.mocked(registerWithPassword).mockReset();
});

function type(label: string, value: string) {
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
}

async function submit(button: string) {
  await act(async () => {
    screen.getByRole("button", { name: button }).closest("form")!.requestSubmit();
  });
}

function valueOf(label: string) {
  return (screen.getByLabelText(label) as HTMLInputElement).value;
}

// React resets a form after its action runs. When the action answers with an
// error the form stays on screen, and the visitor had to type everything
// again to retry.
describe("auth forms keep what was typed when the submit fails", () => {
  it("magic link: keeps the email", async () => {
    vi.mocked(sendMagicLink).mockResolvedValue({ error: "Too many attempts. Please try again later." });
    render(<AuthForm mode="signup" turnstile={turnstileOff} />);

    type("Email", "someone@example.com");
    await submit("Send magic link");

    expect(await screen.findByText("Too many attempts. Please try again later.")).toBeTruthy();
    expect(valueOf("Email")).toBe("someone@example.com");
    expect(vi.mocked(sendMagicLink).mock.calls[0]![1].get("email")).toBe("someone@example.com");
  });

  it("magic link: keeps the email after a network failure too", async () => {
    vi.mocked(sendMagicLink).mockRejectedValue(new TypeError("Failed to fetch"));
    render(<AuthForm mode="login" turnstile={turnstileOff} />);

    type("Email", "someone@example.com");
    await submit("Send magic link");

    expect(await screen.findByText(/couldn't reach LinkNest/)).toBeTruthy();
    expect(valueOf("Email")).toBe("someone@example.com");
  });

  it("password login: keeps the email, clears the password", async () => {
    vi.mocked(loginWithPassword).mockResolvedValue({ error: "Invalid email or password." });
    render(<AuthForm mode="login" turnstile={turnstileOff} />);
    fireEvent.click(screen.getByRole("button", { name: "Use password instead" }));

    type("Email", "someone@example.com");
    type("Password", "wrong-password");
    await submit("Sign in");

    expect(await screen.findByText("Invalid email or password.")).toBeTruthy();
    expect(valueOf("Email")).toBe("someone@example.com");
    expect(valueOf("Password")).toBe("");
  });

  it("password signup: keeps name and email, clears the password", async () => {
    vi.mocked(registerWithPassword).mockResolvedValue({ error: "Please use a permanent email address." });
    render(<AuthForm mode="signup" turnstile={turnstileOff} />);
    fireEvent.click(screen.getByRole("button", { name: "Use password instead" }));

    type("Name", "Someone");
    type("Email", "someone@example.com");
    type("Password", "a-long-password");
    await submit("Create account");

    expect(await screen.findByText("Please use a permanent email address.")).toBeTruthy();
    expect(valueOf("Name")).toBe("Someone");
    expect(valueOf("Email")).toBe("someone@example.com");
    expect(valueOf("Password")).toBe("");
    const sent = vi.mocked(registerWithPassword).mock.calls[0]![1];
    expect([sent.get("name"), sent.get("email"), sent.get("password")]).toEqual([
      "Someone",
      "someone@example.com",
      "a-long-password",
    ]);
  });
});
