import "dotenv/config";
import path from "node:path";
import os from "node:os";
import fs from "node:fs/promises";
export const ORIGIN = "https://vnrvjiet.polymathai.co";
export const LOGIN_ENTRY = ORIGIN + '/courses';
export const COURSE = ORIGIN + "/courses/_Ez5Lbh-IkqbbaPUMIZG3/activities";
export function accountPaths(
  alias,
  root = process.env.POLYMATH_DATA_DIR ||
    path.join(
      process.env.LOCALAPPDATA || path.join(os.homedir(), ".local", "share"),
      "Polymath-Agent",
    ),
) {
  if (!/^[a-zA-Z0-9_-]{1,48}$/.test(alias))
    throw Error("Account alias must contain 1–48 letters, digits, _ or -.");
  const dir = path.join(root, alias);
  return {
    dir,
    profile: path.join(dir, "browser"),
    db: path.join(dir, "progress.sqlite"),
    artifacts: path.join(dir, "artifacts"),
    solutions: path.join(dir, "solutions"),
    control: path.join(dir, "control.json"),
    lock: path.join(dir, "run.lock"),
  };
}
export function weeks(value = "1-12") {
  const out = new Set();
  for (const part of value.split(",")) {
    const m = part.match(/^(\d+)(?:-(\d+))?$/);
    if (!m) throw Error("Invalid week range");
    const a = +m[1],
      b = +(m[2] || m[1]);
    if (a < 1 || b > 12 || a > b) throw Error("Weeks must be 1–12");
    for (let n = a; n <= b; n++) if (n !== 8) out.add(n);
  }
  return [...out];
}
export async function readJson(file) {
  return JSON.parse(await fs.readFile(file, "utf8"));
}
export async function writeJson(file, data) {
  await fs.mkdir(path.dirname(file), { recursive: true });
  const tmp = file + ".tmp";
  await fs.writeFile(tmp, JSON.stringify(data, null, 2));
  await fs.rename(tmp, file);
}
export function llmConfig() {
  const provider = process.env.POLYMATH_PROVIDER || "files";
  return {
    provider,
    model:
      provider === "groq"
        ? process.env.GROQ_MODEL || "openai/gpt-oss-120b"
        : process.env.POLYMATH_MODEL,
    groqKey: process.env.GROQ_API_KEY,
    groqAllowRequests: process.env.GROQ_ALLOW_REQUESTS === "true",
    apiRetries: envNumber("GROQ_MAX_RETRIES", 3, 0, 10),
    fallbackModels: (
      process.env.GROQ_FALLBACK_MODELS ?? "openai/gpt-oss-20b,qwen/qwen3.8-27b"
    )
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean)
      .slice(0, 3),
    timeoutMs: envNumber("GROQ_TIMEOUT_MS", 60000, 1000, 300000),
    maxWaitMs: envNumber("GROQ_MAX_WAIT_MS", 120000, 1000, 600000),
    maxTokens: envNumber("GROQ_MAX_TOKENS", 4096, 256, 32768),
    reasoningEffort: ["low", "medium", "high"].includes(
      process.env.GROQ_REASONING_EFFORT,
    )
      ? process.env.GROQ_REASONING_EFFORT
      : "low",
    baseURL: process.env.POLYMATH_BASE_URL || "http://localhost:11434/v1",
    key: process.env.POLYMATH_API_KEY,
    allowPaid: process.env.POLYMATH_ALLOW_PAID === "true",
    codex: process.env.POLYMATH_CODEX_COMMAND || "codex",
  };
}
export function envNumber(name, fallback, min, max) {
  const value = Number(process.env[name] ?? fallback);
  if (!Number.isInteger(value) || value < min || value > max)
    throw Error(`${name} must be an integer from ${min} to ${max}.`);
  return value;
}
