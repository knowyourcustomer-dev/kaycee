# Extending this reference app

This app is a **customer-facing SME corporate account-opening journey**.
Everything below is either a deliberate scope boundary or a place we expect a
bank to plug its own systems in. Each has a clear home in the code.

## 0. The internal view (demo affordance, not auth)

The top-right **Internal view** toggle (default ON) reveals the API debug stream,
the bank review and the close-report download. It is **not authentication**: it's a demo
control so a reviewer can see the raw sandbox traffic and the resulting report.
The toggle protects nothing. What a caller may do is decided on the server, in
`src/server/access.ts`. Lives in `src/components/Journey.tsx` (`internalView`).

## 0b. Who must verify ID (the ownership rule)

`src/lib/ubo.ts` decides which people are asked for an identity document from the
org chart: every individual with **> 25% effective ownership**; if none reach
25%, the **directors plus the single largest-control individual**; deduplicated
by name. Adjust the threshold or the fallback there. The heuristic for
"individual vs company" is a name/role check — tighten it for your jurisdictions.
`src/lib/member-resolve.ts` then routes each person to their own individual
member case (by `member.caseCommonId`, never by display name) and filters to
**natural persons only** — a corporate member (memberType "Company" /
`entityName`) never gets a photo-ID row, even when it carries a case id.

## 0c. The bank review

`src/components/ReviewPanel.tsx` asks for an outcome for each step and then closes
the case; `src/lib/case-review.ts` holds the rules. Only staff may use it, and the
routes behind it check that (section 5).

**Build your staff their own screen.** To keep the demo in one place, this app shows the
review only in the browser that made the application. Your reviewers work in their own
browser, so they need a page that lists the submitted cases and opens one by its id.
`ReviewPanel` takes a `caseId` and can be used there. Show the evidence for each step
beside it (`GET /v2/CaseSteps/{id}/details/{stepId}`). Do not replace it with a loop that
passes every step: the case would close without a review.

- **False-positive AML match:** `PATCH /v2/CaseSteps/{id}/exclude/{stepId}` with
  `{"isExcluded": true}`, where `stepId` is the `caseStepId` of the match. An
  excluded match has an outcome.
- **Reopen:** `PATCH /v2/Companies/{id}/status` with `{"status": "Open"}`. It
  clears the decision. `caseReopenType` `1` reopens only the case itself, and the
  default `0` also reopens its members.

Rules and error messages: <https://knowyourcustomer.com/developers/guide/#close-a-case>.

## 1. Where credentials come from (no auto-provisioning)

Credentials are always the user's own, issued through the **developer-portal
access request** (<https://knowyourcustomer.com/developers/access/>): pasted on
the connect screen (sealed into an encrypted HttpOnly cookie — `session-seal.ts`)
or set in the environment for a static deployment. `src/server/auth.ts` is the
whole token broker; there is deliberately **no** anonymous/auto-provision path,
so a fork inherits the correct posture by default. If your bank fronts this app
with its own identity layer, mint or look up the tenant credentials there and
inject them via the same two seams (cookie or env).

## 1b. Webhooks vs polling (how the app learns a case is ready)

`src/server/webhooks.ts` registers the subscription (idempotent, deduped by
callback URL); `src/app/api/webhooks/callback/route.ts` receives deliveries
(URL-token authenticated — deliveries carry no auth headers, by design);
`src/server/event-store.ts` buffers them (in-memory, single replica — swap for
Redis or push-to-client in production); `Journey.tsx` flips to ready on the
`CaseReady` event, with a slow direct status check as the safety net. Without
`APP_PUBLIC_URL` the journey uses the classic **polling** loop instead — kept
in `Journey.tsx` as the documented alternative for apps the platform cannot
reach.

## 2. Live monitoring — intentionally excluded

Ongoing/perpetual monitoring (`lm-cases`, `lm-alerts`, `lm-alerts-action`) is
**not part of this sample by design**. Banks typically run ongoing monitoring as
a separate workflow owned by a different team, so including it here would widen
the surface a reader has to absorb before they understand onboarding. The
sandbox API supports it; add it as a separate "monitoring" example or screen if
you need it. The pattern mirrors the case endpoints already in `kyc-client.ts`.

## 3. Individual (person) cases

The corporate journey is the headline. Person cases are a near-clone:
`POST /v2/Individuals`, then poll, members, steps, AML, review, close: the same shape
as companies. Add the methods to `kyc-client.ts` and reuse the journey
components.

## 4. Step notes, user assignment, review dates

Operational niceties supported by the API but out of v1 scope:
- step notes — `/v2/CaseStepNotes`
- user assignment — assign a case to a user
- review-date scheduling — `PUT /v2/Companies/{id}/review-date`

## 5. Your own user authentication

This app signs in to the KYC API (OAuth2 client credentials, on the server). It has
**no login for people**. A login in front of the screens is not enough: anyone who can
reach `/api/*` can call those routes without opening a screen, and the routes use your
API credentials. The routes have to ask who is calling.

**Staff.** Replace `null` in `src/server/staff-login.ts` with a function that checks
your staff session on the server and returns the person, or `null`. It must not accept
an applicant's login. Every staff route then asks it. Until you do, staff routes work
against the sandbox only, where the cases are test data.

**Applicants.** Creating a case gives that browser a signed cookie for it, valid for 48
hours. With it, the applicant can continue with that case and no other. It is not a
login: somebody else on the same computer has the same access. When your applicants
sign in, replace `startedHere` in `src/server/access.ts` with your own record of who
owns the case.

**Routes you add.** Start each one with `requireStaff`, `requireCase` or
`requireSameSite`, and add it to the list in `tests/access.test.mjs`. The test fails for
a route that is not on the list. `src/server/applicant-view.ts` lists what an applicant
may see.

If your own gateway replaces these routes (section 7), it needs the same checks.

Searching and starting a case are open to everyone. Add a sign-up and a limit before you
use real credentials.

## 6. Persistence

There is no database. The journey is session-scoped in the browser. Add your
case-list persistence where you'd expect — a `cases` table keyed by
`caseCommonId`, populated as you create cases.

## 7. Replace the BFF with your gateway

`src/app/api/*` is a **thin** backend-for-frontend: hold the secret, broker the
token, proxy `/v2`. It is a pattern, not a framework. In production a bank
routes these calls through its own API gateway. Token/credential state here is
in-process memory (`auth.ts`): each instance requests its own token and reuses it
until shortly before it expires. With many instances, move it to a shared cache
(e.g. Redis), because the API limits how many tokens you may request in a minute.

## 8. Replace the design system

All brand tokens (name, tagline, colours, font) live in `src/lib/brand.ts`.
Components use CSS variables published from there. Swap `brand.ts` to re-skin;
swap the components in `src/components/` to change layout.

## Sandbox limitations (documented, not hidden)

- **AML-only / import paths are refused** by the sandbox by design
  (`POST /v2/Companies/import` and AML-only processing types return a documented
  refusal). Don't build screens that assume they work.
- **Closing a case is less strict than in production.** The sandbox closes a case
  with open steps and keeps `complete` at a fixed figure. This app follows the
  production rules in both. See <https://knowyourcustomer.com/developers/fidelity/#close-reopen>.
- **No live registry, no fees.** Cases come from a pre-loaded catalogue.
- **Sandbox credentials expire** (48h). A `401`/`410` surfaces as a clear
  "re-connect" message — the app never silently swaps you onto a different
  tenant. Request fresh credentials from the developer portal.
