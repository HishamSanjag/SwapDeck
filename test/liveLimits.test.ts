import assert from 'node:assert/strict';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  LiveLimits,
  accountOfReading,
  installLiveAddOn,
  isLiveAddOnInstalled,
  mergeReadings,
  parseRefusal,
  reachedSwitchLimit,
  removeLiveAddOn,
  withLiveReading,
  type LiveReading,
} from '../src/core/liveLimits.ts';
import type { AccountRow, ConfigEntry } from '../src/core/types.ts';

const HOUR = 3600_000;
const inHours = (hours: number): string => new Date(Date.now() + hours * HOUR).toISOString();
const reading = (windows: LiveReading['windows'], at = Date.now()): LiveReading => ({ at, windows, stoppedChat: null });

function account(number: number, active: boolean, five: [number, string | null], seven: [number, string | null], readAt = Date.now() - 5 * 60_000): AccountRow {
  return {
    number, email: `a${number}@x.dev`, active, disabled: false, standby: false, usageStatus: 'ok', windowsSource: 'usage',
    usageFetchedAt: new Date(readAt).toISOString(),
    windows: [
      { id: '5h', label: '5h', pct: five[0], resetsAt: five[1] },
      { id: '7d', label: '7d', pct: seven[0], resetsAt: seven[1] },
    ],
  };
}

const rules = (values: Record<string, unknown>): ConfigEntry[] =>
  Object.entries(values).map(([key, value]) => ({ key: `autoswitch.${key}`, value, displayValue: value === null ? '(none)' : String(value), isSet: true, group: 'autoswitch' }));

const refusalLine = (over: Record<string, unknown> = {}, limits: Record<string, unknown> = {}): string =>
  JSON.stringify({
    type: 'assistant', timestamp: new Date().toISOString(), sessionId: 'chat-1', error: 'rate_limit', isApiErrorMessage: true, apiErrorStatus: 429,
    quotaLimits: { status: 'rejected', resetsAt: Math.round((Date.now() + HOUR) / 1000), rateLimitType: 'five_hour', ...limits },
    ...over,
  });

function home(): { env: { platform: NodeJS.Platform; homeDir: string; env: Record<string, string> }; claude: string; live: string; done: () => void } {
  const dir = mkdtempSync(join(tmpdir(), 'swapdeck-live-'));
  const claude = join(dir, '.claude');
  mkdirSync(join(claude, 'sessions'), { recursive: true });
  mkdirSync(join(claude, 'projects', 'C--work'), { recursive: true });
  return {
    env: { platform: 'win32', homeDir: dir, env: {} },
    claude,
    live: join(dir, '.claude-swap-backup', 'swapdeck', 'live'),
    done: () => rmSync(dir, { recursive: true, force: true }),
  };
}

test('a live number goes to the account whose limits reset at that time', () => {
  const a = account(1, true, [90, inHours(1)], [40, inHours(50)]);
  const b = account(2, false, [5, inHours(3)], [10, inHours(90)]);
  assert.equal(accountOfReading(reading({ '5h': { pct: 95, resetsAt: inHours(1) }, '7d': { pct: 41, resetsAt: inHours(50) } }), [a, b])?.number, 1);
  // A chat finishing its reply on the account that was just left must not count for the new one.
  assert.equal(accountOfReading(reading({ '5h': { pct: 99, resetsAt: inHours(3) } }), [a, b])?.number, 2);
  // A new 5-hour window has begun: the weekly one still tells.
  const fresh = account(1, true, [90, inHours(-0.1)], [40, inHours(50)]);
  assert.equal(accountOfReading(reading({ '5h': { pct: 1, resetsAt: inHours(4.9) }, '7d': { pct: 41, resetsAt: inHours(50) } }), [fresh, b])?.number, 1);
  // Nothing to compare with, or two that fit: no guess.
  assert.equal(accountOfReading(reading({ '5h': { pct: 9, resetsAt: inHours(2) } }), [account(1, true, [0, null], [0, null]), b]), null);
  const twin = account(3, false, [5, inHours(3)], [10, inHours(90)]);
  assert.equal(accountOfReading(reading({ '5h': { pct: 9, resetsAt: inHours(3) } }), [a, b, twin]), null);
});

