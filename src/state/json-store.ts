import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';

const LOCK_TIMEOUT_MS = 5000;
const STALE_LOCK_MS = 10_000;
const RENAME_MAX_RETRIES = 6;

// In-process per-file queue to serialize concurrent async calls within the same Node process
// before acquiring the cross-process lockfile (also avoids Windows NTFS delete-pending EPERM races).
const inProcessQueues = new Map<string, Promise<void>>();

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function withInProcessQueue<R>(key: string, fn: () => Promise<R>): Promise<R> {
  const previous = inProcessQueues.get(key) ?? Promise.resolve();
  let release!: () => void;
  const current = new Promise<void>((resolve) => {
    release = resolve;
  });
  const chained = previous.then(() => current);
  inProcessQueues.set(key, chained);

  await previous;
  try {
    return await fn();
  } finally {
    release();
    if (inProcessQueues.get(key) === chained) {
      inProcessQueues.delete(key);
    }
  }
}

/**
 * Acquires a lightweight cross-process lockfile (`<filePath>.lock`) using exclusive creation (`wx`),
 * combined with an in-process per-file queue.
 * Automatically clears stale locks older than STALE_LOCK_MS and retries Windows NTFS delete-pending EPERM/EACCES.
 */
export async function withFileLock<R>(filePath: string, fn: () => Promise<R>): Promise<R> {
  const resolved = path.resolve(filePath);
  return withInProcessQueue(resolved, async () => {
    const dir = path.dirname(resolved);
    await fs.mkdir(dir, { recursive: true });

    const lockPath = `${resolved}.lock`;
    const deadline = Date.now() + LOCK_TIMEOUT_MS;
    let acquired = false;

    while (!acquired) {
      try {
        const handle = await fs.open(lockPath, 'wx');
        try {
          await handle.writeFile(
            JSON.stringify({ pid: process.pid, createdAt: Date.now() }),
            'utf-8',
          );
        } finally {
          await handle.close();
        }
        acquired = true;
      } catch (err: unknown) {
        const code = (err as NodeJS.ErrnoException)?.code;
        // On Windows NTFS, opening a lockfile that is in delete-pending state throws EPERM/EACCES/EBUSY
        const isTransientLockError =
          code === 'EEXIST' || code === 'EPERM' || code === 'EACCES' || code === 'EBUSY';
        if (!isTransientLockError) {
          throw err;
        }

        if (code === 'EEXIST') {
          // Check for stale lock left behind by a crashed process
          try {
            const stat = await fs.stat(lockPath);
            if (Date.now() - stat.mtimeMs > STALE_LOCK_MS) {
              await fs.rm(lockPath, { force: true });
              continue;
            }
          } catch {
            // Lock disappeared between EEXIST and stat; retry immediately
            continue;
          }
        }

        if (Date.now() >= deadline) {
          throw new Error(`Timed out waiting for state file lock: ${lockPath}`);
        }

        await sleep(15 + Math.floor(Math.random() * 25));
      }
    }

    try {
      return await fn();
    } finally {
      await fs.rm(lockPath, { force: true }).catch(() => {});
    }
  });
}

/**
 * Reads and parses a JSON file. If the file does not exist or contains invalid JSON,
 * returns the value produced by `defaultFactory()`.
 */
export async function readJsonFile<T>(
  filePath: string,
  defaultFactory: () => T,
): Promise<T> {
  try {
    const raw = await fs.readFile(filePath, 'utf-8');
    if (!raw.trim()) {
      return defaultFactory();
    }
    return JSON.parse(raw) as T;
  } catch (err: unknown) {
    const code = (err as NodeJS.ErrnoException)?.code;
    if (code === 'ENOENT' || err instanceof SyntaxError) {
      return defaultFactory();
    }
    throw err;
  }
}

async function renameWithRetry(tmpPath: string, filePath: string): Promise<void> {
  let lastErr: unknown;
  for (let attempt = 0; attempt < RENAME_MAX_RETRIES; attempt++) {
    try {
      await fs.rename(tmpPath, filePath);
      return;
    } catch (err: unknown) {
      const code = (err as NodeJS.ErrnoException)?.code;
      if (code === 'EPERM' || code === 'EACCES' || code === 'EBUSY') {
        lastErr = err;
        await sleep(20 * (attempt + 1));
        continue;
      }
      throw err;
    }
  }
  throw lastErr;
}

/**
 * Atomically writes a JSON file by writing to a sibling temp file and renaming.
 * Ensures parent directories exist and retries transient Windows rename locks.
 */
export async function writeJsonFile<T>(filePath: string, data: T): Promise<void> {
  const dir = path.dirname(filePath);
  await fs.mkdir(dir, { recursive: true });

  const tmpName = `${path.basename(filePath)}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`;
  const tmpPath = path.join(dir, tmpName);
  const serialized = `${JSON.stringify(data, null, 2)}\n`;

  try {
    await fs.writeFile(tmpPath, serialized, 'utf-8');
    await renameWithRetry(tmpPath, filePath);
  } catch (err) {
    // Clean up temp file if rename failed
    await fs.rm(tmpPath, { force: true }).catch(() => {});
    throw err;
  }
}

/**
 * Performs a locked, atomic read-modify-write cycle on a JSON state file.
 * Prevents lost updates across concurrent async calls and multiple processes.
 */
export async function updateJsonFile<T, R>(
  filePath: string,
  defaultFactory: () => T,
  mutator: (current: T) => { data: T; result: R } | Promise<{ data: T; result: R }>,
): Promise<R> {
  return withFileLock(filePath, async () => {
    const current = await readJsonFile(filePath, defaultFactory);
    const { data, result } = await mutator(current);
    await writeJsonFile(filePath, data);
    return result;
  });
}
