import { createHash } from "node:crypto";
import { assertIdentity, gotoCourse, bindAccount } from "./browser.js";
export function parseSet(title, text = "") {
  const m = title.match(
    /^Week\s+(\d+)\s*[—–-]\s*(Easy|Medium|Hard|Practice)$/i,
  );
  if (!m) return null;
  const week = +m[1],
    difficulty = m[2].toLowerCase();
  return {
    id: createHash("sha256")
      .update("PPS:" + title)
      .digest("hex")
      .slice(0, 16),
    title,
    week,
    difficulty,
    total: Number(text.match(/(\d+)\s+questions/i)?.[1]) || null,
    eligible: week >= 1 && week <= 12 && week !== 8,
  };
}
export async function showExercises(page) {
  await gotoCourse(page);
  await page.getByRole("tab", { name: /^Exercises/ }).click();
  await page
    .locator(
      '[role="button"][aria-haspopup="dialog"][aria-label^="Week "]:visible',
    )
    .first()
    .waitFor({ timeout: 60000 });
  await assertIdentity(page, { course: true });
}
export async function discover(
  page,
  {
    weeks,
    difficulties,
    inspect = false,
    checkpoint = async () => {},
    paths,
  } = {},
) {
  await showExercises(page);
  if (paths) await bindAccount(page, paths);
  const cards = await page
    .locator(
      '[role="button"][aria-haspopup="dialog"][aria-label^="Week "]:visible',
    )
    .evaluateAll((es) =>
      es.map((e) => ({
        title: e.getAttribute("aria-label"),
        text: e.innerText,
      })),
    );
  const sets = cards
    .map((c) => parseSet(c.title, c.text))
    .filter(Boolean)
    .filter(
      (s) =>
        s.eligible &&
        (!weeks || weeks.includes(s.week)) &&
        (!difficulties || difficulties.includes(s.difficulty)),
    );
  if (new Set(sets.map((s) => s.id)).size !== sets.length)
    throw Error("Duplicate exercise titles; cannot identify sets safely.");
  const order = ["easy", "medium", "hard", "practice"];
  sets.sort(
    (a, b) =>
      a.week - b.week ||
      order.indexOf(a.difficulty) - order.indexOf(b.difficulty),
  );
  for (const set of sets) {
    await checkpoint();
    if (inspect) {
      await openSetDialog(page, set);
      const d = page.getByRole("dialog");
      set.completed =
        (await d.getByText("View Report", { exact: true }).count()) > 0;
      set.pending =
        (await d.getByText("Start Exam", { exact: true }).count()) > 0;
      set.details = await d.innerText();
      set.url = await d
        .getByRole("link", { name: /^(Start Exam|View Report)$/ })
        .getAttribute("href");
      await d.getByRole("button", { name: "Close", exact: true }).click();
    } else set.completed = null;
  }
  return sets;
}
export async function openSetDialog(page, set) {
  await assertIdentity(page, { course: true });
  await page.getByRole("button", { name: set.title, exact: true }).click();
  const d = page.getByRole("dialog");
  await d.waitFor();
  if (!(await d.getByRole("heading").innerText()).startsWith(set.title))
    throw Error("Wrong exercise dialog");
  await d
    .getByRole("link", { name: /^(Start Exam|View Report)$/ })
    .waitFor({ timeout: 30000 });
  return d;
}
