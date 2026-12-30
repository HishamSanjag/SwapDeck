import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { TrayApp } from '../src/core/trayApp.ts';
import { TRAY_DEFAULTS, TrayLink, buildTrayView, markTrayOffered, readTrayOptions, setTrayOption, trayDir, wasTrayOffered, type TrayRequest } from '../src/core/trayLink.ts';
import type { AccountRow, QuotaWindow, SidebarState } from '../src/core/types.ts';

const root = join(import.meta.dirname, '..');
const home = mkdtempSync(join(tmpdir(), 'swapdeck-tray-'));
process.on('exit', () => rmSync(home, { recursive: true, force: true }));
let count = 0;
const newEnv = (): { platform: NodeJS.Platform; homeDir: string; env: Record<string, string> } => ({ platform: 'win32', homeDir: join(home, String((count += 1))), env: {} });
const until = async (done: () => boolean): Promise<void> => {
  const deadline = Date.now() + 5_000;
  while (!done()) {
    assert.ok(Date.now() < deadline, 'took too long');
    await new Promise((r) => setTimeout(r, 10));
  }
};

const limit = (id: string, pct: number | null, durationS: number, more: Partial<QuotaWindow> = {}): QuotaWindow => ({ id, label: id, pct, durationS, resetsAt: '2099-01-01T00:00:00Z', ...more });
const account = (number: number, more: Partial<AccountRow> = {}): AccountRow => ({
  number, email: `a${number}@example.com`, active: false, disabled: false, standby: false, usageStatus: 'ok', windowsSource: 'usage', windows: [limit('5h', 10, 18_000), limit('7d', 20, 604_800)], ...more,
});
function state(accounts: AccountRow[], more: Partial<SidebarState> = {}): SidebarState {
  return {
    snapshot: { format: 'merged-keys', schemaVersion: 1, partialError: false, fetchedAt: '', providers: [{ id: 'claude', label: 'Claude Code', schemaVersion: 1, activeAccountNumber: 1, error: null, capabilities: { autoSwitch: true }, accounts }] },
    autoQueues: [], autoSwitch: {}, autoElsewhere: [], quotaDisplay: 'used', lastRefreshedAt: '2026-12-30T16:00:00Z', ...more,
  } as unknown as SidebarState;
}

test('the icon shows the limit that runs out first, and the account that comes next', () => {
  const accounts = [
    account(1, { active: true, alias: 'Work', windows: [limit('7d', 46.4, 604_800), limit('5h', 64, 18_000), limit('model:X', 99, 604_800, { scope: { model: 'X' } })] }),
    account(2, { windows: [limit('5h', 95, 18_000)] }),
    account(3, { usageStatus: 'relogin_required', windows: [] }),
    account(4, { disabled: true }),
    account(5, { windows: [limit('5h', 30, 18_000)] }),
    account(6, { windows: [limit('5h', 40, 86_400, { label: '24h' })] }),
  ];
  const tool = buildTrayView(state(accounts)).tools[0];
  assert.deepEqual(tool.accounts[0].top, { label: '5h', pct: 64, resetsAt: '2099-01-01T00:00:00Z' }, 'a limit for one model does not count');
  assert.deepEqual(tool.accounts[0].limits.map((l) => [l.label, l.pct]), [['5h', 64], ['7d', 46]]);
  assert.equal(tool.accounts[5].limits[0].label, '24h');
  const next = (more?: Partial<SidebarState>): number[] => buildTrayView(state(accounts, more)).tools[0].accounts.filter((a) => a.next).map((a) => a.number);
  assert.deepEqual(next(), [5], 'not one that is full, signed out or held out');
  const queue = { provider: 'claude', strategy: 'best', items: [{ rank: 1, accountNumber: 6 }, { rank: 2, accountNumber: 5 }] };
  assert.deepEqual(next({ autoQueues: [queue] as SidebarState['autoQueues'] }), [6], 'the order of Auto-Switch');
  assert.equal(tool.auto, false);
  assert.equal(buildTrayView(state(accounts, { autoElsewhere: [{ provider: 'claude', window: null, since: null, message: null }] })).tools[0].auto, true, 'on in another window');
  assert.equal(buildTrayView(state(accounts, { quotaDisplay: 'remaining' })).tools[0].left, true);
});

