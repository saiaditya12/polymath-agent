import { run } from "./runner.js";
import path from "node:path";
import { readJson, writeJson } from "./config.js";

export function waitForRetry(context, control) {
  return new Promise((resolve) => {
    const finish = (action) => {
      context.off("close", closed);
      control.onRetry = null;
      resolve(action);
    };
    const closed = () => finish("closed");
    if (
      control.closed ||
      control.abort.signal.aborted ||
      !context.pages().length
    )
      return finish("closed");
    context.once("close", closed);
    control.onRetry = () => finish("retry");
  });
}

export async function runStandalone(options, paths, runAttempt = run) {
  let services = {};
  for (;;) {
    const summary = await runAttempt(options, paths, services);
    if (!summary.retained) return summary;
    const { context, control } = summary.retained;
    if (context.pages().length && !control.closed)
      console.log(
        `Session retained. Run .\\run-groq.ps1 -Account ${options.account} -Action retry for another bounded attempt in this browser. Stop closes the session.`,
      );
    if ((await waitForRetry(context, control)) !== "retry") {
      summary.sessionRetained = false;
      for (const name of ["dashboard.json", "last-summary.json"]) {
        const file = path.join(paths.artifacts, name);
        const state = await readJson(file).catch(() => null);
        if (state && state.ownerPid === process.pid)
          await writeJson(file, {
            ...state,
            sessionRetained: false,
            state: "session-closed",
          });
      }
      await control.close();
      return summary;
    }
    services = {
      control,
      openBrowser: async () => ({
        context,
        page:
          context.pages().find((p) => /\/exams\/[^/]+\/exam/.test(p.url())) ||
          context.pages()[0] ||
          (await context.newPage()),
      }),
    };
  }
}
