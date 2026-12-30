import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { CcswapClient } from '../src/core/ccswapClient.ts';
import { NodeCliRunner } from '../src/core/cliRunner.ts';
import type { CliExecResult, CliProcessHandle, CliRunOptions, CliRunner, CliStreamCallbacks } from '../src/core/cliRunner.ts';
import { readSignInReport, recordedSignIn } from '../src/core/signInReport.ts';
import { decryptSessionBundle, encryptSessionBundle, isEncryptedBundleObject } from '../src/core/sessionTransfer.ts';
import type { CodexEngineLink, FollowResult } from '../src/core/codexLive.ts';
import type { SessionBundle } from '../src/core/sessionTransfer.ts';
import type {
  DesktopAppProvider,
  ExtensionConfig,
  HostToWebviewMessage,
  StatusBarSummary,
} from '../src/core/types.ts';
import type { HostAdapter, PromptInputOptions, QuickPickOption } from '../src/host/hostAdapter.ts';
import { AgyAccounts } from '../src/core/agyLogin.ts';
import { SidebarController, settleElapsedWindow, signInCommand, terminalCommand } from '../src/host/sidebarController.ts';
import type { SidebarControllerOptions } from '../src/host/sidebarController.ts';
import { TRAY_DEFAULTS } from '../src/core/trayLink.ts';
import { HELP_V1_10_CCSWAP, HELP_V1_9_FULL } from './fixtures/help-outputs.ts';

const fixturesDir = join(import.meta.dirname, 'fixtures');
// Fixed fixture dates run out, and a window past its reset is shown differently.
const v19List = readFileSync(join(fixturesDir, 'list-v1.9-full.json'), 'utf8').replaceAll('"resetsAt": "2026-', '"resetsAt": "2099-');

// Never the real home folder: ccswap may be running there while the tests do.
const isolatedHome = mkdtempSync(join(tmpdir(), 'swapdeck-home-'));
process.on('exit', () => rmSync(isolatedHome, { recursive: true, force: true }));
const ISOLATED: SidebarControllerOptions = {
  platform: 'linux',
  storeEnv: { platform: 'linux', homeDir: isolatedHome, env: {} },
  // Tests share the folder above, and Auto-Switch belongs to all windows of a computer.
  autoTickMs: 0,
};

class MockRunner implements CliRunner {
  calls: Array<{ binaryPath: string; args: string[]; stdin?: string }> = [];
  nextUpgradeVersion = 'ccswap 1.9.1';
  streamStopped = 0;
  streamCallbacks: CliStreamCallbacks | null = null;
  streamArgs: string[] = [];

  spawnLineStream(_binaryPath: string, args: string[], callbacks: CliStreamCallbacks): CliProcessHandle {
    this.streamArgs = args;
    this.streamCallbacks = callbacks;
    return {
      pid: 4242,
      stop: () => {
        this.streamStopped += 1;
      },
    };
  }

  async run(binaryPath: string, args: string[], options?: CliRunOptions): Promise<CliExecResult> {
    this.calls.push({ binaryPath, args, stdin: options?.stdinText });
    if (args[0] === '--version') {
      return { exitCode: 0, stdout: this.nextUpgradeVersion, stderr: '', timedOut: false };
    }
    if (args[0] === '--help') {
      return { exitCode: 0, stdout: HELP_V1_9_FULL, stderr: '', timedOut: false };
    }
    if (args[0] === 'list') {
      return { exitCode: 0, stdout: v19List, stderr: '', timedOut: false };
    }
    if (args[0] === 'switch' || (args[0] === 'codex' && args[1] === 'switch')) {
      return {
        exitCode: 0,
        stdout: JSON.stringify({ schemaVersion: 1, switched: true, from: 1, to: 2 }),
        stderr: '',
        timedOut: false,
      };
    }
    if (args[0] === 'upgrade') {
      this.nextUpgradeVersion = 'ccswap 1.9.2';
      return { exitCode: 0, stdout: 'ccswap upgraded: 1.9.1 -> 1.9.2', stderr: '', timedOut: false };
    }
    if (args[0] === 'desktop' && args.length === 1) {
      return { exitCode: 0, stdout: '#1 primary@acme.dev  open  400 MB\n', stderr: '', timedOut: false };
    }
    return { exitCode: 0, stdout: 'ok', stderr: '', timedOut: false };
  }
}

class MockHost implements HostAdapter {
  config: ExtensionConfig = {
    executablePath: 'ccswap',
    autoRefreshSeconds: 0,
    quotaDisplay: 'used',
    sortOrder: 'usable-first',
    confirmBeforeSwitch: false,
    showStatusBar: true,
    includeTokenStatus: false,
  };
  messages: HostToWebviewMessage[] = [];
  confirmResult = true;
  confirmCalls: string[] = [];
  promptQueue: Array<string | undefined> = [];
  terminals: Array<{
    id: string;
    title: string;
    command: string;
    args: string[];
    onClosed?: (exitCode?: number) => void;
    env?: Record<string, string>;
  }> = [];
  focusedTerminals: string[] = [];
  lastStatusBar: StatusBarSummary | null = null;
  logs: string[] = [];

  getExtensionVersion(): string {
    return '1.0.0';
  }
  getWorkspaceFolder(): string | null {
    return 'F:\\dev\\sample';
  }
  getConfig(): ExtensionConfig {
    return this.config;
  }
  async setTrayIcon(on: boolean): Promise<void> {
    this.config = { ...this.config, trayIcon: on };
  }
  getTrayProgram(): string | null {
    return null;
  }
  getWindow(): { focused: boolean; program: string; args: string[] } {
    return { focused: false, program: 'Code.exe', args: [] };
  }
  async dismissClaudeTip(key: 'showClaudeSwitchTip' | 'showClaudeResetTip'): Promise<void> {
    this.config[key] = false;
  }
  async setQuotaDisplay(mode: ExtensionConfig['quotaDisplay']): Promise<void> {
    this.config.quotaDisplay = mode;
  }
  async setGroupOrder(groupOrder: NonNullable<ExtensionConfig['groupOrder']>): Promise<void> {
    this.config.groupOrder = groupOrder;
  }
  async setSortOrder(sortOrder: ExtensionConfig['sortOrder']): Promise<void> {
    this.config.sortOrder = sortOrder;
  }
  lastView: { provider: string; home: boolean } | undefined;
  getLastView(): { provider: string; home: boolean } | undefined {
    return this.lastView;
  }
  async setLastView(view: { provider: string; home: boolean }): Promise<void> {
    this.lastView = view;
  }
  newsSeen: string | null = null;
  getNewsSeen(): string | null {
    return this.newsSeen;
  }
  async setNewsSeen(version: string): Promise<void> {
    this.newsSeen = version;
  }
  accountOrder: Record<string, string[]> = {};
  getAccountOrder(): Record<string, string[]> {
    return this.accountOrder;
  }
  async setAccountOrder(order: Record<string, string[]>): Promise<void> {
    this.accountOrder = order;
  }
  async setEnabledProviders(providers: string[]): Promise<void> {
    this.config.enabledProviders = providers;
  }
  async setExecutablePath(executablePath: string): Promise<void> {
    this.config = { ...this.config, executablePath };
  }
  desktopPaths: Record<DesktopAppProvider, string> = { claude: '', codex: '', agy: '' };
  async setDesktopAppPath(provider: DesktopAppProvider, executablePath: string): Promise<void> {
    this.desktopPaths[provider] = executablePath;
    if (provider === 'claude') this.config = { ...this.config, claudeDesktopPath: executablePath };
    if (provider === 'codex') this.config = { ...this.config, codexDesktopPath: executablePath };
    if (provider === 'agy') this.config = { ...this.config, agyDesktopPath: executablePath };
  }
  pickedExecutable: string | undefined = undefined;
  async pickExecutableFile(): Promise<string | undefined> {
    return this.pickedExecutable;
  }
  pickedSaveFile: string | undefined = undefined;
  async pickSaveFile(): Promise<string | undefined> {
    return this.pickedSaveFile;
  }
  pickedOpenFile: string | undefined = undefined;
  async pickOpenFile(): Promise<string | undefined> {
    return this.pickedOpenFile;
  }
  ideCaps = { claudeCodeExt: true, codexExt: true, agyExt: true };
  getIdeSessionCapabilities(): { claudeCodeExt: boolean; codexExt: boolean; agyExt: boolean } {
    return this.ideCaps;
  }
  activeExtensions = new Set<string>();
  isIdeExtensionActive(provider: 'codex' | 'agy'): boolean {
    return this.activeExtensions.has(provider);
  }
  getAgyIde(): null {
    return null;
  }
  openAgyChat: string | null = null;
  agyFollowed: string[] = [];
  readonly agyChat = {
    current: () => this.openAgyChat,
    termsAcceptedBy: () => undefined,
    follow: async (email: string) => {
      this.agyFollowed.push(email);
    },
    open: async (id: string) => {
      this.openAgyChat = id;
    },
  };
  codexEngine: CodexEngineLink | null = null;
  getCodexEngine(): CodexEngineLink | null {
    return this.codexEngine;
  }
  bundledCodex: string | null = null;
  getBundledCodexPath(): string | null {
    return this.bundledCodex;
  }
  reloadOffers: string[] = [];
  offerReload(message: string): Promise<'new-window' | 'reload' | undefined> {
    this.reloadOffers.push(message);
    return Promise.resolve(undefined);
  }
  newWindows = 0;
  async openNewWindow(): Promise<void> {
    this.newWindows += 1;
  }
  reloads = 0;
  async reloadWindow(): Promise<void> {
    this.reloads += 1;
  }
  openedIdeSessions: Array<'claude' | 'codex' | 'agy'> = [];
  async openIdeSession(provider: 'claude' | 'codex' | 'agy'): Promise<boolean> {
    this.openedIdeSessions.push(provider);
    return true;
  }
  postMessage(message: HostToWebviewMessage): void {
    this.messages.push(message);
  }
  showInfo(): void {}
  showWarning(): void {}
  errors: string[] = [];
  showError(message = ''): void {
    this.errors.push(message);
  }
  linkErrors: Array<{ message: string; button: string; url: string }> = [];
  showErrorWithLink(message: string, button: string, url: string): void {
    this.linkErrors.push({ message, button, url });
  }
  progressSteps: string[] = [];
  async confirmModal(message: string): Promise<boolean> {
    this.confirmCalls.push(message);
    return this.confirmResult;
  }
  async withProgress<T>(
    _title: string,
    task: (report: (message: string) => void) => Promise<T>,
  ): Promise<T> {
    return task((message) => {
      this.progressSteps.push(message);
    });
  }
  async promptInput(_options: PromptInputOptions): Promise<string | undefined> {
    return this.promptQueue.shift();
  }
  quickPickQueue: Array<string | undefined> = [];
  quickPickCalls: Array<{ placeHolder: string; values: string[] }> = [];
  async pickQuickItem(items: QuickPickOption[], placeHolder: string): Promise<string | undefined> {
    this.quickPickCalls.push({ placeHolder, values: items.map((i) => i.value) });
    if (this.quickPickQueue.length > 0) {
      return this.quickPickQueue.shift();
    }
    return items[0]?.value;
  }
  runInTerminal(
    title: string,
    command: string,
    args: string[],
    onClosed?: (exitCode?: number) => void,
    env?: Record<string, string>,
  ): string {
    const id = `mock-term-${this.terminals.length + 1}`;
    this.terminals.push({ id, title, command, args, onClosed, env });
    return id;
  }
  focusTerminal(id: string): void {
    this.focusedTerminals.push(id);
  }
  log(_level: 'info' | 'warn' | 'error', message: string): void {
    this.logs.push(message);
  }
  updateStatusBar(summary: StatusBarSummary): void {
    this.lastStatusBar = summary;
  }
  openFullPanelCalled = 0;
  openFullPanel(): void {
    this.openFullPanelCalled += 1;
  }
  openSetupGuideCalled = 0;
  openSetupGuide(): void {
    this.openSetupGuideCalled += 1;
  }
  closeSetupGuideCalled = 0;
  closeSetupGuide(): void {
    this.closeSetupGuideCalled += 1;
  }
  openSettings(): void {}
  openOutput(): void {}
}

