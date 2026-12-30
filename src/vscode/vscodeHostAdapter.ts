import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { CodexLiveLink, renewCodexLoginFile } from '../core/codexLive.ts';
import { readAgyTermsAcceptedBy, readOpenAgyChat } from '../core/agyChat.ts';
import { AgyPanelLink } from '../core/agyPanel.ts';
import { agyIdeProfileEmail } from '../core/desktopLauncher.ts';
import { redactSecrets } from '../core/redactor.ts';
import { readLiveCodexLogin } from '../core/sessionTransfer.ts';
import type {
  AccountGroupId,
  AccountOrder,
  DesktopAppProvider,
  ExtensionConfig,
  HostToWebviewMessage,
  QuotaDisplayMode,
  ReloadBoundProvider,
  SortOrder,
  StatusBarSummary,
} from '../core/types.ts';
import type { HostAdapter, LastView, PromptInputOptions, QuickPickOption } from '../host/hostAdapter.ts';
import type { StatusBarController } from './statusBar.ts';

const ACCOUNT_ORDER_KEY = 'swapdeck.accountOrder';
const LAST_VIEW_KEY = 'swapdeck.lastView';
export const NEWS_SEEN_KEY = 'swapdeck.newsSeen';
const RELOAD_BOUND_EXTENSIONS: Record<ReloadBoundProvider, string> = {
  codex: 'openai.chatgpt',
  agy: 'google.google-antigravity',
};

export class VscodeHostAdapter implements HostAdapter, vscode.Disposable {
  private readonly output: vscode.OutputChannel;
  private readonly statusBar: StatusBarController;
  private readonly extensionVersion: string;
  private readonly postListeners = new Set<(message: HostToWebviewMessage) => void>();
  private readonly trackedTerminals = new Map<string, { terminal: vscode.Terminal; onClosed?: (exitCode?: number) => void }>();
  private readonly terminalCloseSub: vscode.Disposable;
  private readonly memory: vscode.Memento | undefined;
  private readonly storagePath: string;
  private readonly windowStorage: string | undefined;
  private readonly agyPanel: AgyPanelLink;
  private terminalSeq = 0;
  private readonly codexEngine = new CodexLiveLink({
    handles: () => (process as unknown as { _getActiveHandles?: () => unknown[] })._getActiveHandles?.() ?? [],
    isEngine: (file) => {
      const root = vscode.extensions?.getExtension?.(RELOAD_BOUND_EXTENSIONS.codex)?.extensionPath;
      // Codex declares this setting as null, which a fallback value does not replace.
      const custom = (vscode.workspace.getConfiguration('chatgpt').get<string | null>('cliExecutable') ?? '').trim();
      const same = (a: string, b: string): boolean => path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();
      return Boolean((root && path.resolve(file).toLowerCase().startsWith(path.resolve(root).toLowerCase() + path.sep)) || (custom && same(file, custom)));
    },
    renewLogin: async (enginePath) => {
      await renewCodexLoginFile(enginePath);
      const login = readLiveCodexLogin();
      return login && !login.expired ? login : null;
    },
    log: (message) => this.log('warn', message),
  });
  private onOpenSetup: (() => void) | null = null;
  private onCloseSetup: (() => void) | null = null;

  constructor(statusBar: StatusBarController, extensionVersion: string, memory?: vscode.Memento, storagePath = '', windowStorage?: string, secrets?: vscode.SecretStorage) {
    this.agyPanel = new AgyPanelLink({ memory, secrets, log: (message) => this.log('warn', message) });
    this.windowStorage = windowStorage;
    this.memory = memory;
    this.storagePath = storagePath;
    this.output = vscode.window.createOutputChannel('SwapDeck');
    this.statusBar = statusBar;
    this.extensionVersion = extensionVersion;
    this.terminalCloseSub = vscode.window.onDidCloseTerminal((closed) => {
      for (const [id, entry] of this.trackedTerminals.entries()) {
        if (entry.terminal === closed) {
          this.trackedTerminals.delete(id);
          entry.onClosed?.(closed.exitStatus?.code);
        }
      }
    });
  }

  getExtensionVersion(): string {
    return this.extensionVersion;
  }

  getWorkspaceFolder(): string | null {
    return vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ?? null;
  }

  addPostMessageListener(fn: (message: HostToWebviewMessage) => void): () => void {
    this.postListeners.add(fn);
    return () => {
      this.postListeners.delete(fn);
    };
  }

