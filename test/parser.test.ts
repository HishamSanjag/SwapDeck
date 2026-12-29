import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import {
  UnsupportedSchemaError,
  parseAutoOnceOutput,
  parseUnclaimedOutput,
  parseConfigListOutput,
  parseDesktopWindowsOutput,
  parseHistoryOutput,
  fillUntouchedAgyWindows,
  parseListOutput,
} from '../src/core/parser.ts';

const fixturesDir = join(import.meta.dirname, 'fixtures');
const readFixture = (name: string) => readFileSync(join(fixturesDir, name), 'utf8');

test('parseListOutput handles legacy v1.7 bare payload with lastGoodUsage fallback', () => {
  const snap = parseListOutput(readFixture('list-v1.7-legacy.json'));
  assert.equal(snap.format, 'legacy-bare');
  assert.equal(snap.providers.length, 1);
  const claude = snap.providers[0];
  assert.equal(claude.id, 'claude');
  assert.equal(claude.accounts.length, 2);
  assert.equal(claude.accounts[0].windows.length, 2);
  assert.equal(claude.accounts[0].windows[0].id, '5h');
  assert.equal(claude.accounts[1].disabled, true);
  assert.equal(claude.accounts[1].windowsSource, 'lastGood');
  assert.equal(claude.accounts[1].windows[0].pct, 12);
});

test('parseListOutput handles v1.8 merged top-level provider keys', () => {
  const snap = parseListOutput(readFixture('list-v1.8-merged.json'));
  assert.equal(snap.format, 'merged-keys');
  assert.deepEqual(snap.providers.map((p) => p.id), ['claude', 'codex']);
  assert.equal(snap.providers[1].accounts[0].windows[0].id, 'weekly');
});

test('parseListOutput handles v1.9 providers[] with rich metadata', () => {
  const snap = parseListOutput(readFixture('list-v1.9-full.json'));
  assert.equal(snap.format, 'providers-array');
  assert.equal(snap.partialError, false);
  assert.deepEqual(snap.providers.map((p) => p.id), ['claude', 'codex', 'agy']);
  const claudeAcc = snap.providers[0].accounts[0];
  assert.equal(claudeAcc.usePlan?.state, 'use-now');
  assert.equal(claudeAcc.binding, 'Fable');
  assert.equal(claudeAcc.resetCredits?.available, 1);
  assert.equal(claudeAcc.spend?.used, 12.5);
  assert.equal(snap.providers[1].accounts[0].session?.state, 'live');
});

test('parseListOutput preserves healthy providers on v1.9 partial failure (exit 1) and redacts secrets', () => {
  const snap = parseListOutput(readFixture('list-v1.9-partial-error.json'), 1);
  assert.equal(snap.partialError, true);
  assert.equal(snap.providers.length, 2);
  assert.equal(snap.providers[0].accounts.length, 1);
  assert.ok(snap.providers[1].error?.includes('[REDACTED]'));
  assert.equal(snap.providers[1].error?.includes('secretshouldberedacted'), false);
});

test('parseListOutput tolerates forward v1.12 unknown provider and additive fields', () => {
  const snap = parseListOutput(readFixture('list-v1.12-forward.json'));
  assert.equal(snap.providers.length, 2);
  assert.equal(snap.providers[1].id, 'cursor');
  assert.equal(snap.providers[1].accounts[0].windows[0].pct, 55);
});

test('parseListOutput throws UnsupportedSchemaError for schemaVersion 2', () => {
  assert.throws(
    () => parseListOutput(readFixture('list-v2.0-breaking.json')),
    (err: unknown) => err instanceof UnsupportedSchemaError && err.schemaVersion === 2,
  );
});

test('parseAutoOnceOutput tolerates unknown future event kinds and maps exit codes', () => {
  const res = parseAutoOnceOutput(readFixture('auto-events-v1.9.jsonl'), '', 2, 'claude', true);
  assert.equal(res.outcome, 'no-action');
  assert.equal(res.events.length, 3);
  assert.equal(res.events[1].event, 'future-custom-event');
});

test('parseHistoryOutput and parseConfigListOutput handle JSON and legacy text', () => {
  const hist = parseHistoryOutput(readFixture('history-v1.9.json'));
  assert.equal(hist.days, 7);
  assert.equal(hist.projections[0].points.length, 3);

  const cfgJson = parseConfigListOutput(readFixture('config-v1.9.json'));
  assert.equal(cfgJson.format, 'json');
  assert.equal(cfgJson.entries.length, 3);
  assert.deepEqual(cfgJson.unrecognizedKeys, ['legacy.unusedKey']);

  const cfgText = parseConfigListOutput('autoswitch.threshold = 80\nautoswitch.strategy = best (default)\n');
  assert.equal(cfgText.format, 'text');
  assert.equal(cfgText.entries[0].isSet, true);
  assert.equal(cfgText.entries[1].isSet, false);
});

