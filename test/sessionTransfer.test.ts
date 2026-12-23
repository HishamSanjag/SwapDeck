import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  clearLiveClaudeCredentialsIfMoved,
  clearLiveCodexAuthIfMoved,
  decryptSessionBundle,
  encryptSessionBundle,
  ensureClaudeOnboardingComplete,
  ensureCodexFileStoreConfig,
  exportAgyAccounts,
  exportCodexAccounts,
  importAgyAccounts,
  importCodexAccounts,
  isEncryptedBundleObject,
  normalizeImportedBundle,
  summarizeSessionBundle,
} from '../src/core/sessionTransfer.ts';
import type { SessionBundle } from '../src/core/sessionTransfer.ts';
import { WSL_IMPORT_PYTHON_SCRIPT, parseWslDistroList } from '../src/core/wslTransfer.ts';

function fakeJwt(payload: Record<string, unknown>): string {
  const b64 = (obj: Record<string, unknown>) =>
    Buffer.from(JSON.stringify(obj), 'utf8').toString('base64url');
  return `${b64({ alg: 'none', typ: 'JWT' })}.${b64(payload)}.sig`;
}

function findPython(): string | null {
  for (const cmd of ['python3', 'python']) {
    try {
      const exe = execFileSync(
        cmd,
        ['-c', 'import sys; print(sys.executable)'],
        { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] },
      ).trim();
      if (exe) return exe;
    } catch {
      continue;
    }
  }
  return null;
}

test('encryptSessionBundle and decryptSessionBundle round-trip and reject wrong passphrase or tampering', () => {
  const bundle: SessionBundle = {
    format: 'swapdeck-session-bundle',
    version: 1,
    exportedAt: '2026-12-22T00:00:00Z',
    exportedFrom: 'windows',
    providers: {
      claude: {
        version: 1,
        activeAccountNumber: 1,
        accounts: [
          {
            number: 1,
            email: 'dev@example.com',
            credentials: { claudeAiOauth: { accessToken: 'sk-ant-oat01-1234', refreshToken: 'rt-1234' } },
            config: { oauthAccount: { emailAddress: 'dev@example.com' } },
          },
        ],
      },
    },
  };

  const encrypted = encryptSessionBundle(bundle, 'correct horse battery');
  assert.equal(isEncryptedBundleObject(encrypted), true);
  assert.equal(JSON.stringify(encrypted).includes('rt-1234'), false);

  const decrypted = decryptSessionBundle(encrypted, 'correct horse battery');
  assert.deepEqual(decrypted.providers.claude?.accounts[0]?.email, 'dev@example.com');
  assert.throws(() => decryptSessionBundle(encrypted, 'wrong password'), /Wrong password/i);

  const tampered = {
    ...encrypted,
    ciphertext: Buffer.from('tampered-data').toString('base64'),
  };
  assert.throws(() => decryptSessionBundle(tampered, 'correct horse battery'), /Wrong password/i);
});

test('normalizeImportedBundle accepts SwapDeck v1 bundle and native ccswap export JSON', () => {
  const native = {
    version: 1,
    exportedAt: '2026-12-22T00:00:00Z',
    exportedFrom: 'linux',
    activeAccountNumber: 2,
    accounts: [
      {
        number: 2,
        email: 'a@example.com',
        credentials: { claudeAiOauth: { accessToken: 'a', refreshToken: 'r' } },
        config: { oauthAccount: { emailAddress: 'a@example.com' } },
      },
    ],
  };
  const normalized = normalizeImportedBundle(native);
  assert.equal(normalized.format, 'swapdeck-session-bundle');
  assert.equal(normalized.providers.claude?.accounts[0]?.number, 2);

  const summary = summarizeSessionBundle(normalized);
  assert.equal(summary.totalAccounts, 1);
  assert.deepEqual(summary.claude.emails, ['a@example.com']);

  assert.throws(() => normalizeImportedBundle({ version: 2, accounts: [] }), /Could not read this file|Unrecognized/i);
});

