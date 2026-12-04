// BFF: BYO ("bring your own") sandbox credentials.
//
//   POST   /api/session/credentials { clientId, clientSecret }
//          Verify the pasted creds (mint a token), SEAL them (AES-GCM) into the
//          HttpOnly session cookie, and return { connected, clientId }. The
//          clientSecret is consumed server-side and never echoed back.
//   DELETE /api/session/credentials
//          Clear the BYO cookie — the app falls back to static env creds when
//          configured, otherwise to the disconnected connect gate.
//
// The cookie is the ONLY session state (no server store), so any replica can
// serve the next request. The secret lives only inside the encrypted cookie
// blob, which the browser cannot read (HttpOnly) or decrypt.
import { NextResponse } from "next/server";
import { requireSameSite } from "@/server/access";
import { connect } from "@/server/auth";
import { errorReply, jsonBody } from "@/server/bff";
import { RefusedError } from "@/server/errors";
import { SESSION_COOKIE } from "@/server/session-context";

export const dynamic = "force-dynamic";

// The sealed cookie lives as long as the sandbox creds plausibly do (48h TTL).
// When the creds expire the next token mint fails and the UI re-prompts.
const SESSION_MAX_AGE = 48 * 60 * 60; // seconds

export async function POST(req: Request) {
  try {
    // Without this, another website could connect a visitor to its own tenant.
    requireSameSite(req);
    const body = await jsonBody(req);
    const clientId = String(body.clientId || "");
    const clientSecret = String(body.clientSecret || "");
    if (!clientId || !clientSecret) {
      throw new RefusedError(400, "Both clientId and clientSecret are required.");
    }
    const { sessionSeal } = await connect(clientId, clientSecret);
    // Return only the non-secret clientId for the connected-tenant banner.
    const res = NextResponse.json({ connected: true, clientId: clientId.trim() });
    res.cookies.set(SESSION_COOKIE, sessionSeal, {
      httpOnly: true,
      sameSite: "lax",
      secure: process.env.NODE_ENV === "production",
      // Host-only cookie (no Domain attribute); Path "/" so every /api/* call
      // sends it.
      path: "/",
      maxAge: SESSION_MAX_AGE,
    });
    return res;
  } catch (err) {
    return errorReply(err);
  }
}

export async function DELETE(req: Request) {
  try {
    requireSameSite(req);
  } catch (err) {
    return errorReply(err);
  }
  const res = NextResponse.json({ connected: false });
  // Expire the cookie. Next /api/session then reports static or disconnected.
  res.cookies.set(SESSION_COOKIE, "", {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: 0,
  });
  return res;
}
