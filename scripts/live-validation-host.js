// Development harness: keeps an unresolved authorized session open while an
// adapter is fixed. The standalone CLI does not depend on this harness.
import fs from "node:fs/promises";
import path from "node:path";
import { accountPaths, readJson, writeJson } from "../src/config.js";
import { openBrowser } from "../src/browser.js";
const paths = accountPaths(process.argv[2] || "personal");
const commandFile = path.join(paths.dir, "validation-command.json");
await fs.rm(commandFile, { force: true });
let browser, lastId;
console.log("Validation host ready.");
for (;;) {
  await new Promise((r) => setTimeout(r, 300));
  const command = await readJson(commandFile).catch(() => null);
  if (!command || command.id === lastId) continue;
  lastId = command.id;
  try {
    let result;
    if (command.action === "run") {
      if (!browser || browser.page.isClosed())
        browser = await openBrowser(paths);
      const version = Date.now();
      const nav = await import("../src/navigation.js?v=" + version);
      const results = await import("../src/results.js?v=" + version);
      const editor = await import("../src/editor.js?v=" + version);
      const { run } = await import("../src/runner.js?v=" + version);
      result = await run({ ...command.options, keepOpenOnError: true }, paths, {
        openBrowser: async () => browser,
        ...nav,
        ...results,
        ...editor,
      });
    } else if (command.action === "inspect") {
      result = [];
      for (const p of browser.context.pages()) {
        if (!p.url().includes("/exams/")) continue;
        result.push({
          url: p.url(),
          text: await p.locator("body").innerText(),
          controls: await p
            .locator("button,[role=dialog],[role=alertdialog],[role=checkbox]")
            .evaluateAll((es) =>
              es.map((e) => ({
                tag: e.tagName,
                role: e.getAttribute("role"),
                text: e.innerText,
                disabled: e.disabled,
                html: e.outerHTML.replace(/<svg[\s\S]*?<\/svg>/g, ""),
              })),
            ),
        });
      }
    } else if (command.action === "quit") {
      if (browser && !browser.page.isClosed())
        throw Error("Close or finish the session before quitting this host.");
      break;
    } else throw Error("Unsupported diagnostic action");
    await writeJson(
      path.join(paths.artifacts, "validation-host-response.json"),
      { id: lastId, result },
    );
    console.log("Command finished:", lastId);
  } catch (error) {
    await writeJson(
      path.join(paths.artifacts, "validation-host-response.json"),
      { id: lastId, error: error.message },
    );
    console.error(error.message);
  }
}
