/**
 * auth.ts — the token broker. Lives ONLY on the server.
 *
 * TWO credential sources, in strict precedence order, resolved per request:
 *
 *   1. BYO (bring your own): the tester pasted THEIR sandbox clientId/secret on
 *      the connect screen; they are sealed (AES-256-GCM) into the HttpOnly
 *      session cookie (session-context.ts / session-seal.ts). When present, the
 *      sample flow runs against the TESTER'S tenant — the same cases they see in
 *      the API and the Workspace Console.
 *   2. STATIC: long-lived creds from SANDBOX_CLIENT_ID / SANDBOX_CLIENT_SECRET —
 *      the deployment owner's OWN credentials in the environment (e.g. the
 *      live-env instance, or a self-hosted clone). No provisioning.
 *
 * With NEITHER, the session is DISCONNECTED: every API-touching call throws
 * NotConnectedError and the UI shows the connect screen. There is NO
 * auto-provisioning fallback — users obtain credentials through the
 * developer-portal access request (https://knowyourcustomer.com/developers/access/)
 * and paste them into the app (or set them in the env for a private deployment).
 *
 * The client secret NEVER leaves this process in plaintext. The browser talks
 * to our own route handlers (the BFF); the BFF attaches the bearer token here.
 * For BYO the secret lives only inside the ENCRYPTED cookie blob, which the
 * browser cannot read (HttpOnly) or decrypt.
 *
 * A token is reused until shortly before it expires, because the API limits how
 * many tokens you may request in a minute. It is kept in the memory of this
 * process only. It is found by the client ID and the secret together, so a
 * visitor with a wrong secret never gets the token of somebody else.
 */

import "server-only";
import { createHash } from "node:crypto";
import { TOO_MANY_REQUESTS } from "@/lib/api-error";
import { config, hasStaticCredentials } from "./config";
import { currentSessionCredentials } from "./session-context";
import { RefusedError, unreadableReply } from "./errors";
import { sealCredentials, type SessionCredentials } from "./session-seal";

/** Thrown when there are no usable credentials for this request. */
export class NotConnectedError extends Error {
  constructor(message = "Not connected. Paste fresh sandbox credentials.") {
    super(message);
    this.name = "NotConnectedError";
  }
}

interface Token {
  accessToken: string;
  /** Epoch ms from which the token is not used any more. */
  refreshAt: number;
}

/** A token, or the request for it that is still running. */
interface CachedToken {
  request: Promise<Token | null>;
  token: Token | null;
}

const MAX_TOKENS = 500;

// On globalThis, because the server can load this file more than once.
const tokens: Map<string, CachedToken> = ((globalThis as any).__kayceeTokens ??= new Map());

/** A hash, so that the secret itself is not kept. */
function cacheKey(creds: SessionCredentials): string {
  return createHash("sha256")
    .update(JSON.stringify([config.tokenUrl, creds.scope, creds.clientId, creds.clientSecret]))
    .digest("hex");
}

/**
 * The token for these credentials, or null when they are refused. Requests at the
 * same moment share one request to the token service. A failure is not kept.
 */
async function tokenFor(creds: SessionCredentials): Promise<Token | null> {
  const key = cacheKey(creds);
  const cached = tokens.get(key);
  if (cached && (!cached.token || Date.now() < cached.token.refreshAt)) return cached.request;

  const entry: CachedToken = { request: mintTokenRaw(creds), token: null };
  tokens.delete(key);
  tokens.set(key, entry);
  // The oldest one makes room.
  if (tokens.size > MAX_TOKENS) tokens.delete(tokens.keys().next().value as string);
  try {
    entry.token = await entry.request;
  } finally {
    if (!entry.token && tokens.get(key) === entry) tokens.delete(key);
  }
  return entry.token;
}

/** Low-level token exchange. Returns null on auth failure (401/403/410). */
async function mintTokenRaw(creds: {
  clientId: string;
  clientSecret: string;
  scope: string;
}): Promise<Token | null> {
  const requestedAt = Date.now();
  const body = new URLSearchParams({
    grant_type: "client_credentials",
    client_id: creds.clientId,
    client_secret: creds.clientSecret,
    scope: creds.scope,
  });
  const res = await fetch(config.tokenUrl, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body,
    cache: "no-store",
    // Other requests can be waiting for this one, so it must end.
    signal: AbortSignal.timeout(30_000),
  });
  if (res.status === 429) throw new RefusedError(429, TOO_MANY_REQUESTS);
  if (res.status === 401 || res.status === 403 || res.status === 410) {
    return null;
  }
  if (!res.ok) {
    throw new RefusedError(
      502,
      res.status >= 500
        ? `The KYC token service could not answer (HTTP ${res.status}). Try again in a moment.`
        : `The KYC token service refused the request (HTTP ${res.status}). Check the client ID, the secret and the scope.`,
    );
  }
  const data = await res.json().catch(() => null);
  if (typeof data?.access_token !== "string") throw unreadableReply();
  const expiresIn = Number(data.expires_in) || 600;
  // Stop a minute before it expires, so that a call never uses a token that has ended.
  const refreshAt = requestedAt + (expiresIn - Math.min(60, expiresIn / 2)) * 1000;
  return { accessToken: data.access_token, refreshAt };
}

