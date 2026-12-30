import type { TrayOptions } from './trayLink.ts';

export type QuotaDisplayMode = 'used' | 'remaining' | 'provider';
export type SortOrder = 'default' | 'usable-first' | 'reset' | 'custom';
/** Hand-made account order per provider, as keys from `accountOrderKey`. */
export type AccountOrder = Record<string, string[]>;
export type AccountGroupId = 'active' | 'sign-in' | 'ready' | 'standby' | 'attention';
export type SidebarTab = 'accounts' | 'auto' | 'config' | 'system' | 'news';
export type SessionLaunchTarget = 'vscode-chat' | 'terminal-run' | 'terminal-rc' | 'desktop-app' | 'agy-ide';
export type DesktopAppProvider = 'claude' | 'codex' | 'agy';

export interface AvailableSessionLaunchers {
  claudeCodeExt: boolean;
  codexExt: boolean;
  claudeDesktop: boolean;
  codexDesktop: boolean;
  agyApp: boolean;
  agyIde: boolean;
  agyExt: boolean;
  agyCli: boolean;
}

export type BinaryKind = 'ccswap' | 'claude-swap' | 'cswap' | 'custom';
export type CliBackendId = 'ccswap' | 'claude-swap';
export type PackageManagerKind = 'uv' | 'pipx' | null;
export type AiToolId = 'claude' | 'codex' | 'agy';

export interface AiToolStatus {
  id: AiToolId;
  name: string;
  installed: boolean;
  path: string | null;
  installCommand: string;
}

export interface CliBackendStatus {
  id: CliBackendId;
  name: string;
  tagline: string;
  repoUrl: string;
  recommended: boolean;
  installed: boolean;
  active: boolean;
  path: string | null;
  version: string | null;
}

export interface InstallBackendPlan {
  backend: CliBackendId;
  canInstall: boolean;
  packageManager: PackageManagerKind;
  command: string;
  args: string[];
  displayCommand: string;
  reason: string;
}

export type CompatibilityTier =
  | 'tested'
  | 'legacy-compatible'
  | 'forward-unverified'
  | 'unsupported-schema'
  | 'unknown';

export interface ParsedVersion {
  raw: string;
  release: number[];
  preRank: number;
  preNumber: number;
}

export interface DetectedBinary {
  path: string;
  kind: BinaryKind;
  isLegacyBinary: boolean;
  source: 'configured' | 'path' | 'known-location';
}

export interface QuotaWindowScope {
  model?: string;
  group?: string;
  bucket?: string;
}

export interface QuotaWindow {
  /** The reset time has passed since this reading, so its percentage no longer applies. */
  elapsed?: boolean;
  id: string;
  label: string;
  pct: number | null;
  resetsAt?: string | null;
  countdown?: string | null;
  clock?: string | null;
  durationS?: number | null;
  scope?: QuotaWindowScope | null;
  expectedPct?: number | null;
  aheadOfPace?: boolean | null;
  projectedExhaustionAt?: string | null;
  willLastToReset?: boolean | null;
  share?: number | null;
  probeAfter?: string | null;
}

export interface UsePlan {
  state: 'use-now' | 'waiting' | 'blocked' | 'unused' | 'later' | string;
  until: string | null;
  unusedPct: number | null;
}

export interface SpendInfo {
  used?: number | null;
  limit?: number | null;
  pct?: number | null;
  currency?: string | null;
  limitReached?: boolean;
  unlimited?: boolean;
}

export interface SpendOffInfo {
  reason?: string;
  userDisabled?: boolean;
}

export interface ResetCredits {
  available: number;
  earliestExpiresAt?: string | null;
}

export interface EarlyResetInfo {
  window: string;
  due?: number | string | null;
  seenAt?: number | string | null;
}

export interface CodexSessionInfo {
  state: 'absent' | 'idle' | 'live' | 'uncertain' | 'stale' | 'conflict' | string;
  capturePending: boolean;
  runCount: number;
  shared: boolean;
}

export interface TokenDiagnostics {
  source?: string;
  status?: string;
  expiresAt?: string;
  [key: string]: unknown;
}

