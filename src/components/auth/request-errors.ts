import { unstable_rethrow } from "next/navigation";
import * as Sentry from "@sentry/nextjs";

/** The state shape every auth form action returns (AuthState). */
type FormState = { error?: string; success?: string };
type FormAction = (state: FormState, formData: FormData) => Promise<FormState>;

export const REQUEST_FAILED_ERROR =
  "We couldn't reach LinkNest. Check your connection and try again.";

/**
 * Keep a failed request inside the form. A Server Action call rejects when
 * the network drops ("Failed to fetch") or the server answers with a 500, and
 * an uncaught rejection from useActionState replaces the whole page with the
 * error screen. Next's own control flow also arrives as a rejection — a
 * redirect from the action (password login on success) is one — so those are
 * rethrown untouched.
 */
export function withRequestErrors(action: FormAction): FormAction {
  return async (state, formData) => {
    try {
      return await action(state, formData);
    } catch (error) {
      unstable_rethrow(error);
      Sentry.captureException(error);
      return { error: REQUEST_FAILED_ERROR };
    }
  };
}
