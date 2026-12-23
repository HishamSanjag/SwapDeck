import { closeSync, openSync, readdirSync, writeSync } from 'node:fs';
import { join } from 'node:path';
import { resolveBackupRoot } from './sessionTransfer.ts';
import type { SessionStoreEnv } from './sessionTransfer.ts';

/** ccswap holds one of these while it spends a refresh token and saves its replacement. */
function lockFiles(root: string): string[] {
  const files = [join(root, '.lock'), join(root, 'agy', '.lock')];
  try {
    for (const name of readdirSync(join(root, 'credentials'))) {
      if (/^\.consume-.*\.lock$/.test(name)) files.push(join(root, 'credentials', name));
    }
  } catch {
    // No saved Claude accounts.
  }
  return files;
}

/** Windows refuses a write to a locked byte. The lock files hold no content of their own. */
function isLocked(file: string): boolean {
  let fd: number | undefined;
  try {
    fd = openSync(file, 'r+');
    writeSync(fd, '0', 0);
    return false;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EBUSY';
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

/**
 * Waits until ccswap is not in the middle of renewing a login, so its process can be
 * stopped without losing one. Other systems offer no way to see the lock from Node.
 */
export async function waitForLoginRenewal(env: SessionStoreEnv | undefined, timeoutMs = 40_000): Promise<void> {
  if ((env?.platform ?? process.platform) !== 'win32' || process.platform !== 'win32') return;
  const root = resolveBackupRoot(env);
  const deadline = Date.now() + timeoutMs;
  while (lockFiles(root).some(isLocked) && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}