  getConfig(): ExtensionConfig {
    const cfg = vscode.workspace.getConfiguration('ccswap');
    const quotaDisplay = cfg.get<string>('quotaDisplay', 'used');
    const sortOrder = cfg.get<string>('sortOrder', 'usable-first');
    return {
      showClaudeResetTip: cfg.get<boolean>('showClaudeResetTip', true),
      showClaudeSwitchTip: cfg.get<boolean>('showClaudeSwitchTip', true),
      enabledProviders: cfg.get<string[]>('enabledProviders'),
      executablePath: cfg.get<string>('executablePath', '').trim(),
      claudeDesktopPath: cfg.get<string>('claudeDesktopPath', '').trim(),
      codexDesktopPath: cfg.get<string>('codexDesktopPath', '').trim(),
      agyDesktopPath: cfg.get<string>('agyDesktopPath', '').trim(),
      autoRefreshSeconds: cfg.get<number>('autoRefreshSeconds', 15),
      quotaDisplay: quotaDisplay === 'remaining' || quotaDisplay === 'provider' ? quotaDisplay : 'used',
      sortOrder:
        sortOrder === 'default' || sortOrder === 'reset' || sortOrder === 'custom' ? sortOrder : ('usable-first' as SortOrder),
      groupOrder: cfg.get<AccountGroupId[]>('groupOrder'),
      confirmBeforeSwitch: cfg.get<boolean>('confirmBeforeSwitch', false),
      showStatusBar: cfg.get<boolean>('showStatusBar', true),
      includeTokenStatus: cfg.get<boolean>('includeTokenStatus', false),
      simulateFreshInstall: cfg.get<boolean>('simulateFreshInstall', false),
      showActionToasts: cfg.get<boolean>('showActionToasts', false),
      codexLiveSwitch: cfg.get<boolean>('codexLiveSwitch', true),
      agyLiveSwitch: cfg.get<boolean>('agyLiveSwitch', true),
      trayIcon: cfg.get<boolean>('trayIcon', false),
    };
  }

  async dismissClaudeTip(key: 'showClaudeSwitchTip' | 'showClaudeResetTip'): Promise<void> {
    await vscode.workspace.getConfiguration('ccswap').update(key, false, vscode.ConfigurationTarget.Global);
  }

  async setQuotaDisplay(mode: QuotaDisplayMode): Promise<void> {
    const cfg = vscode.workspace.getConfiguration('ccswap');
    const target = cfg.inspect('quotaDisplay')?.workspaceValue !== undefined
      ? vscode.ConfigurationTarget.Workspace
      : vscode.ConfigurationTarget.Global;
    await cfg.update('quotaDisplay', mode, target);
  }

  async setTrayIcon(on: boolean): Promise<void> {
    await vscode.workspace.getConfiguration('ccswap').update('trayIcon', on, vscode.ConfigurationTarget.Global);
  }

  getTrayProgram(): string | null {
    // In a remote window this code runs on the other computer.
    if (process.platform !== 'win32' || vscode.env?.remoteName) return null;
    const root = vscode.extensions?.getExtension?.('hishamsanjag.swapdeck')?.extensionPath;
    const program = root ? path.join(root, 'bin', 'swapdeck-tray.exe') : '';
    return program && fs.existsSync(program) ? program : null;
  }

  getWindow(): { focused: boolean; program: string; args: string[] } {
    const folder = vscode.workspace.workspaceFile?.scheme === 'file' ? vscode.workspace.workspaceFile.fsPath : this.getWorkspaceFolder();
    return { focused: vscode.window.state?.focused === true, program: process.execPath, args: folder ? [folder] : ['--reuse-window'] };
  }

  async setGroupOrder(groupOrder: AccountGroupId[]): Promise<void> {
    await vscode.workspace
      .getConfiguration('ccswap')
      .update('groupOrder', groupOrder, vscode.ConfigurationTarget.Global);
  }

  async setSortOrder(sortOrder: SortOrder): Promise<void> {
    const cfg = vscode.workspace.getConfiguration('ccswap');
    const target = cfg.inspect('sortOrder')?.workspaceValue !== undefined
      ? vscode.ConfigurationTarget.Workspace
      : vscode.ConfigurationTarget.Global;
    await cfg.update('sortOrder', sortOrder, target);
  }

  getAccountOrder(): AccountOrder {
    return this.memory?.get<AccountOrder>(ACCOUNT_ORDER_KEY) ?? {};
  }

  async setAccountOrder(order: AccountOrder): Promise<void> {
    await this.memory?.update(ACCOUNT_ORDER_KEY, order);
  }

  getLastView(): LastView | undefined {
    return this.memory?.get<LastView>(LAST_VIEW_KEY);
  }

  async setLastView(view: LastView): Promise<void> {
    await this.memory?.update(LAST_VIEW_KEY, view);
  }

  getNewsSeen(): string | null {
    return this.memory?.get<string>(NEWS_SEEN_KEY) ?? null;
  }

  async setNewsSeen(version: string): Promise<void> {
    await this.memory?.update(NEWS_SEEN_KEY, version);
  }

