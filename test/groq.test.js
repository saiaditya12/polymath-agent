import { test } from "node:test";
import assert from "node:assert/strict";
import {
  groqClient,
  generateGroq,
  extractC,
  problemPayload,
} from "../src/groq.js";
import { testC } from "../src/compiler.js";
import { delay } from "../src/retry.js";
const config = {
  groqKey: "gsk_fixture_only",
  groqAllowRequests: true,
  model: "openai/gpt-oss-120b",
  apiRetries: 3,
  timeoutMs: 1000,
};
const q = {
  title: "Sum",
  statement: "Read two integers; print their sum and newline.",
  language: "C",
  testCases: [{ input: "2 3", output: "5\n" }],
  account: "PRIVATE ACCOUNT",
  url: "https://private/account/123",
  cookies: "PRIVATE COOKIE",
  navigation: ["PRIVATE BADGE"],
};
const code =
  '#include <stdio.h>\nint main(){int a,b;if(scanf("%d%d",&a,&b)!=2)return 0;printf("%d\\n",a+b);return 0;}';
const success = () =>
  new Response(
    JSON.stringify({
      choices: [
        {
          finish_reason: "stop",
          message: { content: "```c\n" + code + "\n```" },
        },
      ],
    }),
    { status: 200, headers: { "Content-Type": "application/json" } },
  );
test("official Groq SDK handles 413, 429, 503 and malformed output, then produces executable C", async () => {
  let count = 0;
  const waits = [];
  const client = groqClient(config, {
    fetchImpl: async (url, options) => {
      assert.match(
        String(url),
        /^https:\/\/api\.groq\.com\/openai\/v1\/chat\/completions$/,
      );
      const body = JSON.parse(options.body);
      assert.equal(body.model, config.model);
      assert.equal(body.tools, undefined);
      assert.doesNotMatch(body.messages[1].content, /PRIVATE|account\/123/);
      count++;
      if (count === 1)
        return new Response("{}", {
          status: 429,
          headers: { "retry-after": "0" },
        });
      if (count === 2) return new Response("{}", { status: 503 });
      if (count === 3) return new Response("{}", { status: 413 });
      if (count === 4)
        return new Response(
          JSON.stringify({
            choices: [
              { finish_reason: "stop", message: { content: "Not code" } },
            ],
          }),
          { status: 200 },
        );
      return success();
    },
  });
  const result = await generateGroq(q, null, {
    config: { ...config, apiRetries: 4 },
    client,
    wait: async (ms) => waits.push(ms),
  });
  assert.equal(count, 5);
  assert.equal(waits[0], 0);
  assert.ok(
    (await testC(result, q.testCases, { allowExecution: true })).passed,
  );
});
test("Groq rejects missing opt-in/key, does not retry authentication failures or leak error bodies", async () => {
  assert.throws(() => groqClient({ ...config, groqKey: "" }), /missing/);
  assert.throws(
    () => groqClient({ ...config, groqAllowRequests: false }),
    /disabled/,
  );
  let count = 0;
  const client = groqClient(config, {
    fetchImpl: async () => {
      count++;
      return new Response(
        JSON.stringify({ error: { message: "SECRET gsk_do_not_print" } }),
        { status: 401 },
      );
    },
  });
  await assert.rejects(
    () => generateGroq(q, null, { config, client, wait: async () => {} }),
    (e) => e.message === "Groq HTTP 401",
  );
  assert.equal(count, 1);
});
test("bounded malformed/truncated responses, oversized retry-after and cancellation", async () => {
  let count = 0;
  const client = {
    chat: {
      completions: {
        create: async () => {
          count++;
          return {
            choices: [{ finish_reason: "length", message: { content: code } }],
          };
        },
      },
    },
  };
  await assert.rejects(
    () =>
      generateGroq(q, null, {
        config: { ...config, apiRetries: 1 },
        client,
        wait: async () => {},
      }),
    /Incomplete/,
  );
  assert.equal(count, 2);
  const rateClient = groqClient(config, {
    fetchImpl: async () =>
      new Response("{}", { status: 429, headers: { "retry-after": "99999" } }),
  });
  await assert.rejects(
    () => generateGroq(q, null, { config, client: rateClient }),
    /exceeds/,
  );
  const abort = new AbortController();
  const pending = delay(10000, abort.signal);
  abort.abort(Error("Stopped"));
  await assert.rejects(() => pending, /Stopped/);
});
test("truncated corrections retry with lower reasoning effort", async () => {
  const efforts = [];
  const client = {
    chat: {
      completions: {
        create: async (request) => {
          efforts.push(request.reasoning_effort);
          if (efforts.length === 1)
            return {
              choices: [
                { finish_reason: "length", message: { content: "" } },
              ],
            };
          return {
            choices: [
              { finish_reason: "stop", message: { content: "```c\n" + code + "\n```" } },
            ],
          };
        },
      },
    },
  };
  await generateGroq(q, { failedCount: 1 }, { config, client, wait: async () => {} });
  assert.deepEqual(efforts, ["high", "low"]);
});
test("C extraction and problem payload exclude unrelated metadata and private platform text", () => {
  assert.equal(extractC("Explanation\n```c\n" + code + "\n```"), code + "\n");
  assert.throws(
    () => extractC("```c\n" + code + "\n```\n```c\n" + code + "\n```"),
    /Ambiguous/,
  );
  assert.throws(
    () => extractC("#include <iostream>\nint main(){std::cout<<1;}"),
    /complete C/,
  );
  const payload = problemPayload(
    { ...q, hints: "Contact me@example.com, key gsk_hidden_secret" },
    {
      text: "PRIVATE RAW HTML",
      stage: "tests",
      tests: [{ input: "2 3", output: "5\n", stdout: "4\n", passed: false }],
    },
  );
  assert.doesNotMatch(payload, /PRIVATE|me@example|gsk_hidden/);
  assert.match(payload, /4\\n/);
});
test("submission correction feedback identifies the failed evaluation without exposing hidden cases", () => {
  const payload = JSON.parse(
    problemPayload(
      { ...q, hints: "Validate format and handle INVALID INPUT cases." },
      {
        evaluation: "submission",
        passed: false,
        passedCount: 9,
        failedCount: 1,
        total: 10,
        text: "PRIVATE HIDDEN INPUT AND EXPECTED OUTPUT",
        tests: [
          {
            input: "PRIVATE HIDDEN INPUT",
            output: "PRIVATE HIDDEN OUTPUT",
            passed: false,
          },
        ],
      },
    ),
  );
  assert.equal(payload.feedback.evaluation, "submission");
  assert.equal(payload.feedback.passedCount, 9);
  assert.equal(payload.feedback.failedCount, 1);
  assert.equal(payload.feedback.total, 10);
  assert.match(payload.feedback.correctionAdvice, /visible hint explicitly/);
  assert.equal(payload.feedback.tests, undefined);
  assert.doesNotMatch(JSON.stringify(payload), /PRIVATE HIDDEN/);
});
test("timeout failures retry and exhaust within configured count", async () => {
  let count = 0;
  const client = {
    chat: {
      completions: {
        create: async () => {
          count++;
          throw Object.assign(Error("secret timeout detail"), {
            name: "APIConnectionTimeoutError",
          });
        },
      },
    },
  };
  await assert.rejects(
    () =>
      generateGroq(q, null, {
        config: { ...config, apiRetries: 2 },
        client,
        wait: async () => {},
      }),
    /Groq connection or timeout failure/,
  );
  assert.equal(count, 3);
});
