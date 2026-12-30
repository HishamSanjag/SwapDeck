import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, readdirSync, renameSync, rmSync, watch, writeFileSync, type FSWatcher } from 'node:fs';
import { join } from 'node:path';
import { resolveBackupRoot, type SessionStoreEnv } from './sessionTransfer.ts';
import type { AccountRow, QuotaWindow, SidebarState } from './types.ts';

/** What the icon next to the clock shows. The app in tray/ reads the same names. */
export interface TrayLimit {
  label: string;
  pct: number;
  resetsAt: string | null;
}

export interface TrayAccount {
  number: number;
  name: string;
  active: boolean;
  next: boolean;
  signIn: boolean;
  /** Held out of the rotation by the user. */
  off: boolean;
  limits: TrayLimit[];
  /** The limit that runs out first. */
  top: TrayLimit | null;
}

export interface TrayTool {
  id: string;
  label: string;
  /** Null for a tool without Auto-Switch. */
  auto: boolean | null;
  /** Texts say what is left instead of what is used, as chosen in Settings. */
  left: boolean;
  accounts: TrayAccount[];
}

export interface TrayView {
  checkedAt: string | null;
  tools: TrayTool[];
}

export type TrayRequest = { id: string } & (
  | { do: 'use'; tool: string; number: number }
  | { do: 'auto'; tool: string; on: boolean }
  | { do: 'check' }
  | { do: 'open' }
);

interface TrayEvent {
  id: string;
  at: number;
  tool: string;
  to: string;
  why: string | null;
}

/** An account this full is no use as the next one. */
const FULL_PCT = 90;

function limitLabel(w: QuotaWindow): string {
  if (!w.durationS) return w.label;
  const hours = Math.round(w.durationS / 3600);
  return hours > 24 ? `${Math.round(hours / 24)}d` : `${hours}h`;
}

function limitsOf(account: AccountRow): Pick<TrayAccount, 'limits' | 'top'> {
  // A limit for one model does not stop the account.
  const shared = account.windows.filter((w) => !w.scope?.model);
  const windows = (shared.length > 0 ? shared : account.windows).filter((w) => typeof w.pct === 'number');
  const limits = windows.map((w) => ({ label: limitLabel(w), pct: Math.max(0, Math.min(100, Math.round(w.pct as number))), resetsAt: w.resetsAt ?? null, durationS: w.durationS ?? 0 }));
  const plain = ({ label, pct, resetsAt }: (typeof limits)[number]): TrayLimit => ({ label, pct, resetsAt });
  const top = limits.reduce<(typeof limits)[number] | null>((most, l) => (!most || l.pct > most.pct ? l : most), null);
  return { limits: limits.slice(0, 2).sort((a, b) => a.durationS - b.durationS).map(plain), top: top && plain(top) };
}

export function buildTrayView(state: SidebarState): TrayView {
  const tools = (state.snapshot?.providers ?? [])
    .filter((p) => p.accounts.length > 0)
    .map((p): TrayTool => {
      const names = p.accounts.map((a) => a.alias || a.email);
      const accounts = p.accounts.map((a, i): TrayAccount => ({
        number: a.number,
        // One email can be in several organizations.
        name: names.indexOf(names[i]) !== names.lastIndexOf(names[i]) && a.organizationName ? `${names[i]} (${a.organizationName})` : names[i],
        active: a.active,
        next: false,
        signIn: a.usageStatus === 'relogin_required',
        off: a.disabled,
        ...limitsOf(a),
      }));
      const usable = accounts.filter((a) => !a.active && !a.signIn && !a.off && (a.top?.pct ?? 0) < FULL_PCT);
      const queue = state.autoQueues.find((q) => q.provider === p.id)?.items ?? [];
      const rank = (a: TrayAccount): number => queue.find((item) => item.accountNumber === a.number)?.rank ?? 1_000 + (a.top?.pct ?? 0);
      const next = [...usable].sort((a, b) => rank(a) - rank(b))[0];
      if (next) next.next = true;
      const on = state.autoSwitch[p.id]?.running === true || state.autoElsewhere.some((a) => a.provider === p.id);
      const left = state.quotaDisplay === 'remaining' || (state.quotaDisplay === 'provider' && p.id !== 'claude');
      return { id: p.id, label: p.label, auto: p.capabilities.autoSwitch ? on : null, left, accounts };
    });
  return { checkedAt: state.lastRefreshedAt, tools };
}