test('Codex export prefers fresher live auth.json and import prepends cli_auth_credentials_store before TOML sections', () => {
  const srcHome = mkdtempSync(join(tmpdir(), 'swapdeck-codex-src-'));
  const dstHome = mkdtempSync(join(tmpdir(), 'swapdeck-codex-dst-'));
  try {
    const idToken = fakeJwt({
      email: 'codex@example.com',
      'https://api.openai.com/auth': { chatgpt_account_id: 'acct-99', chatgpt_plan_type: 'pro' },
    });

    const codexBackup = join(srcHome, '.claude-swap-backup', 'codex');
    mkdirSync(join(codexBackup, 'credentials'), { recursive: true });
    writeFileSync(
      join(codexBackup, 'sequence.json'),
      JSON.stringify({
        activeAccountNumber: 1,
        accounts: { '1': { email: 'codex@example.com', accountId: 'acct-99', planType: 'pro' } },
      }),
    );
    writeFileSync(
      join(codexBackup, 'credentials', 'account-1.json'),
      JSON.stringify({
        last_refresh: '2026-12-20T00:00:00Z',
        tokens: { id_token: idToken, access_token: 'old-a', refresh_token: 'old-r', account_id: 'acct-99' },
      }),
    );

    const srcCodexHome = join(srcHome, '.codex');
    mkdirSync(srcCodexHome, { recursive: true });
    writeFileSync(
      join(srcCodexHome, 'auth.json'),
      JSON.stringify({
        last_refresh: '2026-12-22T01:00:00Z',
        tokens: { id_token: idToken, access_token: 'new-a', refresh_token: 'new-r', account_id: 'acct-99' },
      }),
    );

    const exported = exportCodexAccounts({ platform: 'win32', homeDir: srcHome, env: {} });
    assert.ok(exported);
    assert.equal(exported.accounts[0]?.auth.tokens && (exported.accounts[0].auth.tokens as Record<string, unknown>).refresh_token, 'new-r');

    // Destination already has a TOML section header at top!
    const dstCodexHome = join(dstHome, '.codex');
    mkdirSync(dstCodexHome, { recursive: true });
    writeFileSync(
      join(dstCodexHome, 'config.toml'),
      '[mcp_servers.demo]\ncommand = "node"\n',
      'utf8',
    );

    const res = importCodexAccounts(exported, {
      platform: 'linux',
      homeDir: dstHome,
      env: {},
      force: true,
      activate: true,
    });
    assert.equal(res.imported, 1);
    assert.equal(res.activatedSlot, 1);

    const cfg = readFileSync(join(dstCodexHome, 'config.toml'), 'utf8');
    assert.ok(
      cfg.indexOf('cli_auth_credentials_store = "file"') < cfg.indexOf('[mcp_servers.demo]'),
      `Expected cli_auth_credentials_store before [mcp_servers.demo], got:\n${cfg}`,
    );

    const liveAuth = JSON.parse(readFileSync(join(dstCodexHome, 'auth.json'), 'utf8'));
    assert.equal(liveAuth.tokens.refresh_token, 'new-r');

    // Keyring warning path
    writeFileSync(join(dstCodexHome, 'config.toml'), 'cli_auth_credentials_store = "keyring"\n', 'utf8');
    const warnCheck = ensureCodexFileStoreConfig(dstCodexHome, 'linux');
    assert.equal(warnCheck.updated, false);
    assert.match(warnCheck.warning ?? '', /keyring/i);
  } finally {
    rmSync(srcHome, { recursive: true, force: true });
    rmSync(dstHome, { recursive: true, force: true });
  }
});