  async setEnabledProviders(providers: string[]): Promise<void> {
    await vscode.workspace.getConfiguration('ccswap').update('enabledProviders', providers, vscode.ConfigurationTarget.Global);
  }

  async setExecutablePath(executablePath: string): Promise<void> {
    await vscode.workspace
      .getConfiguration('ccswap')
      .update('executablePath', executablePath, vscode.ConfigurationTarget.Global);
  }

  async setDesktopAppPath(provider: DesktopAppProvider, executablePath: string): Promise<void> {
    const key =
      provider === 'codex'
        ? 'codexDesktopPath'
        : provider === 'agy'
          ? 'agyDesktopPath'
          : 'claudeDesktopPath';
    await vscode.workspace
      .getConfiguration('ccswap')
      .update(key, executablePath, vscode.ConfigurationTarget.Global);
  }

  async pickExecutableFile(title: string): Promise<string | undefined> {
    const uris = await vscode.window.showOpenDialog({
      canSelectFiles: true,
      canSelectFolders: false,
      canSelectMany: false,
      title,
      openLabel: 'Select Executable',
      filters:
        process.platform === 'win32'
          ? { Executables: ['exe', 'cmd', 'bat'], 'All Files': ['*'] }
          : undefined,
    });
    return uris?.[0]?.fsPath;
  }

  async pickSaveFile(options: {
    title: string;
    defaultFileName?: string;
    filters?: Record<string, string[]>;
  }): Promise<string | undefined> {
    const baseDir = this.getWorkspaceFolder() ?? os.homedir();
    const defaultUri = options.defaultFileName
      ? vscode.Uri.file(path.join(baseDir, options.defaultFileName))
      : undefined;
    const uri = await vscode.window.showSaveDialog({
      title: options.title,
      defaultUri,
      filters: options.filters,
      saveLabel: 'Save Accounts File',
    });
    return uri?.fsPath;
  }

  async pickOpenFile(options: {
    title: string;
    filters?: Record<string, string[]>;
  }): Promise<string | undefined> {
    const uris = await vscode.window.showOpenDialog({
      canSelectFiles: true,
      canSelectFolders: false,
      canSelectMany: false,
      title: options.title,
      openLabel: 'Load Accounts File',
      filters: options.filters,
    });
    return uris?.[0]?.fsPath;
  }

  getIdeSessionCapabilities(): { claudeCodeExt: boolean; codexExt: boolean; agyExt: boolean } {
    return {
      claudeCodeExt: Boolean(vscode.extensions?.getExtension?.('anthropic.claude-code')),
      codexExt: Boolean(vscode.extensions?.getExtension?.(RELOAD_BOUND_EXTENSIONS.codex)),
      agyExt: Boolean(vscode.extensions?.getExtension?.(RELOAD_BOUND_EXTENSIONS.agy)),
    };
  }

  readonly agyChat = {
    current: (): string | null | undefined => readOpenAgyChat(this.windowStorage),
    termsAcceptedBy: (): string | null | undefined => readAgyTermsAcceptedBy(this.storagePath),
    follow: async (email: string): Promise<void> => {
      if (this.getConfig().agyLiveSwitch !== false) await this.agyPanel.follow(email);
    },
    open: async (id: string): Promise<void> => {
      try {
        await vscode.commands.executeCommand('antigravity.openConversation', id);
      } catch (err) {
        this.log('warn', `Antigravity could not reopen the chat: ${err instanceof Error ? err.message : String(err)}`);
      }
    },
  };

  getAgyIde(): { profileEmail: string | null } | null {
    if (!/antigravity/i.test(vscode.env?.appName ?? '')) return null;
    return { profileEmail: agyIdeProfileEmail(this.storagePath) };
  }

  isIdeExtensionActive(provider: ReloadBoundProvider): boolean {
    return vscode.extensions?.getExtension?.(RELOAD_BOUND_EXTENSIONS[provider])?.isActive === true;
  }

  getCodexEngine(): CodexLiveLink | null {
    return this.getConfig().codexLiveSwitch === false ? null : this.codexEngine;
  }

  getBundledCodexPath(): string | null {
    const root = vscode.extensions?.getExtension?.(RELOAD_BOUND_EXTENSIONS.codex)?.extensionPath;
    if (!root) return null;
    const exe = process.platform === 'win32' ? 'codex.exe' : 'codex';
    try {
      const candidates = fs.readdirSync(path.join(root, 'bin')).map((dir) => path.join(root, 'bin', dir, exe));
      return candidates.find((file) => fs.existsSync(file)) ?? null;
    } catch {
      return null;
    }
  }

  async offerReload(message: string): Promise<'new-window' | 'reload' | undefined> {
    const choice = await vscode.window.showWarningMessage(redactSecrets(message), 'Open New Window', 'Reload Window');
    return choice === 'Open New Window' ? 'new-window' : choice === 'Reload Window' ? 'reload' : undefined;
  }

