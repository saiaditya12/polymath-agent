import fs from "node:fs/promises";
import path from "node:path";
import { openBrowser } from "./browser.js";
import { discover } from "./discovery.js";
import { authorize } from "./policy.js";
import {
  enterSet,
  selectQuestion,
  saveQuestion,
  finalizeSet,
  quitSet,
} from "./navigation.js";
import { readEditor, writeEditor } from "./editor.js";
import { generate } from "./generator.js";
import { testC } from "./compiler.js";
import { runPlatform } from "./results.js";
import { Progress } from "./progress.js";
import { Control } from "./control.js";
import { readJson, writeJson, llmConfig } from "./config.js";
import { Dashboard } from "./dashboard.js";
import { recoverable, waitForManualLogin } from "./recovery.js";
import { ensureQuestion } from "./extraction.js";
import {
  submissionAcceptance,
  savedStatus,
  isSaved,
  retryLimit,
} from "./acceptance.js";
export function isStarterCode(code) {
  return (
    /^#include<stdio\.h>intmain\((?:void)?\)\{return0;\}$/.test(
      code.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, "").replace(/\s/g, ""),
    ) || !code.trim()
  );
}
export async function restoreCorrectionState(old, original, solutionFile) {
  if (["unresolved", "failed"].includes(old?.status))
    return {
      feedback: JSON.parse(old.tests || "null"),
      code: await fs.readFile(solutionFile, "utf8").catch((e) => {
        if (e.code === "ENOENT") return original;
        throw e;
      }),
    };
  if (old?.status === "generating") {
    const feedback = JSON.parse(old.tests || "null");
    if (feedback?.evaluation === "submission" && feedback.passed === false)
      return {
        feedback,
        code: await fs.readFile(solutionFile, "utf8"),
      };
  }
  return { feedback: null, code: "" };
}
export function repeatsFailedSubmission(feedback, previousCode, nextCode) {
  return (
    feedback?.evaluation === "submission" &&
    feedback.failedCount > 0 &&
    nextCode === previousCode
  );
}
export function acceptedSourceMatches(accepted, editor) {
  // The live save/reload path removes one terminal newline after the closing brace.
  // No interior whitespace, strings, comments, or statements are normalized.
  const normalize = (s) => s.replace(/\r\n/g, "\n").replace(/}\n?$/, "}");
  return normalize(accepted) === normalize(editor);
}
const defaults = {
  generate,
  openBrowser,
  discover,
  enterSet,
  selectQuestion,
  readEditor,
  writeEditor,
  runPlatform,
  saveQuestion,
  finalizeSet,
  quitSet,
};
export async function run(options, paths, services = {}) {
  const {
    generate,
    openBrowser,
    discover,
    enterSet,
    selectQuestion,
    readEditor,
    writeEditor,
    runPlatform,
    saveQuestion,
    finalizeSet,
    quitSet,
  } = { ...defaults, ...services };
  options = { ...options, retries: retryLimit(options.retries) };
  const control = services.control || new Control(paths);
  const dashboard = new Dashboard(paths, options.account);
  let coursePage,
    context,
    db,
    discoveredSets = [];
  let needsAttention = false;
  const visitedSets = new Set();
  const summary = {
    ownerPid: process.pid,
    mode: options.mode,
    sets: 0,
    extracted: 0,
    reviewed: 0,
    saved: 0,
    skipped: 0,
    skippedSets: 0,
    failures: [],
    stopped: false,
  };
  if (!services.control) await control.start();
  else await writeJson(paths.control, { state: "running" });
  const checkpoint = () => control.checkpoint();
  try {
    db = new Progress(paths.db);
    const browser = await openBrowser(paths);
    context = browser.context;
    let page = browser.page;
    coursePage = await context.newPage();
    control.onStop = () => {
      void context.close().catch(() => {});
    };
    const recoverLogin = () =>
      waitForManualLogin(
        /\/login|\/signin|\/auth/.test(page.url()) ? page : coursePage,
        paths,
        {
          checkpoint,
          timeout: options.loginTimeout || 300000,
          onWait: () => dashboard.update({ state: "waiting-for-manual-login" }),
        },
      );
    const recovery = {
      retries: options.browserRetries ?? 2,
      signal: control.abort.signal,
      checkpoint,
      recover: recoverLogin,
      onRetry: () => dashboard.update({ state: "recovering-browser" }),
    };
    const findSets = (selection = {}) =>
      recoverable(
        () =>
          discover(coursePage, {
            weeks: options.weeks,
            difficulties: options.difficulties,
            inspect: true,
            checkpoint,
            paths,
            ...selection,
          }),
        recovery,
      );
    const sets = await findSets();
    discoveredSets = sets;
    const activePages = context
      .pages()
      .filter((p) => /\/exams\/[^/]+\/exam/.test(p.url()));
    if (activePages.length > 1)
      throw Error(
        "Multiple active exam tabs require reconciliation before continuing.",
      );
    if (activePages.length === 1) {
      page = activePages[0];
      const active = sets.find(
        (s) =>
          new URL(s.url, page.url()).pathname.split("/")[2] ===
          new URL(page.url()).pathname.split("/")[2],
      );
      if (
        active?.completed &&
        db.get(active.id, 0)?.status === "finalization-pending" &&
        db.allAccepted(active.id, active.total) &&
        (await page
          .getByText("Your exam has been submitted successfully.", {
            exact: true,
          })
          .isVisible())
      ) {
        db.put(active, { number: 0 }, "completed");
        console.log("Reconciled verified final submission:", active.title);
        await page.close();
        page = await context.newPage();
      } else if (!active || active.completed)
        throw Error(
          "An existing exam tab is outside the pending selection; retained for reconciliation.",
        );
      sets.splice(sets.indexOf(active), 1);
      sets.unshift(active);
    }
    await dashboard.update({
      state: "discovered",
      totalSets: sets.length,
      previouslyCompleted: sets.filter((s) => s.completed).length,
      pendingSets: sets.filter((s) => !s.completed).length,
      questionsSolved: db
        .rows()
        .filter((r) => isSaved(r.status) && sets.some((s) => s.id === r.set_id))
        .length,
    });
    await writeJson(path.join(paths.artifacts, "discovery.json"), sets);
    if (options.mode === "dry-run") {
      console.table(
        sets.map(({ title, total, completed }) => ({
          title,
          total,
          completed,
        })),
      );
      return summary;
    }
    const manifest = await readJson(options.authorization);
    const config = llmConfig();
    if (options.model) config.model = options.model;
    if (options.fallbackModels)
      config.fallbackModels = options.fallbackModels
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean)
        .slice(0, 3);
    // Explicit bounded settings are also useful to resume a retained validation session.
    if (options.maxTokens) config.maxTokens = options.maxTokens;
    if (options.reasoningEffort)
      config.reasoningEffort = options.reasoningEffort;
    await dashboard.update({
      authorizedPending: sets.filter(
        (s) => !s.completed && manifest.exercises?.some((e) => e.id === s.id),
      ).length,
    });
    for (const set of sets) {
      await checkpoint();
      if (visitedSets.has(set.id)) {
        summary.skippedSets++;
        continue;
      }
      visitedSets.add(set.id);
      if (set.completed) {
        if (
          db.get(set.id, 0)?.status === "finalization-pending" &&
          db.allAccepted(set.id, set.total)
        )
          db.put(set, { number: 0 }, "completed");
        summary.skipped++;
        summary.skippedSets++;
        continue;
      }
      if (!manifest.exercises?.some((e) => e.id === set.id)) {
        console.log("Not authorized; skipped:", set.title);
        summary.skipped++;
        summary.skippedSets++;
        continue;
      }
      authorize(set, manifest, options.account, {
        submit: options.mode === "submit",
        finalize: options.finalize,
        platformTest: options.platformTest || options.mode === "submit",
      });
      summary.sets++;
      await dashboard.update({
        state: "opening-set",
        currentWeek: set.week,
        currentDifficulty: set.difficulty,
      });
      let q;
      let setAttempts = 0;
      const setDeadline = Date.now() + (options.setMinutes ?? 30) * 60000;
      try {
        if (db.get(set.id, 0)?.status === "completed") {
          summary.skipped++;
          summary.skippedSets++;
          continue;
        }
        if (
          ["finalization-pending", "quit-pending"].includes(
            db.get(set.id, 0)?.status,
          )
        )
          throw Error(
            "Prior finalization outcome is unknown; inspect the session manually.",
          );
        // Recheck live completion/account before each set, not just at run start.
        const latest = (
          await findSets({ weeks: [set.week], difficulties: [set.difficulty] })
        ).find((s) => s.id === set.id);
        if (!latest)
          throw Error("Exercise disappeared from current account discovery.");
        if (latest.completed) {
          summary.skipped++;
          summary.skippedSets++;
          continue;
        }
        Object.assign(set, latest);
        q = await recoverable(
          () => enterSet(page, set, manifest, options.account),
          recovery,
        );
        const total = q.total;
        // Record submitted markers before selecting other questions; selected styling masks them.
        const remoteSubmitted = new Set(
          q.navigation.filter((n) => n.submitted).map((n) => n.number),
        );
        if (total > 1) {
          const alternate = await selectQuestion(page, q.number === 1 ? 2 : 1);
          for (const item of alternate.navigation)
            if (item.submitted) remoteSubmitted.add(item.number);
        }
        for (let n = 1; n <= total; n++) {
          await checkpoint();
          const old = db.get(set.id, n);
          if (remoteSubmitted.has(n) && options.mode !== "submit") {
            summary.skipped++;
            continue;
          }
          if (isSaved(old?.status)) {
            const current = await selectQuestion(page, n);
            if (current.hash !== old.hash)
              throw Error(
                "Saved question changed; manual reconciliation required.",
              );
            summary.skipped++;
            continue;
          }
          if (
            ["submission-pending", "finalization-pending"].includes(old?.status)
          )
            throw Error(
              "Prior consequential action has an uncertain/unfinished outcome for question " +
                n +
                ". Inspect it manually before resuming.",
            );
          q = await recoverable(() => selectQuestion(page, n), {
            ...recovery,
            recover: async () => {
              await recoverLogin();
              if (await page.locator(".monaco-editor").isVisible()) return;
              await enterSet(page, set, manifest, options.account);
            },
          });
          await dashboard.update({ state: "question", currentQuestion: n });
          if (old?.hash && old.hash !== q.hash)
            throw Error(
              "Question content changed since prior run; manual review required.",
            );
          const dir = path.join(paths.artifacts, set.id, String(n));
          await fs.mkdir(dir, { recursive: true });
          await writeJson(path.join(dir, "question.json"), q);
          await fs.mkdir(paths.solutions, { recursive: true });
          const original = await readEditor(page);
          if (
            ["submitted", "save-pending"].includes(old?.status) ||
            submissionAcceptance(JSON.parse(old?.tests || "null"))
          ) {
            const evidence = JSON.parse(old.tests || "{}");
            const accepted = await fs.readFile(
              path.join(dir, "solution.c"),
              "utf8",
            );
            if (
              !submissionAcceptance(evidence) ||
              !acceptedSourceMatches(accepted, original)
            ) {
              await fs.writeFile(path.join(dir, "resume-editor.c"), original);
              throw Error(
                `Cannot resume saving without matching accepted-source evidence (passed=${evidence.passed}, evaluation=${evidence.evaluation}, acceptedLength=${accepted.length}, editorLength=${original.length}).`,
              );
            }
            db.put(set, q, "save-pending");
            await saveQuestion(page, q, { checkpoint });
            db.put(set, q, savedStatus(evidence));
            summary.saved++;
            await dashboard.update({
              questionsSolved: dashboard.state.questionsSolved + 1,
              ...db.report(discoveredSets).counts,
            });
            continue;
          }
          await fs
            .writeFile(path.join(dir, "original.c"), original, { flag: "wx" })
            .catch((e) => {
              if (e.code !== "EEXIST") throw e;
            });
          db.put(set, q, "extracted", { error: "" });
          console.log(`${set.title} — question ${n}/${total}: ${q.title}`);
          summary.extracted++;
          if (options.extractOnly) continue;
          const restored = await restoreCorrectionState(
            old,
            original,
            path.join(dir, "solution.c"),
          );
          const priorBest = db.best(set, q);
          if (priorBest) {
            restored.code = priorBest.source;
            restored.feedback = priorBest.result;
          }
          let passed = false,
            feedback = restored.feedback,
            code = restored.code;
          if (feedback?.passed === false && code)
            db.candidate(set, q, code, "failed");
          if (code && feedback?.evaluation === "submission")
            db.rememberBest(set, q, code, "submission", feedback);
          const remember = async (stage, result) => {
            const best = db.rememberBest(set, q, code, stage, result);
            await fs.writeFile(path.join(dir, "solution.c"), best.source);
            await writeJson(path.join(dir, "best-result.json"), {
              stage: best.stage,
              result: best.result,
            });
            return best;
          };
          const restoreBest = async () => {
            const best = db.best(set, q);
            if (!best) return;
            code = best.source;
            feedback = best.result;
            db.put(set, q, "failed", { tests: best.result });
            if (options.mode === "submit" && options.replaceExisting)
              await writeEditor(page, q, code);
          };
          const questionDeadline =
            Date.now() + (options.questionMinutes ?? 10) * 60000;
          for (let attempt = 0; attempt <= options.retries; attempt++) {
            await checkpoint();
            if (
              setAttempts >= (options.setAttempts ?? 40) ||
              Date.now() >= setDeadline ||
              Date.now() >= questionDeadline
            ) {
              feedback = {
                ...feedback,
                error: "Configured question or set budget exhausted",
              };
              break;
            }
            setAttempts++;
            db.put(set, q, "generating", { retries: attempt });
            const previousCode = code;
            const candidate =
              remoteSubmitted.has(n) && attempt === 0 && !feedback
                ? original
                : await generate(q, feedback, {
                    config,
                    paths,
                    signal: AbortSignal.any([
                      control.abort.signal,
                      AbortSignal.timeout(
                        Math.max(
                          1,
                          Math.min(questionDeadline, setDeadline) - Date.now(),
                        ),
                      ),
                    ]),
                    previousCode,
                  });
            if (
              repeatsFailedSubmission(feedback, previousCode, candidate) ||
              db.rejected(set, q, candidate)
            ) {
              feedback = {
                ...feedback,
                error:
                  "Groq returned the unchanged candidate after a failed submission; stopped to avoid repeating it.",
              };
              continue;
            }
            code = candidate;
            await fs.writeFile(path.join(dir, "candidate.c"), code);
            const local = await testC(code, q.testCases, {
              allowExecution: options.localExecution,
              signal: control.abort.signal,
            });
            await writeJson(path.join(dir, "local-results.json"), local);
            db.put(set, q, "local-tested", { tests: local, retries: attempt });
            db.evaluation(set, q, "local", local);
            await remember("local", local);
            await dashboard.results(local);
            if (!local.passed) {
              db.candidate(set, q, code, "failed");
              feedback = local;
              if (
                ["execution-not-authorized", "no-visible-tests"].includes(
                  local.stage,
                )
              )
                break;
              await restoreBest();
              continue;
            }
            if (!options.platformTest && options.mode === "review") {
              passed = true;
              break;
            }
            if (
              !isStarterCode(original) &&
              original !== code &&
              !options.replaceExisting
            ) {
              feedback = {
                error:
                  "Existing editor content preserved. Review original.c and solution.c; use --replace-existing only if appropriate.",
              };
              break;
            }
            await checkpoint();
            db.put(set, q, "platform-testing");
            let platform;
            try {
              platform = await recoverable(
                async () => {
                  await ensureQuestion(page, q);
                  await writeEditor(page, q, code);
                  return runPlatform(page, q, { checkpoint });
                },
                {
                  ...recovery,
                  recover: async () => {
                    await recoverLogin();
                    if (!(await page.locator(".monaco-editor").isVisible()))
                      await enterSet(page, set, manifest, options.account);
                    await selectQuestion(page, n);
                  },
                },
              );
            } finally {
              if (options.mode === "review" && !control.abort.signal.aborted)
                await writeEditor(page, q, original);
            }
            await writeJson(path.join(dir, "platform-results.json"), platform);
            db.put(set, q, "public-tested", { tests: platform });
            db.evaluation(set, q, "public", platform);
            await remember("public", platform);
            await dashboard.results(platform);
            if (!platform.passed) {
              db.candidate(set, q, code, "failed");
              feedback = platform;
              await restoreBest();
              continue;
            }
            if (options.mode === "review") {
              passed = true;
              break;
            }
            authorize(set, manifest, options.account, { submit: true });
            await checkpoint();
            db.put(set, q, "submission-pending");
            db.candidate(set, q, code, "pending");
            const evaluated = await runPlatform(page, q, {
              submit: true,
              checkpoint,
            });
            db.evaluation(set, q, "submission", evaluated);
            await remember("submission", evaluated);
            await dashboard.results(evaluated);
            await writeJson(
              path.join(dir, "submission-results.json"),
              evaluated,
            );
            if (!submissionAcceptance(evaluated)) {
              db.candidate(set, q, code, "failed");
              db.put(set, q, "failed", { tests: evaluated });
              feedback = evaluated;
              await restoreBest();
              continue;
            }
            db.put(set, q, "submitted", { tests: evaluated });
            db.candidate(
              set,
              q,
              code,
              submissionAcceptance(evaluated) === "partial"
                ? "accepted-partial"
                : "accepted",
            );
            await checkpoint();
            db.put(set, q, "save-pending");
            await saveQuestion(page, q, { checkpoint });
            db.put(set, q, savedStatus(evaluated));
            summary.saved++;
            await dashboard.update({
              questionsSolved: dashboard.state.questionsSolved + 1,
              ...db.report(discoveredSets).counts,
            });
            passed = true;
            break;
          }
          if (passed && options.mode === "review") {
            db.put(set, q, "reviewed");
            summary.reviewed++;
            await dashboard.update({
              questionsReviewed: dashboard.state.questionsReviewed + 1,
            });
          }
          if (!passed) {
            await restoreBest();
            db.put(set, q, "unresolved", {
              error: JSON.stringify(feedback),
              retries: db.get(set.id, q.number)?.retries || 0,
            });
            const error = Error(
              "Question " +
                n +
                " unresolved after bounded attempts; preserving progress and quitting this practice set.",
            );
            summary.failures.push({
              set: set.title,
              question: n,
              error: error.message,
            });
            await dashboard.error(set, q, error);
            const report = db.report(discoveredSets);
            await writeJson(
              path.join(paths.artifacts, "unresolved-queue.json"),
              report.unresolved,
            );
            console.error(error.message);
            throw error;
          }
        }
        if (options.mode === "submit" && options.finalize) {
          if (!db.allAccepted(set.id, total)) {
            q = null;
            throw Error(
              "Unresolved questions remain. Session retained without overall submission or switching to another timed session.",
            );
          }
          db.put(set, { number: 0 }, "finalization-pending");
          await finalizeSet(page, set, manifest, options.account, db, total, {
            checkpoint,
          });
          const verified = (
            await findSets({
              weeks: [set.week],
              difficulties: [set.difficulty],
            })
          ).find((s) => s.id === set.id);
          if (!verified?.completed)
            throw Error(
              "Final confirmation appeared but View Report is not verified; outcome remains pending.",
            );
          db.put(set, { number: 0 }, "completed");
          set.completed = true;
          await dashboard.update({
            newlyCompleted: dashboard.state.newlyCompleted + 1,
            pendingSets: dashboard.state.pendingSets - 1,
          });
          await page.close();
          page = await context.newPage();
        }
      } catch (error) {
        if (q) {
          const status = db.get(set.id, q.number)?.status;
          const retained = [
            "saved",
            "saved-partial",
            "submitted",
            "save-pending",
            "submission-pending",
          ].includes(status);
          db.put(set, q, retained ? status : "unresolved", {
            error: error.message,
          });
        }
        if (control.abort.signal.aborted) throw error;
        summary.failures.push({ set: set.title, error: error.message });
        await dashboard.error(set, q, error);
        const report = db.report(discoveredSets);
        await writeJson(
          path.join(paths.artifacts, "completion-report.json"),
          report,
        );
        await writeJson(
          path.join(paths.artifacts, "unresolved-queue.json"),
          report.unresolved,
        );
        console.error(set.title + ": " + error.message);
        const activeExam = context
          .pages()
          .some((p) => /\/exams\/[^/]+\/exam/.test(p.url()));
        if (activeExam) {
          if (options.mode !== "submit") {
            needsAttention = true;
            break;
          }
          try {
            // Never repeat an ambiguous Submit or Quit. Known failed candidates can
            // leave via the explicitly authorized save-progress confirmation only.
            if (
              error.outcomeUnknown ||
              ["submission-pending", "save-pending"].includes(
                q && db.get(set.id, q.number)?.status,
              ) ||
              ["finalization-pending", "quit-pending"].includes(
                db.get(set.id, 0)?.status,
              )
            )
              throw Error(
                "Consequential outcome needs reconciliation before Quit.",
              );
            db.put(set, { number: 0 }, "quit-pending");
            const best = q && db.best(set, q);
            if (best && options.replaceExisting) {
              await writeEditor(page, q, best.source);
              await fs.writeFile(
                path.join(
                  paths.artifacts,
                  set.id,
                  String(q.number),
                  "solution.c",
                ),
                best.source,
              );
              // Persist the best draft through the normal Save control before Quit.
              // It remains unresolved, regardless of this successful draft save.
              await saveQuestion(page, q, { checkpoint });
              db.put(set, q, "unresolved", {
                tests: best.result,
                error: error.message,
              });
            }
            const exit = await quitSet(page, set, manifest, options.account, {
              checkpoint,
            });
            if (!exit?.closed || !exit?.progressSaved)
              throw Error("Quit was not verified.");
            db.put(set, { number: 0 }, "quit-saved", {
              tests: exit,
              error: error.message,
            });
            await dashboard.update({
              state: "quit-saved",
              ...db.report(discoveredSets).counts,
            });
          } catch (quitError) {
            summary.failures.push({ set: set.title, error: quitError.message });
            await dashboard.error(set, q, quitError);
            needsAttention = true;
            break;
          }
        }
      }
    }
  } catch (error) {
    if (control.abort.signal.aborted) summary.stopped = true;
    else {
      needsAttention = true;
      summary.failures.push({ error: error.message });
      console.error(error.message);
      await dashboard.error(null, null, error);
    }
  } finally {
    const retainSession =
      !!context &&
      context.pages().some((p) => !p.isClosed()) &&
      needsAttention &&
      !summary.stopped;
    summary.sessionRetained = !!retainSession;
    if (
      retainSession &&
      coursePage &&
      !coursePage.isClosed() &&
      coursePage.url().includes("/activities")
    )
      await coursePage.close().catch(() => {});
    if (!retainSession) await context?.close().catch(() => {});
    else
      console.log(
        "Unresolved session left open for inspection; no refresh or automatic resubmission. Use the stop command when ready to close it.",
      );
    if (db) {
      const report = db.report(discoveredSets);
      report.counts.skippedSets = summary.skippedSets;
      summary.exercises = report.exercises;
      summary.counts = { ...report.counts, skippedSets: summary.skippedSets };
      await dashboard.update({
        ...summary.counts,
        sessionRetained: !!retainSession,
      });
      await writeJson(
        path.join(paths.artifacts, "completion-report.json"),
        report,
      );
      await writeJson(
        path.join(paths.artifacts, "unresolved-queue.json"),
        report.unresolved,
      );
      db.close();
    }
    if (retainSession) {
      if (!control.contextBound) {
        control.contextBound = true;
        context.once("close", () => void control.close());
      }
      Object.defineProperty(summary, "retained", {
        value: { context, control },
        enumerable: false,
      });
    } else await control.close();
    await writeJson(path.join(paths.artifacts, "last-summary.json"), summary);
    await dashboard.update({
      state: summary.stopped
        ? "stopped"
        : summary.failures.length
          ? !retainSession || options.keepOpenOnError
            ? "completed-with-errors"
            : "waiting-for-retry"
          : "finished",
    });
    console.log(JSON.stringify(summary, null, 2));
    await fs.appendFile(
      path.join(paths.artifacts, "run-history.jsonl"),
      JSON.stringify({
        time: new Date().toISOString(),
        summary,
        dashboard: dashboard.state,
      }) + "\n",
    );
  }
  return summary;
}
