import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { execute } from "./process.js";
export function compare(actual, expected, mode = "exact") {
  const norm = (s) => s.replace(/\r\n/g, "\n");
  if (mode === "tokens")
    return (
      norm(actual).trim().split(/\s+/).join(" ") ===
      norm(expected).trim().split(/\s+/).join(" ")
    );
  return norm(actual) === norm(expected);
}
export async function testC(
  code,
  cases,
  {
    allowExecution = false,
    compiler = process.env.POLYMATH_COMPILER || "gcc",
    timeout = 2000,
    signal,
    comparison = "exact",
  } = {},
) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "polymath-c-"));
  const source = path.join(dir, "main.c"),
    exe = path.join(dir, process.platform === "win32" ? "main.exe" : "main");
  try {
    await fs.writeFile(source, code);
    const compile = await execute(
      compiler,
      ["-std=c11", "-Wall", "-Wextra", "-O1", source, "-lm", "-o", exe],
      { cwd: dir, timeout: 15000, signal },
    );
    if (compile.code !== 0 || compile.reason)
      return { passed: false, stage: "compile", compile, tests: [] };
    if (!allowExecution)
      return {
        passed: false,
        stage: "execution-not-authorized",
        compile,
        tests: [],
      };
    if (!cases.length)
      return { passed: false, stage: "no-visible-tests", compile, tests: [] };
    const tests = [];
    for (const c of cases) {
      signal?.throwIfAborted();
      const result = await execute(exe, [], {
        cwd: dir,
        input: c.input,
        timeout,
        signal,
      });
      tests.push({
        ...c,
        ...result,
        passed:
          result.code === 0 &&
          !result.reason &&
          compare(result.stdout, c.output, comparison),
      });
    }
    return {
      passed: tests.every((t) => t.passed),
      stage: "tests",
      compile,
      tests,
    };
  } finally {
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 3 });
  }
}
