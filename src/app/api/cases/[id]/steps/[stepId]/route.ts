// BFF: POST /api/cases/{id}/steps/{stepId} { outcome } -> record what the reviewer
// decided about one step: "PASSED" or "FAILED". Staff only.
import { requireStaff } from "@/server/access";
import { handle, jsonBody, positiveId } from "@/server/bff";
import { RefusedError } from "@/server/errors";
import { kyc } from "@/server/kyc-client";
import { isStepOutcome } from "@/lib/case-review";

export const dynamic = "force-dynamic";

export async function POST(
  req: Request,
  { params }: { params: Promise<{ id: string; stepId: string }> },
) {
  const { id, stepId } = await params;
  return handle(async () => {
    await requireStaff(req);
    const [caseId, caseStepId] = [positiveId(id), positiveId(stepId)];
    const { outcome } = await jsonBody(req);
    if (!isStepOutcome(outcome)) {
      throw new RefusedError(400, "Choose an outcome for the step: passed or failed.");
    }
    return kyc.setStepOutcome(caseId, caseStepId, outcome);
  });
}
