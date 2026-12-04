// BFF: POST /api/cases/{id}/documents/upload  (multipart/form-data)
// Uploads a COMPANY document (e.g. the board resolution) to the company case.
// The browser sends the REAL file as a multipart part; the BFF forwards the
// bytes upstream as multipart (the real API rejects JSON with HTTP 415).
//
// Surfaces prevalidationMessages from the upload response (empty == accepted).
//
// For staff, and the applicant who started the case.
import { requireCase } from "@/server/access";
import { uploadResult } from "@/server/applicant-view";
import { handle, positiveId, uploadForm } from "@/server/bff";
import { kyc } from "@/server/kyc-client";

export const dynamic = "force-dynamic";

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return handle(async () => {
    const caseId = positiveId(id);
    await requireCase(req, caseId);
    const { form, file, fileName } = await uploadForm(req);
    const uploaded = await kyc.uploadCompanyDocument(caseId, {
      name: String(form.get("name") || "Document"),
      fileCat: String(form.get("fileCat") || "Corporate"),
      file,
      fileName,
    });
    return uploadResult(uploaded);
  });
}
