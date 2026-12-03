/**
 * bff.ts — shared helpers for the route handlers (the backend-for-frontend).
 *
 * The BFF is intentionally THIN. Its only jobs: hold the secret (via auth.ts),
 * call the typed client, and translate errors into clean JSON for the browser.
 * A bank replaces this layer with their own API gateway; it is a pattern, not a
 * framework.
 */

import "server-only";
import { NextResponse } from "next/server";
import { KycApiError } from "./kyc-client";
import { NotConnectedError } from "./auth";
import { RefusedError } from "./errors";
import { WeakSecretError } from "./session-secret.ts";
import { apiErrorMessage } from "@/lib/api-error";

/** The {id} in the address, or a refusal. The API is not called with anything else. */
export function positiveId(value: string): number {
  const id = /^[1-9]\d*$/.test(value) ? Number(value) : NaN;
  if (!Number.isSafeInteger(id)) throw new RefusedError(400, "The number in the address must be a positive whole number.");
  return id;
}

/** The JSON object in the request body, or a refusal. */
export async function jsonBody(request: Request): Promise<Record<string, any>> {
  const body = await request.json().catch(() => null);
  if (typeof body !== "object" || body === null) throw new RefusedError(400, "The request must contain a JSON object.");
  return body;
}

/** The form of a document upload, with its file, or a refusal. */
export async function uploadForm(request: Request): Promise<{ form: FormData; file: Blob; fileName: string }> {
  const form = await request.formData().catch(() => null);
  const file = form?.get("file");
  if (!form || !(file instanceof Blob)) throw new RefusedError(400, "No file was provided in the upload.");
  return { form, file, fileName: String(form.get("fileName") || (file instanceof File ? file.name : "upload.bin")) };
}

/** Wrap a handler so errors become structured JSON, not stack traces. */
export async function handle<T>(fn: () => Promise<T>): Promise<NextResponse> {
  try {
    return NextResponse.json(await fn());
  } catch (err) {
    return errorReply(err);
  }
}

/** The JSON for one error. `detail` is always a sentence that is safe to show. */
export function errorReply(err: unknown): NextResponse {
  // No usable credentials (or they expired): surface 401 so the UI shows the
  // connect screen. There is NO auto-provisioned fallback tenant.
  if (err instanceof NotConnectedError) {
    return NextResponse.json({ error: "not_connected", detail: err.message }, { status: 401 });
  }
  if (err instanceof WeakSecretError) {
    console.error(`[bff] ${err.message}`);
    return NextResponse.json({ error: "weak_secret", detail: err.message }, { status: 500 });
  }
  if (err instanceof RefusedError) {
    return NextResponse.json({ error: "refused", detail: err.message }, { status: err.status });
  }
  if (err instanceof KycApiError) {
    return NextResponse.json(
      { error: "KYC API error", status: err.status, detail: apiErrorMessage(err.status, err.body) },
      { status: err.status },
    );
  }
  // The text of an unexpected error can contain part of a reply, so it is not shown.
  console.error("[bff] unexpected error:", err instanceof Error ? err.name : typeof err);
  return NextResponse.json(
    { error: "BFF error", detail: "This app could not complete the request. Check what was saved, then try again." },
    { status: 500 },
  );
}