  async openNewWindow(): Promise<void> {
    await vscode.commands.executeCommand(
      vscode.workspace.workspaceFolders?.length
        ? 'workbench.action.duplicateWorkspaceInNewWindow'
        : 'workbench.action.newWindow',
    );
  }

  async reloadWindow(): Promise<void> {
    await vscode.commands.executeCommand('workbench.action.reloadWindow');
  }

  async openIdeSession(provider: 'claude' | 'codex' | 'agy'): Promise<boolean> {
    const commands =
      provider === 'codex'
        ? ['chatgpt.newCodexPanel', 'chatgpt.openSidebar', 'chatgpt.newChat']
        : provider === 'agy'
          ? ['antigravity.panel.focus', 'workbench.view.extension.antigravity-sidebar']
          : ['claude-vscode.editor.open', 'claude-vscode.newConversation', 'claude-vscode.sidebar.open'];
    for (const cmd of commands) {
      try {
        await vscode.commands.executeCommand(cmd);
        return true;
      } catch {
        continue;
      }
    }
    return false;
  }

  postMessage(message: HostToWebviewMessage): void {
    for (const listener of this.postListeners) {
      listener(message);
    }
  }

  showInfo(message: string): void {
    void vscode.window.showInformationMessage(redactSecrets(message));
  }

  showWarning(message: string): void {
    void vscode.window.showWarningMessage(redactSecrets(message));
  }

  showError(message: string): void {
    void vscode.window.showErrorMessage(redactSecrets(message));
  }

  showErrorWithLink(message: string, button: string, url: string): void {
    void Promise.resolve(vscode.window.showErrorMessage(redactSecrets(message), button)).then((choice) => {
      if (choice === button) void vscode.env.openExternal(vscode.Uri.parse(url, true));
    });
  }

  async confirmModal(message: string, detail: string, confirmLabel: string): Promise<boolean> {
    const choice = await vscode.window.showWarningMessage(
      redactSecrets(message),
      { modal: true, detail: redactSecrets(detail) },
      confirmLabel,
    );
    return choice === confirmLabel;
  }

  async withProgress<T>(
    title: string,
    task: (report: (message: string) => void) => Promise<T>,
  ): Promise<T> {
    return vscode.window.withProgress(
      {
        location: vscode.ProgressLocation.Notification,
        title: redactSecrets(title),
        cancellable: false,
      },
      async (progress) =>
        task((message) => {
          progress.report({ message: redactSecrets(message) });
        }),
    );
  }

  async promptInput(options: PromptInputOptions): Promise<string | undefined> {
    return vscode.window.showInputBox({
      title: options.title,
      prompt: options.prompt,
      placeHolder: options.placeHolder,
      value: options.value,
      password: options.password,
      ignoreFocusOut: true,
      validateInput: options.validateInput,
    });
  }

  async pickQuickItem(items: QuickPickOption[], placeHolder: string, title?: string): Promise<string | undefined> {
    const picked = await vscode.window.showQuickPick(items, {
      title,
      placeHolder,
      ignoreFocusOut: true,
    });
    return picked?.value;
  }

  runInTerminal(
    title: string,
    command: string,
    args: string[],
    onClosed?: (exitCode?: number) => void,
    env?: Record<string, string>,
  ): string {
    this.terminalSeq += 1;
    const id = `term-${this.terminalSeq}`;
    const terminal = vscode.window.createTerminal({
      name: title,
      shellPath: command,
      shellArgs: args,
      env,
    });
    this.trackedTerminals.set(id, { terminal, onClosed });
    terminal.show(true);
    return id;
  }

  focusTerminal(id: string): void {
    const entry = this.trackedTerminals.get(id);
    if (entry) {
      entry.terminal.show(true);
    }
  }

  log(level: 'info' | 'warn' | 'error', message: string): void {
    const ts = new Date().toISOString();
    this.output.appendLine(`[${ts}] [${level.toUpperCase()}] ${redactSecrets(message)}`);
  }

  updateStatusBar(summary: StatusBarSummary): void {
    this.statusBar.update(summary);
  }

  setSetupHandlers(onOpen: () => void, onClose: () => void): void {
    this.onOpenSetup = onOpen;
    this.onCloseSetup = onClose;
  }

  openFullPanel(): void {
    void vscode.commands.executeCommand('workbench.view.extension.ccswap');
  }

  openSetupGuide(): void {
    this.onOpenSetup?.();
  }

  closeSetupGuide(): void {
    this.onCloseSetup?.();
  }

  openSettings(): void {
    void vscode.commands.executeCommand('workbench.action.openSettings', 'ccswap');
  }

  openOutput(): void {
    this.output.show(true);
  }

  dispose(): void {
    this.terminalCloseSub.dispose();
    this.trackedTerminals.clear();
    this.output.dispose();
  }
}