export interface AccountRow {
  number: number;
  email: string;
  alias?: string;
  organizationName?: string;
  authMode?: string;
  planType?: string;
  planLabel?: string;
  planExpired?: boolean;
  threshold?: number | null;
  usableAt?: string | null;
  label?: string;
  active: boolean;
  disabled: boolean;
  standby: boolean;
  usageStatus: string;
  windows: QuotaWindow[];
  windowsSource: 'usage' | 'lastGood' | null;
  binding?: string | null;
  usePlan?: UsePlan | null;
  spend?: SpendInfo | null;
  spendOff?: SpendOffInfo | null;
  credits?: number | string | null;
  creditAllowance?: number | string | null;
  resetCredits?: ResetCredits | null;
  earlyResets?: EarlyResetInfo[];
  session?: CodexSessionInfo | null;
  usageFetchedAt?: string | null;
  usageAgeSeconds?: number | null;
  lastGoodFetchedAt?: string | null;
  lastGoodAgeSeconds?: number | null;
  usageError?: string | null;
  usageRetryAt?: string | null;
  usageNextPollAt?: string | null;
  usageLast429At?: string | null;
  usageBackoffUntil?: string | null;
  loginExpiresAt?: string | null;
  liveSession?: boolean;
  learnedCapUsd?: number | null;
  resetsAt?: string | null;
  tokens30d?: Record<string, number> | null;
  tokenStatus?: TokenDiagnostics | null;
  error?: string | null;
}

export interface ProviderCapabilities {
  switch: boolean;
  strategies: string[];
  disable: boolean;
  standby: boolean;
  autoSwitch: boolean;
  restartAfterSwitch: boolean;
  sessionMode: boolean;
}

export interface ProviderSnapshot {
  id: string;
  label: string;
  schemaVersion: number;
  capabilities: ProviderCapabilities;
  activeAccountNumber: number | null;
  accounts: AccountRow[];
  error: string | null;
}

export type ListPayloadFormat = 'providers-array' | 'merged-keys' | 'legacy-bare';

export interface ListSnapshot {
  format: ListPayloadFormat;
  schemaVersion: number;
  providers: ProviderSnapshot[];
  partialError: boolean;
  fetchedAt: string;
}

export interface StatusSnapshot {
  schemaVersion: number;
  provider: string;
  activeAccountNumber: number | null;
  account: AccountRow | null;
  sessions?: Array<{ number: number; session: CodexSessionInfo }>;
  rawError?: string | null;
}

export interface SwitchResult {
  schemaVersion: number;
  switched: boolean;
  from: number | string | null;
  to: number | string | null;
  reason?: string | null;
  message?: string | null;
  restartRequired?: boolean;
}

export interface HistoryProjection {
  provider: string;
  accountNumber: number;
  window: string;
  latestPct: number | null;
  resetsAt?: string | null;
  ratePerDay?: number | null;
  projectedFullAt?: string | null;
  willHitBeforeReset?: boolean | null;
  summary?: string | null;
  points: Array<{ ts: string; pct: number }>;
}

export interface HistorySnapshot {
  schemaVersion: number;
  days: number;
  projections: HistoryProjection[];
  rowCount: number;
}

export interface ConfigEntry {
  key: string;
  value: unknown;
  displayValue: string;
  isSet: boolean;
  group: string;
  source?: string;
}

export interface ConfigSnapshot {
  schemaVersion: number;
  entries: ConfigEntry[];
  unrecognizedKeys: string[];
  format: 'json' | 'text';
}

export interface AutoEvent {
  schemaVersion: number;
  event: string;
  ts?: string;
  provider?: string;
  message?: string;
  from?: number | string;
  to?: number | string;
  account?: number | string;
  reason?: string;
  [key: string]: unknown;
}

export interface AutoOnceResult {
  provider: string;
  dryRun: boolean;
  exitCode: number;
  outcome: 'switched' | 'no-action' | 'blocked' | 'error';
  events: AutoEvent[];
  errorMessage?: string | null;
}

export interface TokenStatsSnapshot {
  hours: number;
  summary: string;
  totals: Record<string, number> | null;
  format: 'json' | 'text';
}

export interface DesktopWindowEntry {
  label: string;
  accountHint?: string;
  open: boolean;
  detail: string;
  rawLine: string;
}

export interface TrackedTerminalInstance {
  id: string;
  kind: 'session' | 'remote-control';
  provider: string;
  accountNumber: number;
  label: string;
  startedAt: string;
}

/** A Claude sign-in that ccswap set aside instead of throwing it away. */
export interface UnclaimedEntry {
  id: string;
  /** The saved account it belongs to, if ccswap knows. */
  slot?: number;
  reason: string;
  savedAt: string | null;
  /** Deleting it could sign that account out. */
  needed: boolean;
}

