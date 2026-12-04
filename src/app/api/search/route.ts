// BFF: POST /api/search { query, iso } -> company search results.
import { requireSameSite } from "@/server/access";
import { handle, jsonBody } from "@/server/bff";
import { kyc } from "@/server/kyc-client";

export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  return handle(async () => {
    requireSameSite(req);
    const { query, iso } = await jsonBody(req);
    return kyc.searchCompanies(query, iso);
  });
}
