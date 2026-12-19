/**
 * The one request error Sentry is not told about (see src/instrumentation.ts).
 *
 * React throws "Connection closed." when a Server Action request body ends
 * without the part that carries the action's arguments. It is thrown while
 * Next decodes the request, before any action code runs, so the app cannot
 * catch it; only a hand-built or truncated request produces it. Matched
 * narrowly: action routes only, and this exact message.
 */
export function isUndecodableActionRequest(
  error: unknown,
  context: { routeType?: string },
): boolean {
  return (
    context.routeType === "action" &&
    error instanceof Error &&
    error.message === "Connection closed."
  );
}
