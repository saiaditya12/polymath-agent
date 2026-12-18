#!/usr/bin/env node
import { Command, Option } from "commander";
import path from "node:path";
import {
  accountPaths,
  weeks,
  writeJson,
  readJson,
  llmConfig,
} from "./config.js";
import fs from "node:fs/promises";
import { groqClient, generateGroq } from "./groq.js";
import { testC } from "./compiler.js";
import { openBrowser, gotoCourse, gotoLogin } from "./browser.js";
import { observeLogin } from "./auth-diagnostics.js";
import { discover } from "./discovery.js";
import { Progress } from "./progress.js";
import { Control } from "./control.js";
import { run } from "./runner.js";
import { runStandalone } from "./standalone.js";
const program = new Command()
  .name("polymath-agent")
  .description("Authorized, ungraded C practice automation");
const account = (cmd) =>
  cmd.option("--account <alias>", "non-secret account alias", "personal");
const selection = (cmd) =>
  account(cmd)
    .option(
      "--weeks <range>",
      "1-12, or comma-separated ranges; week 8 always excluded",
      "1-12",
    )
    .option(
      "--difficulties <list>",
      "easy,medium,hard,practice",
      "easy,medium,hard",
    );
function selected(o) {
  const ds = o.difficulties.toLowerCase().split(",");
  if (ds.some((d) => !["easy", "medium", "hard", "practice"].includes(d)))
    throw Error("Invalid difficulty");
  return { ...o, weeks: weeks(o.weeks), difficulties: ds };
}
account(
  program
    .command("login")
    .description("Open dedicated browser for manual login/terms"),
).action(async (o) => {
  const paths = accountPaths(o.account),
    control = new Control(paths);
  await control.start();
  let context, diagnostics, diagnosticTimer;
  try {
    const browser = await openBrowser(paths);
    context = browser.context;
    control.onStop = () => void context.close().catch(() => {});
    diagnostics = observeLogin(browser.page);
    const diagnosticFile = path.join(paths.artifacts, "login-diagnostics.json");
    diagnosticTimer = setInterval(async () => {
      try {
        await diagnostics.check();
        await writeJson(diagnosticFile, diagnostics.report);
      } catch {}
    }, 1000);
    await gotoLogin(browser.page);
    console.log(
      "Log in manually. Close the dedicated browser when finished. Credentials are never read.",
    );
    await new Promise((r) => context.on("close", r));
  } finally {
    clearInterval(diagnosticTimer);
    if (diagnostics) {
      await diagnostics.check();
      diagnostics.close();
      await writeJson(
        path.join(paths.artifacts, "login-diagnostics.json"),
        diagnostics.report,
      );
    }
    await context?.close().catch(() => {});
    await control.close();
  }
});
selection(
  program
    .command("discover")
    .description("Read-only card and completion discovery"),
)
  .option("--output <file>", "discovery JSON")
  .action(async (raw) => {
    const o = selected(raw),
      paths = accountPaths(o.account),
      control = new Control(paths);
    await control.start();
    let context;
    try {
      const b = await openBrowser(paths);
      context = b.context;
      control.onStop = () => void context.close().catch(() => {});
      const sets = await discover(b.page, {
        ...o,
        paths,
        inspect: true,
        checkpoint: () => control.checkpoint(),
      });
      console.table(
        sets.map(({ id, title, total, completed }) => ({
          id,
          title,
          total,
          completed,
        })),
      );
      const file = o.output || path.join(paths.artifacts, "discovery.json");
      await writeJson(file, sets);
      console.log("Saved:", file);
    } finally {
      await context?.close().catch(() => {});
      await control.close();
    }
  });
