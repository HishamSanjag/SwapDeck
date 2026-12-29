import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { leaveOut, sharedSignIns, signInProfile, useSeparateSignIn } from '../src/core/separateSignIn.ts';
import type { SessionBundle } from '../src/core/sessionTransfer.ts';

const jwt = (payload: object): string => `x.${Buffer.from(JSON.stringify(payload)).toString('base64url')}.x`;
const codexAuth = (email: string, workspace: string, refresh: string) => ({
  tokens: { id_token: jwt({ email }), access_token: 'a', refresh_token: refresh, account_id: workspace },
});
const claudeLogin = (refresh: string) => ({ claudeAiOauth: { accessToken: 'a', refreshToken: refresh, expiresAt: 1 } });

function bundle(): SessionBundle {
  return {
    format: 'swapdeck-session-bundle',
    version: 1,
    exportedAt: '',
    exportedFrom: '',
    providers: {
      claude: {
        version: 1,
        accounts: [
          { number: 1, email: 'A@x.dev', organizationUuid: 'org-a', credentials: { ...claudeLogin('old'), other: 1 }, config: {} },
          { number: 2, email: 'text@x.dev', credentials: JSON.stringify(claudeLogin('old-text')), config: {} },
          { number: 3, email: 'token@x.dev', credentials: { claudeAiOauth: { accessToken: 'long-lived' } }, config: {} },
          { number: 4, email: 'key@x.dev', kind: 'api_key', credentials: 'sk-ant-api03-x', config: {} },
        ],
      },
      codex: {
        activeAccountNumber: 1,
        accounts: [
          { number: 1, email: 'c@x.dev', accountId: 'w1', auth: codexAuth('c@x.dev', 'w1', 'old') },
          { number: 2, email: 'k', auth: { OPENAI_API_KEY: 'sk-x' } },
        ],
      },
      agy: { accounts: [{ number: 1, email: 'g@gmail.com', authMethod: 'consumer', credential: {} }] },
    },
  };
}

function withDir(run: (dir: string) => void): void {
  const dir = mkdtempSync(join(tmpdir(), 'swapdeck-separate-'));
  try {
    run(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('only sign-ins that are renewed need a second one', () => {
  assert.deepEqual(sharedSignIns(bundle()).map((t) => t.email), ['A@x.dev', 'text@x.dev', 'c@x.dev']);
});

test('the bundle gets the new Claude sign-in and keeps everything else', () => {
  withDir((dir) => {
    const b = bundle();
    const [first, second] = sharedSignIns(b);
    assert.deepEqual(signInProfile(first, dir, 'win32'), { args: ['auth', 'login', '--email', 'A@x.dev'], env: { CLAUDE_CONFIG_DIR: dir } });
    assert.throws(() => useSeparateSignIn(first, dir, 'win32'), /did not finish/);

    writeFileSync(join(dir, '.credentials.json'), JSON.stringify(claudeLogin('new')));
    assert.throws(() => useSeparateSignIn(first, dir, 'win32'), /did not say which account/);
    const signedInAs = (emailAddress: string, organizationUuid: string) =>
      writeFileSync(join(dir, '.claude.json'), JSON.stringify({ oauthAccount: { emailAddress, organizationUuid } }));
    signedInAs('b@x.dev', 'org-a');
    assert.throws(() => useSeparateSignIn(first, dir, 'win32'), /signed in as b@x\.dev, not A@x\.dev/);
    signedInAs('a@x.dev', 'org-b');
    assert.throws(() => useSeparateSignIn(first, dir, 'win32'), /different organization/);
    assert.deepEqual(b, bundle(), 'a wrong sign-in changes nothing');

    signedInAs('a@x.dev', 'org-a');
    useSeparateSignIn(first, dir, 'win32');
    assert.deepEqual(b.providers.claude?.accounts[0].credentials, { ...claudeLogin('new'), other: 1 });
    signedInAs('text@x.dev', 'org-t');
    useSeparateSignIn(second, dir, 'linux');
    assert.equal(b.providers.claude?.accounts[1].credentials, JSON.stringify(claudeLogin('new')));
  });
});

test('on a Mac the new Claude sign-in is taken out of the Keychain', () => {
  withDir((dir) => {
    const b = bundle();
    writeFileSync(join(dir, '.claude.json'), JSON.stringify({ oauthAccount: { emailAddress: 'a@x.dev', organizationUuid: 'org-a' } }));
    const calls: string[][] = [];
    useSeparateSignIn(sharedSignIns(b)[0], dir, 'darwin', (args) => {
      calls.push(args);
      return args[0] === 'find-generic-password' ? `${JSON.stringify(claudeLogin('mac'))}\n` : '';
    });
    const service = `Claude Code-credentials-${createHash('sha256').update(dir).digest('hex').slice(0, 8)}`;
    assert.deepEqual(calls, [['find-generic-password', '-s', service, '-w'], ['delete-generic-password', '-s', service]]);
    assert.deepEqual(b.providers.claude?.accounts[0].credentials, { ...claudeLogin('mac'), other: 1 });
  });
});

test('a Codex sign-in must be the same account and workspace', () => {
  withDir((dir) => {
    const b = bundle();
    const target = sharedSignIns(b)[2];
    assert.deepEqual(signInProfile(target, dir, 'linux'), { args: ['login'], env: { CODEX_HOME: dir } });
    writeFileSync(join(dir, 'auth.json'), JSON.stringify(codexAuth('c@x.dev', 'w2', 'new')));
    assert.throws(() => useSeparateSignIn(target, dir, 'linux'), /different account or workspace/);
    writeFileSync(join(dir, 'auth.json'), JSON.stringify(codexAuth('c@x.dev', 'w1', 'new')));
    useSeparateSignIn(target, dir, 'linux');
    assert.equal((b.providers.codex?.accounts[0].auth.tokens as { refresh_token: string }).refresh_token, 'new');

    leaveOut(b, target);
    assert.deepEqual(b.providers.codex?.accounts.map((a) => a.number), [2]);
  });
});
