// Who may call which route. An applicant must never be able to review or close
// their own case, or see another applicant's case.

import { before, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { ownStaffLogin, routes, SANDBOX, startApp } from "./support/app-routes.mjs";
import { readFileSync } from "node:fs";
import { computeCallbackToken } from "../src/server/callback-token.ts";
import { recordEvent, resetEventStore } from "../src/server/event-store.ts";
import { CASE, PERSON_CASE, kycApi, kycFetch } from "./support/kyc-api.mjs";

const PRODUCTION = "https://api.production.test";
const upload = (extra = {}) => () => {
  const form = new FormData();
  form.set("file", new Blob(["%PDF-"]), "id.pdf");
  for (const [k, v] of Object.entries(extra)) form.set(k, v);
  return form;
};

// Every route: who may use it, and the body of a request that works.
//   staff  bank staff
//   case   bank staff, and the applicant who started the case
//   open   anyone, from the app's own pages
//   token  the sender of webhooks, checked by the webhook's own token
const ACCESS = {
  "POST /api/cases/[id]/close": ["staff"],
  "POST /api/cases/[id]/steps/[stepId]": ["staff", { outcome: "PASSED" }],
  "GET /api/cases/[id]/steps": ["staff"],
  "GET /api/cases/[id]/aml": ["staff"],
  "GET /api/cases/[id]/documents": ["staff"],
  "GET /api/cases/[id]/report": ["staff"],
  "GET /api/cases/[id]": ["case"],
  "GET /api/cases/[id]/members": ["case"],
  "GET /api/cases/[id]/org-chart": ["case"],
  "GET /api/cases/[id]/events": ["case"],
  "POST /api/cases/[id]/note": ["case", { note: "Source of funds: sales" }],
  "POST /api/cases/[id]/documents/upload": ["case", upload()],
  "POST /api/individuals/[id]/documents/upload": ["case", upload({ companyCaseId: String(CASE) })],
  "POST /api/cases": ["open", { rawname: "TEST COMPANY LIMITED", iso: "GB" }],
  "POST /api/search": ["open", { query: "test", iso: "GB" }],
  "GET /api/session": ["open"],
  "POST /api/session/credentials": ["open", { clientId: "a", clientSecret: "b" }],
  "DELETE /api/session/credentials": ["open"],
  "POST /api/webhooks/callback": ["token"],
};
const list = Object.entries(ACCESS).map(([key, [who, body]]) => {
  const [method, pattern] = key.split(" ");
  return { key, method, pattern, who, body, person: pattern.startsWith("/api/individuals") };
});
const staffRoutes = list.filter((r) => r.who === "staff");
const caseRoutes = list.filter((r) => r.who === "case");
const path = (r, id = r.person ? PERSON_CASE : CASE, stepId = 1) =>
  r.pattern.replace("[id]", id).replace("[stepId]", stepId);
const send = (app, r, headers, url = path(r)) =>
  app(r.method, url, typeof r.body === "function" ? r.body() : r.body, headers);
/** Open steps make the API refuse a close, so pass them first. */
const passAll = () => kycApi.steps.forEach((s) => (s.status = "PASSED"));

let sandbox, production;
before(async () => {
  globalThis.fetch = kycFetch;
  console.error = () => {};
  sandbox = await startApp();
  production = await startApp({ address: PRODUCTION });
});
beforeEach(() => {
  kycApi.reset();
  resetEventStore();
});

/** The cookie a browser has after it started a case. */
async function applicant(app) {
  const { cookies } = await app("POST", "/api/cases", ACCESS["POST /api/cases"][1]);
  kycApi.requests = [];
  return { cookie: cookies.map((c) => c.split(";")[0]).join("; ") };
}

test("every route is in the list above", () => {
  assert.deepEqual(routes, Object.keys(ACCESS).sort());
});

test("outside the sandbox, a visitor without a session gets nothing about a case and changes nothing", async () => {
  for (const r of [...staffRoutes, ...caseRoutes]) {
    const { status, body } = await send(production, r);
    assert.equal(status, 403, r.key);
    assert.equal(body.error, "refused", r.key);
  }
  assert.deepEqual(kycApi.requests, [], "nothing reached the API");
});

test("outside the sandbox, applicants can finish their own application, and not review it", async () => {
  const me = await applicant(production);
  for (const r of staffRoutes) assert.equal((await send(production, r, me)).status, 403, r.key);
  assert.deepEqual(kycApi.requests, []);
  for (const r of caseRoutes) assert.equal((await send(production, r, me)).status, 200, r.key);
});

test("an applicant cannot reach another case, or a person from another case", async () => {
  const me = await applicant(production);
  for (const r of caseRoutes.filter((r) => !r.person)) {
    assert.equal((await send(production, r, me, path(r, CASE + 1))).status, 403, r.key);
  }
  assert.deepEqual(kycApi.requests, []);
  const person = caseRoutes.find((r) => r.person);
  assert.equal((await send(production, person, me, path(person, PERSON_CASE + 1))).status, 403);
  assert.ok(!kycApi.requests.some((r) => r.startsWith("POST") && r.includes("/Individuals/")));
});

test("an applicant cookie works only with the API credentials and the address the case was started with", async () => {
  const connect = async (clientId) => {
    const { cookies } = await production("POST", "/api/session/credentials", { clientId, clientSecret: "b" });
    return cookies[0].split(";")[0];
  };
  const start = async (session) => {
    const { cookies } = await production("POST", "/api/cases", ACCESS["POST /api/cases"][1], session ? { cookie: session } : {});
    return cookies[0].split(";")[0];
  };
  const [a, b] = [await connect("tenant-a"), await connect("tenant-b")];
  // Connecting again with the same credentials keeps the application open.
  const again = await connect("tenant-a");
  const own = { a: await start(a), b: await start(b), none: await start(null) };
  for (const [started, session, status] of [
    ["a", a, 200], ["a", again, 200], ["a", b, 403], ["a", null, 403],
    ["b", b, 200], ["b", a, 403], ["b", null, 403],
    ["none", null, 200], ["none", a, 403],
  ]) {
    const cookie = [own[started], session].filter(Boolean).join("; ");
    for (const r of caseRoutes) {
      kycApi.requests = [];
      assert.equal((await send(production, r, { cookie })).status, status, `${r.key}, started with ${started}`);
      if (status === 403) assert.deepEqual(kycApi.requests, []);
    }
  }
  const elsewhere = await startApp({ address: "https://api.other.test" });
  assert.equal((await elsewhere("GET", `/api/cases/${CASE}`, undefined, { cookie: own.none })).status, 403);
});

test("src/server/staff-login.ts does not accept a visitor without a session", async () => {
  const login = await ownStaffLogin();
  // null is the sample as it is published. Your own login has to say no here.
  if (login !== null) assert.ok(!(await login(new Request("http://app.test/api/session")))?.id);
});

test("when the staff login fails, no case is started", async () => {
  const app = await startApp({ address: PRODUCTION, staffLogin: async () => { throw new Error("SECRET"); } });
  const { status, cookies } = await app("POST", "/api/cases", ACCESS["POST /api/cases"][1]);
  assert.equal(status, 500);
  assert.deepEqual(cookies, []);
  assert.deepEqual(kycApi.requests, []);
});

test("a changed or expired applicant cookie is refused", async () => {
  const { cookie } = await applicant(production);
  const [name, value] = cookie.split("=");
  const [expires, signature] = value.split(".");
  const other = signature[0] === "0" ? "1" : "0";
  const read = (id, header) => production("GET", `/api/cases/${id}`, undefined, { cookie: header });
  for (const bad of [
    `${name}=${expires}.${other}${signature.slice(1)}`,
    `${name}=${Number(expires) + 1}.${signature}`,
    `${name}=${expires}.`, `${name}=${expires}`, `${name}=`, `${name}=.`,
  ]) {
    assert.equal((await read(CASE, bad)).status, 403, bad);
  }
  assert.equal((await read(CASE + 1, `kaycee_case_${CASE + 1}=${value}`)).status, 403, "moved to another case");
  const now = Date.now;
  Date.now = () => now() + 49 * 3_600_000;
  try {
    assert.equal((await read(CASE, cookie)).status, 403, "49 hours later");
  } finally {
    Date.now = now;
  }
  assert.equal((await read(CASE, cookie)).status, 200);
});

const starting = ["POST", "/api/cases", ACCESS["POST /api/cases"][1]];
/** Run with SESSION_SECRET set to `value` (null leaves it unset), and without a random key from before. */
async function withSecret(value, run) {
  const before = process.env.SESSION_SECRET;
  value === null ? delete process.env.SESSION_SECRET : (process.env.SESSION_SECRET = value);
  delete globalThis.__kayceeCaseKey;
  try {
    return await run();
  } finally {
    before === undefined ? delete process.env.SESSION_SECRET : (process.env.SESSION_SECRET = before);
  }
}

test("the applicant cookie cannot be read by a script or sent by another site", async () => {
  for (const c of (await production(...starting)).cookies) {
    assert.match(c, /; HttpOnly(;|$)/);
    assert.match(c, /; SameSite=Strict(;|$)/);
  }
});

test("without SESSION_SECRET, the key of the applicant cookie is new after every start", async () => {
  const now = Date.now;
  Date.now = () => 1_800_000_000_000; // the same time, so only the key can differ
  try {
    const start = () => withSecret(null, async () => (await production(...starting)).cookies[0]);
    const first = await start();
    assert.notEqual(await start(), first);
    const cookie = first.split(";")[0];
    const read = () => production("GET", `/api/cases/${CASE}`, undefined, { cookie });
    assert.equal(await withSecret(null, async () => (await read()).status), 403, "a cookie from before the restart");
    // With a secret, it is the same after a restart.
    const secret = "0123456789abcdef".repeat(4);
    const signed = () => withSecret(secret, async () => (await production(...starting)).cookies[0]);
    assert.equal(await signed(), await signed());
    assert.notEqual(await withSecret(secret.toUpperCase(), async () => (await production(...starting)).cookies[0]), await signed());
  } finally {
    Date.now = now;
  }
});

test("an example or short SESSION_SECRET is refused before anything is sent to the API", async () => {
  const published = ["change-me-32-plus-random-chars", "dev-only-insecure-session-secret-change-me"];
  for (const weak of [...published, ` ${published[1]} `, "x", "a".repeat(31), `${"a".repeat(31)}   `]) {
    await withSecret(weak, async () => {
      const { status, body, cookies } = await production(...starting);
      assert.equal(status, 500, weak);
      assert.match(body.detail, /SESSION_SECRET/);
      assert.ok(!body.detail.includes(weak.trim()) || weak === "x", "the value is not shown");
      assert.deepEqual(cookies, []);
      const me = { cookie: `kaycee_case_${CASE}=${Date.now() + 1e6}.${"0".repeat(64)}` };
      assert.equal((await production("GET", `/api/cases/${CASE}`, undefined, me)).status, 500);
      const connecting = await production("POST", "/api/session/credentials", { clientId: "a", clientSecret: "b" });
      assert.equal(connecting.status, 500);
      assert.deepEqual(connecting.cookies, []);
      assert.throws(() => computeCallbackToken(), /SESSION_SECRET/);
      assert.deepEqual(kycApi.requests.filter((r) => /Companies|CaseSteps/.test(r)), []);
    });
  }
  for (const empty of [null, "", " ", "a".repeat(32)]) {
    assert.equal(await withSecret(empty, async () => (await production(...starting)).status), 200, String(empty));
  }
});

test("the example settings do not contain a secret", () => {
  const example = readFileSync(new URL("../.env.example", import.meta.url), "utf8");
  assert.match(example, /^SESSION_SECRET=$/m);
  assert.doesNotMatch(example, /SESSION_SECRET=[^\s]/);
});

test("an applicant gets only the result of a note or an upload", async () => {
  const me = await applicant(production);
  const reply = (key) => send(production, list.find((r) => r.key === key), me).then((r) => r.body);
  assert.deepEqual(await reply("POST /api/cases/[id]/note"), { success: true });
  for (const key of ["POST /api/cases/[id]/documents/upload", "POST /api/individuals/[id]/documents/upload"]) {
    assert.deepEqual(await reply(key), { caseDocumentId: 9, prevalidationMessages: [] });
  }
});

test("an applicant does not see the risk rating, the decision, AML results or webhook events", async () => {
  kycApi.caseDecision = "SECRET-DECISION";
  recordEvent({ eventType: "AmlMatch", body: { caseCommonId: CASE, message: "SECRET-EVENT" } });
  const created = await production("POST", "/api/cases", ACCESS["POST /api/cases"][1]);
  const me = { cookie: created.cookies[0].split(";")[0] };
  const replies = [created];
  for (const r of caseRoutes.filter((r) => r.method === "GET")) replies.push(await send(production, r, me));
  for (const { status, body } of replies) {
    assert.equal(status, 200);
    assert.doesNotMatch(JSON.stringify(body), /SECRET/);
  }
  // Staff do see them, so the check above has something to find.
  for (const p of ["", "/org-chart", "/members", "/events"]) {
    assert.match(JSON.stringify((await sandbox("GET", `/api/cases/${CASE}${p}`)).body), /SECRET/, p);
  }
});

test("without a staff login, only the sandbox's exact address allows a review", async () => {
  const addresses = [
    null, "", " ", "sandbox", "api.knowyourcustomer.dev",
    "https://api.knowyourcustomer.com",
    "http://api.knowyourcustomer.dev",
    "https://api.knowyourcustomer.dev:8443",
    "https://api.knowyourcustomer.dev.example.com",
    "https://api.knowyourcustomer.dev@example.com",
    "https://example.com/api.knowyourcustomer.dev",
    "https://example.com#api.knowyourcustomer.dev",
    "https://example.com/?https://api.knowyourcustomer.dev",
    "https://xapi.knowyourcustomer.dev",
    "https://api-knowyourcustomer.dev",
    "https://knowyourcustomer.dev",
    "https://api.knowyourcustomer.dev.",
  ];
  for (const address of addresses) {
    const app = await startApp({ address });
    for (const r of staffRoutes) assert.equal((await send(app, r)).status, 403, `${r.key} with the address ${address}`);
  }
  assert.deepEqual(kycApi.requests, []);
});

test("nothing in the request can make another API look like the sandbox", async () => {
  for (const headers of [
    { host: "api.knowyourcustomer.dev", origin: "https://api.knowyourcustomer.dev" },
    { "x-forwarded-host": "api.knowyourcustomer.dev" },
    { cookie: "staff=1; kaycee_case_42=1.1" },
    { authorization: "Bearer staff" },
  ]) {
    assert.equal((await production("POST", `/api/cases/${CASE}/close`, undefined, headers)).status, 403, JSON.stringify(headers));
  }
  assert.deepEqual(kycApi.requests, []);
});

test("the sandbox demo works without a login, and is marked as sandbox only", async () => {
  for (const address of [SANDBOX, `${SANDBOX}/`]) {
    const app = await startApp({ address });
    kycApi.reset();
    for (const r of list.filter((r) => r.who !== "token" && !r.key.endsWith("/close"))) {
      assert.equal((await send(app, r)).status, 200, r.key);
    }
    passAll();
    assert.equal((await app("POST", `/api/cases/${CASE}/close`)).status, 200);
    assert.deepEqual((await app("GET", "/api/session")).body.review, { allowed: true, sandboxOnly: true, reason: null });
  }
  const { review } = (await production("GET", "/api/session")).body;
  assert.equal(review.allowed, false);
  assert.match(review.reason, /switched off.*staff-login\.ts/);
});

test("your staff login decides, in production and in the sandbox", async () => {
  const staffLogin = async (request) => (request.headers.get("cookie") === "bank=reviewer" ? { id: "reviewer" } : null);
  for (const address of [PRODUCTION, SANDBOX]) {
    kycApi.reset();
    const app = await startApp({ address, staffLogin });
    const me = await applicant(app);
    for (const r of staffRoutes) {
      assert.equal((await send(app, r)).status, 403, r.key);
      assert.equal((await send(app, r, me)).status, 403, r.key);
    }
    assert.deepEqual(kycApi.requests, []);
    passAll();
    for (const r of staffRoutes) assert.equal((await send(app, r, { cookie: "bank=reviewer" })).status, 200, r.key);
  }
});

test("a staff login that fails or returns nothing is not a login", async () => {
  for (const result of [undefined, false, null, "", 0, true, "reviewer", {}, [], { id: undefined }, { id: null }, { id: "" }, { id: " " }, { id: 0 }, { id: 7 }, { id: true }, { id: {} }]) {
    const app = await startApp({ address: PRODUCTION, staffLogin: async () => result });
    for (const r of staffRoutes) assert.equal((await send(app, r)).status, 403, `${r.key} ${JSON.stringify(result)}`);
  }
  const broken = await startApp({ address: PRODUCTION, staffLogin: async () => { throw new Error("SECRET"); } });
  for (const r of staffRoutes) {
    const { status, body } = await send(broken, r);
    assert.equal(status, 500, r.key);
    assert.doesNotMatch(JSON.stringify(body), /SECRET/);
  }
  assert.deepEqual(kycApi.requests, []);
});

test("requests from other sites are refused, in the sandbox too", async () => {
  const signedIn = await startApp({ address: PRODUCTION, staffLogin: async () => ({ id: "reviewer" }) });
  const foreign = [{ origin: "https://evil.example" }, { "sec-fetch-site": "cross-site" }, { "sec-fetch-site": "same-site" }];
  const changing = [
    ...foreign,
    { origin: "http://app.test.evil.example" },
    { origin: "http://app.test:8080" },
    { origin: "null" },
    { origin: null },
    { "sec-fetch-site": "none" },
  ];
  passAll();
  for (const app of [sandbox, signedIn]) {
    for (const r of list.filter((r) => r.who !== "token")) {
      for (const headers of r.method === "GET" ? foreign : changing) {
        assert.equal((await send(app, r, headers)).status, 403, `${r.key} ${JSON.stringify(headers)}`);
      }
    }
    assert.deepEqual(kycApi.requests, []);
  }
  // An address the user typed or bookmarked.
  assert.equal((await sandbox("GET", `/api/cases/${CASE}/report`, undefined, { "sec-fetch-site": "none" })).status, 200);
});

test("the app's own pages work behind a proxy", async () => {
  const search = async (app, headers) => (await app("POST", "/api/search", { query: "test", iso: "GB" }, headers)).status;
  const own = { origin: "https://bank.example", host: "internal:3000", "sec-fetch-site": "same-origin" };
  assert.equal(await search(sandbox, own), 403);
  assert.equal(await search(sandbox, { ...own, "x-forwarded-host": "bank.example" }), 200);
  const withUrl = await startApp({ publicUrl: "https://bank.example" });
  assert.equal(await search(withUrl, own), 200);
  assert.equal(await search(withUrl, { ...own, origin: "https://evil.example" }), 403);
});

test("an id that is not a positive whole number never reaches the API", async () => {
  const bad = ["abc", "1.5", "0", "-1", "1e3", "0x2A", "042", "%2042", "42%20", "42%2F..%2F43", "99999999999999999999", "NaN", "%D9%A4%D9%A2"];
  for (const r of list.filter((r) => r.pattern.includes("[id]"))) {
    for (const id of bad) {
      assert.equal((await send(sandbox, r, {}, path(r, id))).status, 400, `${r.key} ${id}`);
      if (r.pattern.includes("[stepId]")) assert.equal((await send(sandbox, r, {}, path(r, CASE, id))).status, 400, `step ${id}`);
    }
  }
  const person = caseRoutes.find((r) => r.person);
  for (const companyCaseId of ["abc", "1.5", ""]) {
    assert.equal((await send(sandbox, { ...person, body: upload({ companyCaseId }) })).status, 400, companyCaseId);
  }
  assert.deepEqual(kycApi.requests, []);
});

test("a reply that the app cannot read becomes a fixed sentence", async () => {
  // These do not read the reply, or never call the API for it.
  const ignored = /\/note$|\/events$|\/report$|session|webhooks/;
  const replies = ["<html>SECRET proxy page</html>", '{"SECRET":', "{}", "null", '"SECRET"', "[{}]"];
  for (const r of list.filter((r) => !ignored.test(r.key))) {
    // The screen reads the steps again after an outcome, so there any JSON will do.
    // No screen reads the document list, so there any object will do.
    const usable = r.pattern.includes("[stepId]") ? replies.slice(2) : r.key.endsWith("/documents") ? ["{}"] : [];
    for (const reply of replies.filter((reply) => !usable.includes(reply))) {
      kycApi.reset();
      passAll();
      // The request that gives the route its answer. The ones before it work.
      const last = r.method === "GET" ? "GET" : r.pattern.endsWith("close") || r.pattern.includes("[stepId]") ? "PATCH" : "POST";
      kycApi.fault = (method, p) => (p !== "/connect/token" && method === last ? [200, reply] : null);
      const { status, body } = await send(sandbox, r);
      assert.equal(status, 502, `${r.key} ${reply} ${JSON.stringify(body)}`);
      assert.match(body.detail, /^The KYC API sent a reply that this app could not read\./, r.key);
      assert.doesNotMatch(JSON.stringify(body), /SECRET|Unexpected|undefined/);
    }
  }
  // Only a list of matches can be shown to a reviewer. Anything else could look like "no matches".
  for (const worldChecks of [null, 0, "", "SECRET", {}, true]) {
    kycApi.reset();
    kycApi.fault = (method, p) => (p.endsWith("/amlchecks") ? [200, JSON.stringify({ worldChecks })] : null);
    assert.equal((await sandbox("GET", `/api/cases/${CASE}/aml`)).status, 502, JSON.stringify(worldChecks));
  }
  // An empty list of messages means "accepted", so a reply without the list must not be shown as that.
  for (const prevalidationMessages of [undefined, null, 0, "", "SECRET", {}, ["SECRET"], [null]]) {
    for (const r of list.filter((r) => r.pattern.endsWith("/upload"))) {
      kycApi.reset();
      kycApi.fault = (method, p) => (p.endsWith("/documents/upload") ? [200, JSON.stringify({ caseDocumentId: 9, prevalidationMessages })] : null);
      assert.equal((await send(sandbox, r)).status, 502, `${r.key} ${JSON.stringify(prevalidationMessages)}`);
    }
  }
  // The review screen needs the name and the number of every step.
  const step = { caseStepId: 1, name: "Company Identity", status: "PASSED" };
  for (const groups of [
    [null], [{ steps: [step] }], [{ group: 5, steps: [step] }], [{ group: "Identity" }], [{ group: "Identity", steps: null }], [{ group: "Identity", steps: [{}] }],
    [{ group: "Identity", steps: [step, { ...step, name: undefined }] }], [{ group: "Identity", steps: [{ ...step, name: 5 }] }], [{ group: "Identity", steps: [{ ...step, caseStepId: "1" }] }],
  ]) {
    kycApi.reset();
    kycApi.fault = (method, p) => (p === `/v2/CaseSteps/${CASE}` ? [200, JSON.stringify(groups)] : null);
    assert.equal((await sandbox("GET", `/api/cases/${CASE}/steps`)).status, 502, JSON.stringify(groups));
  }
  // Nothing is closed when the checks before it cannot be read.
  for (const read of ["/v2/CaseSteps/42", "/v2/Companies/42"]) {
    kycApi.reset();
    passAll();
    kycApi.fault = (method, p) => (method === "GET" && p === read ? [200, "{}"] : null);
    assert.equal((await sandbox("POST", `/api/cases/${CASE}/close`)).status, 502, read);
    assert.deepEqual(kycApi.changes, []);
  }
});

test("a problem with the token or the network does not show its text", async () => {
  for (const fault of [[200, "<html>SECRET</html>"], [200, "{}"], [400, "SECRET"], [500, "<html>SECRET</html>"], new TypeError("fetch failed SECRET")]) {
    const app = await startApp();
    kycApi.reset();
    kycApi.fault = (method, p) => (p === "/connect/token" ? fault : null);
    for (const [method, url, body] of [
      ["GET", `/api/cases/${CASE}`],
      ["GET", `/api/cases/${CASE}/report`],
      ["POST", "/api/session/credentials", { clientId: "a", clientSecret: "b" }],
    ]) {
      const reply = await app(method, url, body);
      assert.ok(reply.status >= 400, `${url} ${reply.status}`);
      assert.doesNotMatch(JSON.stringify(reply.body), /SECRET|Unexpected|fetch failed/, url);
    }
  }
});

test("a case without any steps is not closed", async () => {
  kycApi.steps = [];
  const { status, body } = await sandbox("POST", `/api/cases/${CASE}/close`);
  assert.equal(status, 409);
  assert.match(body.detail, /step/);
  assert.deepEqual(kycApi.changes, []);
});