/* -------------------------------------------------------------------------
 * BYO connect flow
 * ------------------------------------------------------------------------- */

/**
 * Verify a pasted credential pair by minting a token; on success seal it into a
 * session-cookie value and return it. Throws NotConnectedError if the creds are
 * rejected (401/410) so the connect screen can show a clean message. The secret
 * is consumed here and sealed — it is never returned to the browser in the
 * clear.
 */
export async function connect(
  clientId: string,
  clientSecret: string,
): Promise<{ sessionSeal: string }> {
  const creds: SessionCredentials = {
    clientId: clientId.trim(),
    clientSecret: clientSecret.trim(),
    scope: config.scope,
  };
  // Ask the token service itself, not the cache.
  tokens.delete(cacheKey(creds));
  const token = await tokenFor(creds);
  if (!token) {
    throw new NotConnectedError(
      "Those credentials were rejected (401/410). Check the clientId/secret from the dev portal — sandbox credentials expire after 48h.",
    );
  }
  return { sessionSeal: sealCredentials(creds) };
}

/* -------------------------------------------------------------------------
 * Per-request bearer token
 * ------------------------------------------------------------------------- */

/**
 * The credentials for THIS request, and what to say when they are refused.
 *
 *   - BYO session present  -> the pasted credentials in the sealed cookie. When
 *     they are refused, the tester re-connects with fresh ones.
 *   - STATIC creds         -> the deployment's own, from the environment.
 *   - Neither              -> throw NotConnectedError. NEVER provision.
 */
async function currentCredentials(): Promise<{ creds: SessionCredentials; refused: () => Error }> {
  const byo = await currentSessionCredentials();
  if (byo) {
    return {
      creds: byo,
      refused: () =>
        new NotConnectedError(
          "Your sandbox credentials are no longer valid (they may have expired after 48h). Paste fresh credentials from the dev portal.",
        ),
    };
  }
  if (!hasStaticCredentials()) {
    throw new NotConnectedError(
      "Not connected. Request sandbox access at https://knowyourcustomer.com/developers/access/ and paste your client ID and secret to start.",
    );
  }
  return {
    creds: {
      clientId: config.clientId as string,
      clientSecret: config.clientSecret as string,
      scope: config.scope,
    },
    refused: () =>
      new RefusedError(
        500,
        "Token request failed: the configured credentials were rejected (401/410). " +
          "Check SANDBOX_CLIENT_ID / SANDBOX_CLIENT_SECRET.",
      ),
  };
}

/**
 * fetch() from the KYC API, with the token of this request.
 *
 * A token can stop working before it expires. The API then answers 401 and does
 * nothing, so the request is sent once more with a new token. No other answer or
 * failure repeats a request: the API may already have made the change.
 */
export async function fetchWithToken(
  url: string,
  init: RequestInit & { headers: Record<string, string> },
): Promise<Response> {
  const { creds, refused } = await currentCredentials();
  const send = async (): Promise<[Token, Response]> => {
    const token = await tokenFor(creds);
    if (!token) throw refused();
    const headers = { ...init.headers, Authorization: `Bearer ${token.accessToken}` };
    return [token, await fetch(url, { ...init, headers, cache: "no-store" })];
  };
  const [used, res] = await send();
  if (res.status !== 401) return res;
  // Another request may have replaced the token already.
  const key = cacheKey(creds);
  if (tokens.get(key)?.token === used) tokens.delete(key);
  // Do not wait for this: Next.js keeps a copy of the reply to a GET, and then it never ends.
  void res.body?.cancel().catch(() => {});
  return (await send())[1];
}

/** Surface non-secret session info for the UI status banner / connect gate. */
export async function getSessionInfo() {
  const byo = await currentSessionCredentials();
  if (byo) {
    return {
      // clientId is not a secret; showing it lets the tester confirm WHICH
      // tenant they are connected as, without exposing the secret.
      tenantId: byo.clientId,
      expiresAt: null,
      baseUrl: config.baseUrl,
      mode: "byo" as const,
    };
  }
  if (hasStaticCredentials()) {
    return {
      tenantId: config.clientId,
      expiresAt: null,
      baseUrl: config.baseUrl,
      mode: "static" as const,
    };
  }
  // No credentials anywhere: the UI gates the journey behind the connect
  // screen. This function MUST NOT throw pre-connect — GET /api/session uses it
  // to render the gate itself.
  return {
    tenantId: null,
    expiresAt: null,
    baseUrl: config.baseUrl,
    mode: "disconnected" as const,
  };
}
