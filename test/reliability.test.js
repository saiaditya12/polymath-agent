import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Progress } from "../src/progress.js";
import { generateGroq } from "../src/groq.js";
import { retry } from "../src/retry.js";
import { acceptedSourceMatches } from "../src/runner.js";
import { compactC } from "../src/compact.js";
import { testC } from "../src/compiler.js";

test("compact C preserves strings, operator boundaries, macros and executable behavior", async () => {
  const source =
    '#include <stdio.h>\n#define F(x) ((x)+1)\n\nint main(void) {\n  int a=1,b=2; /* ignore */\n  printf("%d %.3f // /* %s", a + ++b + F(2), 1e-3, "a b"); // tail\n  return 0;\n}\n';
  const compact = compactC(source);
  assert.doesNotMatch(compact, /ignore|tail|^  /m);
  assert.match(compact, /a\+ \+\+b/);
  assert.ok(
    (
      await testC(compact, [{ input: "", output: "7 0.001 // /* a b" }], {
        allowExecution: true,
      })
    ).passed,
  );
  const sensitive = "#define X \\\n  1\nint main(){return __LINE__;}\n";
  assert.equal(compactC(sensitive), sensitive);
});

test("accepted source tolerates only the observed terminal newline normalization", () => {
  assert.ok(
    acceptedSourceMatches("int main(){return 0;}\n", "int main(){return 0;}"),
  );
  assert.equal(
    acceptedSourceMatches("int main(){return 0;}\n", "int main(){return 1;}"),
    false,
  );
  assert.equal(
    acceptedSourceMatches(
      'int main(){puts("a b");}\n',
      'int main(){puts("ab");}',
    ),
    false,
  );
});

test("rate limits without headers back off exponentially; Retry-After remains authoritative", async () => {
  const waits = [];
  let calls = 0;
  await retry(
    async () => {
      if (++calls < 4)
        throw Object.assign(Error("rate"), {
          status: 429,
          ...(calls === 3 ? { retryAfterMs: 72000 } : {}),
        });
      return true;
    },
    { retries: 3, wait: async (ms) => waits.push(ms) },
  );
  assert.deepEqual(waits, [10000, 20000, 72000]);
});
test("configured model fallback respects the shared request budget and delay", async () => {
  const models = [],
    waits = [];
  let calls = 0;
  const client = {
    chat: {
      completions: {
        create: async (request) => {
          models.push(request.model);
          if (++calls === 1)
            throw Object.assign(Error("private"), {
              status: 429,
              headers: new Headers({ "retry-after": "2" }),
            });
          return {
            choices: [
              {
                finish_reason: "stop",
                message: { content: "int main(){return 0;}" },
              },
            ],
          };
        },
      },
    },
  };
  const result = await generateGroq({ title: "C" }, null, {
    client,
    config: {
      model: "openai/gpt-oss-120b",
      fallbackModels: ["openai/gpt-oss-20b"],
      apiRetries: 1,
    },
    wait: async (ms) => waits.push(ms),
  });
  assert.match(result, /main/);
  assert.deepEqual(models, ["openai/gpt-oss-120b", "openai/gpt-oss-20b"]);
  assert.deepEqual(waits, [2000]);
});
test("failed candidates survive restart, stay question/account scoped, and unresolved records remain reportable", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "polymath-history-"));
  const file = path.join(dir, "progress.sqlite");
  const set = {
    id: "s",
    week: 5,
    difficulty: "hard",
    title: "Week 5 — Hard",
    total: 2,
  };
  const q = { number: 2, hash: "h" };
  let db = new Progress(file);
  try {
    db.put(set, { number: 1, hash: "a" }, "saved");
    db.put(set, q, "unresolved", { error: "budget" });
    db.candidate(set, q, "int main(){return 1;}", "failed");
    db.candidate(set, q, "int main(){return 2;}", "failed");
    db.close();
    db = new Progress(file);
    assert.ok(db.rejected(set, q, "int main(){return 1;}\r\n"));
    assert.equal(
      db.rejected(set, { ...q, hash: "changed" }, "int main(){return 1;}"),
      false,
    );
    assert.equal(db.report([set]).exercises[0].status, "unresolved");
    assert.equal(db.report([set]).unresolved.length, 1);
    db.put(set, q, "save-pending");
    assert.equal(db.report([set]).exercises[0].status, "blocked");
    db.put(set, q, "saved");
    assert.equal(db.report([set]).exercises[0].status, "partially-completed");
    db.put(set, { number: 0 }, "completed");
    assert.equal(db.report([set]).exercises[0].status, "completed");
  } finally {
    db.close();
    await fs.rm(dir, { recursive: true, force: true });
  }
});
