import { writeJson } from "./config.js";
import path from "node:path";
export class Dashboard {
  constructor(paths, account) {
    this.paths = paths;
    this.state = {
      account,
      ownerPid: process.pid,
      sessionRetained: false,
      fullyPassedQuestions: 0,
      acceptedPartialQuestions: 0,
      unresolvedQuestions: 0,
      completedSets: 0,
      partiallyCompletedSets: 0,
      skippedSets: 0,
      totalSets: 0,
      previouslyCompleted: 0,
      newlyCompleted: 0,
      pendingSets: 0,
      authorizedPending: 0,
      questionsSolved: 0,
      questionsReviewed: 0,
      testsPassed: 0,
      testsFailed: 0,
      currentWeek: null,
      currentDifficulty: null,
      currentQuestion: null,
      state: "starting",
      unresolved: [],
      updated: new Date().toISOString(),
    };
  }
  async update(patch = {}) {
    Object.assign(this.state, patch, { updated: new Date().toISOString() });
    await writeJson(
      path.join(this.paths.artifacts, "dashboard.json"),
      this.state,
    );
    console.log(
      `[${this.state.state}] ${this.state.account} | sets ${this.state.newlyCompleted} new / ${this.state.previouslyCompleted} previous / ${this.state.pendingSets} pending | full ${this.state.fullyPassedQuestions} / accepted 9-10 ${this.state.acceptedPartialQuestions} / unresolved ${this.state.unresolvedQuestions} | tests +${this.state.testsPassed} -${this.state.testsFailed}`,
    );
  }
  async results(result) {
    const tests = result.tests || [];
    await this.update({
      testsPassed:
        this.state.testsPassed +
        (result.passedCount ?? tests.filter((t) => t.passed).length),
      testsFailed:
        this.state.testsFailed +
        (result.failedCount ?? tests.filter((t) => !t.passed).length),
    });
  }
  async error(set, q, error) {
    const item = {
      set: set?.title,
      question: q?.number,
      message: error.message,
    };
    this.state.unresolved.push(item);
    await this.update({ state: "unresolved" });
  }
}
