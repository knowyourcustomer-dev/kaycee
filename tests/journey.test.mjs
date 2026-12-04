// The real screens with the real routes, from the search to the decision. Only the
// KYC API is replaced. The browser is jsdom.

import { afterEach, before, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { component, startApp } from "./support/app-routes.mjs";
import { CASE, kycApi, kycFetch, refuse } from "./support/kyc-api.mjs";

const { window } = new JSDOM("<div id=root></div>", { url: "http://app.test/" });
globalThis.window = window;
globalThis.document = window.document;
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const { createElement, act, StrictMode } = await import("react");
const { createRoot } = await import("react-dom/client");

const CLOSE = `/v2/Companies/${CASE}/status`;
const closing = [CLOSE, { status: "Closed" }];
const outcome = (stepId, status) => [`/v2/CaseSteps/${CASE}/status/${stepId}`, { status }];

let Journey, root;
/** The requests the screens made to this app's own routes. */
let calls;
/** When set, a request to this app waits for what it returns: (method, url) => promise. */
let hold = null;
before(async () => {
  Journey = await component("Journey.tsx");
});
beforeEach(() => kycApi.reset("production"));
afterEach(() => act(async () => root.unmount()));

const page = () => document.getElementById("root").textContent.replace(/\s+/g, " ");
const buttons = (text) => [...document.querySelectorAll("button")].filter((b) => b.textContent.trim() === text);

/** Wait until `check` returns something, and return it. */
async function until(what, check) {
  for (let i = 0; i < 400; i++) {
    const found = check();
    if (found) return found;
    await act(async () => new Promise((r) => setTimeout(r, 5)));
  }
  assert.fail(`${what} did not appear. The page ends with: ${page().slice(-600)}`);
}
const see = (text) => until(`"${text}"`, () => page().includes(text));

async function click(text, index = 0) {
  const button = await until(`an enabled "${text}" button`, () => buttons(text)[index]?.disabled === false && buttons(text)[index]);
  await act(async () => button.click());
}
async function type(placeholder, value) {
  const input = await until(placeholder, () => document.querySelector(`input[placeholder="${placeholder}"]`));
  await act(async () => {
    Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value").set.call(input, value);
    input.dispatchEvent(new window.Event("input", { bubbles: true }));
  });
}

/** Open the app in a browser and apply, up to the moment the bank reviews the case. */
async function apply(settings) {
  await open(settings);
  await application();
}

async function open(settings) {
  const app = await startApp(settings);
  const jar = new Map();
  calls = [];
  globalThis.fetch = async (url, init = {}) => {
    if (!String(url).startsWith("/")) return kycFetch(url, init);
    const method = init.method ?? "GET";
    calls.push(`${method} ${url}`);
    await hold?.(method, url);
    const cookie = [...jar].map(([k, v]) => `${k}=${v}`).join("; ");
    const { status, body, cookies } = await app(method, url, init.body, { "sec-fetch-site": "same-origin", ...(cookie && { cookie }) });
    for (const c of cookies) {
      const [, name, value] = c.match(/^([^=]+)=([^;]*)/);
      jar.set(name, value);
    }
    return Response.json(body, { status });
  };

  root = createRoot(document.getElementById("root"));
  // StrictMode, as under "npm run dev".
  await act(async () => root.render(createElement(StrictMode, null, createElement(Journey))));
}

/** From the search to "Application received". */
async function application() {
  await type("Company name or registration number", "test");
  await click("Find my company");
  await click("This is my company");
  await type("Person mandated to open and operate the account", "Ada Person");
  await type("Account details will be sent here", "ada@example.com");
  await click("Save and continue");
  if (hold) return;
  await see("Upload identity documents");
  await click("demo: accepted", 0);
  await see("Verified");
  await click("demo: accepted", 1);
  await see("Resolution accepted");
  await click("Submit application");
  await see("Application received");
}

const marked = (name) => {
  const group = [...document.querySelectorAll("[role=group]")].find((g) => g.getAttribute("aria-label") === `Outcome for ${name}`);
  return group?.querySelector("[aria-pressed=true]")?.textContent ?? null;
};

test("in the sandbox, the reviewer marks each step and closes the case, and the app adds nothing", async () => {
  kycApi.nextDecision = "Denied";
  await apply();
  await see("Sandbox only.");
  await see("2 of 4 steps have an outcome.");
  assert.equal(buttons("Close the case")[0].disabled, true, "two steps are open");
  assert.deepEqual(kycApi.changes, [], "nothing is decided before the reviewer does it");

  await click("Passed", 0);
  await until("the first outcome", () => marked("Company Identity") === "Passed");
  assert.equal(buttons("Close the case")[0].disabled, true, "one step is open");
  await click("Failed", 1);
  await until("the second outcome", () => marked("Director: Ada Person") === "Failed");
  await click("Close the case");

  // The decision is the one the API returned, not one the app worked out.
  await see("the outcome is Denied");
  await see("Decision from the API: Denied");
  assert.doesNotMatch(page(), /has been approved/);
  assert.deepEqual(kycApi.changes, [outcome(1, "PASSED"), outcome(2, "FAILED"), closing]);
});

async function reviewAll() {
  await see("2 of 4 steps have an outcome.");
  await click("Passed", 0);
  await until("the first outcome", () => marked("Company Identity") === "Passed");
  await click("Passed", 1);
  await until("the second outcome", () => marked("Director: Ada Person") === "Passed");
}
const passed = [outcome(1, "PASSED"), outcome(2, "PASSED")];

test("a whole application and review with pasted credentials uses one token", async () => {
  await open();
  await click("Connect your sandbox");
  await type("sbx_…", "tenant-b");
  await type("••••••••", "b");
  await click("Connect");
  await see("Your sandbox · tenant-b");
  await application();
  await reviewAll();
  await click("Close the case");
  await see("has been approved");
  assert.ok(kycApi.requests.length > 20, "the app called the API many times");
  // The first one was for the app's own credentials, before the visitor connected.
  assert.equal(kycApi.tokenRequests, 2);
});

test("the decision is shown as the API returned it", async () => {
  for (const [decision, text] of [
    ["Accepted", "has been approved"],
    ["Denied", "the outcome is Denied"],
    [null, "the outcome is pending further review"],
  ]) {
    kycApi.reset("production");
    kycApi.nextDecision = decision;
    await apply();
    await reviewAll();
    await click("Close the case");
    await see(text);
    await see(`Decision from the API: ${decision ?? "none"}`);
    assert.deepEqual(kycApi.changes, [...passed, closing]);
    await act(async () => root.unmount());
  }
});

test("when the answer to the close is lost, the screen looks at the case and shows the decision", async () => {
  for (const lost of [[502, "<html>proxy</html>"], [200, "<html>proxy</html>"], new TypeError("fetch failed")]) {
    kycApi.reset("production");
    kycApi.nextDecision = "Denied";
    await apply();
    await reviewAll();
    kycApi.after = true; // the case is closed, and only the answer is lost
    kycApi.fault = (method, path) => (method === "PATCH" && path === CLOSE ? lost : null);
    await click("Close the case");
    await see("the outcome is Denied");
    assert.equal(document.querySelector("[role=alert]"), null);
    await act(async () => root.unmount());
  }
});

test("a reply to the close that does not say Closed is not shown as a closed case", async () => {
  const common = { caseCommonId: CASE, statusId: 3, statusName: "Ready", complete: 100 };
  for (const part of [{ status: "Open", caseDecision: null }, { status: "Open", caseDecision: "Accepted" }, {}]) {
    const reply = [200, JSON.stringify({ caseDetail: { details: { common: { ...common, ...part } } } })];
    for (const closed of [false, true]) {
      kycApi.reset("production");
      await apply();
      await reviewAll();
      kycApi.after = closed; // whether the case was closed all the same
      kycApi.fault = (method, path) => (method === "PATCH" && path === CLOSE ? reply : null);
      await click("Close the case");
      if (closed) await see("Decision from the API: Accepted");
      else {
        await until("the reason", () => document.querySelector("[role=alert]"));
        assert.doesNotMatch(page(), /Decision from the API|has been approved|the outcome is/);
      }
      await act(async () => root.unmount());
    }
  }
});

test("when the case is not closed, the screen shows why and stays on the review", async () => {
  await apply();
  await reviewAll();
  kycApi.refusal = refuse("Only Open and 100% Completed cases can be closed");
  await click("Close the case");
  const alert = await until("the reason", () => document.querySelector("[role=alert]"));
  assert.match(alert.textContent, /Only Open and 100% Completed cases can be closed/);
  assert.doesNotMatch(page(), /Decision from the API|has been approved|the outcome is/);

  // Trying again works once the API accepts it.
  kycApi.refusal = null;
  await click("Close the case");
  await see("has been approved");
});

test("when a colleague changed the case, a refused close shows the steps and matches as they are now", async () => {
  await apply();
  await reviewAll();
  kycApi.steps[0].status = "NOTREVIEWED";
  kycApi.steps.push({ caseStepId: 6, name: "Shareholder", status: "NOTREVIEWED" });
  kycApi.worldChecks = [{ name: "NEW MATCH" }];
  await click("Close the case");
  const alert = await until("the reason", () => document.querySelector("[role=alert]"));
  assert.match(alert.textContent, /2 steps still need an outcome/);
  assert.match(page(), /3 of 5 steps have an outcome/);
  assert.match(page(), /NEW MATCH/);
  assert.equal(marked("Company Identity"), null);
  assert.equal(buttons("Close the case")[0].disabled, true);

  // The reviewer can finish without reloading the page.
  await click("Passed", 0);
  await until("the first outcome", () => marked("Company Identity") === "Passed");
  await click("Failed", 4);
  await until("the new step", () => marked("Shareholder") === "Failed");
  await click("Close the case");
  await see("has been approved");
});

test("the answers of an applicant are not written after the credentials change", async () => {
  await open();
  let release;
  const waiting = new Promise((r) => (release = r));
  hold = (method, url) => (method === "GET" && url === `/api/cases/${CASE}` ? waiting : null);
  try {
    await application();
    await until("the status check", () => calls.includes(`GET /api/cases/${CASE}`));
    await click("Connect your sandbox");
    await type("sbx_…", "tenant-b");
    await type("••••••••", "b");
    await click("Connect");
    await see("Your sandbox · tenant-b");
    release();
    await act(async () => new Promise((r) => setTimeout(r, 100)));
    assert.deepEqual(calls.filter((c) => c.endsWith("/note")), []);
  } finally {
    hold = null;
  }
});

test("a new step is never shown without its AML match", async () => {
  await apply();
  await see("2 of 4 steps have an outcome.");
  kycApi.steps.push({ caseStepId: 6, name: "Match", status: "NOTREVIEWED" });
  kycApi.worldChecks = [{ name: "NEW MATCH" }];
  kycApi.fault = (method, path) => (path.endsWith("/amlchecks") ? [502, "<html>proxy</html>"] : null);
  await click("Passed", 0);
  await until("the reason", () => document.querySelector("[role=alert]"));
  assert.match(page(), /of 4 steps have an outcome/);

  kycApi.fault = null;
  await click("Passed", 0);
  await see("3 of 5 steps have an outcome.");
  assert.match(page(), /NEW MATCH/);
});

test("when the list cannot be read again, the screen says that it may be out of date", async () => {
  await apply();
  await see("2 of 4 steps have an outcome.");
  const alert = () => until("the message", () => document.querySelector("[role=alert]"));
  const fail = (methods) => (kycApi.fault = (method) => (methods.includes(method) ? [429, "{}"] : null));

  fail(["GET"]);
  await click("Passed", 0);
  assert.match((await alert()).textContent, /^The outcome was saved\. The list could not be read again, so it may be out of date\. .*Wait a minute/);
  assert.equal(marked("Company Identity"), null, "the screen still shows the old list");
  // Reading it again fails too, so the list is still old.
  await click("Read the list again");
  await until("the message without the outcome", () => document.querySelector("[role=alert]") && !page().includes("The outcome was saved"));
  assert.match((await alert()).textContent, /^The list could not be read again, so it may be out of date\. .*Wait a minute/);
  kycApi.fault = null;
  await click("Read the list again");
  await see("3 of 4 steps have an outcome.");
  assert.equal(document.querySelector("[role=alert]"), null);

  // The change itself failed, and so did reading.
  fail(["GET", "PATCH"]);
  await click("Passed", 1);
  const { textContent } = await alert();
  assert.match(textContent, /Wait a minute.* The list could not be read again, so it may be out of date\.$/);
  assert.doesNotMatch(textContent, /saved/);

  // Only the change failed. The list on the screen is right.
  fail(["PATCH"]);
  await click("Passed", 1);
  await until("the new message", () => document.querySelector("[role=alert]") && !page().includes("out of date"));
  kycApi.fault = null;
  await click("Passed", 1);
  await see("4 of 4 steps have an outcome.");
});

test("steps without a group or a name can be reviewed", async () => {
  kycApi.group = null;
  kycApi.steps[0].name = null;
  await apply();
  await see("Steps without a group");
  await click("Passed", 0);
  await until("the first outcome", () => marked("Step without a name") === "Passed");
  await click("Passed", 1);
  await until("the second outcome", () => marked("Director: Ada Person") === "Passed");
  await click("Close the case");
  await see("has been approved");
});

test("no matches from World-Check is not shown as no matches at all", async () => {
  await apply();
  await see("World-Check returned no sanctions, PEP, or adverse-media matches");
  assert.match(page(), /does not show matches from other providers/);
  assert.doesNotMatch(page(), /No sanctions/);
});

test("an outcome is shown as saved when only the answer was lost", async () => {
  await apply();
  await see("2 of 4 steps have an outcome.");
  kycApi.after = true;
  kycApi.fault = (method) => (method === "PATCH" ? [502, "<html>proxy</html>"] : null);
  await click("Passed", 0);
  await until("the reason", () => document.querySelector("[role=alert]"));
  assert.equal(marked("Company Identity"), "Passed");
  assert.match(page(), /3 of 4 steps have an outcome/);
});

test("after connecting or disconnecting, nothing of the case from the other account is left", async () => {
  const nothingLeft = async (what) => {
    await until(what, () => !page().includes("Application received"));
    await see("Open a business account");
    assert.doesNotMatch(page(), /TEST COMPANY|World-Check|steps have an outcome|Ada Person/);
    assert.equal(buttons("Close the case").length + buttons("Passed").length, 0);
    assert.equal(document.querySelector('input[placeholder="Company name or registration number"]').value, "");
    calls.length = 0;
    await act(async () => new Promise((r) => setTimeout(r, 50)));
    assert.deepEqual(calls.filter((c) => c.includes(`/${CASE}`)), []);
  };
  await apply();
  await see("2 of 4 steps have an outcome.");
  await click("Connect your sandbox");
  await type("sbx_…", "tenant-b");
  await type("••••••••", "b");
  await click("Connect");
  await see("Your sandbox · tenant-b");
  await nothingLeft("the new start after connecting");

  await application();
  await see("2 of 4 steps have an outcome.");
  await click("Disconnect");
  await see("Deployment sandbox");
  await nothingLeft("the new start after disconnecting");
});

test("without a staff login and outside the sandbox, the applicant can apply and nobody can review", async () => {
  await apply({ address: "https://api.production.test" });
  await see("Reviewing and closing cases is switched off.");
  for (const text of ["Passed", "Failed", "Close the case"]) assert.equal(buttons(text).length, 0, text);
  assert.doesNotMatch(page(), /Sandbox only|World-Check|SECRET/);
  assert.deepEqual(calls.filter((c) => /\/(steps|aml|close|report|documents)(\/\d+)?$/.test(c)), [], "no staff route is asked");
  assert.deepEqual(kycApi.changes, []);
});

test("with a staff login, the review does not say that it is for the sandbox only", async () => {
  await apply({ address: "https://api.production.test", staffLogin: async () => ({ id: "reviewer" }) });
  await reviewAll();
  assert.doesNotMatch(page(), /Sandbox only/);
  await click("Close the case");
  await see("has been approved");
});