test('a live number is shown until ccswap reads a newer one', () => {
  const row = account(1, true, [90, inHours(1)], [40, inHours(50)]);
  const live = reading({ '5h': { pct: 97.5, resetsAt: inHours(1) } });
  const shown = withLiveReading(row, live);
  assert.deepEqual(shown.windows.map((w) => w.pct), [97.5, 40]);
  assert.equal(shown.usageFetchedAt, new Date(live.at).toISOString());
  assert.equal(withLiveReading({ ...row, usageFetchedAt: new Date(live.at + 1).toISOString() }, live).windows[0].pct, 90);
  // Its window has reset since.
  assert.equal(withLiveReading(row, reading({ '5h': { pct: 97, resetsAt: inHours(-0.01) } })).windows[0].pct, 90);
  assert.equal(withLiveReading(row, undefined), row);
});

test('chats report in any order, and the newest number stays', () => {
  const old = reading({ '5h': { pct: 96, resetsAt: null }, '7d': { pct: 30, resetsAt: null } }, 1_000);
  const next = reading({ '5h': { pct: 98, resetsAt: null } }, 2_000);
  assert.deepEqual(mergeReadings(old, next).windows, { '5h': { pct: 98, resetsAt: null }, '7d': { pct: 30, resetsAt: null } });
  assert.deepEqual(mergeReadings(next, old), mergeReadings(old, next));
  // An older number saved a moment later does not take a newer one back.
  const reset = inHours(1);
  const five = (pct: number, at: number, resetsAt = reset): LiveReading => reading({ '5h': { pct, resetsAt } }, at);
  assert.equal(mergeReadings(five(98.2, 1_000), five(97.6, 2_000)).windows['5h']?.pct, 98.2);
  assert.equal(mergeReadings(five(97.6, 2_000), five(98.2, 1_000)).windows['5h']?.pct, 98.2);
  assert.equal(mergeReadings(five(98.2, 1_000), five(40, 60_000)).windows['5h']?.pct, 40, 'Claude gave usage back');
  assert.equal(mergeReadings(five(98.2, 1_000), five(1, 2_000, inHours(6))).windows['5h']?.pct, 1, 'a new window began');
});

test('the switch limit follows the rules set for Auto-Switch', () => {
  const at = (five: number, seven: number, extra: Partial<AccountRow> = {}): AccountRow => ({ ...account(1, true, [five, inHours(1)], [seven, inHours(50)]), ...extra });
  const cfg = rules({ threshold: 98, weeklyThreshold: null, threshold5h: null, threshold7d: null, windows: 'both' });
  assert.equal(reachedSwitchLimit(at(97.9, 50), cfg), null);
  assert.deepEqual(reachedSwitchLimit(at(98, 50), cfg), { id: '5h', pct: 98 });
  assert.deepEqual(reachedSwitchLimit(at(10, 98.5), cfg), { id: '7d', pct: 98.5 });
  assert.equal(reachedSwitchLimit(at(10, 98.5), rules({ threshold: 98, windows: '5h' })), null);
  assert.equal(reachedSwitchLimit(at(10, 96), rules({ threshold: 90, weeklyThreshold: 97 })), null);
  assert.deepEqual(reachedSwitchLimit(at(81, 0), rules({ threshold: 98, threshold5h: 80 })), { id: '5h', pct: 81 });
  assert.deepEqual(reachedSwitchLimit(at(71, 0, { threshold: 70 }), cfg), { id: '5h', pct: 71 });
  assert.deepEqual(reachedSwitchLimit(at(90, 0), []), { id: '5h', pct: 90 }, 'ccswap switches at 90% unless told otherwise');
  assert.equal(reachedSwitchLimit(account(1, true, [99, inHours(-1)], [0, null]), cfg), null);
});

test('only a refusal by Claude counts as one, not text about it', () => {
  assert.equal(parseRefusal(refusalLine())?.windows['5h']?.pct, 100);
  assert.equal(parseRefusal(refusalLine({}, { rateLimitType: 'seven_day' }))?.windows['7d']?.pct, 100);
  assert.equal(parseRefusal(refusalLine({}, { rateLimitType: 'seven_day_opus' })), null, 'one model being used up is for ccswap to judge');
  assert.equal(parseRefusal(refusalLine({}, { status: 'allowed_warning' })), null);
  assert.equal(parseRefusal(JSON.stringify({ type: 'user', message: { content: refusalLine() } })), null);
  assert.equal(parseRefusal(`${refusalLine().slice(0, -5)}`), null);
});

