// BFF: GET /api/cases/{id}/org-chart -> the recursive ownership tree.
// Staff get the full reply. The applicant who started the case gets applicant-view.ts.
import { requireCase } from "@/server/access";
import { applicantOrgChart } from "@/server/applicant-view";
import { handle, positiveId } from "@/server/bff";
import { kyc } from "@/server/kyc-client";

export const dynamic = "force-dynamic";

export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return handle(async () => {
    const caseId = positiveId(id);
    const caller = await requireCase(req, caseId);
    const reply = await kyc.getOrgChart(caseId);
    return caller === "staff" ? reply : applicantOrgChart(reply);
  });
}