test('parseListOutput reads realiti4/claude-swap plan, threshold, usableAt fields and parses desktop windows', () => {
  const payload = JSON.stringify({
    schemaVersion: 1,
    activeAccountNumber: 1,
    accounts: [
      {
        number: 1,
        email: 'pro@example.com',
        active: true,
        threshold: 85,
        usableAt: '2026-12-20T12:00:00Z',
        plan: { label: 'Max 5x', expired: false },
        usageStatus: 'ok',
        usage: { fiveHour: { pct: 40 } },
      },
    ],
  });
  const snap = parseListOutput(payload);
  const acc = snap.providers[0].accounts[0];
  assert.equal(acc.planLabel, 'Max 5x');
  assert.equal(acc.planExpired, false);
  assert.equal(acc.threshold, 85);
  assert.equal(acc.usableAt, '2026-12-20T12:00:00Z');

  const wins = parseDesktopWindowsOutput('#1 alex@acme.dev  open  412 MB\n#2 build@acme.dev  closed  288 MB\n');
  assert.equal(wins.length, 2);
  assert.equal(wins[0].open, true);
  assert.equal(wins[0].label, 'alex@acme.dev');
  assert.equal(wins[1].open, false);
});

test('reset balances distinguish absent, zero and available credits per account', () => {
  const rows = [undefined, { available: 0 }, { available: 2, earliestExpiresAt: '2027-01-01T00:00:00Z' }, {}, { available: -1 }];
  const accounts = rows.map((resetCredits, i) => ({
    number: i + 1, email: `test${i}@example.com`,
    usage: { resetCredits },
  }));
  const result = parseListOutput(JSON.stringify({ claude: { schemaVersion: 1, accounts } })).providers[0].accounts;
  assert.deepEqual(result.map(a => a.resetCredits), [null, { available: 0, earliestExpiresAt: null }, rows[2], null, null]);
});

test('fillUntouchedAgyWindows shows limits ccswap leaves out as unused', () => {
  const window = (group: string, id: string, period: string, pct: number, durationS: number) => ({
    name: `${group} · ${period}`, group, bucket_id: id, bucket_name: id, window: period, pct, durationS,
    id: `${group}/${id}/${period}`, label: `${group} · ${period}`, scope: { group, bucket: id },
  });
  const list = parseListOutput(
    JSON.stringify({
      schemaVersion: 1,
      provider: 'agy',
      accounts: [
        {
          number: 1,
          email: 'a@gmail.com',
          usageStatus: 'ok',
          windowsSource: 'usage',
          windows: [
            window('Gemini Models', 'gemini-weekly', 'weekly', 91, 604800),
            window('Gemini Models', 'gemini-5h', '5h', 2, 18000),
            window('Claude and GPT models', '3p-weekly', 'weekly', 50, 604800),
          ],
        },
        { number: 2, email: 'b@gmail.com', usageStatus: 'unavailable', windows: [] },
      ],
    }),
  );
  const [first, second] = fillUntouchedAgyWindows(list.providers[0].accounts);
  assert.deepEqual(
    first.windows.map((w) => [w.label, w.pct, w.durationS]),
    [
      ['Gemini Models · weekly', 91, 604800],
      ['Gemini Models · 5h', 2, 18000],
      ['Claude and GPT models · weekly', 50, 604800],
      ['Claude and GPT models · 5h', 0, 18000],
    ],
  );
  assert.deepEqual(second.windows, [], 'no reading must not look like an unused account');
});

test('a check that another running auto-switch refused did not switch, though it exits with 0', () => {
  const refused = parseAutoOnceOutput('{"schemaVersion":1,"error":{"type":"LockError","message":"Another Claude auto-switch is already running (process 12)."}}', '', 0, 'claude', false);
  assert.equal(refused.outcome, 'error');
  assert.match(refused.errorMessage ?? '', /already running/);
  const switched = parseAutoOnceOutput('{"event":"switch","to":{"number":2}}', 'a harmless warning', 0, 'claude', false);
  assert.deepEqual([switched.outcome, switched.errorMessage], ['switched', null]);
});

test('set-aside sign-ins say when they were kept, for which account, and whether they are needed', () => {
  const entries = parseUnclaimedOutput(
    '20261006T102044-a44b4bbb8ef6-495095  slot unmanaged  displaced-live-login\n' +
      '20261201T080000-b1  slot 6  consume-gate-persist-failed\n20261201T080000-b2  slot 7  consume-gate-slot-removed\n' +
      'old-entry  slot ?  orphaned (no manifest row)\nNo unclaimed credential entries\n',
  );
  assert.deepEqual(entries.map((e) => [e.slot, e.reason, e.savedAt, e.needed]), [
    [undefined, 'displaced-live-login', '2026-10-06T10:20:44Z', false],
    [6, 'consume-gate-persist-failed', '2026-12-01T08:00:00Z', true],
    [7, 'consume-gate-slot-removed', '2026-12-01T08:00:00Z', false],
    [undefined, 'orphaned (no manifest row)', null, false],
  ]);
});
