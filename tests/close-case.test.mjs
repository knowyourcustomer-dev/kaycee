// Closing a case, through the app's real routes and API client.
//
// The API is the stand-in from tests/support/kyc-api.mjs. "production" has another
// address than the sandbox, so there the app has a staff login.

import { before, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { startApp } from "./support/app-routes.mjs";
import { CASE, kycApi, kycFetch, refuse } from "./support/kyc-api.mjs";

const apps = {};
let call;
const use = (mode) => {
  call = apps[mode];
  kycApi.reset(mode);
};

before(async () => {
  globalThis.fetch = kycFetch;
  apps.sandbox = await startApp();
  apps.production = await startApp({ address: "https://api.production.test", staffLogin: async () => ({ id: "reviewer" }) });
});
beforeEach(() => use("production"));

const review = (stepId, outcome) => call("POST", `/api/cases/${CASE}/steps/${stepId}`, { outcome });
const close = () => call("POST", `/api/cases/${CASE}/close`);

for (const m of ["production", "sandbox"]) {
  test(`${m}: a reviewed case closes, and the decision is the one the API returned`, async () => {
    use(m);
    kycApi.nextDecision = "Denied";
    assert.equal((await review(1, "PASSED")).status, 200);
    assert.equal((await review(2, "PASSED")).status, 200);
    const closed = await close();
    assert.equal(closed.status, 200, JSON.stringify(closed.body));
    const { status, caseDecision } = closed.body.caseDetail.details.common;
    assert.deepEqual([status, caseDecision], ["Closed", "Denied"]);
    // Only the steps that were chosen, then exactly {"status":"Closed"}: no decision is sent.
    assert.deepEqual(kycApi.changes, [
      ["/v2/CaseSteps/42/status/1", { status: "PASSED" }],
      ["/v2/CaseSteps/42/status/2", { status: "PASSED" }],
      ["/v2/Companies/42/status", { status: "Closed" }],
    ]);
  });

  test(`${m}: a failed step does not stop the case from closing`, async () => {
    use(m);
    await review(1, "FAILED");
    await review(2, "PASSED");
    // The outcome that was chosen is the one that is sent.
    assert.deepEqual(kycApi.changes, [
      ["/v2/CaseSteps/42/status/1", { status: "FAILED" }],
      ["/v2/CaseSteps/42/status/2", { status: "PASSED" }],
    ]);
    const closed = await close();
    // This account does not count that step. The app must not turn it into "Denied".
    assert.equal(closed.body.caseDetail.details.common.caseDecision, "Accepted");
  });

  test(`${m}: a case with an open step is not closed, and no step is passed for the user`, async () => {
    use(m);
    await review(1, "PASSED");
    kycApi.changes = [];
    const refused = await close();
    assert.equal(refused.status, 409);
    assert.match(refused.body.detail, /^1 step still needs an outcome/);
    assert.deepEqual(kycApi.changes, []);
    assert.equal(kycApi.steps[1].status, "NOTREVIEWED");
  });

  test(`${m}: a case that does not report how complete it is can still be closed`, async () => {
    use(m);
    kycApi.omitComplete = true;
    await review(1, "PASSED");
    await review(2, "PASSED");
    assert.equal((await close()).status, 200);
  });
}

test("a case that is still being built, or already closed, is not sent", async () => {
  kycApi.statusId = 53;
  assert.match((await close()).body.detail, /still being built/);
  kycApi.statusId = 3;
  kycApi.status = "Closed";
  assert.match((await close()).body.detail, /already closed/);
  assert.deepEqual(kycApi.changes, []);
});

test("an outcome the reviewer cannot choose is refused before it reaches the API", async () => {
  for (const outcome of ["NOTREVIEWED", "Approved", undefined, 1, ["PASSED"]]) {
    assert.equal((await review(1, outcome)).status, 400);
  }
  assert.deepEqual(kycApi.changes, []);
});

test("a refusal from the API is shown as a sentence", async () => {
  for (const s of kycApi.steps) if (s.status === "NOTREVIEWED") s.status = "PASSED";
  const refusals = [
    [refuse("Only Open and 100% Completed cases can be closed"), /^Only Open and 100% Completed cases can be closed$/],
    [refuse("Case status could not be updated"), /wait a minute and try again.*closing check/],
    [[400, { errors: { Status: ["The Status field is required."] } }], /^The Status field is required\.$/],
    [[400, '"Case is locked"'], /^Case is locked$/],
    [[400, "<html>blocked</html>"], /^The KYC API refused the request \(HTTP 400\)\.$/],
    [[400, { apiErrors: [{ description: "<b>x</b>" }] }], /^The KYC API refused the request \(HTTP 400\)\.$/],
    [[503, { message: "internal text" }], /^The KYC API could not answer \(HTTP 503\)/],
  ];
  for (const [refusal, expected] of refusals) {
    kycApi.refusal = refusal;
    const { status, body } = await close();
    assert.equal(status, refusal[0]);
    assert.match(body.detail, expected);
  }
});
