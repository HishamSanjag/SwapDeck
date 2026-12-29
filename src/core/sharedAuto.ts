import { mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { resolveBackupRoot, type SessionStoreEnv } from './sessionTransfer.ts';
import type { AutoElsewhere } from './types.ts';

/** What the user chose, for every VS Code window on this computer. */
interface Wish {
  on: boolean;
  /** Changes when a rule did, so the window that runs the loop starts it again. */
  rev: number;
}

/** The window that runs the loop. */
interface Owner {
  id: string;
  pid: number;
  beat: number;
  startedAt: string | null;
  message: string | null;
  window: string | null;
}

export interface SharedAutoHooks {
  /** The loop of this window for that provider, if it runs one. */
  running(provider: string): { startedAt: string | null; message: string | null } | null;
  /** Whether this window could start the loop now. */
  canStart(provider: string): boolean;
  start(provider: string): void;
  /** Resolves when the loop is really gone. */
  stop(provider: string): Promise<void>;
  restart(provider: string): void;
  /** After every look, whether or not something changed. */
  looked(elsewhere: AutoElsewhere[]): void;
}

const TICK_MS = 1_000;
const BEAT_MS = 5_000;
/** Longer than any pause of a healthy window. A closed one is noticed at once by its process. */
const SILENT_MS = 60_000;
const HOLD_MS = 10 * 60_000;
const HOLD_WAIT_MS = 45_000;

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/**
 * Each tool's Auto-Switch is one switch for the whole computer, though one window runs it. Each window
 * reads the same few files: the user's choice, and a sign of life from the window at work.
 */
export class SharedAuto {
  readonly id = randomUUID();
  private readonly env: SessionStoreEnv | undefined;
  private readonly windowName: () => string | null;
  private readonly hooks: SharedAutoHooks;
  private readonly tickMs: number;
  private timer: ReturnType<typeof setInterval> | null = null;
  /** Taken over a moment ago; it counts if no other window did the same. */
  private readonly claimed = new Set<string>();
  private readonly revs = new Map<string, number>();
  private readonly lastBeat = new Map<string, { at: number; text: string }>();
  private silent = new Map<string, number>();
  private busy = false;

  constructor(env: SessionStoreEnv | undefined, windowName: () => string | null, hooks: SharedAutoHooks, tickMs = TICK_MS) {
    this.env = env;
    this.windowName = windowName;
    this.hooks = hooks;
    this.tickMs = tickMs;
  }

  private get dir(): string {
    return join(resolveBackupRoot(this.env), 'swapdeck', 'auto');
  }

  start(): void {
    if (this.timer || this.tickMs <= 0) return;
    this.timer = setInterval(() => void this.tick(), this.tickMs);
    this.timer.unref?.();
    this.report();
  }

  /** Lets another open window carry on. */
  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    for (const provider of this.providers()) this.release(provider);
    if (this.read<{ by?: string }>('hold')?.by === this.id) this.remove('hold');
  }

  /** The user's choice, for every window. The caller starts or stops its own loop. */
  set(provider: string, on: boolean): void {
    const rev = this.wish(provider).rev;
    this.write(provider, { on, rev } satisfies Wish);
    this.claimed.delete(provider);
    if (on) {
      this.revs.set(provider, rev);
      this.beat(provider, true);
    } else {
      this.release(provider);
    }
    this.report();
  }

  /** The loop of this window ended by itself. */
  ended(provider: string): void {
    if (this.owner(provider)?.id === this.id) this.set(provider, false);
  }

  /** Has the window that runs the loop read its rules again. */
  rulesChanged(): void {
    for (const { provider } of this.elsewhere()) {
      const wish = this.wish(provider);
      this.write(provider, { ...wish, rev: wish.rev + 1 } satisfies Wish);
    }
  }

  elsewhere(): AutoElsewhere[] {
    return this.providers().flatMap((provider) => {
      const owner = this.owner(provider);
      if (!owner || owner.id === this.id || !this.wish(provider).on || !this.isLive(provider, owner)) return [];
      return [{ provider, window: owner.window, since: owner.startedAt, message: owner.message }];
    });
  }

  /** Stops the loop in every window while logins are being moved or ccswap is replaced. */
  async hold(): Promise<() => void> {
    if (this.tickMs <= 0) return () => {};
    this.claimed.clear();
    this.write('hold', { by: this.id, pid: process.pid, until: Date.now() + HOLD_MS });
    for (const provider of this.providers()) this.release(provider);
    const deadline = Date.now() + HOLD_WAIT_MS;
    while (this.elsewhere().length > 0 && Date.now() < deadline) await new Promise((r) => setTimeout(r, Math.min(100, this.tickMs)));
    return () => {
      if (this.read<{ by?: string }>('hold')?.by === this.id) this.remove('hold');
    };
  }

  async tick(): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    try {
      for (const provider of this.providers()) await this.look(provider);
    } finally {
      this.busy = false;
    }
    this.report();
  }

  private async look(provider: string): Promise<void> {
    const wish = this.wish(provider);
    const owner = this.owner(provider);
    const mine = this.hooks.running(provider) !== null;
    if (mine) {
      if (!wish.on || this.isHeld() || (owner && owner.id !== this.id && this.isLive(provider, owner))) {
        await this.hooks.stop(provider);
        this.release(provider);
      } else if (this.revs.get(provider) !== wish.rev) {
        this.revs.set(provider, wish.rev);
        this.hooks.restart(provider);
      } else {
        this.beat(provider);
      }
      return;
    }
    if (!wish.on || this.isHeld() || (owner && owner.id !== this.id && this.isLive(provider, owner))) {
      this.claimed.delete(provider);
      return;
    }
    if (!this.hooks.canStart(provider)) return;
    if (this.claimed.has(provider) && owner?.id === this.id) {
      this.claimed.delete(provider);
      this.revs.set(provider, wish.rev);
      this.hooks.start(provider);
      return;
    }
    this.claimed.add(provider);
    this.beat(provider, true);
  }

  private beat(provider: string, force = false): void {
    const own = this.hooks.running(provider);
    const about = { startedAt: own?.startedAt ?? null, message: own?.message ?? null, window: this.windowName() };
    const text = JSON.stringify(about);
    const last = this.lastBeat.get(provider);
    if (!force && text === last?.text && Date.now() - last.at < BEAT_MS) return;
    this.lastBeat.set(provider, { at: Date.now(), text });
    this.write(`${provider}.owner`, { id: this.id, pid: process.pid, beat: Date.now(), ...about } satisfies Owner);
  }

  private release(provider: string): void {
    if (this.owner(provider)?.id === this.id) this.remove(`${provider}.owner`);
  }

  private isLive(provider: string, owner: Owner): boolean {
    if (!isAlive(owner.pid)) return false;
    if (Date.now() - owner.beat < SILENT_MS) {
      this.silent.delete(provider);
      return true;
    }
    // After the computer slept every window is silent for a moment.
    const since = this.silent.get(provider) ?? Date.now();
    this.silent.set(provider, since);
    return Date.now() - since < 2 * BEAT_MS;
  }

  private isHeld(): boolean {
    const hold = this.read<{ pid?: number; until?: number }>('hold');
    return Boolean(hold && typeof hold.until === 'number' && hold.until > Date.now() && typeof hold.pid === 'number' && isAlive(hold.pid));
  }

  private report(): void {
    this.hooks.looked(this.elsewhere());
  }

  private providers(): string[] {
    try {
      return readdirSync(this.dir)
        .filter((name) => /^[a-z-]+\.json$/.test(name) && name !== 'hold.json')
        .map((name) => name.slice(0, -5));
    } catch {
      return [];
    }
  }

  private wish(provider: string): Wish {
    const saved = this.read<Partial<Wish>>(provider);
    return { on: saved?.on === true, rev: typeof saved?.rev === 'number' ? saved.rev : 0 };
  }

  private owner(provider: string): Owner | null {
    const saved = this.read<Owner>(`${provider}.owner`);
    return saved && typeof saved.id === 'string' && typeof saved.pid === 'number' && typeof saved.beat === 'number' ? saved : null;
  }

  private read<T>(name: string): T | null {
    // Another window may be writing it right now.
    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        const text = readFileSync(join(this.dir, `${name}.json`), 'utf8');
        if (text) return JSON.parse(text) as T;
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
      }
    }
    return null;
  }

  private write(name: string, value: unknown): void {
    if (this.tickMs <= 0) return;
    try {
      mkdirSync(this.dir, { recursive: true });
      writeFileSync(join(this.dir, `${name}.json`), JSON.stringify(value));
    } catch {
      // The next look tries again.
    }
  }

  private remove(name: string): void {
    rmSync(join(this.dir, `${name}.json`), { force: true, maxRetries: 3, retryDelay: 20 });
  }
}
