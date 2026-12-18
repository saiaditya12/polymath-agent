import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { once } from "node:events";
import { pathToFileURL } from "node:url";
import { chromium } from "playwright";
import { Control } from "../src/control.js";
import { accountPaths, writeJson, readJson } from "../src/config.js";
import { processAlive } from "../src/locks.js";
import { runStandalone } from "../src/standalone.js";

test("PowerShell Practice defaults apply to a new alias without accessing a profile or Groq", async () => {
  const script =
    "function global:node { ConvertTo-Json -Compress -InputObject @($args); $global:LASTEXITCODE=0 }; & './run-groq.ps1' -Practice -Account future_fixture";
  const { stdout } = await promisify(execFile)(
    "powershell.exe",
    ["-NoProfile", "-Command", script],
    { windowsHide: true },
  );
  const args = JSON.parse(stdout.trim());
  assert.equal(args[args.indexOf("--account") + 1], "future_fixture");
  assert.equal(
    args[args.indexOf("--authorization") + 1],
    "authorization.future_fixture.json",
  );
  assert.equal(args[args.indexOf("--retries") + 1], "5");
  assert.equal(args[args.indexOf("--mode") + 1], "submit");
  for (const flag of [
    "--finalize",
    "--allow-local-execution",
    "--replace-existing",
  ])
    assert.ok(args.includes(flag));
});

test("active owner is never removed; exited owner lock is reclaimed and released", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "polymath-lock-")),
    paths = accountPaths("a", root),
    control = new Control(paths);
  try {
    await control.start();
    await assert.rejects(() => new Control(paths).start(), /already in use/);
    assert.equal(await fs.readFile(paths.lock, "utf8"), String(process.pid));
    await control.close();
    const child = spawn(process.execPath, ["-e", ""], { windowsHide: true });
    await once(child, "exit");
    assert.equal(processAlive(child.pid), false);
    await fs.writeFile(paths.lock, String(child.pid));
    const replacement = new Control(paths);
    await replacement.start();
    await replacement.close();
    await assert.rejects(() => fs.stat(paths.lock), { code: "ENOENT" });
  } finally {
    await control.close();
    await fs.rm(root, { recursive: true, force: true });
  }
});
test("process exit cleans its own lock and clears retained-session claims", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "polymath-exit-")),
    paths = accountPaths("a", root);
  try {
    const src = `import {Control} from ${JSON.stringify(pathToFileURL(path.resolve("src/control.js")).href)};import {writeJson} from ${JSON.stringify(pathToFileURL(path.resolve("src/config.js")).href)};const paths=${JSON.stringify(paths)};const c=new Control(paths);await c.start();await writeJson(paths.artifacts+'/last-summary.json',{ownerPid:process.pid,sessionRetained:true});process.exit(0);`;
    const child = spawn(process.execPath, ["--input-type=module", "-e", src], {
      windowsHide: true,
      stdio: "pipe",
    });
    const [code] = await once(child, "exit");
    assert.equal(code, 0);
    await assert.rejects(() => fs.stat(paths.lock), { code: "ENOENT" });
    assert.equal(
      (await readJson(path.join(paths.artifacts, "last-summary.json")))
        .sessionRetained,
      false,
    );
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});
test("dead owner with a live persistent browser keeps its lock untouched", async () => {
  const root = await fs.mkdtemp(
      path.join(os.tmpdir(), "polymath-browser-lock-"),
    ),
    paths = accountPaths("a", root);
  await fs.mkdir(paths.dir, { recursive: true });
  const context = await chromium.launchPersistentContext(paths.profile, {
    headless: true,
  });
  try {
    const child = spawn(process.execPath, ["-e", ""], { windowsHide: true });
    await once(child, "exit");
    await fs.writeFile(paths.lock, String(child.pid));
    await assert.rejects(
      () => new Control(paths).start(),
      /browser profile is still in use/,
    );
    assert.equal(await fs.readFile(paths.lock, "utf8"), String(child.pid));
  } finally {
    await context.close();
    await fs.rm(root, { recursive: true, force: true });
  }
});
test("closing retained session clears persisted lifecycle and releases account lock", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "polymath-lifecycle-")),
    paths = accountPaths("a", root),
    control = new Control(paths);
  const browser = await chromium.launch({ headless: true }),
    context = await browser.newContext();
  await context.newPage();
  try {
    await control.start();
    for (const n of ["dashboard.json", "last-summary.json"])
      await writeJson(path.join(paths.artifacts, n), {
        ownerPid: process.pid,
        sessionRetained: true,
        state: "waiting-for-retry",
      });
    const summary = { sessionRetained: true, retained: { context, control } };
    const pending = runStandalone({ account: "a" }, paths, async () => summary);
    await context.close();
    assert.equal((await pending).sessionRetained, false);
    assert.equal(
      (await readJson(path.join(paths.artifacts, "dashboard.json")))
        .sessionRetained,
      false,
    );
    await assert.rejects(() => fs.stat(paths.lock), { code: "ENOENT" });
  } finally {
    await control.close();
    await browser.close();
    await fs.rm(root, { recursive: true, force: true });
  }
});
