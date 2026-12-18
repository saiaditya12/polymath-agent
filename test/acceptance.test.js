import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { submissionAcceptance, retryLimit } from "../src/acceptance.js";
import { permitsSavedQuit } from "../src/navigation.js";
import { Progress } from "../src/progress.js";
const score = (p) => ({
  evaluation: "submission",
  fresh: true,
  passed: p === 10,
  passedCount: p,
  failedCount: 10 - p,
  total: 10,
});
test("acceptance requires fresh consistent hidden results; 9/10 is partial, 10/10 full", () => {
  assert.equal(submissionAcceptance(score(9)), "partial");
  assert.equal(submissionAcceptance(score(10)), "full");
  for (const r of [
    score(8),
    { ...score(9), fresh: false },
    { ...score(9), evaluation: "public" },
    { ...score(9), failedCount: 0 },
    { ...score(9), total: 11 },
    null,
  ])
    assert.equal(submissionAcceptance(r), null);
  assert.equal(retryLimit(), 5);
  assert.throws(() => retryLimit(6));
  assert.throws(() => retryLimit(-1));
});
test("quit approval only accepts explicit saved-progress exit, not destructive or submission warnings", () => {
  assert.equal(
    permitsSavedQuit("Quit Exam? Your progress will be saved. Cancel Quit"),
    true,
  );
  for (const text of [
    "Quit?",
    "Quit? Your progress will not be saved.",
    "Quit? Progress will be saved but answers will be lost.",
    "Submit? Progress will be saved.",
    "Quit and submit? Progress will be saved.",
  ])
    assert.equal(permitsSavedQuit(text), false);
});
test("best candidate and accurate partial/full/unresolved records survive database reopening", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "polymath-best-"));
  const set = {
      id: "s",
      title: "Week 1 — Practice",
      week: 1,
      difficulty: "practice",
      total: 3,
    },
    q = { number: 1, hash: "h" };
  let db = new Progress(path.join(dir, "progress.sqlite"));
  try {
    db.rememberBest(set, q, "best", "submission", score(8));
    assert.equal(
      db.rememberBest(set, q, "worse", "submission", score(3)).source,
      "best",
    );
    assert.equal(
      db.rememberBest(set, q, "public", "public", { passedCount: 3, total: 3 })
        .source,
      "best",
    );
    db.put(set, q, "saved-partial", { tests: score(9) });
    db.put(set, { number: 2, hash: "h2" }, "saved", { tests: score(10) });
    db.put(set, { number: 3, hash: "h3" }, "unresolved", { tests: score(8) });
    db.put(set, { number: 0 }, "quit-saved");
    db.close();
    db = new Progress(path.join(dir, "progress.sqlite"));
    assert.equal(db.best(set, q).source, "best");
    assert.equal(JSON.parse(db.get("s", 1).tests).passedCount, 9);
    assert.equal(db.allAccepted("s", 2), true);
    assert.equal(db.allPassed("s", 2), false);
    const report = db.report([set]);
    assert.equal(report.counts.fullyPassedQuestions, 1);
    assert.equal(report.counts.acceptedPartialQuestions, 1);
    assert.equal(report.counts.unresolvedQuestions, 1);
    assert.equal(report.counts.partiallyCompletedSets, 1);
  } finally {
    db.close();
    await fs.rm(dir, { recursive: true, force: true });
  }
});
