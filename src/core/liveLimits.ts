import { closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { resolveBackupRoot, resolveClaudeCredentialsPath, type SessionStoreEnv } from './sessionTransfer.ts';
import type { AccountRow, ConfigEntry } from './types.ts';

export type LiveWindowId = '5h' | '7d';

export interface LiveWindow {
  pct: number;
  resetsAt: string | null;
}

/** What Claude Code itself knows about its limits, straight from the last reply it got. */
export interface LiveReading {
  at: number;
  windows: Partial<Record<LiveWindowId, LiveWindow>>;
  /** The chat that just stopped because the limit was reached. */
  stoppedChat: string | null;
}

const ADD_ON = 'swapdeck-live';
const TICK_MS = 1_000;
const DAY_MS = 24 * 3600_000;
/** An older line in a chat log is history, not news. */
const REFUSAL_MAX_AGE_MS = 2 * 60_000;
/** Chats that answer together report in any order. After this long, a lower number is a real one. */
const SAME_MOMENT_MS = 10_000;
const MAX_TAIL_BYTES = 4 * 1024 * 1024;
/** The same reset time differs by under a second between readings, and by minutes between accounts. */
const RESET_MATCH_MS = 2 * 60_000;
const WINDOW_OF: Record<string, LiveWindowId | undefined> = { five_hour: '5h', seven_day: '7d' };

const claudeHome = (env: SessionStoreEnv | undefined): string => dirname(resolveClaudeCredentialsPath(env));
const liveDir = (env: SessionStoreEnv | undefined): string => join(resolveBackupRoot(env), 'swapdeck', 'live');
const addOnDir = (env: SessionStoreEnv | undefined): string => join(claudeHome(env), 'skills', ADD_ON);

/** The add-on for Claude Code. It sends nothing anywhere: it writes two percentages to a file. */
function addOnFiles(env: SessionStoreEnv | undefined): Record<string, string> {
  return {
    '.claude-plugin/plugin.json': `${JSON.stringify(
      {
        name: ADD_ON,
        version: '1.0.0',
        description: 'Tells SwapDeck how much of the Claude limits is used, so that Auto-Switch can act in time. Added by SwapDeck; turn it off there.',
        author: { name: 'SwapDeck' },
      },
      null,
      2,
    )}\n`,
    'hooks/hooks.json': `${JSON.stringify({ modules: ['./register.ts'] }, null, 2)}\n`,
    'hooks/register.ts': `import type { EngineInterface, Register } from 'claude-code'

// Added by SwapDeck. Saves the limit percentages of each reply for SwapDeck on this computer.
const FOLDER = ${JSON.stringify(liveDir(env).replaceAll('\\', '/'))}
const QUIET_SECONDS = 300

let saved = ''
let quiet = 0
let timer: { cancel: () => void } | undefined

async function save($: EngineInterface): Promise<boolean> {
  try {
    const { rateLimits } = await $.session.usage()
    const text = JSON.stringify(rateLimits)
    if (rateLimits.length === 0 || text === saved) return false
    saved = text
    await $.fs.write(FOLDER + '/' + (await $.session.id()) + '.json', JSON.stringify({ at: Date.now(), limits: rateLimits }))
    return true
  } catch {
    // SwapDeck then checks the usage itself, as it does without this.
    return false
  }
}

// Claude Code announces only whole points. While it works, look for the steps in between too.
function watch($: EngineInterface): void {
  quiet = 0
  timer ??= $.clock.every(1000, async () => {
    if (await save($)) quiet = 0
    else if (++quiet > QUIET_SECONDS) {
      timer?.cancel()
      timer = undefined
    }
  })
}

export const register: Register = (on) => {
  on('turn.start', ($, e, next) => {
    watch($)
    return next(e)
  })
  on('session.measure', async ($, e, next) => {
    const result = await next(e)
    if (e.changed.includes('rateLimits')) {
      await save($)
      watch($)
    }
    return result
  })
}
`,
  };
}

export function isLiveAddOnInstalled(env: SessionStoreEnv | undefined): boolean {
  return existsSync(join(addOnDir(env), '.claude-plugin', 'plugin.json'));
}

/** Also brings an add-on from an older SwapDeck up to date. Writes only what differs. */
export function installLiveAddOn(env: SessionStoreEnv | undefined): void {
  for (const [name, text] of Object.entries(addOnFiles(env))) {
    const file = join(addOnDir(env), name);
    if (existsSync(file) && readFileSync(file, 'utf8') === text) continue;
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, text);
  }
  mkdirSync(liveDir(env), { recursive: true });
}