test('SidebarController refreshes, switches, gates destructive actions, and updates on demand', async () => {
  const runner = new MockRunner();
  const host = new MockHost();
  const client = new CcswapClient({ runner, platform: 'linux' });
  // Override discover so test never probes the real filesystem/PATH.
  client.discover = () => ({ path: '/usr/local/bin/ccswap', kind: 'ccswap', isLegacyBinary: false, source: 'path' });

  const controller = new SidebarController(client, host, ISOLATED);
  await controller.handleMessage({ type: 'ready' });
  assert.equal(controller.getState().extensionVersion, '1.0.0');
  assert.ok(!controller.getState().autoSwitch.claude?.running);
  assert.deepEqual(controller.getState().snapshot?.providers.map((p) => p.id), ['claude', 'codex']);
  assert.ok(host.lastStatusBar?.text.includes('#1 primary'));

  // Declining modal confirm prevents remove from executing.
  host.confirmResult = false;
  await controller.handleMessage({ type: 'removeAccount', provider: 'claude', accountNumber: 2, label: 'reserve' });
  assert.equal(runner.calls.some((c) => c.args[0] === 'remove'), false);

  // Approving remove executes CLI remove.
  host.confirmResult = true;
  await controller.handleMessage({ type: 'removeAccount', provider: 'claude', accountNumber: 2, label: 'reserve' });
  assert.equal(runner.calls.some((c) => c.args[0] === 'remove' && c.args[1] === '2'), true);

  // Token addition sends secret strictly through stdin.
  const secret = 'sk-ant-oat01-CONTROLLER_SECRET_999';
  host.promptQueue.push(secret, 'tok@example.com');
  await controller.handleMessage({ type: 'addTokenAccount' });
  const tokCall = runner.calls.find((c) => c.args[0] === 'add-token');
  assert.ok(tokCall);
  assert.equal(tokCall.args.includes(secret), false);
  assert.equal(tokCall.stdin?.trim(), secret);

  // Terminal handoff for relogin requires confirmation.
  await controller.handleMessage({ type: 'reloginAccount', accountNumber: 2, label: 'reserve' });
  assert.equal(host.terminals.length, 1);
  assert.match(host.terminals[0].args.join(' '), /ccswap'? '?relogin'? '?2/);

  // On-demand tool upgrade runs only after confirmation and re-probes version.
  await controller.handleMessage({ type: 'checkAndUpgradeTool' });
  assert.equal(controller.getState().lastUpdateResult?.changed, true);
  assert.equal(controller.getState().lastUpdateResult?.afterVersion, 'ccswap 1.9.2');

  // Auto-switch live toggle ON starts stream, processes switch event, OFF stops it cleanly.
  await controller.handleMessage({ type: 'toggleAutoSwitch', provider: 'claude', enabled: true });
  assert.equal(controller.getState().autoSwitch.claude?.running, true);
  assert.deepEqual(runner.streamArgs, ['auto', '--json']);
  runner.streamCallbacks?.onStdoutLine(
    JSON.stringify({ schemaVersion: 1, event: 'switch', to: 2, reason: 'threshold' }),
  );
  assert.equal(controller.getState().autoSwitch.claude?.lastEvent?.event, 'switch');
  await controller.handleMessage({ type: 'toggleAutoSwitch', provider: 'claude', enabled: false });
  assert.ok(!controller.getState().autoSwitch.claude?.running);
  assert.equal(runner.streamStopped, 1);

  // Clear notices empties toast queue.
  assert.ok(controller.getState().notices.length > 0);
  await controller.handleMessage({ type: 'clearNotices' });
  assert.equal(controller.getState().notices.length, 0);

  // Open full panel delegates to host adapter.
  await controller.handleMessage({ type: 'openFullPanel' });
  assert.equal(host.openFullPanelCalled, 1);

  // Hiding the recommendation must leave the CLI preference alone.
  assert.equal(controller.getState().showClaudeSwitchTip, true);
  await settle(); // The switch event above refreshes in the background.
  const beforeDismiss = runner.calls.length;
  await controller.handleMessage({ type: 'dismissClaudeSwitchTip' });
  controller.onConfigChanged();
  assert.equal(controller.getState().showClaudeSwitchTip, false);
  assert.equal(controller.getState().showClaudeResetTip, true);
  await controller.handleMessage({ type: 'dismissClaudeResetTip' });
  assert.equal(host.config.showClaudeResetTip, false);
  assert.equal(runner.calls.length, beforeDismiss);

  // Direct config update from Auto tab inline controls.
  await controller.handleMessage({ type: 'setConfigDirect', key: 'autoswitch.strategy', value: 'consume-first' });
  assert.equal(runner.calls.some((c) => c.args[0] === 'config' && c.args[1] === 'set' && c.args[2] === 'autoswitch.strategy'), true);
  for (const value of ['true', 'false']) {
    const start = runner.calls.length;
    await controller.handleMessage({ type: 'setConfigDirect', key: 'claude.disableAccountDialog', value });
    const calls = runner.calls.slice(start).map(c => c.args).filter(args => args[0] === 'config');
    assert.deepEqual(calls[0], ['config', 'set', 'claude.disableAccountDialog', value]);
    assert.equal(calls[1]?.[1], 'list');
  }


  // Per-account threshold and workspace map commands.
  host.promptQueue.push('85');
  await controller.handleMessage({ type: 'setAccountThreshold', accountNumber: 1, label: 'primary' });
  assert.equal(runner.calls.some((c) => c.args[0] === 'threshold' && c.args[1] === '1' && c.args[2] === '85'), true);

  await controller.handleMessage({ type: 'mapWorkspaceToAccount', accountNumber: 1, label: 'primary' });
  assert.equal(runner.calls.some((c) => c.args[0] === 'map' && c.args[1] === '1'), true);

  // Tracked terminal instances (run & rc) and automatic cleanup on close.
  await controller.handleMessage({ type: 'runSession', provider: 'claude', accountNumber: 2, label: 'reserve' });
  await controller.handleMessage({ type: 'launchRemoteControl', accountNumber: 2, label: 'reserve' });
  assert.equal(controller.getState().trackedInstances.length, 2);
  const firstId = controller.getState().trackedInstances[0].id;
  await controller.handleMessage({ type: 'focusTrackedInstance', id: firstId });
  assert.deepEqual(host.focusedTerminals, [firstId]);
  host.terminals[1].onClosed?.();
  assert.equal(controller.getState().trackedInstances.length, 1);

  // Backend switcher and confirmation-gated installer (mocked, never touches real filesystem/network).
  client.inspectBackends = async () => ({
    backends: [
      {
        id: 'ccswap',
        name: 'ccswap (Multi-Provider)',
        tagline: 'multi',
        repoUrl: 'https://github.com/errhythm/ccswap',
        recommended: true,
        installed: false,
        active: false,
        path: null,
        version: null,
      },
      {
        id: 'claude-swap',
        name: 'claude-swap (Original cswap)',
        tagline: 'claude',
        repoUrl: 'https://github.com/realiti4/claude-swap',
        recommended: false,
        installed: true,
        active: true,
        path: '/usr/local/bin/claude-swap',
        version: 'claude-swap 1.7.0',
      },
    ],
    packageManager: 'uv',
    packageManagerBinary: { kind: 'uv', path: '/usr/local/bin/uv' },
  });
  client.planBackendInstall = (backend) => ({
    backend,
    canInstall: true,
    packageManager: 'uv',
    command: '/usr/local/bin/uv',
    args: ['tool', 'install', backend],
    displayCommand: `uv tool install ${backend}`,
    reason: 'mock',
  });
  let installCalls = 0;
  client.executeBackendInstall = async () => {
    installCalls += 1;
    return { success: true, output: 'installed mock', error: null };
  };

  await controller.handleMessage({ type: 'refresh' });
  host.confirmResult = false;
  await controller.handleMessage({ type: 'installCliBackend', backend: 'ccswap' });
  assert.equal(installCalls, 0);

  host.confirmResult = true;
  await controller.handleMessage({ type: 'installCliBackend', backend: 'ccswap' });
  assert.equal(installCalls, 1);
  assert.equal(host.config.executablePath, '');

  await controller.handleMessage({ type: 'selectCliBackend', backend: 'claude-swap' });
  assert.equal(host.config.executablePath, '/usr/local/bin/claude-swap');

  controller.dispose();
});

test('addAccountQuickPick lets user choose codex while on claude tab and switches to codex', async () => {
  const runner = new MockRunner();
  const host = new MockHost();
  const client = new CcswapClient({ runner, platform: 'linux' });
  client.discover = () => ({ path: '/usr/local/bin/ccswap', kind: 'ccswap', isLegacyBinary: false, source: 'path' });

  const controller = new SidebarController(client, host, ISOLATED);
  await controller.handleMessage({ type: 'ready' });
  assert.equal(controller.getState().selectedProvider, 'claude');

  host.quickPickQueue.push('codex', 'add');
  host.confirmResult = true;
  await controller.addAccountQuickPick();

  assert.equal(host.quickPickCalls.length, 2);
  assert.deepEqual(host.quickPickCalls[1].values, ['login', 'add']);
  assert.deepEqual(host.quickPickCalls[0].values, ['claude', 'codex']);
  assert.equal(
    runner.calls.some((c) => c.args[0] === 'codex' && c.args[1] === 'add'),
    true,
  );
  assert.equal(controller.getState().selectedProvider, 'codex');

  controller.dispose();
});

test('openDesktopWindow and refreshInstances delegate to claude-swap helper when ccswap lacks desktop', async () => {
  const runner = new MockRunner();
  const host = new MockHost();
  const client = new CcswapClient({ runner, platform: 'win32' });
  client.discover = () => ({ path: '/usr/local/bin/ccswap', kind: 'ccswap', isLegacyBinary: false, source: 'path' });
  client.inspectBackends = async () => ({
    backends: [
      {
        id: 'ccswap',
        name: 'ccswap (Multi-Provider)',
        tagline: 'multi',
        repoUrl: 'https://github.com/errhythm/ccswap',
        recommended: true,
        installed: true,
        active: true,
        path: '/usr/local/bin/ccswap',
        version: 'ccswap 1.10.0',
      },
      {
        id: 'claude-swap',
        name: 'claude-swap (Original cswap)',
        tagline: 'claude',
        repoUrl: 'https://github.com/realiti4/claude-swap',
        recommended: false,
        installed: true,
        active: false,
        path: '/usr/local/bin/claude-swap',
        version: 'claude-swap 1.7.0',
      },
    ],
    packageManager: 'uv',
    packageManagerBinary: { kind: 'uv', path: '/usr/local/bin/uv' },
  });

  const controller = new SidebarController(client, host, { ...ISOLATED,
    detectDesktop: () => ({ kind: 'squirrel', path: 'C:\\mock\\claude.exe' }),
  });
  await controller.handleMessage({ type: 'ready' });
  assert.equal(controller.getState().compatibility?.capabilities.desktop, false);

  runner.calls.length = 0;
  host.confirmResult = true;
  await controller.handleMessage({ type: 'openDesktopWindow', accountNumber: 2, label: 'reserve' });
  assert.equal(
    runner.calls.some(
      (c) =>
        c.binaryPath === '/usr/local/bin/claude-swap' &&
        c.args[0] === 'desktop' &&
        c.args[1] === '2',
    ),
    true,
  );
  assert.equal(
    runner.calls.some(
      (c) =>
        c.binaryPath === '/usr/local/bin/claude-swap' &&
        c.args.length === 1 &&
        c.args[0] === 'desktop',
    ),
    true,
  );

  runner.calls.length = 0;
  await controller.handleMessage({ type: 'refreshInstances' });
  assert.equal(
    runner.calls.some(
      (c) =>
        c.binaryPath === '/usr/local/bin/claude-swap' &&
        c.args.length === 1 &&
        c.args[0] === 'desktop',
    ),
    true,
  );

  controller.dispose();
});

test('openDesktopWindow launches MSIX claude-desktop.exe directly with isolated profile dir', async () => {
  const runner = new MockRunner();
  const host = new MockHost();
  const client = new CcswapClient({ runner, platform: 'win32' });
  client.discover = () => ({ path: '/usr/local/bin/ccswap', kind: 'ccswap', isLegacyBinary: false, source: 'path' });

  const launched: Array<{ exe: string; profileDir: string }> = [];
  const controller = new SidebarController(client, host, { ...ISOLATED,
    detectDesktop: () => ({
      kind: 'msix',
      path: 'C:\\mock\\WindowsApps\\claude-desktop.exe',
    }),
    launchDesktop: (exe, profileDir) => {
      launched.push({ exe, profileDir });
      return { pid: 9999 };
    },
  });

  await controller.handleMessage({ type: 'ready' });
  host.confirmResult = true;
  await controller.handleMessage({ type: 'openDesktopWindow', accountNumber: 4, label: 'work' });

  assert.equal(launched.length, 1);
  assert.equal(launched[0].exe, 'C:\\mock\\WindowsApps\\claude-desktop.exe');
  assert.ok(launched[0].profileDir.endsWith('account-4'));
  assert.equal(
    controller.getState().desktopWindows.some((w) => w.accountHint === '4' && w.open),
    true,
  );

  controller.dispose();
});

test('openSession supports VS Code tab switch and interactive desktop path prompt fallback', async () => {
  const runner = new MockRunner();
  const host = new MockHost();
  const client = new CcswapClient({ runner, platform: 'win32' });
  client.discover = () => ({ path: '/usr/local/bin/ccswap', kind: 'ccswap', isLegacyBinary: false, source: 'path' });

  const codexLaunched: Array<{ exe: string; profileDir: string }> = [];
  const controller = new SidebarController(client, host, { ...ISOLATED,
    detectDesktop: () => null,
    detectCodexDesktop: (opts) =>
      opts?.configuredPath ? { kind: 'custom', path: opts.configuredPath } : null,
    detectAgyDesktop: () => null,
    launchCodexDesktop: (exe, profileDir) => {
      codexLaunched.push({ exe, profileDir });
      return { pid: 5555 };
    },
  });

  await controller.handleMessage({ type: 'ready' });

  // 1. Open VS Code Codex tab on the active account.
  runner.calls.length = 0;
  await controller.handleMessage({
    type: 'openSession',
    provider: 'codex',
    accountNumber: 1,
    label: 'primary',
    target: 'vscode-chat',
  });
  assert.deepEqual(host.openedIdeSessions, ['codex']);

  // 2. Open Codex Desktop when not auto-detected -> prompts Browse/Paste, saves path, launches immediately.
  host.quickPickQueue.push('browse');
  host.pickedExecutable = 'D:\\Custom\\ChatGPT.exe';
  await controller.handleMessage({
    type: 'openSession',
    provider: 'codex',
    accountNumber: 1,
    label: 'primary',
    target: 'desktop-app',
  });

  assert.equal(host.desktopPaths.codex, 'D:\\Custom\\ChatGPT.exe');
  assert.equal(codexLaunched.length, 1);
  assert.equal(codexLaunched[0].exe, 'D:\\Custom\\ChatGPT.exe');
  assert.equal(
    controller.getState().desktopWindows.some((w) => w.accountHint === 'codex-1' && w.open),
    true,
  );

  controller.dispose();
});

test('Search Installed Apps picker prioritizes matching apps and saves selected target', async () => {
  const runner = new MockRunner();
  const host = new MockHost();
  const client = new CcswapClient({ runner, platform: 'win32' });
  client.discover = () => ({ path: '/usr/local/bin/ccswap', kind: 'ccswap', isLegacyBinary: false, source: 'path' });

  const codexLaunched: Array<{ exe: string; profileDir: string }> = [];
  const controller = new SidebarController(client, host, { ...ISOLATED,
    detectDesktop: () => null,
    detectCodexDesktop: (opts) =>
      opts?.configuredPath ? { kind: 'custom', path: opts.configuredPath } : null,
    detectAgyDesktop: () => null,
    launchCodexDesktop: (exe, profileDir) => {
      codexLaunched.push({ exe, profileDir });
      return { pid: 7777 };
    },
    listApps: async () => [
      { name: 'Notepad', launchTarget: 'C:\\Windows\\notepad.exe', detail: 'System' },
      {
        name: 'ChatGPT',
        launchTarget: 'shell:AppsFolder\\OpenAI.Codex_2p2nqsd0c76g0!App',
        detail: 'Windows Start App',
      },
    ],
  });

  await controller.handleMessage({ type: 'ready' });
  // First QuickPick chooses 'search', second chooses the top-sorted matching app ('ChatGPT').
  host.quickPickQueue.push('search');
  host.quickPickQueue.push('shell:AppsFolder\\OpenAI.Codex_2p2nqsd0c76g0!App');

  await controller.handleMessage({
    type: 'openSession',
    provider: 'codex',
    accountNumber: 1,
    label: 'primary',
    target: 'desktop-app',
  });

  // Verify the search picker sorted ChatGPT before Notepad.
  const searchCall = host.quickPickCalls.find((c) => c.placeHolder.includes('Type to search'));
  assert.ok(searchCall, 'Expected searchable app QuickPick to be shown');
  assert.equal(searchCall.values[0], 'shell:AppsFolder\\OpenAI.Codex_2p2nqsd0c76g0!App');
  assert.equal(host.desktopPaths.codex, 'shell:AppsFolder\\OpenAI.Codex_2p2nqsd0c76g0!App');
  assert.equal(codexLaunched.length, 1);

  controller.dispose();
});

