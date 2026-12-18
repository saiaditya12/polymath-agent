import fs from "node:fs/promises";
import sync from "node:fs";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

export function processAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    if (e.code === "ESRCH") return false;
    return true;
  }
}
export async function profileInUse(profile) {
  if (!profile) return false;
  if (process.platform === "win32") {
    const { stdout } = await promisify(execFile)(
      "powershell.exe",
      [
        "-NoProfile",
        "-Command",
        "$ErrorActionPreference='Stop'; $browsers=@(Get-CimInstance Win32_Process | Where-Object { $_.Name -match 'chrome|chromium|msedge' }); if(@($browsers | Where-Object { -not $_.CommandLine }).Count){throw 'Browser ownership unavailable'}; $found=@($browsers | Where-Object { $_.CommandLine.IndexOf($env:POLYMATH_PROFILE_PROBE,[StringComparison]::OrdinalIgnoreCase) -ge 0 }); if($found.Count){'busy'}else{'free'}",
      ],
      {
        env: { ...process.env, POLYMATH_PROFILE_PROBE: path.resolve(profile) },
        windowsHide: true,
        timeout: 15000,
      },
    );
    if (!["busy", "free"].includes(stdout.trim()))
      throw Error("Unable to verify browser profile ownership.");
    return stdout.trim() === "busy";
  }
  return !!(await fs.lstat(path.join(profile, "SingletonLock")).catch((e) => {
    if (e.code === "ENOENT") return null;
    throw e;
  }));
}
export async function acquireLock(paths) {
  const guardFile = paths.lock + ".recovery";
  const guard = await fs.open(guardFile, "wx").catch(() => {
    throw Error(
      "Account lock acquisition already in use. Retry after checking the lock owner.",
    );
  });
  try {
    await guard.writeFile(String(process.pid));
    const old = await fs.readFile(paths.lock, "utf8").catch((e) => {
      if (e.code === "ENOENT") return null;
      throw e;
    });
    if (old !== null) {
      const owner = Number(old);
      if (!Number.isInteger(owner) || owner <= 0)
        throw Error(
          "Unrecognized account lock; manual reconciliation required.",
        );
      if (processAlive(owner))
        throw Error("Account already in use by an active process.");
      if (await profileInUse(paths.profile))
        throw Error(
          "Lock owner exited but its browser profile is still in use; no lock was removed.",
        );
      if ((await fs.readFile(paths.lock, "utf8")) !== old)
        throw Error("Account lock changed; refusing cleanup.");
      await fs.unlink(paths.lock);
    }
    const handle = await fs.open(paths.lock, "wx");
    await handle.writeFile(String(process.pid));
    return handle;
  } finally {
    await guard.close();
    await fs.unlink(guardFile).catch((e) => {
      if (e.code !== "ENOENT") throw e;
    });
  }
}
export function releaseOwnedSync(file) {
  try {
    if (sync.readFileSync(file, "utf8") === String(process.pid))
      sync.unlinkSync(file);
  } catch {}
}