export interface CliCapabilities {
  list: boolean;
  status: boolean;
  switch: boolean;
  switchStrategies: string[];
  add: boolean;
  addTokenStdin: boolean;
  remove: boolean;
  disableEnable: boolean;
  standby: boolean;
  alias: boolean;
  move: boolean;
  relogin: boolean;
  login: boolean;
  runSession: boolean;
  rc: boolean;
  auto: boolean;
  config: boolean;
  configJson: boolean;
  history: boolean;
  tokens: boolean;
  threshold: boolean;
  priority: boolean;
  map: boolean;
  desktop: boolean;
  unclaimed: boolean;
  hub: boolean;
  guard: boolean;
  upgrade: boolean;
  exportImport: boolean;
  codex: boolean;
  codexRedeemReset: boolean;
  agy: boolean;
  opencodeUltra: boolean;
  sortFlag: boolean;
  usableFirstFlag: boolean;
  tokenStatusFlag: boolean;
  providers: Record<string, ProviderCapabilities>;
}

export interface CompatibilityGap {
  id: string;
  severity: 'info' | 'warning' | 'limitation';
  title: string;
  detail: string;
}

export interface CompatibilityReport {
  binary: DetectedBinary;
  versionRaw: string;
  parsedVersion: ParsedVersion | null;
  /** Switching with this version can drop a login that was just renewed. */
  losesRenewedLogins?: boolean;
  schemaVersion: number | null;
  tier: CompatibilityTier;
  tierLabel: string;
  platform: NodeJS.Platform;
  capabilities: CliCapabilities;
  notices: string[];
  gaps: CompatibilityGap[];
  probedAt: string;
}

export interface UpdatePlan {
  currentVersion: string;
  binary: DetectedBinary;
  platform: NodeJS.Platform;
  canRunDirectly: boolean;
  command: string;
  args: string[];
  displayCommand: string;
  reason: string;
  legacyMigrationNote?: string | null;
  heldBackNotice?: string | null;
}

export interface UpdateExecutionResult {
  success: boolean;
  beforeVersion: string;
  afterVersion: string | null;
  changed: boolean;
  command: string;
  output: string;
  error?: string | null;
}

export interface CliErrorEnvelope {
  type?: string;
  code?: string;
  message: string;
  disposition?: string;
}

export interface ExtensionConfig {
  showClaudeResetTip?: boolean;
  showClaudeSwitchTip?: boolean;
  enabledProviders?: string[];
  executablePath: string;
  claudeDesktopPath?: string;
  codexDesktopPath?: string;
  agyDesktopPath?: string;
  autoRefreshSeconds: number;
  quotaDisplay: QuotaDisplayMode;
  sortOrder: SortOrder;
  groupOrder?: AccountGroupId[];
  confirmBeforeSwitch: boolean;
  showStatusBar: boolean;
  includeTokenStatus: boolean;
  simulateFreshInstall?: boolean;
  showActionToasts?: boolean;
  codexLiveSwitch?: boolean;
  agyLiveSwitch?: boolean;
  trayIcon?: boolean;
}

export interface StatusBarSummary {
  text: string;
  tooltip: string;
  state: 'ok' | 'warning' | 'error' | 'idle';
}

export interface CodexLoginProblem {
  number: number;
  /** False when only the access token was refused, which may just mean it ran out. */
  refreshTokenDead: boolean;
}

/** AI extensions that load their login once and keep it until the window reloads. */
export type ReloadBoundProvider = 'codex' | 'agy';

export interface IdeReloadPending {
  provider: ReloadBoundProvider;
  /** Account now active on this PC. */
  activeLabel: string;
  /** Account the open extension is still using, when known. */
  loadedLabel: string | null;
  /** The person chose to keep working on the old account for now. */
  dismissed: boolean;
  /** The open tab will follow by itself, at the latest when the running reply ends. */
  following: boolean;
}

export interface SidebarNotice {
  id: string;
  severity: 'info' | 'warning' | 'error' | 'success';
  message: string;
  quiet?: boolean;
}

/** Auto-Switch of one tool in this window. */
export interface AutoSwitchLiveState {
  running: boolean;
  startedAt: string | null;
  lastEvent: AutoEvent | null;
  lastMessage: string | null;
  pid: number | null;
}

/** Auto-Switch that another VS Code window on this computer runs. */
export interface AutoElsewhere {
  provider: string;
  /** The folder open there. */
  window: string | null;
  since: string | null;
  message: string | null;
}

