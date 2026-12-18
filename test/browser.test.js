import { test } from "node:test";
import assert from "node:assert/strict";
import { chromium } from "playwright";
import path from "node:path";
import fs from "node:fs/promises";
import os from "node:os";
import { run } from "../src/runner.js";
import { accountPaths, writeJson } from "../src/config.js";
import { Progress } from "../src/progress.js";
import { extractQuestion } from "../src/extraction.js";
import { writeEditor, readEditor } from "../src/editor.js";
import { runPlatform } from "../src/results.js";
import {
  selectQuestion,
  saveQuestion,
  finalizeSet,
  quitSet,
} from "../src/navigation.js";
import { parseSet } from "../src/discovery.js";
import { ORIGIN } from "../src/config.js";
const html = `<!doctype html><html><body>
<div>Week 1 — Practice</div><button id="q1" class="ring-4">1</button><button id="q2">2</button>
<div class="grow overflow-y-auto"><div class="prose" id="title">Sum</div><div class="prose" id="statement">Read a and b. Print their sum.</div>
<h3>Constraints</h3><div>-100 &lt;= a,b &lt;= 100</div><h3>Sample Input</h3><div>1\n2</div><h3>Sample Output</h3><div>3\n</div>
<h3>Test Cases</h3><div><div><code>1\n2</code><code>3\n</code></div></div><h3>Hints</h3><div>Use addition.</div></div>
<button role="combobox">C</button><div id="editor" style="width:350px;height:300px"></div>
<div id="evaluation"><div><h3>Test Case Results</h3><div id="result">Passed: 1 Failed: 0 Total: 1</div></div><div><button id="run">Compile and Run</button><button id="submit">Submit Code</button></div></div>
<button id="save">Save and Next</button><button id="finalize">Submit</button>
<script src="/vs/loader.js"></script><script>
require.config({paths:{vs:'/vs'}});require(['vs/editor/editor.main'],()=>{window.fixtureEditor=monaco.editor.create(document.getElementById('editor'),{value:'int main(){return 0;}\\n',language:'c',wordWrap:'on',automaticLayout:true,experimentalEditContextEnabled:true});});
for(const id of ['run','submit'])document.getElementById(id).onclick=()=>{const b=document.getElementById(id);if(window.staleOnly)return;if(!window.noBusy)b.disabled=true;setTimeout(()=>{document.getElementById('result').replaceChildren(document.createTextNode(window.failResult?'Passed: 0 Failed: 1 Total: 1':'Passed: 1 Failed: 0 Total: 1'));b.disabled=false;},100);};
for(const n of [1,2])document.getElementById('q'+n).onclick=()=>{for(const j of [1,2])document.getElementById('q'+j).className=n===j?'ring-4':'';document.getElementById('title').textContent=n===1?'Sum':'Product';document.getElementById('statement').textContent=n===1?'Read a and b. Print their sum.':'Read a and b. Print their product.';};
document.getElementById('save').onclick=()=>{if(document.getElementById('q1').className==='ring-4'){document.getElementById('q2').click();document.getElementById('save').textContent='Save';}else{const t=document.createElement('div');t.setAttribute('role','status');t.textContent='Saved successfully';document.body.append(t);}};
document.getElementById('finalize').onclick=()=>{setTimeout(()=>{const d=document.createElement('div');d.setAttribute('role','dialog');d.innerHTML='Submit this practice session?<button>Confirm</button>';d.querySelector('button').onclick=()=>{d.remove();const t=document.createElement('p');t.textContent='Your exam has been submitted successfully.';document.body.append(t);};document.body.append(d);},50);};
</script></body></html>`;
async function fixture(fn) {
  const browser = await chromium.launch({
    headless: true,
    chromiumSandbox: true,
  });
  const context = await browser.newContext();
  const page = await context.newPage();
  await context.route(ORIGIN + "/**", async (route) => {
    const u = new URL(route.request().url());
    if (u.pathname.startsWith("/vs/")) {
      const asset = path.resolve(
        "node_modules/monaco-editor/min",
        u.pathname.slice(1),
      );
      if (
        !asset.startsWith(
          path.resolve("node_modules/monaco-editor/min") + path.sep,
        )
      )
        return route.abort();
      return route.fulfill({ path: asset });
    }
    return route.fulfill({
      contentType: "text/html; charset=utf-8",
      body: html,
    });
  });
  try {
    await page.goto(ORIGIN + "/exams/fixture/exam");
    await page.locator(".native-edit-context").waitFor();
    await fn(page);
  } finally {
    await browser.close();
  }
}
test("last Save accepts only a successful acknowledgment for the current exam", () =>
  fixture(async (page) => {
    await selectQuestion(page, 2);
    await page.evaluate(() => {
      const b = document.getElementById("save");
      b.textContent = "Save";
      b.onclick = () =>
        fetch("/api/exams/fixture/save-exam", { method: "POST" });
    });
    await page.route("**/api/exams/fixture/save-exam", (r) =>
      r.fulfill({ json: { success: false, message: "Save failed" } }),
    );
    const q = await extractQuestion(page);
    await assert.rejects(
      () => saveQuestion(page, q, { timeout: 500 }),
      /could not be verified/,
    );
    await page.route("**/api/exams/fixture/save-exam", (r) =>
      r.fulfill({
        json: { data: { data: "success" } },
      }),
    );
    assert.equal((await saveQuestion(page, q, { timeout: 3000 })).number, 2);
  }));

