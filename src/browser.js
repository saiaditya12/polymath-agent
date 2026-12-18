import { chromium } from "playwright";
import fs from "node:fs/promises";
import { createHash } from "node:crypto";
import path from "node:path";
import { ORIGIN, COURSE, LOGIN_ENTRY } from "./config.js";
export async function openBrowser(paths, { headless = false } = {}) {
  await fs.mkdir(paths.profile, { recursive: true });
  const context = await chromium.launchPersistentContext(paths.profile, {
    headless,
    chromiumSandbox: true,
    viewport: { width: 1440, height: 1000 },
    acceptDownloads: false,
    args: [
      "--disable-save-password-bubble",
      "--disable-features=PasswordManagerOnboarding,PasswordLeakDetection",
    ],
  });
  context.setDefaultTimeout(15000);
  context.setDefaultNavigationTimeout(60000);
  const page = context.pages()[0] || (await context.newPage());
  return { context, page };
}
export async function assertIdentity(page, { course = false } = {}) {
  const u = new URL(page.url());
  if (u.origin !== ORIGIN)
    throw Error("Unexpected website; no changes allowed.");
  if (
    /login|signin|auth/i.test(u.pathname) ||
    (await page.locator("input[type=password]").count())
  )
    throw Error("Manual login required. Run the login command.");
  if (course && !u.pathname.startsWith(new URL(COURSE).pathname))
    throw Error("Unexpected course page.");
}
export async function gotoCourse(page) {
  await page.goto(COURSE, { waitUntil: "domcontentloaded" });
  await page.locator("body").waitFor();
}
export async function gotoLogin(page) {
  if (/\/exams\/[^/]+\/exam/.test(new URL(page.url()).pathname))
    throw Error('An existing exam tab must be reconciled before login navigation.');
  await page.goto(LOGIN_ENTRY,{waitUntil:'domcontentloaded'});
  await page.locator('body').waitFor();
  if(new URL(page.url()).origin !== ORIGIN)
    throw Error('Login left the VNRVJIET tenant. No credentials should be entered; inspect the redirect.');
}
export async function bindAccount(page, paths) {
  const badge = page.locator(
    'button[class*="justify-between"][class*="font-normal"]:visible',
  );
  if ((await badge.count()) !== 1)
    throw Error(
      "Cannot identify the visible account badge; account isolation cannot be verified.",
    );
  const label = await badge.innerText();
  if (!label.trim()) throw Error("Account badge is empty");
  const fingerprint = createHash("sha256").update(label).digest("hex");
  const file = path.join(paths.dir, "account-fingerprint.json");
  try {
    const saved = JSON.parse(await fs.readFile(file, "utf8"));
    if (saved.fingerprint !== fingerprint)
      throw Error(
        "Visible account changed. Use a separate account alias/profile.",
      );
  } catch (e) {
    if (e.code !== "ENOENT") throw e;
    await fs.writeFile(file, JSON.stringify({ fingerprint }));
  }
}