test('accounts with the same email can be told apart', () => {
  const same = { email: 'me@example.com' };
  const names = buildTrayView(state([account(1, { ...same, organizationName: 'Acme' }), account(2, same), account(3, { organizationName: 'Acme' })])).tools[0].accounts.map((a) => a.name);
  assert.deepEqual(names, ['me@example.com (Acme)', 'me@example.com', 'a3@example.com']);
});

test('a request from the icon is carried out once, by the window it was meant for', async () => {
  const env = newEnv();
  const dir = trayDir(env);
  const handled: TrayRequest[] = [];
  const link = new TrayLink(env, {
    window: () => ({ focused: true, program: 'Code.exe', args: ['x'], ccswap: 'ccswap.exe' }),
    handle: async (request) => {
      handled.push(request);
      return request.do === 'use' ? 'No quota left.' : null;
    },
  }, 20);
  link.start();
  link.publish(state([account(1, { active: true })]));
  const own = (): { view: { tools: unknown[] }; done: Array<{ id: string; error: string | null }>; events: Array<{ to: string }> } => JSON.parse(readFileSync(join(dir, 'windows', `${link.id}.json`), 'utf8'));
  await until(() => own().view.tools.length === 1);
  const ask = (id: string, body: object, window: string = link.id, until = Date.now() + 5_000): void => writeFileSync(join(dir, 'requests', `${window}.${id}.json`), JSON.stringify({ id, until, ...body }));
  ask('late', { do: 'check' }, link.id, Date.now() - 1);
  ask('odd', { do: 'use', tool: 'claude', number: '2; rm' });
  ask('other', { do: 'check' }, 'another-window');
  ask('r1', { do: 'use', tool: 'claude', number: 2 });
  await until(() => own().done.some((d) => d.id === 'r1'));
  assert.deepEqual(handled.map((r) => r.id), ['r1']);
  assert.deepEqual(own().done, [{ id: 'r1', error: 'No quota left.' }]);
  assert.deepEqual(readdirSync(join(dir, 'requests')), ['another-window.other.json']);
  link.announce('claude', 'Personal', null);
  await until(() => own().events[0]?.to === 'Personal');
  link.stop();
  assert.equal(existsSync(join(dir, 'windows', `${link.id}.json`)), false);
  link.publish(state([account(1)]));
  assert.equal(existsSync(join(dir, 'windows', `${link.id}.json`)), false, 'a closing window does not come back');
});

test('several windows start one icon, an update replaces it, and turning it off removes it', async (t) => {
  const env = newEnv();
  const dir = trayDir(env);
  const bundled = join(home, 'bundled.exe');
  writeFileSync(bundled, 'v1');
  const place = join(home, 'installed');
  const started: string[] = [];
  let alive = false;
  let standIn: ChildProcess | null = null;
  t.after(() => standIn?.kill());
  const app = (version: string): TrayApp => new TrayApp({
    bundled, version, env, home: place,
    start: (program, args) => {
      started.push(readFileSync(program, 'utf8'));
      assert.deepEqual(args.slice(0, 1), ['--root']);
      alive = true;
      standIn = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
      writeFileSync(join(dir, 'app.json'), JSON.stringify({ pid: standIn.pid, version }));
    },
  });
  await Promise.all([app('1.5.0').start(), app('1.5.0').start(), app('1.5.0').start()]);
  assert.deepEqual(started, ['v1']);
  assert.equal(app('1.5.0').running()?.version, '1.5.0');
  await app('1.4.9').start();
  assert.equal(started.length, 1, 'an older SwapDeck in another editor leaves it alone');
  assert.equal(existsSync(join(dir, 'start.lock')), false);

  writeFileSync(bundled, 'v2');
  // Has the old one end when it is asked to.
  const obey = async (): Promise<void> => {
    await until(() => existsSync(join(dir, 'quit')));
    standIn?.kill();
  };
  for (const version of ['1.5.0', '1.6.0']) {
    writeFileSync(bundled, `build for ${version}`);
    alive = false;
    await Promise.all([app(version).start(), obey()]);
    assert.deepEqual([started.at(-1), alive], [`build for ${version}`, true], 'also another build of the same version');
  }

  const leave = until(() => existsSync(join(dir, 'off'))).then(() => standIn?.kill());
  await Promise.all([app('1.6.0').stop(), leave]);
  assert.equal(existsSync(place), false, 'nothing of it is left');
  await app('1.6.0').start();
  assert.equal(existsSync(join(dir, 'off')), false);

  const before = started.length;
  const old = standIn as ChildProcess | null;
  t.after(() => old?.kill());
  utimesSync(join(dir, 'app.json'), new Date(), new Date(Date.now() - 60_000));
  assert.equal(app('1.6.0').running(), null, 'left behind by a power cut, and its number is in use again');
  await app('1.6.0').start();
  assert.equal(started.length, before + 1);
});