selection(
  program
    .command("start")
    .description(
      "Run in dry-run, review, or explicitly authorized submit mode",
    ),
)
  .addOption(
    new Option("--mode <mode>")
      .choices(["dry-run", "review", "submit"])
      .default("review"),
  )
  .option(
    "--authorization <file>",
    "exact exercise authorization JSON",
    "authorization.json",
  )
  .option(
    "--extract-only",
    "export questions without generation or editor changes",
  )
  .option(
    "--platform-test",
    "insert and run public tests in review mode, restoring original editor text",
  )
  .option(
    "--replace-existing",
    "allow replacing an existing unsaved draft during testing",
  )
  .option(
    "--allow-local-execution",
    "run generated C with current user permissions",
  )
  .option(
    "--finalize",
    "finalize session only with allowFinalize authorization and all checks passed",
  )
  .option(
    "--retries <count>",
    "maximum corrections after first attempt (0–5)",
    "5",
  )
  .option("--model <id>", "Groq primary model override")
  .option(
    "--fallback-models <ids>",
    "comma-separated Groq fallback models (shared retry budget)",
  )
  .option(
    "--set-attempts <count>",
    "maximum candidate attempts per set per run",
    "40",
  )
  .option(
    "--question-minutes <minutes>",
    "generation/time budget per question",
    "10",
  )
  .option("--set-minutes <minutes>", "time budget per set", "30")
  .option("--browser-retries <count>", "safe browser operation retries", "2")
  .option(
    "--login-timeout <seconds>",
    "wait for manual login after expiration",
    "300",
  )
  .action(async (raw) => {
    const o = selected(raw);
    o.retries = Number(o.retries);
    for (const field of ["setAttempts", "questionMinutes", "setMinutes"]) {
      o[field] = Number(o[field]);
      if (!Number.isInteger(o[field]) || o[field] < 1 || o[field] > 240)
        throw Error(field + " must be 1–240");
    }
    o.browserRetries = Number(o.browserRetries);
    o.loginTimeout = Number(o.loginTimeout) * 1000;
    if (
      !Number.isInteger(o.browserRetries) ||
      o.browserRetries < 0 ||
      o.browserRetries > 10
    )
      throw Error("Browser retries must be 0–10");
    if (
      !Number.isInteger(o.loginTimeout) ||
      o.loginTimeout < 1000 ||
      o.loginTimeout > 1800000
    )
      throw Error("Login timeout must be 1–1800 seconds");
    if (!Number.isInteger(o.retries) || o.retries < 0 || o.retries > 5)
      throw Error("Retries must be 0–5");
    if (o.finalize && o.mode !== "submit")
      throw Error("--finalize requires submit mode");
    o.localExecution =
      o.allowLocalExecution ||
      process.env.POLYMATH_ALLOW_LOCAL_EXECUTION === "true";
    const summary = await runStandalone(o, accountPaths(o.account));
    process.exitCode = summary.failures.length ? 1 : 0;
  });
for (const [command, state] of [
  ["pause", "paused"],
  ["resume", "running"],
  ["retry", "retry"],
  ["stop", "stopped"],
])
  account(
    program.command(command).description(command + " the active run"),
  ).action(async (o) => {
    const paths = accountPaths(o.account);
    const pid = Number(await fs.readFile(paths.lock, "utf8").catch(() => ""));
    if (!Number.isInteger(pid) || pid <= 0)
      throw Error(
        "No active agent for " +
          o.account +
          ". Start it with .\\run-groq.ps1 -Practice -Account " +
          o.account +
          ".",
      );
    try {
      process.kill(pid, 0);
    } catch (error) {
      if (error.code !== "EPERM")
        throw Error(
          "The lock owner is no longer running. Reconcile the browser and stale lock before starting; no lock was removed.",
        );
    }
    await writeJson(paths.control, { state });
    console.log(state);
  });
account(
  program.command("status").description("Show persistent question progress"),
).action((o) => {
  const db = new Progress(accountPaths(o.account).db);
  try {
    console.table(
      db
        .rows()
        .map(
          ({
            week,
            difficulty,
            question,
            status,
            retries,
            error,
            updated,
          }) => ({
            week,
            difficulty,
            question,
            status,
            retries,
            error,
            updated,
          }),
        ),
    );
  } finally {
    db.close();
  }
});
account(
  program
    .command("dashboard")
    .description("Show the latest completion dashboard"),
).action(async (o) => {
  const paths = accountPaths(o.account);
  const state = await readJson(path.join(paths.artifacts, "dashboard.json"));
  const { processAlive } = await import("./locks.js");
  if (state.sessionRetained && !processAlive(state.ownerPid)) {
    state.sessionRetained = false;
    state.state = "interrupted";
  }
  console.table(
    Object.entries(state)
      .filter(([k]) => k !== "unresolved")
      .map(([metric, value]) => ({ metric, value })),
  );
  if (state.unresolved.length) console.table(state.unresolved);
});
program
  .command("accounts")
  .description("List isolated local account aliases (no credentials)")
  .action(async () => {
    const root = path.dirname(accountPaths("personal").dir);
    const dirs = await fs
      .readdir(root, { withFileTypes: true })
      .catch(() => []);
    const accounts = [];
    for (const d of dirs) {
      if (!d.isDirectory() || !/^[A-Za-z0-9_-]{1,48}$/.test(d.name)) continue;
      const p = accountPaths(d.name);
      const identity = await readJson(
        path.join(p.dir, "account-fingerprint.json"),
      ).catch(() => ({}));
      accounts.push({
        alias: d.name,
        identity: identity.fingerprint?.slice(0, 12) || "not bound",
      });
    }
    console.table(accounts);
  });
