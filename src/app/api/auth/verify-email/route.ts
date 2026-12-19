import { NextRequest, NextResponse } from "next/server";

/**
 * Verification emails sent before /verify-email existed link here. A GET
 * must never activate anything — mail scanners and link previewers fetch it
 * — so this only forwards the link, query and all, to the page whose button
 * does the activation (confirmEmailVerification in src/lib/actions/auth.ts).
 */
export function GET(req: NextRequest) {
  const url = req.nextUrl.clone();
  url.pathname = "/verify-email";
  return NextResponse.redirect(url, 303);
}
