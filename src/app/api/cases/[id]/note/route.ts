// BFF: POST /api/cases/{id}/note { note } -> attach the customer questionnaire
// to the case record as a step note. The note is attached to the case's first
// available step (the client doesn't need to know step ids); it then shows in
// the audit trail and the close report. For staff, and the applicant who started the case.
import { requireCase } from "@/server/access";
import { handle, jsonBody, positiveId } from "@/server/bff";
import { RefusedError } from "@/server/errors";
import { kyc } from "@/server/kyc-client";

export const dynamic = "force-dynamic";

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return handle(async () => {
    const caseId = positiveId(id);
    await requireCase(req, caseId);
    const { note } = await jsonBody(req);
    if (typeof note !== "string" || !note.trim()) throw new RefusedError(400, "The note is empty.");
    // Resolve a step to hang the note on: first step of the first group.
    const groups = await kyc.getCaseSteps(caseId);
    const stepId = groups.flatMap((g) => g.steps)[0]?.caseStepId;
    if (!stepId) {
      throw new RefusedError(409, "No case step available to attach the questionnaire note to yet.");
    }
    // The API also returns who wrote the note: the API user. The applicant does not need it.
    await kyc.addCaseNote(caseId, stepId, note);
    return { success: true };
  });
}
