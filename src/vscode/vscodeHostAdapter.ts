import * as os from 'node:os';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { redactSecrets } from '../core/redactor.ts';
import type {
  AccountGroupId,
  DesktopAppProvider,
  ExtensionConfig,
  HostToWebviewMessage,
  QuotaDisplayMode,
  SortOrder,
  StatusBarSummary,
} from '../core/types.ts';
import type { HostAdapter, PromptInputOptions, QuickPickOption } from '../host/hostAdapter.ts';
import type { StatusBarController } from './statusBar.ts';

export class VscodeHostAdapter implements HostAdapter, vscode.Disposable {
  private readonly output: vscode.OutputChannel;
  private readonly statusBar: StatusBarController;
  private readonly extensionVersion: string;
  private readonly postListeners = new Set<(message: HostToWebviewMessage) => void>();
  private readonly trackedTerminals = new Map<string, { terminal: vscode.Terminal; onClosed?: () => void }>();
  private readonly terminalCloseSub: vscode.Disposable;
  private terminalSeq = 0;
  private onOpenSetup: (() => void) | null = null;
  private onCloseSetup: (() => void) | null = null;

  constructor(statusBar: StatusBarController, extensionVersion: string) {
    this.output = vscode.window.createOutputChannel('SwapDeck');
    this.statusBar = statusBar;
    this.extensionVersion = extensionVersion;
    this.terminalCloseSub = vscode.window.onDidCloseTerminal((closed) => {
      for (const [id, entry] of this.trackedTerminals.entries()) {
        if (entry.terminal === closed) {
          this.trackedTerminals.delete(id);
          entry.onClosed?.();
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
        sortOrder === 'default' || sortOrder === 'reset' ? sortOrder : ('usable-first' as SortOrder),
      groupOrder: cfg.get<AccountGroupId[]>('groupOrder'),
      confirmBeforeSwitch: cfg.get<boolean>('confirmBeforeSwitch', false),
      showStatusBar: cfg.get<boolean>('showStatusBar', true),
      includeTokenStatus: cfg.get<boolean>('includeTokenStatus', false),
      simulateFreshInstall: cfg.get<boolean>('simulateFreshInstall', false),
      showActionToasts: cfg.get<boolean>('showActionToasts', false),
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

  async setGroupOrder(groupOrder: AccountGroupId[]): Promise<void> {
    await vscode.workspace
      .getConfiguration('ccswap')
      .update('groupOrder', groupOrder, vscode.ConfigurationTarget.Global);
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

  getIdeSessionCapabilities(): { claudeCodeExt: boolean; codexExt: boolean } {
    return {
      claudeCodeExt: Boolean(vscode.extensions?.getExtension?.('anthropic.claude-code')),
      codexExt: Boolean(vscode.extensions?.getExtension?.('openai.chatgpt')),
    };
  }

  async openIdeSession(provider: 'claude' | 'codex'): Promise<boolean> {
    const commands =
      provider === 'codex'
        ? ['chatgpt.newCodexPanel', 'chatgpt.openSidebar', 'chatgpt.newChat']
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

  runInTerminal(title: string, command: string, args: string[], onClosed?: () => void): string {
    this.terminalSeq += 1;
    const id = `term-${this.terminalSeq}`;
    const terminal = vscode.window.createTerminal({
      name: title,
      shellPath: command,
      shellArgs: args,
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
