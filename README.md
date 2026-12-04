# Kaycee: SME business onboarding sample app

Kaycee is a runnable sample application that shows how to build a customer facing
**SME business onboarding** flow on top of the [Know Your Customer](https://knowyourcustomer.com/developers)
**KYB and UBO API**. It walks a new business customer through opening an account:
find the company, answer an onboarding questionnaire, verify the people who own
and control it, screen them for AML, submit, and then, as the bank, review and
close the case. It runs against a **free
sandbox**, so you can try the whole journey with no cost and no commitment.

It is built to be forked. The entire API surface lives in one typed client file,
the journey is one readable component, and the extension points are marked in the
code. The goal is simple: read it in twenty minutes, then start replacing the
sample code with yours.

Topics: **KYB** (Know Your Business), **KYC**, **UBO** (ultimate beneficial
ownership), business onboarding, beneficial ownership resolution, AML screening,
company verification, webhooks, developer sandbox.

![Kaycee onboarding journey: opening a business account against the Know Your Customer KYB API](docs/screenshot.png)

## Quickstart

Requires Node.js 20.9 or later to run the app (the image dependency `sharp`
declares `engines.node >=20.9.0`); running the test suite (`npm test`) needs
Node.js 22.18 or later, because the tests import the TypeScript sources
directly through Node's native type stripping.

1. Request free sandbox access at
   <https://knowyourcustomer.com/developers/access/>. You will be emailed a
   `client_id` and `client_secret`.
2. Run the app:

   ```bash
   cp .env.example .env
   npm install
   npm run dev
   ```

   The copied `.env` sets the sandbox address. Without it you can still apply, but
   the bank review refuses to work.

3. Open <http://localhost:3000> and paste your credentials into the **connect
   screen**. The whole journey then runs against **your own sandbox tenant**:
   the same cases you see when you call the API directly or use the developer
   tools on the portal.

Your secret is sent once to the app server, sealed into an encrypted, HttpOnly
session cookie, and is never stored in the browser or returned to it.

Alternatively, set `SANDBOX_CLIENT_ID` / `SANDBOX_CLIENT_SECRET` in `.env` and
the app starts already connected as that tenant (useful for a private
deployment). There is no anonymous demo tenant: credentials are yours to bring,
and one credential works across every surface.

## What you can create

The sandbox is preloaded with companies and individuals you can create and run,
including synthetic scenario cases (for example a PEP match or a long processing
delay) and real companies drawn from live registries. The full list is on the
[sandbox test cases](https://knowyourcustomer.com/developers/test-cases/) page.
You create a company by searching for it and then creating it by its exact name.

## The journey

0. **Connect**: paste your sandbox `client_id` and `client_secret` (skipped when
   the deployment carries its own credentials in the environment).
1. **Identify** the company by name or registration number and country.
2. **Confirm** the entity, which creates the case and starts the asynchronous
   build.
3. **Your details**: the onboarding questionnaire, attached to the case as a note.
4. **Verifying**: the journey flips to ready on the **`CaseReady` webhook
   event** when the app has a public URL (the recommended integration, matching
   how the real product notifies you), and **falls back to polling** when it
   does not. A developer view shows the raw API calls, status transitions, and
   received webhook events.
5. **Documents**: identity documents for every individual who controls the
   company (over 25 percent effective ownership, or the directors plus the
   largest controller if none reach 25 percent). Only natural persons get an ID
   row; a corporate shareholder never does (its corporate documents live on the
   company case). Plus a board resolution.
6. **Review**: in the developer view, bank staff see the automatic AML screening
   result, mark each step of the case passed or failed, and close the case. The
   customer sees that the application is under review. Without a staff login this
   works against the sandbox only: see [Who may do what](#who-may-do-what).
7. **Done**: the customer sees the outcome the API returned, and the close report
   is available in the developer view.

A **developer view** toggle (top right, default on) reveals the API debug stream
(including live webhook events), the bank review and the close report. It is a demo affordance,
not authentication. Turn it off to see the customer-facing journey on its own.

## Who may do what

The routes in `src/app/api` can read a customer's case, approve its steps and close
it. Anyone who can open the app can call them directly, so **a login page in front of
the screens does not protect them**. Each route checks the caller on the server
(`src/server/access.ts`):

| Caller | May do |
|---|---|
| Staff | Everything: steps, AML results, documents, report, review and close |
| The applicant who started the case in this browser | See its progress, structure and members, add the questionnaire, upload documents. No risk rating, AML results or decision |
| Everyone else | Search for a company and start an application |

Requests from other websites are refused.

**The app has no staff login.** You connect your own in one function,
`src/server/staff-login.ts`. Until you do, staff routes refuse every request, except
when `SANDBOX_BASE_URL` is exactly `https://api.knowyourcustomer.dev`. There, the cases
are test data, so anyone who opens the app can review and close them. Do not put real
customer data in the sandbox.

## Closing a case

Production closes a case only when all of this is true
([guide](https://knowyourcustomer.com/developers/guide/#close-a-case)):

1. The case is Ready.
2. Every open step has an outcome. Here a person chooses each one, and there is
   no "pass all" button: the outcomes are the review.
3. `complete` is 100. Production updates it with every outcome.

Then the app sends `{"status":"Closed"}`. No other word closes a case in
production, and you never send a decision. The API works it out from the steps and
returns it as `caseDecision`. Which failed steps count depends on your account's
settings, so show what came back instead of working it out yourself.

The sandbox is less strict ([differences](https://knowyourcustomer.com/developers/fidelity/#close-reopen)). It keeps `complete` at a fixed figure, so the app shows
the figure, refuses to close while a step is open, and leaves the rest to the API.
If the API refuses, the reason is shown next to the button. The sandbox also counts
every failed step, including a warning about missing information. Cropwell Bishop
Creamery Limited has such a warning, so it closes there as `Denied` even when you
pass every other step.

## Webhooks or polling (both included, deliberately)

The real Know Your Customer product notifies integrators with **webhooks**, so
this sample consumes case events the same way, and that is the pattern to copy:

- **Webhook mode** (set `APP_PUBLIC_URL` to this app's own public origin,
  reachable by the sandbox): on case creation the app idempotently registers a
  subscription for `CaseReady`, `DocumentUploaded`, `AmlMatch` and `CaseClosed`,
  deduplicated by callback URL. The sandbox POSTs events to
  `/api/webhooks/callback?t=<token>`; the token, derived from `SESSION_SECRET`,
  authenticates deliveries. The journey flips on `CaseReady`, with a slow direct
  status check as a safety net so a lost delivery can never wedge it.
- **Polling mode** (no `APP_PUBLIC_URL`, for example a local clone the sandbox
  cannot reach): the journey polls the case status every few seconds. Kept fully
  working and marked in the source as the documented alternative.

If subscription creation fails, the app logs it and falls back to polling:
webhooks being unavailable never breaks the journey.

## How it is built

The browser never sees a credential. All API calls go through the Next.js server
route handlers (a backend-for-frontend), which hold the credential, broker a
short-lived bearer token, and proxy the `/v2` API.

```
src/
  lib/brand.ts          re-brand here (name, tagline, theme, one file)
  lib/api-types.ts      shared types, countries, sample companies, questionnaire bands
  lib/ubo.ts            who must verify ID: over-25% owners, else directors + largest
  lib/member-resolve.ts individuals-only member-to-case resolution (ID documents
                        route to the person's own case; corporate members never
                        get ID rows)
  lib/case-review.ts    what must be true before a case can be closed
  lib/api-error.ts      turns an API refusal into a sentence for the screen
  lib/bff-fetch.ts      browser to our own /api/* (never the API directly)
  server/
    config.ts           configuration (base URL, optional credentials, APP_PUBLIC_URL)
    auth.ts             token broker: BYO sealed-cookie session or static env credentials
    session-seal.ts     encrypts the connect-your-sandbox session cookie (AES-256-GCM)
    kyc-client.ts       the API map: one typed method per API call
    webhooks.ts         webhook subscription lifecycle (idempotent ensure, URL dedupe)
    event-store.ts      in-memory received-events buffer (single replica; see comments)
    callback-token.ts   shared-secret token for the callback URL
    access.ts           who may call which route
    staff-login.ts      connect your own staff login here
    applicant-view.ts   the parts of a case an applicant may see
    errors.ts           the messages that may reach the screen
    bff.ts              thin error-translation helper
  app/
    api/...             the backend-for-frontend route handlers
    page.tsx            the page
  components/
    Journey.tsx         the whole onboarding journey in one file
    OrgChart.tsx        recursive ownership-tree renderer
    AmlPanel.tsx        AML screening view, read-only
    ReviewPanel.tsx     the bank review: an outcome for each step, then close
```

See [`docs/EXTENDING.md`](docs/EXTENDING.md) for the marked extension points
(self-service signup gate, ongoing monitoring, individual cases, your own user
auth, persistence, design system, and replacing the backend-for-frontend with
your own gateway).

## Configuration

Copy `.env.example` to `.env`.

| Variable | Default | Purpose |
|---|---|---|
| `SANDBOX_BASE_URL` | `https://api.knowyourcustomer.dev` | The API base URL (the free public sandbox). Set it, even to the default: the review works without a staff login only when it is set to exactly this address. |
| `SANDBOX_CLIENT_ID` / `SANDBOX_CLIENT_SECRET` | blank | Optional. Your own credentials from the [access request](https://knowyourcustomer.com/developers/access/). Set both for an always-connected deployment; leave blank and each visitor connects their own on the connect screen. |
| `SANDBOX_SCOPE` | `PublicApi` | OAuth scope. |
| `SESSION_SECRET` | insecure dev fallback | Server key sealing pasted credentials into the HttpOnly cookie, deriving the webhook callback token, and signing the cookie that lets an applicant continue with their case. Set a long random string in any real deployment: `.env.example` has a command that makes one. Values shorter than 32 characters are refused. |
| `APP_PUBLIC_URL` | blank | This app's own public origin. Set it and case events arrive via webhooks; leave it blank and the journey polls. |
| `SANDBOX_TOKEN_URL` | derived | Optional token-endpoint override when auth lives on a separate host. |

## Going to production

This needs code as well as configuration.

1. **Connect your staff login** in `src/server/staff-login.ts`. Without it, nobody can
   review or close a case there. Putting a login in front of the screens is not enough.
   Then give your staff a page that opens a submitted case: this sample shows the review
   only in the browser that made the application
   ([how](docs/EXTENDING.md#0c-the-bank-review)).
2. **Add your applicants' login or sign-up,** and a limit on how many searches and
   cases one visitor can start. Both are open to everyone in this sample, and a
   production case can cost money.
3. Set `SESSION_SECRET` to a long random string (`.env.example` has a command that
   makes one). Anyone who can guess it can open another applicant's case.
4. Point `SANDBOX_BASE_URL` at the live Know Your Customer Public API and set your real
   credentials. The typed client does not change.
5. Test the journey again: your account's settings can add rules, for example
   properties that must be filled in before a case can be closed.

## Links

- Developer portal: <https://knowyourcustomer.com/developers>
- Request sandbox credentials: <https://knowyourcustomer.com/developers/access/>
- API reference: <https://knowyourcustomer.com/developers/api-reference/>
- Free sandbox: <https://knowyourcustomer.com/developers/sandbox/>
- Sandbox test cases: <https://knowyourcustomer.com/developers/test-cases/>

## License

MIT. See [`LICENSE`](LICENSE). Copyright 2026 Know Your Customer Limited.

## Notes

- No charges. Sandbox cases come from a preloaded catalogue; nothing calls a live
  registry or incurs a fee.
- Sandbox credentials are time-limited. When they expire the app surfaces a
  clear message and the connect screen; request fresh credentials from the
  developer portal. The app never silently switches you to a different tenant.
- The sandbox is for evaluation and development. Sandbox data and reports are not
  for production compliance use.
- This is a readable reference, not a production-hardened product. Session state
  is in-process and the webhook event buffer is single-replica; see
  `docs/EXTENDING.md`.
