import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { chromium } from "playwright";
import { Control } from "../src/control.js";
import { accountPaths, writeJson } from "../src/config.js";
import { runStandalone, waitForRetry } from "../src/standalone.js";

test("PowerShell retry reuses the real browser and continuous account lock without refreshing", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "polymath-retry-"));
  const paths = accountPaths("retry_fixture", root),
    control = new Control(paths);
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext(),
    page = await context.newPage();
  let navigations = 0;
  page.on("framenavigated", () => navigations++);
  await page.goto("about:blank");
  const initial = navigations;
  let attempts = 0;
  try {
    await control.start();
    const finished = runStandalone(
      { account: "retry_fixture" },
      paths,
      async (o, p, services) => {
        attempts++;
        if (attempts === 1)
          return {
            failures: [{ error: "bounded failure" }],
            retained: { context, control },
          };
        assert.equal(services.control, control);
        const reused = await services.openBrowser();
        assert.equal(reused.context, context);
        assert.equal(reused.page, page);
        assert.equal(navigations, initial);
        assert.equal(
          await fs.readFile(paths.lock, "utf8"),
          String(process.pid),
        );
        await writeJson(paths.control, { state: "running" });
        await control.close();
        await context.close();
        return { failures: [] };
      },
    );
    const deadline = Date.now() + 3000;
    while (!control.onRetry && Date.now() < deadline)
      await new Promise((r) => setTimeout(r, 10));
    assert.ok(control.onRetry);
    await assert.rejects(() => new Control(paths).start(), /already in use/);
    await promisify(execFile)(
      "powershell.exe",
      [
        "-NoProfile",
        "-File",
        path.resolve("run-groq.ps1"),
        "-Account",
        "retry_fixture",
        "-Action",
        "retry",
      ],
      { env: { ...process.env, POLYMATH_DATA_DIR: root } },
    );
    assert.deepEqual((await finished).failures, []);
    assert.equal(attempts, 2);
    assert.equal(context.listenerCount("close"), 0);
    await assert.rejects(() => fs.stat(paths.lock), { code: "ENOENT" });
  } finally {
    await control.close();
    await browser.close();
    await fs.rm(root, { recursive: true, force: true });
  }
});

test("closing a retained browser ends the retry wait and removes callbacks", async () => {
  const browser = await chromium.launch({ headless: true }),
    context = await browser.newContext();
  await context.newPage();
  const control = { abort: new AbortController() };
  const waiting = waitForRetry(context, control);
  await context.close();
  assert.equal(await waiting, "closed");
  assert.equal(control.onRetry, null);
  await browser.close();
});