test('Agy export/import round-trip and ensureClaudeOnboardingComplete preserves existing keys', () => {
  const srcHome = mkdtempSync(join(tmpdir(), 'swapdeck-agy-src-'));
  const dstHome = mkdtempSync(join(tmpdir(), 'swapdeck-agy-dst-'));
  try {
    const agyDir = join(srcHome, '.claude-swap-backup', 'agy');
    mkdirSync(agyDir, { recursive: true });
    writeFileSync(
      join(agyDir, 'accounts.json'),
      JSON.stringify({
        version: 1,
        accounts: { '1': { email: 'me@gmail.com', authMethod: 'consumer' } },
      }),
    );
    writeFileSync(
      join(agyDir, 'account-1.json'),
      JSON.stringify({
        auth_method: 'consumer',
        id_token_email: 'me@gmail.com',
        token: { access_token: 'agy-a', refresh_token: 'agy-r' },
      }),
    );

    const exported = exportAgyAccounts({ platform: 'win32', homeDir: srcHome, env: {} });
    assert.ok(exported);
    const imp = importAgyAccounts(exported, { platform: 'linux', homeDir: dstHome, env: {}, force: true });
    assert.equal(imp.imported, 1);

    const dstRoster = JSON.parse(readFileSync(join(dstHome, '.local', 'share', 'claude-swap', 'agy', 'accounts.json'), 'utf8'));
    assert.equal(dstRoster.accounts['1'].email, 'me@gmail.com');

    // Claude onboarding helper sets flag only when absent.
    const claudeCfg = join(dstHome, '.claude.json');
    writeFileSync(claudeCfg, JSON.stringify({ theme: 'dark' }), 'utf8');
    assert.equal(ensureClaudeOnboardingComplete({ platform: 'linux', homeDir: dstHome, env: {} }), true);
    const after = JSON.parse(readFileSync(claudeCfg, 'utf8'));
    assert.equal(after.theme, 'dark');
    assert.equal(after.hasCompletedOnboarding, true);
    assert.equal(ensureClaudeOnboardingComplete({ platform: 'linux', homeDir: dstHome, env: {} }), false);
  } finally {
    rmSync(srcHome, { recursive: true, force: true });
    rmSync(dstHome, { recursive: true, force: true });
  }
});

test('parseWslDistroList decodes UTF-16LE and UTF-8 and filters docker-desktop distros', () => {
  const utf16 = Buffer.from('Ubuntu-DevOps\r\nUbuntu-Work\r\ndocker-desktop\r\ndocker-desktop-data\r\nUbuntu\r\n', 'utf16le');
  assert.deepEqual(parseWslDistroList(utf16), ['Ubuntu-DevOps', 'Ubuntu-Work', 'Ubuntu']);

  const utf8 = Buffer.from('\uFEFFUbuntu-24.04\nDebian\ndocker-desktop\n', 'utf8');
  assert.deepEqual(parseWslDistroList(utf8), ['Ubuntu-24.04', 'Debian']);
});

test('WSL_IMPORT_PYTHON_SCRIPT imports Claude, Codex, and Agy without leaking tokens to stdout', (t) => {
  const python = findPython();
  if (!python) {
    t.skip('python3/python not installed in test environment');
    return;
  }
  const fakeHome = mkdtempSync(join(tmpdir(), 'swapdeck-wsl-py-'));
  try {
    const bundle: SessionBundle = {
      format: 'swapdeck-session-bundle',
      version: 1,
      exportedAt: '2026-12-22T00:00:00Z',
      exportedFrom: 'windows',
      providers: {
        claude: {
          version: 1,
          activeAccountNumber: 1,
          accounts: [
            {
              number: 1,
              email: 'c@example.com',
              organizationUuid: 'org-1',
              credentials: { claudeAiOauth: { accessToken: 'sk-ant-oat01-supersecret', refreshToken: 'rt-secret-claude' } },
              config: { oauthAccount: { emailAddress: 'c@example.com' } },
            },
          ],
        },
        codex: {
          activeAccountNumber: 1,
          accounts: [
            {
              number: 1,
              email: 'x@example.com',
              accountId: 'acc-x',
              auth: { tokens: { access_token: 'codex-a-secret', refresh_token: 'codex-r-secret', account_id: 'acc-x' } },
            },
          ],
        },
        agy: {
          activeAccountNumber: 1,
          accounts: [
            {
              number: 1,
              email: 'g@gmail.com',
              authMethod: 'consumer',
              credential: {
                auth_method: 'consumer',
                id_token_email: 'g@gmail.com',
                token: { access_token: 'agy-a-secret', refresh_token: 'agy-r-secret' },
              },
            },
          ],
        },
      },
    };

    const stdout = execFileSync(python, ['-c', WSL_IMPORT_PYTHON_SCRIPT], {
      input: JSON.stringify({ bundle, force: true, activate: true }),
      encoding: 'utf8',
      env: {
        ...process.env,
        HOME: fakeHome,
        USERPROFILE: fakeHome,
        XDG_DATA_HOME: join(fakeHome, '.local', 'share'),
        CODEX_HOME: join(fakeHome, '.codex'),
        PATH: '',
      },
    });

    assert.equal(stdout.includes('rt-secret-claude'), false);
    assert.equal(stdout.includes('codex-r-secret'), false);
    assert.equal(stdout.includes('agy-r-secret'), false);

    const res = JSON.parse(stdout);
    assert.equal(res.ok, true);
    assert.equal(res.claude.imported, 1);
    assert.equal(res.codex.imported, 1);
    assert.equal(res.codex.activatedSlot, 1);
    assert.equal(res.agy.imported, 1);

    const liveClaude = JSON.parse(readFileSync(join(fakeHome, '.claude', '.credentials.json'), 'utf8'));
    assert.equal(liveClaude.claudeAiOauth.refreshToken, 'rt-secret-claude');
    const claudeCfg = JSON.parse(readFileSync(join(fakeHome, '.claude.json'), 'utf8'));
    assert.equal(claudeCfg.hasCompletedOnboarding, true);
    const liveCodex = JSON.parse(readFileSync(join(fakeHome, '.codex', 'auth.json'), 'utf8'));
    assert.equal(liveCodex.tokens.refresh_token, 'codex-r-secret');
    assert.match(readFileSync(join(fakeHome, '.codex', 'config.toml'), 'utf8'), /^cli_auth_credentials_store = "file"/);
  } finally {
    rmSync(fakeHome, { recursive: true, force: true });
  }
});

