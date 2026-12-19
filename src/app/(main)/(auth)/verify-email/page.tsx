import type { Metadata } from "next";
import Link from "next/link";
import { confirmEmailVerification } from "@/lib/actions/auth";

export const metadata: Metadata = {
  title: "Verify your email — LinkNest",
  robots: { index: false, follow: false },
};

/**
 * Where the verification email links to. Opening this page changes nothing:
 * mail scanners fetch every link in a message, so the account is activated
 * only by the button, which posts to a Server Action. A plain form, so it
 * works before (or without) JavaScript.
 */
export default async function VerifyEmailPage({
  searchParams,
}: {
  searchParams: Promise<{ token?: string; email?: string }>;
}) {
  const { token, email } = await searchParams;
  const complete = typeof token === "string" && token && typeof email === "string" && email;

  return (
    <main className="flex min-h-screen items-center justify-center px-6">
      <div className="w-full max-w-sm space-y-6 text-center">
        <h1 className="text-2xl font-bold tracking-tight">Verify your email</h1>
        {complete ? (
          <>
            <p className="text-sm text-gray-600">
              Press the button to finish setting up your LinkNest account for{" "}
              <span className="font-medium text-gray-900 break-all">{email}</span>.
            </p>
            <form action={confirmEmailVerification}>
              <input type="hidden" name="email" value={email} />
              <input type="hidden" name="token" value={token} />
              <button
                type="submit"
                className="w-full rounded-lg bg-gray-900 px-4 py-3 text-sm font-medium text-white transition-colors hover:bg-gray-800"
              >
                Verify email
              </button>
            </form>
            <p className="text-xs text-gray-500">
              Didn&apos;t sign up for LinkNest? Close this page and nothing will happen.
            </p>
          </>
        ) : (
          <>
            <p className="text-sm text-gray-600">
              This link is incomplete. Open it again from your email.
            </p>
            <Link
              href="/login"
              className="inline-block text-sm font-medium text-gray-500 hover:text-gray-700 transition-colors"
            >
              Back to sign in
            </Link>
          </>
        )}
      </div>
    </main>
  );
}
