/**
 * api-error.ts: turns a refusal from the KYC API into a sentence for the screen.
 *
 * The API explains most refusals in `apiErrors[0].description`. A failed field
 * check uses `errors.<Field>[0]` instead. Anything that is not the API's own
 * JSON (a gateway page, a proxy page) is never shown.
 */

const MAX_LENGTH = 300;

/** For HTTP 429. It says nothing about the credentials, because they are not the cause. */
export const TOO_MANY_REQUESTS =
  "This app sent more requests than the KYC API allows in a minute. Wait a minute, then try again.";

function text(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const t = value.trim();
  if (!t || /[<>]/.test(t)) return null;
  return t.length > MAX_LENGTH ? `${t.slice(0, MAX_LENGTH - 3)}...` : t;
}

export function apiErrorMessage(status: number, body: string): string {
  const fallback =
    status >= 500
      ? `The KYC API could not answer (HTTP ${status}). Try again in a moment.`
      : `The KYC API refused the request (HTTP ${status}).`;
  if (status >= 500) return fallback;
  // The sandbox also answers 429 when an account has too many cases, or has used its requests for
  // the day. Waiting a minute does not help then, so show what the API says.
  if (status === 429 && !/SANDBOX_CASE_LIMIT|daily request quota/.test(body)) return TOO_MANY_REQUESTS;
  let data: any;
  try {
    data = JSON.parse(body);
  } catch {
    return fallback;
  }
  // Some refusals are a plain JSON string.
  if (typeof data === "string") return text(data) ?? fallback;
  const field = data?.errors && typeof data.errors === "object" ? Object.values(data.errors)[0] : null;
  const message =
    text(data?.apiErrors?.[0]?.description) ??
    text(Array.isArray(field) ? field[0] : field) ??
    text(data?.message) ??
    text(data?.detail) ??
    text(data?.title);
  if (!message) return fallback;
  // The API gives no cause here. These are the two that its guide lists.
  if (message.startsWith("Case status could not be updated")) {
    return (
      `${message.replace(/\.$/, "")}. The status may have changed less than a minute ago: wait a minute ` +
      `and try again. If it is refused again, a closing check on your account did not pass.`
    );
  }
  return message;
}
