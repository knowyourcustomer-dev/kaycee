/**
 * session-secret.ts: reads SESSION_SECRET, and refuses a value that others can guess.
 * Whoever knows it can make the cookies and the webhook token that this app trusts.
 *
 * No other imports, so the tests can load it directly.
 */

const MIN_LENGTH = 32;

/** Values that were published with this app, so everyone knows them. */
const PUBLISHED = ["change-me-32-plus-random-chars", "dev-only-insecure-session-secret-change-me"];

export class WeakSecretError extends Error {
  constructor() {
    super(
      `SESSION_SECRET is an example value or is shorter than ${MIN_LENGTH} characters, so this app does not use it. ` +
        "Set a long random value: .env.example has a command that makes one.",
    );
    this.name = "WeakSecretError";
  }
}

/** The secret, or null when it is not set. Throws when it is set to a weak value. */
export function sessionSecret(): string | null {
  const secret = process.env.SESSION_SECRET?.trim();
  if (!secret) return null;
  if (secret.length < MIN_LENGTH || PUBLISHED.includes(secret)) throw new WeakSecretError();
  return secret;
}
