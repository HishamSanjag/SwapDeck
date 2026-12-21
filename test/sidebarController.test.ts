import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { CcswapClient } from '../src/core/ccswapClient.ts';
import type { CliExecResult, CliProcessHandle, CliRunOptions, CliRunner, CliStreamCallbacks } from '../src/core/cliRunner.ts';
import type {
  DesktopAppProvider,
  ExtensionConfig,
  HostToWebviewMessage,
  StatusBarSummary,
} from '../src/core/types.ts';
import type { HostAdapter, PromptInputOptions, QuickPickOption } from '../src/host/hostAdapter.ts';
import { SidebarController } from '../src/host/sidebarController.ts';
import { HELP_V1_9_FULL } from './fixtures/help-outputs.ts';

const fixturesDir = join(import.meta.dirname, 'fixtures');
const v19List = readFileSync(join(fixturesDir, 'list-v1.9-full.json'), 'utf8');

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
  terminals: Array<{ id: string; title: string; command: string; args: string[]; onClosed?: () => void }> = [];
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
  async dismissClaudeTip(key: 'showClaudeSwitchTip' | 'showClaudeResetTip'): Promise<void> {
    this.config[key] = false;
  }
  async setQuotaDisplay(mode: ExtensionConfig['quotaDisplay']): Promise<void> {
    this.config.quotaDisplay = mode;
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
  ideCaps = { claudeCodeExt: true, codexExt: true };
  getIdeSessionCapabilities(): { claudeCodeExt: boolean; codexExt: boolean } {
    return this.ideCaps;
  }
  openedIdeSessions: Array<'claude' | 'codex'> = [];
  async openIdeSession(provider: 'claude' | 'codex'): Promise<boolean> {
    this.openedIdeSessions.push(provider);
    return true;
  }
  postMessage(message: HostToWebviewMessage): void {
    this.messages.push(message);
  }
  showInfo(): void {}
  showWarning(): void {}
  showError(): void {}
  async confirmModal(message: string): Promise<boolean> {
    this.confirmCalls.push(message);
    return this.confirmResult;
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
  runInTerminal(title: string, command: string, args: string[], onClosed?: () => void): string {
    const id = `mock-term-${this.terminals.length + 1}`;
    this.terminals.push({ id, title, command, args, onClosed });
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

  const controller = new SidebarController(client, host);
  await controller.handleMessage({ type: 'ready' });
  assert.equal(controller.getState().extensionVersion, '1.0.0');
  assert.equal(controller.getState().autoSwitch.running, false);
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
  assert.deepEqual(host.terminals[0].args, ['relogin', '2']);

  // On-demand tool upgrade runs only after confirmation and re-probes version.
  await controller.handleMessage({ type: 'checkAndUpgradeTool' });
  assert.equal(controller.getState().lastUpdateResult?.changed, true);
  assert.equal(controller.getState().lastUpdateResult?.afterVersion, 'ccswap 1.9.2');

  // Auto-switch live toggle ON starts stream, processes switch event, OFF stops it cleanly.
  await controller.handleMessage({ type: 'toggleAutoSwitch', provider: 'claude', enabled: true });
  assert.equal(controller.getState().autoSwitch.running, true);
  assert.deepEqual(runner.streamArgs, ['auto', '--json']);
  runner.streamCallbacks?.onStdoutLine(
    JSON.stringify({ schemaVersion: 1, event: 'switch', to: 2, reason: 'threshold' }),
  );
  assert.equal(controller.getState().autoSwitch.lastEvent?.event, 'switch');
  await controller.handleMessage({ type: 'toggleAutoSwitch', provider: 'claude', enabled: false });
  assert.equal(controller.getState().autoSwitch.running, false);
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

  const controller = new SidebarController(client, host);
  await controller.handleMessage({ type: 'ready' });
  assert.equal(controller.getState().selectedProvider, 'claude');

  host.quickPickQueue.push('codex');
  host.confirmResult = true;
  await controller.addAccountQuickPick();

  assert.equal(host.quickPickCalls.length, 1);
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

  const controller = new SidebarController(client, host, {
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
  const controller = new SidebarController(client, host, {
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
  const controller = new SidebarController(client, host, {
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

  // 1. Open VS Code Codex tab on inactive Codex account #2 -> switches Codex & opens IDE tab.
  runner.calls.length = 0;
  await controller.handleMessage({
    type: 'openSession',
    provider: 'codex',
    accountNumber: 2,
    label: 'team',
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
  const controller = new SidebarController(client, host, {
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
  const controller = new SidebarController(client, host);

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
  const controller = new SidebarController(client, host);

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
  const setup = new SidebarController(client, host);
  await setup.handleMessage({ type: 'finishOnboarding', providers: ['codex'] });
  assert.deepEqual(host.config.enabledProviders, ['codex']);
  setup.dispose();

  const controller = new SidebarController(client, host);
  await controller.refresh();
  const visible = () => controller.getState().snapshot?.providers.map((p) => p.id);
  assert.deepEqual(visible(), ['codex']);
  assert.equal(controller.getState().selectedProvider, 'codex');
  await controller.addAccountQuickPick();
  assert.equal(host.quickPickCalls.length, 0);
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
  const controller = new SidebarController(client, host);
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
  const controller = new SidebarController(client, host);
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
  const reopened = new SidebarController(client, host);
  assert.equal(reopened.getState().quotaDisplay, 'provider');
  reopened.dispose();
});
