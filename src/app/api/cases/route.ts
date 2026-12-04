// BFF: POST /api/cases { rawname, iso, externalCode? } -> create the entity case.
// rawname must be exactly the name the search returned; externalCode (the
// registration number) is forwarded when present to sharpen registry matching.
// Open to applicants: they start here. The reply gives this browser access to its own
// case (see access.ts). In production, add your own sign-up and a limit on how many
// cases one applicant can start, because every case is created in your account.
import { caseCookie, requireSameSite, reviewAccess } from "@/server/access";
import { applicantCase } from "@/server/applicant-view";
import { handle, jsonBody } from "@/server/bff";
import { kyc } from "@/server/kyc-client";
import { sessionSecret } from "@/server/session-secret";
import { ensureSubscription } from "@/server/webhooks";

export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  let created: number | null = null;
  const reply = await handle(async () => {
    requireSameSite(req);
    // Both can fail, so ask before a case exists that nobody can continue.
    sessionSecret();
    const { allowed } = await reviewAccess(req);
    const { rawname, iso, externalCode } = await jsonBody(req);
    // WEBHOOK MODE: lazily make sure this tenant has a subscription pointing at
    // our callback BEFORE the case is created, so its CaseReady can't slip past
    // us. Idempotent (dedupes by URL) and failure-tolerant: if the subscription
    // can't be ensured (older sandbox, network), it returns false and the
    // journey completes on the polling safety net instead — never a hard error.
    await ensureSubscription();
    const detail = await kyc.createCompany(rawname, iso, externalCode);
    created = detail.caseDetail.details.common.caseCommonId;
    return allowed ? detail : applicantCase(detail);
  });
  if (created !== null) reply.headers.append("Set-Cookie", await caseCookie(created));
  return reply;
}
