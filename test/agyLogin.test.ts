import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { AgyWindowsAccounts, WindowsCredentialVault, parseAgyLogin } from '../src/core/agyLogin.ts';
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
    const agy = new AgyWindowsAccounts(vault, { platform: 'win32', homeDir: dir, env: {} });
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

test('the unified Antigravity entry wins when both exist', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'swapdeck-agy-'));
  try {
    const vault = new MemoryVault();
    vault.entries.set('gemini:antigravity', login('old@gmail.com'));
    vault.entries.set('gemini:antigravity-unified', login('new@gmail.com'));
    const agy = new AgyWindowsAccounts(vault, { platform: 'win32', homeDir: dir, env: {} });
    assert.equal((await agy.addCurrent()).email, 'new@gmail.com');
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
