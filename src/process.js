import { spawn } from "node:child_process";
export function execute(
  command,
  args,
  { cwd, input = "", timeout = 10000, signal, maxBytes = 1024 * 1024 } = {},
) {
  return new Promise((resolve, reject) => {
    signal?.throwIfAborted();
    const child = spawn(command, args, {
      cwd,
      windowsHide: true,
      shell: false,
      stdio: ["pipe", "pipe", "pipe"],
    });
    let stdout = "",
      stderr = "",
      bytes = 0,
      reason;
    const kill = () => {
      if (process.platform === "win32")
        spawn("taskkill", ["/pid", String(child.pid), "/T", "/F"], {
          windowsHide: true,
          stdio: "ignore",
        });
      else child.kill("SIGKILL");
    };
    const cancel = () => {
      reason = "cancelled";
      kill();
    };
    const timer = setTimeout(() => {
      reason = "timeout";
      kill();
    }, timeout);
    signal?.addEventListener("abort", cancel, { once: true });
    const cleanup = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", cancel);
    };
    child.on("error", (e) => {
      cleanup();
      reject(e);
    });
    for (const [stream, key] of [
      [child.stdout, "out"],
      [child.stderr, "err"],
    ])
      stream.on("data", (buf) => {
        bytes += buf.length;
        if (bytes > maxBytes) {
          reason = "output limit";
          kill();
          return;
        }
        if (key === "out") stdout += buf.toString();
        else stderr += buf.toString();
      });
    child.on("close", (code) => {
      cleanup();
      resolve({ code, stdout, stderr, reason });
    });
    child.stdin.on("error", () => {});
    child.stdin.end(input);
  });
}
