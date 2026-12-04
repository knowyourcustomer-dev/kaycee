// The built app, with the real Next.js server, when a token stops working.
// Run it with "npm run test:built".
//
// It builds the app from the current source, in a copy inside .next. In that copy,
// src/server/staff-login.ts is replaced: everyone is staff, so the check also works
// after you connect your own staff login. Your own build does not change.
//
// "npm test" does not run this. It is here because Next.js replaces fetch() in the
// server, and the app behaves differently with that one. Only the KYC API is replaced:
// the app keeps the sandbox's address, and its requests go to a stand-in on this computer.

import { after, before, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { cp } from "node:fs/promises";
import { createServer } from "node:http";
import { once } from "node:events";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { CASE, PERSON_CASE, kycApi, kycFetch } from "./support/kyc-api.mjs";

const SANDBOX = "https://api.knowyourcustomer.dev";
const root = fileURLToPath(new URL("..", import.meta.url));
let copy;

/** Build the copy, and return the address of its server.js. */
async function build() {
  // With a linked node_modules, Next.js puts files outside its output folder, and
  // .next/standalone/server.js does not start.
  const modules = lstatSync(join(root, "node_modules"), { throwIfNoEntry: false });
  assert.ok(!modules?.isSymbolicLink(), 'node_modules is a symbolic link: use a real folder ("npm ci")');
  // Inside the app's folder, so that the copy uses the same node_modules. Each run has
  // its own copy. If you stop a run, its copy stays until the next "npm run build".
  mkdirSync(join(root, ".next"), { recursive: true });
  copy = realpathSync(mkdtempSync(join(root, ".next", "built-check-")));
  for (const name of readdirSync(root)) {
    // Names with a dot include .env: your settings must not change the result.
    if (name.startsWith(".") || ["node_modules", "tests"].includes(name)) continue;
    // "dereference" copies what a symbolic link points to, and not the link. In Node 22,
    // cpSync() does that only for the first folder.
    await cp(join(root, name), join(copy, name), { recursive: true, dereference: true });
  }
  // This login accepts everyone, so it must never reach your own file through a link:
  // the folder has to be in the copy, and the file is a new one.
  const login = join(copy, "src/server/staff-login.ts");
  assert.equal(realpathSync(dirname(login)), dirname(login), "src/server is not inside the copy");
  rmSync(login);
  writeFileSync(login, `
    export type StaffLogin = (request: Request) => Promise<{ id: string } | null>;
    export const staffLogin: StaffLogin | null = async () => ({ id: "test" });
  `, { flag: "wx" });
  const next = createRequire(import.meta.url).resolve("next/dist/bin/next");
  const { status, stdout, stderr } = spawnSync(process.execPath, [next, "build"], {
    cwd: copy, encoding: "utf8", env: { ...process.env, NODE_ENV: "production", NEXT_TELEMETRY_DISABLED: "1" },
  });
  assert.equal(status, 0, `the build failed: ${stdout}${stderr}`);
  const { relativeAppDir } = JSON.parse(readFileSync(join(copy, ".next/required-server-files.json"), "utf8"));
  return join(copy, ".next/standalone", relativeAppDir, "server.js");
}

const listen = async (http) => {
  http.listen(0, "127.0.0.1");
  await once(http, "listening");
  return http.address().port;
};

let api, app, address;
let output = "";
before(async () => {
  const server = await build();
  api = createServer(async (req, res) => {
    const parts = [];
    for await (const part of req) parts.push(part);
    const body = parts.length ? Buffer.concat(parts).toString() : undefined;
    const reply = await kycFetch(SANDBOX + req.url, { method: req.method, headers: req.headers, body });
    res.writeHead(reply.status, { "Content-Type": reply.headers.get("content-type") ?? "application/json" });
    res.end(Buffer.from(await reply.arrayBuffer()));
  });
  const local = `http://127.0.0.1:${await listen(api)}`;
  const probe = createServer();
  const port = await listen(probe);
  await new Promise((r) => probe.close(r));
  address = `http://127.0.0.1:${port}`;

  // Before Next.js starts: send the requests for the sandbox to the stand-in, and refuse all others.
  const toLocal = `const real = fetch; globalThis.fetch = (url, init) => {
    if (!String(url).startsWith("${SANDBOX}/")) throw new Error("not the stand-in: " + url);
    return real(String(url).replace("${SANDBOX}", "${local}"), init); };`;
  app = spawn(process.execPath, ["--import", `data:text/javascript,${encodeURIComponent(toLocal)}`, server], {
    env: {
      PATH: process.env.PATH, NODE_ENV: "production", NEXT_TELEMETRY_DISABLED: "1", HOSTNAME: "127.0.0.1", PORT: String(port),
      SANDBOX_BASE_URL: SANDBOX, SANDBOX_CLIENT_ID: "test", SANDBOX_CLIENT_SECRET: "test",
    },
  });
  for (const stream of [app.stdout, app.stderr]) stream.on("data", (text) => (output += text));
  for (let i = 0; !output.includes("Ready"); i++) {
    assert.ok(i < 300 && app.exitCode === null, `the app did not start: ${output}`);
    await new Promise((r) => setTimeout(r, 100));
  }
});
after(async () => {
  if (app && app.exitCode === null && app.kill()) await once(app, "exit");
  if (copy) rmSync(copy, { recursive: true, force: true });
  api?.closeAllConnections();
  api?.close();
});
beforeEach(() => kycApi.reset());

async function call(method, path, body) {
  const json = body && !(body instanceof FormData);
  const reply = await fetch(address + path, {
    method,
    headers: { origin: address, ...(json && { "Content-Type": "application/json" }) },
    body: json ? JSON.stringify(body) : body,
    signal: AbortSignal.timeout(5000),
  }).catch((e) => assert.fail(`${method} ${path} did not answer: ${e.name}`));
  return { status: reply.status, text: await reply.text() };
}

const file = (extra = {}) => {
  const form = new FormData();
  form.set("file", new Blob(["%PDF-"]), "id.pdf");
  for (const [k, v] of Object.entries(extra)) form.set(k, v);
  return form;
};

for (const [method, path, body] of [
  ["GET", `/api/cases/${CASE}`],
  ["GET", `/api/cases/${CASE}/steps`],
  ["GET", `/api/cases/${CASE}/aml`],
  ["GET", `/api/cases/${CASE}/report`],
  ["GET", `/api/cases/${CASE}/documents`],
  ["GET", `/api/cases/${CASE}/members`],
  ["GET", `/api/cases/${CASE}/org-chart`],
  ["GET", "/api/session"],
  ["POST", `/api/cases/${CASE}/steps/1`, { outcome: "PASSED" }],
  ["POST", `/api/cases/${CASE}/note`, { note: "Source of funds: sales" }],
  ["POST", `/api/cases/${CASE}/documents/upload`, file()],
  ["POST", `/api/individuals/${PERSON_CASE}/documents/upload`, file({ companyCaseId: String(CASE) })],
]) {
  test(`with a token that stopped working: ${method} ${path}`, async () => {
    // Give the app a token that works, and then stop it.
    assert.equal((await call("GET", `/api/cases/${CASE}`)).status, 200);
    kycApi.revokeTokens();
    kycApi.requests = [];
    const reply = await call(method, path, body);
    assert.equal(reply.status, 200, reply.text);
    assert.equal(kycApi.tokenRequests, 1, "one new token");
    // The first request was refused, and the same one was sent again.
    const [first, token, second] = kycApi.requests;
    assert.match(token, /\/connect\/token$/);
    assert.equal(second, first);
    assert.equal(new Set(kycApi.requests).size, kycApi.requests.length - 1, "nothing else was repeated");

    // The new token is kept.
    assert.equal((await call("GET", `/api/cases/${CASE}`)).status, 200);
    assert.equal(kycApi.tokenRequests, 1);
  });
}
