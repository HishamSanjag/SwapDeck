import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { AgyAccounts, AgySignIn, LinuxAgyVault, WindowsCredentialVault, linuxAgyUsesFile, parseAgyLogin } from '../src/core/agyLogin.ts';
import type { CredentialVault } from '../src/core/agyLogin.ts';
import { NodeCliRunner } from '../src/core/cliRunner.ts';

const login = (email: string, refresh = `rt-${email}`) =>
  JSON.stringify({ auth_method: 'consumer', id_token_email: email, token: { access_token: 'at', refresh_token: refresh } });

class MemoryVault implements CredentialVault {
  entries = new Map<string, string>();
  async read(target: string): Promise<string | null> {
    return this.entries.get(target) ?? null;
  }
  async write(target: string, _user: string, secret: string): Promise<void> {
    this.entries.set(target, secret);
  }
}

test('Antigravity on Windows saves, switches and re-saves the outgoing login', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'swapdeck-agy-'));
  try {
    const vault = new MemoryVault();
    const target = 'gemini:antigravity';
    const agy = new AgyAccounts(vault, { platform: 'win32', homeDir: dir, env: {} });
    const saved = (n: number) => JSON.parse(readFileSync(join(dir, '.claude-swap-backup', 'agy', `account-${n}.json`), 'utf8'));

    await assert.rejects(agy.addCurrent(), /not signed in/);
    vault.entries.set(target, login('a@gmail.com'));
    assert.equal((await agy.addCurrent()).number, 1);
    assert.equal(await agy.activeNumber(), 1);

    // A browser sign-in to a second account leaves the live one alone.
    const added = await agy.applySignIn(parseAgyLogin(login('b@gmail.com')));
    assert.deepEqual([added.number, added.activated], [2, false]);
    assert.equal(await agy.activeNumber(), 1);

    vault.entries.set(target, login('a@gmail.com', 'rt-refreshed'));
    assert.equal((await agy.switchTo(2)).switched, true);
    assert.equal(await agy.activeNumber(), 2);
    assert.equal(saved(1).token.refresh_token, 'rt-refreshed');
    assert.equal((await agy.switchTo(2)).switched, false);

    await assert.rejects(agy.applySignIn(parseAgyLogin(login('c@gmail.com')), 1), /not a@gmail\.com/);

    // A company login cannot be saved, so it must never be replaced.
    const company = JSON.stringify({ auth_method: 'wif', id_token_email: 'x@corp.com', token: {} });
    vault.entries.set(target, company);
    await assert.rejects(agy.switchTo(1), /personal Google/);
    assert.equal(vault.entries.get(target), company);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a sign-in finishing during a switch cannot undo it', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'swapdeck-agy-'));
  try {
    const vault = new MemoryVault();
    const slow = vault.write.bind(vault);
    vault.write = async (...args) => {
      await new Promise((resolve) => setTimeout(resolve, 20));
      return slow(...args);
    };
    vault.entries.set('gemini:antigravity', login('a@gmail.com'));
    const agy = new AgyAccounts(vault, { platform: 'win32', homeDir: dir, env: {} });
    await agy.addCurrent();
    await agy.applySignIn(parseAgyLogin(login('b@gmail.com')));
    await Promise.all([agy.applySignIn(parseAgyLogin(login('a@gmail.com', 'rt-new')), 1), agy.switchTo(2)]);
    assert.equal(await agy.activeNumber(), 2);
    const saved = JSON.parse(readFileSync(join(dir, '.claude-swap-backup', 'agy', 'account-1.json'), 'utf8'));
    assert.equal(saved.token.refresh_token, 'rt-new');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('Antigravity follows the CLI marker file and keeps the desktop app on the same account', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'swapdeck-agy-'));
  try {
    const vault = new MemoryVault();
    const emailIn = (target: string) => JSON.parse(vault.entries.get(target) ?? '{}').id_token_email;
    vault.entries.set('gemini:antigravity', login('legacy@gmail.com'));
    vault.entries.set('gemini:antigravity-unified', login('unified@gmail.com'));
    const agy = new AgyAccounts(vault, { platform: 'win32', homeDir: dir, env: {} });
    assert.equal((await agy.addCurrent()).email, 'legacy@gmail.com', 'without the marker agy ignores the unified entry');

    mkdirSync(join(dir, '.gemini'));
    writeFileSync(join(dir, '.gemini', 'antigravity-unified-session'), '');
    assert.equal((await agy.addCurrent()).email, 'unified@gmail.com');
    await agy.applySignIn(parseAgyLogin(login('new@gmail.com')));
    await agy.switchTo(3);
    assert.equal(emailIn('gemini:antigravity'), 'new@gmail.com');
    assert.equal(emailIn('gemini:antigravity-unified'), 'new@gmail.com');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('WindowsCredentialVault round-trips through the real Credential Manager', { skip: process.platform !== 'win32' }, async () => {
  const target = `swapdeck-test:${process.pid}`;
  const vault = new WindowsCredentialVault(new NodeCliRunner());
  try {
    assert.equal(await vault.read(target), null);
    const secret = login('ünï@example.com');
    await vault.write(target, 'swapdeck-test', secret);
    assert.equal(await vault.read(target), secret);
  } finally {
    execFileSync('cmdkey', [`/delete:${target}`], { stdio: 'ignore' });
  }
});

test('Linux switches Antigravity through its private file', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'swapdeck-agy-'));
  try {
    const token = join(dir, '.gemini', 'antigravity-cli', 'antigravity-oauth-token');
    mkdirSync(join(dir, '.gemini', 'antigravity-cli'), { recursive: true });
    writeFileSync(token, login('a@gmail.com'));
    const vault = new LinuxAgyVault(new NodeCliRunner(), dir, true);
    const agy = new AgyAccounts(vault, { platform: 'linux', homeDir: dir, env: {} });
    await agy.addCurrent();
    await agy.applySignIn(parseAgyLogin(login('b@gmail.com')));
    await agy.switchTo(2);
    assert.equal(JSON.parse(readFileSync(token, 'utf8')).id_token_email, 'b@gmail.com');
    assert.equal(await agy.activeNumber(), 2);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('Linux keyring access keeps the login out of the command line and explains failures', async () => {
  const entries = new Map<string, string>();
  const argv: string[] = [];
  let failure: { errorCode?: string; stderr: string } | null = null;
  const vault = new LinuxAgyVault(
    {
      async run(_bin, args, options) {
        argv.push(args.join(' '));
        const base = { exitCode: 0, stdout: '', stderr: '', timedOut: false };
        if (failure) return { ...base, exitCode: 1, ...failure };
        const user = args.at(-1) ?? '';
        if (args[0] === 'store') entries.set(user, options?.stdinText ?? '');
        else if (!entries.has(user)) return { ...base, exitCode: 1 };
        return { ...base, stdout: args[0] === 'lookup' ? (entries.get(user) ?? '') : '' };
      },
    },
    '/home/x',
    false,
  );
  assert.equal(await vault.read('gemini:antigravity'), null);
  await vault.write('gemini:antigravity', 'antigravity', login('a@gmail.com'));
  assert.equal(await vault.read('gemini:antigravity'), login('a@gmail.com'));
  assert.equal(await vault.read('gemini:antigravity-unified'), null);
  assert.equal(argv.join('\n').includes('rt-a@gmail.com'), false);
  failure = { errorCode: 'ENOENT', stderr: '' };
  await assert.rejects(vault.read('gemini:antigravity'), /Install secret-tool/);
  failure = { stderr: 'Cannot autolaunch D-Bus' };
  await assert.rejects(vault.read('gemini:antigravity'), /keyring could not be reached/);
});

test('linuxAgyUsesFile follows the CLI: file in WSL, SSH and containers, keyring on a desktop', () => {
  const bus = (path: string) => path === '/run/user/1000/bus';
  assert.equal(linuxAgyUsesFile({}, bus, 1000), false);
  assert.equal(linuxAgyUsesFile({ WSL_DISTRO_NAME: 'Ubuntu' }, bus, 1000), true);
  assert.equal(linuxAgyUsesFile({ SSH_CONNECTION: 'x' }, bus, 1000), true);
  assert.equal(linuxAgyUsesFile({}, (path) => bus(path) || path === '/.dockerenv', 1000), true);
  assert.equal(linuxAgyUsesFile({}, () => false, 1000), true);
});

test('an Antigravity sign-in reads only the new login and restores earlier files', () => {
  const dir = mkdtempSync(join(tmpdir(), 'swapdeck-agy-'));
  try {
    const file = join(dir, '.gemini', 'antigravity-cli', 'antigravity-oauth-token');
    mkdirSync(join(dir, '.gemini', 'antigravity-cli'), { recursive: true });
    writeFileSync(file, login('leftover@gmail.com'));
    const flow = new AgySignIn(dir, false);
    assert.equal(flow.result(), null, 'a leftover file is not a new sign-in');
    writeFileSync(`${file}-unified`, login('new@gmail.com'));
    assert.equal(flow.result()?.email, 'new@gmail.com');
    flow.close();
    assert.equal(existsSync(`${file}-unified`), false);
    assert.equal(readFileSync(file, 'utf8'), login('leftover@gmail.com'));

    // Where that file is the login in use, a separate home is the only safe place.
    const isolated = new AgySignIn(dir, true);
    assert.ok(isolated.env.HOME && isolated.env.HOME !== dir);
    assert.equal(readFileSync(file, 'utf8'), login('leftover@gmail.com'));
    isolated.close();
    assert.equal(existsSync(isolated.env.HOME), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
