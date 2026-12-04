// BFF: GET /api/cases/{id}/events?since=N — the browser's view of the webhook
// events received for a case (from the in-memory event store, NOT a sandbox
// call — this endpoint is local and cheap, so the client can follow it on a
// short interval without touching the sandbox).
//
// Returns { events, cursor, ready }: pass `cursor` back as `since` to read
// incrementally; `ready` flips true once a CaseReady event has arrived. In
// polling mode (no APP_PUBLIC_URL) this endpoint simply never has events and
// the client uses the direct status-poll path instead.
//
// The events include AML matches, so an applicant only gets `cursor` and `ready`.
import { requireCase } from "@/server/access";
import { handle, positiveId } from "@/server/bff";
import { eventsForCase, caseIsReady } from "@/server/event-store";

export const dynamic = "force-dynamic";

export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return handle(async () => {
    const caseId = positiveId(id);
    const caller = await requireCase(req, caseId);
    const since = Math.max(0, Math.trunc(Number(new URL(req.url).searchParams.get("since"))) || 0);
    const { events, cursor } = eventsForCase(caseId, since);
    return { events: caller === "staff" ? events : [], cursor, ready: caseIsReady(caseId) };
  });
}
