import { createHash } from "node:crypto";
import { assertIdentity } from "./browser.js";
export async function extractQuestion(page) {
  await assertIdentity(page);
  await page.locator(".monaco-editor").waitFor({ timeout: 60000 });
  const q = await page.evaluate(() => {
    const visible = (e) =>
      !!(e.offsetWidth || e.offsetHeight || e.getClientRects().length);
    const buttons = [...document.querySelectorAll("button")].filter(
      (e) => visible(e) && /^\d+$/.test(e.innerText.trim()),
    );
    const nums = buttons.map((e) => Number(e.innerText));
    const selected = buttons.filter(
      (e) =>
        e.classList.contains("ring-4") ||
        e.getAttribute("aria-current") === "true",
    );
    if (
      selected.length !== 1 ||
      !nums.length ||
      nums.some((n, i) => n !== i + 1)
    )
      throw Error(
        "Cannot verify question index/total from visible navigation.",
      );
    const root = [...document.querySelectorAll("div")].find(
      (e) =>
        e.classList.contains("grow") &&
        e.classList.contains("overflow-y-auto") &&
        e.querySelector(".prose"),
    );
    if (!root) throw Error("Question layout changed.");
    // textContent preserves source newlines in prose/code, unlike rendered innerText.
    const section = (name) => {
      const h = [...root.querySelectorAll("h3")].find(
        (h) => h.textContent.trim().toLowerCase() === name,
      );
      return h?.nextElementSibling?.textContent ?? null;
    };
    const testHeading = [...root.querySelectorAll("h3")].find(
      (h) => h.textContent.trim().toLowerCase() === "test cases",
    );
    const cases = testHeading
      ? [...testHeading.nextElementSibling.children].map((card) => {
          const codes = [...card.querySelectorAll("code")];
          if (codes.length !== 2) throw Error("Ambiguous visible test case");
          return { input: codes[0].textContent, output: codes[1].textContent };
        })
      : [];
    const prose = [...root.querySelectorAll(".prose")];
    const language = document
      .querySelector('[role="combobox"]')
      ?.textContent?.trim();
    return {
      title: prose[0]?.textContent || "",
      statement: prose[1]?.textContent || "",
      constraints: section("constraints"),
      inputFormat: section("input format"),
      outputFormat: section("output format"),
      sampleInputs:
        section("sample input") === null ? [] : [section("sample input")],
      sampleOutputs:
        section("sample output") === null ? [] : [section("sample output")],
      testCases: cases,
      hints: section("hints"),
      language,
      number: Number(selected[0].innerText),
      total: nums.length,
      fullText: root.innerText,
      navigation: buttons.map((b) => ({
        number: Number(b.innerText),
        className: b.className,
        submitted: /bg-(?:green|emerald|success)/.test(b.className),
      })),
    };
  });
  if (q.language !== "C")
    throw Error("Current language is not C. Select C through the platform UI.");
  if (!q.title || !q.statement) throw Error("Incomplete problem extraction.");
  q.hash = createHash("sha256")
    .update(
      JSON.stringify([
        q.title,
        q.statement,
        q.constraints,
        q.inputFormat,
        q.outputFormat,
        q.testCases,
      ]),
    )
    .digest("hex")
    .slice(0, 24);
  q.url = page.url();
  return q;
}
export async function ensureQuestion(page, q) {
  const now = await extractQuestion(page);
  if (
    now.url !== q.url ||
    now.hash !== q.hash ||
    now.number !== q.number ||
    now.total !== q.total
  )
    throw Error("Question changed; action cancelled.");
  return now;
}
