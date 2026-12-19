import * as Sentry from "@sentry/nextjs";
import { isUndecodableActionRequest } from "@/lib/request-errors";

/**
 * Server + edge Sentry bootstrap.
 *
 * Next.js calls register() once per runtime at startup. Without this file the
 * sentry.server.config / sentry.edge.config modules are never imported, so
 * Sentry.init() never runs and every captureException() is a no-op — which is
 * the state this project was in.
 */
export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    await import("../sentry.server.config");
  }

  if (process.env.NEXT_RUNTIME === "edge") {
    await import("../sentry.edge.config");
  }
}

/**
 * Required for Next.js to report errors thrown inside Server Components,
 * route handlers and server actions. Error boundaries alone do not cover these.
 *
 * One error is dropped: React's "Connection closed." while decoding a Server
 * Action request whose body never carried the arguments part. That happens
 * before any action code runs, so nothing in the app can catch or fix it; it
 * means a hand-built or truncated request, and the request still fails with a
 * 500. Every other action error, and this message anywhere else, is reported.
 */
export const onRequestError: typeof Sentry.captureRequestError = (error, request, context) => {
  if (isUndecodableActionRequest(error, context)) return;
  return Sentry.captureRequestError(error, request, context);
};
