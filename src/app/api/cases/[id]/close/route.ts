// BFF: POST /api/cases/{id}/close -> close the case; returns it with the decision
// the API worked out from the steps. Staff only: an applicant must never be able to
// close their own case.
//
// The steps are read again here, so the case is never closed unreviewed, whatever
// the screen showed. Production checks this too. The sandbox does not.
import { requireStaff } from "@/server/access";
import { handle, positiveId } from "@/server/bff";
import { RefusedError } from "@/server/errors";
import { kyc } from "@/server/kyc-client";
import { whyNotClosable } from "@/lib/case-review";

export const dynamic = "force-dynamic";

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return handle(async () => {
    await requireStaff(req);
    const caseId = positiveId(id);
    const [detail, groups] = await Promise.all([kyc.getCompany(caseId), kyc.getCaseSteps(caseId)]);
    const reason = whyNotClosable(detail.caseDetail.details.common, groups);
    if (reason) throw new RefusedError(409, reason);
    return kyc.closeCase(caseId);
  });
}
