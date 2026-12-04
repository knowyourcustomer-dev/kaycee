// The rules the review screen and the close route share.
import { test } from "node:test";
import assert from "node:assert/strict";
import { completeness, openSteps, readableName, reviewableSteps } from "../src/lib/case-review.ts";

const step = (status, more = {}) => ({ name: "Step", caseStepId: 1, status, ...more });
const groups = (...steps) => [{ group: "Identity", steps }];

test("a step is open until somebody gave it an outcome", () => {
  for (const status of ["PASSED", "FAILED", "FALSEPOSITIVE", "NOTSPECIFIED", "Passed"]) {
    assert.equal(openSteps(groups(step(status))).length, 0, status);
  }
  for (const status of ["NOTREVIEWED", "SystemUpdated", "", undefined, null]) {
    assert.equal(openSteps(groups(step(status))).length, 1, String(status));
  }
});

test("deactivated steps are not reviewed, and excluded matches already have an outcome", () => {
  const g = groups(step("NOTREVIEWED", { isDeactivated: true }), step("NOTREVIEWED", { isExcluded: true }));
  assert.equal(reviewableSteps(g).length, 1);
  assert.equal(openSteps(g).length, 0);
  assert.equal(openSteps([{ group: "Empty", steps: null }]).length, 0);
});

test("complete is a number or unknown, and 0 is a number", () => {
  assert.equal(completeness({ complete: 0 }), 0);
  assert.equal(completeness({ complete: 100 }), 100);
  for (const c of [null, {}, { complete: null }, { complete: "100" }, { complete: NaN }]) {
    assert.equal(completeness(c), null);
  }
});

test("internal step names are readable", () => {
  assert.equal(readableName("UltimateBeneficialOwnersScaffolds"), "Ultimate beneficial owners");
  assert.equal(readableName("PersonWithSignificantControl"), "Person with significant control");
  assert.equal(readableName("WarnTextForUBOTitle"), "Missing information warning");
  assert.equal(readableName("Company Identity Documents"), "Company Identity Documents");
  assert.equal(readableName("Officers"), "Officers");
});
