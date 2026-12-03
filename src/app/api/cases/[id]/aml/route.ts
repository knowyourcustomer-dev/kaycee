// BFF: GET /api/cases/{id}/aml -> World-Check / LexisNexis arrays (read-only). Staff only.
import { requireStaff } from "@/server/access";
import { handle, positiveId } from "@/server/bff";
import { kyc } from "@/server/kyc-client";

export const dynamic = "force-dynamic";

export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return handle(async () => {
    await requireStaff(req);
    return kyc.getAmlChecks(positiveId(id));
  });
}
