import { describe, expect, it, vi } from "vitest";
import { redirect } from "next/navigation";

vi.mock("@sentry/nextjs", () => ({ captureException: vi.fn() }));

import * as Sentry from "@sentry/nextjs";
import { REQUEST_FAILED_ERROR, withRequestErrors } from "./request-errors";

const form = new FormData();

describe("withRequestErrors", () => {
  it("passes the action's own result through", async () => {
    const action = withRequestErrors(async () => ({ success: "Check your email." }));
    expect(await action({}, form)).toEqual({ success: "Check your email." });
  });

  // What Chrome reports when the request never gets a response.
  it("turns a network failure into an inline error and reports it", async () => {
    const failure = new TypeError("Failed to fetch");
    const action = withRequestErrors(async () => {
      throw failure;
    });
    expect(await action({}, form)).toEqual({ error: REQUEST_FAILED_ERROR });
    expect(Sentry.captureException).toHaveBeenCalledWith(failure);
  });

  it("drops an earlier success so the form shows the error", async () => {
    const action = withRequestErrors(async () => {
      throw new Error("An error occurred in the Server Components render.");
    });
    expect(await action({ success: "earlier" }, form)).toEqual({ error: REQUEST_FAILED_ERROR });
  });

  // Password login redirects on success, and the client receives that
  // redirect as a rejection. Swallowing it would strand the user on /login.
  it("rethrows Next's redirect untouched", async () => {
    let redirectError: unknown;
    try {
      redirect("/dashboard");
    } catch (error) {
      redirectError = error;
    }
    vi.mocked(Sentry.captureException).mockClear();
    const action = withRequestErrors(async () => {
      throw redirectError;
    });
    await expect(action({}, form)).rejects.toBe(redirectError);
    expect(Sentry.captureException).not.toHaveBeenCalled();
  });
});