test('simulateFreshInstall hides binaries, package managers, and AI CLIs', async () => {
  const runner = new MockRunner();
  const host = new MockHost();
  host.config = { ...host.config, simulateFreshInstall: true };
  const client = new CcswapClient({ runner, platform: 'win32' });
  const controller = new SidebarController(client, host, ISOLATED);

  await controller.refresh();

  const lastStateMsg = [...host.messages].reverse().find((m) => m.type === 'state');
  assert.ok(lastStateMsg && lastStateMsg.type === 'state');
  const state = lastStateMsg.state;

  assert.equal(state.binaryMissing, true);
  assert.equal(state.snapshot, null);
  assert.equal(state.packageManager, null);
  assert.ok(state.availableBackends.length > 0);
  for (const backend of state.availableBackends) {
    assert.equal(backend.installed, false, `Expected ${backend.id} to appear uninstalled`);
  }
  assert.ok(state.aiTools.length > 0);
  for (const tool of state.aiTools) {
    assert.equal(tool.installed, false, `Expected ${tool.id} to appear uninstalled`);
  }

  controller.dispose();
});

test('loadDiagnostics populates aiTools, availableBackends, and compatibility without error', async () => {
  const runner = new MockRunner();
  const host = new MockHost();
  const client = new CcswapClient({ runner, platform: 'linux' });
  client.discover = () => ({ path: '/usr/local/bin/ccswap', kind: 'ccswap', isLegacyBinary: false, source: 'path' });
  const controller = new SidebarController(client, host, ISOLATED);

  await controller.handleMessage({ type: 'loadDiagnostics' });

  const state = controller.getState();
  const errorNotices = state.notices.filter((n) => n.severity === 'error');
  assert.equal(errorNotices.length, 0, `Unexpected error notices: ${JSON.stringify(errorNotices)}`);
  assert.ok(state.compatibility !== null);
  assert.ok(state.availableBackends.length > 0);
  assert.ok(state.aiTools.length > 0);

  controller.dispose();
});

test('setup persists selected providers and filters account menus across restarts', async () => {
  const runner = new MockRunner();
  const host = new MockHost();
  const client = new CcswapClient({ runner, platform: 'linux' });
  client.discover = () => ({ path: '/mock/ccswap', kind: 'ccswap', isLegacyBinary: false, source: 'path' });
  const setup = new SidebarController(client, host, ISOLATED);
  await setup.handleMessage({ type: 'finishOnboarding', providers: ['codex'] });
  assert.deepEqual(host.config.enabledProviders, ['codex']);
  setup.dispose();

  const controller = new SidebarController(client, host, ISOLATED);
  await controller.refresh();
  const visible = () => controller.getState().snapshot?.providers.map((p) => p.id);
  assert.deepEqual(visible(), ['codex']);
  assert.equal(controller.getState().selectedProvider, 'codex');
  host.quickPickQueue.push('add');
  await controller.addAccountQuickPick();
  assert.deepEqual(host.quickPickCalls.map((c) => c.values), [['login', 'add']]);
  assert.ok(runner.calls.some((call) => call.args.join(' ') === 'codex add'));
  await controller.handleMessage({ type: 'setEnabledProviders', providers: ['agy', 'codex'] });
  assert.deepEqual(visible(), ['codex', 'agy']);
  await controller.handleMessage({ type: 'selectProvider', providerId: 'agy' });
  host.config.enabledProviders = ['claude', 'codex'];
  controller.onConfigChanged();
  assert.deepEqual(visible(), ['claude', 'codex']);
  assert.equal(controller.getState().selectedProvider, 'claude');
  await controller.handleMessage({ type: 'selectProvider', providerId: 'agy' });
  assert.equal(controller.getState().selectedProvider, 'claude');
  await controller.refresh(false, true);
  assert.deepEqual(visible(), ['claude', 'codex']);
  controller.dispose();
});

test('15-second polls skip busy refreshes and closing a re-login terminal checks usage again', async (t) => {
  const host = new MockHost();
  const runner = new MockRunner();
  const client = new CcswapClient({ runner, platform: 'linux' });
  client.discover = () => ({ path: '/mock/ccswap', kind: 'ccswap', isLegacyBinary: false, source: 'path' });
  const controller = new SidebarController(client, host, ISOLATED);
  await controller.refresh();
  const manifest = JSON.parse(readFileSync(join(fixturesDir, '../../package.json'), 'utf8'));
  host.config.autoRefreshSeconds = manifest.contributes.configuration.properties['ccswap.autoRefreshSeconds'].default;
  const refresh = t.mock.method(controller, 'refresh', async () => {});
  t.mock.timers.enable({ apis: ['setInterval'] });
  controller.startPolling();
  t.mock.timers.tick(14999);
  assert.equal(refresh.mock.callCount(), 0);
  t.mock.timers.tick(1);
  assert.deepEqual(refresh.mock.calls[0].arguments, [false, true]);
  controller.getState().busyAction = 'Switching';
  t.mock.timers.tick(15000);
  assert.equal(refresh.mock.callCount(), 1);
  controller.getState().busyAction = null;
  host.config.autoRefreshSeconds = 0;
  controller.onConfigChanged();
  t.mock.timers.tick(60000);
  assert.equal(refresh.mock.callCount(), 1);
  await controller.handleMessage({ type: 'reloginAccount', accountNumber: 2, label: 'reserve' });
  host.terminals[0].onClosed?.();
  assert.equal(refresh.mock.callCount(), 2);
  controller.dispose();
});

test('quota presets persist and keep the status bar consistent when changing providers', async () => {
  const host = new MockHost();
  const client = new CcswapClient({ runner: new MockRunner(), platform: 'linux' });
  client.discover = () => ({ path: '/mock/ccswap', kind: 'ccswap', isLegacyBinary: false, source: 'path' });
  const controller = new SidebarController(client, host, ISOLATED);
  await controller.refresh();
  const select = (providerId: string) => controller.handleMessage({ type: 'selectProvider', providerId });
  const preset = (quotaDisplay: ExtensionConfig['quotaDisplay']) =>
    controller.handleMessage({ type: 'setQuotaDisplay', quotaDisplay });
  const check = (expected: string) => assert.ok(host.lastStatusBar?.text.includes(expected), host.lastStatusBar?.text);
  check('25% used');
  await select('codex');
  check('42% used');
  await preset('remaining');
  check('58% left');
  await select('claude');
  check('75% left');
  await preset('provider');
  check('25% used');
  await select('codex');
  check('58% left');
  controller.dispose();
  const reopened = new SidebarController(client, host, ISOLATED);
  assert.equal(reopened.getState().quotaDisplay, 'provider');
  reopened.dispose();
});