test('clearLiveClaudeCredentialsIfMoved and clearLiveCodexAuthIfMoved only clear matching moved logins', () => {
  const home = mkdtempSync(join(tmpdir(), 'swapdeck-clear-live-'));
  try {
    const claudeDir = join(home, '.claude');
    const codexDir = join(home, '.codex');
    mkdirSync(claudeDir, { recursive: true });
    mkdirSync(codexDir, { recursive: true });

    const claudeCfgPath = join(home, '.claude.json');
    const claudeCredPath = join(claudeDir, '.credentials.json');
    writeFileSync(
      claudeCfgPath,
      JSON.stringify({
        theme: 'dark',
        projects: { '/work': {} },
        oauthAccount: { emailAddress: 'moved@example.com' },
      }),
      'utf8',
    );
    writeFileSync(claudeCredPath, JSON.stringify({ claudeAiOauth: { refreshToken: 'rt' } }), 'utf8');

    // Non-matching email must leave live credentials untouched.
    assert.equal(
      clearLiveClaudeCredentialsIfMoved([{ email: 'other@example.com' }], { platform: 'linux', homeDir: home, env: {} }),
      false,
    );
    assert.ok(readFileSync(claudeCredPath, 'utf8').includes('rt'));

    // Matching email clears oauthAccount (preserving theme/projects) and unlinks .credentials.json.
    assert.equal(
      clearLiveClaudeCredentialsIfMoved([{ email: 'MOVED@example.com' }], { platform: 'linux', homeDir: home, env: {} }),
      true,
    );
    const updatedCfg = JSON.parse(readFileSync(claudeCfgPath, 'utf8'));
    assert.equal(updatedCfg.theme, 'dark');
    assert.deepEqual(updatedCfg.projects, { '/work': {} });
    assert.equal('oauthAccount' in updatedCfg, false);
    assert.throws(() => readFileSync(claudeCredPath, 'utf8'));

    // Codex live auth clearing
    const codexAuthPath = join(codexDir, 'auth.json');
    const idToken = fakeJwt({
      email: 'codex-moved@example.com',
      'https://api.openai.com/auth': { chatgpt_account_id: 'acct-777' },
    });
    writeFileSync(
      codexAuthPath,
      JSON.stringify({ tokens: { id_token: idToken, account_id: 'acct-777', refresh_token: 'rt-c' } }),
      'utf8',
    );
    assert.equal(
      clearLiveCodexAuthIfMoved([{ email: 'other@example.com', accountId: 'acct-000' }], { platform: 'linux', homeDir: home, env: {} }),
      false,
    );
    assert.equal(
      clearLiveCodexAuthIfMoved([{ accountId: 'acct-777' }], { platform: 'linux', homeDir: home, env: {} }),
      true,
    );
    assert.throws(() => readFileSync(codexAuthPath, 'utf8'));
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});
