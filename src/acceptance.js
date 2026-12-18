// Partial acceptance is deliberately limited to the authorized practice 9/10 case.
// Never rewrite the platform's passed flag or actual score.
export function submissionAcceptance(result) {
  if (!result || result.evaluation !== "submission" || result.fresh !== true)
    return null;
  const { passedCount: p, failedCount: f, total: t } = result;
  if (
    ![p, f, t].every(Number.isInteger) ||
    p < 0 ||
    f < 0 ||
    t <= 0 ||
    p + f !== t
  )
    return null;
  if (p === t && f === 0) return "full";
  return t === 10 && p === 9 && f === 1 ? "partial" : null;
}
export const savedStatus = (result) =>
  submissionAcceptance(result) === "partial" ? "saved-partial" : "saved";
export const isSaved = (status) => ["saved", "saved-partial"].includes(status);
export function retryLimit(value = 5) {
  const n = Number(value);
  if (!Number.isInteger(n) || n < 0 || n > 5)
    throw Error("Retries must be 0–5 additional attempts");
  return n;
}
export function candidateRank(stage, result) {
  const tests = result.tests || [];
  const p = result.passedCount ?? tests.filter((t) => t.passed).length;
  const t = result.total ?? tests.length;
  const valid =
    Number.isInteger(p) && Number.isInteger(t) && t > 0 && p >= 0 && p <= t;
  if (!valid) return 0;
  return ({ local: 1, public: 2, submission: 3 }[stage] || 0) * 2 + p / t;
}
