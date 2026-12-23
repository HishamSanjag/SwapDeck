import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import {
  applyCodexSignIn,
  dropStaleClaudeAccounts,
  exportCodexAccounts,
  importCodexAccounts,
  clearLiveCodexAuthIfMoved,
} from '../src/core/sessionTransfer.ts';
import type { ClaudeExportEnvelope, CodexExportPayload } from '../src/core/sessionTransfer.ts';
import { waitForLoginRenewal } from '../src/core/storeLock.ts';
import { WSL_IMPORT_PYTHON_SCRIPT } from '../src/core/wslTransfer.ts';

const WORKSPACE = 'ws-team';

function codexAuth(email: string, accountId: string, refresh: string, lastRefresh: string): Record<string, unknown> {
  const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');
  return {
    auth_mode: 'chatgpt',
    tokens: {
      id_token: `${b64({ alg: 'none' })}.${b64({ email })}.sig`,
      access_token: `at-${refresh}`,
      refresh_token: refresh,
      account_id: accountId,
    },
    last_refresh: lastRefresh,
  };
}

function findPython(): string | null {
  for (const cmd of ['python3', 'python']) {
    try {
      const exe = execFileSync(cmd, ['-c', 'import sys; print(sys.executable)'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
      if (exe) return exe;
    } catch {
      continue;
    }
  }
  return null;
}

function readJson(path: string): any {
  return JSON.parse(readFileSync(path, 'utf8'));
}

function writeJson(path: string, value: unknown): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(value), 'utf8');
}

interface Home {
  dir: string;
  store: string;
  live: string;
  opts: { platform: NodeJS.Platform; homeDir: string; env: Record<string, string> };
  seed(accounts: Record<string, { email: string; accountId: string; auth: Record<string, unknown> }>, live?: Record<string, unknown>): void;
  saved(slot: number): any;
}