export function removeLiveAddOn(env: SessionStoreEnv | undefined): void {
  rmSync(addOnDir(env), { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  for (const name of list(liveDir(env))) rmSync(join(liveDir(env), name), { force: true });
}

/** Whether the user already answered if Claude Code may report its limits. */
export function wasLiveAddOnOffered(env: SessionStoreEnv | undefined): boolean {
  return existsSync(liveDir(env));
}

export function rememberLiveAddOnOffer(env: SessionStoreEnv | undefined): void {
  mkdirSync(liveDir(env), { recursive: true });
}

function list(dir: string): string[] {
  try {
    return readdirSync(dir);
  } catch {
    return [];
  }
}

const iso = (value: unknown): string | null => {
  const ms = typeof value === 'number' ? value * 1000 : typeof value === 'string' ? Date.parse(value) : NaN;
  return Number.isFinite(ms) && ms > 0 ? new Date(ms).toISOString() : null;
};

function parseAddOnFile(text: string): LiveReading | null {
  const saved = JSON.parse(text) as { at?: unknown; limits?: Array<{ kind?: unknown; percentUsed?: unknown; resetsAt?: unknown }> };
  if (typeof saved?.at !== 'number' || !Array.isArray(saved.limits)) return null;
  const windows: LiveReading['windows'] = {};
  for (const limit of saved.limits) {
    const id = WINDOW_OF[String(limit?.kind)];
    if (id && typeof limit.percentUsed === 'number' && Number.isFinite(limit.percentUsed)) {
      windows[id] = { pct: Math.max(0, Math.min(100, limit.percentUsed)), resetsAt: iso(limit.resetsAt) };
    }
  }
  return Object.keys(windows).length > 0 ? { at: saved.at, windows, stoppedChat: null } : null;
}

/** Claude Code writes such a line when a limit stops a chat. Anything quoted inside a chat has another shape. */
export function parseRefusal(line: string): LiveReading | null {
  if (!line.includes('"rate_limit"') || !line.includes('"quotaLimits"')) return null;
  let row: Record<string, unknown>;
  try {
    row = JSON.parse(line) as Record<string, unknown>;
  } catch {
    return null;
  }
  const limits = row.quotaLimits as { status?: unknown; rateLimitType?: unknown; resetsAt?: unknown } | undefined;
  if (row.type !== 'assistant' || row.isApiErrorMessage !== true || row.error !== 'rate_limit' || limits?.status !== 'rejected') return null;
  const id = WINDOW_OF[String(limits.rateLimitType)];
  const at = Date.parse(String(row.timestamp));
  const resetsAt = iso(limits.resetsAt);
  if (!id || !resetsAt || !Number.isFinite(at)) return null;
  return { at, windows: { [id]: { pct: 100, resetsAt } }, stoppedChat: String(row.sessionId ?? '') };
}

/**
 * Which account a reading belongs to. It names none, but every account's limits reset at
 * their own times. Null when that is not certain: a chat may still finish a reply on the
 * account that was just switched away from.
 */
export function accountOfReading(reading: LiveReading, accounts: AccountRow[], now = Date.now()): AccountRow | null {
  const matches = accounts.filter((account) => {
    let matched = false;
    for (const [id, live] of Object.entries(reading.windows)) {
      const known = Date.parse(account.windows.find((w) => w.id === id)?.resetsAt ?? '');
      const reported = Date.parse(live.resetsAt ?? '');
      if (!Number.isFinite(known) || !Number.isFinite(reported) || known <= now) continue;
      if (Math.abs(known - reported) > RESET_MATCH_MS) return false;
      matched = true;
    }
    return matched;
  });
  return matches.find((a) => a.active) ?? (matches.length === 1 ? matches[0] : null);
}

/** The account with the live numbers, unless ccswap has read newer ones since. */
export function withLiveReading(account: AccountRow, reading: LiveReading | undefined, now = Date.now()): AccountRow {
  if (!reading || Date.parse(account.usageFetchedAt ?? '') >= reading.at) return account;
  let changed = false;
  const windows = account.windows.map((window) => {
    const live = reading.windows[window.id as LiveWindowId];
    if (!live || (live.resetsAt && Date.parse(live.resetsAt) <= now)) return window;
    changed = true;
    return { ...window, pct: live.pct, resetsAt: live.resetsAt ?? window.resetsAt, elapsed: false };
  });
  if (!changed) return account;
  return {
    ...account,
    windows,
    windowsSource: 'usage',
    usageFetchedAt: new Date(reading.at).toISOString(),
    usageAgeSeconds: Math.max(0, Math.round((now - reading.at) / 1000)),
  };
}

/**
 * The newest number of each window. A chat may save an older number a moment after another chat
 * saved a newer one, and usage only grows, so of two such numbers the higher one is right.
 */
export function mergeReadings(old: LiveReading | undefined, next: LiveReading): LiveReading {
  if (!old) return next;
  const [first, last] = old.at <= next.at ? [old, next] : [next, old];
  const windows = { ...first.windows, ...last.windows };
  if (last.at - first.at < SAME_MOMENT_MS) {
    for (const [id, before] of Object.entries(first.windows) as Array<[LiveWindowId, LiveWindow]>) {
      const after = windows[id];
      const sameWindow = Math.abs(Date.parse(before.resetsAt ?? '') - Date.parse(after?.resetsAt ?? '')) < RESET_MATCH_MS;
      if (after && sameWindow && before.pct > after.pct) windows[id] = before;
    }
  }
  return { at: last.at, windows, stoppedChat: last.stoppedChat };
}

/**
 * The window that has reached the user's switch limit, if any. This only says when to ask
 * ccswap, which makes the decision.
 */
export function reachedSwitchLimit(account: AccountRow, config: ConfigEntry[], now = Date.now()): { id: LiveWindowId; pct: number } | null {
  const rule = (key: string): string => {
    const entry = config.find((e) => e.key === `autoswitch.${key}`);
    return String(entry?.value ?? entry?.displayValue ?? '');
  };
  const percent = (key: string): number | null => {
    const value = Number.parseFloat(rule(key));
    return Number.isFinite(value) && value > 0 ? value : null;
  };
  const shared = account.threshold ?? percent('threshold') ?? 90;
  const limits: Record<LiveWindowId, number> = {
    '5h': percent('threshold5h') ?? shared,
    '7d': percent('threshold7d') ?? percent('weeklyThreshold') ?? shared,
  };
  const only = rule('windows');
  let reached: { id: LiveWindowId; pct: number } | null = null;
  for (const { id, pct, resetsAt } of account.windows) {
    if ((id !== '5h' && id !== '7d') || pct === null) continue;
    if ((only === '5h' || only === '7d') && only !== id) continue;
    if (resetsAt && Date.parse(resetsAt) <= now) continue;
    if (pct >= Math.min(100, limits[id]) && pct > (reached?.pct ?? 0)) reached = { id, pct };
  }
  return reached;
}

/** When ccswap last changed the Claude account, by any program. */
export function lastClaudeSwitchAt(env: SessionStoreEnv | undefined): number {
  try {
    const saved = JSON.parse(readFileSync(join(resolveBackupRoot(env), 'sequence.json'), 'utf8')) as { lastSwitchAt?: unknown };
    return Date.parse(String(saved.lastSwitchAt)) || 0;
  } catch {
    return 0;
  }
}

/** Follows what the add-on saves, and the logs of open chats for one that hit its limit. */
export class LiveLimits {
  private readonly env: SessionStoreEnv | undefined;
  private readonly report: (reading: LiveReading) => void;
  /** Chat logs are read only while Auto-Switch can act on them. */
  private readonly watchChats: () => boolean;
  private readonly tickMs: number;
  private timer: ReturnType<typeof setInterval> | null = null;
  private readonly seen = new Map<string, string>();
  private readonly logs = new Map<string, { file: string | null; offset: number; lookedAt: number }>();
  private ticks = 0;

  constructor(env: SessionStoreEnv | undefined, watchChats: () => boolean, report: (reading: LiveReading) => void, tickMs = TICK_MS) {
    this.env = env;
    this.watchChats = watchChats;
    this.report = report;
    this.tickMs = tickMs;
  }

  start(): void {
    if (this.timer) return;
    this.tick();
    this.timer = setInterval(() => this.tick(), this.tickMs);
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.logs.clear();
  }

  tick(): void {
    this.readAddOnFiles();
    if (this.watchChats()) this.readChatLogs();
    else this.logs.clear();
    this.ticks += 1;
  }

  private readAddOnFiles(): void {
    const dir = liveDir(this.env);
    for (const name of list(dir)) {
      if (!name.endsWith('.json')) continue;
      const file = join(dir, name);
      try {
        const { mtimeMs, size } = statSync(file);
        const stamp = `${mtimeMs}:${size}`;
        if (this.seen.get(name) === stamp) continue;
        if (Date.now() - mtimeMs > DAY_MS) {
          rmSync(file, { force: true });
          this.seen.delete(name);
          continue;
        }
        // Caught half written, it is read again on the next tick.
        const reading = parseAddOnFile(readFileSync(file, 'utf8'));
        this.seen.set(name, stamp);
        if (reading) this.report(reading);
      } catch {
        // Gone or half written.
      }
    }
  }

  private readChatLogs(): void {
    const home = claudeHome(this.env);
    const open = new Set<string>();
    for (const name of list(join(home, 'sessions'))) {
      if (!name.endsWith('.json')) continue;
      try {
        const { sessionId, cwd } = JSON.parse(readFileSync(join(home, 'sessions', name), 'utf8')) as Record<string, unknown>;
        if (typeof sessionId !== 'string' || !/^[\w-]+$/.test(sessionId)) continue;
        open.add(sessionId);
        this.readChatLog(home, sessionId, typeof cwd === 'string' ? cwd : '');
      } catch {
        // A chat that is just closing.
      }
    }
    for (const id of [...this.logs.keys()]) {
      if (open.has(id)) continue;
      // It may have been closed because of the limit.
      try {
        this.readChatLog(home, id, '');
      } catch {
        // Its log is gone too.
      }
      this.logs.delete(id);
    }
  }

  private readChatLog(home: string, id: string, cwd: string): void {
    let log = this.logs.get(id);
    if (!log?.file) {
      // Looking through all folders is only for a chat that moved, and not on every tick.
      if (log && this.ticks - log.lookedAt < 10) return;
      const file = this.findChatLog(home, id, cwd);
      // What is already there was written before this began.
      const offset = file && !log ? statSync(file).size : 0;
      log = { file, offset, lookedAt: this.ticks };
      this.logs.set(id, log);
    }
    if (!log.file) return;
    const { size } = statSync(log.file);
    if (size < log.offset) log.offset = size;
    if (size === log.offset) return;
    const from = Math.max(log.offset, size - MAX_TAIL_BYTES);
    const buffer = Buffer.alloc(size - from);
    const fd = openSync(log.file, 'r');
    let read = 0;
    try {
      read = readSync(fd, buffer, 0, buffer.length, from);
    } finally {
      closeSync(fd);
    }
    const end = buffer.lastIndexOf(10, read - 1) + 1;
    if (end === 0) return;
    log.offset = from + end;
    for (const line of buffer.toString('utf8', 0, end).split('\n')) {
      const reading = parseRefusal(line);
      if (reading && Date.now() - reading.at < REFUSAL_MAX_AGE_MS) this.report(reading);
    }
  }

  private findChatLog(home: string, id: string, cwd: string): string | null {
    const projects = join(home, 'projects');
    for (const folder of [cwd.replace(/[^a-zA-Z0-9]/g, '-'), ...list(projects)]) {
      const file = join(projects, folder, `${id}.jsonl`);
      if (folder && existsSync(file)) return file;
    }
    return null;
  }
}