/** The choices for the icon and its panel, in a file that the app reads too. tray/src/options.rs has the same list. */
export interface TrayOptions {
  look: 'cards' | 'accounts' | 'rings' | 'small';
  size: 'small' | 'normal' | 'large';
  theme: 'auto' | 'dark' | 'light';
  icon: 'logo' | 'gauge' | 'number' | 'rings' | 'bars';
  /** Which limit the icon shows. */
  limit: 'first' | '5h' | '7d';
  /** Tools that are not shown. */
  hide: string[];
  /** 0 is never. */
  warnAt: 0 | 80 | 90 | 95;
  switched: boolean;
  autostart: boolean;
}

export const TRAY_DEFAULTS: TrayOptions = {
  look: 'cards', size: 'normal', theme: 'auto', icon: 'logo', limit: 'first', hide: [], warnAt: 90, switched: true, autostart: false,
};

const TRAY_CHOICES: { [K in keyof TrayOptions]: (value: unknown) => boolean } = {
  look: (v) => ['cards', 'accounts', 'rings', 'small'].includes(v as string),
  size: (v) => ['small', 'normal', 'large'].includes(v as string),
  theme: (v) => ['auto', 'dark', 'light'].includes(v as string),
  icon: (v) => ['logo', 'gauge', 'number', 'rings', 'bars'].includes(v as string),
  limit: (v) => ['first', '5h', '7d'].includes(v as string),
  hide: (v) => Array.isArray(v) && v.every((id) => typeof id === 'string'),
  warnAt: (v) => [0, 80, 90, 95].includes(v as number),
  switched: (v) => typeof v === 'boolean',
  autostart: (v) => typeof v === 'boolean',
};

