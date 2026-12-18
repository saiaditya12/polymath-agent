import { retry, delay } from "./retry.js";
import { ORIGIN, COURSE } from "./config.js";
import { bindAccount } from "./browser.js";
export function transientBrowserError(e) {
  return (
    !e.outcomeUnknown &&
    /Timeout|net::ERR_|Target page.*closed|Execution context was destroyed|No fresh, complete|Manual login required|editor.*(?:failed|transformation|restored)/i.test(
      e.message,
    )
  );
}
export async function waitForManualLogin(
  page,
  paths,
  {
    checkpoint = async () => {},
    timeout = 300000,
    onWait = async () => {},
  } = {},
) {
  const login = () =>
    /\/login|\/signin|\/auth/.test(new URL(page.url()).pathname);
  if (!login()) return false;
  await onWait();
  console.log(
    "Login expired. Sign in manually in the open browser. No credentials are read.",
  );
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    await checkpoint();
    if (!login() && new URL(page.url()).origin === ORIGIN) {
      await page.goto(COURSE, { waitUntil: "domcontentloaded" });
      await page
        .getByRole("tab", { name: /^Exercises/ })
        .waitFor({ timeout: 30000 });
      await bindAccount(page, paths);
      return true;
    }
    await delay(500);
  }
  throw Error(
    "Manual login timeout; progress retained. Resume after signing in.",
  );
}
export async function recoverable(
  operation,
  {
    retries = 2,
    signal,
    checkpoint = async () => {},
    recover = async () => {},
    onRetry = async () => {},
  } = {},
) {
  return retry(
    async () => {
      await checkpoint();
      return operation();
    },
    {
      retries,
      signal,
      shouldRetry: transientBrowserError,
      onRetry: async (e, n) => {
        await onRetry(e, n);
        await recover(e, n);
      },
    },
  );
}