for (const scenario of ["partial", "exhausted"])
  test(`runner ${scenario}: preserves progress, bounds retries and continues after verified Quit`, () =>
    fixture(async (page) => {
      const root = await fs.mkdtemp(path.join(os.tmpdir(), "polymath-run-"));
      const paths = accountPaths("fixture", root),
        authorization = path.join(root, "authorization.json");
      const first = {
        ...parseSet("Week 1 — Practice"),
        total: 2,
        completed: false,
        pending: true,
        url: page.url(),
      };
      const next = {
        ...parseSet("Week 2 — Practice"),
        total: 2,
        completed: false,
        pending: true,
        url: ORIGIN + "/exams/next/exam",
      };
      const done = {
        ...parseSet("Week 3 — Practice"),
        total: 2,
        completed: true,
        pending: false,
      };
      const sets = [first, next, done];
      await writeJson(authorization, {
        account: "fixture",
        exercises: sets.map((s) => ({
          ...s,
          collegeAuthorized: true,
          ungraded: true,
          aiAllowed: true,
          allowPlatformRun: true,
          allowSubmit: true,
          allowFinalize: true,
        })),
      });
      let generated = 0,
        quit = 0;
      const entered = [],
        finalized = [];
      let best = "";
      const score = (p) => ({
        passed: p === 10,
        evaluation: "submission",
        passedCount: p,
        failedCount: 10 - p,
        total: 10,
        fresh: true,
      });
      try {
        const result = await run(
          {
            account: "fixture",
            weeks: [1, 2, 3],
            difficulties: ["practice"],
            mode: "submit",
            authorization,
            localExecution: true,
            replaceExisting: true,
            finalize: true,
          },
          paths,
          {
            openBrowser: async () => ({ context: page.context(), page }),
            discover: async () => [
              ...sets,
              ...(scenario === "exhausted" ? [first] : []),
            ],
            enterSet: async (p, s) => {
              if (entered.length && scenario === "exhausted")
                assert.equal(quit, 1);
              entered.push(s.id);
              if (p.url() !== s.url) await p.goto(s.url);
              await p.locator(".native-edit-context").waitFor();
              await p.evaluate((title) => {
                document.body.firstElementChild.textContent = title;
                for (const n of [1, 2])
                  document
                    .getElementById("q" + n)
                    .addEventListener(
                      "click",
                      () =>
                        (document.getElementById("save").textContent =
                          n === 2 ? "Save" : "Save and Next"),
                    );
              }, s.title);
              return extractQuestion(p);
            },
            generate: async () => {
              generated++;
              const c =
                "#include <stdio.h>\nint main(){int a=" +
                generated +
                ';printf("3\\n");return 0;}\n';
              if (generated === 2) best = c;
              return c;
            },
            runPlatform: async (p, q, o = {}) =>
              o.submit
                ? score(
                    scenario === "exhausted" &&
                      p.url() === first.url &&
                      q.number === 2
                      ? generated === 2
                        ? 8
                        : 3
                      : q.number === 1
                        ? 9
                        : 10,
                  )
                : {
                    passed: true,
                    evaluation: "public",
                    passedCount: 1,
                    failedCount: 0,
                    total: 1,
                    fresh: true,
                  },
            quitSet: async (p, s, m, a, o) => {
              assert.equal(await readEditor(p), best);
              await p.route("**/courses", (r) =>
                r.fulfill({
                  contentType: "text/html",
                  body: "<p>Course listing</p>",
                }),
              );
              await installQuit(p, "Quit Exam? Your progress will be saved.");
              const exit = await quitSet(p, s, m, a, o);
              quit++;
              return exit;
            },
            finalizeSet: async (p, s) => {
              finalized.push(s.id);
              s.completed = true;
            },
          },
        );
        const db = new Progress(paths.db);
        try {
          assert.equal(db.get(first.id, 1).status, "saved-partial");
          assert.equal(JSON.parse(db.get(first.id, 1).tests).passedCount, 9);
          if (scenario === "exhausted") {
            assert.equal(generated, 9); // first partial + initial/five corrections + next two questions
            assert.equal(db.get(first.id, 2).status, "unresolved");
            assert.equal(db.get(first.id, 2).retries, 5);
            assert.equal(db.get(first.id, 0).status, "quit-saved");
            assert.equal(
              db.best(first, { number: 2, hash: db.get(first.id, 2).hash })
                .source,
              best,
            );
            assert.equal(
              await fs.readFile(
                path.join(paths.artifacts, first.id, "2", "solution.c"),
                "utf8",
              ),
              best,
            );
            assert.equal(
              db.db
                .prepare(
                  "SELECT COUNT(*) n FROM candidates WHERE set_id=? AND question=2",
                )
                .get(first.id).n,
              6,
            );
            assert.deepEqual(finalized, [next.id]);
            assert.equal(result.counts.partiallyCompletedSets, 1);
          } else {
            assert.equal(generated, 4);
            assert.deepEqual(finalized, [first.id, next.id]);
            assert.equal(result.counts.acceptedPartialQuestions, 2);
            assert.equal(result.counts.fullyPassedQuestions, 2);
          }
          assert.deepEqual(entered, [first.id, next.id]);
          assert.equal(db.get(next.id, 0).status, "completed");
          assert.equal(result.sessionRetained, false);
          assert.ok(result.counts.skippedSets >= 1);
          await assert.rejects(() => fs.stat(paths.lock), { code: "ENOENT" });
        } finally {
          db.close();
        }
      } finally {
        await fs.rm(root, { recursive: true, force: true });
      }
    }));
