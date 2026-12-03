/**
 * access.ts: who may call which route. Every route in src/app/api starts with one
 * of these three checks, except the webhook callback, which has its own token.
 *
 *   requireSameSite   the request comes from this app's own pages
 *   requireStaff      and the caller is bank staff
 *   requireCase       and the caller is bank staff, or the applicant who started
 *                     this case in this browser
 *
 * tests/access.test.mjs lists every route with its check.
 */

import "server-only";
import { createHmac, randomBytes, timingSafeEqual } from "crypto";
import { getSessionInfo } from "./auth";
import { config } from "./config";
import { RefusedError } from "./errors";
import { sessionSecret } from "./session-secret.ts";
import { staffLogin } from "./staff-login";

/* ---- same site ---- */

/** True when `origin` is this app's own address. */
function isOwnOrigin(origin: string, request: Request): boolean {
  let host: string;
  try {
    host = new URL(origin).host;
  } catch {
    return false; // includes the literal "null" that a sandboxed page sends
  }
  // Behind a proxy that changes the Host header, X-Forwarded-Host has the address
  // the browser used. If yours sends neither, set APP_PUBLIC_URL. A web page cannot
  // set these headers on a request to another site.
  const own = [request.headers.get("host"), request.headers.get("x-forwarded-host")];
  if (config.appPublicUrl && URL.canParse(config.appPublicUrl)) own.push(new URL(config.appPublicUrl).host);
  return host !== "" && own.includes(host);
}

/**
 * Refuse a request that another website made in the user's browser. Browsers send
 * Origin with every POST and DELETE, so a change without one is refused too.
 */
export function requireSameSite(request: Request): void {
  const reading = request.method === "GET";
  const origin = request.headers.get("origin");
  const site = request.headers.get("sec-fetch-site");
  const originOk = origin === null ? reading : isOwnOrigin(origin, request);
  // "none" is an address the user typed or bookmarked.
  const siteOk = site === null || site === "same-origin" || (reading && site === "none");
  if (!originOk || !siteOk) {
    throw new RefusedError(403, "This request did not come from this app's own pages, so it was refused.");
  }
}

/* ---- staff ---- */

/** Whether the caller may review cases, for the screen. The routes check again. */
export async function reviewAccess(request: Request): Promise<{ allowed: boolean; sandboxOnly: boolean; reason: string | null }> {
  if (staffLogin !== null) {
    const id: unknown = (await staffLogin(request))?.id;
    const allowed = typeof id === "string" && id.trim() !== "";
    return { allowed, sandboxOnly: false, reason: allowed ? null : "Sign in as a member of staff to review cases." };
  }
  // SANDBOX ONLY. No login is needed, because the cases are test data. This comes
  // from the server's own configuration and never from the request.
  if (config.isSandbox) return { allowed: true, sandboxOnly: true, reason: null };
  return {
    allowed: false,
    sandboxOnly: false,
    reason:
      "Reviewing and closing cases is switched off. This app has no staff login yet, and it is not set to the sandbox " +
      "address. See src/server/staff-login.ts.",
  };
}

export async function requireStaff(request: Request): Promise<void> {
  requireSameSite(request);
  const { allowed, reason } = await reviewAccess(request);
  if (!allowed) throw new RefusedError(403, reason ?? "");
}

/* ---- the applicant's own case ---- */

// Creating a case gives that browser a signed, HttpOnly cookie for it. It is not a
// login. It stops one applicant from reading or changing another one's case by
// changing the number in the address. It works only with the API address and the API
// credentials the case was started with: the same number can be another company's case
// in another account. When your applicants sign in, check your own
// record of who owns the case instead.

const CASE_COOKIE_HOURS = 48;

// Without SESSION_SECRET the key is random and lasts until the app restarts. On
// globalThis, because Next can load this file once per route.
const shared = globalThis as unknown as { __kayceeCaseKey?: string };
const caseKey = () => sessionSecret() ?? (shared.__kayceeCaseKey ??= randomBytes(32).toString("hex"));

async function sign(caseId: number, expires: string): Promise<string> {
  const { baseUrl, tenantId } = await getSessionInfo();
  const signed = JSON.stringify(["kaycee-case-v1", caseId, expires, baseUrl, tenantId]);
  return createHmac("sha256", caseKey()).update(signed).digest("hex");
}

/** The Set-Cookie header that lets this browser continue with a case it created. */
export async function caseCookie(caseId: number, now: number = Date.now()): Promise<string> {
  const expires = String(now + CASE_COOKIE_HOURS * 3_600_000);
  const secure = process.env.NODE_ENV === "production" ? "; Secure" : "";
  return (
    `kaycee_case_${caseId}=${expires}.${await sign(caseId, expires)}; Path=/api; HttpOnly; SameSite=Strict; ` +
    `Max-Age=${CASE_COOKIE_HOURS * 3600}${secure}`
  );
}

async function startedHere(request: Request, caseId: number): Promise<boolean> {
  const name = `kaycee_case_${caseId}=`;
  const pair = (request.headers.get("cookie") ?? "").split(/;\s*/).find((c) => c.startsWith(name));
  const [expires, signature] = pair?.slice(name.length).split(".") ?? [];
  if (!expires || !signature) return false;
  const given = Buffer.from(signature);
  const expected = Buffer.from(await sign(caseId, expires));
  return given.length === expected.length && timingSafeEqual(given, expected) && Number(expires) > Date.now();
}

/** Staff see everything the API returns. Applicants see the parts in applicant-view.ts. */
export async function requireCase(request: Request, caseId: number): Promise<"staff" | "applicant"> {
  requireSameSite(request);
  if ((await reviewAccess(request)).allowed) return "staff";
  if (await startedHere(request, caseId)) return "applicant";
  throw new RefusedError(403, "This application was not started in this browser, or it was started too long ago.");
}
