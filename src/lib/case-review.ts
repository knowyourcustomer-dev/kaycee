/**
 * case-review.ts: what has to be true before a case can be closed.
 *
 * The rules, from https://knowyourcustomer.com/developers/guide/#close-a-case
 *   1. The case is Ready.
 *   2. Every open step has an outcome. A person decides each one: PASSED or FAILED.
 *   3. `complete` is 100. Production updates it with every outcome. The sandbox
 *      keeps a fixed figure, so this app shows it and lets the API decide.
 *   4. Send the status "Closed". The decision is never sent. The API works it out
 *      from the steps and returns it as `caseDecision`.
 *
 * Pure functions, used by the close route and the review screen, so both apply
 * the same rule.
 */

export interface ReviewStep {
  name: string | null;
  status: string;
  caseStepId: number;
  isDeactivated?: boolean;
  isExcluded?: boolean;
}

export interface ReviewGroup {
  /** Null for steps that do not belong to a group. */
  group: string | null;
  steps: ReviewStep[];
}

/** The outcomes this app offers. */
export const STEP_OUTCOMES = ["PASSED", "FAILED"] as const;
export type StepOutcome = (typeof STEP_OUTCOMES)[number];

export function isStepOutcome(value: unknown): value is StepOutcome {
  return STEP_OUTCOMES.includes(value as StepOutcome);
}

const REVIEWED = new Set(["PASSED", "FAILED", "FALSEPOSITIVE", "NOTSPECIFIED"]);

/** The steps that somebody has to review. Deactivated steps do not need it. */
export function reviewableSteps(groups: ReviewGroup[]): ReviewStep[] {
  return groups.flatMap((g) => g.steps ?? []).filter((s) => !s.isDeactivated);
}

/** The steps that still need an outcome. An excluded AML match already has one. */
export function openSteps(groups: ReviewGroup[]): ReviewStep[] {
  return reviewableSteps(groups).filter(
    (s) => !s.isExcluded && !REVIEWED.has(String(s.status ?? "").toUpperCase()),
  );
}

/** Why the case cannot be closed yet, as a sentence for the screen, or null. */
export function whyNotClosable(
  common: { statusId?: number; status?: string },
  groups: ReviewGroup[],
): string | null {
  if (String(common.status ?? "").toLowerCase() === "closed") return "This case is already closed.";
  if (common.statusId !== 3) return "This case is still being built. Wait until it is ready, then review its steps.";
  if (reviewableSteps(groups).length === 0) return "The API returned no steps for this case, so there is nothing to review yet.";
  const open = openSteps(groups).length;
  if (open === 0) return null;
  return open === 1
    ? "1 step still needs an outcome. Mark it passed or failed, then close the case."
    : `${open} steps still need an outcome. Mark each one passed or failed, then close the case.`;
}

/** `complete` as a number from 0 to 100, or null when the API did not send one. */
export function completeness(common: { complete?: unknown } | null): number | null {
  const value = common?.complete;
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/** "UltimateBeneficialOwnersScaffolds" -> "Ultimate beneficial owners". */
export function readableName(name: string | null, unnamed = "No name"): string {
  if (!name) return unnamed;
  if (name.startsWith("WarnTextFor")) return "Missing information warning";
  const words = name
    .replace(/Scaffolds$/, "")
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .trim();
  return words.includes(" ") && !name.includes(" ")
    ? words.charAt(0) + words.slice(1).toLowerCase()
    : words;
}