test('exportSessionsFlow saves verified encrypted bundle and removes moved accounts after confirmation', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'swapdeck-ctrl-export-'));
  try {
    const savePath = join(dir, 'moved.swapdeck');
    const claudeExport = {
      version: 1,
      exportedAt: '2026-12-22T00:00:00Z',
      exportedFrom: 'windows',
      activeAccountNumber: 1,
      accounts: [
        {
          number: 1,
          email: 'primary@acme.dev',
          organizationUuid: 'org-1',
          credentials: { claudeAiOauth: { accessToken: 'sk-ant-oat01-secret', refreshToken: 'rt-1' } },
          config: { oauthAccount: { emailAddress: 'primary@acme.dev' } },
        },
      ],
    };

    const calls: Array<{ args: string[]; stdin?: string }> = [];
    const runner: CliRunner = {
      async run(_bin, args, opts) {
        calls.push({ args, stdin: opts?.stdinText });
        if (args[0] === '--version') return { exitCode: 0, stdout: 'ccswap 1.11.1', stderr: '', timedOut: false };
        if (args[0] === '--help') return { exitCode: 0, stdout: HELP_V1_10_CCSWAP, stderr: '', timedOut: false };
        if (args[0] === 'list') return { exitCode: 0, stdout: v19List, stderr: '', timedOut: false };
        if (args[0] === 'switch') return { exitCode: 0, stdout: JSON.stringify({ schemaVersion: 1, switched: true, from: 1, to: 2 }), stderr: '', timedOut: false };
        if (args[0] === 'export') return { exitCode: 0, stdout: JSON.stringify(claudeExport), stderr: '', timedOut: false };
        if (args[0] === 'remove') return { exitCode: 0, stdout: 'Removed #1', stderr: '', timedOut: false };
        return { exitCode: 0, stdout: 'ok', stderr: '', timedOut: false };
      },
    };

    const host = new MockHost();
    host.quickPickQueue = ['move', 'encrypted'];
    host.promptQueue = ['strong-pass-1', 'strong-pass-1'];
    host.pickedSaveFile = savePath;
    host.confirmResult = true;

    const client = new CcswapClient({ runner, platform: 'win32' });
    client.discover = () => ({ path: 'ccswap', kind: 'ccswap', isLegacyBinary: false, source: 'path' });
    const controller = new SidebarController(client, host, {
      platform: 'win32',
      storeEnv: { platform: 'win32', homeDir: dir, env: {} },
    });
    await controller.refresh();
    await controller.exportSessionsFlow({ provider: 'claude' });

    const saved = JSON.parse(readFileSync(savePath, 'utf8'));
    assert.equal(isEncryptedBundleObject(saved), true);
    const decrypted = decryptSessionBundle(saved, 'strong-pass-1');
    assert.equal(decrypted.providers.claude?.accounts[0]?.email, 'primary@acme.dev');
    assert.ok(calls.some((c) => c.args[0] === 'export' && c.args[1] === '-'));
    assert.ok(calls.some((c) => c.args[0] === 'remove' && c.args[1] === '1'));
    assert.ok(host.progressSteps.some((s) => /Removing account 1 of 1/i.test(s)));
    assert.ok(host.progressSteps.some((s) => /Refreshing/i.test(s)));
    // Ensure secret token never leaked into host logs or notices.
    assert.equal(host.logs.join(' ').includes('sk-ant-oat01-secret'), false);
    assert.equal(controller.getState().notices.map((n) => n.message).join(' ').includes('sk-ant-oat01-secret'), false);
    controller.dispose();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('importSessionsFlow decrypts bundle, imports Claude via stdin, force-activates, writes Codex + onboarding', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'swapdeck-ctrl-import-'));
  try {
    const bundlePath = join(dir, 'in.swapdeck');
    const claudeCfgPath = join(dir, '.claude.json');
    writeFileSync(claudeCfgPath, JSON.stringify({ theme: 'dark' }), 'utf8');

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
              email: 'alice@example.com',
              credentials: { claudeAiOauth: { accessToken: 'sk-ant-oat01-xyz', refreshToken: 'rt-xyz' } },
              config: { oauthAccount: { emailAddress: 'alice@example.com' } },
            },
          ],
        },
        codex: {
          activeAccountNumber: 1,
          accounts: [
            {
              number: 1,
              email: 'codex@acme.dev',
              accountId: 'acc-123',
              auth: { tokens: { access_token: 'tok-a', refresh_token: 'tok-r', account_id: 'acc-123' } },
            },
          ],
        },
      },
    };
    writeFileSync(bundlePath, JSON.stringify(encryptSessionBundle(bundle, 'my-secret-pw')), 'utf8');

    const calls: Array<{ args: string[]; stdin?: string }> = [];
    const runner: CliRunner = {
      async run(_bin, args, opts) {
        calls.push({ args, stdin: opts?.stdinText });
        if (args[0] === '--version') return { exitCode: 0, stdout: 'ccswap 1.11.1', stderr: '', timedOut: false };
        if (args[0] === '--help') return { exitCode: 0, stdout: HELP_V1_10_CCSWAP, stderr: '', timedOut: false };
        if (args[0] === 'list') return { exitCode: 0, stdout: v19List, stderr: '', timedOut: false };
        if (args[0] === 'import') return { exitCode: 0, stdout: '', stderr: 'Done: 1 imported, 0 overwritten, 0 skipped', timedOut: false };
        if (args[0] === 'switch') return { exitCode: 0, stdout: JSON.stringify({ schemaVersion: 1, switched: true, from: null, to: 1 }), stderr: '', timedOut: false };
        return { exitCode: 0, stdout: 'ok', stderr: '', timedOut: false };
      },
    };

    const host = new MockHost();
    host.pickedOpenFile = bundlePath;
    host.promptQueue = ['my-secret-pw'];
    host.quickPickQueue = ['overwrite'];
    host.confirmResult = true;

    const client = new CcswapClient({ runner, platform: 'linux' });
    client.discover = () => ({ path: '/mock/ccswap', kind: 'ccswap', isLegacyBinary: false, source: 'path' });
    const controller = new SidebarController(client, host, {
      platform: 'linux',
      storeEnv: { platform: 'linux', homeDir: dir, env: {} },
    });
    await controller.refresh();
    await controller.importSessionsFlow();

    const importCall = calls.find((c) => c.args[0] === 'import');
    assert.deepEqual(importCall?.args, ['import', '-', '--force']);
    assert.ok(importCall?.stdin?.includes('rt-xyz'));
    assert.ok(calls.some((c) => c.args[0] === 'switch' && c.args.includes('--force')));
    assert.ok(host.progressSteps.some((s) => /Loading Claude Code/i.test(s)));
    assert.ok(host.progressSteps.some((s) => /Loading Codex/i.test(s)));
    assert.ok(host.progressSteps.some((s) => /Refreshing/i.test(s)));

    const updatedClaudeCfg = JSON.parse(readFileSync(claudeCfgPath, 'utf8'));
    assert.equal(updatedClaudeCfg.theme, 'dark');
    assert.equal(updatedClaudeCfg.hasCompletedOnboarding, true);

    const codexAuth = JSON.parse(readFileSync(join(dir, '.codex', 'auth.json'), 'utf8'));
    assert.equal(codexAuth.tokens.refresh_token, 'tok-r');
    assert.match(readFileSync(join(dir, '.codex', 'config.toml'), 'utf8'), /^cli_auth_credentials_store = "file"/);
    controller.dispose();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('sendToWslFlow transfers bundle to selected distro and removes Windows accounts only after ok: true', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'swapdeck-ctrl-wsl-'));
  try {
    const calls: Array<{ args: string[] }> = [];
    const runner: CliRunner = {
      async run(_bin, args) {
        calls.push({ args });
        if (args[0] === '--version') return { exitCode: 0, stdout: 'ccswap 1.11.1', stderr: '', timedOut: false };
        if (args[0] === '--help') return { exitCode: 0, stdout: HELP_V1_10_CCSWAP, stderr: '', timedOut: false };
        if (args[0] === 'list') return { exitCode: 0, stdout: v19List, stderr: '', timedOut: false };
        if (args[0] === 'switch') return { exitCode: 0, stdout: JSON.stringify({ schemaVersion: 1, switched: true, from: 1, to: 2 }), stderr: '', timedOut: false };
        if (args[0] === 'export') {
          return {
            exitCode: 0,
            stdout: JSON.stringify({
              version: 1,
              activeAccountNumber: 1,
              accounts: [
                {
                  number: 1,
                  email: 'wsl@acme.dev',
                  credentials: { claudeAiOauth: { accessToken: 'a', refreshToken: 'r' } },
                  config: { oauthAccount: { emailAddress: 'wsl@acme.dev' } },
                },
              ],
            }),
            stderr: '',
            timedOut: false,
          };
        }
        if (args[0] === 'remove') return { exitCode: 0, stdout: 'Removed #1', stderr: '', timedOut: false };
        return { exitCode: 0, stdout: 'ok', stderr: '', timedOut: false };
      },
    };

    let sentToDistro: string | null = null;
    const host = new MockHost();
    host.quickPickQueue = ['Ubuntu-Work', 'move'];
    host.confirmResult = true;

    const client = new CcswapClient({ runner, platform: 'win32' });
    client.discover = () => ({ path: 'ccswap', kind: 'ccswap', isLegacyBinary: false, source: 'path' });
    const controller = new SidebarController(client, host, {
      platform: 'win32',
      storeEnv: { platform: 'win32', homeDir: dir, env: {} },
      listWslDistrosFn: async () => ['Ubuntu-Work', 'Ubuntu-DevOps'],
      importBundleToWslFn: async (distro) => {
        sentToDistro = distro;
        return {
          ok: true,
          claude: { imported: 1, overwritten: 0, skipped: 0, activatedSlot: 1, ccswapFound: true },
          warnings: [],
        };
      },
    });
    await controller.refresh();
    await controller.sendToWslFlow({ provider: 'claude' });

    assert.equal(sentToDistro, 'Ubuntu-Work');
    assert.ok(calls.some((c) => c.args[0] === 'remove' && c.args[1] === '1'));
    controller.dispose();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('exportSessionsFlow in Move mode rotates away when another account remains and clears live credentials when sole account moves', async () => {
  // Case A: Moving active #1 while #2 remains -> must switch to #2 BEFORE removing #1.
  const dirA = mkdtempSync(join(tmpdir(), 'swapdeck-move-rotate-'));
  try {
    const savePath = join(dirA, 'single.json');
    const order: string[] = [];
    const runner: CliRunner = {
      async run(_bin, args, opts) {
        if (args[0] === 'switch' || args[0] === 'remove') {
          order.push(`${args[0]}:${args[1]}:stdin=${(opts?.stdinText ?? '').trim()}`);
        }
        if (args[0] === '--version') return { exitCode: 0, stdout: 'ccswap 1.11.1', stderr: '', timedOut: false };
        if (args[0] === '--help') return { exitCode: 0, stdout: HELP_V1_10_CCSWAP, stderr: '', timedOut: false };
        if (args[0] === 'list') return { exitCode: 0, stdout: v19List, stderr: '', timedOut: false };
        if (args[0] === 'export') {
          return {
            exitCode: 0,
            stdout: JSON.stringify({
              version: 1,
              activeAccountNumber: 1,
              accounts: [
                {
                  number: 1,
                  email: 'primary@acme.dev',
                  credentials: { claudeAiOauth: { accessToken: 'a', refreshToken: 'r' } },
                  config: { oauthAccount: { emailAddress: 'primary@acme.dev' } },
                },
              ],
            }),
            stderr: '',
            timedOut: false,
          };
        }
        if (args[0] === 'switch') {
          return { exitCode: 0, stdout: JSON.stringify({ schemaVersion: 1, switched: true, from: 1, to: 2 }), stderr: '', timedOut: false };
        }
        if (args[0] === 'remove') return { exitCode: 0, stdout: 'Removed Account-1', stderr: '', timedOut: false };
        return { exitCode: 0, stdout: 'ok', stderr: '', timedOut: false };
      },
    };
    const host = new MockHost();
    host.quickPickQueue = ['move', 'plain'];
    host.pickedSaveFile = savePath;
    host.confirmResult = true;

    const client = new CcswapClient({ runner, platform: 'win32' });
    client.discover = () => ({ path: 'ccswap', kind: 'ccswap', isLegacyBinary: false, source: 'path' });
    const controller = new SidebarController(client, host, {
      platform: 'win32',
      storeEnv: { platform: 'win32', homeDir: dirA, env: {} },
    });
    await controller.refresh();
    await controller.exportSessionsFlow({ provider: 'claude', accountNumber: 1, label: 'primary' });

    assert.equal(order[0]?.startsWith('switch:2'), true, `Expected switch to #2 first, got: ${order.join(', ')}`);
    assert.equal(order[1], 'remove:1:stdin=y', `Expected stdin y confirmation on remove, got: ${order.join(', ')}`);
    controller.dispose();
  } finally {
    rmSync(dirA, { recursive: true, force: true });
  }

  // Case B: Moving sole Claude account clears live ~/.claude.json oauthAccount and ~/.claude/.credentials.json.
  const dirB = mkdtempSync(join(tmpdir(), 'swapdeck-move-sole-'));
  try {
    const savePath = join(dirB, 'sole.json');
    const claudeDir = join(dirB, '.claude');
    const { mkdirSync } = await import('node:fs');
    mkdirSync(claudeDir, { recursive: true });
    writeFileSync(
      join(dirB, '.claude.json'),
      JSON.stringify({ theme: 'light', oauthAccount: { emailAddress: 'sole@acme.dev' } }),
      'utf8',
    );
    writeFileSync(join(claudeDir, '.credentials.json'), JSON.stringify({ claudeAiOauth: { refreshToken: 'rt' } }), 'utf8');

    const soleList = JSON.stringify({
      schemaVersion: 1,
      providers: [
        {
          id: 'claude',
          label: 'Claude Code',
          activeAccountNumber: 1,
          capabilities: { switch: true, strategies: ['best'], disable: true, standby: true, autoSwitch: true, restartAfterSwitch: false, sessionMode: true },
          accounts: [
            { number: 1, email: 'sole@acme.dev', active: true, disabled: false, standby: false, usageStatus: 'ok', windows: [] },
          ],
        },
      ],
    });
    const runner: CliRunner = {
      async run(_bin, args) {
        if (args[0] === '--version') return { exitCode: 0, stdout: 'ccswap 1.11.1', stderr: '', timedOut: false };
        if (args[0] === '--help') return { exitCode: 0, stdout: HELP_V1_10_CCSWAP, stderr: '', timedOut: false };
        if (args[0] === 'list') return { exitCode: 0, stdout: soleList, stderr: '', timedOut: false };
        if (args[0] === 'export') {
          return {
            exitCode: 0,
            stdout: JSON.stringify({
              version: 1,
              activeAccountNumber: 1,
              accounts: [
                {
                  number: 1,
                  email: 'sole@acme.dev',
                  credentials: { claudeAiOauth: { accessToken: 'a', refreshToken: 'rt' } },
                  config: { oauthAccount: { emailAddress: 'sole@acme.dev' } },
                },
              ],
            }),
            stderr: '',
            timedOut: false,
          };
        }
        if (args[0] === 'remove') return { exitCode: 0, stdout: 'Removed Account-1', stderr: '', timedOut: false };
        return { exitCode: 0, stdout: 'ok', stderr: '', timedOut: false };
      },
    };
    const host = new MockHost();
    host.quickPickQueue = ['move', 'plain'];
    host.pickedSaveFile = savePath;
    host.confirmResult = true;

    const client = new CcswapClient({ runner, platform: 'linux' });
    client.discover = () => ({ path: '/mock/ccswap', kind: 'ccswap', isLegacyBinary: false, source: 'path' });
    const controller = new SidebarController(client, host, {
      platform: 'linux',
      storeEnv: { platform: 'linux', homeDir: dirB, env: {} },
    });
    await controller.refresh();
    await controller.exportSessionsFlow({ provider: 'claude', accountNumber: 1, label: 'sole' });

    const cfgAfter = JSON.parse(readFileSync(join(dirB, '.claude.json'), 'utf8'));
    assert.equal(cfgAfter.theme, 'light');
    assert.equal('oauthAccount' in cfgAfter, false);
    assert.throws(() => readFileSync(join(claudeDir, '.credentials.json'), 'utf8'));
    controller.dispose();
  } finally {
    rmSync(dirB, { recursive: true, force: true });
  }
});

test('checkAndUpgradeTool pauses running Auto-Switch during upgrade and resumes afterward', async () => {
  const runner = new MockRunner();
  const host = new MockHost();
  const client = new CcswapClient({ runner, platform: 'linux' });
  client.discover = () => ({ path: '/mock/ccswap', kind: 'ccswap', isLegacyBinary: false, source: 'path' });

  let stoppedBeforeUpgrade = false;
  const origRun = runner.run.bind(runner);
  runner.run = async (bin, args, opts) => {
    if (args[0] === 'upgrade') {
      stoppedBeforeUpgrade = runner.streamStopped >= 1;
    }
    return origRun(bin, args, opts);
  };

  const controller = new SidebarController(client, host, { ...ISOLATED, platform: 'linux' });
  await controller.refresh();
  await controller.handleMessage({ type: 'toggleAutoSwitch', provider: 'claude', enabled: true });
  assert.equal(controller.getState().autoSwitch.claude?.running, true);

  host.confirmResult = true;
  await controller.checkAndUpgradeTool();

  assert.equal(stoppedBeforeUpgrade, true, 'Auto-Switch should stop before running upgrade');
  assert.equal(controller.getState().autoSwitch.claude?.running, true, 'Auto-Switch should resume after upgrade');
  controller.dispose();
});

test('a changed Auto-Switch rule restarts the running loop, which reads its rules only at the start', async () => {
  const runner = new MockRunner();
  const client = new CcswapClient({ runner, platform: 'linux' });
  client.discover = () => ({ path: '/mock/ccswap', kind: 'ccswap', isLegacyBinary: false, source: 'path' });
  const controller = new SidebarController(client, new MockHost(), { ...ISOLATED, platform: 'linux' });
  await controller.refresh();
  let starts = 0;
  let savedAtStart = false;
  const saved = () => runner.calls.some((c) => c.args[0] === 'config' && c.args[1] === 'set' && c.args.includes('autoswitch.threshold'));
  const start = client.startAutoSwitchLoop.bind(client);
  client.startAutoSwitchLoop = (...args) => {
    starts += 1;
    savedAtStart = saved();
    return start(...args);
  };
  const change = (key: string, value: string) => controller.handleMessage({ type: 'setConfigDirect', key, value });

  await change('autoswitch.threshold', '95');
  assert.equal(starts, 0, 'it is not started when it was off');

  runner.calls.length = 0;
  await controller.handleMessage({ type: 'toggleAutoSwitch', provider: 'claude', enabled: true });
  await change('usage.resetGrants', 'true');
  assert.deepEqual([starts, runner.streamStopped], [1, 0], 'other settings leave it alone');
  await change('autoswitch.threshold', '99');
  assert.deepEqual([starts, runner.streamStopped, savedAtStart], [2, 1, true]);
  assert.equal(controller.getState().autoSwitch.claude?.running, true);
  controller.dispose();
});

test('foreground refresh(true) called during an in-flight background poll is queued and executed', async () => {
  const host = new MockHost();
  const runner = new MockRunner();
  let listCount = 0;
  let releaseFirstList: (() => void) | null = null;
  const firstListGate = new Promise<void>((resolve) => {
    releaseFirstList = resolve;
  });

  const origRun = runner.run.bind(runner);
  runner.run = async (bin, args, opts) => {
    if (args[0] === 'list') {
      listCount += 1;
      if (listCount === 2) {
        await firstListGate;
      }
    }
    return origRun(bin, args, opts);
  };

  const client = new CcswapClient({ runner, platform: 'linux' });
  client.discover = () => ({ path: '/mock/ccswap', kind: 'ccswap', isLegacyBinary: false, source: 'path' });
  const controller = new SidebarController(client, host, { ...ISOLATED, platform: 'linux' });
  await controller.refresh();
  assert.equal(listCount, 1);

  const bgPromise = controller.refresh(false, true);
  // Wait a microtask so background refresh enters list().
  await Promise.resolve();
  await Promise.resolve();
  const fgPromise = controller.refresh(true, false);

  releaseFirstList!();
  await Promise.all([bgPromise, fgPromise]);

  // listCount >= 3 proves the foreground refresh was NOT dropped while bgPromise was running.
  assert.ok(listCount >= 3, `Expected queued foreground refresh to run, got listCount=${listCount}`);
  controller.dispose();
});

test('setGroupOrder normalizes, persists, and survives controller restart', async () => {
  const host = new MockHost();
  const client = new CcswapClient({ runner: new MockRunner(), platform: 'linux' });
  client.discover = () => ({ path: '/mock/ccswap', kind: 'ccswap', isLegacyBinary: false, source: 'path' });
  const controller = new SidebarController(client, host, { ...ISOLATED, platform: 'linux' });

  await controller.handleMessage({
    type: 'setGroupOrder',
    groupOrder: ['active', 'ready', 'sign-in'],
  });
  assert.deepEqual(controller.getState().groupOrder, ['active', 'ready', 'sign-in', 'standby', 'attention']);
  assert.deepEqual(host.config.groupOrder, ['active', 'ready', 'sign-in', 'standby', 'attention']);
  controller.dispose();

  const reopened = new SidebarController(client, host, { ...ISOLATED, platform: 'linux' });
  assert.deepEqual(reopened.getState().groupOrder, ['active', 'ready', 'sign-in', 'standby', 'attention']);
  reopened.dispose();
});

test('warmupAccount runs warmup with progress, fetches Codex usage, refreshes, and logs success', async () => {
  const host = new MockHost();
  const runner = new MockRunner();
  const calls: string[][] = [];
  const origRun = runner.run.bind(runner);
  runner.run = async (bin, args, opts) => {
    calls.push(args);
    if (args[0] === 'codex' && args[1] === 'run') {
      return { exitCode: 0, stdout: 'hi', stderr: '', timedOut: false };
    }
    if (args[0] === 'codex' && args[1] === 'usage') {
      return { exitCode: 0, stdout: '{}', stderr: '', timedOut: false };
    }
    return origRun(bin, args, opts);
  };

  const client = new CcswapClient({ runner, platform: 'linux' });
  client.discover = () => ({ path: '/mock/ccswap', kind: 'ccswap', isLegacyBinary: false, source: 'path' });
  const controller = new SidebarController(client, host, { ...ISOLATED, platform: 'linux' });
  await controller.refresh();
  calls.length = 0;

  await controller.handleMessage({
    type: 'warmupAccount',
    provider: 'codex',
    accountNumber: 1,
    label: 'codex@example.com',
  });

  const warmupCall = calls.find((c) => c[0] === 'codex' && c[1] === 'run');
  assert.deepEqual(warmupCall, [
    'codex',
    'run',
    '1',
    '--',
    'exec',
    '--ephemeral',
    '--skip-git-repo-check',
    '--sandbox',
    'read-only',
    'hi',
  ]);
  assert.ok(
    calls.some((c) => c[0] === 'codex' && c[1] === 'usage'),
    'Expected fetchCodexUsage after Codex warmup',
  );
  assert.ok(
    calls.some((c) => c[0] === 'list'),
    'Expected account refresh after warmup',
  );
  assert.ok(
    controller.getState().notices.some((n) => n.severity === 'success' && n.message.includes('Warmed up #1')),
    'Expected success notice after warmup',
  );
  controller.dispose();
});

interface FakeRow {
  number: number;
  email: string;
  active?: boolean;
  usageStatus?: string;
  windows?: unknown[];
}

/** A CLI whose `list` reflects switches, so tests can check what is really active. */
function statefulSetup(options: {
  claude?: FakeRow[];
  codex?: FakeRow[];
  agy?: FakeRow[];
  platform?: NodeJS.Platform;
  onRun?: (args: string[]) => Partial<CliExecResult> | undefined;
  controller?: SidebarControllerOptions;
}) {
  const rows: Record<string, FakeRow[]> = {
    claude: options.claude ?? [],
    codex: options.codex ?? [],
    agy: options.agy ?? [],
  };
  const calls: string[][] = [];
  const timeouts = new Map<string, number | undefined>();
  const setActive = (provider: string, number: number) => {
    for (const row of rows[provider]) row.active = row.number === number;
  };
  const runner: CliRunner = {
    async run(_bin, args, opts) {
      calls.push(args);
      timeouts.set(args.join(' '), opts?.timeoutMs);
      const reply = (stdout: string, extra: Partial<CliExecResult> = {}): CliExecResult => ({
        exitCode: 0,
        stdout,
        stderr: '',
        timedOut: false,
        ...extra,
      });
      const custom = options.onRun?.(args);
      if (custom) return reply('', custom);
      if (args[0] === '--version') return reply('ccswap 1.11.1');
      if (args[0] === '--help') return reply(HELP_V1_10_CCSWAP);
      if (args[0] === 'list') {
        return reply(
          JSON.stringify({
            schemaVersion: 1,
            providers: Object.entries(rows).map(([id, accounts]) => ({
              id,
              label: id,
              schemaVersion: 1,
              capabilities: { switch: true, strategies: [], disable: true, autoSwitch: id !== 'agy', restartAfterSwitch: id !== 'claude', sessionMode: true },
              activeAccountNumber: accounts.find((a) => a.active)?.number ?? null,
              error: id === 'agy' ? 'Native Antigravity switching requires macOS Keychain or an SSH file backend' : null,
              accounts: accounts.map((a) => ({ usageStatus: 'ok', windows: [], ...a })),
            })),
          }),
        );
      }
      const sw = args.indexOf('switch');
      if (sw === 0 || sw === 1) {
        setActive(sw === 0 ? 'claude' : args[0], Number(args[sw + 1]));
        return reply(JSON.stringify({ schemaVersion: 1, switched: true, from: null, to: Number(args[sw + 1]) }));
      }
      return reply('ok');
    },
  };
  const home = mkdtempSync(join(tmpdir(), 'swapdeck-state-'));
  const platform = options.platform ?? 'linux';
  const host = new MockHost();
  host.config.enabledProviders = ['claude', 'codex', 'agy'];
  const client = new CcswapClient({ runner, platform });
  client.discover = () => ({ path: '/mock/ccswap', kind: 'ccswap', isLegacyBinary: false, source: 'path' });
  client.inspectAiTools = () =>
    (['claude', 'codex', 'agy'] as const).map((id) => ({ id, name: id, installed: true, path: `/bin/${id}`, installCommand: '' }));
  const controller = new SidebarController(client, host, {
    platform,
    storeEnv: { platform, homeDir: home, env: {} },
    agyAccounts: null,
    ...options.controller,
  });
  const messages = () => controller.getState().notices.map((n) => `${n.severity}: ${n.message}`);
  const dispose = () => {
    controller.dispose();
    rmSync(home, { recursive: true, force: true });
  };
  return { controller, host, calls, timeouts, rows, setActive, home, messages, dispose };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

function fakeCodexAuth(email: string, refresh: string): string {
  const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');
  return JSON.stringify({
    auth_mode: 'chatgpt',
    tokens: { id_token: `${b64({})}.${b64({ email })}.s`, access_token: 'at', refresh_token: refresh, account_id: `ws-${email}` },
    last_refresh: '2026-12-23T00:00:00Z',
  });
}

test('re-authenticating the active Claude account signs in live and saves it', async () => {
  const s = statefulSetup({ claude: [{ number: 1, email: 'me@x.dev', active: true, usageStatus: 'relogin_required' }] });
  try {
    await s.controller.refresh();
    await s.controller.handleMessage({ type: 'reloginAccount', provider: 'claude', accountNumber: 1, label: 'me' });
    assert.deepEqual(s.host.terminals[0].args.slice(2), ['/bin/claude', 'auth', 'login', '--email', 'me@x.dev']);

    s.host.terminals[0].onClosed?.(undefined);
    await settle();
    const saves = () => s.calls.filter((c) => c[0] === 'add').length;
    assert.equal(saves(), 1, 'only the login in use before the sign-in is saved');

    s.host.terminals[0].onClosed?.(0);
    await settle();
    assert.equal(saves(), 2);
    assert.ok(s.messages().some((m) => m.startsWith('success: Renewed the sign-in for #1')));
  } finally {
    s.dispose();
  }
});

test('Codex browser login adds an account without touching the live one and cleans up', async () => {
  const s = statefulSetup({ codex: [{ number: 1, email: 'a@x.dev', active: true }] });
  try {
    const live = join(s.home, '.codex', 'auth.json');
    mkdirSync(join(s.home, '.codex'), { recursive: true });
    writeFileSync(live, fakeCodexAuth('a@x.dev', 'rt-a'));
    await s.controller.refresh();
    await s.controller.handleMessage({ type: 'loginAccount', provider: 'codex' });
    const term = s.host.terminals[0];
    assert.deepEqual(term.args.slice(-2), ['/bin/codex', 'login']);
    const dir = term.env?.CODEX_HOME ?? '';
    assert.notEqual(dir, join(s.home, '.codex'));
    assert.match(readFileSync(join(dir, 'config.toml'), 'utf8'), /"file"/);

    writeFileSync(join(dir, 'auth.json'), fakeCodexAuth('b@x.dev', 'rt-b'));
    term.onClosed?.(0);
    await settle();
    assert.equal(JSON.parse(readFileSync(live, 'utf8')).tokens.refresh_token, 'rt-a');
    assert.equal(existsSync(dir), false, 'temporary login files must be removed');
    assert.ok(s.messages().some((m) => m.includes('(b@x.dev)')));
  } finally {
    s.dispose();
  }
});

test('Codex tab is never opened as an account it is not running on', async () => {
  const s = statefulSetup({ codex: [{ number: 1, email: 'a@x.dev', active: true }, { number: 2, email: 'b@x.dev' }] });
  try {
    s.host.activeExtensions.add('codex');
    await s.controller.refresh();
    const open = { type: 'openSession', provider: 'codex', accountNumber: 2, label: 'b', target: 'vscode-chat' } as const;

    s.host.quickPickQueue = [undefined];
    await s.controller.handleMessage(open);
    assert.deepEqual(s.host.openedIdeSessions, []);
    assert.deepEqual(s.host.quickPickCalls.at(-1)?.values, ['new-window', 'reload']);
    assert.equal(s.controller.getState().ideReload[0].loadedLabel, '#1 a@x.dev');

    s.host.quickPickQueue = ['reload'];
    await s.controller.handleMessage(open);
    assert.equal(s.host.reloads, 1);

    // A second window leaves this one alone, and the choice sticks across polls.
    s.host.quickPickQueue = ['new-window'];
    await s.controller.handleMessage(open);
    assert.deepEqual([s.host.newWindows, s.host.reloads], [1, 1]);
    await s.controller.refresh(false, true);
    assert.equal(s.controller.getState().ideReload[0].dismissed, true);
    assert.deepEqual(s.host.openedIdeSessions, []);

    // Going back to the account the extension loaded needs no reload.
    await s.controller.handleMessage({ ...open, accountNumber: 1, label: 'a' });
    assert.deepEqual(s.controller.getState().ideReload, []);
    assert.deepEqual(s.host.openedIdeSessions, ['codex']);
  } finally {
    s.dispose();
  }
});

test('a failed switch never opens a session under the requested name', async () => {
  const s = statefulSetup({
    codex: [{ number: 1, email: 'a@x.dev', active: true }, { number: 2, email: 'b@x.dev' }],
    onRun: (args) => (args[1] === 'switch' ? { exitCode: 1, stderr: 'Error: login changed; retry' } : undefined),
  });
  try {
    await s.controller.refresh();
    await s.controller.handleMessage({ type: 'openSession', provider: 'codex', accountNumber: 2, label: 'b', target: 'vscode-chat' });
    assert.deepEqual(s.host.openedIdeSessions, []);
    assert.ok(s.messages().some((m) => m.startsWith('error: Switching codex to #2')));
  } finally {
    s.dispose();
  }
});

test('a switch made elsewhere offers one reload, not one per poll', async () => {
  const s = statefulSetup({ codex: [{ number: 1, email: 'a@x.dev', active: true }, { number: 2, email: 'b@x.dev' }] });
  try {
    s.host.activeExtensions.add('codex');
    await s.controller.refresh();
    s.setActive('codex', 2);
    await s.controller.refresh(false, true);
    await s.controller.refresh(false, true);
    assert.equal(s.host.reloadOffers.length, 1);
    assert.match(s.host.reloadOffers[0], /#2 b@x\.dev.*#1 a@x\.dev/);
  } finally {
    s.dispose();
  }
});

test('Codex quota checks are throttled, not killed early, and expose dead logins', async () => {
  const s = statefulSetup({
    codex: [{ number: 1, email: 'a@x.dev', active: true }, { number: 2, email: 'b@x.dev', usageStatus: 'unavailable' }],
    onRun: (args) =>
      args[1] === 'usage'
        ? { stdout: JSON.stringify({ accounts: [{ number: 2, error: "Codex refresh token is expired, revoked, or already used; run 'codex login'" }] }) }
        : undefined,
  });
  try {
    for (let i = 0; i < 5; i += 1) await s.controller.refresh(false, true);
    assert.equal(s.calls.filter((c) => c[1] === 'usage').length, 1);
    const rows = s.controller.getState().snapshot?.providers.find((p) => p.id === 'codex')?.accounts;
    assert.deepEqual(rows?.map((a) => a.usageStatus), ['ok', 'relogin_required']);
    for (const [args, ms] of s.timeouts) {
      if (/^list|usage/.test(args)) assert.ok((ms ?? 0) >= 120_000, `${args} may renew a login and must not be cut short`);
    }
  } finally {
    s.dispose();
  }
});

test('an active login that Claude Code deleted asks for a sign-in, and says so once', async () => {
  const rows: FakeRow[] = [{ number: 1, email: 'a@x.dev', active: true, usageStatus: 'no_credentials' }, { number: 2, email: 'b@x.dev' }];
  const s = statefulSetup({ claude: rows });
  const warnings: string[] = [];
  s.host.showWarning = (message?: string) => void warnings.push(message ?? '');
  try {
    await s.controller.refresh();
    await s.controller.refresh();
    assert.equal(s.controller.getState().snapshot?.providers[0].accounts[0].usageStatus, 'relogin_required');
    assert.equal(warnings.length, 1);
    assert.match(warnings[0], /a@x\.dev was signed out/);
    assert.match(s.host.lastStatusBar?.text ?? '', /sign-in required/);

    rows[0].usageStatus = 'ok';
    await s.controller.refresh();
    rows[0].usageStatus = 'no_credentials';
    await s.controller.refresh();
    assert.equal(warnings.length, 2, 'a second loss is a new event');
  } finally {
    s.dispose();
  }
});

test('a briefly expired token is not reported as a lost login', async (t) => {
  const s = statefulSetup({ claude: [{ number: 1, email: 'a@x.dev', active: true, usageStatus: 'token_expired' }] });
  try {
    t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
    const status = () => s.controller.getState().snapshot?.providers[0].accounts[0].usageStatus;
    await s.controller.refresh();
    assert.equal(status(), 'token_expired');
    t.mock.timers.tick(11 * 60_000);
    await s.controller.refresh();
    assert.equal(status(), 'relogin_required');
  } finally {
    s.dispose();
  }
});

test('loading a Claude file saves the outgoing login instead of forcing over it', async () => {
  const s = statefulSetup({ claude: [{ number: 1, email: 'old@x.dev', active: true }, { number: 2, email: 'new@x.dev' }] });
  try {
    const file = join(s.home, 'in.json');
    writeFileSync(file, JSON.stringify({ version: 1, activeAccountNumber: 1, accounts: [{ number: 1, email: 'new@x.dev', credentials: {}, config: {} }] }));
    s.host.pickedOpenFile = file;
    s.host.quickPickQueue = ['overwrite'];
    await s.controller.refresh();
    await s.controller.importSessionsFlow();
    const switches = s.calls.filter((c) => c[0] === 'switch');
    assert.deepEqual(switches, [['switch', '2', '--json']]);
  } finally {
    s.dispose();
  }
});

test('Antigravity works on Windows: active account, switch, browser login and quota', async () => {
  const login = (email: string) =>
    JSON.stringify({ auth_method: 'consumer', id_token_email: email, token: { access_token: 'a', refresh_token: `rt-${email}` } });
  const vault = new Map([['gemini:antigravity', login('one@gmail.com')]]);
  const home = mkdtempSync(join(tmpdir(), 'swapdeck-agy-ctl-'));
  const ideProfiles: string[] = [];
  const agy = new AgyAccounts(
    { read: async (t) => vault.get(t) ?? null, write: async (t, _u, v) => void vault.set(t, v) },
    { platform: 'win32', homeDir: home, env: {} },
  );
  const s = statefulSetup({
    platform: 'win32',
    agy: [{ number: 1, email: 'one@gmail.com', usageStatus: 'unavailable' }, { number: 2, email: 'two@gmail.com', usageStatus: 'unavailable' }],
    controller: { agyAccounts: agy, detectAgyDesktop: () => null,
      detectAgyIde: () => ({ kind: 'desktop-app', path: 'ide.exe' }),
      launchAgyIde: (_exe, profile) => {
        ideProfiles.push(profile);
        return { pid: 1 };
      },
    },
  });
  try {
    await s.controller.handleMessage({ type: 'addCurrentAccount', provider: 'agy' });
    agy.save({ email: 'two@gmail.com', document: JSON.parse(login('two@gmail.com')) });
    await s.controller.refresh();
    const section = () => s.controller.getState().snapshot?.providers.find((p) => p.id === 'agy');
    assert.equal(section()?.error, null);
    assert.equal(section()?.activeAccountNumber, 1);
    assert.ok(s.calls.some((c) => c.join(' ') === 'agy usage --json'));

    // The IDE has its own login: opening it must not switch or claim the shared one.
    await s.controller.handleMessage({ type: 'openSession', provider: 'agy', accountNumber: 2, label: 'two', target: 'agy-ide' });
    assert.match(ideProfiles[0], /two@gmail\.com$/);
    assert.equal(section()?.activeAccountNumber, 1);

    await s.controller.handleMessage({ type: 'switchAccount', provider: 'agy', accountNumber: 2, label: 'two' });
    assert.equal(section()?.activeAccountNumber, 2);
    assert.equal(s.calls.some((c) => c[0] === 'agy' && c[1] === 'switch'), false);

    await s.controller.handleMessage({ type: 'loginAccount', provider: 'agy' });
    const term = s.host.terminals[0];
    assert.equal(term.env?.AGY_CLI_FORCE_FILE_TOKEN_STORAGE, '1');
    // The browser starts from this terminal and needs the real home to find its profile.
    assert.equal(term.env?.USERPROFILE ?? term.env?.HOME, undefined);
    await s.controller.handleMessage({ type: 'loginAccount', provider: 'agy' });
    assert.equal(s.host.terminals.length, 1, 'one Antigravity sign-in at a time');
    const tokenDir = join(s.home, '.gemini', 'antigravity-cli');
    mkdirSync(tokenDir, { recursive: true });
    writeFileSync(join(tokenDir, 'antigravity-oauth-token'), login('three@gmail.com'));
    term.onClosed?.(0);
    await settle();
    assert.ok(s.messages().some((m) => m.includes('#3 (three@gmail.com)')));
    assert.equal(existsSync(join(tokenDir, 'antigravity-oauth-token')), false, 'the token file must not stay behind');
    assert.equal(JSON.parse(vault.get('gemini:antigravity') ?? '{}').id_token_email, 'two@gmail.com');
  } finally {
    s.dispose();
    rmSync(home, { recursive: true, force: true });
  }
});

test('terminalCommand starts npm shims through PowerShell with safe quoting', () => {
  assert.deepEqual(terminalCommand('C:\\x\\claude.exe', ['login'], 'win32'), { command: 'C:\\x\\claude.exe', args: ['login'] });
  const shim = terminalCommand("C:\\it's\\codex.cmd", ['login', '--email', "a'b@x.dev"], 'win32');
  assert.equal(shim.command, 'powershell.exe');
  assert.equal(shim.args.at(-1), "& 'C:\\it''s\\codex.cmd' 'login' '--email' 'a''b@x.dev'; exit $LASTEXITCODE");
});

test('a window that reset since its reading stops showing the old usage', async () => {
  const past = new Date(Date.now() - 60_000).toISOString();
  const future = new Date(Date.now() + 3_600_000).toISOString();
  const s = statefulSetup({
    claude: [
      {
        number: 5,
        email: 'a@x.dev',
        active: true,
        windows: [
          { id: '5h', label: '5h', pct: 96, resetsAt: past, clock: '12:50' },
          { id: '7d', label: '7d', pct: 89, resetsAt: future, countdown: '1h' },
        ],
      },
    ],
  });
  try {
    await s.controller.refresh();
    const [five, week] = s.controller.getState().snapshot?.providers[0].accounts[0].windows ?? [];
    assert.deepEqual([five.pct, five.elapsed, five.clock], [0, true, null]);
    assert.deepEqual([week.pct, week.elapsed, week.countdown], [89, undefined, '1h']);
    assert.match(s.host.lastStatusBar?.text ?? '', / 0% used/);
    assert.equal(s.host.lastStatusBar?.state, 'ok');
    assert.equal(settleElapsedWindow({ ...week, resetsAt: null }, Date.now()).pct, 89);
  } finally {
    s.dispose();
  }
});

test('Codex is asked for new usage once a limit resets, and not while readings are good', async () => {
  const at = (ms: number) => new Date(Date.now() + ms).toISOString();
  const window = { id: '5h', label: '5h', pct: 90, resetsAt: at(3_600_000) };
  const s = statefulSetup({ codex: [{ number: 1, email: 'a@x.dev', active: true, windows: [window] }] });
  const checks = () => s.calls.filter((c) => c[1] === 'usage').length;
  try {
    await s.controller.refresh(false, true);
    assert.equal(checks(), 0);
    window.resetsAt = at(-1_000);
    await s.controller.refresh(false, true);
    await s.controller.refresh(false, true);
    assert.equal(checks(), 1);
  } finally {
    s.dispose();
  }
});

test('a dragged account order is saved, survives refresh and slot moves, and puts new accounts last', async () => {
  const s = statefulSetup({
    claude: [{ number: 1, email: 'a@x.dev', active: true }, { number: 2, email: 'b@x.dev' }, { number: 3, email: 'c@x.dev' }],
  });
  const shown = () => s.controller.getState().snapshot?.providers[0].accounts.map((a) => a.email[0]).join('');
  try {
    await s.controller.refresh();
    await s.controller.handleMessage({ type: 'setAccountOrder', provider: 'claude', accountNumbers: [3, 1, 2] });
    assert.equal(shown(), 'cab');
    assert.equal(s.host.config.sortOrder, 'custom');
    s.rows.claude = [{ number: 1, email: 'c@x.dev' }, { number: 2, email: 'b@x.dev' }, { number: 3, email: 'a@x.dev', active: true }, { number: 4, email: 'd@x.dev' }];
    await s.controller.refresh();
    assert.equal(shown(), 'cabd');
    await s.controller.handleMessage({ type: 'setSortOrder', sortOrder: 'default' });
    assert.equal(shown(), 'cbad');
    assert.equal(s.host.config.sortOrder, 'default', 'the sort choice must survive a restart');
  } finally {
    s.dispose();
  }
});

test('a window reload returns to the AI tool that was open', async () => {
  const s = statefulSetup({ claude: [{ number: 1, email: 'c@x.dev', active: true }], agy: [{ number: 1, email: 'a@gmail.com' }] });
  const client = new CcswapClient({ runner: new MockRunner(), platform: 'linux' });
  const reopen = () => {
    const controller = new SidebarController(client, s.host, { ...ISOLATED, platform: 'linux', agyAccounts: null });
    controller.onConfigChanged();
    const { selectedProvider, homeOpen } = controller.getState();
    void controller.dispose();
    return homeOpen ? 'home' : selectedProvider;
  };
  try {
    assert.equal(reopen(), 'home', 'the overview opens first');
    await s.controller.refresh();
    await s.controller.handleMessage({ type: 'selectProvider', providerId: 'agy' });
    assert.equal(reopen(), 'agy', 'also before the first account list arrives');
    await s.controller.handleMessage({ type: 'showHome' });
    assert.equal(reopen(), 'home');
    await s.controller.handleMessage({ type: 'selectProvider', providerId: 'agy' });
    s.host.config.enabledProviders = ['claude', 'codex'];
    assert.equal(reopen(), 'claude', 'a tool that was turned off is not reopened');
  } finally {
    s.dispose();
  }
});

test('a warm-up shows its timer at once and gives way to the next real reading', async (t) => {
  const started = Date.UTC(2026, 11, 29, 22, 52, 3);
  t.mock.timers.enable({ apis: ['Date'], now: started });
  const at = (ms: number) => new Date(Date.now() + ms).toISOString();
  const row = {
    number: 4,
    email: 'idle@x.dev',
    usageFetchedAt: at(-120_000),
    windows: [{ id: '5h', label: '5h', pct: 0 }, { id: '7d', label: '7d', pct: 95, resetsAt: at(7_200_000) }] as Record<string, unknown>[],
  };
  const s = statefulSetup({ claude: [{ number: 5, email: 'me@x.dev', active: true }, row] });
  const five = () => s.controller.getState().snapshot?.providers[0].accounts.find((a) => a.number === 4)?.windows[0];
  try {
    await s.controller.refresh();
    assert.equal(five()?.countdown, null);
    await s.controller.handleMessage({ type: 'warmupAccount', provider: 'claude', accountNumber: 4, label: 'idle' });
    // Claude counts from the last full ten minutes, so the estimate already shows the real time.
    const left = () => Math.floor((Math.floor(started / 600_000) * 600_000 + 18_000_000 - Date.now()) / 60_000);
    const estimate = () => `~${Math.floor(left() / 60)}h ${left() % 60}m`;
    assert.equal(five()?.countdown, estimate());
    assert.equal(Date.parse(five()?.resetsAt ?? '') % 600_000, 0);

    const resetsAt = five()?.resetsAt;
    t.mock.timers.tick(9 * 60_000);
    await s.controller.handleMessage({ type: 'warmupAccount', provider: 'claude', accountNumber: 4, label: 'idle' });
    assert.equal(five()?.resetsAt, resetsAt, 'a second warm-up does not push the timer back');

    row.usageFetchedAt = at(1_000);
    row.windows[0] = { id: '5h', label: '5h', pct: 1, resetsAt: at(17_000_000), countdown: '4h 43m' };
    await s.controller.refresh();
    assert.equal(five()?.countdown, '4h 43m');
  } finally {
    s.dispose();
  }
});

test('a 24-hour Codex limit is not called 5h, even near its end', async () => {
  const at = (ms: number) => new Date(Date.now() + ms).toISOString();
  const row = { number: 2, email: 'free@x.dev', active: true, usageFetchedAt: at(0), windows: [{ id: '5h', label: '5h', pct: 0, resetsAt: at(86_000_000) }] };
  const plus = { number: 1, email: 'plus@x.dev', usageFetchedAt: at(0), windows: [{ id: '5h', label: '5h', pct: 0, resetsAt: at(18_000_000) }] };
  const s = statefulSetup({ codex: [row, plus] });
  const labels = () => s.controller.getState().snapshot?.providers.find((p) => p.id === 'codex')?.accounts.map((a) => a.windows[0].label);
  try {
    await s.controller.refresh();
    assert.deepEqual(labels(), ['24h', '5h']);
    row.windows[0].resetsAt = at(3_600_000);
    await s.controller.refresh();
    assert.deepEqual(labels(), ['24h', '5h']);
  } finally {
    s.dispose();
  }
});

test('on a Mac, Codex in a terminal switches first because ccswap runs only the active account', async () => {
  for (const platform of ['darwin', 'linux'] as const) {
    const s = statefulSetup({ platform, codex: [{ number: 1, email: 'a@x.dev', active: true }, { number: 2, email: 'b@x.dev' }] });
    try {
      await s.controller.refresh();
      await s.controller.handleMessage({ type: 'openSession', provider: 'codex', accountNumber: 2, label: 'b', target: 'terminal-run' });
      assert.equal(s.calls.some((c) => c[1] === 'switch'), platform === 'darwin');
      assert.deepEqual(s.host.terminals[0].args, ['codex', 'run', '2']);
    } finally {
      s.dispose();
    }
  }
});

test('a failed Claude sign-in keeps its reason on screen', { timeout: 20_000 }, async () => {
  const run = signInCommand(process.execPath, ['-e', 'console.log(4321); process.exit(3)'], process.platform);
  const res = await new NodeCliRunner().run(run.command, run.args, { stdinText: '\n' });
  assert.equal(res.exitCode, 3);
  assert.match(res.stdout, /4321/);
  const ok = signInCommand(process.execPath, ['-e', 'process.exit(0)'], process.platform);
  assert.equal((await new NodeCliRunner().run(ok.command, ok.args)).exitCode, 0);
});

test('a sign-in the provider refuses is explained in a notification with its link', async () => {
  const s = statefulSetup({ codex: [{ number: 1, email: 'a@x.dev', active: true }] });
  const attempt = async (output: string, exitCode: number | null) => {
    await s.controller.handleMessage({ type: 'loginAccount', provider: 'codex' });
    const term = s.host.terminals.at(-1);
    const dir = term?.env?.CODEX_HOME ?? '';
    if (exitCode !== null) {
      writeFileSync(join(dir, 'output.txt'), output);
      writeFileSync(join(dir, 'exit-code.txt'), String(exitCode));
    }
    term?.onClosed?.(0);
    await settle();
    assert.equal(existsSync(dir), false, 'the output holds one-time links and must not stay behind');
  };
  try {
    await s.controller.refresh();
    const url = 'https://accounts.google.com/v3/signin/continue?plt=ONE_TIME_CODE';
    await attempt(`Opening your browser...\n  https://accounts.google.com/o/oauth2/auth?state=x\nError: Account verification is required. Verify your account to continue.Alternatively, try another. (${url})\n`, 1);
    assert.equal(s.host.linkErrors[0].url, url);
    assert.match(s.host.linkErrors[0].message, /did not add the account\. Account verification is required\. Verify your account to continue\. Alternatively, try another\.$/);
    assert.equal(JSON.stringify([s.controller.getState().notices, s.host.logs]).includes('ONE_TIME_CODE'), false);

    await attempt('Error: denied (https://evil.example/google.com)', 1);
    assert.equal(s.host.linkErrors.length, 1, 'only the provider can be linked');
    assert.match(s.host.errors.at(-1) ?? '', /denied$/);
    await attempt('done', 0);
    assert.match(s.host.errors.at(-1) ?? '', /saved no login/);
    const shown = s.host.errors.length;
    await attempt('', null);
    assert.equal(s.host.errors.length, shown, 'closing the terminal is not an error');
  } finally {
    s.dispose();
  }
});

test('recordedSignIn captures both output streams and the exit code', { timeout: 20_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), "swapdeck-it's-"));
  try {
    const cli = join(dir, 'cli.mjs');
    writeFileSync(cli, "console.log('Waiting…'); console.error('Error: not allowed é'); process.exit(4);");
    const run = recordedSignIn(process.execPath, [cli], dir, process.platform);
    const res = await new NodeCliRunner().run(run.command, run.args);
    assert.equal(res.exitCode, 0);
    assert.match(res.stdout, /Waiting/);
    assert.deepEqual(readSignInReport(dir), { exitCode: 4, reason: 'not allowed é', link: null });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('Antigravity follows a switch by itself, so no reload is offered', async () => {
  const s = statefulSetup({ agy: [{ number: 1, email: 'a@gmail.com', active: true }, { number: 2, email: 'b@gmail.com' }] });
  try {
    s.host.activeExtensions.add('agy');
    await s.controller.refresh();
    s.setActive('agy', 2);
    await s.controller.refresh();
    assert.deepEqual([s.host.reloadOffers, s.controller.getState().ideReload], [[], []]);

    s.host.openAgyChat = 'chat-7';
    await s.controller.handleMessage({ type: 'switchAccount', provider: 'agy', accountNumber: 1, label: 'a' });
    s.host.openAgyChat = null; // The extension resets.
    await new Promise((resolve) => setTimeout(resolve, 2_200));
    assert.equal(s.host.openAgyChat, 'chat-7');
    assert.deepEqual(s.host.agyFollowed, ['b@gmail.com', 'a@gmail.com']);
  } finally {
    s.dispose();
  }
});

test('the open Codex tab follows a switch without a reload, and falls back when it cannot', async () => {
  const s = statefulSetup({ codex: [{ number: 1, email: 'a@x.dev', active: true }, { number: 2, email: 'b@x.dev' }] });
  const live = join(s.home, '.codex', 'auth.json');
  mkdirSync(join(s.home, '.codex'), { recursive: true });
  const signIn = (number: number, email: string) => {
    s.setActive('codex', number);
    writeFileSync(live, fakeCodexAuth(email, 'rt'));
  };
  const followed: string[] = [];
  let answer: Promise<FollowResult> = Promise.resolve('switched');
  s.host.codexEngine = {
    busy: false,
    attach: () => true,
    follow: (login) => {
      followed.push(login.accountId);
      return answer;
    },
  };
  try {
    signIn(1, 'a@x.dev');
    s.host.activeExtensions.add('codex');
    await s.controller.refresh();

    signIn(2, 'b@x.dev');
    await s.controller.refresh();
    await settle();
    assert.deepEqual(followed, ['ws-b@x.dev']);
    assert.deepEqual([s.controller.getState().ideReload, s.host.reloadOffers], [[], []]);
    assert.ok(s.messages().some((m) => m.includes('The open Codex tab now uses #2')));

    // While a reply runs, polls must not ask again or offer a reload.
    let finish: (r: FollowResult) => void = () => {};
    answer = new Promise((resolve) => (finish = resolve));
    signIn(1, 'a@x.dev');
    await s.controller.refresh(false, true);
    await s.controller.refresh(false, true);
    assert.equal(s.controller.getState().ideReload[0].following, true);
    assert.deepEqual([followed.length, s.host.reloadOffers.length], [2, 0]);
    finish('failed');
    await settle();
    await s.controller.refresh(false, true);
    assert.equal(s.controller.getState().ideReload[0].following, false);
    assert.deepEqual([followed.length, s.host.reloadOffers.length], [2, 1]);

    // The file must match the active account before its login is handed over.
    s.setActive('codex', 2);
    await s.controller.refresh();
    assert.equal(followed.length, 2);
  } finally {
    s.dispose();
  }
});

test('a switch shows at once and an older listing cannot undo it', async () => {
  let release: (() => void) | null = null;
  const s = statefulSetup({ claude: [{ number: 1, email: 'a@x.dev', active: true }, { number: 2, email: 'b@x.dev' }] });
  const active = () => s.controller.getState().snapshot?.providers[0].accounts.find((a) => a.active)?.number;
  try {
    await s.controller.refresh();
    const client = (s.controller as unknown as { client: CcswapClient }).client;
    const list = client.list.bind(client);
    client.list = async (...args) => {
      const result = await list(...args);
      await new Promise<void>((resolve) => (release = resolve));
      return result;
    };
    const polling = s.controller.refresh(false, true);
    await settle();
    await s.controller.handleMessage({ type: 'switchAccount', provider: 'claude', accountNumber: 2, label: 'b' });
    assert.equal(active(), 2, 'before any new listing arrives');
    const seen = new Set<number | undefined>();
    client.list = list;
    (release as unknown as () => void)();
    for (let i = 0; i < 10; i += 1) {
      seen.add(active());
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    await polling;
    assert.deepEqual([...seen], [2]);
  } finally {
    s.dispose();
  }
});

test('devices can be connected only with a ccswap that keeps renewed logins', async () => {
  const home = mkdtempSync(join(tmpdir(), 'swapdeck-devices-'));
  const runner = new MockRunner();
  const run = runner.run.bind(runner);
  runner.run = async (bin, args, options) => (args[0] === '--help' ? { exitCode: 0, stdout: HELP_V1_10_CCSWAP, stderr: '', timedOut: false } : run(bin, args, options));
  const make = (version: string) => {
    runner.nextUpgradeVersion = version;
    const client = new CcswapClient({ runner, platform: 'linux' });
    client.discover = () => ({ path: '/usr/local/bin/ccswap', kind: 'ccswap', isLegacyBinary: false, source: 'path' });
    return new SidebarController(client, new MockHost(), {
      platform: 'linux',
      storeEnv: { platform: 'linux', homeDir: home, env: {} },
      deviceSync: { bind: '127.0.0.1', broadcast: false, ports: [], pairPorts: [], name: 'Desk' },
    });
  };
  const old = make('ccswap 1.14.0');
  const current = make('ccswap 1.15.0');
  try {
    runner.nextUpgradeVersion = 'ccswap 1.14.0';
    await old.refresh();
    assert.equal(old.getState().devices, null);
    await old.handleMessage({ type: 'connectDevice' });
    assert.equal(old.getState().devices, null);

    runner.nextUpgradeVersion = 'ccswap 1.15.0';
    await current.refresh();
    assert.deepEqual(current.getState().devices?.peers, []);
    await current.handleMessage({ type: 'connectDevice' });
    assert.equal(current.getState().activeTab, 'system');
    assert.equal(current.getState().devices?.pairing?.stage, 'search');
    await current.handleMessage({ type: 'cancelConnect' });
    assert.equal(current.getState().devices?.pairing, null);
  } finally {
    await Promise.all([old.dispose(), current.dispose()]);
    rmSync(home, { recursive: true, force: true });
  }
});

test('Auto-Switch acts at once on the limits Claude Code reports', async () => {
  const home = mkdtempSync(join(tmpdir(), 'swapdeck-livectl-'));
  const store = { platform: 'linux' as const, homeDir: home, env: {} };
  const inHours = (hours: number) => new Date(Date.now() + hours * 3600_000).toISOString();
  const account = (number: number, active: boolean, pct: number, reset: number) => ({
    number, email: `a${number}@x.dev`, active, usageStatus: 'ok', usageFetchedAt: inHours(-0.05),
    usage: { fiveHour: { pct, resetsAt: inHours(reset) }, sevenDay: { pct: 20, resetsAt: inHours(reset * 20) } },
  });
  const runner = new MockRunner();
  runner.nextUpgradeVersion = 'ccswap 1.15.0';
  const run = runner.run.bind(runner);
  runner.run = async (bin, args, options) => {
    const answer = (stdout: string): CliExecResult => ({ exitCode: 0, stdout, stderr: '', timedOut: false });
    if (args[0] === '--help') return answer(HELP_V1_10_CCSWAP);
    const res = await run(bin, args, options);
    if (args[0] === 'list') return answer(JSON.stringify({ schemaVersion: 1, activeAccountNumber: 1, accounts: [account(1, true, 80, 1), account(2, false, 5, 3)] }));
    if (args[0] === 'config') return answer(JSON.stringify({ schemaVersion: 1, settings: [{ key: 'autoswitch.threshold', value: 98, isSet: true }] }));
    return res;
  };
  const client = new CcswapClient({ runner, platform: 'linux' });
  client.discover = () => ({ path: '/usr/local/bin/ccswap', kind: 'ccswap', isLegacyBinary: false, source: 'path' });
  const host = new MockHost();
  const controller = new SidebarController(client, host, {
    platform: 'linux', storeEnv: store, liveTickMs: 10,
    deviceSync: { bind: '127.0.0.1', broadcast: false, ports: [], pairPorts: [], name: 'Desk' },
  });
  const addOn = join(home, '.claude', 'skills', 'swapdeck-live', 'hooks', 'register.ts');
  const until = async (what: string, ready: () => boolean) => {
    for (let i = 0; i < 300 && !ready(); i += 1) await new Promise((r) => setTimeout(r, 10));
    assert.ok(ready(), what);
  };
  const toggle = (enabled: boolean) => controller.handleMessage({ type: 'toggleAutoSwitch', provider: 'claude', enabled });
  try {
    await controller.refresh();
    assert.deepEqual(controller.getState().liveLimits, { on: false, lastAt: null });

    host.confirmResult = false;
    await toggle(true);
    assert.equal(host.confirmCalls.length, 1);
    assert.equal(existsSync(addOn), false);
    await toggle(false);
    host.confirmResult = true;
    await toggle(true);
    assert.equal(host.confirmCalls.length, 1, 'it asks only once');
    await controller.handleMessage({ type: 'setLiveLimits', on: true });
    assert.equal(existsSync(addOn), true);

    const dir = /const FOLDER = "(.+)"/.exec(readFileSync(addOn, 'utf8'))![1];
    let at = Date.now();
    const report = (pct: number, reset = 1) =>
      writeFileSync(join(dir, `chat-${(at += 1)}.json`), JSON.stringify({ at, limits: [{ kind: 'five_hour', percentUsed: pct, resetsAt: inHours(reset) }] }));
    const shown = (number: number) => controller.getState().snapshot?.providers[0].accounts.find((a) => a.number === number)?.windows[0].pct;
    const fed = () => runner.calls.filter((c) => c.args[0] === 'statusline').map((c) => JSON.parse(c.stdin ?? '{}'));

    report(97);
    await until('the number is shown', () => shown(1) === 97);
    report(99, 3);
    await until('a number of the other account goes to that one', () => shown(2) === 99);
    assert.deepEqual([fed().length, runner.streamStopped], [0, 1], 'nothing to do yet');

    report(98);
    await until('the loop starts again', () => runner.streamStopped === 2 && fed().length === 2);
    assert.deepEqual(fed().map((line) => line.rate_limits.five_hour.used_percentage), [0, 98]);
    assert.equal(fed()[0].session_id, fed()[1].session_id);
    await until('Auto-Switch stays on', () => controller.getState().autoSwitch.claude?.running);
    runner.streamCallbacks?.onStdoutLine(JSON.stringify({ event: 'switch', from: { number: 1 }, to: { number: 2, email: 'a2@x.dev' }, trigger: 'proactive' }));
    assert.match(controller.getState().notices[0].message, /^#1 reached 98% of its 5-hour limit\. Auto-Switch moved to #2\.$/);

    report(98.5);
    await new Promise((r) => setTimeout(r, 80));
    assert.equal(fed().length, 2, 'one check is enough for a while');
    report(100);
    await new Promise((r) => setTimeout(r, 80));
    assert.equal(fed().length, 2, 'and gets its time even when the limit itself is reached');

    await toggle(false);
    await controller.handleMessage({ type: 'setLiveLimits', on: false });
    assert.equal(existsSync(addOn), false);
  } finally {
    await controller.dispose();
    rmSync(home, { recursive: true, force: true });
  }
});

test('a real check pauses the running loop, because ccswap refuses it otherwise', async () => {
  const runner = new MockRunner();
  const client = new CcswapClient({ runner, platform: 'linux' });
  client.discover = () => ({ path: '/mock/ccswap', kind: 'ccswap', isLegacyBinary: false, source: 'path' });
  const controller = new SidebarController(client, new MockHost(), ISOLATED);
  await controller.refresh();
  await controller.handleMessage({ type: 'toggleAutoSwitch', provider: 'claude', enabled: true });
  await controller.handleMessage({ type: 'runAutoOnce', provider: 'claude', dryRun: true });
  assert.equal(runner.streamStopped, 0, 'a preview runs beside it');
  await controller.handleMessage({ type: 'runAutoOnce', provider: 'claude', dryRun: false });
  assert.equal(runner.streamStopped, 1);
  assert.equal(controller.getState().autoSwitch.claude?.running, true);
  await controller.dispose();
});

test('Auto-Switch is one switch for all windows of a computer', async () => {
  const home = mkdtempSync(join(tmpdir(), 'swapdeck-windows-'));
  const make = (folder: string) => {
    const runner = new MockRunner();
    const client = new CcswapClient({ runner, platform: 'linux' });
    client.discover = () => ({ path: '/mock/ccswap', kind: 'ccswap', isLegacyBinary: false, source: 'path' });
    let loops = 0;
    const start = client.startAutoSwitchLoop.bind(client);
    client.startAutoSwitchLoop = (...args) => {
      loops += 1;
      return start(...args);
    };
    const host = new MockHost();
    host.getWorkspaceFolder = () => `C:\\code\\${folder}`;
    const controller = new SidebarController(client, host, { platform: 'linux', storeEnv: { platform: 'linux', homeDir: home, env: {} }, autoTickMs: 10 });
    const toggle = (enabled: boolean) => controller.handleMessage({ type: 'toggleAutoSwitch', provider: 'claude', enabled });
    return { runner, host, controller, toggle, state: () => controller.getState(), loops: () => loops, stops: () => runner.streamStopped };
  };
  const until = async (what: string, ready: () => boolean) => {
    for (let i = 0; i < 300 && !ready(); i += 1) await new Promise((r) => setTimeout(r, 10));
    assert.ok(ready(), what);
  };
  const a = make('app'), b = make('website'), c = make('docs');
  try {
    await Promise.all([a, b, c].map((w) => w.controller.refresh()));
    await a.toggle(true);
    await until('the others show it', () => b.state().autoElsewhere[0]?.window === 'app' && c.state().autoElsewhere.length === 1);
    assert.ok(!b.state().autoSwitch.claude?.running);
    assert.match(b.host.lastStatusBar?.text ?? '', /\$\(sync\)/);
    assert.deepEqual([a.loops(), b.loops(), c.loops()], [1, 0, 0], 'one window does the work');

    await b.controller.handleMessage({ type: 'setConfigDirect', key: 'autoswitch.threshold', value: '95' });
    await until('a rule changed in one window reaches the loop in another', () => a.loops() === 2 && a.stops() === 1);
    await until('and it is still on', () => b.state().autoElsewhere.length === 1);

    await b.toggle(false);
    assert.deepEqual(b.state().autoElsewhere, []);
    await until('any window can turn it off', () => !a.state().autoSwitch.claude?.running && a.stops() === 2);
    await until('for all', () => c.state().autoElsewhere.length === 0);

    await b.toggle(true);
    await until('any window can turn it on', () => a.state().autoElsewhere[0]?.window === 'website');
    await b.controller.dispose();
    const working = () => [a, c].filter((w) => w.state().autoSwitch.claude?.running);
    await until('another window carries on when that one closes', () => working().length === 1);
    await new Promise((r) => setTimeout(r, 100));
    assert.equal(working().length, 1);
    assert.equal(b.stops(), 1);

    const [busy] = working();
    const idle = busy === a ? c : a;
    await until('it is seen', () => idle.state().autoElsewhere.length === 1);
    const stopsBefore = busy.stops(), loopsBefore = busy.loops() + idle.loops();
    await idle.controller.handleMessage({ type: 'runAutoOnce', provider: 'claude', dryRun: false });
    assert.equal(busy.stops(), stopsBefore + 1, 'work on the logins in one window pauses the loop in another');
    await until('then it goes on', () => working().length === 1 && busy.loops() + idle.loops() === loopsBefore + 1);
  } finally {
    await Promise.all([a, b, c].map((w) => w.controller.dispose()));
    rmSync(home, { recursive: true, force: true });
  }
});

test('Auto-Switch waits for a loop that a closing window left behind', async () => {
  const home = mkdtempSync(join(tmpdir(), 'swapdeck-lock-'));
  const runner = new MockRunner();
  const client = new CcswapClient({ runner, platform: 'linux' });
  client.discover = () => ({ path: '/mock/ccswap', kind: 'ccswap', isLegacyBinary: false, source: 'path' });
  const controller = new SidebarController(client, new MockHost(), { platform: 'linux', storeEnv: { platform: 'linux', homeDir: home, env: {} }, autoTickMs: 10 });
  const wish = () => JSON.parse(readFileSync(join(home, '.claude-swap-backup', 'swapdeck', 'auto', 'claude.json'), 'utf8')).on;
  try {
    mkdirSync(join(home, '.claude-swap-backup'), { recursive: true });
    await controller.refresh();
    await controller.handleMessage({ type: 'toggleAutoSwitch', provider: 'claude', enabled: true });
    runner.streamCallbacks?.onStdoutLine('{"schemaVersion":1,"error":{"type":"LockError","message":"Another Claude auto-switch is already running (process 12). Stop it before starting this one."}}');
    runner.streamCallbacks?.onExit(0, null);
    assert.ok(!controller.getState().autoSwitch.claude?.running);
    assert.equal(wish(), true, 'it tries again soon');
    assert.equal(controller.getState().notices.some((n) => n.severity === 'error'), false);

    await controller.handleMessage({ type: 'toggleAutoSwitch', provider: 'claude', enabled: true });
    runner.streamCallbacks?.onExit(1, null);
    assert.equal(wish(), false, 'a loop that failed stays off');
  } finally {
    await controller.dispose();
    rmSync(home, { recursive: true, force: true });
  }
});

test('news counts as seen on every start once it was opened', async () => {
  const host = new MockHost();
  const client = new CcswapClient({ runner: new MockRunner(), platform: 'linux' });
  const controller = new SidebarController(client, host, ISOLATED);
  assert.equal(controller.getState().newsSeen, null);
  await controller.handleMessage({ type: 'newsSeen' });
  assert.equal(controller.getState().newsSeen, '1.0.0');
  assert.equal(new SidebarController(client, host, ISOLATED).getState().newsSeen, '1.0.0');
  await controller.dispose();
});

test('Claude Code and Codex switch by themselves side by side', async () => {
  const runner = new MockRunner();
  const loops: Array<{ provider: string; callbacks: CliStreamCallbacks; stopped: boolean }> = [];
  runner.spawnLineStream = (_binary, args, callbacks) => {
    const loop = { provider: args[0] === 'codex' ? 'codex' : 'claude', callbacks, stopped: false };
    loops.push(loop);
    return { pid: 1, stop: () => { loop.stopped = true; } };
  };
  const client = new CcswapClient({ runner, platform: 'linux' });
  client.discover = () => ({ path: '/mock/ccswap', kind: 'ccswap', isLegacyBinary: false, source: 'path' });
  const controller = new SidebarController(client, new MockHost(), ISOLATED);
  const toggle = (provider: string, enabled: boolean) => controller.handleMessage({ type: 'toggleAutoSwitch', provider, enabled });
  const on = () => Object.entries(controller.getState().autoSwitch).filter(([, loop]) => loop.running).map(([id]) => id).sort();
  const open = () => loops.filter((l) => !l.stopped).map((l) => l.provider).sort();
  await controller.refresh();
  assert.ok(['claude', 'codex'].every((id) => controller.getState().autoQueues.some((q) => q.provider === id)));

  await toggle('claude', true);
  await toggle('codex', true);
  assert.deepEqual([on(), open()], [['claude', 'codex'], ['claude', 'codex']], 'turning on one leaves the other on');

  loops.find((l) => l.provider === 'codex')!.callbacks.onStdoutLine('{"event":"switch","to":{"number":2},"trigger":"proactive"}');
  assert.match(controller.getState().notices[0].message, /^Auto-Switch moved Codex to #2/);
  assert.equal(controller.getState().autoSwitch.claude.lastEvent, null, 'news of one tool is not shown for the other');

  await controller.handleMessage({ type: 'setConfigDirect', key: 'autoswitch.threshold', value: '95' });
  assert.deepEqual([on(), open(), loops.length], [['claude', 'codex'], ['claude', 'codex'], 4], 'both read a changed rule');

  await toggle('claude', false);
  assert.deepEqual([on(), open()], [['codex'], ['codex']]);
  await toggle('agy', true);
  assert.deepEqual(on(), ['codex'], 'a tool that ccswap cannot switch stays off');
  assert.match(controller.getState().notices[0].message, /not available for Antigravity/);
  await controller.dispose();
  assert.deepEqual(open(), []);
});

test('the icon next to the clock follows its setting and does what is pressed in it', async () => {
  const runner = new MockRunner();
  const host = new MockHost();
  const homeDir = mkdtempSync(join(isolatedHome, 'tray-'));
  const calls: string[] = [];
  let running = false;
  const trayApp = {
    start: async (): Promise<void> => { calls.push('start'); running = true; },
    stop: async (): Promise<void> => { calls.push('stop'); running = false; },
    running: () => (running ? { pid: 1, version: '1.0.0' } : null),
  };
  const client = new CcswapClient({ runner, platform: 'linux' });
  client.discover = () => ({ path: '/usr/local/bin/ccswap', kind: 'ccswap', isLegacyBinary: false, source: 'path' });
  const controller = new SidebarController(client, host, {
    ...ISOLATED, storeEnv: { platform: 'linux', homeDir, env: {} }, trayApp, trayTickMs: 20,
  });
  const soon = async (done: () => boolean): Promise<void> => {
    for (let i = 0; i < 300 && !done(); i += 1) await new Promise((r) => setTimeout(r, 10));
    assert.ok(done());
  };
  await controller.refresh();
  assert.deepEqual([calls, controller.getState().tray], [[], { on: false, running: false, busy: false, problem: null, options: TRAY_DEFAULTS, offer: true }], 'off until the user turns it on');

  await controller.handleMessage({ type: 'setTrayIcon', on: true });
  controller.onConfigChanged();
  await soon(() => controller.getState().tray?.running === true);
  assert.equal(controller.getState().tray?.offer, false);
  await controller.handleMessage({ type: 'setTrayOption', key: 'look', value: 'small' });
  assert.equal(controller.getState().tray?.options.look, 'small');
  const dir = join(homeDir, '.local', 'share', 'claude-swap', 'swapdeck', 'tray');
  const window = (): { id: string; done: Array<{ id: string; error: string | null }>; view: { tools: Array<{ id: string; accounts: Array<{ number: number; active: boolean }> }> } } => {
    const name = readdirSync(join(dir, 'windows')).find((n) => n.endsWith('.json'))!;
    return { id: name.slice(0, -5), ...JSON.parse(readFileSync(join(dir, 'windows', name), 'utf8')) };
  };
  await soon(() => window().view.tools.length > 0);
  const ask = async (id: string, body: object): Promise<string | null> => {
    writeFileSync(join(dir, 'requests', `${window().id}.${id}.json`), JSON.stringify({ id, until: Date.now() + 5_000, ...body }));
    await soon(() => window().done.some((d) => d.id === id));
    return window().done.find((d) => d.id === id)!.error;
  };
  assert.equal(await ask('a', { do: 'use', tool: 'claude', number: 2 }), null);
  assert.ok(runner.calls.some((c) => c.args.join(' ') === 'switch 2 --json'));
  assert.match((await ask('b', { do: 'use', tool: 'claude', number: 99 })) ?? '', /no longer in SwapDeck/);
  assert.match((await ask('c', { do: 'use', tool: 'nothing', number: 1 })) ?? '', /no longer shows this tool/);
  assert.equal(await ask('d', { do: 'auto', tool: 'claude', on: true }), null);
  assert.equal(controller.getState().autoSwitch.claude?.running, true);
  runner.streamCallbacks!.onStdoutLine(JSON.stringify({ schemaVersion: 1, event: 'switch', from: 1, to: 2 }));
  await soon(() => (JSON.parse(readFileSync(join(dir, 'windows', `${window().id}.json`), 'utf8')) as { events: unknown[] }).events.length === 1);

  // Changed in the icon's own panel.
  writeFileSync(join(dir, 'options.json'), JSON.stringify({ offered: true, look: 'rings' }));
  await soon(() => controller.getState().tray?.options.look === 'rings');

  // Quit from the icon's own menu.
  running = false;
  await soon(() => controller.getState().tray?.running === false);
  await controller.handleMessage({ type: 'startTrayIcon' });
  assert.equal(controller.getState().tray?.running, true);
  await controller.handleMessage({ type: 'setTrayIcon', on: false });
  controller.onConfigChanged();
  await soon(() => calls.at(-1) === 'stop' && controller.getState().tray?.busy === false);
  assert.deepEqual(calls, ['start', 'start', 'stop']);
  assert.deepEqual(readdirSync(join(dir, 'windows')), []);
  assert.equal(controller.getState().tray?.offer, false, 'turned off by choice, so it is not offered again');
  await controller.dispose();
});

test('the icon next to the clock is offered once', async () => {
  const homeDir = mkdtempSync(join(isolatedHome, 'offer-'));
  const open = async (): Promise<SidebarController> => {
    const client = new CcswapClient({ runner: new MockRunner(), platform: 'linux' });
    client.discover = () => ({ path: '/usr/local/bin/ccswap', kind: 'ccswap', isLegacyBinary: false, source: 'path' });
    const controller = new SidebarController(client, new MockHost(), {
      ...ISOLATED, storeEnv: { platform: 'linux', homeDir, env: {} }, trayTickMs: 0,
      trayApp: { start: async () => {}, stop: async () => {}, running: () => null },
    });
    await controller.refresh();
    return controller;
  };
  const first = await open();
  assert.equal(first.getState().tray?.offer, true);
  await first.handleMessage({ type: 'dismissTrayOffer' });
  assert.equal(first.getState().tray?.offer, false);
  const later = await open();
  assert.equal(later.getState().tray?.offer, false);
  await Promise.all([first.dispose(), later.dispose()]);
});
