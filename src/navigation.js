import { ORIGIN } from "./config.js";
import { assertIdentity } from "./browser.js";
import { extractQuestion, ensureQuestion } from "./extraction.js";
import { authorize } from "./policy.js";
import { showExercises, openSetDialog } from "./discovery.js";
export async function enterSet(
  page,
  set,
  manifest,
  account,
  { checkpoint = async () => {} } = {},
) {
  const permission = authorize(set, manifest, account);
  if (set.completed || !set.pending)
    throw Error("Exercise completed or not available to start.");
  const url = new URL(set.url, ORIGIN);
  if (url.origin !== ORIGIN || !/^\/exams\/[^/]+\/exam$/.test(url.pathname))
    throw Error("Unexpected practice link.");
  if (
    page.url() === url.href &&
    (await page.locator(".monaco-editor").isVisible())
  ) {
    await assertIdentity(page);
    return extractQuestion(page);
  }
  if (/\/exams\/[^/]+\/exam/.test(page.url()))
    throw Error(
      "Existing exam page must be reconciled before navigation; no refresh permitted.",
    );
  await showExercises(page);
  const dialog = await openSetDialog(page, set);
  if (
    await dialog.getByRole("link", { name: "View Report", exact: true }).count()
  )
    throw Error("Exercise is already completed; refresh discovery.");
  const start = dialog.getByRole("link", { name: "Start Exam", exact: true });
  const current = new URL(await start.getAttribute("href"), ORIGIN);
  if (current.href !== url.href)
    throw Error("Exercise link changed; refresh discovery.");
  await start.click();
  const terms = page.getByText("Exam Terms and Conditions", { exact: true });
  await Promise.race([
    page.locator(".monaco-editor").waitFor({ timeout: 60000 }),
    terms.waitFor({ timeout: 60000 }),
  ]);
  if (await terms.isVisible()) {
    const text = (await page.locator("body").innerText())
      .replace(/\s+/g, " ")
      .trim();
    const expected =
      'Exam Terms and Conditions Please read the following terms carefully before starting your exam. 1 Timer and Submission The exam timer starts once you click "Start Exam". The exam is automatically submitted when the timer reaches zero. 2 Technical Requirements Do not close the browser window or refresh the page during the exam. A stable internet connection is required throughout. I have read and agree to the terms and conditions Start Exam';
    if (!permission.allowTerms || text !== expected)
      throw Error(
        "Terms require manual review; only the explicitly allowed timer/connection terms can be accepted automatically.",
      );
    await checkpoint();
    await page.getByRole("checkbox").check();
    await page.getByRole("button", { name: "Start Exam", exact: true }).click();
  }
  try {
    await page.locator(".monaco-editor").waitFor({ timeout: 20000 });
  } catch {
    throw Error(
      "Editor not ready. If terms are shown, review and accept them manually only if AI practice is permitted, then resume.",
    );
  }
  await assertIdentity(page);
  await page.getByText(set.title, { exact: true }).waitFor();
  const q = await extractQuestion(page);
  if (set.total !== null && set.total !== q.total)
    throw Error("Question counts disagree between card and session.");
  return q;
}
export async function selectQuestion(page, n) {
  const old = await extractQuestion(page);
  if (n === old.number) return old;
  if (n < 1 || n > old.total) throw Error("Question out of range");
  await page.getByRole("button", { name: String(n), exact: true }).click();
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    const q = await extractQuestion(page);
    if (q.number === n && q.hash !== old.hash) return q;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw Error("Question navigation not verified.");
}
export async function saveQuestion(
  page,
  q,
  { checkpoint = async () => {}, timeout = 20000 } = {},
) {
  await checkpoint();
  await ensureQuestion(page, q);
  const last = q.number === q.total;
  const button = page.getByRole("button", {
    name: last ? "Save" : "Save and Next",
    exact: true,
  });
  // A fresh save notification is needed on the last question; existing toasts cannot qualify.
  const old = await page.evaluateHandle(
    () =>
      new Set(document.querySelectorAll('[role="status"],[data-sonner-toast]')),
  );
  const writes = [];
  const savePath = new URL(page.url()).pathname
    .replace(/^\/exams\//, "/api/exams/")
    .replace(/\/exam$/, "/save-exam");
  const observeResponse = async (response) => {
    const request = response.request(),
      u = new URL(response.url());
    if (
      ["POST", "PUT", "PATCH"].includes(request.method()) &&
      (u.hostname === "vnrvjiet.polymathai.co" ||
        u.hostname.endsWith(".polymathai.co"))
    )
      writes.push({
        method: request.method(),
        path: u.pathname,
        status: response.status(),
      });
    if (
      u.pathname === savePath &&
      u.origin === ORIGIN &&
      request.method() === "POST"
    ) {
      const body = await response.json().catch(() => null);
      let acknowledgment = body;
      for (
        let i = 0;
        i < 4 &&
        acknowledgment &&
        typeof acknowledgment === "object" &&
        "data" in acknowledgment &&
        !("success" in acknowledgment) &&
        !("message" in acknowledgment);
        i++
      )
        acknowledgment = acknowledgment.data;
      writes.push({
        saveAcknowledgment: true,
        status: response.status(),
        success:
          acknowledgment === true || acknowledgment === "success"
            ? true
            : acknowledgment?.success,
        message:
          typeof acknowledgment === "string"
            ? acknowledgment.slice(0, 200)
            : typeof acknowledgment?.message === "string"
              ? acknowledgment.message.slice(0, 200)
              : undefined,
        keys: acknowledgment && Object.keys(acknowledgment),
      });
    }
  };
  page.on("response", observeResponse);
  try {
    await button.click();
    const deadline = Date.now() + timeout;
    while (Date.now() < deadline) {
      await checkpoint();
      if (!last) {
        const next = await extractQuestion(page);
        if (next.number === q.number + 1 && next.hash !== q.hash) return next;
      } else {
        const messages = await old.evaluate((seen) =>
          [...document.querySelectorAll('[role="status"],[data-sonner-toast]')]
            .filter((e) => !seen.has(e))
            .map((e) => e.textContent),
        );
        if (
          messages.some((m) =>
            /saved successfully|successfully saved/i.test(m),
          ) ||
          writes.some(
            (w) =>
              w.saveAcknowledgment &&
              w.status >= 200 &&
              w.status < 300 &&
              w.success !== false &&
              (w.success === true ||
                /saved successfully|successfully saved/i.test(w.message || "")),
          )
        ) {
          await ensureQuestion(page, q);
          return q;
        }
      }
      await new Promise((r) => setTimeout(r, 100));
    }
    throw Error(
      "Save outcome could not be verified; do not retry submission automatically. Observed write responses: " +
        JSON.stringify(writes),
    );
  } finally {
    page.off("response", observeResponse);
    await old.dispose();
  }
}
export async function finalizeSet(
  page,
  set,
  manifest,
  account,
  progress,
  total,
  { checkpoint = async () => {} } = {},
) {
  authorize(set, manifest, account, { submit: true, finalize: true });
  if (
    !(progress.allAccepted
      ? progress.allAccepted(set.id, total)
      : progress.allPassed(set.id, total))
  )
    throw Error("Cannot finalize: not every question is verified and saved.");
  await checkpoint();
  await assertIdentity(page);
  await page.getByText(set.title, { exact: true }).waitFor();
  if (
    set.url &&
    new URL(page.url()).pathname !== new URL(set.url, ORIGIN).pathname
  )
    throw Error("Session URL changed; finalization cancelled.");
  await page.getByRole("button", { name: "Submit", exact: true }).click();
  const dialog = page.getByRole("alertdialog").or(page.getByRole("dialog"));
  const completed = page
    .getByText(
      /exam submitted!|your exam has been submitted successfully|exam submitted successfully|submission successful|exam completed/i,
    )
    .first();
  const next = await Promise.race([
    dialog.waitFor({ timeout: 30000 }).then(() => "dialog"),
    completed.waitFor({ timeout: 30000 }).then(() => "completed"),
  ]);
  if (next === "dialog") {
    const text = await dialog.innerText();
    if (!/submit/i.test(text)) throw Error("Unexpected finalization dialog");
    await dialog
      .getByRole("button", { name: /^(Submit|Confirm|Yes, Submit)$/i })
      .click();
  }
  // Never infer completion from clicking Submit.
  await completed.waitFor({ timeout: 30000 });
}

export function permitsSavedQuit(text) {
  const s = text.replace(/\s+/g, " ").trim();
  return (
    /\b(?:quit|exit|leave)\b/i.test(s) &&
    /\bprogress\b.{0,100}\b(?:will be saved|is saved|has been saved|saved automatically)\b/i.test(
      s,
    ) &&
    !/\b(?:not|never|won't|cannot|can't)\b.{0,30}\bsav|\b(?:discard|lost|lose|delete|submit|finaliz)/i.test(
      s,
    )
  );
}

export async function quitSet(
  page,
  set,
  manifest,
  account,
  { checkpoint = async () => {}, timeout = 20000 } = {},
) {
  authorize(set, manifest, account, { submit: true });
  await checkpoint();
  await assertIdentity(page);
  if (new URL(page.url()).pathname !== new URL(set.url, ORIGIN).pathname)
    throw Error("Wrong session; refusing Quit Exam.");
  await page.getByText(set.title, { exact: true }).waitFor({ timeout });
  const quit = page
    .getByRole("button", { name: /^(Quit Exam|Quit)$/i })
    .filter({ visible: true });
  if ((await quit.count()) !== 1)
    throw Error("Cannot identify a unique visible Quit Exam control.");
  await quit.click();
  const dialog = page.getByRole("alertdialog").or(page.getByRole("dialog"));
  await dialog.waitFor({ timeout });
  if (!permitsSavedQuit(await dialog.innerText()))
    throw Error(
      "Quit confirmation does not explicitly promise saved progress, or describes a different consequence. Session left unchanged.",
    );
  const confirm = dialog.getByRole("button", {
    name: /^(?:Quit(?: Exam)?|Yes,? Quit(?: Exam)?|Confirm(?: Quit)?|Save (?:and|&) (?:Quit|Exit))$/i,
  });
  if ((await confirm.count()) !== 1)
    throw Error("Cannot identify a unique quit confirmation.");
  await checkpoint();
  try {
    await confirm.click();
    await page.waitForFunction(
      (origin) =>
        location.origin === origin &&
        /^\/courses(?:\/|$)/.test(location.pathname) &&
        ![...document.querySelectorAll(".monaco-editor")].some(
          (e) => e.getClientRects().length,
        ),
      ORIGIN,
      { timeout },
    );
    await assertIdentity(page);
    return { closed: true, progressSaved: true, url: page.url() };
  } catch (error) {
    throw Object.assign(
      Error("Quit outcome is unverified; no next session may be opened.", {
        cause: error,
      }),
      { outcomeUnknown: true },
    );
  }
}
