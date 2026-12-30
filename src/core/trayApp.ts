import { spawn } from 'node:child_process';
import { closeSync, copyFileSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, rmdirSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { resolveBackupRoot, type SessionStoreEnv } from './sessionTransfer.ts';
import { trayDir } from './trayLink.ts';

const START_WAIT_MS = 10_000;
const STOP_WAIT_MS = 8_000;
const LOCK_MS = 30_000;
const SILENT_MS = 30_000;

export interface TrayAppOptions {
  /** The app that came with this version of SwapDeck. */
  bundled: string;
  version: string;
  env?: SessionStoreEnv;
  /** Where the running copy is kept. */
  home?: string;
  start?: (program: string, args: string[]) => void;
}

const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
}

function isNewer(a: string, b: string): boolean {
  const [x, y] = [a, b].map((v) => v.split('.').map(Number));
  for (let i = 0; i < 3; i += 1) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0);
  return false;
}

function startDetached(program: string, args: string[]): void {
  const child = spawn(program, args, { detached: true, stdio: 'ignore', windowsHide: true, cwd: homedir() });
  child.on('error', () => {});
  child.unref();
}

/**
 * Installs and starts the app that shows the icon next to the clock. It runs from a folder of its own,
 * because a running program cannot be replaced, and SwapDeck's own folder is replaced by every update.
 */
export class TrayApp {
  private readonly options: TrayAppOptions;
  private readonly dir: string;
  private readonly program: string;

  constructor(options: TrayAppOptions) {
    this.options = options;
    this.dir = trayDir(options.env);
    const home = options.home ?? join(process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local'), 'SwapDeck', 'tray');
    this.program = join(home, 'swapdeck-tray.exe');
  }

  running(): { pid: number; version: string } | null {
    try {
      const file = join(this.dir, 'app.json');
      const app = JSON.parse(readFileSync(file, 'utf8')) as { pid?: unknown; version?: unknown };
      // The app touches this file all the time. After a power cut its number may belong to another program.
      const beats = Date.now() - statSync(file).mtimeMs < SILENT_MS;
      if (beats && typeof app.pid === 'number' && typeof app.version === 'string' && isAlive(app.pid)) return { pid: app.pid, version: app.version };
    } catch {
      // Not running yet.
    }
    return null;
  }

  /** Every open window may ask for it, so only one at a time does the work. */
  async start(): Promise<void> {
    mkdirSync(this.dir, { recursive: true });
    rmSync(join(this.dir, 'off'), { force: true });
    const lock = join(this.dir, 'start.lock');
    const deadline = Date.now() + LOCK_MS;
    for (;;) {
      if (this.isCurrent()) return;
      try {
        closeSync(openSync(lock, 'wx'));
        break;
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
        // Left behind by a window that was closed in the middle.
        if (Date.now() > deadline || Date.now() - (statSync(lock, { throwIfNoEntry: false })?.mtimeMs ?? Date.now()) > LOCK_MS) rmSync(lock, { force: true });
        await wait(200);
      }
    }
    try {
      if (!this.isCurrent()) await this.replaceAndStart();
    } finally {
      rmSync(lock, { force: true });
    }
  }

  private isCurrent(): boolean {
    const app = this.running();
    if (!app || isNewer(this.options.version, app.version)) return false;
    // Another editor may have a newer SwapDeck. The same version can still be another build of it.
    return app.version !== this.options.version || this.isSameBuild();
  }

  private isSameBuild(): boolean {
    try {
      return readFileSync(this.program).equals(readFileSync(this.options.bundled));
    } catch {
      return true;
    }
  }

  private async replaceAndStart(): Promise<void> {
    await this.quit();
    mkdirSync(dirname(this.program), { recursive: true });
    const temp = `${this.program}.${process.pid}.new`;
    try {
      copyFileSync(this.options.bundled, temp);
      // Windows lets go of a program a moment after it ended.
      for (let attempt = 0; ; attempt += 1) {
        try {
          renameSync(temp, this.program);
          break;
        } catch (err) {
          if (attempt >= 20) throw err;
          await wait(150);
        }
      }
    } catch (err) {
      rmSync(temp, { force: true });
      throw new Error(`The icon could not be installed in ${dirname(this.program)}: ${(err as Error).message}`);
    }
    (this.options.start ?? startDetached)(this.program, ['--root', resolveBackupRoot(this.options.env)]);
    if (!(await this.until(() => this.running() !== null, START_WAIT_MS))) {
      throw new Error('Windows did not start the icon. A security program may have blocked swapdeck-tray.exe.');
    }
  }

  private async quit(): Promise<void> {
    const app = this.running();
    if (!app) return;
    writeFileSync(join(this.dir, 'quit'), String(app.pid));
    const gone = await this.until(() => !isAlive(app.pid), STOP_WAIT_MS);
    rmSync(join(this.dir, 'quit'), { force: true });
    if (!gone) throw new Error('The older icon is still running. Quit it from its menu, then turn this on again.');
  }

  /** Closes the app and has it forget that it starts with the computer. */
  async stop(): Promise<void> {
    mkdirSync(this.dir, { recursive: true });
    writeFileSync(join(this.dir, 'off'), '');
    const app = this.running();
    // An app that is not running cleans up the next time it starts, so it has to stay.
    if (!app || !(await this.until(() => !isAlive(app.pid), STOP_WAIT_MS))) return;
    try {
      rmSync(this.program, { force: true, maxRetries: 10, retryDelay: 100 });
      // The panel's browser files, which Windows lets go of a little later.
      rmSync(join(dirname(this.program), 'webview'), { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
      rmdirSync(dirname(this.program));
    } catch {
      // A leftover file does no harm.
    }
  }

  private async until(done: () => boolean, ms: number): Promise<boolean> {
    const deadline = Date.now() + ms;
    while (!done()) {
      if (Date.now() > deadline) return false;
      await wait(100);
    }
    return true;
  }
}