export interface AutoSwitchQueueItem {
  rank: number;
  accountNumber: number;
  label: string;
  standby: boolean;
  headroomPct: number | null;
  reason: string;
}

export interface AutoSwitchQueue {
  strategy: string;
  provider: string;
  items: AutoSwitchQueueItem[];
}

/** Claude accounts kept signed in on several devices. */
export interface DevicesState {
  /** What other devices call this one. */
  name: string;
  accounts: Array<{ key: string; email: string; organizationName: string; shared: boolean }>;
  peers: Array<{ id: string; name: string; lastSeen: string | null; connected: boolean; problem: string | null }>;
  /** Shared by another device, but removed or switched off here. */
  offered: Array<{ key: string; email: string; organizationName: string; from: string }>;
  pairing: {
    stage: 'search' | 'code';
    addresses: string[];
    found: Array<{ id: string; name: string; address: string; port: number }>;
    code: string | null;
    device: string | null;
    /** Confirmed here; the other device has not confirmed yet. */
    waiting: boolean;
    problem: string | null;
  } | null;
}

export interface SidebarState {
  platform: NodeJS.Platform;
  showClaudeResetTip: boolean;
  showClaudeSwitchTip: boolean;
  enabledProviders: string[];
  extensionVersion: string;
  activeTab: SidebarTab;
  selectedProvider: string;
  /** The overview of all tools is open instead of one tool's accounts. */
  homeOpen: boolean;
  quotaDisplay: QuotaDisplayMode;
  sortOrder: SortOrder;
  groupOrder: AccountGroupId[];
  loading: boolean;
  busyAction: string | null;
  binaryMissing: boolean;
  lastError: string | null;
  notices: SidebarNotice[];
  /** By provider. Each has its own switch, and they run beside each other. */
  autoSwitch: Record<string, AutoSwitchLiveState>;
  autoElsewhere: AutoElsewhere[];
  /** The order in which each provider's accounts come next. */
  autoQueues: AutoSwitchQueue[];
  compatibility: CompatibilityReport | null;
  snapshot: ListSnapshot | null;
  history: HistorySnapshot | null;
  historyDays: number;
  tokenStats: TokenStatsSnapshot | null;
  tokenStatsHours: number;
  workspaceFolder: string | null;
  desktopWindows: DesktopWindowEntry[];
  trackedInstances: TrackedTerminalInstance[];
  availableBackends: CliBackendStatus[];
  aiTools: AiToolStatus[];
  packageManager: PackageManagerKind;
  sessionLaunchers: AvailableSessionLaunchers;
  config: ConfigSnapshot | null;
  lastAutoResult: AutoOnceResult | null;
  unclaimed: UnclaimedEntry[];
  hubStatus: string | null;
  guardStatus: string | null;
  updatePlan: UpdatePlan | null;
  lastUpdateResult: UpdateExecutionResult | null;
  lastRefreshedAt: string | null;
  ideReload: IdeReloadPending[];
  /** Set inside the Antigravity IDE, which has its own sign-in. */
  agyIde: { profileEmail: string | null } | null;
  /** Antigravity quota is being read; it takes a few seconds per account. */
  checkingUsage: boolean;
  /** Null when this CLI cannot store a login from another device safely. */
  devices: DevicesState | null;
  /** Limits read from Claude Code itself. Null when this CLI cannot use them. */
  liveLimits: { on: boolean; lastAt: string | null } | null;
  /** The icon next to the clock. Null where this package has no app for it. */
  tray: { on: boolean; running: boolean; busy: boolean; problem: string | null; options: TrayOptions; /** Not answered yet. */ offer: boolean } | null;
  /** The newest SwapDeck version whose news the user has seen, or null when that is not known. */
  newsSeen: string | null;
  /** The same when this window opened, to mark what is new on the page itself. */
  newsBefore: string | null;
}

