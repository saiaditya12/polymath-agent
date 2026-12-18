import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { recoverable, transientBrowserError } from "../src/recovery.js";
import { Progress } from "../src/progress.js";
import { parseSet } from "../src/discovery.js";
import {
  isStarterCode,
  repeatsFailedSubmission,
  restoreCorrectionState,
} from "../src/runner.js";
import { accountPaths } from "../src/config.js";
import { Dashboard } from "../src/dashboard.js";
test("safe browser operations recover; ambiguous submissions never auto-repeat", async () => {
  let calls = 0,
    repairs = 0;
  assert.equal(
    await recoverable(
      async () => {
        if (++calls < 2) throw Error("Timeout loading editor");
        return "ok";
      },
      { retries: 1, recover: async () => repairs++ },
    ),
    "ok",
  );
  assert.equal(repairs, 1);
  assert.equal(
    transientBrowserError(
      Object.assign(Error("Timeout"), { outcomeUnknown: true }),
    ),
    false,
  );
  assert.equal(transientBrowserError(Error("Visible account changed")), false);
});
test("starter code is distinguishable from user work", () => {
  assert.ok(
    isStarterCode(
      "#include <stdio.h>\nint main(){// Your code here\nreturn 0;}",
    ),
  );
  assert.equal(
    isStarterCode('#include <stdio.h>\nint main(){puts("hello");return 0;}'),
    false,
  );
});
test("an interrupted generation resumes the failed submission correction and source", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "polymath-correction-"));
  const solution = path.join(dir, "solution.c");
  const code = "#include <stdio.h>\nint main(){puts(\"retry\");}\n";
  await fs.writeFile(solution, code);
  try {
    const feedback = {
      evaluation: "submission",
      passed: false,
      passedCount: 9,
      failedCount: 1,
      total: 10,
    };
    assert.deepEqual(
      await restoreCorrectionState(
        {
          status: "generating",
          tests: JSON.stringify(feedback),
        },
        "original draft",
        solution,
      ),
      { feedback, code },
    );
    assert.deepEqual(
      await restoreCorrectionState(
        { status: "generating", tests: JSON.stringify({ passed: true }) },
        "original draft",
        solution,
      ),
      { feedback: null, code: "" },
    );
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});
test("unchanged code after a failed submission is not evaluated again", () => {
  const feedback = { evaluation: "submission", failedCount: 1 };
  assert.equal(repeatsFailedSubmission(feedback, "same C", "same C"), true);
  assert.equal(repeatsFailedSubmission(feedback, "old C", "corrected C"), false);
  assert.equal(
    repeatsFailedSubmission({ evaluation: "public", failedCount: 1 }, "same C", "same C"),
    false,
  );
});
test("SQLite migration retains original rows, aggregates tests, and isolates account records", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "polymath-migration-"));
  const a = accountPaths("a", root),
    b = accountPaths("b", root);
  const set = parseSet("Week 2 — Easy");
  let db = new Progress(a.db);
  db.put(set, { number: 1, hash: "x" }, "reviewed");
  db.close();
  db = new Progress(a.db);
  assert.equal(db.get(set.id, 1).status, "reviewed");
  db.evaluation(set, { number: 1 }, "public", {
    passedCount: 2,
    failedCount: 1,
  });
  assert.deepEqual({ ...db.totals() }, { passed: 2, failed: 1 });
  const other = new Progress(b.db);
  assert.equal(other.get(set.id, 1), undefined);
  db.close();
  other.close();
  const dashboard = new Dashboard(a, "a");
  await dashboard.update({
    totalSets: 33,
    previouslyCompleted: 8,
    pendingSets: 25,
  });
  await dashboard.results({ passedCount: 2, failedCount: 1 });
  const saved = JSON.parse(
    await fs.readFile(path.join(a.artifacts, "dashboard.json"), "utf8"),
  );
  assert.equal(saved.testsPassed, 2);
  assert.equal(saved.pendingSets, 25);
  await fs.rm(root, { recursive: true, force: true });
});
