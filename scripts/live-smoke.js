// Explicit review-only smoke test for the user-authorized Week 1 Practice set.
import fs from "node:fs/promises";
import path from "node:path";
import { accountPaths, readJson, writeJson } from "../src/config.js";
import { openBrowser } from "../src/browser.js";
import { discover } from "../src/discovery.js";
import { enterSet, selectQuestion } from "../src/navigation.js";
import { readEditor, writeEditor } from "../src/editor.js";
import { runPlatform } from "../src/results.js";
import { Control } from "../src/control.js";
import { authorize } from "../src/policy.js";
const paths = accountPaths("personal"),
  control = new Control(paths);
await control.start();
let context;
try {
  const b = await openBrowser(paths);
  context = b.context;
  control.onStop = () => void context.close().catch(() => {});
  const page = b.page;
  const sets = await discover(page, {
    weeks: [1],
    difficulties: ["practice"],
    inspect: true,
    paths,
    checkpoint: () => control.checkpoint(),
  });
  const set = sets[0];
  const manifest = await readJson("authorization.json");
  authorize(set, manifest, "personal", { platformTest: true });
  const first = await enterSet(page, set, manifest, "personal");
  if (first.navigation.find((n) => n.number === 3)?.submitted)
    throw Error(
      "Question 3 is already marked Submitted; smoke test will not overwrite it.",
    );
  const q = await selectQuestion(page, 3);
  const original = await readEditor(page);
  const code = await fs.readFile(
    path.join(paths.solutions, q.hash + ".c"),
    "utf8",
  );
  let result;
  try {
    await writeEditor(page, q, code);
    result = await runPlatform(page, q, {
      checkpoint: () => control.checkpoint(),
    });
    if (!result.passed) throw Error("Live public tests failed");
  } finally {
    await writeEditor(page, q, original);
    if ((await readEditor(page)) !== original)
      throw Error("Original code restoration failed");
  }
  await writeJson(path.join(paths.artifacts, "live-validation.json"), {
    time: new Date().toISOString(),
    set: set.title,
    question: q.number,
    title: q.title,
    result,
    originalRestored: true,
    submitted: false,
  });
  console.log(
    JSON.stringify({
      question: q.number,
      passed: result.passed,
      total: result.total,
      fresh: result.fresh,
      originalRestored: true,
      submitted: false,
    }),
  );
} finally {
  await context?.close().catch(() => {});
  await control.close();
}