function withHome(fn: (home: Home) => void): void {
  const dir = mkdtempSync(join(tmpdir(), 'swapdeck-safety-'));
  const store = join(dir, '.claude-swap-backup', 'codex');
  const live = join(dir, '.codex', 'auth.json');
  try {
    fn({
      dir,
      store,
      live,
      opts: { platform: 'win32', homeDir: dir, env: {} },
      seed(accounts, liveAuth) {
        const map: Record<string, unknown> = {};
        for (const [slot, a] of Object.entries(accounts)) {
          map[slot] = { email: a.email, accountId: a.accountId, usageGeneration: `gen-${slot}` };
          writeJson(join(store, 'credentials', `account-${slot}.json`), a.auth);
        }
        writeJson(join(store, 'sequence.json'), { activeAccountNumber: 1, accounts: map });
        if (liveAuth) writeJson(live, liveAuth);
      },
      saved: (slot) => readJson(join(store, 'credentials', `account-${slot}.json`)),
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const payload = (number: number, email: string, auth: Record<string, unknown>, accountId = WORKSPACE): CodexExportPayload => ({
  activeAccountNumber: number,
  accounts: [{ number, email, accountId, auth }],
});

test('two Codex seats in one ChatGPT workspace never overwrite each other on import', () => {
  withHome((h) => {
    const a = codexAuth('a@team.dev', WORKSPACE, 'rt-a', '2026-12-20T00:00:00Z');
    const b = codexAuth('b@team.dev', WORKSPACE, 'rt-b', '2026-12-21T00:00:00Z');
    h.seed({ '1': { email: 'a@team.dev', accountId: WORKSPACE, auth: a } }, a);
    const res = importCodexAccounts(payload(1, 'b@team.dev', b), { ...h.opts, force: true, activate: true });
    assert.equal(res.imported, 1);
    assert.equal(res.activatedSlot, 2);
    assert.equal(h.saved(1).tokens.refresh_token, 'rt-a');
    assert.equal(h.saved(2).tokens.refresh_token, 'rt-b');
    assert.equal(readJson(h.live).tokens.refresh_token, 'rt-b');
  });
});

test('one email with seats in two workspaces keeps two Codex slots', () => {
  withHome((h) => {
    const one = codexAuth('a@x.dev', 'ws-1', 'rt-1', '2026-12-20T00:00:00Z');
    const two = codexAuth('a@x.dev', 'ws-2', 'rt-2', '2026-12-20T00:00:00Z');
    h.seed({ '1': { email: 'a@x.dev', accountId: 'ws-1', auth: one } }, one);
    importCodexAccounts(payload(1, 'a@x.dev', two, 'ws-2'), { ...h.opts, force: true, activate: false });
    assert.equal(h.saved(1).tokens.refresh_token, 'rt-1');
    assert.equal(h.saved(2).tokens.refresh_token, 'rt-2');
  });
});

test('exporting a Codex seat never picks up a workspace colleague live token', () => {
  withHome((h) => {
    const a = codexAuth('a@team.dev', WORKSPACE, 'rt-a', '2026-12-20T00:00:00Z');
    const b = codexAuth('b@team.dev', WORKSPACE, 'rt-b', '2026-12-21T00:00:00Z');
    h.seed(
      {
        '1': { email: 'a@team.dev', accountId: WORKSPACE, auth: a },
        '2': { email: 'b@team.dev', accountId: WORKSPACE, auth: b },
      },
      b,
    );
    const out = exportCodexAccounts({ ...h.opts, accountNumber: 1 });
    assert.equal((out?.accounts[0].auth.tokens as any).refresh_token, 'rt-a');
    assert.equal(clearLiveCodexAuthIfMoved([{ email: 'a@team.dev', accountId: WORKSPACE }], h.opts), false);
    assert.ok(existsSync(h.live));
  });
});

test('activating an imported Codex account first saves the outgoing rotated login', () => {
  withHome((h) => {
    const saved = codexAuth('a@x.dev', 'ws-1', 'rt-old', '2026-12-01T00:00:00Z');
    const rotated = codexAuth('a@x.dev', 'ws-1', 'rt-rotated', '2026-12-20T00:00:00Z');
    h.seed({ '1': { email: 'a@x.dev', accountId: 'ws-1', auth: saved } }, rotated);
    const b = codexAuth('b@x.dev', 'ws-2', 'rt-b', '2026-12-21T00:00:00Z');
    importCodexAccounts(payload(2, 'b@x.dev', b, 'ws-2'), { ...h.opts, force: true, activate: true });
    assert.equal(h.saved(1).tokens.refresh_token, 'rt-rotated');
    assert.equal(readJson(h.live).tokens.refresh_token, 'rt-b');
  });
});

test('activating an import keeps a signed-in Codex account that was never saved', () => {
  withHome((h) => {
    writeJson(h.live, codexAuth('me@x.dev', 'ws-9', 'rt-unsaved', '2026-12-20T00:00:00Z'));
    const b = codexAuth('b@x.dev', 'ws-2', 'rt-b', '2026-12-21T00:00:00Z');
    const res = importCodexAccounts(payload(1, 'b@x.dev', b, 'ws-2'), { ...h.opts, force: true, activate: true });
    assert.equal(h.saved(1).tokens.refresh_token, 'rt-unsaved');
    assert.equal(h.saved(2).tokens.refresh_token, 'rt-b');
    assert.ok(res.warnings.some((w) => w.includes('me@x.dev')));
  });
});

test('an older file never replaces a newer Codex login', () => {
  withHome((h) => {
    const current = codexAuth('a@x.dev', 'ws-1', 'rt-new', '2026-12-20T00:00:00Z');
    h.seed({ '1': { email: 'a@x.dev', accountId: 'ws-1', auth: current } }, current);
    const stale = codexAuth('a@x.dev', 'ws-1', 'rt-stale', '2026-11-01T00:00:00Z');
    const res = importCodexAccounts(payload(1, 'a@x.dev', stale, 'ws-1'), { ...h.opts, force: true, activate: true });
    assert.equal(h.saved(1).tokens.refresh_token, 'rt-new');
    assert.equal(readJson(h.live).tokens.refresh_token, 'rt-new');
    assert.equal(res.skipped, 1);
  });
});

test('applyCodexSignIn renews the right slot, refuses the wrong account and adds new ones quietly', () => {
  withHome((h) => {
    const a = codexAuth('a@x.dev', 'ws-1', 'rt-a', '2026-12-20T00:00:00Z');
    const b = codexAuth('b@x.dev', 'ws-2', 'rt-dead', '2026-12-20T00:00:00Z');
    h.seed({ '1': { email: 'a@x.dev', accountId: 'ws-1', auth: a }, '2': { email: 'b@x.dev', accountId: 'ws-2', auth: b } }, a);

    const wrong = codexAuth('c@x.dev', 'ws-3', 'rt-c', '2026-12-22T00:00:00Z');
    assert.throws(() => applyCodexSignIn(wrong, { ...h.opts, expectedNumber: 2 }), /c@x\.dev.*b@x\.dev/);
    assert.equal(h.saved(2).tokens.refresh_token, 'rt-dead');

    const inactive = applyCodexSignIn(codexAuth('b@x.dev', 'ws-2', 'rt-b2', '2026-12-22T00:00:00Z'), { ...h.opts, expectedNumber: 2 });
    assert.deepEqual([inactive.number, inactive.activated], [2, false]);
    assert.equal(h.saved(2).tokens.refresh_token, 'rt-b2');
    assert.equal(readJson(h.live).tokens.refresh_token, 'rt-a');

    const active = applyCodexSignIn(codexAuth('a@x.dev', 'ws-1', 'rt-a2', '2026-12-22T00:00:00Z'), { ...h.opts, expectedNumber: 1 });
    assert.deepEqual([active.number, active.activated], [1, true]);
    assert.equal(readJson(h.live).tokens.refresh_token, 'rt-a2');

    const added = applyCodexSignIn(wrong, h.opts);
    assert.deepEqual([added.number, added.activated], [3, false]);
    assert.equal(readJson(h.live).tokens.refresh_token, 'rt-a2');
  });
});

test('dropStaleClaudeAccounts keeps a newer local Claude login', () => {
  withHome((h) => {
    writeJson(join(h.dir, '.claude.json'), { oauthAccount: { emailAddress: 'c@x.dev', organizationUuid: 'org-1' } });
    writeJson(join(h.dir, '.claude', '.credentials.json'), { claudeAiOauth: { expiresAt: 2_000, refreshToken: 'rt-live' } });
    const account = (email: string, expiresAt: number) => ({
      number: 1,
      email,
      organizationUuid: 'org-1',
      credentials: { claudeAiOauth: { expiresAt, refreshToken: 'rt-file' } },
      config: {},
    });
    const envelope: ClaudeExportEnvelope = { version: 1, accounts: [account('c@x.dev', 1_000), account('d@x.dev', 1_000)] };
    const res = dropStaleClaudeAccounts(envelope, h.opts);
    assert.deepEqual(res.envelope.accounts.map((a) => a.email), ['d@x.dev']);
    assert.deepEqual(res.kept, ['c@x.dev']);
    const fresh = dropStaleClaudeAccounts({ version: 1, accounts: [account('c@x.dev', 3_000)] }, h.opts);
    assert.equal(fresh.envelope.accounts.length, 1);
  });
});

test('an older copy in a file never replaces a signed-in Codex login that was not saved', () => {
  withHome((h) => {
    writeJson(h.live, codexAuth('a@x.dev', 'ws-1', 'rt-live', '2026-12-20T00:00:00Z'));
    const stale = codexAuth('a@x.dev', 'ws-1', 'rt-stale', '2026-11-01T00:00:00Z');
    importCodexAccounts(payload(1, 'a@x.dev', stale, 'ws-1'), { ...h.opts, force: true, activate: true });
    assert.equal(readJson(h.live).tokens.refresh_token, 'rt-live');
    assert.equal(h.saved(1).tokens.refresh_token, 'rt-live');
  });
});

test('a mislabelled Codex entry is stored under the account its token belongs to', () => {
  withHome((h) => {
    const a = codexAuth('a@x.dev', 'ws-1', 'rt-a', '2026-12-20T00:00:00Z');
    h.seed({ '1': { email: 'a@x.dev', accountId: 'ws-1', auth: a } }, a);
    const b = codexAuth('b@x.dev', 'ws-2', 'rt-b', '2026-12-21T00:00:00Z');
    importCodexAccounts(payload(1, 'a@x.dev', b, 'ws-1'), { ...h.opts, force: true });
    assert.equal(h.saved(1).tokens.refresh_token, 'rt-a');
    assert.equal(readJson(join(h.store, 'sequence.json')).accounts['2'].email, 'b@x.dev');
  });
});

test('moving accounts never clears a live login that only shares parts of their identity', () => {
  withHome((h) => {
    writeJson(h.live, codexAuth('a@x.dev', 'ws-2', 'rt', '2026-12-20T00:00:00Z'));
    const moved = [{ email: 'a@x.dev', accountId: 'ws-1' }, { email: 'b@x.dev', accountId: 'ws-2' }];
    assert.equal(clearLiveCodexAuthIfMoved(moved, h.opts), false);
    assert.ok(existsSync(h.live));
  });
});

test('WSL import follows the same Codex login safety rules', (t) => {
  const python = findPython();
  if (!python) {
    t.skip('python not installed');
    return;
  }
  withHome((h) => {
    const store = join(h.dir, 'data', 'claude-swap', 'codex');
    const slot = (n: number) => readJson(join(store, 'credentials', `account-${n}.json`)).tokens.refresh_token;
    writeJson(join(store, 'sequence.json'), { activeAccountNumber: 1, accounts: { '1': { email: 'a@team.dev', accountId: WORKSPACE } } });
    writeJson(join(store, 'credentials', 'account-1.json'), codexAuth('a@team.dev', WORKSPACE, 'rt-old', '2026-12-01T00:00:00Z'));
    writeJson(h.live, codexAuth('a@team.dev', WORKSPACE, 'rt-rotated', '2026-12-20T00:00:00Z'));
    const run = (codex: CodexExportPayload) =>
      JSON.parse(
        execFileSync(python, ['-c', WSL_IMPORT_PYTHON_SCRIPT], {
          input: JSON.stringify({ bundle: { providers: { codex } }, force: true, activate: true }),
          encoding: 'utf8',
          env: { ...process.env, HOME: h.dir, USERPROFILE: h.dir, XDG_DATA_HOME: join(h.dir, 'data'), CODEX_HOME: join(h.dir, '.codex'), PATH: '' },
        }),
      );
    const b = run(payload(1, 'b@team.dev', codexAuth('b@team.dev', WORKSPACE, 'rt-b', '2026-12-21T00:00:00Z')));
    assert.equal(b.ok, true);
    assert.equal(b.codex.activatedSlot, 2);
    assert.deepEqual([slot(1), slot(2)], ['rt-rotated', 'rt-b']);
    run(payload(1, 'a@team.dev', codexAuth('a@team.dev', WORKSPACE, 'rt-stale', '2026-11-01T00:00:00Z')));
    assert.equal(slot(1), 'rt-rotated');
    assert.equal(readJson(h.live).tokens.refresh_token, 'rt-rotated');
  });
});

test('WSL import without ccswap saves the Claude login in use and keeps newer ones', (t) => {
  const python = findPython();
  if (!python) {
    t.skip('python not installed');
    return;
  }
  withHome((h) => {
    const cred = (refreshToken: string, expiresAt: number) => ({ claudeAiOauth: { refreshToken, expiresAt } });
    const live = join(h.dir, '.claude', '.credentials.json');
    writeJson(live, cred('rt-live', 2_000));
    writeJson(join(h.dir, '.claude.json'), { oauthAccount: { emailAddress: 'a@x.dev', organizationUuid: 'org' } });
    const root = join(h.dir, 'data', 'claude-swap');
    const saved = (slot: number, email: string) =>
      JSON.parse(Buffer.from(readFileSync(join(root, 'credentials', `.creds-${slot}-${email}.enc`), 'utf8'), 'base64').toString('utf8')).claudeAiOauth.refreshToken;
    const run = (email: string, credentials: unknown) => {
      const accounts = [{ number: 1, email, organizationUuid: 'org', credentials, config: { oauthAccount: { emailAddress: email, organizationUuid: 'org' } } }];
      const out = execFileSync(python, ['-c', WSL_IMPORT_PYTHON_SCRIPT], {
        input: JSON.stringify({ bundle: { providers: { claude: { version: 1, activeAccountNumber: 1, accounts } } }, force: true, activate: true }),
        encoding: 'utf8',
        env: { ...process.env, HOME: h.dir, USERPROFILE: h.dir, XDG_DATA_HOME: join(h.dir, 'data'), PATH: '', CLAUDE_CONFIG_DIR: '' },
      });
      assert.equal(JSON.parse(out).ok, true, out);
    };
    run('a@x.dev', cred('rt-stale', 1_000));
    assert.equal(readJson(live).claudeAiOauth.refreshToken, 'rt-live');
    run('b@x.dev', cred('rt-b', 3_000));
    assert.equal(readJson(live).claudeAiOauth.refreshToken, 'rt-b');
    assert.deepEqual([saved(1, 'a@x.dev'), saved(2, 'b@x.dev')], ['rt-live', 'rt-b']);
  });
});

test('stopping Auto-Switch waits for a login renewal in progress', { skip: process.platform !== 'win32' }, async (t) => {
  const python = findPython();
  if (!python) {
    t.skip('python not installed');
    return;
  }
  const dir = mkdtempSync(join(tmpdir(), 'swapdeck-lock-'));
  const lock = join(dir, '.claude-swap-backup', '.lock');
  mkdirSync(dirname(lock), { recursive: true });
  const holder = spawn(python, [
    '-c',
    "import msvcrt,sys,time\nf=open(sys.argv[1],'w');msvcrt.locking(f.fileno(),msvcrt.LK_NBLCK,1);print('held',flush=True);time.sleep(0.6);msvcrt.locking(f.fileno(),msvcrt.LK_UNLCK,1)",
    lock,
  ]);
  try {
    await new Promise((resolve) => holder.stdout.once('data', resolve));
    const start = Date.now();
    await waitForLoginRenewal({ platform: 'win32', homeDir: dir, env: {} });
    assert.ok(Date.now() - start >= 400, 'must wait while ccswap holds its lock');
  } finally {
    await new Promise((resolve) => (holder.exitCode === null ? holder.once('exit', resolve) : resolve(null)));
    rmSync(dir, { recursive: true, force: true });
  }
});