async function installQuit(page, text, close = true) {
  await page.evaluate(
    ({ text, close }) => {
      const q = document.createElement("button");
      q.textContent = "Quit Exam";
      document.body.append(q);
      q.onclick = () => {
        const d = document.createElement("div");
        d.setAttribute("role", "alertdialog");
        d.textContent = text;
        const b = document.createElement("button");
        b.textContent = "Yes, Quit";
        b.onclick = () => {
          window.quitConfirmed = true;
          if (close) location.href = "/courses";
        };
        d.append(b);
        document.body.append(d);
      };
    },
    { text, close },
  );
}
test("Quit refuses unsafe confirmation and refuses to infer closure from a click", () =>
  fixture(async (page) => {
    const set = { ...parseSet("Week 1 — Practice"), url: page.url() },
      manifest = {
        account: "a",
        exercises: [
          {
            ...set,
            collegeAuthorized: true,
            ungraded: true,
            aiAllowed: true,
            allowSubmit: true,
          },
        ],
      };
    await installQuit(page, "Quit? Your progress will not be saved.");
    await assert.rejects(
      () => quitSet(page, set, manifest, "a", { timeout: 500 }),
      /does not explicitly promise/,
    );
    assert.equal(await page.evaluate(() => !!window.quitConfirmed), false);
    await page.getByRole("alertdialog").evaluate((d) => d.remove());
    await page
      .getByRole("button", { name: "Quit Exam", exact: true })
      .evaluate((b) => b.remove());
    await installQuit(page, "Quit Exam? Your progress will be saved.", false);
    await assert.rejects(
      () => quitSet(page, set, manifest, "a", { timeout: 500 }),
      /outcome is unverified/,
    );
    assert.equal(page.url(), set.url);
  }));

