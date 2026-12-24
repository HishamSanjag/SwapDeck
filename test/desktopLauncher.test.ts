import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import {
  buildCleanDesktopEnv,
  defaultPathExists,
  agyIdeProfileEmail,
  detectAgyDesktop,
  detectAgyIde,
  getAgyIdeProfileDir,
  detectClaudeDesktop,
  detectCodexDesktop,
  getDesktopProfileDir,
} from '../src/core/desktopLauncher.ts';

test('buildCleanDesktopEnv strips VS Code/Electron host vars and CLI auth tokens', () => {
  const clean = buildCleanDesktopEnv({
    PATH: 'C:\\Windows\\System32',
    LOCALAPPDATA: 'C:\\Users\\dev\\AppData\\Local',
    ELECTRON_RUN_AS_NODE: '1',
    ELECTRON_NO_ATTACH_CONSOLE: '1',
    NODE_OPTIONS: '--max-old-space-size=4096',
    VSCODE_PID: '1234',
    VSCODE_IPC_HOOK: '\\\\.\\pipe\\vscode',
    CLAUDE_CONFIG_DIR: 'C:\\tmp\\claude',
    CLAUDE_CODE_OAUTH_TOKEN: 'sk-ant-secret',
    CLAUDE_CODE_ENTRYPOINT: 'cli',
  });
  assert.equal(clean.PATH, 'C:\\Windows\\System32');
  assert.equal(clean.LOCALAPPDATA, 'C:\\Users\\dev\\AppData\\Local');
  assert.equal(clean.ELECTRON_RUN_AS_NODE, undefined);
  assert.equal(clean.ELECTRON_NO_ATTACH_CONSOLE, undefined);
  assert.equal(clean.NODE_OPTIONS, undefined);
  assert.equal(clean.VSCODE_PID, undefined);
  assert.equal(clean.VSCODE_IPC_HOOK, undefined);
  assert.equal(clean.CLAUDE_CONFIG_DIR, undefined);
  assert.equal(clean.CLAUDE_CODE_OAUTH_TOKEN, undefined);
  assert.equal(clean.CLAUDE_CODE_ENTRYPOINT, undefined);
});

test('detectClaudeDesktop, detectCodexDesktop, and detectAgyDesktop resolve installed paths', () => {
  const customPath = 'D:\\Apps\\Claude\\claude.exe';
  assert.deepEqual(
    detectClaudeDesktop({
      configuredPath: customPath,
      platform: 'win32',
      existsSync: (p) => p === customPath,
    }),
    { kind: 'custom', path: customPath },
  );

  const squirrelPath = path.join('C:\\Users\\dev\\AppData\\Local', 'AnthropicClaude', 'claude.exe');
  assert.deepEqual(
    detectClaudeDesktop({
      platform: 'win32',
      env: { LOCALAPPDATA: 'C:\\Users\\dev\\AppData\\Local' },
      existsSync: (p) => p === squirrelPath,
    }),
    { kind: 'squirrel', path: squirrelPath },
  );

  const msixClaude = path.join('C:\\Users\\dev\\AppData\\Local', 'Microsoft', 'WindowsApps', 'claude-desktop.exe');
  assert.deepEqual(
    detectClaudeDesktop({
      platform: 'win32',
      env: { LOCALAPPDATA: 'C:\\Users\\dev\\AppData\\Local' },
      existsSync: (p) => p === msixClaude,
    }),
    { kind: 'msix', path: msixClaude },
  );

  const msixCodex = path.join('C:\\Users\\dev\\AppData\\Local', 'Microsoft', 'WindowsApps', 'chatgpt-desktop.exe');
  assert.deepEqual(
    detectCodexDesktop({
      platform: 'win32',
      env: { LOCALAPPDATA: 'C:\\Users\\dev\\AppData\\Local' },
      existsSync: (p) => p === msixCodex,
    }),
    { kind: 'msix', path: msixCodex },
  );

  const agyCli = path.join('C:\\Users\\dev\\AppData\\Local', 'agy', 'bin', 'agy.exe');
  const agyIde = path.join('C:\\Users\\dev\\AppData\\Local', 'Programs', 'Antigravity IDE', 'Antigravity IDE.exe');
  assert.deepEqual(
    detectAgyIde({
      platform: 'win32',
      env: { LOCALAPPDATA: 'C:\\Users\\dev\\AppData\\Local' },
      // An old saved path may still name the console program.
      configuredPath: agyCli,
      existsSync: (p) => p === agyCli || p === agyIde,
    }),
    { kind: 'desktop-app', path: agyIde },
  );
  assert.equal(
    detectAgyDesktop({
      platform: 'win32',
      env: { LOCALAPPDATA: 'C:\\Users\\dev\\AppData\\Local' },
      existsSync: (p) => p === agyCli || p === agyIde,
    }),
    null,
    'neither the console program nor the IDE is the Antigravity app',
  );
  assert.equal(agyIdeProfileEmail(path.join(getAgyIdeProfileDir('a@gmail.com'), 'User', 'globalStorage')), 'a@gmail.com');
  assert.equal(agyIdeProfileEmail('C:\\Users\\x\\AppData\\Roaming\\Antigravity IDE\\User'), null);
  assert.notEqual(getAgyIdeProfileDir('a@gmail.com'), getAgyIdeProfileDir('b@gmail.com'));
  assert.equal(path.basename(getAgyIdeProfileDir('../../A@gmail.com')), '.._.._a@gmail.com');

  assert.equal(
    detectCodexDesktop({
      platform: 'win32',
      env: { LOCALAPPDATA: 'C:\\Users\\dev\\AppData\\Local' },
      existsSync: () => false,
    }),
    null,
  );
});

test('getDesktopProfileDir uses unvirtualized MSIX-safe roots on Windows', () => {
  const claudeDir = getDesktopProfileDir(4, {
    provider: 'claude',
    platform: 'win32',
    env: { LOCALAPPDATA: 'C:\\Users\\dev\\AppData\\Local' },
  });
  assert.ok(claudeDir.includes(path.join('Claude-Data', 'SwapDeck', 'account-4')));

  const codexDir = getDesktopProfileDir(1, {
    provider: 'codex',
    platform: 'win32',
    env: { LOCALAPPDATA: 'C:\\Users\\dev\\AppData\\Local' },
  });
  assert.ok(codexDir.includes(path.join('OpenAI', 'SwapDeck', 'account-1')));

  const macDir = getDesktopProfileDir(2, {
    provider: 'claude',
    platform: 'darwin',
    homeDir: '/Users/dev',
  });
  assert.ok(macDir.includes('.swapdeck') && macDir.endsWith('account-2'));
});

test('defaultPathExists accepts shell:AppsFolder and WindowsApps AppExecLink aliases', () => {
  assert.equal(defaultPathExists('shell:AppsFolder\\Claude_pzs8sxrjxfjjc!Claude'), true);
  assert.equal(defaultPathExists(''), false);

  if (process.platform === 'win32' && process.env.LOCALAPPDATA) {
    const alias = path.join(
      process.env.LOCALAPPDATA,
      'Microsoft',
      'WindowsApps',
      'claude-desktop.exe',
    );
    // On this machine Claude MSIX is installed, so auto-detection finds it without user setup.
    const detected = detectClaudeDesktop({ platform: 'win32', env: process.env });
    if (defaultPathExists(alias)) {
      assert.ok(detected !== null && detected.kind === 'msix');
    }
  }
});
