// BFF: GET /api/cases/{id} -> view case (poll this for the live statusId).
// Staff get the full reply. The applicant who started the case gets applicant-view.ts.
import { requireCase } from "@/server/access";
import { applicantCase } from "@/server/applicant-view";
import { handle, positiveId } from "@/server/bff";
import { kyc } from "@/server/kyc-client";

export const dynamic = "force-dynamic";

export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return handle(async () => {
    const caseId = positiveId(id);
    const caller = await requireCase(req, caseId);
    const reply = await kyc.getCompany(caseId);
    return caller === "staff" ? reply : applicantCase(reply);
  });
}
