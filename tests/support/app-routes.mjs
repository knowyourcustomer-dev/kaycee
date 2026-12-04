// Runs the app's real route handlers and screens under `node --test`, without Next.
// Import this first. It resolves "@/..." and extensionless imports, compiles the
// .tsx files, and replaces the modules that only exist inside Next.
import { AsyncLocalStorage } from "node:async_hooks";
import { registerHooks } from "node:module";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import ts from "typescript";

const src = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "src");
const api = join(src, "app", "api");
const stub = (code) => `data:text/javascript,${encodeURIComponent(code)}`;
const currentRequest = (globalThis.__testRequest = new AsyncLocalStorage());
const STUBS = {
  "server-only": stub(""),
  "next/headers": stub(
    "export const cookies = async () => ({ get(name) { const all = globalThis.__testRequest.getStore()?.headers.get('cookie') ?? '';" +
      " const pair = all.split(/;\\s*/).find((c) => c.startsWith(name + '=')); return pair && { name, value: pair.slice(name.length + 1) }; } });",
  ),
  "next/server": stub(
    "export const NextRequest = Request; export const NextResponse = { json(body, init) { const r = Response.json(body, init);" +
      " r.cookies = { set: (name, value) => r.headers.append('Set-Cookie', name + '=' + value) }; return r; } };",
  ),
};
const staffLogins = (globalThis.__testStaffLogins = {});

registerHooks({
  resolve(specifier, context, next) {
    if (STUBS[specifier]) return { url: STUBS[specifier], shortCircuit: true };
    // "?app=2" keeps the files of one app together, so each app has its own settings.
    const app = context.parentURL?.match(/\?app=\d+$/)?.[0] ?? "";
    const base = specifier.startsWith("@/")
      ? join(src, specifier.slice(2))
      : specifier.startsWith(".") && context.parentURL?.startsWith("file:")
        ? join(dirname(fileURLToPath(context.parentURL)), specifier)
        : null;
    if (!base?.startsWith(src)) return next(specifier, context);
    const file = [base, `${base}.ts`, `${base}.tsx`].find((f) => existsSync(f));
    return { url: pathToFileURL(file).href + app, shortCircuit: true };
  },
  load(url, context, next) {
    const [file, app] = url.split("?app=");
    // Each test says which staff login it needs, so connecting your own does not break them.
    if (app && file.endsWith("/server/staff-login.ts")) {
      return { format: "module", source: `export const staffLogin = globalThis.__testStaffLogins[${app}];`, shortCircuit: true };
    }
    if (!file.endsWith(".tsx")) return next(url, context);
    const { outputText } = ts.transpileModule(readFileSync(fileURLToPath(file), "utf8"), {
      compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
    });
    return { format: "module", source: outputText, shortCircuit: true };
  },
});

/** Every route and method of the app, e.g. "POST /api/cases/[id]/close". */
export const routes = readdirSync(api, { recursive: true })
  .filter((f) => f.endsWith("route.ts"))
  .flatMap((f) =>
    [...readFileSync(join(api, f), "utf8").matchAll(/export (?:async )?(?:function|const) (GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\b/g)].map(
      ([, method]) => `${method} /api/${relative(".", dirname(f)).split(sep).join("/")}`,
    ),
  )
  .sort();

/** The staff login of this app itself, which the tests do not use otherwise. */
export const ownStaffLogin = async () => (await import(pathToFileURL(join(src, "server", "staff-login.ts")).href)).staffLogin;

/** Import a screen. */
export const component = async (name) => (await import(pathToFileURL(join(src, "components", name)).href)).default;

export const SANDBOX = "https://api.knowyourcustomer.dev";
let apps = 0;

/**
 * One copy of the app with its own settings. Returns call("POST", "/api/cases/42/close"),
 * which answers like the app's server: { status, body, cookies }. The request looks
 * like one from the app's own page unless `headers` says otherwise (null removes one).
 * `address: null` leaves SANDBOX_BASE_URL unset.
 */
export async function startApp({ address = SANDBOX, staffLogin = null, publicUrl, scope } = {}) {
  const app = ++apps;
  staffLogins[app] = staffLogin;
  // config.ts reads the environment once, when it is imported.
  const env = { SANDBOX_BASE_URL: address, APP_PUBLIC_URL: publicUrl, SANDBOX_SCOPE: scope, SANDBOX_TOKEN_URL: undefined, SANDBOX_CLIENT_ID: "test", SANDBOX_CLIENT_SECRET: "test" };
  for (const [k, v] of Object.entries(env)) v == null ? delete process.env[k] : (process.env[k] = v);
  await import(`${pathToFileURL(join(src, "server", "config.ts")).href}?app=${app}`);

  return async function call(method, path, body, headers = {}) {
    const url = new URL(path, "http://app.test");
    const parts = url.pathname.split("/").slice(1).map(decodeURIComponent);
    const params = {};
    const pattern = routes
      .map((r) => r.split(" ")[1])
      .filter((r) => r.split("/").length === parts.length + 1 && r.split("/").slice(1).every((p, i) => p.startsWith("[") || p === parts[i]))
      .sort((a, b) => a.split("[").length - b.split("[").length)[0];
    if (!pattern) throw new Error(`no route for ${path}`);
    pattern.split("/").slice(1).forEach((p, i) => p.startsWith("[") && (params[p.slice(1, -1)] = parts[i]));

    const form = body instanceof FormData;
    const all = {
      host: "app.test",
      ...(method === "GET" ? {} : { origin: "http://app.test" }),
      ...(body === undefined || form ? {} : { "content-type": "application/json" }),
      ...headers,
    };
    const request = new Request(url, {
      method,
      headers: Object.fromEntries(Object.entries(all).filter(([, v]) => v !== null)),
      body: body === undefined ? undefined : form || typeof body === "string" ? body : JSON.stringify(body),
    });
    const handlers = await import(`${pathToFileURL(join(api, ...pattern.split("/").slice(2), "route.ts")).href}?app=${app}`);
    const response = await currentRequest.run(request, () => handlers[method](request, { params: Promise.resolve(params) }));
    const text = await response.text();
    const json = response.headers.get("content-type")?.includes("json");
    return { status: response.status, body: json ? JSON.parse(text) : text, cookies: response.headers.getSetCookie() };
  };
}