test('options are kept in one file, and a wrong value changes nothing', () => {
  const env = newEnv();
  assert.deepEqual(readTrayOptions(env), TRAY_DEFAULTS);
  assert.equal(wasTrayOffered(env), false);
  markTrayOffered(env);
  assert.equal(setTrayOption(env, 'look', 'rings'), true);
  for (const [key, value] of [['look', 'x'], ['offered', false], ['warnAt', '80'], ['hide', 'codex'], ['constructor', 'x']] as const) assert.equal(setTrayOption(env, key, value), false, key);
  assert.deepEqual(readTrayOptions(env), { ...TRAY_DEFAULTS, look: 'rings' });
  assert.equal(wasTrayOffered(env), true, 'the offer stays answered');
});

test('the settings page, the panel and the app know the same options', () => {
  const read = (file: string): string => readFileSync(join(root, file), 'utf8').replaceAll('\r', '');
  const page = read('media/tray-options.js');
  assert.equal(page, read('tray/ui/tray-options.js'), 'copy media/tray-options.js to tray/ui/');
  const window = {} as { swapdeckTray: { options: Array<{ key: string; kind?: string; choices?: Array<[string | number, string]> }> } };
  new Function('window', page)(window);
  const { options } = window.swapdeckTray;
  assert.deepEqual(options.map((o) => o.key).sort(), Object.keys(TRAY_DEFAULTS).sort());
  const env = newEnv();
  const rust = read('tray/src/options.rs');
  for (const { key, choices = [] } of options) {
    assert.ok(rust.includes(`"${key}"`), key);
    for (const [value] of choices) {
      assert.equal(setTrayOption(env, key, value), true, `${key} ${value}`);
      if (typeof value === 'string') assert.match(rust, new RegExp(`"${key}" => one_of\\(&\\[[^\\]]*"${value}"`), `${key} ${value}`);
    }
  }
  const defaults = JSON.parse(/json!\((\{[\s\S]*?\})\) else/.exec(rust)![1]) as object;
  assert.deepEqual(defaults, TRAY_DEFAULTS);
});

test('an icon that does not start says why', async () => {
  const env = newEnv();
  mkdirSync(trayDir(env), { recursive: true });
  const missing = new TrayApp({ bundled: join(home, 'not-there.exe'), version: '1.5.0', env, home: join(home, 'nowhere'), start: () => assert.fail('must not start') });
  await assert.rejects(missing.start(), /could not be installed/);
  assert.equal(existsSync(join(trayDir(env), 'start.lock')), false);
});

test('the app has the version of the extension', () => {
  const { version } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as { version: string };
  for (const file of ['Cargo.toml', 'Cargo.lock']) {
    assert.match(readFileSync(join(root, 'tray', file), 'utf8').replaceAll('\r', ''), new RegExp(`name = "swapdeck-tray"\\n(#.*\\n)*version = "${version.replaceAll('.', '\\.')}"`), file);
  }
});
