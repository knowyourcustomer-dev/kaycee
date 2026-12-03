// BFF: POST /api/individuals/{id}/documents/upload  (multipart/form-data)
// Uploads an INDIVIDUAL document (e.g. a UBO's photo ID) to that individual's
// OWN case. {id} is the member's caseCommonId resolved via the members linkage
// (see src/lib/member-resolve.ts), NOT the org-chart display name.
//
// Surfaces prevalidationMessages from the upload response (empty == accepted).
//
// For staff, and the applicant who started the company case. The form says which
// company case that is, and the person has to be a member of it.
import { requireCase } from "@/server/access";
import { uploadResult } from "@/server/applicant-view";
import { handle, positiveId, uploadForm } from "@/server/bff";
import { RefusedError } from "@/server/errors";
import { individualMemberCases } from "@/lib/member-resolve";
import { kyc } from "@/server/kyc-client";

export const dynamic = "force-dynamic";

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return handle(async () => {
    const individualId = positiveId(id);
    const { form, file, fileName } = await uploadForm(req);
    const companyCaseId = positiveId(String(form.get("companyCaseId") ?? ""));
    await requireCase(req, companyCaseId);
    const people = individualMemberCases(await kyc.getMembers(companyCaseId));
    if (!people.some((p) => p.caseCommonId === individualId)) {
      throw new RefusedError(403, "This person is not part of this application.");
    }
    const uploaded = await kyc.uploadIndividualDocument(individualId, {
      name: String(form.get("name") || "Identity document"),
      fileCat: String(form.get("fileCat") || "photoid"),
      file,
      fileName,
    });
    return uploadResult(uploaded);
  });
}
