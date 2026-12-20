import { mkdir, open, readFile, unlink } from "node:fs/promises";
import { dirname } from "node:path";

interface LockData { pid: number; createdAt: string; }

function isPidAlive(pid: number): boolean {
  try { process.kill(pid, 0); return true; } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "EPERM") return true;
    if (error instanceof Error && "code" in error && error.code === "ESRCH") return false;
    throw error;
  }
}

export interface LockAcquisition {
  release: () => Promise<void>;
  recovered: boolean;
  previousPid: number | null;
}

export async function acquireLock(lockPath: string): Promise<LockAcquisition> {
  await mkdir(dirname(lockPath), { recursive: true });
  let recovered = false;
  let previousPid: number | null = null;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      const handle = await open(lockPath, "wx", 0o600);
      await handle.writeFile(JSON.stringify({ pid: process.pid, createdAt: new Date().toISOString() } satisfies LockData));
      await handle.sync();
      await handle.close();
      return {
        recovered,
        previousPid,
        release: async () => {
          let current: unknown;
          try {
            current = JSON.parse(await readFile(lockPath, "utf8")) as unknown;
          } catch (error) {
            if (error instanceof Error && "code" in error && error.code === "ENOENT") return;
            return;
          }
          if (isRecord(current) && current.pid === process.pid) await unlink(lockPath);
        }
      };
    } catch (error) {
      if (!(error instanceof Error) || !("code" in error) || error.code !== "EEXIST") throw error;
      let content: string;
      try {
        content = await readFile(lockPath, "utf8");
      } catch (readError) {
        if (readError instanceof Error && "code" in readError && readError.code === "ENOENT") continue;
        throw readError;
      }
      let lock: unknown;
      try { lock = JSON.parse(content) as unknown; } catch { throw new Error(`Lock '${lockPath}' is unreadable; refusing takeover`); }
      if (!isRecord(lock) || typeof lock.pid !== "number" || !Number.isInteger(lock.pid) || lock.pid <= 0) throw new Error(`Lock '${lockPath}' has invalid PID; refusing takeover`);
      if (isPidAlive(lock.pid)) throw new Error(`Shift is already controlled by live PID ${lock.pid}`);
      previousPid = lock.pid;
      recovered = true;
      try {
        await unlink(lockPath);
      } catch (unlinkError) {
        if (unlinkError instanceof Error && "code" in unlinkError && unlinkError.code === "ENOENT") continue;
        throw unlinkError;
      }
    }
  }
  throw new Error(`Could not acquire lock '${lockPath}'`);
}

function isRecord(value: unknown): value is Record<string, unknown> { return typeof value === "object" && value !== null; }