test('the add-on is added and removed without touching anything else', () => {
  const h = home();
  try {
    mkdirSync(join(h.claude, 'skills', 'mine'), { recursive: true });
    writeFileSync(join(h.claude, 'settings.json'), '{"mine":1}');
    assert.equal(isLiveAddOnInstalled(h.env), false);
    installLiveAddOn(h.env);
    assert.equal(isLiveAddOnInstalled(h.env), true);
    const code = join(h.claude, 'skills', 'swapdeck-live', 'hooks', 'register.ts');
    assert.ok(readFileSync(code, 'utf8').includes(JSON.stringify(h.live.replaceAll('\\', '/'))));
    writeFileSync(code, 'from an older SwapDeck');
    installLiveAddOn(h.env);
    assert.match(readFileSync(code, 'utf8'), /session\.measure/);
    writeFileSync(join(h.live, 'chat.json'), '{}');
    removeLiveAddOn(h.env);
    assert.equal(isLiveAddOnInstalled(h.env), false);
    assert.deepEqual(readdirSync(join(h.claude, 'skills')), ['mine']);
    assert.deepEqual(readdirSync(h.live), []);
    assert.equal(readFileSync(join(h.claude, 'settings.json'), 'utf8'), '{"mine":1}');
  } finally {
    h.done();
  }
});

test('numbers saved by the add-on are read once, and again after a half-written file', () => {
  const h = home();
  try {
    installLiveAddOn(h.env);
    const got: LiveReading[] = [];
    const live = new LiveLimits(h.env, () => false, (r) => got.push(r));
    const file = join(h.live, 'chat-1.json');
    const full = JSON.stringify({ at: 5, limits: [{ kind: 'five_hour', percentUsed: 97.4, resetsAt: '2099-01-01T00:00:00Z' }, { kind: 'spend_limit', percentUsed: 3 }] });
    writeFileSync(file, full.slice(0, 30));
    live.tick();
    assert.deepEqual(got, []);
    writeFileSync(file, full);
    live.tick();
    live.tick();
    assert.deepEqual(got, [{ at: 5, windows: { '5h': { pct: 97.4, resetsAt: '2099-01-01T00:00:00.000Z' } }, stoppedChat: null }]);
    const twoDaysAgo = new Date(Date.now() - 48 * HOUR);
    utimesSync(file, twoDaysAgo, twoDaysAgo);
    live.tick();
    assert.equal(existsSync(file), false, 'old files do not pile up');
  } finally {
    h.done();
  }
});

test('a chat that hits the limit is noticed from its log, also when it closes at once', () => {
  const h = home();
  try {
    const log = join(h.claude, 'projects', 'C--work', 'chat-1.jsonl');
    const session = join(h.claude, 'sessions', '12.json');
    writeFileSync(log, `${refusalLine()}\n`);
    writeFileSync(session, JSON.stringify({ sessionId: 'chat-1', cwd: 'C:\\work' }));
    const got: LiveReading[] = [];
    let on = true;
    const live = new LiveLimits(h.env, () => on, (r) => got.push(r));
    live.tick();
    assert.equal(got.length, 0, 'what happened before Auto-Switch was on is over');
    const line = refusalLine();
    appendFileSync(log, `{"type":"user","text":"é"}\n${line.slice(0, 40)}`);
    live.tick();
    assert.equal(got.length, 0);
    appendFileSync(log, `${line.slice(40)}\n`);
    live.tick();
    live.tick();
    assert.equal(got.length, 1);
    assert.equal(got[0].stoppedChat, 'chat-1');
    appendFileSync(log, `${refusalLine({ timestamp: new Date(Date.now() - HOUR).toISOString() })}\n`);
    live.tick();
    assert.equal(got.length, 1, 'an old line is not news');
    appendFileSync(log, `${refusalLine()}\n`);
    rmSync(session);
    live.tick();
    assert.equal(got.length, 2);
    on = false;
    writeFileSync(session, JSON.stringify({ sessionId: 'chat-1', cwd: 'C:\\work' }));
    appendFileSync(log, `${refusalLine()}\n`);
    live.tick();
    assert.equal(got.length, 2, 'logs are not read while Auto-Switch is off');
  } finally {
    h.done();
  }
});
