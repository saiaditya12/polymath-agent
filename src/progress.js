import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { candidateRank, isSaved } from "./acceptance.js";
export function candidateHash(code) {
  return createHash("sha256")
    .update(code.replace(/\r\n/g, "\n").trim())
    .digest("hex");
}
export class Progress {
  constructor(file) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    this.db = new DatabaseSync(file);
    this.db.exec(
      `PRAGMA journal_mode=WAL;CREATE TABLE IF NOT EXISTS progress(set_id TEXT, question INTEGER, week INTEGER, difficulty TEXT, title TEXT, status TEXT, retries INTEGER DEFAULT 0, tests TEXT, error TEXT, hash TEXT, updated TEXT, PRIMARY KEY(set_id,question));`,
    );
    this.db.exec(
      `CREATE TABLE IF NOT EXISTS evaluations(id INTEGER PRIMARY KEY,set_id TEXT,question INTEGER,stage TEXT,passed INTEGER,failed INTEGER,detail TEXT,updated TEXT);`,
    );
    this.db.exec(
      `CREATE TABLE IF NOT EXISTS candidates(set_id TEXT,question INTEGER,question_hash TEXT,source_hash TEXT,source TEXT,status TEXT,updated TEXT,PRIMARY KEY(set_id,question,question_hash,source_hash));`,
    );
    this.db.exec(
      `CREATE TABLE IF NOT EXISTS best_candidates(set_id TEXT,question INTEGER,question_hash TEXT,source TEXT,stage TEXT,rank REAL,result TEXT,updated TEXT,PRIMARY KEY(set_id,question,question_hash));`,
    );
  }
  get(id, n) {
    return this.db
      .prepare("SELECT * FROM progress WHERE set_id=? AND question=?")
      .get(id, n);
  }
  put(set, q, status, extra = {}) {
    const old = this.get(set.id, q.number) || {};
    const row = { ...old, ...extra };
    if (
      ["saved", "saved-partial", "reviewed", "completed"].includes(status) &&
      extra.error === undefined
    )
      row.error = "";
    this.db
      .prepare(
        `INSERT INTO progress VALUES(?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(set_id,question) DO UPDATE SET status=excluded.status,retries=excluded.retries,tests=excluded.tests,error=excluded.error,hash=excluded.hash,updated=excluded.updated`,
      )
      .run(
        set.id,
        q.number,
        set.week,
        set.difficulty,
        set.title,
        status,
        row.retries || 0,
        typeof row.tests === "string"
          ? row.tests
          : JSON.stringify(row.tests || []),
        row.error || "",
        q.hash || row.hash || "",
        new Date().toISOString(),
      );
  }
  rows() {
    return this.db
      .prepare(
        "SELECT * FROM progress ORDER BY week,difficulty,set_id,question",
      )
      .all();
  }
  allPassed(id, total) {
    const rows = this.db
      .prepare(
        "SELECT question,status FROM progress WHERE set_id=? AND question>0",
      )
      .all(id);
    return (
      rows.length === total &&
      Array.from({ length: total }, (_, i) => i + 1).every((n) =>
        rows.some((r) => r.question === n && r.status === "saved"),
      )
    );
  }
  allAccepted(id, total) {
    return (
      Number.isInteger(total) &&
      total > 0 &&
      Array.from({ length: total }, (_, i) => this.get(id, i + 1)).every(
        (r) => r && isSaved(r.status),
      )
    );
  }
  best(set, q) {
    const row = this.db
      .prepare(
        "SELECT * FROM best_candidates WHERE set_id=? AND question=? AND question_hash=?",
      )
      .get(set.id, q.number, q.hash);
    return row ? { ...row, result: JSON.parse(row.result) } : null;
  }
  rememberBest(set, q, code, stage, result) {
    const rank = candidateRank(stage, result),
      old = this.best(set, q);
    if (old && rank <= old.rank) return old;
    this.db
      .prepare(
        `INSERT INTO best_candidates VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(set_id,question,question_hash) DO UPDATE SET source=excluded.source,stage=excluded.stage,rank=excluded.rank,result=excluded.result,updated=excluded.updated`,
      )
      .run(
        set.id,
        q.number,
        q.hash,
        code,
        stage,
        rank,
        JSON.stringify(result),
        new Date().toISOString(),
      );
    return this.best(set, q);
  }
  close() {
    this.db.close();
  }
  candidate(set, q, code, status) {
    this.db
      .prepare(
        `INSERT INTO candidates VALUES(?,?,?,?,?,?,?) ON CONFLICT(set_id,question,question_hash,source_hash) DO UPDATE SET status=excluded.status,updated=excluded.updated`,
      )
      .run(
        set.id,
        q.number,
        q.hash,
        candidateHash(code),
        code,
        status,
        new Date().toISOString(),
      );
  }
  rejected(set, q, code) {
    return !!this.db
      .prepare(
        "SELECT 1 FROM candidates WHERE set_id=? AND question=? AND question_hash=? AND source_hash=? AND status IN ('failed','pending')",
      )
      .get(set.id, q.number, q.hash, candidateHash(code));
  }
  report(sets = []) {
    const rows = this.rows();
    const completed = new Set([
      ...rows
        .filter((r) => r.question === 0 && r.status === "completed")
        .map((r) => r.set_id),
    ]);
    const unresolved = rows.filter(
      (r) =>
        (r.question > 0 ||
          ["finalization-pending", "quit-pending"].includes(r.status)) &&
        !completed.has(r.set_id) &&
        !["saved", "saved-partial", "reviewed"].includes(r.status),
    );
    const exercises = [...new Map(sets.map((s) => [s.id, s])).values()].map(
      (s) => {
        const records = rows.filter((r) => r.set_id === s.id),
          root = records.find((r) => r.question === 0);
        let status = "pending";
        if (root?.status === "completed") status = "completed";
        else if (root?.status === "quit-saved") status = "partially-completed";
        else if (s.completed && unresolved.some((r) => r.set_id === s.id))
          status = "blocked";
        else if (s.completed) status = "completed";
        else if (
          records.some((r) =>
            [
              "submission-pending",
              "finalization-pending",
              "quit-pending",
              "save-pending",
              "blocked",
            ].includes(r.status),
          )
        )
          status = "blocked";
        else if (
          records.some((r) => ["unresolved", "failed"].includes(r.status))
        )
          status = "unresolved";
        else if (records.some((r) => r.question > 0))
          status = "partially-completed";
        return {
          id: s.id,
          title: s.title,
          status,
          saved: records.filter((r) => isSaved(r.status)).length,
          fullyPassed: records.filter(
            (r) => r.question > 0 && r.status === "saved",
          ).length,
          acceptedPartial: records.filter((r) => r.status === "saved-partial")
            .length,
          unresolvedQuestions: unresolved.filter(
            (r) => r.set_id === s.id && r.question > 0,
          ).length,
          total: s.total,
          completionSource:
            root?.status === "completed"
              ? "verified-agent"
              : s.completed
                ? "platform-existing"
                : null,
        };
      },
    );
    return {
      updated: new Date().toISOString(),
      exercises,
      unresolved,
      counts: {
        fullyPassedQuestions: rows.filter(
          (r) => r.question > 0 && r.status === "saved",
        ).length,
        acceptedPartialQuestions: rows.filter(
          (r) => r.status === "saved-partial",
        ).length,
        unresolvedQuestions: unresolved.filter((r) => r.question > 0).length,
        completedSets: exercises.filter((s) => s.status === "completed").length,
        partiallyCompletedSets: exercises.filter(
          (s) => s.status === "partially-completed",
        ).length,
      },
    };
  }
  evaluation(set, q, stage, result) {
    const tests = result.tests || [];
    this.db
      .prepare(
        "INSERT INTO evaluations(set_id,question,stage,passed,failed,detail,updated) VALUES(?,?,?,?,?,?,?)",
      )
      .run(
        set.id,
        q.number,
        stage,
        result.passedCount ?? tests.filter((t) => t.passed).length,
        result.failedCount ?? tests.filter((t) => !t.passed).length,
        JSON.stringify(result),
        new Date().toISOString(),
      );
  }
  totals() {
    return this.db
      .prepare(
        "SELECT COALESCE(SUM(passed),0) passed,COALESCE(SUM(failed),0) failed FROM evaluations",
      )
      .get();
  }
}
