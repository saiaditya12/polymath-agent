export function authorize(
  set,
  manifest,
  account,
  { submit = false, finalize = false, platformTest = false } = {},
) {
  if (!set.eligible || set.week === 8 || set.week < 1 || set.week > 12)
    throw Error("Out-of-scope exercise.");
  if (manifest.account !== account)
    throw Error("Authorization belongs to another account alias.");
  const entry = manifest.exercises?.find(
    (e) => e.id === set.id && e.title === set.title,
  );
  if (
    !entry ||
    entry.ungraded !== true ||
    entry.collegeAuthorized !== true ||
    entry.aiAllowed !== true
  )
    throw Error(
      "This exact exercise lacks explicit authorization for ungraded AI-assisted practice.",
    );
  if (
    /\b(?:pop quiz|internal lab exam|formal examination|graded coursework|AI (?:is )?(?:prohibited|not allowed))\b/i.test(
      set.title + "\n" + (set.details || ""),
    )
  )
    throw Error("Exercise contains excluded activity/rule.");
  if (submit && entry.allowSubmit !== true)
    throw Error("Submission has not been authorized for this exercise.");
  if (platformTest && entry.allowPlatformRun !== true)
    throw Error(
      "Public platform runs require allowPlatformRun:true; they may persist drafts/status.",
    );
  if (finalize && entry.allowFinalize !== true)
    throw Error("Final submission has not been authorized.");
  return entry;
}
