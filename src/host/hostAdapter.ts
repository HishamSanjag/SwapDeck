import type { AgyChatHost } from '../core/agyChat.ts';
import type { CodexEngineLink } from '../core/codexLive.ts';
import type {
  AccountGroupId,
  AccountOrder,
  DesktopAppProvider,
  ExtensionConfig,
  HostToWebviewMessage,
  ReloadBoundProvider,
  SortOrder,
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

export interface LastView {
  provider: string;
  home: boolean;
}

export interface HostAdapter {
  getExtensionVersion(): string;
  getWorkspaceFolder(): string | null;
  getConfig(): ExtensionConfig;
  dismissClaudeTip(key: 'showClaudeSwitchTip' | 'showClaudeResetTip'): Promise<void>;
  setQuotaDisplay(mode: ExtensionConfig['quotaDisplay']): Promise<void>;
  setGroupOrder(groupOrder: AccountGroupId[]): Promise<void>;
  setSortOrder(sortOrder: SortOrder): Promise<void>;
  /** Kept out of settings.json, which may be synced, because it holds account emails. */
  getAccountOrder(): AccountOrder;
  setAccountOrder(order: AccountOrder): Promise<void>;
  /** What was open last, so a window reload returns to it. */
  getLastView(): LastView | undefined;
  setLastView(view: LastView): Promise<void>;
  /** The newest version whose news were opened or dismissed. */
  getNewsSeen(): string | null;
  setNewsSeen(version: string): Promise<void>;
  setEnabledProviders(providers: string[]): Promise<void>;
  setTrayIcon(on: boolean): Promise<void>;
  /** The app for the icon next to the clock, or null where this package has none. */
  getTrayProgram(): string | null;
  /** How to bring this window to the front from outside. */
  getWindow(): { focused: boolean; program: string; args: string[] };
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
  getIdeSessionCapabilities(): { claudeCodeExt: boolean; codexExt: boolean; agyExt: boolean };
  openIdeSession(provider: 'claude' | 'codex' | 'agy'): Promise<boolean>;
  /** Null outside the Antigravity IDE. The email is known for profiles SwapDeck opened. */
  getAgyIde(): { profileEmail: string | null } | null;
  /** Whether the extension is running, so it already holds a login in memory. */
  isIdeExtensionActive(provider: ReloadBoundProvider): boolean;
  /** Link to the Codex engine of this window, or null when it is turned off. */
  getCodexEngine(): CodexEngineLink | null;
  /** The chat open in this window's Antigravity panel. */
  readonly agyChat: AgyChatHost;
  /** Codex CLI shipped inside the Codex extension, for people without the CLI. */
  getBundledCodexPath(): string | null;
  /** Non-blocking message offering a second window or a reload. */
  offerReload(message: string): Promise<'new-window' | 'reload' | undefined>;
  reloadWindow(): Promise<void>;
  /** Same folder in a second window, whose extensions start fresh. */
  openNewWindow(): Promise<void>;
  postMessage(message: HostToWebviewMessage): void;
  showInfo(message: string): void;
  showWarning(message: string): void;
  showError(message: string): void;
  /** Error with a button that opens a provider's page in the browser. */
  showErrorWithLink(message: string, button: string, url: string): void;
  confirmModal(message: string, detail: string, confirmLabel: string): Promise<boolean>;
  withProgress<T>(
    title: string,
    task: (report: (message: string) => void) => Promise<T>,
  ): Promise<T>;
  promptInput(options: PromptInputOptions): Promise<string | undefined>;
  pickQuickItem(items: QuickPickOption[], placeHolder: string, title?: string): Promise<string | undefined>;
  runInTerminal(
    title: string,
    command: string,
    args: string[],
    /** `exitCode` is undefined when the person closed the terminal. */
    onClosed?: (exitCode?: number) => void,
    env?: Record<string, string>,
  ): string;
  focusTerminal(id: string): void;
  log(level: 'info' | 'warn' | 'error', message: string): void;
  updateStatusBar(summary: StatusBarSummary): void;
  openFullPanel(): void;
  openSetupGuide(): void;
  closeSetupGuide(): void;
  openSettings(): void;
  openOutput(): void;
}
