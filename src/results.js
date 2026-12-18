import { ensureQuestion } from "./extraction.js";
async function visibleCases(page) {
  return page.evaluate(() =>
    [...document.querySelectorAll("h3")]
      .filter(
        (h) =>
          /^Test Case \d+$/.test(h.textContent.trim()) &&
          h.getClientRects().length,
      )
      .map((h) => {
        const card = h.closest(".rounded-xl");
        const field = (name) => {
          const label = [...(card?.querySelectorAll("span") || [])].find(
            (e) => e.textContent.trim() === name,
          );
          return label?.nextElementSibling?.textContent ?? null;
        };
        return {
          input: field("Input"),
          expected: field("Expected Output"),
          actual: field("Your Output"),
        };
      }),
  );
}
export function parseResults(text, expected = null) {
  const p = text.match(/Passed:\s*(\d+)/i),
    f = text.match(/Failed:\s*(\d+)/i),
    t = text.match(/Total:\s*(\d+)/i);
  if (!p || !f || !t) return { passed: false, terminal: false, text };
  const passedCount = +p[1],
    failedCount = +f[1],
    total = +t[1];
  const valid =
    total > 0 &&
    passedCount + failedCount === total &&
    (expected === null || total === expected);
  return {
    passed: valid && failedCount === 0 && passedCount === total,
    terminal: valid,
    passedCount,
    failedCount,
    total,
    text,
  };
}
export async function runPlatform(
  page,
  q,
  { submit = false, checkpoint = async () => {}, timeout = 60000 } = {},
) {
  await checkpoint();
  await ensureQuestion(page, q);
  const name = submit ? "Submit Code" : "Compile and Run";
  const button = page.getByRole("button", { name, exact: true });
  if (!(await button.isEnabled()))
    throw Error("Another evaluation is in progress.");
  const beforeText = await page
    .getByText("Test Case Results", { exact: true })
    .evaluate((h) => h.parentElement.parentElement.innerText);
  const before = parseResults(beforeText);
  const beforeCases = await visibleCases(page);
  // Observe only public DOM changes; never inspect hidden test APIs.
  const watcher = await button.evaluateHandle((b, actionName) => {
    const state = {
      busy: false,
      finished: false,
      resultChanged: false,
      observer: null,
      transitions: [],
    };
    state.observer = new MutationObserver((records) => {
      const buttons = [...document.querySelectorAll("button")];
      const active = buttons.find((e) => e.textContent.trim() === actionName);
      const loading = buttons.find((e) =>
        /^(?:Compiling|Running|Submitting|Evaluating)/i.test(
          e.textContent.trim(),
        ),
      );
      const snapshot = buttons
        .filter((e) => /Compile|Run|Submit|Evaluat/i.test(e.textContent))
        .map((e) => ({
          text: e.textContent.trim(),
          disabled: e.disabled,
          spinner: !!e.querySelector(".animate-spin"),
        }));
      const signature = JSON.stringify(snapshot);
      if (
        state.transitions.at(-1) !== signature &&
        state.transitions.length < 20
      )
        state.transitions.push(signature);
      if (active?.disabled || loading || active?.querySelector(".animate-spin"))
        state.busy = true;
      for (const r of records)
        if (
          r.target === b &&
          r.attributeName === "disabled" &&
          r.oldValue !== null
        )
          state.busy = true;
      {
        state.finished =
          !!active &&
          !active.disabled &&
          !loading &&
          !active.querySelector(".animate-spin");
        const heading = [...document.querySelectorAll("h3")].find(
          (e) => e.textContent.trim() === "Test Case Results",
        );
        const resultRoot = heading?.parentElement?.parentElement;
        for (const r of records) {
          const target =
            r.target.nodeType === 1 ? r.target : r.target.parentElement;
          if (
            r.type !== "attributes" &&
            target &&
            resultRoot &&
            (resultRoot.contains(target) ||
              [...r.addedNodes].some(
                (n) =>
                  n.nodeType === 1 &&
                  (n === resultRoot || n.contains(resultRoot)),
              ))
          )
            state.resultChanged = true;
        }
      }
    });
    state.observer.observe(document.body, {
      subtree: true,
      childList: true,
      characterData: true,
      attributes: true,
      attributeOldValue: true,
    });
    return state;
  }, name);
  try {
    await button.click();
    const deadline = Date.now() + timeout;
    while (Date.now() < deadline) {
      await checkpoint();
      const state = await watcher.evaluate((s) => ({
        busy: s.busy,
        finished: s.finished,
        resultChanged: s.resultChanged,
      }));
      if (state.finished && state.resultChanged) {
        const text = await page
          .getByText("Test Case Results", { exact: true })
          .evaluate((h) => h.parentElement.parentElement.innerText);
        const result = parseResults(text, submit ? null : q.testCases.length);
        if (submit && /hidden tests are not run here/i.test(text)) {
          await new Promise((r) => setTimeout(r, 100));
          continue;
        }
        const cases = await visibleCases(page);
        const norm = (s) => s?.replace(/\r\n/g, "\n");
        const casesMatch =
          cases.length === q.testCases.length &&
          cases.every(
            (c, i) =>
              norm(c.input) === norm(q.testCases[i].input) &&
              norm(c.expected) === norm(q.testCases[i].output),
          );
        const differentCases =
          beforeCases.length > 0 &&
          casesMatch &&
          JSON.stringify(beforeCases) !== JSON.stringify(cases);
        // The live site sometimes renders a new result without any busy button.
        // A newly appearing summary or changed aggregate is fresh evidence;
        // identical pre-existing success still cannot qualify without a busy cycle.
        const fresh =
          state.busy ||
          !before.terminal ||
          differentCases ||
          (result.terminal &&
            (before.passedCount !== result.passedCount ||
              before.failedCount !== result.failedCount ||
              before.total !== result.total));
        if (
          result.terminal &&
          fresh &&
          (submit || cases.length === 0 || casesMatch)
        ) {
          await ensureQuestion(page, q);
          return {
            ...result,
            questionHash: q.hash,
            questionNumber: q.number,
            fresh: true,
            evaluation: submit ? "submission" : "public",
          };
        }
      }
      await new Promise((r) => setTimeout(r, 100));
    }
    const observed = await watcher.evaluate((s) => ({
      busy: s.busy,
      finished: s.finished,
      resultChanged: s.resultChanged,
      transitions: s.transitions,
    }));
    const visible = await page
      .getByText("Test Case Results", { exact: true })
      .evaluate((h) => h.parentElement.parentElement.innerText);
    throw Object.assign(
      Error(
        "No fresh, complete evaluation result; outcome unknown. " +
          JSON.stringify({ observed, visible }),
      ),
      { outcomeUnknown: submit },
    );
  } finally {
    await watcher.evaluate((s) => s.observer.disconnect()).catch(() => {});
    await watcher.dispose();
  }
}