test("real Monaco: complete wrapped multiline round-trip, exact extraction and navigation", () =>
  fixture(async (page) => {
    const q = await extractQuestion(page);
    assert.equal(q.total, 2);
    assert.deepEqual(q.testCases, [{ input: "1\n2", output: "3\n" }]);
    assert.equal(q.constraints, "-100 <= a,b <= 100");
    const code =
      "#include <stdio.h>\nint main(){" +
      " ".repeat(80) +
      'printf("3\\n");return 0;}\n';
    await writeEditor(page, q, code);
    assert.equal(await readEditor(page), code);
    const next = await selectQuestion(page, 2);
    assert.equal(next.number, 2);
    assert.notEqual(next.hash, q.hash);
    await assert.rejects(() => writeEditor(page, q, code), /Question changed/);
  }));
test("fresh identical results pass; stale success and failed cases do not", () =>
  fixture(async (page) => {
    const q = await extractQuestion(page);
    const fresh = await runPlatform(page, q, { timeout: 3000 });
    assert.equal(fresh.passed, true);
    assert.equal(fresh.fresh, true);
    await page.evaluate(() => (window.staleOnly = true));
    await assert.rejects(
      () => runPlatform(page, q, { timeout: 400 }),
      /No fresh/,
    );
    await page.evaluate(() => {
      window.staleOnly = false;
      window.failResult = true;
    });
    const failed = await runPlatform(page, q, { timeout: 3000 });
    assert.equal(failed.passed, false);
  }));
test("submission result, verified saving and gated finalization (fixture only)", () =>
  fixture(async (page) => {
    const first = await extractQuestion(page);
    assert.equal(
      (await runPlatform(page, first, { submit: true, timeout: 3000 })).passed,
      true,
    );
    const second = await saveQuestion(page, first, { timeout: 3000 });
    assert.equal(second.number, 2);
    await saveQuestion(page, second, { timeout: 3000 });
    const set = parseSet("Week 1 — Practice"),
      manifest = {
        account: "a",
        exercises: [
          {
            ...set,
            collegeAuthorized: true,
            ungraded: true,
            aiAllowed: true,
            allowSubmit: true,
            allowFinalize: true,
          },
        ],
      };
    await assert.rejects(
      () =>
        finalizeSet(page, set, manifest, "a", { allPassed: () => false }, 2),
      /not every question/,
    );
    await finalizeSet(page, set, manifest, "a", { allPassed: () => true }, 2);
    assert.ok(
      await page
        .getByText("Your exam has been submitted successfully.", {
          exact: true,
        })
        .isVisible(),
    );
  }));
test("no-loading UI accepts newly published results but rejects republished stale success", () =>
  fixture(async (page) => {
    const q = await extractQuestion(page);
    await page.evaluate(() => (window.noBusy = true));
    await assert.rejects(
      () => runPlatform(page, q, { timeout: 400 }),
      /No fresh/,
    );
    await page.evaluate(
      () => (document.getElementById("result").textContent = ""),
    );
    assert.equal((await runPlatform(page, q, { timeout: 3000 })).passed, true);
  }));
