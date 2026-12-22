import type {
  AccountGroupId,
  DesktopAppProvider,
  ExtensionConfig,
  HostToWebviewMessage,
  StatusBarSummary,
} from '../core/types.ts';

export interface PromptInputOptions {
  title?: string;
  prompt: string;
  placeHolder?: string;
  value?: string;
  password?: boolean;
  validateInput?: (value: string) => string | undefined;
}

export interface QuickPickOption {
  label: string;
  description?: string;
  detail?: string;
  value: string;
}

export interface HostAdapter {
  getExtensionVersion(): string;
  getWorkspaceFolder(): string | null;
  getConfig(): ExtensionConfig;
  dismissClaudeTip(key: 'showClaudeSwitchTip' | 'showClaudeResetTip'): Promise<void>;
  setQuotaDisplay(mode: ExtensionConfig['quotaDisplay']): Promise<void>;
  setGroupOrder(groupOrder: AccountGroupId[]): Promise<void>;
  setEnabledProviders(providers: string[]): Promise<void>;
  setExecutablePath(executablePath: string): Promise<void>;
  setDesktopAppPath(provider: DesktopAppProvider, executablePath: string): Promise<void>;
  pickExecutableFile(title: string): Promise<string | undefined>;
  pickSaveFile(options: {
    title: string;
    defaultFileName?: string;
    filters?: Record<string, string[]>;
  }): Promise<string | undefined>;
  pickOpenFile(options: {
    title: string;
    filters?: Record<string, string[]>;
  }): Promise<string | undefined>;
  getIdeSessionCapabilities(): { claudeCodeExt: boolean; codexExt: boolean };
  openIdeSession(provider: 'claude' | 'codex'): Promise<boolean>;
  postMessage(message: HostToWebviewMessage): void;
  showInfo(message: string): void;
  showWarning(message: string): void;
  showError(message: string): void;
  confirmModal(message: string, detail: string, confirmLabel: string): Promise<boolean>;
  withProgress<T>(
    title: string,
    task: (report: (message: string) => void) => Promise<T>,
  ): Promise<T>;
  promptInput(options: PromptInputOptions): Promise<string | undefined>;
  pickQuickItem(items: QuickPickOption[], placeHolder: string, title?: string): Promise<string | undefined>;
  runInTerminal(title: string, command: string, args: string[], onClosed?: () => void): string;
  focusTerminal(id: string): void;
  log(level: 'info' | 'warn' | 'error', message: string): void;
  updateStatusBar(summary: StatusBarSummary): void;
  openFullPanel(): void;
  openSetupGuide(): void;
  closeSetupGuide(): void;
  openSettings(): void;
  openOutput(): void;
}
