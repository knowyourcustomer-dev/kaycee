"use client";

/**
 * ReviewPanel.tsx: the bank's review. A person marks each step of the case
 * passed or failed, then closes the case.
 *
 * Production closes a case only when every step has an outcome, so this screen
 * asks for them. There is deliberately no "pass all" button: the outcomes are
 * the review, and the API works the decision out from them.
 *
 * Only staff may use this screen. The routes behind it check that: see
 * src/server/access.ts. Hiding the screen is not enough.
 *
 * For an AML match that is a false positive, the API can also exclude the match:
 * see docs/EXTENDING.md.
 */

import AmlPanel from "./AmlPanel";
import { useCallback, useEffect, useState } from "react";
import { bff } from "@/lib/bff-fetch";
import {
  STEP_OUTCOMES,
  completeness,
  openSteps,
  readableName,
  reviewableSteps,
  whyNotClosable,
  type ReviewGroup,
  type StepOutcome,
} from "@/lib/case-review";

const LABELS: Record<StepOutcome, string> = { PASSED: "Passed", FAILED: "Failed" };

const OLD_LIST = "The list could not be read again, so it may be out of date.";
const messageOf = (e: unknown) => (e instanceof Error ? e.message : String(e));

interface Props {
  caseId: number;
  /** The case's common block, as last read. */
  common: any;
  onCommon: (common: any) => void;
  onClosed: (common: any) => void;
  /** Who a step is about, by caseStepId (from the org chart). */
  people: Record<number, string>;
  log: (text: string) => void;
}

export default function ReviewPanel({ caseId, common, onCommon, onClosed, people, log }: Props) {
  const [groups, setGroups] = useState<ReviewGroup[] | null>(null);
  const [aml, setAml] = useState<any | null>(null);
  const [busy, setBusy] = useState<number | "load" | "close" | null>("load");
  const [error, setError] = useState<string | null>(null);

  /** Read the steps and the AML matches together, so nobody reviews a step without its match. */
  const load = useCallback(async () => {
    const [steps, matches, detail] = await Promise.all([
      bff<ReviewGroup[]>(`/api/cases/${caseId}/steps`),
      bff<any>(`/api/cases/${caseId}/aml`),
      bff<any>(`/api/cases/${caseId}`),
    ]);
    setGroups(steps);
    setAml(matches);
    onCommon(detail.caseDetail.details.common);
  }, [caseId, onCommon]);

  /**
   * Run one action, and show why it failed next to the buttons. After a change, read the case
   * again, also when the change failed: a colleague may have changed it. Say so when that
   * reading fails, because the outcomes on the screen can then be old.
   */
  const run = useCallback(async (what: number | "load" | "close", action: () => Promise<void>) => {
    setBusy(what);
    setError(null);
    let problem = await action().then(() => null, messageOf);
    if (typeof what === "number" || (what === "close" && problem)) {
      const unread = await load().then(() => null, messageOf);
      if (unread) {
        problem = problem
          ? `${problem} ${OLD_LIST}`
          : `The outcome was saved. ${OLD_LIST} ${unread}`;
      }
    }
    setError(problem);
    setBusy(null);
  }, [load]);

  const start = useCallback(() => run("load", load), [run, load]);

  const readAgain = () =>
    run("load", () => load().catch((e) => Promise.reject(new Error(`${OLD_LIST} ${messageOf(e)}`))));

  useEffect(() => {
    start();
  }, [start]);

  const setOutcome = (stepId: number, outcome: StepOutcome) =>
    run(stepId, async () => {
      log(`PATCH /v2/CaseSteps/${caseId}/status/${stepId} { status:"${outcome}" }`);
      await bff(`/api/cases/${caseId}/steps/${stepId}`, {
        method: "POST",
        body: JSON.stringify({ outcome }),
      });
    });

  const close = () =>
    run("close", async () => {
      log(`PATCH /v2/Companies/${caseId}/status { status:"Closed" }`);
      let r: any;
      try {
        r = await bff<any>(`/api/cases/${caseId}/close`, { method: "POST" });
      } catch (failure) {
        // The case can be closed even when the answer was lost, or by a colleague. Look
        // before showing the error.
        r = await bff<any>(`/api/cases/${caseId}`).catch(() => null);
        if (r?.caseDetail?.details?.common?.status !== "Closed") throw failure;
      }
      const c = r.caseDetail.details.common;
      log(`case ${caseId} ${c.status} · caseDecision=${c.caseDecision ?? "(none)"}`);
      onClosed(c);
    });

  if (!groups) {
    return (
      <>
        {error ? <div className="callout warn" role="alert">{error}</div> : <p className="muted">Loading the steps…</p>}
        {error && (
          <button className="btn secondary" onClick={start} disabled={busy !== null}>
            Try again
          </button>
        )}
      </>
    );
  }

  const total = reviewableSteps(groups).length;
  const open = openSteps(groups).length;
  const reason = whyNotClosable(common ?? {}, groups);
  const complete = completeness(common);

  return (
    <div>
      <AmlPanel aml={aml} />
      <p>
        <strong>
          {total - open} of {total} steps have an outcome.
        </strong>{" "}
        <span className="muted">
          {complete === null ? "The API did not report how complete the case is." : `The API reports the case as ${complete}% complete.`}
        </span>
      </p>

      {groups.map((g) => {
        const steps = reviewableSteps([g]);
        if (steps.length === 0) return null;
        return (
          <section key={g.group} aria-label={readableName(g.group, "Steps without a group")}>
            <h3 className="review-group">{readableName(g.group, "Steps without a group")}</h3>
            {steps.map((s) => {
              const name = readableName(s.name, "Step without a name") + (people[s.caseStepId] ? `: ${people[s.caseStepId]}` : "");
              return (
                <div className="review-step" key={s.caseStepId}>
                  <span>
                    {name}
                    {s.isExcluded && <span className="muted"> (excluded match)</span>}
                  </span>
                  <span className="review-buttons" role="group" aria-label={`Outcome for ${name}`}>
                    {STEP_OUTCOMES.map((o) => (
                      <button
                        key={o}
                        className={`btn secondary ${s.status === o ? `chosen-${o.toLowerCase()}` : ""}`}
                        aria-pressed={s.status === o}
                        disabled={busy !== null}
                        onClick={() => setOutcome(s.caseStepId, o)}
                      >
                        {LABELS[o]}
                      </button>
                    ))}
                  </span>
                </div>
              );
            })}
          </section>
        );
      })}

      {open === 0 && complete !== null && complete < 100 && (
        <div className="callout">
          Every step has an outcome, but the API reports {complete}%. In production that figure must be 100
          before a case can be closed. The sandbox keeps a fixed figure. You can still send the request: the
          API decides.
        </div>
      )}
      {error && (
        <div className="callout warn">
          <p role="alert">{error}</p>
          <button className="btn secondary" onClick={readAgain} disabled={busy !== null}>
            Read the list again
          </button>
        </div>
      )}

      <div className="row" style={{ marginTop: 16 }}>
        <button className="btn" onClick={close} disabled={busy !== null || reason !== null}>
          {busy === "close" ? "Closing…" : "Close the case"}
        </button>
        <span className="muted" style={{ fontSize: 13 }}>
          {reason ?? "The API works out the decision from these outcomes."}
        </span>
      </div>
    </div>
  );
}