function readOptionFile(env: SessionStoreEnv | undefined): Record<string, unknown> {
  try {
    const saved: unknown = JSON.parse(readFileSync(join(trayDir(env), 'options.json'), 'utf8'));
    return saved && typeof saved === 'object' && !Array.isArray(saved) ? (saved as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

function writeOptionFile(env: SessionStoreEnv | undefined, change: Record<string, unknown>): void {
  mkdirSync(trayDir(env), { recursive: true });
  const file = join(trayDir(env), 'options.json');
  const temp = `${file}.${process.pid}.tmp`;
  writeFileSync(temp, JSON.stringify({ ...readOptionFile(env), ...change }));
  for (let attempt = 0; ; attempt += 1) {
    try {
      renameSync(temp, file);
      return;
    } catch (err) {
      // Windows refuses this for the moment in which the app reads the file.
      if (attempt >= 50) throw err;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5);
    }
  }
}

export function readTrayOptions(env: SessionStoreEnv | undefined): TrayOptions {
  const saved = Object.entries(readOptionFile(env)).filter(([key, value]) => Object.hasOwn(TRAY_CHOICES, key) && TRAY_CHOICES[key as keyof TrayOptions](value));
  return { ...TRAY_DEFAULTS, ...Object.fromEntries(saved) };
}

/** False for a key or value that does not exist. */
export function setTrayOption(env: SessionStoreEnv | undefined, key: string, value: unknown): boolean {
  if (!Object.hasOwn(TRAY_CHOICES, key) || !TRAY_CHOICES[key as keyof TrayOptions](value)) return false;
  writeOptionFile(env, { [key]: value });
  return true;
}

/** The offer to turn the icon on is made once for all windows and editors on this computer. */
export function wasTrayOffered(env: SessionStoreEnv | undefined): boolean {
  return readOptionFile(env).offered === true;
}

export function markTrayOffered(env: SessionStoreEnv | undefined): void {
  writeOptionFile(env, { offered: true });
}

export function trayDir(env: SessionStoreEnv | undefined): string {
  return join(resolveBackupRoot(env), 'swapdeck', 'tray');
}

export interface TrayLinkHooks {
  /** This window, and how to bring it to the front. */
  window(): { focused: boolean; program: string; args: string[]; ccswap: string | null };
  /** Does what was asked in the icon's panel. Resolves to what went wrong, or null. */
  handle(request: TrayRequest): Promise<string | null>;
  /** After every look. */
  looked?(): void;
}

const TICK_MS = 1_000;
const BEAT_MS = 5_000;
const RETRY_MS = 40;
const KEEP = 5;

function parseRequest(text: string): (TrayRequest & { until: number }) | null {
  const raw = JSON.parse(text) as Record<string, unknown>;
  if (typeof raw.id !== 'string' || typeof raw.until !== 'number') return null;
  const base = { id: raw.id, until: raw.until };
  if (raw.do === 'check' || raw.do === 'open') return { ...base, do: raw.do };
  if (typeof raw.tool !== 'string') return null;
  if (raw.do === 'use' && Number.isInteger(raw.number)) return { ...base, do: 'use', tool: raw.tool, number: raw.number as number };
  if (raw.do === 'auto' && typeof raw.on === 'boolean') return { ...base, do: 'auto', tool: raw.tool, on: raw.on };
  return null;
}

/**
 * Connects this VS Code window with the icon next to the clock. Each window keeps one file with what it
 * knows, and gets its requests as files. So a switch made in the icon's panel runs the same code as the
 * buttons here.
 */
export class TrayLink {
  readonly id = randomUUID();
  private readonly env: SessionStoreEnv | undefined;
  private readonly hooks: TrayLinkHooks;
  private readonly tickMs: number;
  private timer: ReturnType<typeof setInterval> | null = null;
  private watcher: FSWatcher | null = null;
  private view: TrayView = { checkedAt: null, tools: [] };
  private events: TrayEvent[] = [];
  private done: Array<{ id: string; error: string | null }> = [];
  private last = { at: 0, text: '' };
  private retry: ReturnType<typeof setTimeout> | null = null;

  constructor(env: SessionStoreEnv | undefined, hooks: TrayLinkHooks, tickMs = TICK_MS) {
    this.env = env;
    this.hooks = hooks;
    this.tickMs = tickMs;
  }

  private get windowFile(): string {
    return join(trayDir(this.env), 'windows', `${this.id}.json`);
  }

  private get requestDir(): string {
    return join(trayDir(this.env), 'requests');
  }

  start(): void {
    if (this.timer || this.tickMs <= 0) return;
    this.timer = setInterval(() => this.tick(), this.tickMs);
    this.timer.unref?.();
    try {
      mkdirSync(this.requestDir, { recursive: true });
      // A press in the panel is answered at once. The timer covers systems where this fails.
      this.watcher = watch(this.requestDir, { persistent: false }, () => this.takeRequests());
      this.watcher.on('error', () => {});
    } catch {
      this.watcher = null;
    }
    this.tick();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.watcher?.close();
    this.watcher = null;
    this.last = { at: 0, text: '' };
    rmSync(this.windowFile, { force: true, maxRetries: 3, retryDelay: 20 });
  }

  publish(state: SidebarState): void {
    if (!this.timer || !state.snapshot) return;
    this.view = buildTrayView(state);
    this.write();
  }

  /** Auto-Switch moved a tool to another account. */
  announce(tool: string, to: string, why: string | null): void {
    if (!this.timer) return;
    this.events = [...this.events, { id: randomUUID(), at: Date.now(), tool, to, why }].slice(-KEEP);
    this.write();
  }

  tick(): void {
    this.takeRequests();
    this.write();
    this.hooks.looked?.();
  }

  private takeRequests(): void {
    let names: string[];
    try {
      names = readdirSync(this.requestDir).filter((name) => name.startsWith(`${this.id}.`) && name.endsWith('.json'));
    } catch {
      return;
    }
    for (const name of names) {
      const file = join(this.requestDir, name);
      let request: ReturnType<typeof parseRequest> = null;
      try {
        request = parseRequest(readFileSync(file, 'utf8'));
        // Whoever removes the file decides: the app takes a request back when nobody answers.
        rmSync(file);
      } catch {
        continue;
      }
      if (request && request.until > Date.now()) void this.run(request);
    }
  }

  private async run(request: TrayRequest): Promise<void> {
    let error: string | null;
    try {
      error = await this.hooks.handle(request);
    } catch (err) {
      error = err instanceof Error ? err.message : String(err);
    }
    this.done = [...this.done, { id: request.id, error }].slice(-KEEP);
    this.write();
  }

  private write(): void {
    if (!this.timer) return;
    const content = { v: 1, pid: process.pid, ...this.hooks.window(), view: this.view, events: this.events, done: this.done };
    const text = JSON.stringify(content);
    if (text === this.last.text && Date.now() - this.last.at < BEAT_MS) return;
    try {
      mkdirSync(join(trayDir(this.env), 'windows'), { recursive: true });
      const temp = `${this.windowFile}.tmp`;
      writeFileSync(temp, JSON.stringify({ ...content, beat: Date.now() }), { mode: 0o600 });
      renameSync(temp, this.windowFile);
      this.last = { at: Date.now(), text };
    } catch {
      // Windows refuses this while the app is reading the file, which takes a moment.
      if (!this.retry) this.retry = setTimeout(() => {
        this.retry = null;
        this.write();
      }, RETRY_MS);
      this.retry.unref?.();
    }
  }
}
