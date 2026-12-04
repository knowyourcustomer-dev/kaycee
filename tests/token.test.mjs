// The access token: one for many calls, never somebody else's, and no request is
// repeated that may already have made a change.

import { before, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { startApp } from "./support/app-routes.mjs";
import { CASE, kycApi, kycFetch } from "./support/kyc-api.mjs";

const READ = ["GET", `/api/cases/${CASE}`];
const CHANGES = [
  ["POST", `/api/cases/${CASE}/steps/1`, { outcome: "PASSED" }, `PATCH https://api.knowyourcustomer.dev/v2/CaseSteps/${CASE}/status/1`],
  ["POST", "/api/cases", { rawname: "TEST COMPANY LIMITED", iso: "GB" }, "POST https://api.knowyourcustomer.dev/v2/Companies"],
];

let app;
before(async () => {
  globalThis.fetch = kycFetch;
  console.error = () => {};
  app = await startApp();
});
beforeEach(() => kycApi.reset());

/** Paste credentials, and return the headers of that visitor. */
async function connect(clientId, clientSecret, to = app) {
  const { status, cookies, body } = await to("POST", "/api/session/credentials", { clientId, clientSecret });
  return { status, body, headers: { cookie: cookies[0]?.split(";")[0] ?? null } };
}
const read = (headers, from = app) => from(...READ, undefined, headers);

test("calls reuse the token, and calls at the same moment share one request", async () => {
  const replies = await Promise.all(Array.from({ length: 5 }, () => read()));
  assert.deepEqual(replies.map((r) => r.status), [200, 200, 200, 200, 200]);
  assert.equal((await read()).status, 200);
  assert.equal(kycApi.tokenRequests, 1);
});

test("a wrong secret never gets the token of somebody with the same client ID", async () => {
  // Both were accepted once. Then the API stops accepting one of the secrets.
  const right = await connect("tenant-a", "right");
  const wrong = await connect("tenant-a", "wrong");
  kycApi.reset();
  kycApi.accepts = (id, secret) => id === "tenant-a" && secret === "right";
  assert.equal((await read(right.headers)).status, 200);
  kycApi.requests = [];

  const reply = await read(wrong.headers);
  assert.equal(reply.status, 401);
  assert.equal(reply.body.error, "not_connected");
  assert.deepEqual(kycApi.requests.filter((r) => !r.endsWith("/connect/token")), [], "nothing about the case was requested");

  // Connecting with it is refused too, and neither affects the visitor with the right secret.
  assert.equal((await connect("tenant-a", "wrong")).status, 401);
  kycApi.requests = [];
  assert.equal((await read(right.headers)).status, 200);
  assert.equal(kycApi.tokenRequests, 0);
});

test("each client ID, scope and API address has its own token", async () => {
  await read((await connect("tenant-a", "b")).headers);
  await read((await connect("tenant-c", "b")).headers);
  assert.equal(kycApi.tokenRequests, 2);
  await read({}, await startApp());
  await read({}, await startApp({ scope: "Other" }));
  await read({}, await startApp({ address: "https://api.other.test", staffLogin: async () => ({ id: "staff" }) }));
  assert.equal(kycApi.tokenRequests, 5);
});

test("connecting always asks the token service", async () => {
  assert.equal((await connect("tenant-a", "b")).status, 200);
  kycApi.accepts = () => false;
  assert.equal((await connect("tenant-a", "b")).status, 401);
});

test("a token is replaced shortly before it expires, and not earlier", async (t) => {
  let now = Date.now();
  t.mock.method(Date, "now", () => now);
  for (const [seconds, reused] of [[600, 539], [600, 1], [20, 9]]) {
    kycApi.reset();
    kycApi.tokenSeconds = seconds;
    await read();
    now += reused * 1000;
    await read();
    assert.equal(kycApi.tokenRequests, 1, `${reused} of ${seconds} seconds`);
    now += (seconds - reused) * 1000 - 5000; // it would still work for five seconds
    kycApi.requests = [];
    assert.equal((await read()).status, 200);
    assert.deepEqual(kycApi.requests.map((r) => r.split("/").at(-1)), ["token", String(CASE)], `${seconds} seconds`);
  }
});

test("when the API answers 401, the app gets one new token and sends the request once more", async () => {
  for (const [method, url, body, sent] of [[...READ, undefined, `GET https://api.knowyourcustomer.dev/v2/Companies/${CASE}`], ...CHANGES]) {
    kycApi.reset();
    await read();
    kycApi.revokeTokens();
    kycApi.requests = [];
    assert.equal((await app(method, url, body)).status, 200, url);
    assert.equal(kycApi.tokenRequests, 1, url);
    assert.equal(kycApi.requests.filter((r) => r === sent).length, 2, url);
    assert.equal(kycApi.changes.length, sent.startsWith("PATCH") ? 1 : 0, "the change was made once");
  }

  // The report is read in another way.
  kycApi.revokeTokens();
  assert.equal((await app("GET", `/api/cases/${CASE}/report`)).status, 200);

  // Requests that fail at the same moment share the new token too.
  kycApi.revokeTokens();
  kycApi.requests = [];
  for (const { status } of await Promise.all([read(), read(), read()])) assert.equal(status, 200);
  assert.equal(kycApi.tokenRequests, 1);
});

test("an API that keeps answering 401 is asked twice, not more", async () => {
  for (const [method, url, body, sent] of CHANGES) {
    kycApi.reset();
    const [verb, address] = sent.split(" ");
    kycApi.fault = (m, p) => (m === verb && address.endsWith(p) ? [401, "{}"] : null);
    assert.equal((await app(method, url, body)).status, 401, url);
    assert.equal(kycApi.requests.filter((r) => r === sent).length, 2, url);
  }
});

test("no other failure repeats a request", async () => {
  for (const fault of [[400, "{}"], [403, "{}"], [408, "{}"], [410, "{}"], [429, "{}"], [500, "{}"], [502, "<html></html>"], [503, "{}"], new TypeError("fetch failed")]) {
    for (const [method, url, body, sent] of CHANGES) {
      kycApi.reset();
      const [verb, address] = sent.split(" ");
      kycApi.fault = (m, p) => (m === verb && address.endsWith(p) ? fault : null);
      assert.ok((await app(method, url, body)).status >= 400);
      assert.equal(kycApi.requests.filter((r) => r === sent).length, 1, `${url} ${fault}`);
    }
  }
});

test("too many requests: wait a minute, and the credentials are not blamed", async () => {
  const limit = [429, JSON.stringify({ message: "Check the client ID. SECRET", apiErrors: [{ description: "Check the client ID. SECRET" }] })];
  const requests = [READ, ["GET", `/api/cases/${CASE}/report`], ...CHANGES, ["POST", "/api/session/credentials", { clientId: "a", clientSecret: "b" }]];
  for (const limited of ["token", "API"]) {
    for (const [method, url, body] of requests) {
      if (limited === "API" && url.startsWith("/api/session")) continue; // it asks for a token only
      kycApi.reset();
      kycApi.fault = (m, p) => ((p === "/connect/token") === (limited === "token") ? limit : null);
      const reply = await app(method, url, body);
      assert.equal(reply.status, 429, `${limited} ${url}`);
      assert.match(reply.body.detail, /Wait a minute, then try again\.$/);
      assert.doesNotMatch(reply.body.detail, /client|secret|credential|scope/i);
    }
  }
  // The app works again afterwards: the refusal was not kept.
  kycApi.fault = null;
  assert.equal((await read()).status, 200);
});

test("the API's own text is shown when waiting a minute does not help", async () => {
  for (const description of [
    "This sandbox tenant has reached its case limit (100). Delete a case. [SANDBOX_CASE_LIMIT]",
    "This sandbox tenant has exceeded its daily request quota. Retry in 40000 seconds. [SANDBOX_RATE_LIMIT]",
  ]) {
    for (const [method, url, body] of [READ, ["GET", `/api/cases/${CASE}/report`], ...CHANGES]) {
      kycApi.fault = (m, p) => (p === "/connect/token" ? null : [429, JSON.stringify({ apiErrors: [{ description }] })]);
      const reply = await app(method, url, body);
      assert.equal(reply.status, 429);
      assert.equal(reply.body.detail, description, url);
    }
  }
});

test("a client ID and a secret that look the same when joined have their own tokens", async () => {
  for (const between of ["", " ", ",", ":", "|", "/", "&", "\n", "\0", '","']) {
    const one = await connect(`a${between}b`, "c");
    const other = await connect("a", `b${between}c`);
    // Connecting drops the token it finds, so begin again without any.
    kycApi.reset();
    await read(one.headers);
    await read(other.headers);
    assert.equal(kycApi.tokenRequests, 2, JSON.stringify(between));
  }
});

test("a token service that does not answer is given up after 30 seconds", async (t) => {
  const waits = [];
  t.mock.method(AbortSignal, "timeout", (ms) => {
    waits.push(ms);
    const stop = new AbortController();
    setTimeout(() => stop.abort(new Error("timeout")), 10);
    return stop.signal;
  });
  kycApi.fault = (m, p) => (p === "/connect/token" ? "silence" : null);
  const replies = await Promise.race([Promise.all([read(), read()]), new Promise((r) => setTimeout(r, 2000, "still waiting"))]);
  assert.deepEqual(replies.map?.((r) => r.status), [500, 500], String(replies));
  assert.deepEqual(waits, [30_000]);
  // The next request asks again.
  kycApi.fault = null;
  assert.equal((await read()).status, 200);
});

test("the app keeps a limited number of tokens, and no secret", async () => {
  const first = await connect("tenant-0", "a-secret");
  for (let i = 1; i <= 520; i++) await connect(`tenant-${i}`, "a-secret");
  assert.equal(globalThis.__kayceeTokens.size, 500);
  assert.doesNotMatch([...globalThis.__kayceeTokens.keys()].join(), /secret|tenant/);
  // A visitor whose token made room gets a new one.
  assert.equal((await read(first.headers)).status, 200);
  for (let i = 0; i < 3; i++) await connect("a", "refused").then(() => (kycApi.accepts = () => false));
  assert.equal(globalThis.__kayceeTokens.size, 499, "a refusal is not kept");
});
