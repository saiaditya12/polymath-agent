import fs from "node:fs/promises";
import { readJson, writeJson } from "./config.js";
import { acquireLock, releaseOwnedSync } from "./locks.js";
import sync from "node:fs";
import path from "node:path";
export class Control {
  constructor(paths) {
    this.paths = paths;
    this.abort = new AbortController();
    this.paused = false;
    this.handler = () => this.stop();
    this.exitHandler = () => {
      // 'exit' cannot await I/O. SIGKILL is handled conservatively on the next start.
      try {
        if (this.lock?.fd >= 0) sync.closeSync(this.lock.fd);
      } catch {}
      releaseOwnedSync(this.paths.lock);
      for (const name of ["dashboard.json", "last-summary.json"]) {
        try {
          const f = path.join(this.paths.artifacts, name),
            s = JSON.parse(sync.readFileSync(f, "utf8"));
          if (s.ownerPid === process.pid && s.sessionRetained) {
            s.sessionRetained = false;
            s.state = "interrupted";
            sync.writeFileSync(f, JSON.stringify(s, null, 2));
          }
        } catch {}
      }
    };
  }
  async start() {
    await fs.mkdir(this.paths.dir, { recursive: true });
    this.lock = await acquireLock(this.paths);
    process.on("exit", this.exitHandler);
    try {
      await writeJson(this.paths.control, { state: "running" });
    } catch (error) {
      await this.close();
      throw error;
    }
    process.on("SIGINT", this.handler);
    process.on("SIGTERM", this.handler);
    this.timer = setInterval(async () => {
      try {
        const { state } = await readJson(this.paths.control);
        if (state === "stopped") this.stop();
        if (state === "retry") this.onRetry?.();
        this.paused = state === "paused";
      } catch {}
    }, 150);
  }
  stop() {
    if (this.abort.signal.aborted) return;
    this.abort.abort(Error("Stopped by user"));
    this.onStop?.();
  }
  async checkpoint() {
    this.abort.signal.throwIfAborted();
    const wasPaused = this.paused;
    if (wasPaused)
      console.log("Paused at a safe checkpoint. The platform timer continues.");
    while (this.paused) {
      await new Promise((r) => setTimeout(r, 100));
      this.abort.signal.throwIfAborted();
    }
    if (wasPaused) console.log("Resumed.");
  }
  async close() {
    if (this.closePromise) return this.closePromise;
    this.closePromise = this.release();
    return this.closePromise;
  }
  async release() {
    this.closed = true;
    clearInterval(this.timer);
    process.off("SIGINT", this.handler);
    process.off("SIGTERM", this.handler);
    process.off("exit", this.exitHandler);
    await this.lock?.close();
    if (
      this.lock &&
      (await fs.readFile(this.paths.lock, "utf8").catch(() => "")) ===
        String(process.pid)
    )
      await fs.rm(this.paths.lock, { force: true });
  }
}
