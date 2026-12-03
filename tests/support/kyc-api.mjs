// A stand-in for the KYC API, for these tests only. Build against the real sandbox.
// It answers every address in place of the network, so a test can never reach a real
// API, and it has the published rules for closing a case
// (https://knowyourcustomer.com/developers/guide/#close-a-case), in two modes:
//   production  refuses what production refuses, and updates `complete`
//   sandbox     accepts more, and keeps `complete` at a fixed figure

export const CASE = 42;
export const PERSON_CASE = 77;

export const kycApi = {
  /** Every request that reached the API, as "METHOD url". */
  requests: [],
  /** The changes to steps and to the case, as [path, body]. */
  changes: [],
  /** How often a token was requested. */
  get tokenRequests() {
    return this.requests.filter((r) => r.endsWith("/connect/token")).length;
  },
  /** Every token stops working, before it expires. */
  revokeTokens() {
    this.tokens.clear();
  },
  reset(mode = "sandbox") {
    globalThis.__kayceeTokens?.clear(); // the app's own tokens
    Object.assign(this, {
      tokens: new Map(), tokenSeconds: 600, accepts: () => true,
      mode, requests: [], changes: [], statusId: 3, status: "Open", caseDecision: null, nextDecision: "Accepted",
      fixedComplete: 14, omitComplete: false, refusal: null, worldChecks: [], group: "Identity",
      /** (method, path) => [status, body] replaces the answer. `after` still makes the change. */
      fault: null, after: false,
      steps: [
        { caseStepId: 1, name: "Company Identity", status: "NOTREVIEWED" },
        { caseStepId: 2, name: "Director", status: "NOTREVIEWED" },
        { caseStepId: 3, name: "Anti-money laundering", status: "PASSED" },
        { caseStepId: 4, name: "Auditor", status: "NOTREVIEWED", isDeactivated: true },
        { caseStepId: 5, name: "Match", status: "NOTREVIEWED", isExcluded: true },
      ],
    });
  },
};
kycApi.reset();

function complete() {
  if (kycApi.mode === "sandbox") return kycApi.fixedComplete;
  const counted = kycApi.steps.filter((s) => !s.isDeactivated && !s.isExcluded);
  return Math.round((counted.filter((s) => s.status !== "NOTREVIEWED").length * 100) / counted.length);
}

function detail() {
  const { statusId, status, caseDecision } = kycApi;
  const common = { caseCommonId: CASE, statusId, statusName: "Ready", status, caseDecision, riskRating: "SECRET-RISK" };
  if (!kycApi.omitComplete) common.complete = complete();
  return { caseDetail: { details: { common, caseAmlSummary: "SECRET-AML" } } };
}

export const refuse = (description) => [400, { success: false, apiErrors: [{ code: "", description }] }];
const person = { role: "Director", shares: 60, effectivePercentage: 60, isUnresolvedAML: "SECRET-AML", caseStepId: 2 };

let issued = 0;
function answer(method, path, body) {
  const route = `${method} ${path}`;
  if (path === "/connect/token") {
    const form = new URLSearchParams(body);
    if (!kycApi.accepts(form.get("client_id"), form.get("client_secret"))) return [401, {}];
    const access_token = `token-${++issued}`;
    kycApi.tokens.set(access_token, Date.now() + kycApi.tokenSeconds * 1000);
    return [200, { access_token, expires_in: kycApi.tokenSeconds }];
  }
  if (route === "GET /v2/Version") return [200, "v2"];
  if (route === "POST /v2/Companies/search") return [200, { companySearch: { results: [{ rawname: "TEST COMPANY LIMITED", externalCode: "1" }] } }];
  if (route === "POST /v2/Companies" || route === `GET /v2/Companies/${CASE}`) return [200, detail()];
  if (route === `GET /v2/CaseSteps/${CASE}`) return [200, [{ group: kycApi.group, steps: kycApi.steps }]];
  if (route === `GET /v2/Companies/${CASE}/amlchecks`) return [200, { worldChecks: kycApi.worldChecks, lexisNexisChecks: [] }];
  if (route === `GET /v2/Companies/${CASE}/documents`) return [200, { documents: [] }];
  if (route === `GET /v2/Companies/${CASE}/org-chart`) {
    return [200, { name: "TEST COMPANY LIMITED", role: null, shares: null, effectivePercentage: null, officers: [{ name: "Ada Person", ...person }], shareholders: null, others: [] }];
  }
  if (route === `GET /v2/Companies/${CASE}/members`) {
    const member = { firstName: "Ada", lastName: "Person", caseCommonId: PERSON_CASE, amlStatus: "SECRET-AML" };
    return [200, { controllingEntitiesAndIndividuals: [{ role: "Director", memberType: "Individual", caseStepId: 2, member }], ultimateBeneficialOwners: null }];
  }
  if (method === "POST" && path.startsWith(`/v2/CaseStepNotes/${CASE}/`)) return [200, { id: 5, username: "SECRET-USER", note: body.note }];
  if (method === "POST" && path.endsWith("/documents/upload")) return [200, { caseDocumentId: 9, caseStepId: 1, link: "SECRET-LINK", prevalidationMessages: [] }];
  const step = path.match(/^\/v2\/CaseSteps\/42\/status\/(\d+)$/);
  if (method === "PATCH" && step) {
    const found = kycApi.steps.find((s) => s.caseStepId === Number(step[1]));
    found.status = body.status;
    return [200, found];
  }
  if (method === "PATCH" && path === `/v2/Companies/${CASE}/status`) {
    if (kycApi.refusal) return kycApi.refusal;
    if (kycApi.mode === "production") {
      if (!["closed", "open"].includes(body.status.toLowerCase())) return refuse("Invalid Case Status. Allowed statuses: Open, Closed");
      if (kycApi.status !== "Open" || complete() !== 100) return refuse("Only Open and 100% Completed cases can be closed");
    }
    kycApi.status = "Closed";
    kycApi.caseDecision = kycApi.nextDecision;
    return [200, detail()];
  }
  return [404, {}];
}

/** Takes the place of fetch() for every address outside this process. */
export async function kycFetch(url, init = {}) {
  const { pathname } = new URL(url);
  const method = init.method ?? "GET";
  const isToken = pathname === "/connect/token";
  const body = isToken ? init.body : typeof init.body === "string" && init.body.startsWith("{") ? JSON.parse(init.body) : null;
  kycApi.requests.push(`${method} ${url}`);
  const token = new Headers(init.headers).get("authorization")?.replace("Bearer ", "");
  if (!isToken && !(kycApi.tokens.get(token) > Date.now())) return Response.json({}, { status: 401 });
  if (method === "PATCH") kycApi.changes.push([pathname, body]);
  const fault = kycApi.fault?.(method, pathname);
  if (fault && kycApi.after) answer(method, pathname, body);
  if (fault instanceof Error) throw fault;
  // No answer, until the app stops waiting.
  if (fault === "silence") return new Promise((_, reject) => init.signal?.addEventListener("abort", () => reject(init.signal.reason)));
  if (pathname.endsWith("/report") && !fault) return new Response("%PDF-1.4 test", { headers: { "Content-Type": "application/pdf" } });
  const [status, reply] = fault ?? answer(method, pathname, body);
  return new Response(typeof reply === "string" && (fault || !reply.startsWith("v2")) ? reply : JSON.stringify(reply), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}