account(
  program
    .command("report")
    .description(
      "Rebuild completion and unresolved reports from persistent checkpoints",
    ),
).action(async (o) => {
  const paths = accountPaths(o.account),
    db = new Progress(paths.db);
  try {
    const sets = await readJson(
      path.join(paths.artifacts, "discovery.json"),
    ).catch(() => []);
    const report = db.report(sets);
    const last = await readJson(
      path.join(paths.artifacts, "last-summary.json"),
    ).catch(() => null);
    report.counts.skippedSets = last?.counts?.skippedSets ?? 0;
    report.skippedSetsSource = "last-run";
    await writeJson(
      path.join(paths.artifacts, "completion-report.json"),
      report,
    );
    await writeJson(
      path.join(paths.artifacts, "unresolved-queue.json"),
      report.unresolved,
    );
    console.table(report.exercises);
    console.table(
      report.unresolved.map(
        ({ week, difficulty, question, status, error }) => ({
          week,
          difficulty,
          question,
          status,
          error,
        }),
      ),
    );
  } finally {
    db.close();
  }
});
selection(
  program
    .command("authorize")
    .description("Create an exact allowlist from discovered exercises"),
)
  .requiredOption(
    "--confirm-ungraded-ai-permitted",
    "attest college authorization, ungraded scope and AI permission",
  )
  .option(
    "--allow-platform-run",
    "authorize public tests and their possible persistence side effects",
  )
  .option("--allow-submit", "authorize Submit Code and Save controls")
  .option("--allow-finalize", "authorize final session Submit")
  .option("--accept-terms", "accept only the inspected timer/connection terms")
  .option("--discovery <file>", "existing discovery JSON")
  .option("--output <file>", "authorization destination")
  .action(async (raw) => {
    const o = selected(raw);
    if (o.allowFinalize && !o.allowSubmit)
      throw Error("Finalization requires --allow-submit");
    if (o.allowSubmit && !o.allowPlatformRun)
      throw Error("Submission requires --allow-platform-run");
    const sets = await readJson(
      o.discovery ||
        path.join(accountPaths(o.account).artifacts, "discovery.json"),
    );
    const chosen = sets.filter(
      (s) =>
        s.eligible &&
        s.week !== 8 &&
        o.weeks.includes(s.week) &&
        o.difficulties.includes(s.difficulty),
    );
    if (!chosen.length) throw Error("No matching discovered exercises");
    const file = o.output || `authorization.${o.account}.json`;
    await writeJson(file, {
      account: o.account,
      exercises: chosen.map((s) => ({
        id: s.id,
        title: s.title,
        collegeAuthorized: true,
        ungraded: true,
        aiAllowed: true,
        allowPlatformRun: !!o.allowPlatformRun,
        allowSubmit: !!o.allowSubmit,
        allowFinalize: !!o.allowFinalize,
        allowTerms: !!o.acceptTerms,
      })),
    });
    console.table(chosen.map((s) => ({ id: s.id, title: s.title })));
    console.log("Authorization saved:", file);
  });
account(
  program
    .command("check-groq")
    .description(
      "Verify configured Groq model; optionally generate and locally test C",
    ),
)
  .option("--generate", "make one coding request")
  .option("--allow-local-execution", "execute generated smoke-test C locally")
  .action(async (o) => {
    const config = llmConfig();
    if (config.provider !== "groq") throw Error("Set POLYMATH_PROVIDER=groq");
    const client = groqClient(config);
    let models;
    try {
      models = await client.models.list();
    } catch (e) {
      throw Error(
        "Groq model check failed" +
          (e.status ? " (HTTP " + e.status + ")" : ""),
      );
    }
    if (!models.data?.some((m) => m.id === config.model))
      throw Error("Configured model is not available to this key");
    console.log("Available model:", config.model);
    if (o.generate) {
      const q = {
        title: "Sum two integers",
        statement:
          "Read two integers and print their sum followed by a newline. No prompts.",
        constraints: "-10000 <= each integer <= 10000",
        language: "C",
        testCases: [
          { input: "2 3", output: "5\n" },
          { input: "-4 7", output: "3\n" },
          { input: "0 0", output: "0\n" },
        ],
      };
      const code = await generateGroq(q, null, { config, client });
      const local = await testC(code, q.testCases, {
        allowExecution: !!o.allowLocalExecution,
      });
      await writeJson(
        path.join(accountPaths(o.account).artifacts, "groq-validation.json"),
        {
          model: config.model,
          time: new Date().toISOString(),
          passed: local.passed,
          stage: local.stage,
          tests: local.tests,
        },
      );
      console.log("Groq C validation:", local.passed ? "passed" : local.stage);
      if (!local.passed) process.exitCode = 1;
    }
  });
program.parseAsync().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