export type WebviewToHostMessage =
  | { type: 'ready' }
  | { type: 'refresh' }
  | { type: 'selectTab'; tab: SidebarTab }
  | { type: 'selectProvider'; providerId: string }
  | { type: 'showHome' }
  | { type: 'setSortOrder'; sortOrder: SortOrder }
  | { type: 'setAccountOrder'; provider: string; accountNumbers: number[] }
  | { type: 'setGroupOrder'; groupOrder: AccountGroupId[] }
  | { type: 'dismissClaudeSwitchTip' | 'dismissClaudeResetTip' }
  | { type: 'setQuotaDisplay'; quotaDisplay: QuotaDisplayMode }
  | { type: 'dismissNotice'; id: string }
  | { type: 'clearNotices' }
  | { type: 'toggleAutoSwitch'; provider: string; enabled: boolean }
  | { type: 'switchAccount'; provider: string; accountNumber: number; label: string }
  | { type: 'switchStrategy'; provider: string; strategy: string }
  | { type: 'toggleDisable'; provider: string; accountNumber: number; disable: boolean; label: string }
  | { type: 'toggleStandby'; provider: string; accountNumber: number; standby: boolean; label: string }
  | { type: 'setAlias'; accountNumber: number; currentAlias?: string; label: string }
  | { type: 'unsetAlias'; accountNumber: number; label: string }
  | { type: 'moveAccount'; accountNumber: number; label: string }
  | { type: 'addCurrentAccount'; provider: string }
  | { type: 'addTokenAccount' }
  | { type: 'removeAccount'; provider: string; accountNumber: number; label: string }
  | { type: 'reloginAccount'; provider?: string; accountNumber: number; label: string }
  | { type: 'reloadWindow' }
  | { type: 'openNewWindow' | 'dismissReload'; provider: ReloadBoundProvider }
  | { type: 'loginAccount'; provider: string }
  | { type: 'runSession'; provider: string; accountNumber: number; label: string }
  | { type: 'warmupAccount'; provider: string; accountNumber: number; label: string }
  | { type: 'launchRemoteControl'; accountNumber: number; label: string }
  | { type: 'openSession'; provider: string; accountNumber: number; label: string; target: SessionLaunchTarget }
  | { type: 'openSessionPicker'; provider: string; accountNumber: number; label: string }
  | { type: 'refreshInstances' }
  | { type: 'focusTrackedInstance'; id: string }
  | { type: 'redeemCodexReset'; accountNumber: number; label: string }
  | { type: 'runAutoOnce'; provider: string; dryRun: boolean }
  | { type: 'loadHistory'; days: number; provider?: string }
  | { type: 'loadTokenStats'; hours: number }
  | { type: 'setAccountThreshold'; accountNumber: number; label: string }
  | { type: 'unsetAccountThreshold'; accountNumber: number; label: string }
  | { type: 'setAccountPriority'; accountNumber: number; label: string }
  | { type: 'unsetAccountPriority'; accountNumber: number; label: string }
  | { type: 'mapWorkspaceToAccount'; accountNumber: number; label: string }
  | { type: 'unmapWorkspace' }
  | { type: 'openDesktopWindow'; accountNumber: number; label: string }
  | { type: 'loadConfig' }
  | { type: 'setConfigDirect'; key: string; value: string }
  | { type: 'unsetConfig'; key: string }
  | { type: 'loadDiagnostics' }
  | { type: 'purgeUnclaimed'; id: string }
  | { type: 'checkAndUpgradeTool' }
  | { type: 'selectCliBackend'; backend: 'auto' | CliBackendId }
  | { type: 'installCliBackend'; backend: CliBackendId }
  | { type: 'installBothBackends' }
  | { type: 'installAiTool'; tool: AiToolId }
  | { type: 'installUv' }
  | { type: 'openFullPanel' }
  | { type: 'openSetupGuide' }
  | { type: 'setEnabledProviders'; providers: string[] }
  | { type: 'finishOnboarding'; providers?: string[] }
  | { type: 'exportSessions'; provider?: string; accountNumber?: number; label?: string }
  | { type: 'importSessions' }
  | { type: 'sendToWsl'; provider?: string; accountNumber?: number; label?: string }
  | { type: 'connectDevice' | 'cancelConnect' | 'connectByAddress' }
  | { type: 'connectTo'; id: string }
  | { type: 'confirmDevice'; same: boolean }
  | { type: 'removeDevice'; id: string }
  | { type: 'shareAccount'; key: string; shared: boolean }
  | { type: 'setLiveLimits'; on: boolean }
  | { type: 'setTrayIcon'; on: boolean }
  | { type: 'startTrayIcon' }
  | { type: 'setTrayOption'; key: string; value: unknown }
  | { type: 'dismissTrayOffer' }
  | { type: 'newsSeen' }
  | { type: 'openSettings' }
  | { type: 'openOutput' };

export type HostToWebviewMessage = {
  type: 'state';
  state: SidebarState;
};
