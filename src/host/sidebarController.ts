import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AgyChatKeeper } from '../core/agyChat.ts';
import { AgySignIn, linuxAgyUsesFile } from '../core/agyLogin.ts';
import type { AgyAccounts, AgyLogin } from '../core/agyLogin.ts';
import { isForeignOsPath } from '../core/binaryDiscovery.ts';
import { accountOrderKey, applyAccountOrder, computeAutoSwitchQueue, normalizeGroupOrder } from '../core/autoOrder.ts';
import type { CcswapClient } from '../core/ccswapClient.ts';
import type { CliProcessHandle } from '../core/cliRunner.ts';
import { buildLoginArgs, buildRcArgs, buildReloginArgs, buildRunSessionArgs } from '../core/commands.ts';
import {
  detectAgyDesktop,
  detectAgyIde,
  detectClaudeDesktop,
  detectCodexDesktop,
  getDesktopProfileDir,
  isDesktopProfileEmpty,
  getAgyIdeProfileDir,
  launchAgyAppDirect,
  launchAgyIdeDirect,
  launchClaudeDesktopDirect,
  launchCodexDesktopDirect,
  listInstalledApps,
} from '../core/desktopLauncher.ts';
import { ClaudeLoginReader, claudeStoreSignature, listClaudeRecords } from '../core/deviceAccounts.ts';
import { DeviceSync, type DeviceLogin, type DeviceSyncOptions } from '../core/deviceSync.ts';
import {
  LiveLimits,
  accountOfReading,
  installLiveAddOn,
  isLiveAddOnInstalled,
  lastClaudeSwitchAt,
  mergeReadings,
  reachedSwitchLimit,
  rememberLiveAddOnOffer,
  removeLiveAddOn,
  wasLiveAddOnOffered,
  withLiveReading,
} from '../core/liveLimits.ts';
import type { LiveReading } from '../core/liveLimits.ts';
import { fillUntouchedAgyWindows } from '../core/parser.ts';
import { redactSecrets } from '../core/redactor.ts';
import { SharedAuto } from '../core/sharedAuto.ts';
import { TrayApp } from '../core/trayApp.ts';
import { TrayLink, markTrayOffered, readTrayOptions, setTrayOption, wasTrayOffered, type TrayRequest } from '../core/trayLink.ts';
import { readSignInReport, recordedSignIn } from '../core/signInReport.ts';
import type { SignInReport } from '../core/signInReport.ts';
import { waitForLoginRenewal } from '../core/storeLock.ts';
import {
  applyCodexSignIn,
  atomicWritePrivateFile,
  clearLiveClaudeCredentialsIfMoved,
  clearLiveCodexAuthIfMoved,
  decryptSessionBundle,
  dropStaleClaudeAccounts,
  encryptSessionBundle,
  ensureClaudeOnboardingComplete,
  ensureCodexFileStoreConfig,
  exportAgyAccounts,
  exportCodexAccounts,
  importAgyAccounts,
  importCodexAccounts,
  isEncryptedBundleObject,
  isLiveCodexTokenExpired,
  readLiveCodexLogin,
  normalizeImportedBundle,
  platformTag,
  readCodexSignIn,
  summarizeSessionBundle,
} from '../core/sessionTransfer.ts';
import type {
  ClaudeExportAccount,
  ClaudeExportEnvelope,
  SessionBundle,
  SessionStoreEnv,
} from '../core/sessionTransfer.ts';
import { listWslDistros } from '../core/wslTransfer.ts';
import type { WslImportResult } from '../core/wslTransfer.ts';
import type {
  AutoElsewhere,
  AutoEvent,
  AutoSwitchLiveState,
  AccountRow,
  AiToolId,
  AvailableSessionLaunchers,
  DesktopAppProvider,
  DetectedBinary,
  IdeReloadPending,
  ListSnapshot,
  QuotaWindow,
  ReloadBoundProvider,
  SessionLaunchTarget,
  SidebarNotice,
  SidebarState,
  SidebarTab,
  SortOrder,
  StatusBarSummary,
  SwitchResult,
  WebviewToHostMessage,
} from '../core/types.ts';
import type { HostAdapter, QuickPickOption } from './hostAdapter.ts';

const MAX_NOTICES = 10;
// `codex usage` and `agy usage` contact the server for every saved account.
const USAGE_FETCH_GAP_MS = 30_000;
const USAGE_FETCH_BACKGROUND_GAP_MS = 5 * 60_000;
// ccswap retries an expired token by itself; only a lasting one needs a sign-in.
const TOKEN_EXPIRED_GRACE_MS = 10 * 60_000;
const RELOAD_BOUND: ReadonlyArray<{ id: ReloadBoundProvider; name: string }> = [
  // Antigravity watches the shared login and follows a switch by itself.
  { id: 'codex', name: 'Codex' },
];
const REPAIR_WAIT_MS = 45_000;
// ccswap ignores live numbers this long after a switch: an open chat may still report the old account.
const LIVE_SETTLE_MS = 121_000;
// A check that found nothing to switch to is not repeated for every reply.
const LIVE_RETRY_MS = 60_000;
// Reaching the limit itself is news sooner, but a check that is still under way gets its time.
const LIVE_FULL_RETRY_MS = 15_000;
const AUTO_LOCK_RETRY_MS = 10_000;
const AUTO_LOCK_WAIT_MS = 60_000;
const PROVIDER_IDS = ['claude', 'codex', 'agy', 'opencode-ultra'];

/** ccswap names an account in its events as `{ number, email }`, older versions by number alone. */
function eventAccountNumber(account: unknown): string {
  const number = typeof account === 'object' && account !== null ? (account as { number?: unknown }).number : account;
  return typeof number === 'number' || typeof number === 'string' ? String(number) : '?';
}

const isLockedOut = (message: string | null | undefined): boolean => /auto-switch is already running/i.test(message ?? '');

const TOOL_NAMES: Record<string, string> = { claude: 'Claude Code', codex: 'Codex', agy: 'Antigravity', 'opencode-ultra': 'OpenCode Ultra' };
const toolName = (provider: string): string => TOOL_NAMES[provider] ?? provider;

const liveKey = (account: AccountRow): string => `${account.number}:${account.email}`;

/** Runs a CLI in a VS Code terminal. npm installs `.cmd`/`.ps1` shims a terminal cannot start. */
export function terminalCommand(
  cliPath: string,
  args: string[],
  platform: NodeJS.Platform,
): { command: string; args: string[] } {
  if (platform !== 'win32' || /\.exe$/i.test(cliPath)) {
    return { command: cliPath, args };
  }
  const quote = (text: string): string => `'${text.replaceAll("'", "''")}'`;
  return {
    command: 'powershell.exe',
    args: [
      '-NoLogo',
      '-NoProfile',
      '-ExecutionPolicy',
      'Bypass',
      '-Command',
      `& ${[cliPath, ...args].map(quote).join(' ')}; exit $LASTEXITCODE`,
    ],
  };
}

/** A reading taken before a window reset says nothing about the new window. */
export function settleElapsedWindow(window: QuotaWindow, now: number): QuotaWindow {
  const reset = window.resetsAt ? Date.parse(window.resetsAt) : NaN;
  if (!(reset <= now)) return window;
  return { ...window, pct: 0, countdown: null, clock: null, aheadOfPace: false, elapsed: true };
}

const DAY_S = 24 * 60 * 60;

/** ccswap files any short Codex limit under "5h", but free plans have a 24-hour one. */
export function relabelDailyWindow(account: AccountRow, known: boolean): AccountRow {
  return {
    ...account,
    windows: account.windows.map((w) =>
      w.id === '5h' && (known || isLongerThanFiveHours(w, account)) ? { ...w, label: '24h', durationS: DAY_S } : w,
    ),
  };
}

function isLongerThanFiveHours(window: QuotaWindow, account: AccountRow): boolean {
  const readAt = Date.parse(account.usageFetchedAt ?? account.lastGoodFetchedAt ?? '');
  return Date.parse(window.resetsAt ?? '') - readAt > FIVE_HOURS_MS + 10 * 60_000;
}

const FIVE_HOURS_MS = 5 * 60 * 60_000;
// Long enough for the CLI's slowest check of an account that is not in use.
const WARMUP_ESTIMATE_MS = 20 * 60_000;
/** Claude starts a 5-hour window on a full ten minutes: one opened at 1:52 began at 1:50. */
const CLAUDE_WINDOW_STEP_MS = 10 * 60_000;

/**
 * The CLI re-reads idle accounts only every ten minutes or so. Until it does, shows the
 * timer a warm-up just started as an estimate instead of the reading from before it.
 */
export function showWarmedUpWindow(account: AccountRow, warmedAt: number | undefined, now: number, stepMs = 1): AccountRow {
  const readAt = Date.parse(account.usageFetchedAt ?? account.lastGoodFetchedAt ?? '');
  if (warmedAt === undefined || readAt > warmedAt || now - warmedAt > WARMUP_ESTIMATE_MS) return account;
  const resetsAt = Math.floor(warmedAt / stepMs) * stepMs + FIVE_HOURS_MS;
  const minutes = Math.max(0, Math.floor((resetsAt - now) / 60_000));
  return {
    ...account,
    windows: account.windows.map((w) =>
      w.id === '5h' && !w.pct && (!w.resetsAt || w.elapsed)
        ? {
            ...w,
            elapsed: false,
            resetsAt: new Date(resetsAt).toISOString(),
            countdown: `~${Math.floor(minutes / 60)}h ${minutes % 60}m`,
          }
        : w,
    ),
  };
}

/** No usable reading, an old one, or one from before a reset. */
function needsUsageReading(accounts: AccountRow[], maxAgeMs: number, now = Date.now()): boolean {
  return accounts.some(
    (a) =>
      !a.disabled &&
      (a.usageStatus === 'unavailable' ||
        now - Date.parse(a.usageFetchedAt ?? '') >= maxAgeMs || a.windows.some((w) => settleElapsedWindow(w, now).elapsed === true)),
  );
}

/** Same, but a failed sign-in stays on screen so its reason can be read. */
export function signInCommand(
  cliPath: string,
  args: string[],
  platform: NodeJS.Platform,
): { command: string; args: string[] } {
  const hint = 'The sign-in did not finish. The reason is above. Press Enter to close.';
  if (platform !== 'win32') {
    const script = `"$0" "$@"; code=$?; if [ $code -ne 0 ]; then printf '\\n%s ' '${hint}'; read -r _; fi; exit $code`;
    return { command: '/bin/sh', args: ['-c', script, cliPath, ...args] };
  }
  const quote = (text: string): string => `'${text.replaceAll("'", "''")}'`;
  const script = `& ${[cliPath, ...args].map(quote).join(' ')}; $code = $LASTEXITCODE; if ($code -ne 0) { Write-Host ''; $null = Read-Host '${hint}' }; exit $code`;
  return {
    command: 'powershell.exe',
    args: ['-NoLogo', '-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', script],
  };
}

function enabledProviders(value: unknown): string[] {
  const ids = PROVIDER_IDS.filter((id) => Array.isArray(value) && value.includes(id));
  return ids.length ? ids : ['claude', 'codex'];
}

const IDLE_AUTO_SWITCH: AutoSwitchLiveState = {
  running: false,
  startedAt: null,
  lastEvent: null,
  lastMessage: null,
  pid: null,
};

export interface SidebarControllerOptions {
  platform?: NodeJS.Platform;
  storeEnv?: SessionStoreEnv;
  listWslDistrosFn?: () => Promise<string[]>;
  importBundleToWslFn?: (
    distro: string,
    bundle: SessionBundle,
    options: { force: boolean; activate: boolean },
  ) => Promise<WslImportResult>;
  detectDesktop?: typeof detectClaudeDesktop;
  detectCodexDesktop?: typeof detectCodexDesktop;
  detectAgyDesktop?: typeof detectAgyDesktop;
  detectAgyIde?: typeof detectAgyIde;
  launchDesktop?: typeof launchClaudeDesktopDirect;
  launchCodexDesktop?: typeof launchCodexDesktopDirect;
  launchAgyApp?: typeof launchAgyAppDirect;
  launchAgyIde?: typeof launchAgyIdeDirect;
  listApps?: typeof listInstalledApps;
  /** Antigravity accounts on Windows; tests pass an in-memory one. */
  agyAccounts?: AgyAccounts | null;
  deviceSync?: DeviceSyncOptions;
  /** How often to look for new limits from Claude Code. */
  liveTickMs?: number;
  /** How often to look what other windows do with Auto-Switch. 0 keeps this window to itself. */
  autoTickMs?: number;
  /** The app for the icon next to the clock; tests pass one that starts nothing. */
  trayApp?: Pick<TrayApp, 'start' | 'stop' | 'running'> | null;
  /** How often to look for requests from that icon. */
  trayTickMs?: number;
}

export class SidebarController {
  private readonly client: CcswapClient;
  private readonly host: HostAdapter;
  private readonly platform: NodeJS.Platform;
  private readonly storeEnv: SessionStoreEnv;
  private readonly listWslDistrosFn: () => Promise<string[]>;
  private readonly importBundleToWslFn: (
    distro: string,
    bundle: SessionBundle,
    options: { force: boolean; activate: boolean },
  ) => Promise<WslImportResult>;
  private readonly detectDesktopFn: typeof detectClaudeDesktop;
  private readonly detectCodexDesktopFn: typeof detectCodexDesktop;
  private readonly detectAgyDesktopFn: typeof detectAgyDesktop;
  private readonly detectAgyIdeFn: typeof detectAgyIde;
  private readonly launchDesktopFn: typeof launchClaudeDesktopDirect;
  private readonly launchCodexDesktopFn: typeof launchCodexDesktopDirect;
  private readonly launchAgyAppFn: typeof launchAgyAppDirect;
  private readonly launchAgyIdeFn: typeof launchAgyIdeDirect;
  private readonly listAppsFn: typeof listInstalledApps;
  private readonly agyAccounts: AgyAccounts | null;
  private agyActive: { number: number | null; checkedAt: number } = { number: null, checkedAt: 0 };
  private codexDeadLogins = new Set<number>();
  private tokenExpiredSince = new Map<string, number>();
  private lastUsageFetch: Record<ReloadBoundProvider, number> = { codex: 0, agy: 0 };
  /** Account each open extension loaded at start; it keeps that one until a reload. */
  private readonly ideLoaded = new Map<ReloadBoundProvider, { key: string; label: string | null }>();
  private readonly ideRenewed = new Set<ReloadBoundProvider>();
  private holdReloadOffer = false;
  /** The open Codex tab moving to the active account, and which account that is. */
  private codexFollow: { key: string; done: Promise<void> } | null = null;
  /** Account the open Codex tab could not be moved to; it needs a reload. */
  private codexStuckOn: string | null = null;
  private readonly warmedAt = new Map<string, number>();
  /** Accounts seen with a 24-hour limit; the length cannot be told once it is under 5h. */
  private readonly dailyLimit = new Set<string>();
  private agyUsageRun: Promise<void> | null = null;
  private readonly agyChat: AgyChatKeeper;
  private readonly announcedLogins = new Set<string>();
  private readonly lostSince = new Map<string, number>();
  private agyActiveEmail: string | null = null;
  private readonly claudeLogins: ClaudeLoginReader;
  private readonly devices: DeviceSync;
  private readonly live: LiveLimits;
  private readonly shared: SharedAuto;
  private readonly trayApp: Pick<TrayApp, 'start' | 'stop' | 'running'> | null;
  private readonly trayLink: TrayLink;
  private trayWork: Promise<void> = Promise.resolve();
  private seenSwitchAt: number | null = null;
  /** Another loop still held ccswap's lock, such as one that a closing window leaves behind. */
  private readonly autoLocked = new Map<string, { since: number; until: number }>();
  private readonly liveReadings = new Map<string, LiveReading>();
  /** Chats that hit the limit since the last switch. */
  private readonly stoppedChats = new Set<string>();
  private liveCheck: { running: Promise<void> | null; readingAt: number; at: number; full: boolean } = { running: null, readingAt: 0, at: 0, full: false };
  private liveTimer: ReturnType<typeof setTimeout> | null = null;
  /** What made Auto-Switch look again, for the notice after it switched. */
  private liveReason: { text: string; at: number } | null = null;
  /** Claude accounts the CLI reported as signed out, and when that check began. */
  private claudeRefused = { at: 0, numbers: new Set<number>() };
  private autoSwitchStopping: Promise<void> = Promise.resolve();
  /** Folders of Codex sign-ins still open, removed when the window closes. */
  private readonly signInDirs = new Set<string>();
  private agySignIn: { flow: AgySignIn; terminal: string } | null = null;
  private state: SidebarState;
  private binary: DetectedBinary | null = null;
  private pollTimer: ReturnType<typeof setInterval> | null = null;
  /** The running Auto-Switch loops, by provider. */
  private readonly autoSwitchHandles = new Map<string, CliProcessHandle>();
  private activeRefreshPromise: Promise<void> | null = null;
  private queuedForegroundRefresh: { forceProbe: boolean; background: boolean } | null = null;
  /** Grows with every switch, so a listing that began before one is not shown after it. */
  private switches = 0;
  private interactiveFlowDepth = 0;
  private noticeSeq = 0;
  private allProviders: NonNullable<SidebarState['snapshot']>['providers'] = [];

  constructor(client: CcswapClient, host: HostAdapter, options?: SidebarControllerOptions) {
    this.client = client;
    this.host = host;
    this.platform = options?.platform ?? process.platform;
    this.storeEnv = options?.storeEnv ?? { platform: this.platform };
    this.listWslDistrosFn = options?.listWslDistrosFn ?? (() => listWslDistros(this.platform));
    this.importBundleToWslFn =
      options?.importBundleToWslFn ??
      ((distro, bundle, opts) => this.client.importBundleToWsl(distro, bundle, opts));
    this.detectDesktopFn = options?.detectDesktop ?? detectClaudeDesktop;
    this.detectCodexDesktopFn = options?.detectCodexDesktop ?? detectCodexDesktop;
    this.detectAgyDesktopFn = options?.detectAgyDesktop ?? detectAgyDesktop;
    this.detectAgyIdeFn = options?.detectAgyIde ?? detectAgyIde;
    this.launchDesktopFn = options?.launchDesktop ?? launchClaudeDesktopDirect;
    this.launchCodexDesktopFn = options?.launchCodexDesktop ?? launchCodexDesktopDirect;
    this.launchAgyAppFn = options?.launchAgyApp ?? launchAgyAppDirect;
    this.launchAgyIdeFn = options?.launchAgyIde ?? launchAgyIdeDirect;
    this.listAppsFn = options?.listApps ?? listInstalledApps;
    this.agyChat = new AgyChatKeeper(host.agyChat);
    this.agyAccounts =
      options?.agyAccounts !== undefined ? options.agyAccounts : client.createAgyAccounts(this.storeEnv);
    const cfg = host.getConfig();
    const providers = enabledProviders(cfg.enabledProviders);
    this.state = {
      platform: this.platform,
      enabledProviders: providers,
      extensionVersion: host.getExtensionVersion(),
      activeTab: 'accounts',
      selectedProvider: providers.find((id) => id === host.getLastView()?.provider) ?? providers[0],
      homeOpen: host.getLastView()?.home ?? true,
      showClaudeResetTip: cfg.showClaudeResetTip !== false,
      showClaudeSwitchTip: cfg.showClaudeSwitchTip !== false,
      quotaDisplay: cfg.quotaDisplay,
      sortOrder: cfg.sortOrder,
      groupOrder: normalizeGroupOrder(cfg.groupOrder),
      loading: false,
      busyAction: null,
      binaryMissing: false,
      lastError: null,
      notices: [],
      autoSwitch: {},
      autoElsewhere: [],
      autoQueues: [],
      compatibility: null,
      snapshot: null,
      history: null,
      historyDays: 7,
      tokenStats: null,
      tokenStatsHours: 24,
      workspaceFolder: host.getWorkspaceFolder(),
      desktopWindows: [],
      trackedInstances: [],
      availableBackends: [],
      aiTools: [],
      packageManager: null,
      sessionLaunchers: {
        claudeCodeExt: false,
        codexExt: false,
        claudeDesktop: false,
        codexDesktop: false,
        agyApp: false,
        agyIde: false,
        agyExt: false,
        agyCli: false,
      },
      config: null,
      lastAutoResult: null,
      unclaimed: [],
      hubStatus: null,
      guardStatus: null,
      updatePlan: null,
      lastUpdateResult: null,
      lastRefreshedAt: null,
      ideReload: [],
      agyIde: host.getAgyIde(),
      checkingUsage: false,
      devices: null,
      liveLimits: null,
      tray: null,
      newsSeen: host.getNewsSeen(),
      newsBefore: host.getNewsSeen(),
    };
    this.claudeLogins = new ClaudeLoginReader(client, this.storeEnv);
    this.devices = this.createDeviceSync(options?.deviceSync);
    this.live = new LiveLimits(
      this.storeEnv,
      () => this.autoSwitchesClaude,
      (reading) => this.onLiveReading(reading),
      options?.liveTickMs,
    );
    this.shared = new SharedAuto(
      this.storeEnv,
      () => host.getWorkspaceFolder()?.split(/[\\/]/).pop() || null,
      {
        running: (provider) => {
          const { running, startedAt, lastMessage } = this.autoSwitchOf(provider);
          return running ? { startedAt, message: lastMessage } : null;
        },
        canStart: (provider) =>
          Boolean(
            this.binary && this.state.compatibility?.capabilities.auto && this.state.snapshot &&
              !this.state.busyAction && !this.autoSwitchHandles.has(provider) &&
              Date.now() >= (this.autoLocked.get(provider)?.until ?? 0) && this.state.enabledProviders.includes(provider) && this.canAutoSwitch(provider),
          ),
        start: (provider) => this.toggleAutoSwitch(provider, true, true),
        stop: async (provider) => {
          this.stopAutoSwitchProcess(provider, true);
          this.updateStatusBar();
          this.pushState();
          await this.autoSwitchStopping;
        },
        // Another window changed a rule.
        restart: (provider) => void this.loadConfig().then(() => this.restartAutoSwitch(provider)),
        looked: (elsewhere) => this.showSharedAuto(elsewhere),
      },
      options?.autoTickMs,
    );
    const trayProgram = host.getTrayProgram();
    this.trayApp =
      options?.trayApp !== undefined
        ? options.trayApp
        : trayProgram
          ? new TrayApp({ bundled: trayProgram, version: host.getExtensionVersion(), env: this.storeEnv })
          : null;
    this.trayLink = new TrayLink(
      this.storeEnv,
      {
        window: () => ({ ...host.getWindow(), ccswap: this.binary?.path ?? null }),
        handle: (request) => this.onTrayRequest(request),
        looked: () => this.showTrayChanges(),
      },
      options?.trayTickMs,
    );
    if (this.trayApp) this.state = { ...this.state, tray: { on: false, running: false, busy: false, problem: null, options: readTrayOptions(this.storeEnv), offer: !wasTrayOffered(this.storeEnv) } };
  }

  /** Starts or closes the icon next to the clock when its setting says so. */
  private applyTray(): void {
    const { tray } = this.state;
    const on = this.host.getConfig().trayIcon === true;
    if (!tray || !this.trayApp || tray.on === on) return;
    this.state = { ...this.state, tray: { ...tray, on, problem: null, offer: tray.offer && !on } };
    if (on) {
      if (tray.offer) markTrayOffered(this.storeEnv);
      this.trayLink.start();
      this.trayLink.publish(this.state);
      void this.runTray((app) => app.start());
    } else {
      this.trayLink.stop();
      void this.runTray((app) => app.stop());
    }
  }

  /** One at a time: a quick off and on must not start the app while it is closing. */
  private runTray(change: (app: Pick<TrayApp, 'start' | 'stop'>) => Promise<void>): Promise<void> {
    this.trayWork = this.trayWork.then(() => this.changeTray(change));
    return this.trayWork;
  }

  private async changeTray(change: (app: Pick<TrayApp, 'start' | 'stop'>) => Promise<void>): Promise<void> {
    const app = this.trayApp;
    if (!app) return;
    const show = (busy: boolean, problem: string | null): void => {
      if (!this.state.tray) return;
      this.state = { ...this.state, tray: { ...this.state.tray, busy, problem, running: app.running() !== null } };
      this.pushState();
    };
    show(true, null);
    try {
      await change(app);
      show(false, null);
    } catch (err) {
      const message = redactSecrets(err instanceof Error ? err.message : String(err));
      this.host.log('error', `Icon next to the clock: ${message}`);
      show(false, message);
    }
  }

  /** The app can be closed, and its options changed, from its own menu and panel. */
  private showTrayChanges(): void {
    const { tray } = this.state;
    if (!tray) return;
    const next = { ...tray, running: tray.busy ? tray.running : this.trayApp?.running() !== null, options: readTrayOptions(this.storeEnv) };
    if (JSON.stringify(next) === JSON.stringify(tray)) return;
    this.state = { ...this.state, tray: next };
    this.pushState();
  }

  /** Something pressed in the icon's panel. Resolves to what went wrong, or null. */
  private async onTrayRequest(request: TrayRequest): Promise<string | null> {
    if (request.do === 'open') {
      this.host.openFullPanel();
      return null;
    }
    if (request.do === 'check') {
      await this.handleMessage({ type: 'refresh' });
      return this.state.lastError;
    }
    const provider = this.state.snapshot?.providers.find((p) => p.id === request.tool);
    if (!provider) return 'SwapDeck no longer shows this tool.';
    const before = this.noticeSeq;
    if (request.do === 'auto') {
      const isOn = this.autoSwitchOf(provider.id).running || this.state.autoElsewhere.some((a) => a.provider === provider.id);
      if (isOn !== request.on) this.toggleAutoSwitch(provider.id, request.on);
    } else {
      const account = provider.accounts.find((a) => a.number === request.number);
      if (!account) return 'This account is no longer in SwapDeck.';
      if (this.state.busyAction || this.interactiveFlowDepth > 0) return 'SwapDeck is busy in VS Code. Try again in a moment.';
      await this.switchByNumber(provider.id, account.number);
    }
    const problem = this.state.notices.find((n) => Number(n.id.slice(2)) > before && (n.severity === 'error' || n.severity === 'warning'));
    return problem?.message ?? null;
  }

  private createDeviceSync(options?: DeviceSyncOptions): DeviceSync {
    return new DeviceSync(
      {
        listAccounts: () => listClaudeRecords(this.storeEnv),
        signature: () => claudeStoreSignature(this.storeEnv),
        busy: () => this.state.busyAction !== null || this.interactiveFlowDepth > 0 || this.binary === null || this.state.snapshot === null,
        readLogins: async (fresh) => {
          if (!this.binary) return null;
          if (fresh) this.claudeLogins.forget();
          const rows = this.allProviders.find((p) => p.id === 'claude')?.accounts ?? [];
          const { at, numbers } = this.claudeRefused;
          const logins = await this.claudeLogins.read(this.binary, (number) => {
            const row = rows.find((a) => a.number === number);
            return row && { active: row.active, refusedAt: numbers.has(number) ? at : null };
          });
          // Claude Code just deleted a login. Only a new listing can say why.
          if (logins?.some((l) => !l.entry && l.refusedAt === null)) void this.refresh(false, true);
          return logins;
        },
        store: (entry, existing) => this.storeDeviceLogin(entry, existing),
        changed: () => this.showDevices(),
        tell: (severity, message) => {
          this.addNotice(severity, message, { quiet: false });
          this.pushState();
        },
        log: (message) => this.host.log('info', message),
      },
      this.storeEnv,
      options,
    );
  }

  /** A login that is swapped out by an older ccswap may be thrown away, so those cannot take part. */
  private get devicesSupported(): boolean {
    const report = this.state.compatibility;
    return Boolean(report?.binary.kind === 'ccswap' && report.capabilities.exportImport && !report.losesRenewedLogins);
  }

  private showSharedAuto(elsewhere: AutoElsewhere[]): void {
    const { autoElsewhere, liveLimits } = this.state;
    // An account change made in another window is shown here without waiting for the next poll.
    const switchedAt = lastClaudeSwitchAt(this.storeEnv);
    if (this.seenSwitchAt !== null && switchedAt > this.seenSwitchAt && this.state.snapshot) void this.refresh(false, true);
    this.seenSwitchAt = switchedAt;
    const on = isLiveAddOnInstalled(this.storeEnv);
    const liveChanged = liveLimits !== null && liveLimits.on !== on;
    if (!liveChanged && JSON.stringify(elsewhere) === JSON.stringify(autoElsewhere)) return;
    this.state = { ...this.state, autoElsewhere: elsewhere, liveLimits: liveChanged ? { on, lastAt: null } : liveLimits };
    this.updateStatusBar();
    this.pushState();
  }

  private autoSwitchOf(provider: string): AutoSwitchLiveState {
    return this.state.autoSwitch[provider] ?? IDLE_AUTO_SWITCH;
  }

  private setAutoSwitch(provider: string, change: Partial<AutoSwitchLiveState>): void {
    this.state = {
      ...this.state,
      autoSwitch: { ...this.state.autoSwitch, [provider]: { ...this.autoSwitchOf(provider), ...change } },
    };
  }

  private get autoSwitching(): string[] {
    return Object.keys(this.state.autoSwitch).filter((provider) => this.state.autoSwitch[provider].running);
  }

  private canAutoSwitch(provider: string): boolean {
    return Boolean(this.allProviders.find((p) => p.id === provider)?.capabilities.autoSwitch);
  }

  /** A loop reads its rules, and looks at the accounts, when it starts. */
  private async restartAutoSwitch(provider: string): Promise<void> {
    this.endAutoSwitchProcess(provider);
    await this.autoSwitchStopping;
    // Turned off or paused meanwhile.
    if (this.binary && this.autoSwitchOf(provider).running && !this.autoSwitchHandles.has(provider)) this.startAutoSwitchProcess(this.binary, provider);
  }

  private get autoSwitchesClaude(): boolean {
    return this.autoSwitchOf('claude').running;
  }

  /** ccswap takes live numbers since 1.15.0, the version that also keeps renewed logins. */
  private get liveLimitsSupported(): boolean {
    const report = this.state.compatibility;
    return Boolean(report?.binary.kind === 'ccswap' && report.capabilities.auto && !report.losesRenewedLogins);
  }

  private startLiveLimits(): void {
    if (!this.liveLimitsSupported) {
      this.live.stop();
      this.state = { ...this.state, liveLimits: null };
      return;
    }
    if (!this.state.liveLimits) {
      const on = isLiveAddOnInstalled(this.storeEnv);
      // An add-on from an older SwapDeck is brought up to date.
      if (on) this.cleanUp(() => installLiveAddOn(this.storeEnv));
      this.state = { ...this.state, liveLimits: { on, lastAt: null } };
    }
    this.live.start();
  }

  private setLiveLimits(on: boolean): void {
    if (!this.liveLimitsSupported) return;
    try {
      if (on) installLiveAddOn(this.storeEnv);
      else removeLiveAddOn(this.storeEnv);
      this.state = { ...this.state, liveLimits: { on, lastAt: null } };
      this.addNotice(
        on ? 'success' : 'info',
        on
          ? 'Live limits are on for new Claude chats. Reload VS Code to include the ones that are open.'
          : 'Live limits are off. Chats that are already open stop reporting when you close them.',
      );
    } catch (err) {
      this.addNotice('error', `Live limits could not be changed: ${redactSecrets(err instanceof Error ? err.message : String(err))}`);
    }
    this.pushState();
  }

  /** Asked once, because it adds a file to Claude Code's own folder. */
  private async offerLiveLimits(): Promise<void> {
    if (!this.state.liveLimits || this.state.liveLimits.on || wasLiveAddOnOffered(this.storeEnv)) return;
    this.cleanUp(() => rememberLiveAddOnOffer(this.storeEnv));
    const yes = await this.host.confirmModal(
      'Switch before Claude stops?',
      'Claude can only be asked for your usage every few minutes, so several chats at once may hit the limit before SwapDeck notices. With live limits, Claude Code tells SwapDeck the numbers after every reply.\n\nThis adds a small add-on to Claude Code. It saves only the limit percentages, on this computer. You can turn it off on the Auto page.',
      'Turn On',
    );
    if (yes) this.setLiveLimits(true);
  }

  private withLive(providers: ListSnapshot['providers']): ListSnapshot['providers'] {
    const now = Date.now();
    return providers.map((p) =>
      p.id === 'claude' ? { ...p, accounts: p.accounts.map((a) => withLiveReading(a, this.liveReadings.get(liveKey(a)), now)) } : p,
    );
  }

  private onLiveReading(reading: LiveReading): void {
    const account = accountOfReading(reading, this.allProviders.find((p) => p.id === 'claude')?.accounts ?? []);
    if (!account) return;
    const key = liveKey(account);
    this.liveReadings.set(key, mergeReadings(this.liveReadings.get(key), reading));
    if (reading.stoppedChat) {
      if (account.active) this.stoppedChats.add(reading.stoppedChat);
    } else if (this.state.liveLimits) {
      this.state = { ...this.state, liveLimits: { ...this.state.liveLimits, lastAt: new Date(reading.at).toISOString() } };
    }
    this.allProviders = this.withLive(this.allProviders);
    this.applyProviders(this.state.enabledProviders);
    this.updateStatusBar();
    this.pushState();
    this.switchOnLiveLimit();
  }

  /**
   * Lets ccswap decide now instead of at its next look. The running loop would get there too,
   * but Claude answers its usage requests only every few minutes.
   */
  private switchOnLiveLimit(): void {
    if (this.liveTimer) clearTimeout(this.liveTimer);
    this.liveTimer = null;
    const binary = this.binary;
    const account = this.allProviders.find((p) => p.id === 'claude')?.accounts.find((a) => a.active);
    const reading = account && this.liveReadings.get(liveKey(account));
    if (!binary || !account || !reading || !this.autoSwitchesClaude || this.liveCheck.running) return;
    // Also when ccswap has read a newer number meanwhile: its loop may not look at it for a minute.
    const reached = reading.at > this.liveCheck.readingAt ? reachedSwitchLimit(account, this.state.config?.entries ?? []) : null;
    if (!reached) return;
    const full = reached.pct >= 100;
    const wait = Math.max(
      lastClaudeSwitchAt(this.storeEnv) + LIVE_SETTLE_MS - Date.now(),
      this.liveCheck.at + (full && !this.liveCheck.full ? LIVE_FULL_RETRY_MS : LIVE_RETRY_MS) - Date.now(),
      this.state.busyAction ? 1_000 : 0,
    );
    if (wait > 0) {
      this.liveTimer = setTimeout(() => this.switchOnLiveLimit(), wait);
      this.liveTimer.unref?.();
      return;
    }
    this.liveCheck = { running: null, readingAt: reading.at, at: Date.now(), full };
    this.liveCheck.running = this.checkLiveLimit(binary, account, reading, reached)
      .catch((err) => this.host.log('error', `[live] ${redactSecrets(err instanceof Error ? err.message : String(err))}`))
      .then(() => {
        this.liveCheck.running = null;
        this.switchOnLiveLimit();
      });
  }

  /** A loop that starts looks at the accounts at once. A single check is refused while the loop runs. */
  private async checkLiveLimit(
    binary: DetectedBinary,
    account: AccountRow,
    reading: LiveReading,
    reached: { id: string; pct: number },
  ): Promise<void> {
    this.host.log('info', `[live] #${account.number} is at ${reached.pct}% (${reached.id}). Auto-Switch checks now.`);
    const lastSwitch = lastClaudeSwitchAt(this.storeEnv);
    await this.client.reportClaudeUsage(binary, reading.windows);
    // Turned off, or the loop or another window was faster.
    if (!this.autoSwitchesClaude || lastClaudeSwitchAt(this.storeEnv) !== lastSwitch) return;
    this.liveReason = {
      text: `#${account.number} reached ${Math.floor(reached.pct)}% of its ${reached.id === '5h' ? '5-hour' : 'weekly'} limit`,
      at: Date.now(),
    };
    await this.restartAutoSwitch('claude');
  }

  private autoSwitchEnded(provider: string): void {
    if (!isLockedOut(this.autoSwitchOf(provider).lastMessage)) {
      this.shared.ended(provider);
      return;
    }
    const now = Date.now();
    const lock = this.autoLocked.get(provider);
    const since = lock && now - lock.until <= AUTO_LOCK_RETRY_MS ? lock.since : now;
    this.autoLocked.set(provider, { since, until: now + AUTO_LOCK_RETRY_MS });
    if (now - since < AUTO_LOCK_WAIT_MS) return;
    this.autoLocked.delete(provider);
    this.shared.ended(provider);
    this.addNotice('warning', `Another program on this computer already runs Auto-Switch for ${toolName(provider)}, such as ccswap in a terminal. Stop it there to use the switch here.`);
  }

  private announceAutoSwitch(provider: string, event: AutoEvent): void {
    const to = eventAccountNumber(event.to);
    const stopped = provider === 'claude' ? this.stoppedChats.size : 0;
    // A later switch has a reason of its own.
    const why = provider === 'claude' && this.liveReason && Date.now() - this.liveReason.at < LIVE_RETRY_MS ? this.liveReason.text : null;
    if (provider === 'claude') {
      this.liveReason = null;
      this.stoppedChats.clear();
    }
    this.addNotice(
      'success',
      [
        why ? `${why}. Auto-Switch moved to #${to}.` : `Auto-Switch moved ${toolName(provider)} to #${to}${event.reason ? ` (${event.reason})` : ''}.`,
        ...(stopped > 0 ? [`${stopped === 1 ? 'One chat' : `${stopped} chats`} had stopped already. Send "continue" there.`] : []),
      ].join(' '),
      stopped > 0 ? { quiet: false } : undefined,
    );
    const account = this.allProviders.find((p) => p.id === provider)?.accounts.find((a) => String(a.number) === String(to));
    this.trayLink.announce(provider, account?.alias || account?.email || `#${to}`, why);
  }

  private showDevices(): void {
    this.state = { ...this.state, devices: this.devicesSupported ? this.devices.view() : null };
    this.pushState();
  }

  /** Stores a login from another device. The account in use here stays the one in use. */
  private async storeDeviceLogin(entry: ClaudeExportAccount, existing: DeviceLogin | undefined): Promise<void> {
    const binary = this.binary;
    if (!binary) throw new Error('ccswap was not found.');
    const record = listClaudeRecords(this.storeEnv)?.find((r) => r.key === existing?.key);
    const resumeAutoSwitch = await this.pauseAutoSwitch();
    this.setBusy('Updating a sign-in from another device...');
    try {
      const account: ClaudeExportAccount = { ...entry };
      if (record) {
        // The import replaces these too, and they belong to this device.
        account.number = record.number;
        delete account.alias;
        if (record.alias) account.alias = record.alias;
        if (record.standby) account.standby = true;
      }
      await this.client.importClaudeAccounts(
        binary,
        { version: 1, exportedAt: new Date().toISOString(), encrypted: false, activeAccountNumber: null, accounts: [account] },
        { force: Boolean(record) },
      );
      if (record?.disabled) await this.client.setDisabled(binary, 'claude', record.number, true);
      if (record && existing?.active) {
        // Asked again, because a forced switch to an account no longer in use would change accounts.
        const now = await this.client.list(binary, { capabilities: this.state.compatibility?.capabilities });
        if (now.providers.find((p) => p.id === 'claude')?.accounts.some((a) => a.active && a.number === record.number)) {
          await this.client.forceSwitchAccount(binary, 'claude', record.number);
        }
      }
      this.switches += 1;
    } finally {
      this.claudeLogins.forget();
      this.setBusy(null);
      resumeAutoSwitch();
    }
    await this.refresh();
  }

  getState(): SidebarState {
    return this.state;
  }

  startPolling(): void {
    this.stopPolling();
    const seconds = this.host.getConfig().autoRefreshSeconds;
    if (!Number.isFinite(seconds) || seconds <= 0) {
      return;
    }
    const intervalMs = Math.max(15, seconds) * 1000;
    this.pollTimer = setInterval(() => {
      // Read-only polling only; never switches accounts automatically or interrupts dialogs.
      if (!this.state.busyAction && this.interactiveFlowDepth === 0) void this.refresh(false, true);
    }, intervalMs);
  }

  stopPolling(): void {
    if (this.pollTimer !== null) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
  }

  private showProvider(id: string): void {
    this.state = { ...this.state, selectedProvider: id, homeOpen: false };
    void this.host.setLastView({ provider: id, home: false });
  }

  private applyProviders(ids: string[]): void {
    const { snapshot, selectedProvider } = this.state;
    const providers = this.allProviders.filter((p) => ids.includes(p.id));
    for (const provider of this.autoSwitching.filter((id) => !ids.includes(id))) {
      this.stopAutoSwitchProcess(provider, true);
      this.shared.set(provider, false);
    }
    this.state = {
      ...this.state,
      enabledProviders: ids,
      snapshot: snapshot ? { ...snapshot, providers } : null,
      selectedProvider: providers.some((p) => p.id === selectedProvider)
        ? selectedProvider
        : providers[0]?.id ?? (ids.includes(selectedProvider) ? selectedProvider : ids[0]),
    };
    this.recomputeAutoQueue();
  }

  onConfigChanged(): void {
    const cfg = this.host.getConfig();
    this.state = {
      ...this.state,
      showClaudeResetTip: cfg.showClaudeResetTip !== false,
      showClaudeSwitchTip: cfg.showClaudeSwitchTip !== false,
      quotaDisplay: cfg.quotaDisplay,
      sortOrder: cfg.sortOrder,
      groupOrder: normalizeGroupOrder(cfg.groupOrder),
      sessionLaunchers: this.computeSessionLaunchers(),
    };
    this.applyProviders(enabledProviders(cfg.enabledProviders));
    if (this.state.snapshot) this.applyTray();
    this.startPolling();
    this.pushState();
    this.updateStatusBar();
  }

  /** Resolves once Auto-Switch has stopped without cutting off a login renewal. */
  dispose(): Promise<void> {
    this.stopPolling();
    this.devices.dispose();
    this.live.stop();
    this.trayLink.stop();
    if (this.liveTimer) clearTimeout(this.liveTimer);
    this.stopAutoSwitches();
    // Another window may carry on, but only once this loop is gone.
    this.autoSwitchStopping = this.autoSwitchStopping.finally(() => this.shared.stop());
    for (const dir of [...this.signInDirs]) this.discardSignInDir(dir);
    this.closeAgySignIn();
    return this.autoSwitchStopping;
  }

  private endAutoSwitchProcess(provider: string): void {
    const handle = this.autoSwitchHandles.get(provider);
    if (!handle) return;
    this.autoSwitchHandles.delete(provider);
    const renewal = this.platform === 'win32' ? waitForLoginRenewal(this.storeEnv) : null;
    let exited: Promise<void> | undefined;
    if (renewal) {
      exited = renewal.then(() => {
        handle.stop();
        return handle.exited;
      });
    } else {
      handle.stop();
      exited = handle.exited;
    }
    this.autoSwitchStopping = Promise.all([this.autoSwitchStopping, exited]).then(() => {});
  }

  private stopAutoSwitchProcess(provider: string, byChoice: boolean): void {
    this.endAutoSwitchProcess(provider);
    if (!this.autoSwitchOf(provider).running && !byChoice) return;
    this.setAutoSwitch(provider, { running: false, pid: null, ...(byChoice ? { lastMessage: 'Stopped' } : {}) });
  }

  private stopAutoSwitches(): void {
    for (const provider of this.autoSwitching) this.stopAutoSwitchProcess(provider, false);
  }

  private recomputeAutoQueue(): void {
    const strategy = this.state.config?.entries.find((e) => e.key === 'autoswitch.strategy')?.displayValue || 'best';
    const providers = (this.state.snapshot?.providers ?? []).filter((p) => p.capabilities.autoSwitch);
    this.state = { ...this.state, autoQueues: providers.map((p) => computeAutoSwitchQueue(p, strategy)) };
  }

  private toggleAutoSwitch(provider: string, enabled: boolean, quiet = false): void {
    if (!enabled) {
      if (this.autoSwitchOf(provider).running) this.stopAutoSwitchProcess(provider, true);
      this.shared.set(provider, false);
      this.state = { ...this.state, autoElsewhere: this.shared.elsewhere() };
      this.recomputeAutoQueue();
      this.addNotice('info', `Auto-Switch is off for ${toolName(provider)}.`);
      this.updateStatusBar();
      this.pushState();
      return;
    }

    const binary = this.ensureBinary();
    if (!binary) {
      return;
    }
    if (!this.state.compatibility?.capabilities.auto) {
      this.addNotice('warning', 'Installed CLI does not advertise the auto command.');
      this.pushState();
      return;
    }

    if (!this.canAutoSwitch(provider)) {
      this.addNotice('warning', `Auto-Switch is not available for ${toolName(provider)}.`);
      this.pushState();
      return;
    }

    this.stopAutoSwitchProcess(provider, false);
    if (this.shared.elsewhere().some((a) => a.provider === provider)) return;
    this.setAutoSwitch(provider, { running: true, startedAt: new Date().toISOString(), lastEvent: null, lastMessage: null, pid: null });
    if (!this.startAutoSwitchProcess(binary, provider)) return;
    this.shared.set(provider, true);
    if (!quiet) this.addNotice('success', `Auto-Switch is on for ${toolName(provider)}.`);
    this.recomputeAutoQueue();
    this.updateStatusBar();
    this.pushState();
    if (!this.state.config && this.state.compatibility?.capabilities.config) {
      void this.loadConfig();
    }
  }

  private startAutoSwitchProcess(binary: DetectedBinary, provider: string): boolean {
    try {
      const handle = this.client.startAutoSwitchLoop(binary, provider, {
        onEvent: (event) => {
          this.setAutoSwitch(provider, { lastEvent: event, lastMessage: event.reason || event.message || event.event });
          if (event.event === 'switch') {
            this.announceAutoSwitch(provider, event);
            void this.refresh();
          } else if (event.event === 'all-exhausted') {
            this.addNotice('warning', `No ${toolName(provider)} account has quota left.`);
          } else if (event.event === 'error' && !isLockedOut(event.message)) {
            this.addNotice('error', event.message || `Auto-Switch had a problem with ${toolName(provider)}.`);
          }
          this.pushState();
        },
        onMessage: (message) => {
          this.host.log('info', `[auto] ${message}`);
          this.setAutoSwitch(provider, { lastMessage: message });
          this.pushState();
        },
        onExit: (code) => {
          if (this.autoSwitchHandles.get(provider) !== handle) return;
          this.autoSwitchHandles.delete(provider);
          const last = this.autoSwitchOf(provider).lastMessage;
          this.setAutoSwitch(provider, { running: false, pid: null, lastMessage: last && code === 0 ? last : `Exited (code ${code ?? 'signal'})` });
          this.autoSwitchEnded(provider);
          this.updateStatusBar();
          this.pushState();
        },
      });
      this.autoSwitchHandles.set(provider, handle);
      this.setAutoSwitch(provider, { pid: handle.pid });
      return true;
    } catch (err) {
      const message = redactSecrets(err instanceof Error ? err.message : String(err));
      this.setAutoSwitch(provider, { running: false, pid: null, lastMessage: message });
      this.addNotice('error', `Failed to start auto-switch: ${message}`);
      this.updateStatusBar();
      this.pushState();
      return false;
    }
  }

  async addAccountQuickPick(): Promise<void> {
    if (!this.state.compatibility) {
      await this.refresh();
    }
    const caps = this.state.compatibility?.capabilities;
    const providerMap = new Map<string, { id: string; label: string; count: number }>();
    const pushProvider = (id: string, label: string, count = 0): void => {
      if (!this.state.enabledProviders.includes(id) || providerMap.has(id)) {
        return;
      }
      providerMap.set(id, { id, label, count });
    };
    for (const p of this.state.snapshot?.providers ?? []) {
      pushProvider(p.id, p.label || p.id, p.accounts.length);
    }
    pushProvider('claude', 'Claude Code');
    if (caps?.codex) {
      pushProvider('codex', 'Codex');
    }
    if (caps?.agy) {
      pushProvider('agy', 'Antigravity');
    }
    if (caps?.opencodeUltra) {
      pushProvider('opencode-ultra', 'OpenCode Ultra');
    }

    const providers = Array.from(providerMap.values());
    const preferred = this.state.selectedProvider || 'claude';
    providers.sort((a, b) => {
      if (a.id === preferred) return -1;
      if (b.id === preferred) return 1;
      return 0;
    });

    if (!providers.length) {
      this.host.showWarning('No enabled providers available. Check SwapDeck Settings or switch the tool in System.');
      return;
    }
    let provider = providers[0].id;
    if (providers.length > 1) {
      const pickedProvider = await this.host.pickQuickItem(
        providers.map((p) => ({
          label: p.label,
          description: `${p.count} saved`,
          detail: p.id === 'codex' || p.id === 'agy'
            ? 'Sign in with browser, or save the account signed in on this computer'
            : p.id === 'opencode-ultra'
              ? 'Add or save an OpenCode Ultra account'
              : 'Sign in with browser, save your current login, or paste a token',
          value: p.id,
        })),
        'Choose which AI tool you want to add an account for',
        'Add an Account — Choose AI Tool',
      );
      if (!pickedProvider) {
        return;
      }
      provider = pickedProvider;
    }

    const items: QuickPickOption[] = [];
    if (provider === 'codex' || provider === 'agy' || caps?.login) {
      items.push({
        label: '$(globe) Browser Login (Recommended)',
        description: 'Sign in using your browser',
        detail: 'Opens a terminal so you can sign in without logging out your current account.',
        value: 'login',
      });
    }
    if (caps?.add ?? true) {
      items.push({
        label: `$(save) Save Current ${providerMap.get(provider)?.label ?? provider} Login`,
        description: 'Save whichever account is signed in right now',
        detail: provider === 'codex'
          ? 'Saves the Codex account currently signed in on this computer.'
          : 'Saves the account currently signed in on this computer.',
        value: 'add',
      });
    }
    if (provider === 'claude' && (caps?.addTokenStdin ?? true)) {
      items.push({
        label: '$(key) Setup-Token or API Key',
        description: 'Paste a sk-ant-... token privately',
        detail: 'Hidden while typing and never written to logs.',
        value: 'token',
      });
    }
    if (items.length === 0) {
      this.host.showWarning('No sign-in options are supported by the installed CLI.');
      return;
    }
    const picked =
      items.length === 1
        ? items[0].value
        : await this.host.pickQuickItem(
            items,
            `Choose how to add this ${providerMap.get(provider)?.label ?? provider} account`,
            'How Do You Want to Add This Account?',
          );
    if (picked === 'login') {
      await this.handleMessage({ type: 'loginAccount', provider });
    } else if (picked === 'add') {
      await this.handleMessage({ type: 'addCurrentAccount', provider });
    } else if (picked === 'token') {
      await this.handleMessage({ type: 'addTokenAccount' });
    }
  }

  private pushState(): void {
    this.host.postMessage({ type: 'state', state: this.state });
    this.trayLink.publish(this.state);
  }

  private addNotice(
    severity: SidebarNotice['severity'],
    message: string,
    options?: { quiet?: boolean },
  ): void {
    this.noticeSeq += 1;
    const clean = redactSecrets(message);
    const quiet =
      options?.quiet ??
      (severity === 'success' || severity === 'info'
        ? !this.host.getConfig().showActionToasts
        : false);
    const notice: SidebarNotice = {
      id: `n-${this.noticeSeq}`,
      severity,
      message: clean,
      quiet,
    };
    this.state = {
      ...this.state,
      notices: [notice, ...this.state.notices].slice(0, MAX_NOTICES),
    };
  }

  private updateStatusBar(): void {
    const cfg = this.host.getConfig();
    if (!cfg.showStatusBar) {
      this.host.updateStatusBar({ text: '', tooltip: '', state: 'idle' });
      return;
    }
    if (this.state.binaryMissing) {
      this.host.updateStatusBar({
        text: '$(warning) SwapDeck: missing',
        tooltip: 'ccswap / claude-swap executable not found. Click to open SwapDeck.',
        state: 'warning',
      });
      return;
    }
    if (this.state.lastError && !this.state.snapshot) {
      this.host.updateStatusBar({
        text: '$(error) SwapDeck',
        tooltip: redactSecrets(this.state.lastError),
        state: 'error',
      });
      return;
    }
    const providers = this.state.snapshot?.providers ?? [];
    const activeProvider =
      providers.find((p) => p.id === this.state.selectedProvider) ?? providers[0];
    const activeAccount = activeProvider?.accounts.find((a) => a.active);
    if (!activeProvider || !activeAccount) {
      this.host.updateStatusBar({
        text: '$(account) SwapDeck',
        tooltip: 'Click to open SwapDeck sidebar.',
        state: 'idle',
      });
      return;
    }

    const label = activeAccount.alias || activeAccount.email;
    const primaryWin = activeAccount.windows[0];
    let pctText = '';
    let barState: StatusBarSummary['state'] = 'ok';
    if (activeAccount.usageStatus === 'relogin_required') {
      pctText = ' · sign-in required';
      barState = 'error';
    } else if (primaryWin && primaryWin.pct !== null) {
      const remaining = this.state.quotaDisplay === 'remaining' ||
        (this.state.quotaDisplay === 'provider' && activeProvider.id !== 'claude');
      const used = Math.max(0, Math.min(100, primaryWin.pct));
      const shown = remaining ? 100 - used : used;
      const suffix = remaining ? 'left' : 'used';
      pctText = ` · ${Math.round(shown)}% ${suffix}`;
      if (primaryWin.pct >= 90) {
        barState = 'error';
      } else if (primaryWin.pct >= 75) {
        barState = 'warning';
      }
    }

    const autoOn = this.autoSwitchOf(activeProvider.id).running || this.state.autoElsewhere.some((a) => a.provider === activeProvider.id);
    const autoTag = autoOn ? ' $(sync)' : '';
    this.host.updateStatusBar({
      text: `$(arrow-swap) #${activeAccount.number} ${label}${pctText}${autoTag}`,
      tooltip: `${activeProvider.label}: ${activeAccount.email} · Ext v${this.state.extensionVersion}${autoOn ? ' · Auto-Switch ON' : ''}`,
      state: barState,
    });
  }

  private isSimulatingFresh(): boolean {
    return (
      Boolean(this.host.getConfig().simulateFreshInstall) ||
      process.env.SWAPDECK_SIMULATE_FRESH === '1'
    );
  }

  private ensureBinary(): DetectedBinary | null {
    if (this.isSimulatingFresh()) {
      this.binary = null;
      this.state = {
        ...this.state,
        binaryMissing: true,
        lastError: null,
        compatibility: null,
        snapshot: null,
      };
      this.updateStatusBar();
      this.pushState();
      return null;
    }
    const cfg = this.host.getConfig();
    const detected = this.client.discover({ configuredPath: cfg.executablePath });
    this.binary = detected;
    this.state = { ...this.state, binaryMissing: detected === null };
    if (!detected) {
      const configured = cfg.executablePath?.trim() ?? '';
      const hasSameOsCustomPath = configured.length > 0 && !isForeignOsPath(configured);
      this.state = {
        ...this.state,
        lastError: hasSameOsCustomPath
          ? `Configured executable not found: ${configured}`
          : null,
        compatibility: null,
        snapshot: null,
      };
      this.updateStatusBar();
      this.pushState();
      return null;
    }
    return detected;
  }

  private setBusy(action: string | null): void {
    this.state = { ...this.state, busyAction: action };
    this.pushState();
  }

  private async runWithProgress<T>(
    title: string,
    initialMessage: string,
    fn: (step: (message: string) => void) => Promise<T>,
  ): Promise<T> {
    this.setBusy(initialMessage);
    try {
      return await this.host.withProgress(title, async (report) => {
        report(initialMessage);
        const step = (message: string): void => {
          this.setBusy(message);
          report(message);
        };
        return fn(step);
      });
    } finally {
      this.setBusy(null);
    }
  }

  async refresh(forceProbe = false, background = false): Promise<void> {
    if (this.activeRefreshPromise !== null) {
      if (background) {
        return;
      }
      this.queuedForegroundRefresh = {
        forceProbe: (this.queuedForegroundRefresh?.forceProbe ?? false) || forceProbe,
        background: false,
      };
      await this.activeRefreshPromise;
      return;
    }

    const runner = (async (): Promise<void> => {
      let nextForce = forceProbe;
      let nextBackground = background;
      while (true) {
        await this.runRefreshOnce(nextForce, nextBackground);
        const queued = this.queuedForegroundRefresh;
        if (!queued) {
          break;
        }
        this.queuedForegroundRefresh = null;
        nextForce = queued.forceProbe;
        nextBackground = queued.background;
      }
    })();

    this.activeRefreshPromise = runner;
    try {
      await runner;
    } finally {
      if (this.activeRefreshPromise === runner) {
        this.activeRefreshPromise = null;
      }
    }
  }

  private async runRefreshOnce(forceProbe: boolean, background: boolean): Promise<void> {
    if (this.state.loading) {
      return;
    }
    const switches = this.switches;
    const discoveryOpts = this.isSimulatingFresh() ? { existsSync: () => false } : undefined;
    const binary = this.ensureBinary();
    // Keep the fast quota poll independent of tool discovery and version checks.
    const usageOnly = background && this.state.snapshot !== null && binary !== null;
    const aiTools = usageOnly ? this.state.aiTools : this.client.inspectAiTools(discoveryOpts);
    if (!binary) {
      try {
        const info = await this.client.inspectBackends(null, discoveryOpts);
        this.state = {
          ...this.state,
          availableBackends: info.backends,
          aiTools,
          packageManager: info.packageManager,
        };
        this.pushState();
      } catch {
        this.state = { ...this.state, aiTools };
        this.pushState();
      }
      return;
    }

    this.state = { ...this.state, loading: true, lastError: null };
    if (!usageOnly) this.pushState();

    try {
      const report = await this.client.probe(binary, forceProbe);
      this.state = { ...this.state, compatibility: report };

      const cfg = this.host.getConfig();
      const listedAt = Date.now();
      let snapshot = await this.client.list(binary, {
        sortOrder: this.state.sortOrder,
        includeTokenStatus: cfg.includeTokenStatus,
        capabilities: report.capabilities,
      });

      const codexProvider = snapshot.providers.find((p) => p.id === 'codex');
      if (this.state.enabledProviders.includes('codex') && report.capabilities.codex && codexProvider && codexProvider.accounts.length > 0) {
        const needsCodexFetch =
          forceProbe ||
          (needsUsageReading(codexProvider.accounts, this.usageGap(background)) && this.usageFetchDue('codex', background));
        if (needsCodexFetch) {
          try {
            await this.fetchCodexUsage(binary, snapshot.providers);
            snapshot = await this.client.list(binary, {
              sortOrder: this.state.sortOrder,
              includeTokenStatus: cfg.includeTokenStatus,
              capabilities: report.capabilities,
            });
          } catch {
            // Keep initial snapshot if Codex usage fetch fails.
          }
        }
      }

      const signedOut = (snapshot.providers.find((p) => p.id === 'claude')?.accounts ?? [])
        .filter((a) => a.usageStatus === 'relogin_required' || a.usageStatus === 'no_credentials')
        .map((a) => a.number);
      snapshot = await this.applyLocalLoginState(binary, snapshot, background);

      if (switches !== this.switches) {
        this.state = { ...this.state, loading: false };
        this.queuedForegroundRefresh ??= { forceProbe: false, background: true };
        return;
      }

      // Re-read cached compatibility report in case provider capabilities were merged.
      const updatedReport = await this.client.probe(binary, false);
      const backendInfo = usageOnly ? null : await this.client.inspectBackends(binary);

      this.state = {
        ...this.state,
        compatibility: updatedReport,
        snapshot,
        availableBackends: backendInfo?.backends ?? this.state.availableBackends,
        aiTools,
        packageManager: backendInfo?.packageManager ?? this.state.packageManager,
        loading: false,
        lastError: null,
        lastRefreshedAt: new Date().toISOString(),
      };
      if (!usageOnly) this.state = { ...this.state, sessionLaunchers: this.computeSessionLaunchers() };
      this.allProviders = this.withLive(snapshot.providers);
      this.claudeRefused = { at: listedAt, numbers: new Set(signedOut) };
      this.state = { ...this.state, devices: this.devicesSupported ? this.devices.view() : null };
      if (this.devicesSupported) this.devices.start();
      this.startLiveLimits();
      if (updatedReport.capabilities.auto) this.shared.start();
      this.applyProviders(this.state.enabledProviders);
      this.applyTray();
      this.updateIdeReload();
      this.keepAgyChat();
      this.announceLostLogins();
      // Setup and Accounts need the Claude preference before the user opens Config.
      if (!usageOnly && !this.state.config && updatedReport.capabilities.config && this.state.enabledProviders.includes('claude')) {
        this.pushState();
        await this.loadConfig();
      }
    } catch (err) {
      const message = redactSecrets(err instanceof Error ? err.message : String(err));
      this.host.log('error', `Refresh failed: ${message}`);
      this.state = {
        ...this.state,
        loading: false,
        lastError: message,
      };
      // Refresh compatibility report in case UnsupportedSchemaError updated it.
      if (this.binary) {
        try {
          const updated = await this.client.probe(this.binary, false);
          this.state = { ...this.state, compatibility: updated };
        } catch {
          // Ignore secondary probe error.
        }
      }
    }

    this.updateStatusBar();
    this.pushState();
  }

  /** Set where SwapDeck has to move the shared Antigravity login itself. */
  private get agyLive(): AgyAccounts | null {
    return this.agyAccounts?.managesLiveLogin ? this.agyAccounts : null;
  }

  private usageFetchDue(provider: ReloadBoundProvider, background: boolean): boolean {
    return Date.now() - this.lastUsageFetch[provider] >= this.usageGap(background);
  }

  private usageGap(background: boolean): number {
    return background ? USAGE_FETCH_BACKGROUND_GAP_MS : USAGE_FETCH_GAP_MS;
  }

  private async fetchCodexUsage(binary: DetectedBinary, providers = this.allProviders): Promise<void> {
    this.lastUsageFetch.codex = Date.now();
    const problems = await this.client.fetchCodexUsage(binary);
    if (!problems) return;
    // A refused access token may only have run out, and Codex renews its own. When it
    // has not run out, the server ended the login.
    const liveEnded = !isLiveCodexTokenExpired(this.storeEnv);
    const active = providers.find((p) => p.id === 'codex')?.accounts.find((a) => a.active)?.number;
    this.codexDeadLogins = new Set(
      problems.filter((p) => p.refreshTokenDead || (liveEnded && p.number === active)).map((p) => p.number),
    );
  }

  /** Adds what the CLI's listing leaves out: dead Codex logins and the active Antigravity account. */
  private async applyLocalLoginState(
    binary: DetectedBinary,
    snapshot: ListSnapshot,
    background: boolean,
  ): Promise<ListSnapshot> {
    const now = Date.now();
    const expired = new Map<string, number>();
    let providers = snapshot.providers.map((provider) => ({
      ...provider,
      accounts: provider.accounts.map((listed) => {
        let row = listed;
        if (provider.id === 'codex') {
          if (listed.windows.some((w) => w.id === '5h' && isLongerThanFiveHours(w, listed))) this.dailyLimit.add(listed.email);
          row = relabelDailyWindow(listed, this.dailyLimit.has(listed.email));
        }
        const account = showWarmedUpWindow(
          { ...row, windows: row.windows.map((w) => settleElapsedWindow(w, now)) },
          this.warmedAt.get(`${provider.id}:${row.email}`),
          now,
          provider.id === 'claude' ? CLAUDE_WINDOW_STEP_MS : undefined,
        );
        if (provider.id === 'codex' && account.usageStatus === 'unavailable' && this.codexDeadLogins.has(account.number)) {
          return { ...account, usageStatus: 'relogin_required' };
        }
        // Claude Code deletes a login the server refused, which leaves nothing to renew.
        if (account.usageStatus === 'no_credentials') return { ...account, usageStatus: 'relogin_required' };
        if (account.usageStatus === 'token_expired') {
          const key = `${provider.id}:${account.number}:${account.email}`;
          const since = this.tokenExpiredSince.get(key) ?? now;
          expired.set(key, since);
          return now - since >= TOKEN_EXPIRED_GRACE_MS ? { ...account, usageStatus: 'relogin_required' } : account;
        }
        return account;
      }),
    }));
    this.tokenExpiredSince = expired;
    providers = providers.map((p) => (p.id === 'agy' ? { ...p, accounts: fillUntouchedAgyWindows(p.accounts) } : p));

    const agy = providers.find((p) => p.id === 'agy');
    if (this.agyLive && agy && this.state.enabledProviders.includes('agy')) {
      let error = agy.error && /Native Antigravity switching requires/i.test(agy.error) ? null : agy.error;
      if (agy.accounts.length > 0 && (!background || now - this.agyActive.checkedAt >= 10_000)) {
        try {
          this.agyActive = { number: await this.agyLive.activeNumber(), checkedAt: now };
        } catch (err) {
          this.agyActive = { number: null, checkedAt: now };
          error = redactSecrets(err instanceof Error ? err.message : String(err));
        }
      }
      const active = this.agyActive.number;
      providers = providers.map((p) =>
        p.id === 'agy'
          ? {
              ...p,
              error,
              activeAccountNumber: active,
              accounts: p.accounts.map((a) => ({ ...a, active: a.number === active })),
            }
          : p,
      );
      // The quota check reads the same file a sign-in is about to write.
      if (!this.agySignIn && needsUsageReading(agy.accounts, this.usageGap(background), now) && this.usageFetchDue('agy', background)) {
        this.lastUsageFetch.agy = now;
        // Starts one agy process per account, so the list does not wait for it.
        this.state = { ...this.state, checkingUsage: true };
        this.agyUsageRun = this.client
          .fetchAgyUsage(binary)
          .catch(() => {})
          .finally(() => {
            this.agyUsageRun = null;
            this.state = { ...this.state, checkingUsage: false };
            void this.refresh(false, true);
          });
      }
    }
    return { ...snapshot, providers: this.withAccountOrder(providers) };
  }

  private withAccountOrder(providers: ListSnapshot['providers']): ListSnapshot['providers'] {
    if (this.state.sortOrder !== 'custom') return providers;
    const order = this.host.getAccountOrder();
    return providers.map((p) => ({ ...p, accounts: applyAccountOrder(p.accounts, order[p.id]) }));
  }

  /** Finds open extensions that still run on an account that is no longer the active one. */
  private updateIdeReload(): void {
    const pending: IdeReloadPending[] = [];
    // Watching from the start is what tells later whether a reply is being written.
    if (this.host.isIdeExtensionActive('codex')) this.host.getCodexEngine()?.attach();
    for (const { id, name } of RELOAD_BOUND) {
      const provider = this.state.snapshot?.providers.find((p) => p.id === id);
      if (!provider) continue;
      const active = provider.accounts.find((a) => a.active);
      const label = active ? `#${active.number} ${active.alias || active.email}` : null;
      const key = active ? `${active.number}:${active.email}` : '';
      if (!this.host.isIdeExtensionActive(id)) {
        this.ideLoaded.set(id, { key, label });
        this.ideRenewed.delete(id);
        continue;
      }
      const loaded = this.ideLoaded.get(id) ?? { key, label };
      this.ideLoaded.set(id, loaded);
      if (!label || (loaded.key === key && !this.ideRenewed.has(id))) {
        this.codexStuckOn = null;
        continue;
      }
      const following = this.codexStuckOn !== key && this.startCodexFollow(key, label);
      const known = this.state.ideReload.find((p) => p.provider === id && p.activeLabel === label);
      const item = {
        provider: id,
        activeLabel: label,
        loadedLabel: loaded.key === key ? null : loaded.label,
        dismissed: known?.dismissed ?? false,
        following,
      };
      pending.push(item);
      if (!following && (!known || known.following) && !this.holdReloadOffer) {
        void this.host
          .offerReload(
            `${name} is now set to ${label}, but the open ${name} tab still uses ${item.loadedLabel ?? 'the old sign-in'}. Open a new window to use it without stopping anything here.`,
          )
          .then((choice) => this.applyReloadChoice(id, choice));
      }
    }
    this.state = { ...this.state, ideReload: pending };
  }

  /** Another device usually sends a working login within seconds. */
  private repairPossible(email: string): boolean {
    const devices = this.state.devices;
    return Boolean(devices?.peers.some((p) => p.connected) && devices.accounts.some((a) => a.shared && a.email === email));
  }

  /** Says once that the account in use needs a new sign-in; the panel may not be open. */
  private announceLostLogins(): void {
    for (const provider of this.state.snapshot?.providers ?? []) {
      const active = provider.accounts.find((a) => a.active);
      if (!active) continue;
      const key = `${provider.id}:${active.email}:${active.organizationName ?? ''}`;
      if (active.usageStatus !== 'relogin_required') {
        this.announcedLogins.delete(key);
        this.lostSince.delete(key);
      } else if (provider.id === 'claude' && this.repairPossible(active.email) && Date.now() - (this.lostSince.get(key) ?? Date.now()) < REPAIR_WAIT_MS) {
        this.lostSince.set(key, this.lostSince.get(key) ?? Date.now());
      } else if (!this.announcedLogins.has(key)) {
        this.announcedLogins.add(key);
        this.host.showWarning(
          `${provider.label}: ${active.alias || active.email} was signed out. Press Re-authenticate in SwapDeck, or switch to another account.`,
        );
      }
    }
  }

  /** Antigravity follows a switch by itself but opens an empty chat; this brings the old one back. */
  private keepAgyChat(): void {
    if (!this.host.isIdeExtensionActive('agy')) return;
    const active = this.state.snapshot?.providers.find((p) => p.id === 'agy')?.accounts.find((a) => a.active)?.email;
    const switched = Boolean(active && this.agyActiveEmail && active !== this.agyActiveEmail);
    if (active) this.agyActiveEmail = active;
    if (switched && active) void this.agyChat.restore(active);
    else this.agyChat.remember();
  }

  /** Moves the open Codex tab to the active account without a reload. False if it cannot. */
  private startCodexFollow(key: string, label: string): boolean {
    if (this.codexFollow?.key === key) return true;
    const engine = this.host.getCodexEngine();
    const login = readLiveCodexLogin(this.storeEnv);
    // The file must hold the account the list calls active, or the tab would get another one.
    const problem = !engine
      ? 'it is turned off'
      : !engine.attach()
        ? 'its engine was not found'
        : !login
          ? 'auth.json holds no ChatGPT login'
          : login.expired
            ? 'the login has to be renewed first'
            : !key.toLowerCase().endsWith(`:${login.email.toLowerCase()}`)
              ? 'auth.json holds another account'
              : null;
    if (!engine || !login || problem) {
      this.host.log('warn', `The open Codex tab cannot switch by itself: ${problem}.`);
      this.codexStuckOn = key;
      return false;
    }
    const done = engine.follow(login).then((result) => {
      if (this.codexFollow?.key !== key) return;
      this.codexFollow = null;
      if (result === 'switched') {
        this.ideLoaded.set('codex', { key, label });
        this.ideRenewed.delete('codex');
        this.addNotice('success', `The open Codex tab now uses ${label}.`, { quiet: false });
      } else {
        this.host.log('warn', 'The running Codex engine did not accept the switch.');
        this.codexStuckOn = key;
      }
      this.updateIdeReload();
      this.pushState();
    });
    this.codexFollow = { key, done };
    return true;
  }

  private async applyReloadChoice(
    provider: ReloadBoundProvider,
    choice: 'new-window' | 'reload' | 'dismiss' | undefined,
  ): Promise<void> {
    if (choice === 'reload') {
      await this.host.reloadWindow();
      return;
    }
    if (choice === undefined) return;
    // This window keeps its account on purpose from here on, so stop pointing it out.
    this.state = {
      ...this.state,
      ideReload: this.state.ideReload.map((p) => (p.provider === provider ? { ...p, dismissed: true } : p)),
    };
    this.pushState();
    if (choice === 'new-window') await this.host.openNewWindow();
  }

  /** Shows a finished switch at once; the quota numbers follow in the background. */
  private showSwitched(provider: string, accountNumber: number): void {
    this.switches += 1;
    if (provider === 'agy') this.agyActive = { number: accountNumber, checkedAt: Date.now() };
    this.allProviders = this.allProviders.map((p) =>
      p.id === provider && p.accounts.some((a) => a.number === accountNumber)
        ? {
            ...p,
            activeAccountNumber: accountNumber,
            accounts: p.accounts.map((a) => ({ ...a, active: a.number === accountNumber })),
          }
        : p,
    );
    this.applyProviders(this.state.enabledProviders);
    this.updateIdeReload();
    this.keepAgyChat();
    this.updateStatusBar();
    this.pushState();
    if (this.activeRefreshPromise) this.queuedForegroundRefresh ??= { forceProbe: false, background: true };
    else void this.refresh(false, true);
  }

  private async switchByNumber(provider: string, accountNumber: number): Promise<void> {
    await this.runBusyAction(`Switching to #${accountNumber}`, async (binary) => {
      const res = await this.switchTo(binary, provider, accountNumber);
      const providerMeta = this.state.snapshot?.providers.find((p) => p.id === provider);
      const needsRestart = res.restartRequired ?? providerMeta?.capabilities.restartAfterSwitch ?? false;
      if (res.switched) {
        const suffix = needsRestart ? ' Restart the provider CLI/IDE session to apply.' : '';
        this.addNotice('success', `Switched ${provider} to #${res.to ?? accountNumber}.${suffix}`);
      } else {
        this.addNotice('info', res.reason ?? 'No switch occurred.');
      }
      if (res.switched || res.reason === 'already-active') {
        this.showSwitched(provider, Number(res.to) || accountNumber);
      } else {
        await this.refresh();
      }
    });
  }

  private async switchTo(binary: DetectedBinary, provider: string, accountNumber: number): Promise<SwitchResult> {
    if (provider === 'agy') this.agyChat.remember(true);
    if (provider === 'agy' && this.agyLive) {
      const res = await this.agyLive.switchTo(accountNumber);
      return {
        schemaVersion: 1,
        switched: res.switched,
        from: null,
        to: accountNumber,
        reason: res.switched ? 'requested' : 'already-active',
        restartRequired: false,
      };
    }
    return this.client.switchAccount(binary, provider, { accountNumber });
  }

  /** Stops the auto-switch loops while logins are being moved; they renew tokens on their own. */
  private async pauseAutoSwitch(): Promise<() => void> {
    const providers = this.autoSwitching;
    const release = this.shared.hold();
    this.stopAutoSwitches();
    await Promise.all([release, this.autoSwitchStopping, this.liveCheck.running, this.activeRefreshPromise, this.agyUsageRun]);
    const carryOn = await release;
    return () => {
      carryOn();
      for (const provider of providers) if (!this.autoSwitchOf(provider).running) this.toggleAutoSwitch(provider, true, true);
    };
  }

  /** A running loop reads its rules only when it starts, so a changed rule needs a restart. */
  private async applyAutoSwitchRule(key: string): Promise<void> {
    if (!key.startsWith('autoswitch.')) return;
    this.shared.rulesChanged();
    await Promise.all(this.autoSwitching.map((provider) => this.restartAutoSwitch(provider)));
  }

  private discardSignInDir(dir: string): void {
    this.signInDirs.delete(dir);
    // The token first: another process may still hold some other file in the folder.
    this.cleanUp(() => rmSync(join(dir, 'auth.json'), { force: true }));
    this.cleanUp(() => rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }));
  }

  private closeAgySignIn(): void {
    const open = this.agySignIn;
    this.agySignIn = null;
    if (open) this.cleanUp(() => open.flow.close());
  }

  private cleanUp(remove: () => void): void {
    try {
      remove();
    } catch (err) {
      this.host.log('warn', `Could not update a file of SwapDeck: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  private findAiTool(id: AiToolId): string | null {
    const tools = this.state.aiTools.length > 0 ? this.state.aiTools : this.client.inspectAiTools();
    return tools.find((t) => t.id === id)?.path ?? (id === 'codex' ? this.host.getBundledCodexPath() : null);
  }

  /**
   * Signs in to Codex or Antigravity in a throwaway profile, so the account in use stays
   * signed in and a login for the wrong account is refused before anything is saved.
   */
  private async signInSeparately(
    provider: ReloadBoundProvider,
    expected?: { number: number; label: string },
  ): Promise<void> {
    const name = provider === 'codex' ? 'Codex' : 'Antigravity';
    if (provider === 'agy' && this.agySignIn) {
      this.host.focusTerminal(this.agySignIn.terminal);
      this.addNotice('warning', 'Finish or close the Antigravity sign-in that is already open.', { quiet: false });
      this.pushState();
      return;
    }
    const cli = this.findAiTool(provider);
    if (!cli) {
      this.addNotice('warning', `Install the ${name} CLI first, then sign in.`, { quiet: false });
      this.pushState();
      await this.handleMessage({ type: 'installAiTool', tool: provider });
      return;
    }
    const confirmed = await this.host.confirmModal(
      expected ? `Sign in again to #${expected.number} (${expected.label})?` : `Sign in to another ${name} account?`,
      expected
        ? `Opens a terminal and your browser. Choose ${expected.label} there. SwapDeck saves the new sign-in when you finish.`
        : 'Opens a terminal and your browser. The account you use now stays signed in. SwapDeck saves the new account when you finish.',
      'Open Sign-in',
    );
    if (!confirmed) return;

    const dir = mkdtempSync(join(tmpdir(), 'swapdeck-signin-'));
    this.signInDirs.add(dir);
    const launch = recordedSignIn(cli, ['login'], dir, this.platform);
    const open = (read: () => unknown, cleanUp: () => void, env: Record<string, string>): string =>
      this.host.runInTerminal(
        `SwapDeck Sign-in (${name})`,
        launch.command,
        launch.args,
        () => void this.finishSeparateSignIn(provider, expected, readSignInReport(dir), read, cleanUp),
        env,
      );
    if (provider === 'codex') {
      ensureCodexFileStoreConfig(dir, this.platform);
      open(() => readCodexSignIn(dir), () => this.discardSignInDir(dir), { CODEX_HOME: dir });
    } else {
      const flow = new AgySignIn(this.storeEnv.homeDir, this.platform === 'linux' && linuxAgyUsesFile());
      this.agySignIn = { flow, terminal: '' };
      this.agySignIn.terminal = open(
        () => flow.result(),
        () => {
          this.closeAgySignIn();
          this.discardSignInDir(dir);
        },
        flow.env,
      );
    }
    if (!expected) this.showProvider(provider);
    this.addNotice('info', `Finish the ${name} sign-in in your browser. SwapDeck saves it automatically.`);
    this.pushState();
  }

  private async finishSeparateSignIn(
    provider: ReloadBoundProvider,
    expected: { number: number; label: string } | undefined,
    report: SignInReport,
    read: () => unknown,
    cleanUp: () => void,
  ): Promise<void> {
    const name = provider === 'codex' ? 'Codex' : 'Antigravity';
    try {
      let saved: { number: number; email: string; activated: boolean } | null = null;
      const login = read();
      cleanUp();
      if (login && provider === 'codex') {
        saved = applyCodexSignIn(login as Record<string, unknown>, { ...this.storeEnv, expectedNumber: expected?.number });
        this.codexDeadLogins.delete(saved.number);
      } else if (login && this.agyAccounts) {
        saved = await this.agyAccounts.applySignIn(login as AgyLogin, expected?.number);
      }
      if (!saved) {
        if (report.exitCode === undefined) {
          this.addNotice('info', `The ${name} sign-in was closed before it finished. Nothing was changed.`, { quiet: false });
        } else {
          // The browser page only confirms the provider's half of the sign-in.
          const message =
            report.exitCode === 0
              ? `${name} said the sign-in worked but saved no login, so no account was added. Try again, and report this if it repeats.`
              : `${name} did not add the account. ${report.reason ?? 'It gave no reason.'}`;
          this.addNotice('error', message);
          if (report.link) {
            this.host.showErrorWithLink(message, provider === 'codex' ? "Open OpenAI's Page" : "Open Google's Page", report.link);
          } else {
            this.host.showError(message);
          }
        }
        this.host.log('warn', `${name} sign-in ended without a login (exit code ${report.exitCode ?? 'none'}). ${report.reason ?? ''}`);
        this.pushState();
        return;
      }
      if (saved.activated) this.ideRenewed.add(provider);
      this.lastUsageFetch[provider] = 0;
      this.addNotice('success', `${expected ? 'Renewed' : 'Saved'} ${name} account #${saved.number} (${saved.email}).`, { quiet: false });
      await this.refresh();
    } catch (err) {
      const message = redactSecrets(err instanceof Error ? err.message : String(err));
      this.host.log('error', `${name} sign-in failed: ${message}`);
      this.addNotice('error', `${name} sign-in: ${message}`);
      this.host.showError(`${name} sign-in: ${message}`);
      this.pushState();
    } finally {
      cleanUp();
    }
  }

  /**
   * Renews the login a tool is using right now, then saves it. ccswap refuses to do this
   * for the active account, so the tool's own sign-in runs against the real profile.
   */
  private async signInLive(
    provider: 'claude' | 'agy',
    expected: { number: number; label: string },
    email: string,
  ): Promise<void> {
    const name = provider === 'claude' ? 'Claude Code' : 'Antigravity';
    const cli = this.findAiTool(provider);
    if (!cli) {
      this.addNotice('warning', `Install the ${name} CLI first, then sign in.`, { quiet: false });
      this.pushState();
      await this.handleMessage({ type: 'installAiTool', tool: provider });
      return;
    }
    const confirmed = await this.host.confirmModal(
      `Sign in again to #${expected.number} (${expected.label})?`,
      `This is the account ${name} is using now. Opens a terminal and your browser: choose ${email} there. SwapDeck saves the new sign-in when you finish.`,
      'Open Sign-in',
    );
    if (!confirmed) return;
    const binary = this.ensureBinary();
    if (!binary) return;
    try {
      // The sign-in replaces the live login, so keep its newest copy in case the
      // person picks another account in the browser.
      await this.client.addCurrentAccount(binary, provider);
    } catch {
      // Nothing worth saving is signed in.
    }
    const launch = signInCommand(
      cli,
      provider === 'claude' ? ['auth', 'login', '--email', email] : ['login'],
      this.platform,
    );
    this.host.runInTerminal(`SwapDeck Sign-in #${expected.number}`, launch.command, launch.args, (exitCode) => {
      void this.finishLiveSignIn(provider, expected, email, exitCode);
    });
    this.addNotice('info', `Finish the ${name} sign-in in your browser. SwapDeck saves it automatically.`);
    this.pushState();
  }

  private async finishLiveSignIn(
    provider: 'claude' | 'agy',
    expected: { number: number; label: string },
    email: string,
    exitCode: number | undefined,
  ): Promise<void> {
    if (exitCode !== 0) {
      const message = `The sign-in for #${expected.number} (${expected.label}) did not finish.`;
      this.addNotice('warning', message);
      if (exitCode !== undefined) this.host.showWarning(message);
      this.pushState();
      await this.refresh();
      return;
    }
    await this.runBusyAction(`Saving the new sign-in for #${expected.number}`, async (binary) => {
      await this.client.addCurrentAccount(binary, provider);
      await this.refresh();
      const active = this.allProviders.find((p) => p.id === provider)?.accounts.find((a) => a.active);
      if (active && active.email.toLowerCase() !== email.toLowerCase()) {
        this.addNotice(
          'warning',
          `You signed in as ${active.email}, not ${email}. ${active.email} is now active as #${active.number}, and #${expected.number} still needs a sign-in.`,
        );
      } else {
        this.addNotice('success', `Renewed the sign-in for #${expected.number} (${expected.label}).`, { quiet: false });
      }
    });
  }

  async switchAccountQuickPick(): Promise<void> {
    if (!this.state.snapshot) {
      await this.refresh();
    }
    const provider = this.state.snapshot?.providers.find(
      (p) => p.id === this.state.selectedProvider,
    );
    if (!provider || provider.accounts.length === 0) {
      this.host.showWarning('No accounts available to switch.');
      return;
    }
    const items: QuickPickOption[] = provider.accounts.map((account) => {
      const name = account.alias || account.email;
      const win = account.windows[0];
      const pct = win && win.pct !== null ? `${Math.round(win.pct)}% used` : 'usage unavailable';
      return {
        label: `#${account.number} ${name}${account.active ? ' (active)' : ''}`,
        description: pct,
        detail: account.email,
        value: String(account.number),
      };
    });
    const picked = await this.host.pickQuickItem(
      items,
      `Pick which ${provider.label} account to switch to`,
      'Switch Active Account',
    );
    if (!picked) {
      return;
    }
    const target = provider.accounts.find((a) => String(a.number) === picked);
    if (!target) {
      return;
    }
    await this.handleMessage({
      type: 'switchAccount',
      provider: provider.id,
      accountNumber: target.number,
      label: target.alias || target.email,
    });
  }

  async switchBestActiveProvider(): Promise<void> {
    await this.handleMessage({
      type: 'switchStrategy',
      provider: this.state.selectedProvider,
      strategy: 'best',
    });
  }

  private async markNewsSeen(): Promise<void> {
    this.state = { ...this.state, newsSeen: this.state.extensionVersion };
    this.pushState();
    await this.host.setNewsSeen(this.state.extensionVersion);
  }

  async openTabAndLoad(tab: SidebarTab): Promise<void> {
    this.state = { ...this.state, activeTab: tab, workspaceFolder: this.host.getWorkspaceFolder() };
    this.pushState();
    if (tab === 'news') await this.markNewsSeen();
    if (tab === 'auto') {
      if (!this.state.config && this.state.compatibility?.capabilities.config) {
        await this.loadConfig();
      }
      if (!this.state.history && this.state.compatibility?.capabilities.history) {
        await this.loadHistory(this.state.historyDays);
      } else if (!this.state.tokenStats && this.state.compatibility?.capabilities.tokens) {
        await this.loadTokenStats(this.state.tokenStatsHours);
      }
      if (this.resolveDesktopBinary()) {
        await this.refreshInstances();
      }
    } else if (tab === 'config' && !this.state.config && this.state.compatibility?.capabilities.config) {
      await this.loadConfig();
    } else if (tab === 'system') {
      await this.loadDiagnostics();
    }
  }

  async checkAndUpgradeTool(): Promise<void> {
    const binary = this.ensureBinary();
    if (!binary) {
      return;
    }
    try {
      const report = this.state.compatibility ?? (await this.client.probe(binary, false));
      const plan = await this.client.planUpdate(binary, report);
      this.state = { ...this.state, updatePlan: plan };
      this.pushState();

      if (!plan.canRunDirectly) {
        this.host.showWarning(`${plan.reason}\nCommand: ${plan.displayCommand}`);
        return;
      }

      const detailLines = [
        `Current version: ${plan.currentVersion}`,
        `Command: ${plan.displayCommand}`,
        '',
        plan.reason,
      ];
      if (plan.legacyMigrationNote) {
        detailLines.push('', plan.legacyMigrationNote);
      }
      if (plan.heldBackNotice) {
        detailLines.push('', plan.heldBackNotice);
      }

      const confirmed = await this.host.confirmModal(
        `Update ${binary.kind}?`,
        detailLines.join('\n'),
        'Run Update',
      );
      if (!confirmed) {
        return;
      }

      // Windows cannot replace the CLI while any window still runs it.
      const resumeAutoSwitch = await this.pauseAutoSwitch();

      this.state = { ...this.state, busyAction: 'Updating tool...' };
      this.pushState();

      try {
        const result = await this.client.executeUpdate(plan);
        this.state = { ...this.state, busyAction: null, lastUpdateResult: result };
        this.host.log(result.success ? 'info' : 'error', `Update output: ${result.output}`);

        if (result.success) {
          const msg = result.changed
            ? `Updated ${binary.kind}: ${result.beforeVersion} -> ${result.afterVersion}.`
            : `${binary.kind} is still at ${result.afterVersion ?? result.beforeVersion}.`;
          this.addNotice(result.changed ? 'success' : 'info', msg, { quiet: false });
          await this.refresh(true);
        } else {
          const errMsg = result.error ?? 'Update failed.';
          this.addNotice('error', errMsg);
          this.pushState();
        }
      } finally {
        resumeAutoSwitch();
      }
    } catch (err) {
      const message = redactSecrets(err instanceof Error ? err.message : String(err));
      this.state = { ...this.state, busyAction: null };
      this.addNotice('error', `Update check failed: ${message}`);
      this.pushState();
    }
  }

  private async runBusyAction(label: string, fn: (binary: DetectedBinary) => Promise<void>): Promise<void> {
    const binary = this.ensureBinary();
    if (!binary) {
      return;
    }
    this.state = { ...this.state, busyAction: label };
    this.pushState();
    try {
      await fn(binary);
    } catch (err) {
      const message = redactSecrets(err instanceof Error ? err.message : String(err));
      this.host.log('error', `${label} failed: ${message}`);
      this.addNotice('error', `${label}: ${message}`);
    } finally {
      this.state = { ...this.state, busyAction: null };
      this.pushState();
    }
  }

  private computeSessionLaunchers(): AvailableSessionLaunchers {
    const cfg = this.host.getConfig();
    const ide = this.host.getIdeSessionCapabilities();
    return {
      claudeCodeExt: ide.claudeCodeExt,
      codexExt: ide.codexExt,
      claudeDesktop: Boolean(
        this.resolveDesktopBinary() || this.detectDesktopFn({ configuredPath: cfg.claudeDesktopPath }),
      ),
      codexDesktop: Boolean(
        this.detectCodexDesktopFn({ configuredPath: cfg.codexDesktopPath }),
      ),
      agyApp: Boolean(this.detectAgyDesktopFn({ configuredPath: cfg.agyDesktopPath })),
      agyIde: Boolean(this.detectAgyIdeFn({ configuredPath: cfg.agyDesktopPath })),
      agyExt: ide.agyExt,
      agyCli: this.state.aiTools.some((t) => t.id === 'agy' && t.installed),
    };
  }

  private async promptAndSaveDesktopPath(
    provider: DesktopAppProvider,
    appName: string,
  ): Promise<string | null> {
    const mode = await this.host.pickQuickItem(
      [
        {
          label: '$(search) Search Installed Apps...',
          description: 'Type to search apps by name (like Start Menu search — no .exe hunting)',
          value: 'search',
        },
        {
          label: '$(folder-opened) Browse for Executable...',
          description: `Locate ${appName} on disk`,
          value: 'browse',
        },
        {
          label: '$(edit) Paste Path or App Command...',
          description: `Enter path to ${appName}`,
          value: 'paste',
        },
      ],
      `${appName} was not auto-detected — choose how to set its path`,
    );
    if (!mode) {
      return null;
    }

    let chosen: string | undefined;
    if (mode === 'search') {
      this.state = { ...this.state, busyAction: 'Loading installed apps...' };
      this.pushState();
      const apps = await this.listAppsFn();
      this.state = { ...this.state, busyAction: null };
      this.pushState();
      if (apps.length === 0) {
        this.host.showWarning(
          'Could not list Start Menu apps automatically; please browse or paste the path.',
        );
        return null;
      }
      const matchRe =
        provider === 'codex'
          ? /codex|chatgpt|openai/i
          : provider === 'agy'
            ? /antigravity|agy/i
            : /claude/i;
      const sorted = [...apps].sort((a, b) => {
        const am = matchRe.test(a.name) || matchRe.test(a.detail) ? 0 : 1;
        const bm = matchRe.test(b.name) || matchRe.test(b.detail) ? 0 : 1;
        if (am !== bm) return am - bm;
        return a.name.localeCompare(b.name);
      });
      chosen = await this.host.pickQuickItem(
        sorted.map((a) => ({
          label: a.name,
          description: a.detail,
          value: a.launchTarget,
        })),
        `Type to search for ${appName}`,
      );
    } else if (mode === 'browse') {
      chosen = await this.host.pickExecutableFile(`Select ${appName} executable`);
    } else if (mode === 'paste') {
      chosen = await this.host.promptInput({
        prompt: `Full path to ${appName} executable`,
        placeHolder:
          process.platform === 'win32'
            ? 'C:\\Path\\To\\App.exe'
            : '/Applications/App.app/Contents/MacOS/App',
        validateInput: (val) => (val.trim().length === 0 ? 'Path cannot be empty.' : undefined),
      });
    }
    if (!chosen || !chosen.trim()) {
      return null;
    }

    const cleanPath = chosen.trim();
    await this.host.setDesktopAppPath(provider, cleanPath);
    this.state = {
      ...this.state,
      sessionLaunchers: this.computeSessionLaunchers(),
    };
    this.addNotice('info', `Saved ${appName} path.`);
    return cleanPath;
  }

  private availableTargetsForAccount(
    providerId: string,
  ): Array<{ target: SessionLaunchTarget; label: string; description: string }> {
    const caps = this.state.compatibility?.capabilities;
    const launchers = this.state.sessionLaunchers;
    const out: Array<{ target: SessionLaunchTarget; label: string; description: string }> = [];

    if (providerId === 'claude') {
      if (launchers.claudeCodeExt) {
        out.push({
          target: 'vscode-chat',
          label: 'VS Code Claude Tab',
          description: 'Switch active account if needed and open Claude Code tab',
        });
      }
      if (caps?.runSession) {
        out.push({
          target: 'terminal-run',
          label: 'Terminal CLI (Isolated)',
          description: 'Run Claude CLI as this account without changing default',
        });
      }
      out.push({
        target: 'desktop-app',
        label: 'Claude Desktop',
        description: launchers.claudeDesktop
          ? 'Open or focus an isolated Claude Desktop window'
          : 'Not auto-detected — click to set path',
      });
      if (caps?.rc) {
        out.push({
          target: 'terminal-rc',
          label: 'Remote Control (rc)',
          description: 'Start Claude Code Remote Control in terminal',
        });
      }
    } else if (providerId === 'codex') {
      if (launchers.codexExt) {
        out.push({
          target: 'vscode-chat',
          label: 'VS Code Codex Tab',
          description: 'Switch active account if needed and open Codex panel',
        });
      }
      if (caps?.runSession) {
        out.push({
          target: 'terminal-run',
          label: 'Terminal CLI (Isolated)',
          description: 'Run Codex CLI as this account without changing default',
        });
      }
      out.push({
        target: 'desktop-app',
        label: 'Codex / ChatGPT Desktop',
        description: launchers.codexDesktop
          ? 'Open ChatGPT / Codex Desktop window for this account'
          : 'Not auto-detected — click to set path',
      });
    } else if (providerId === 'opencode-ultra') {
      if (caps?.runSession) {
        out.push({
          target: 'terminal-run',
          label: 'Terminal CLI (Isolated)',
          description: 'Run isolated OpenCode CLI session in terminal',
        });
      }
    } else if (providerId === 'agy') {
      if (launchers.agyExt) {
        out.push({
          target: 'vscode-chat',
          label: 'VS Code Antigravity Tab',
          description: 'Switch active account if needed and open the Antigravity panel',
        });
      }
      if (launchers.agyCli) {
        out.push({
          target: 'terminal-run',
          label: 'Terminal CLI',
          description: 'Switch active account if needed and run agy',
        });
      }
      out.push({
        target: 'desktop-app',
        label: 'Antigravity App',
        description: launchers.agyApp
          ? 'Switch active account if needed and open the app'
          : 'Not auto-detected — click to set path',
      });
      if (launchers.agyIde) {
        out.push({
          target: 'agy-ide',
          label: 'Antigravity IDE',
          description: 'Open this workspace in a separate profile (sign in once per account)',
        });
      }
    }
    return out;
  }

  /** Makes the account active. False means it is not, so nothing may open in its name. */
  private async switchBeforeLaunch(provider: string, accountNumber: number, label: string): Promise<boolean> {
    const find = () => this.state.snapshot?.providers.find((p) => p.id === provider);
    const account = find()?.accounts.find((a) => a.number === accountNumber);
    if (!account) {
      this.addNotice('error', `${provider} account #${accountNumber} (${label}) is no longer saved here.`);
      this.pushState();
      return false;
    }
    if (account.active) {
      return true;
    }
    if (!find()?.capabilities.switch) {
      this.addNotice('error', `The installed CLI cannot switch ${provider} accounts.`);
      this.pushState();
      return false;
    }
    if (this.host.getConfig().confirmBeforeSwitch) {
      const ok = await this.host.confirmModal(
        `Switch ${provider} to #${accountNumber} (${label}) before opening?`,
        'This changes the active account so the opened session uses it.',
        'Switch & Open',
      );
      if (!ok) {
        return false;
      }
    }
    let ready = false;
    await this.runBusyAction(`Switching ${provider} to #${accountNumber}`, async (binary) => {
      await this.switchTo(binary, provider, accountNumber);
      await this.refresh();
      // Trust what is signed in now, not what the switch command claimed.
      const active = find()?.accounts.find((a) => a.active);
      if (active?.number !== accountNumber) {
        throw new Error(
          active
            ? `#${active.number} (${active.alias || active.email}) is still the active account.`
            : 'could not confirm which account is active.',
        );
      }
      ready = true;
    });
    return ready;
  }

  private upsertDesktopWindow(entry: {
    label: string;
    accountHint: string;
    open: boolean;
    detail: string;
    rawLine: string;
  }): void {
    const exists = this.state.desktopWindows.some((w) => w.accountHint === entry.accountHint);
    const desktopWindows = exists
      ? this.state.desktopWindows.map((w) => (w.accountHint === entry.accountHint ? entry : w))
      : [...this.state.desktopWindows, entry];
    this.state = { ...this.state, desktopWindows };
  }

  async openSession(
    provider: string,
    accountNumber: number,
    label: string,
    target: SessionLaunchTarget,
  ): Promise<void> {
    if (target === 'vscode-chat') {
      const ideProvider = provider === 'codex' || provider === 'agy' ? provider : 'claude';
      const name = { codex: 'Codex', agy: 'Antigravity', claude: 'Claude Code' }[ideProvider];
      this.holdReloadOffer = true;
      try {
        if (!(await this.switchBeforeLaunch(ideProvider, accountNumber, label))) {
          return;
        }
        if (ideProvider === 'codex' && !this.host.getCodexEngine()?.busy) await this.codexFollow?.done;
      } finally {
        this.holdReloadOffer = false;
      }
      const stale = this.state.ideReload.find((p) => p.provider === ideProvider);
      if (stale?.following) {
        await this.host.openIdeSession(ideProvider);
        this.addNotice('info', `${name} switches to #${accountNumber} (${label}) as soon as the reply it is writing ends.`, { quiet: false });
        this.pushState();
        return;
      }
      if (stale) {
        const oldLabel = stale.loadedLabel ?? 'the old sign-in';
        const choice = await this.host.pickQuickItem(
          [
            {
              label: '$(multiple-windows) Open a New Window (Recommended)',
              description: `${name} starts there as #${accountNumber}`,
              detail: `Everything in this window keeps running. Its ${name} tab stays on ${oldLabel}.`,
              value: 'new-window',
            },
            {
              label: '$(refresh) Reload This Window',
              description: `${name} restarts here as #${accountNumber}`,
              detail: 'AI chats running in tabs of this window stop. Unsaved files are kept.',
              value: 'reload',
            },
          ],
          `${name} loads its account only when a window opens`,
          `Use ${name} as #${accountNumber} (${label})`,
        );
        if (choice === 'new-window' || choice === 'reload') {
          await this.applyReloadChoice(stale.provider, choice);
        } else {
          this.addNotice('warning', `The ${name} tab in this window still uses ${oldLabel}.`);
          this.pushState();
        }
        return;
      }
      const opened = await this.host.openIdeSession(ideProvider);
      if (opened) {
        this.addNotice('success', `Opened ${name} tab in VS Code for #${accountNumber} (${label}).`);
      } else {
        this.addNotice('warning', `VS Code ${name} extension command was not available.`);
      }
      this.pushState();
      return;
    }

    if (target === 'terminal-run') {
      const binary = this.ensureBinary();
      if (!binary) return;
      let launch = { command: binary.path, args: [] as string[] };
      if (provider === 'agy') {
        // Antigravity has one shared login, so the account has to be the active one.
        const cli = this.findAiTool('agy');
        if (!cli) {
          await this.handleMessage({ type: 'installAiTool', tool: 'agy' });
          return;
        }
        if (!(await this.switchBeforeLaunch(provider, accountNumber, label))) return;
        launch = terminalCommand(cli, [], this.platform);
      } else {
        // On a Mac ccswap runs Codex only as the active account.
        if (provider === 'codex' && this.platform === 'darwin') {
          if (!(await this.switchBeforeLaunch(provider, accountNumber, label))) return;
        }
        launch.args = buildRunSessionArgs(provider, accountNumber);
      }
      let termId = '';
      termId = this.host.runInTerminal(
        `SwapDeck Session (${provider} #${accountNumber})`,
        launch.command,
        launch.args,
        () => {
          this.state = {
            ...this.state,
            trackedInstances: this.state.trackedInstances.filter((item) => item.id !== termId),
          };
          this.pushState();
        },
      );
      this.state = {
        ...this.state,
        trackedInstances: [
          ...this.state.trackedInstances,
          {
            id: termId,
            kind: 'session',
            provider,
            accountNumber,
            label,
            startedAt: new Date().toISOString(),
          },
        ],
      };
      this.addNotice(
        'success',
        `Opened ${provider === 'agy' ? 'Antigravity' : `isolated ${provider}`} CLI terminal for #${accountNumber} (${label}).`,
      );
      this.pushState();
      return;
    }

    if (target === 'terminal-rc') {
      const binary = this.ensureBinary();
      if (!binary) return;
      const args = buildRcArgs(accountNumber);
      let termId = '';
      termId = this.host.runInTerminal(
        `SwapDeck RC #${accountNumber}`,
        binary.path,
        args,
        () => {
          this.state = {
            ...this.state,
            trackedInstances: this.state.trackedInstances.filter((item) => item.id !== termId),
          };
          this.pushState();
        },
      );
      this.state = {
        ...this.state,
        trackedInstances: [
          ...this.state.trackedInstances,
          {
            id: termId,
            kind: 'remote-control',
            provider: 'claude',
            accountNumber,
            label,
            startedAt: new Date().toISOString(),
          },
        ],
      };
      this.addNotice('success', `Started Remote Control for #${accountNumber} (${label}).`);
      this.pushState();
      return;
    }

    if (target === 'agy-ide') {
      const email = this.allProviders.find((p) => p.id === 'agy')?.accounts.find((a) => a.number === accountNumber)?.email;
      const ide = this.detectAgyIdeFn({ configuredPath: this.host.getConfig().agyDesktopPath });
      if (!email || !ide) {
        this.addNotice('error', email ? 'The Antigravity IDE was not found on this computer.' : `Antigravity account #${accountNumber} is no longer saved here.`);
        this.pushState();
        return;
      }
      try {
        // The IDE has its own login, so each account gets its own profile.
        const profileDir = getAgyIdeProfileDir(email);
        const firstTime = isDesktopProfileEmpty(profileDir);
        this.launchAgyIdeFn(ide.path, profileDir, this.host.getWorkspaceFolder());
        this.addNotice(
          'success',
          firstTime
            ? `Opened a new Antigravity IDE profile for ${email}. Sign in there as ${email} once, and it stays signed in.`
            : `Opened the Antigravity IDE profile for ${email}.`,
          { quiet: !firstTime },
        );
      } catch (err) {
        this.addNotice('error', `Failed to launch the Antigravity IDE: ${redactSecrets(err instanceof Error ? err.message : String(err))}`);
      }
      this.pushState();
      return;
    }

    // target === 'desktop-app'
    if (provider === 'claude') {
      if (!this.binary) {
        this.ensureBinary();
      }
      const desktopBin = this.resolveDesktopBinary();
      let detected = this.detectDesktopFn({
        configuredPath: this.host.getConfig().claudeDesktopPath,
      });

      const useCliDesktop =
        desktopBin !== null &&
        (detected?.kind === 'squirrel' || (detected === null && process.platform !== 'win32'));

      if (useCliDesktop && desktopBin) {
        await this.runBusyAction(`Opening Claude Desktop #${accountNumber}`, async () => {
          await this.client.openDesktopWindow(desktopBin, accountNumber);
          this.addNotice('success', `Opened Claude Desktop window for ${label}.`);
          await this.refreshInstances();
        });
        return;
      }

      if (!detected) {
        const picked = await this.promptAndSaveDesktopPath('claude', 'Claude Desktop');
        if (!picked) {
          this.pushState();
          return;
        }
        detected = { kind: 'custom', path: picked };
      }

      const profileDir = getDesktopProfileDir(accountNumber, { provider: 'claude' });
      const firstTime = isDesktopProfileEmpty(profileDir);
      const kindLabel =
        detected.kind === 'msix'
          ? 'Windows Store / MSIX'
          : detected.kind === 'custom'
            ? 'custom'
            : detected.kind === 'macos-app'
              ? 'macOS'
              : 'per-user';
      try {
        this.launchDesktopFn(detected.path, profileDir);
        this.upsertDesktopWindow({
          label: `#${accountNumber} ${label}`,
          accountHint: String(accountNumber),
          open: true,
          detail: `${kindLabel} profile`,
          rawLine: profileDir,
        });
        if (firstTime) {
          this.addNotice(
            'info',
            `First-time Desktop profile for ${label}: Desktop apps use separate cookies from CLI login — sign in once in the new window and it will stay signed in next time.`,
            { quiet: false },
          );
        } else {
          this.addNotice('success', `Launched ${kindLabel} Claude Desktop window for ${label}.`);
        }
      } catch (err) {
        const errMsg = redactSecrets(err instanceof Error ? err.message : String(err));
        this.addNotice('error', `Failed to launch Claude Desktop: ${errMsg}`);
      }
      this.pushState();
      return;
    }

    if (provider === 'codex') {
      let detected = this.detectCodexDesktopFn({
        configuredPath: this.host.getConfig().codexDesktopPath,
      });
      if (!detected) {
        const picked = await this.promptAndSaveDesktopPath('codex', 'Codex / ChatGPT Desktop');
        if (!picked) {
          this.pushState();
          return;
        }
        detected = { kind: 'custom', path: picked };
      }

      const switched = await this.switchBeforeLaunch('codex', accountNumber, label);
      if (!switched) {
        return;
      }
      const profileDir = getDesktopProfileDir(accountNumber, { provider: 'codex' });
      const firstTime = isDesktopProfileEmpty(profileDir);
      try {
        this.launchCodexDesktopFn(detected.path, profileDir);
        this.upsertDesktopWindow({
          label: `Codex #${accountNumber} ${label}`,
          accountHint: `codex-${accountNumber}`,
          open: true,
          detail: `${detected.kind} profile`,
          rawLine: profileDir,
        });
        if (firstTime) {
          this.addNotice(
            'info',
            `First-time Desktop profile for ${label}: Desktop apps use separate cookies from CLI login — sign in once in the new window and it will stay signed in next time.`,
            { quiet: false },
          );
        } else {
          this.addNotice('success', `Launched Codex / ChatGPT Desktop window for ${label}.`);
        }
      } catch (err) {
        const errMsg = redactSecrets(err instanceof Error ? err.message : String(err));
        this.addNotice('error', `Failed to launch Codex Desktop: ${errMsg}`);
      }
      this.pushState();
      return;
    }

    if (provider === 'agy') {
      let detected = this.detectAgyDesktopFn({
        configuredPath: this.host.getConfig().agyDesktopPath,
      });
      if (!detected) {
        const picked = await this.promptAndSaveDesktopPath('agy', 'Antigravity');
        if (!picked) {
          this.pushState();
          return;
        }
        detected = { kind: 'custom', path: picked };
      }
      if (!(await this.switchBeforeLaunch(provider, accountNumber, label))) return;
      try {
        this.launchAgyAppFn(detected.path);
        this.addNotice('success', `Opened the Antigravity app for #${accountNumber} (${label}). If it was already open and still shows another account, restart it.`);
      } catch (err) {
        const errMsg = redactSecrets(err instanceof Error ? err.message : String(err));
        this.addNotice('error', `Failed to launch Antigravity: ${errMsg}`);
        this.host.showError(`Failed to launch Antigravity: ${errMsg}`);
      }
      this.pushState();
    }
  }

  async openSessionPicker(provider: string, accountNumber: number, label: string): Promise<void> {
    const targets = this.availableTargetsForAccount(provider);
    if (targets.length === 0) {
      this.addNotice('warning', `No session launchers available for ${provider}.`);
      this.pushState();
      return;
    }
    if (targets.length === 1) {
      await this.openSession(provider, accountNumber, label, targets[0].target);
      return;
    }
    const picked = await this.host.pickQuickItem(
      targets.map((t) => ({
        label: t.label,
        description: t.description,
        value: t.target,
      })),
      `Open session for #${accountNumber} (${label})`,
    );
    if (!picked) {
      return;
    }
    await this.openSession(provider, accountNumber, label, picked as SessionLaunchTarget);
  }

  async openSessionQuickPick(): Promise<void> {
    if (!this.state.snapshot) {
      await this.refresh();
    }
    const provider = this.state.snapshot?.providers.find(
      (p) => p.id === this.state.selectedProvider,
    );
    if (!provider || provider.accounts.length === 0) {
      this.host.showWarning('No accounts available to open a session.');
      return;
    }
    const account =
      provider.accounts.length === 1
        ? provider.accounts[0]
        : await (async () => {
            const picked = await this.host.pickQuickItem(
              provider.accounts.map((a) => ({
                label: `#${a.number} ${a.alias || a.email}${a.active ? ' (active)' : ''}`,
                description: a.planType || '',
                value: String(a.number),
              })),
              `Choose ${provider.label} account to open`,
            );
            return provider.accounts.find((a) => String(a.number) === picked);
          })();
    if (!account) {
      return;
    }
    await this.openSessionPicker(provider.id, account.number, account.alias || account.email);
  }

  private resolveDesktopBinary(): DetectedBinary | null {
    if (this.binary && this.state.compatibility?.capabilities.desktop) {
      return this.binary;
    }
    const cswap = this.state.availableBackends.find(
      (b) => b.id === 'claude-swap' && b.installed && b.path,
    );
    if (cswap && cswap.path) {
      return {
        path: cswap.path,
        kind: 'claude-swap',
        isLegacyBinary: true,
        source: 'path',
      };
    }
    return null;
  }

  private async refreshInstances(): Promise<void> {
    if (!this.binary) {
      this.ensureBinary();
    }
    const desktopBin = this.resolveDesktopBinary();
    if (!desktopBin) {
      return;
    }
    try {
      const desktopWindows = await this.client.listDesktopWindows(desktopBin);
      this.state = { ...this.state, desktopWindows };
      this.pushState();
    } catch {
      // Non-fatal read-only refresh.
    }
  }

  private async loadHistory(days: number, provider?: string): Promise<void> {
    const binary = this.ensureBinary();
    if (!binary) {
      return;
    }
    if (!this.state.compatibility?.capabilities.history) {
      return;
    }
    this.state = { ...this.state, historyDays: days, busyAction: 'Loading usage history...' };
    this.pushState();
    try {
      const history = await this.client.history(binary, { days, provider });
      this.state = { ...this.state, history };
    } catch (err) {
      const message = redactSecrets(err instanceof Error ? err.message : String(err));
      this.addNotice('error', `History failed: ${message}`);
    } finally {
      this.state = { ...this.state, busyAction: null };
      this.pushState();
    }
  }

  private async loadTokenStats(hours: number): Promise<void> {
    const binary = this.ensureBinary();
    if (!binary) {
      return;
    }
    if (!this.state.compatibility?.capabilities.tokens) {
      return;
    }
    this.state = { ...this.state, tokenStatsHours: hours, busyAction: 'Loading local prompt tokens...' };
    this.pushState();
    try {
      const tokenStats = await this.client.tokenStats(binary, hours);
      this.state = { ...this.state, tokenStats };
    } catch (err) {
      const message = redactSecrets(err instanceof Error ? err.message : String(err));
      this.addNotice('error', `Token stats failed: ${message}`);
    } finally {
      this.state = { ...this.state, busyAction: null };
      this.pushState();
    }
  }

  private async loadConfig(): Promise<void> {
    const binary = this.ensureBinary();
    if (!binary) {
      return;
    }
    if (!this.state.compatibility?.capabilities.config) {
      return;
    }
    this.state = { ...this.state, busyAction: 'Loading settings...' };
    this.pushState();
    try {
      const preferJson = Boolean(this.state.compatibility?.capabilities.configJson);
      const config = await this.client.configList(binary, preferJson);
      this.state = { ...this.state, config };
      this.recomputeAutoQueue();
    } catch (err) {
      const message = redactSecrets(err instanceof Error ? err.message : String(err));
      this.addNotice('error', `Config read failed: ${message}`);
    } finally {
      this.state = { ...this.state, busyAction: null };
      this.pushState();
    }
  }

  async loadDiagnostics(): Promise<void> {
    const binary = this.ensureBinary();
    if (!binary) {
      return;
    }
    this.state = { ...this.state, busyAction: 'Running diagnostics...' };
    this.pushState();
    try {
      const discoveryOpts = this.isSimulatingFresh() ? { existsSync: () => false } : undefined;
      const aiTools = this.client.inspectAiTools(discoveryOpts);
      const report = await this.client.probe(binary, true);
      const caps = report.capabilities;
      const [unclaimed, hubStatus, guardStatus, backendInfo] = await Promise.all([
        caps.unclaimed ? this.client.listUnclaimed(binary) : Promise.resolve([]),
        caps.hub ? this.client.hubStatus(binary) : Promise.resolve(null),
        caps.guard ? this.client.guardStatus(binary) : Promise.resolve(null),
        this.client.inspectBackends(binary, discoveryOpts),
      ]);
      this.state = {
        ...this.state,
        compatibility: report,
        unclaimed,
        hubStatus,
        guardStatus,
        availableBackends: backendInfo.backends,
        aiTools,
        packageManager: backendInfo.packageManager,
      };
    } catch (err) {
      const message = redactSecrets(err instanceof Error ? err.message : String(err));
      this.addNotice('error', `Diagnostics failed: ${message}`);
    } finally {
      this.state = { ...this.state, busyAction: null };
      this.pushState();
    }
  }

  async handleMessage(msg: WebviewToHostMessage): Promise<void> {
    switch (msg.type) {
      case 'ready':
        this.pushState();
        await this.refresh();
        return;

      case 'refresh': {
        const recheckClaude = this.state.config && this.state.enabledProviders.includes('claude');
        await this.refresh();
        if (recheckClaude && !this.state.busyAction && !this.state.loading && !this.state.binaryMissing) {
          await this.loadConfig();
        }
        return;
      }

      case 'selectTab':
        await this.openTabAndLoad(msg.tab);
        return;

      case 'selectProvider':
        if (!this.state.enabledProviders.includes(msg.providerId)) return;
        this.showProvider(msg.providerId);
        this.recomputeAutoQueue();
        this.updateStatusBar();
        this.pushState();
        return;

      case 'showHome':
        this.state = { ...this.state, homeOpen: true };
        void this.host.setLastView({ provider: this.state.selectedProvider, home: true });
        this.pushState();
        return;

      case 'setSortOrder':
        this.state = { ...this.state, sortOrder: msg.sortOrder as SortOrder };
        try {
          await this.host.setSortOrder(msg.sortOrder);
        } catch (err) {
          this.host.showError(`Could not save the sort order: ${String(err)}`);
        }
        await this.refresh();
        return;

      case 'setAccountOrder': {
        const accounts = this.allProviders.find((p) => p.id === msg.provider)?.accounts;
        if (!accounts || !Array.isArray(msg.accountNumbers)) return;
        const moved = msg.accountNumbers
          .map((number) => accounts.find((a) => a.number === number))
          .filter((a) => a !== undefined);
        const order = { ...this.host.getAccountOrder(), [msg.provider]: moved.map(accountOrderKey) };
        try {
          await this.host.setAccountOrder(order);
          await this.host.setSortOrder('custom');
        } catch (err) {
          this.host.showError(`Could not save the account order: ${String(err)}`);
        }
        this.state = { ...this.state, sortOrder: 'custom' };
        this.allProviders = this.withAccountOrder(this.allProviders);
        this.applyProviders(this.state.enabledProviders);
        this.pushState();
        return;
      }

      case 'setGroupOrder': {
        const normalized = normalizeGroupOrder(msg.groupOrder);
        this.state = { ...this.state, groupOrder: normalized };
        this.pushState();
        try {
          await this.host.setGroupOrder(normalized);
        } catch (err) {
          this.host.showError(`Could not save group order: ${String(err)}`);
        }
        return;
      }

      case 'dismissClaudeResetTip':
      case 'dismissClaudeSwitchTip':
        try {
          const key = msg.type === 'dismissClaudeResetTip' ? 'showClaudeResetTip' : 'showClaudeSwitchTip';
          await this.host.dismissClaudeTip(key);
          this.state = { ...this.state, [key]: false };
          this.pushState();
        } catch (err) {
          this.host.showError(`Could not hide the Claude Code tip: ${String(err)}`);
        }
        return;

      case 'setQuotaDisplay':
        if (!['used', 'remaining', 'provider'].includes(msg.quotaDisplay)) return;
        try {
          await this.host.setQuotaDisplay(msg.quotaDisplay);
          this.state = { ...this.state, quotaDisplay: msg.quotaDisplay };
        } catch (err) {
          this.host.showError(`Could not save quota display: ${String(err)}`);
        }
        this.updateStatusBar();
        this.pushState();
        return;

      case 'dismissNotice':
        this.state = {
          ...this.state,
          notices: this.state.notices.filter((n) => n.id !== msg.id),
        };
        this.pushState();
        return;

      case 'clearNotices':
        this.state = {
          ...this.state,
          lastError: null,
          notices: [],
        };
        this.pushState();
        return;

      case 'setTrayIcon':
        await this.host.setTrayIcon(msg.on);
        return;

      case 'setTrayOption':
        try {
          setTrayOption(this.storeEnv, msg.key, msg.value);
        } catch (err) {
          this.addNotice('error', `The option could not be saved: ${err instanceof Error ? err.message : String(err)}`);
          this.pushState();
        }
        this.showTrayChanges();
        return;

      case 'dismissTrayOffer':
        if (!this.state.tray) return;
        this.state = { ...this.state, tray: { ...this.state.tray, offer: false } };
        this.pushState();
        markTrayOffered(this.storeEnv);
        return;

      case 'startTrayIcon':
        if (this.state.tray?.on && !this.state.tray.busy) await this.runTray((app) => app.start());
        return;

      case 'toggleAutoSwitch':
        this.toggleAutoSwitch(msg.provider, msg.enabled);
        if (msg.provider === 'claude' && msg.enabled && this.autoSwitchesClaude) await this.offerLiveLimits();
        return;

      case 'switchAccount': {
        if (this.host.getConfig().confirmBeforeSwitch) {
          const ok = await this.host.confirmModal(
            `Switch ${msg.provider} to #${msg.accountNumber} (${msg.label})?`,
            'This calls the installed ccswap CLI to change the active account.',
            'Switch Account',
          );
          if (!ok) return;
        }
        await this.switchByNumber(msg.provider, msg.accountNumber);
        return;
      }

      case 'switchStrategy': {
        if (this.host.getConfig().confirmBeforeSwitch) {
          const ok = await this.host.confirmModal(
            `Run ${msg.provider} smart switch (--strategy ${msg.strategy})?`,
            'This lets ccswap pick and switch to the recommended account.',
            'Switch',
          );
          if (!ok) return;
        }
        await this.runBusyAction(`Smart switch (${msg.strategy})`, async (binary) => {
          const res = await this.client.switchAccount(binary, msg.provider, {
            strategy: msg.strategy,
          });
          const providerMeta = this.state.snapshot?.providers.find((p) => p.id === msg.provider);
          const needsRestart = res.restartRequired ?? providerMeta?.capabilities.restartAfterSwitch ?? false;
          if (res.switched) {
            const suffix = needsRestart ? ' Restart the provider CLI/IDE session to apply.' : '';
            this.addNotice(
              'success',
              `Switched ${msg.provider} (${msg.strategy}) to #${res.to ?? '?'}.${suffix}`,
            );
          } else {
            this.addNotice('info', res.reason ?? 'Already on best account.');
          }
          await this.refresh();
        });
        return;
      }

      case 'toggleDisable':
        await this.runBusyAction(
          `${msg.disable ? 'Disabling' : 'Enabling'} #${msg.accountNumber}`,
          async (binary) => {
            await this.client.setDisabled(binary, msg.provider, msg.accountNumber, msg.disable);
            this.addNotice(
              'success',
              `${msg.label} ${msg.disable ? 'held out of' : 'returned to'} auto-rotation.`,
            );
            await this.refresh();
          },
        );
        return;

      case 'toggleStandby':
        await this.runBusyAction(
          `${msg.standby ? 'Setting standby' : 'Clearing standby'} #${msg.accountNumber}`,
          async (binary) => {
            await this.client.setStandby(binary, msg.provider, msg.accountNumber, msg.standby);
            this.addNotice(
              'success',
              `${msg.label} ${msg.standby ? 'marked as standby' : 'returned to regular rotation'}.`,
            );
            await this.refresh();
          },
        );
        return;

      case 'setAlias': {
        const alias = await this.host.promptInput({
          title: 'Give This Account a Nickname',
          prompt: `Enter a short nickname for #${msg.accountNumber} (${msg.label}) — no spaces`,
          placeHolder: 'e.g. work, dev, personal',
          value: msg.currentAlias ?? '',
          validateInput: (val) => {
            const t = val.trim();
            if (!t) return 'Nickname cannot be empty.';
            if (/\s/.test(t)) return 'Nickname cannot contain spaces.';
            return undefined;
          },
        });
        if (!alias) return;
        await this.runBusyAction(`Setting alias for #${msg.accountNumber}`, async (binary) => {
          await this.client.setAlias(binary, msg.accountNumber, alias.trim());
          this.addNotice('success', `Alias for #${msg.accountNumber} set to "${alias.trim()}".`);
          await this.refresh();
        });
        return;
      }

      case 'unsetAlias':
        await this.runBusyAction(`Removing alias for #${msg.accountNumber}`, async (binary) => {
          await this.client.unsetAlias(binary, msg.accountNumber);
          this.addNotice('success', `Removed alias for #${msg.accountNumber}.`);
          await this.refresh();
        });
        return;

      case 'moveAccount': {
        const slotStr = await this.host.promptInput({
          title: 'Change Account Number',
          prompt: `Enter a new position number for #${msg.accountNumber} (${msg.label}). If taken, the two accounts swap places.`,
          placeHolder: '1, 2, 3...',
          validateInput: (val) => {
            const num = Number.parseInt(val.trim(), 10);
            if (!Number.isInteger(num) || num <= 0 || String(num) !== val.trim()) {
              return 'Enter a positive whole number (1, 2, 3...).';
            }
            return undefined;
          },
        });
        if (!slotStr) return;
        const targetSlot = Number.parseInt(slotStr.trim(), 10);
        await this.runBusyAction(`Moving #${msg.accountNumber} to #${targetSlot}`, async (binary) => {
          await this.client.moveAccount(binary, msg.accountNumber, targetSlot);
          this.addNotice('success', `Moved ${msg.label} to slot #${targetSlot}.`);
          await this.refresh();
        });
        return;
      }

      case 'addCurrentAccount': {
        if (!this.state.enabledProviders.includes(msg.provider)) return;
        const confirmed = await this.host.confirmModal(
          `Save your current ${msg.provider} sign-in to SwapDeck?`,
          'Saves whichever account is currently signed in on this computer so you can switch back to it anytime.',
          'Save Account',
        );
        if (!confirmed) return;
        await this.runBusyAction(`Adding current ${msg.provider} account`, async (binary) => {
          let out: string;
          if (msg.provider === 'agy' && this.agyLive) {
            const saved = await this.agyLive.addCurrent();
            this.lastUsageFetch.agy = 0;
            out = `Saved Antigravity account #${saved.number} (${saved.email}).`;
          } else {
            out = await this.client.addCurrentAccount(binary, msg.provider);
          }
          this.showProvider(msg.provider);
          if (msg.provider === 'codex') {
            try {
              await this.fetchCodexUsage(binary);
            } catch {
              // Non-fatal: account is saved even if live quota fetch fails.
            }
          }
          this.addNotice('success', out || 'Account added.');
          await this.refresh();
        });
        return;
      }

      case 'addTokenAccount': {
        if (!this.state.enabledProviders.includes('claude')) return;
        const token = await this.host.promptInput({
          title: 'Add Claude Token or API Key (Step 1 of 2)',
          prompt: 'Paste your Claude setup-token or API key. It stays hidden and is never written to logs.',
          placeHolder: 'Paste sk-ant-... here',
          password: true,
          validateInput: (val) => (val.trim().length < 8 ? 'That token looks too short.' : undefined),
        });
        if (!token) return;
        const email = await this.host.promptInput({
          title: 'Label This Account (Step 2 of 2 — Optional)',
          prompt: 'Optional email or nickname to recognize this key in SwapDeck (leave blank to auto-name).',
          placeHolder: 'e.g. work@company.com (or press Enter to skip)',
        });
        await this.runBusyAction('Saving token account...', async (binary) => {
          await this.client.addTokenAccount(binary, token, {
            email: email?.trim() || undefined,
          });
          this.addNotice('success', 'Token account saved.');
          await this.refresh();
        });
        return;
      }

      case 'removeAccount': {
        const confirmed = await this.host.confirmModal(
          `Remove ${msg.provider} account #${msg.accountNumber} (${msg.label})?`,
          'Removes this saved account from SwapDeck on this computer. Your actual AI subscription is not affected.',
          'Remove Account',
        );
        if (!confirmed) return;
        const binary = this.ensureBinary();
        if (!binary) return;
        try {
          await this.runWithProgress(
            'SwapDeck — Removing Account',
            `Removing #${msg.accountNumber} (${msg.label})...`,
            async (step) => {
              await this.client.removeAccount(binary, msg.provider, msg.accountNumber);
              this.addNotice('success', `Removed #${msg.accountNumber} (${msg.label}).`);
              step('Refreshing account list...');
              await this.refresh();
            },
          );
        } catch (err) {
          const message = redactSecrets(err instanceof Error ? err.message : String(err));
          this.host.log('error', `Remove #${msg.accountNumber} failed: ${message}`);
          this.addNotice('error', `Remove #${msg.accountNumber}: ${message}`);
          this.pushState();
        }
        return;
      }

      case 'warmupAccount': {
        if (msg.provider !== 'claude' && msg.provider !== 'codex') {
          this.addNotice('error', 'Warm up is supported for Claude Code and Codex accounts only.');
          this.pushState();
          return;
        }
        const binary = this.ensureBinary();
        if (!binary) return;
        try {
          await this.runWithProgress(
            'SwapDeck — Warming Up Account',
            `Starting 5-hour window for #${msg.accountNumber} (${msg.label})...`,
            async (step) => {
              await this.client.warmupAccount(binary, msg.provider, msg.accountNumber);
              const warmed = this.allProviders
                .find((p) => p.id === msg.provider)
                ?.accounts.find((a) => a.number === msg.accountNumber);
              const key = warmed && `${msg.provider}:${warmed.email}`;
              // A second warm-up does not start the running window again.
              if (key && !(Date.now() - (this.warmedAt.get(key) ?? 0) < WARMUP_ESTIMATE_MS)) this.warmedAt.set(key, Date.now());
              if (msg.provider === 'codex') {
                step('Fetching updated Codex usage...');
                try {
                  await this.fetchCodexUsage(binary);
                } catch {
                  // Best-effort refresh after warmup already succeeded.
                }
              }
              step('Refreshing account quotas...');
              await this.refresh(true);
              this.addNotice('success', `Warmed up #${msg.accountNumber} (${msg.label}) — 5-hour window started. The exact time appears at the next usage check.`);
            },
          );
        } catch (err) {
          const message = redactSecrets(err instanceof Error ? err.message : String(err));
          this.host.log('error', `Warm up #${msg.accountNumber} failed: ${message}`);
          this.addNotice('error', `Warm up #${msg.accountNumber}: ${message}`);
          this.pushState();
        }
        return;
      }

      case 'reloginAccount': {
        const provider = msg.provider ?? 'claude';
        const expected = { number: msg.accountNumber, label: msg.label };
        const account = this.allProviders
          .find((p) => p.id === provider)
          ?.accounts.find((a) => a.number === msg.accountNumber);
        if (provider === 'codex' || (provider === 'agy' && (this.agyLive || (this.agyAccounts && !account?.active)))) {
          await this.signInSeparately(provider, expected);
          return;
        }
        const binary = this.ensureBinary();
        if (!binary) return;
        // claude-swap renews the active account itself; ccswap refuses to.
        if (provider === 'agy' || (account?.active && !binary.isLegacyBinary)) {
          await this.signInLive(provider === 'agy' ? 'agy' : 'claude', expected, account?.email ?? msg.label);
          return;
        }
        const caps = this.state.compatibility?.capabilities ?? { relogin: false };
        const args = buildReloginArgs(msg.accountNumber, caps);
        const confirmed = await this.host.confirmModal(
          `Sign in again to #${msg.accountNumber} (${msg.label})?`,
          `Opens a terminal inside VS Code so you can finish signing in with your browser. SwapDeck updates automatically when finished.\n\nCommand: ${binary.kind} ${args.join(' ')}`,
          'Open Terminal',
        );
        if (!confirmed) return;
        const relogin = signInCommand(binary.path, args, this.platform);
        this.host.runInTerminal(`SwapDeck Relogin #${msg.accountNumber}`, relogin.command, relogin.args, (exitCode) => {
          if (exitCode) {
            const message = `The sign-in for #${msg.accountNumber} (${msg.label}) did not finish. The account was not changed.`;
            this.addNotice('error', message);
            this.host.showError(message);
          }
          void this.refresh();
        });
        this.addNotice('info', 'Complete sign-in from the terminal. Usage refreshes when it closes.');
        this.pushState();
        return;
      }

      case 'reloadWindow':
        await this.host.reloadWindow();
        return;

      case 'openNewWindow':
        await this.applyReloadChoice(msg.provider, 'new-window');
        return;

      case 'dismissReload':
        await this.applyReloadChoice(msg.provider, 'dismiss');
        return;

      case 'loginAccount': {
        if (!this.state.enabledProviders.includes(msg.provider)) return;
        if (msg.provider === 'codex' || (msg.provider === 'agy' && this.agyAccounts)) {
          await this.signInSeparately(msg.provider);
          return;
        }
        const binary = this.ensureBinary();
        if (!binary) return;
        const args = buildLoginArgs(msg.provider);
        const confirmed = await this.host.confirmModal(
          `Sign in to a new ${msg.provider} account?`,
          `Opens a terminal inside VS Code so you can finish signing in with your browser. SwapDeck updates automatically when finished.\n\nCommand: ${binary.kind} ${args.join(' ')}`,
          'Open Terminal',
        );
        if (!confirmed) return;
        const login = signInCommand(binary.path, args, this.platform);
        this.host.runInTerminal(`SwapDeck Login (${msg.provider})`, login.command, login.args, () => {
          void this.refresh();
        });
        this.showProvider(msg.provider);
        this.addNotice('info', 'Complete sign-in from the terminal. The account appears when it closes.');
        this.pushState();
        return;
      }

      case 'runSession':
        await this.openSession(msg.provider, msg.accountNumber, msg.label, 'terminal-run');
        return;

      case 'launchRemoteControl':
        await this.openSession('claude', msg.accountNumber, msg.label, 'terminal-rc');
        return;

      case 'openSession':
        await this.openSession(msg.provider, msg.accountNumber, msg.label, msg.target);
        return;

      case 'openSessionPicker':
        await this.openSessionPicker(msg.provider, msg.accountNumber, msg.label);
        return;

      case 'refreshInstances':
        await this.refreshInstances();
        return;

      case 'focusTrackedInstance':
        this.host.focusTerminal(msg.id);
        return;

      case 'redeemCodexReset': {
        const confirmed = await this.host.confirmModal(
          `Use 1 free limit reset for #${msg.accountNumber} (${msg.label})?`,
          'Uses one of your saved ChatGPT limit resets to clear your current usage limit right now. This cannot be undone.',
          'Use Reset',
        );
        if (!confirmed) return;
        await this.runBusyAction(`Redeeming Codex reset #${msg.accountNumber}`, async (binary) => {
          await this.client.redeemCodexReset(binary, msg.accountNumber);
          this.addNotice('success', `Redeemed a banked Codex reset for #${msg.accountNumber}.`);
          await this.refresh();
        });
        return;
      }

      case 'runAutoOnce': {
        if (!msg.dryRun) {
          const confirmed = await this.host.confirmModal(
            `Check ${msg.provider} usage and switch now if needed?`,
            'Checks your current account once right now. If it is past your usage limit, SwapDeck switches to the next best account.',
            'Check & Switch',
          );
          if (!confirmed) return;
        }
        await this.runBusyAction(
          `${msg.dryRun ? 'Dry run' : 'Running'} auto-switch (${msg.provider})`,
          async (binary) => {
            // ccswap refuses a real check while its loop runs.
            const resumeAutoSwitch = msg.dryRun ? null : await this.pauseAutoSwitch();
            const result = await this.client.runAutoOnce(binary, msg.provider, msg.dryRun).finally(() => resumeAutoSwitch?.());
            this.state = { ...this.state, lastAutoResult: result };
            const sev =
              result.outcome === 'switched'
                ? 'success'
                : result.outcome === 'blocked'
                  ? 'warning'
                  : result.outcome === 'error'
                    ? 'error'
                    : 'info';
            this.addNotice(
              sev,
              result.errorMessage ?? `auto --once (${msg.provider}${msg.dryRun ? ', dry-run' : ''}): ${result.outcome}`,
            );
            if (!msg.dryRun && result.outcome === 'switched') {
              await this.refresh();
            }
          },
        );
        return;
      }

      case 'loadHistory':
        await this.loadHistory(msg.days, msg.provider);
        return;

      case 'loadTokenStats':
        await this.loadTokenStats(msg.hours);
        return;

      case 'setAccountThreshold': {
        const val = await this.host.promptInput({
          title: 'Custom Switch Limit for This Account',
          prompt: `Switch away from #${msg.accountNumber} (${msg.label}) when its usage reaches this % (40 to 99.9)`,
          placeHolder: '40 to 99.9 (e.g. 85)',
          validateInput: (input) => {
            const n = Number.parseFloat(input.trim());
            if (!Number.isFinite(n) || n < 40 || n > 99.9) {
              return 'Enter a percentage between 40 and 99.9.';
            }
            return undefined;
          },
        });
        if (!val) return;
        const pct = Number.parseFloat(val.trim());
        await this.runBusyAction(`Setting threshold for #${msg.accountNumber}`, async (binary) => {
          await this.client.setAccountThreshold(binary, msg.accountNumber, pct);
          this.addNotice('success', `Custom switch threshold for ${msg.label} set to ${pct}%.`);
        });
        return;
      }

      case 'unsetAccountThreshold':
        await this.runBusyAction(`Clearing threshold for #${msg.accountNumber}`, async (binary) => {
          await this.client.unsetAccountThreshold(binary, msg.accountNumber);
          this.addNotice('success', `${msg.label} reverted to the global switch threshold.`);
        });
        return;

      case 'setAccountPriority': {
        const val = await this.host.promptInput({
          title: 'Set Account Priority',
          prompt: `Priority number for #${msg.accountNumber} (${msg.label}) — higher numbers are picked first (0 to 1000)`,
          placeHolder: '0 to 1000 (default 0)',
          validateInput: (input) => {
            const n = Number.parseInt(input.trim(), 10);
            if (!Number.isInteger(n) || n < 0 || n > 1000 || String(n) !== input.trim()) {
              return 'Enter an integer between 0 and 1000.';
            }
            return undefined;
          },
        });
        if (!val) return;
        const tier = Number.parseInt(val.trim(), 10);
        await this.runBusyAction(`Setting priority for #${msg.accountNumber}`, async (binary) => {
          await this.client.setAccountPriority(binary, msg.accountNumber, tier);
          this.addNotice('success', `Priority tier for ${msg.label} set to ${tier}.`);
        });
        return;
      }

      case 'unsetAccountPriority':
        await this.runBusyAction(`Clearing priority for #${msg.accountNumber}`, async (binary) => {
          await this.client.unsetAccountPriority(binary, msg.accountNumber);
          this.addNotice('success', `Priority tier for ${msg.label} reset to 0.`);
        });
        return;

      case 'mapWorkspaceToAccount': {
        const folder = this.host.getWorkspaceFolder() ?? (await this.host.promptInput({
          title: 'Pin Folder to This Account',
          prompt: `Folder path that should automatically use #${msg.accountNumber} (${msg.label}) in terminal sessions`,
          placeHolder: 'e.g. F:\\dev\\my-project',
          validateInput: (input) => (input.trim().length === 0 ? 'Folder path cannot be empty.' : undefined),
        }));
        if (!folder) return;
        await this.runBusyAction(`Pinning folder to #${msg.accountNumber}`, async (binary) => {
          await this.client.mapDirectory(binary, msg.accountNumber, folder);
          this.addNotice('success', `Pinned folder to ${msg.label} for session \`run\`.`);
        });
        return;
      }

      case 'unmapWorkspace': {
        const folder = this.host.getWorkspaceFolder();
        if (!folder) {
          this.addNotice('warning', 'Open a workspace folder first to unmap it.');
          this.pushState();
          return;
        }
        const confirmed = await this.host.confirmModal(
          'Unpin current workspace folder?',
          `Removes the folder-to-account mapping for:\n${folder}`,
          'Unpin Folder',
        );
        if (!confirmed) return;
        await this.runBusyAction('Unpinning workspace folder', async (binary) => {
          await this.client.unmapDirectory(binary, folder);
          this.addNotice('success', 'Removed workspace folder mapping.');
        });
        return;
      }

      case 'openDesktopWindow':
        await this.openSession('claude', msg.accountNumber, msg.label, 'desktop-app');
        return;

      case 'loadConfig':
        await this.loadConfig();
        return;

      case 'setConfigDirect':
        await this.runBusyAction(`Updating ${msg.key}`, async (binary) => {
          await this.client.configSet(binary, msg.key, msg.value);
          await this.applyAutoSwitchRule(msg.key);
          this.addNotice('success', `Saved ${msg.key}`);
          await this.loadConfig();
          if (msg.key === 'usage.resetGrants') await this.refresh();
        });
        return;

      case 'unsetConfig': {
        const confirmed = await this.host.confirmModal(
          `Reset "${msg.key}" to default?`,
          `Restores "${msg.key}" back to its default value.`,
          'Reset Setting',
        );
        if (!confirmed) return;
        await this.runBusyAction(`Resetting ${msg.key}`, async (binary) => {
          await this.client.configUnset(binary, msg.key);
          await this.applyAutoSwitchRule(msg.key);
          this.addNotice('success', `Reset ${msg.key} to default.`);
          await this.loadConfig();
          if (msg.key === 'usage.resetGrants') await this.refresh();
        });
        return;
      }

      case 'loadDiagnostics':
        await this.loadDiagnostics();
        return;

      case 'purgeUnclaimed': {
        const entry = this.state.unclaimed.find((u) => u.id === msg.id);
        const confirmed = await this.host.confirmModal(
          'Delete this set-aside sign-in?',
          entry?.needed
            ? `It is the newest sign-in of account #${entry.slot ?? '?'}, and ccswap still tries to put it in place. Without it, that account may need a new sign-in. This cannot be undone.`
            : 'Your saved accounts stay as they are. This cannot be undone.',
          'Delete',
        );
        if (!confirmed) return;
        await this.runBusyAction('Deleting the set-aside sign-in', async (binary) => {
          await this.client.purgeUnclaimed(binary, msg.id);
          this.addNotice('success', 'Deleted the set-aside sign-in.');
          await this.loadDiagnostics();
        });
        return;
      }

      case 'checkAndUpgradeTool':
        await this.checkAndUpgradeTool();
        return;

      case 'selectCliBackend': {
        if (msg.backend === 'auto') {
          this.stopAutoSwitches();
          await this.host.setExecutablePath('');
          this.client.invalidateCache();
          this.state = { ...this.state, config: null, history: null, tokenStats: null };
          this.addNotice('success', 'Switched CLI selection back to Auto-Detect (prefers ccswap).');
          await this.refresh(true);
          return;
        }
        const backend = this.state.availableBackends.find((b) => b.id === msg.backend);
        if (!backend || !backend.installed || !backend.path) {
          this.addNotice('warning', `${msg.backend} is not installed yet. Click Install first.`);
          this.pushState();
          return;
        }
        this.stopAutoSwitches();
        await this.host.setExecutablePath(backend.path);
        this.client.invalidateCache();
        this.state = { ...this.state, config: null, history: null, tokenStats: null };
        this.addNotice('success', `Switched active CLI backend to ${backend.id}.`);
        await this.refresh(true);
        return;
      }

      case 'installCliBackend': {
        const plan = this.client.planBackendInstall(msg.backend);
        if (!plan.canInstall) {
          await this.handleMessage({ type: 'installUv' });
          return;
        }
        const confirmed = await this.host.confirmModal(
          `Install ${msg.backend}?`,
          `Command: ${plan.displayCommand}\n\n${plan.reason}`,
          `Install ${msg.backend}`,
        );
        if (!confirmed) {
          return;
        }
        this.state = { ...this.state, busyAction: `Installing ${msg.backend} via ${plan.packageManager}...` };
        this.pushState();
        try {
          const result = await this.client.executeBackendInstall(plan);
          this.host.log(result.success ? 'info' : 'error', `Install ${msg.backend}: ${result.output}`);
          if (!result.success) {
            const errMsg = result.error ?? `Failed to install ${msg.backend}.`;
            this.addNotice('error', errMsg);
            return;
          }
          const updatedInfo = await this.client.inspectBackends(this.binary);
          const installedEntry = updatedInfo.backends.find((b) => b.id === msg.backend);
          if (msg.backend === 'ccswap') {
            await this.host.setExecutablePath('');
          } else if (installedEntry?.path) {
            await this.host.setExecutablePath(installedEntry.path);
          }
          this.client.invalidateCache();
          this.state = {
            ...this.state,
            config: null,
            history: null,
            tokenStats: null,
            availableBackends: updatedInfo.backends,
            packageManager: updatedInfo.packageManager,
            busyAction: null,
          };
          this.addNotice('success', `Installed and switched to ${msg.backend}.`, { quiet: false });
          await this.refresh(true);
        } finally {
          if (this.state.busyAction) {
            this.state = { ...this.state, busyAction: null };
            this.pushState();
          }
        }
        return;
      }

      case 'installBothBackends': {
        const ccPlan = this.client.planBackendInstall('ccswap');
        const cswapPlan = this.client.planBackendInstall('claude-swap');
        if (!ccPlan.canInstall || !cswapPlan.canInstall) {
          await this.handleMessage({ type: 'installUv' });
          return;
        }
        const confirmed = await this.host.confirmModal(
          'Install both ccswap and claude-swap?',
          `Commands:\n  1. ${ccPlan.displayCommand}\n  2. ${cswapPlan.displayCommand}\n\nBoth share your Claude accounts automatically. ccswap will be set active (multi-provider) and claude-swap powers Claude Desktop windows.`,
          'Install Both',
        );
        if (!confirmed) {
          return;
        }
        this.state = { ...this.state, busyAction: 'Installing ccswap & claude-swap...' };
        this.pushState();
        try {
          const ccRes = await this.client.executeBackendInstall(ccPlan);
          this.host.log(ccRes.success ? 'info' : 'error', `Install ccswap: ${ccRes.output}`);
          if (!ccRes.success) {
            const errMsg = ccRes.error ?? 'Failed to install ccswap.';
            this.addNotice('error', errMsg);
            this.host.showError(errMsg);
            return;
          }
          const cswapRes = await this.client.executeBackendInstall(cswapPlan);
          this.host.log(cswapRes.success ? 'info' : 'error', `Install claude-swap: ${cswapRes.output}`);
          if (!cswapRes.success) {
            this.addNotice(
              'warning',
              `Installed ccswap, but claude-swap failed: ${cswapRes.error ?? 'unknown error'}`,
            );
          } else {
            this.addNotice('success', 'Installed both ccswap and claude-swap!');
          }
          await this.host.setExecutablePath('');
          this.client.invalidateCache();
          this.state = {
            ...this.state,
            config: null,
            history: null,
            tokenStats: null,
            busyAction: null,
          };
          await this.refresh(true);
        } finally {
          if (this.state.busyAction) {
            this.state = { ...this.state, busyAction: null };
            this.pushState();
          }
        }
        return;
      }

      case 'installUv': {
        const isWin = process.platform === 'win32';
        const cmdText = isWin
          ? 'irm https://astral.sh/uv/install.ps1 | iex'
          : 'curl -LsSf https://astral.sh/uv/install.sh | sh';
        const confirmed = await this.host.confirmModal(
          'Install uv (recommended package manager)?',
          `SwapDeck uses uv or pipx to install ccswap and claude-swap cleanly.\n\nCommand:\n${cmdText}\n\nRuns in a VS Code terminal so you can see progress.`,
          'Run in Terminal',
        );
        if (!confirmed) {
          return;
        }
        if (isWin) {
          this.host.runInTerminal('SwapDeck Install uv', 'powershell.exe', [
            '-NoProfile',
            '-Command',
            cmdText,
          ]);
        } else {
          this.host.runInTerminal('SwapDeck Install uv', 'bash', ['-lc', cmdText]);
        }
        this.addNotice('info', 'Installing uv in terminal — click Retry Detection when it finishes.');
        this.pushState();
        return;
      }

      case 'installAiTool': {
        const tools = this.state.aiTools.length > 0 ? this.state.aiTools : this.client.inspectAiTools();
        const tool = tools.find((t) => t.id === msg.tool);
        if (!tool) {
          return;
        }
        const confirmed = await this.host.confirmModal(
          `Install ${tool.name} in terminal?`,
          `Command:\n${tool.installCommand}\n\nRuns in a VS Code terminal so you can see progress.`,
          `Install ${tool.name}`,
        );
        if (!confirmed) {
          return;
        }
        if (process.platform === 'win32') {
          this.host.runInTerminal(`SwapDeck Install ${tool.name}`, 'powershell.exe', [
            '-NoProfile',
            '-Command',
            tool.installCommand,
          ]);
        } else {
          this.host.runInTerminal(`SwapDeck Install ${tool.name}`, 'bash', [
            '-lc',
            tool.installCommand,
          ]);
        }
        this.addNotice(
          'info',
          `Installing ${tool.name} in terminal — click Retry Detection when it finishes.`,
        );
        this.pushState();
        return;
      }

      case 'openFullPanel':
        this.host.openFullPanel();
        return;

      case 'openSetupGuide':
        this.host.openSetupGuide();
        return;

      case 'setEnabledProviders':
      case 'finishOnboarding':
        if (msg.providers !== undefined) {
          const ids = enabledProviders(msg.providers);
          if (!Array.isArray(msg.providers) || !msg.providers.some((id) => PROVIDER_IDS.includes(id))) {
            this.host.showWarning('Select at least one provider.');
            this.pushState();
            return;
          }
          try {
            if (ids.join() !== this.host.getConfig().enabledProviders?.join()) {
              await this.host.setEnabledProviders(ids);
            }
          } catch (err) {
            this.host.showError(`Could not save SwapDeck providers: ${String(err)}`);
            this.pushState();
            return;
          }
          this.applyProviders(ids);
          this.updateStatusBar();
          this.pushState();
          if (ids.includes('claude') && !this.state.config && !this.state.busyAction && !this.state.loading) {
            await this.loadConfig();
          }
        }
        if (msg.type === 'setEnabledProviders') return;
        this.host.closeSetupGuide();
        this.host.openFullPanel();
        await this.refresh(false);
        return;

      case 'exportSessions':
        await this.exportSessionsFlow({
          provider: msg.provider,
          accountNumber: msg.accountNumber,
          label: msg.label,
        });
        return;

      case 'importSessions':
        await this.importSessionsFlow();
        return;

      case 'sendToWsl':
        await this.sendToWslFlow({
          provider: msg.provider,
          accountNumber: msg.accountNumber,
          label: msg.label,
        });
        return;

      case 'connectDevice':
        if (!this.devicesSupported) return;
        this.state = { ...this.state, activeTab: 'system' };
        await this.devices.beginPairing();
        return;

      case 'cancelConnect':
        this.devices.cancelPairing();
        return;

      case 'connectTo':
        await this.devices.pairWith(msg.id);
        return;

      case 'connectByAddress': {
        const address = await this.host.promptInput({
          title: 'Connect by Address',
          prompt: 'Type an address shown in SwapDeck on the other device.',
          placeHolder: '192.168.1.20',
        });
        if (address) await this.devices.pairWithAddress(address);
        return;
      }

      case 'confirmDevice':
        this.devices.confirmPairing(msg.same === true);
        return;

      case 'removeDevice': {
        const peer = this.state.devices?.peers.find((p) => p.id === msg.id);
        if (!peer) return;
        const confirmed = await this.host.confirmModal(
          `Disconnect ${peer.name}?`,
          'The accounts stay on both devices, but new sign-ins are no longer sent between them. An account you use on both is signed out on one of them later. Press Re-authenticate there to give it its own sign-in.',
          'Disconnect',
        );
        if (confirmed) await this.devices.removePeer(msg.id);
        return;
      }

      case 'shareAccount':
        this.devices.setShared(msg.key, msg.shared === true);
        return;

      case 'newsSeen':
        await this.markNewsSeen();
        return;

      case 'setLiveLimits':
        this.setLiveLimits(msg.on === true);
        return;

      case 'openSettings':
        this.host.openSettings();
        return;

      case 'openOutput':
        this.host.openOutput();
        return;
    }
  }

  private async resolveTransferScope(scope?: {
    provider?: string;
    accountNumber?: number;
    label?: string;
  }): Promise<{ provider?: string; accountNumber?: number; label?: string } | null> {
    if (scope?.provider) {
      return scope;
    }
    const activeProvider = this.state.snapshot?.providers.find(
      (p) => p.id === this.state.selectedProvider,
    );
    const activeLabel = activeProvider?.label ?? this.state.selectedProvider;
    const items: QuickPickOption[] = [
      {
        label: '$(layers) All Saved Accounts',
        description: 'Every signed-in account',
        detail: 'Includes all your saved Claude Code, Codex, and Antigravity accounts.',
        value: 'all',
      },
    ];
    if (
      this.state.selectedProvider === 'claude' ||
      this.state.selectedProvider === 'codex' ||
      this.state.selectedProvider === 'agy'
    ) {
      items.push({
        label: `$(account) Only ${activeLabel} Accounts`,
        description: 'Current tab only',
        detail: `Includes all saved ${activeLabel} accounts.`,
        value: 'current',
      });
    }
    const sourceProviders =
      this.allProviders.length > 0 ? this.allProviders : (this.state.snapshot?.providers ?? []);
    const singleAccountItems: QuickPickOption[] = [];
    for (const p of sourceProviders) {
      if (p.id !== 'claude' && p.id !== 'codex' && p.id !== 'agy') continue;
      for (const acc of p.accounts) {
        const accLabel = acc.alias || acc.email;
        singleAccountItems.push({
          label: `[${p.label || p.id}] #${acc.number} ${accLabel}`,
          description: acc.active ? 'active' : acc.standby ? 'standby' : undefined,
          detail: acc.email,
          value: JSON.stringify({ provider: p.id, accountNumber: acc.number, label: accLabel }),
        });
      }
    }
    if (singleAccountItems.length > 0) {
      items.push({
        label: '$(person) Pick One Account…',
        description: `${singleAccountItems.length} saved`,
        detail: 'Choose a single account (great for putting different accounts in different WSLs).',
        value: 'single',
      });
    }
    const picked = await this.host.pickQuickItem(
      items,
      'Choose all accounts, one AI tool, or a single account',
      'Which Accounts Do You Want to Transfer?',
    );
    if (!picked) {
      return null;
    }
    if (picked === 'current') {
      return { provider: this.state.selectedProvider };
    }
    if (picked === 'single') {
      const chosenRaw = await this.host.pickQuickItem(
        singleAccountItems,
        'Choose which account to transfer',
        'Pick One Account to Transfer',
      );
      if (!chosenRaw) {
        return null;
      }
      return JSON.parse(chosenRaw) as { provider: string; accountNumber: number; label: string };
    }
    return {};
  }

  private formatTransferSummaryLines(bundle: SessionBundle): string[] {
    const summary = summarizeSessionBundle(bundle);
    const lines: string[] = [];
    if (summary.claude.count > 0) {
      lines.push(`Claude Code (${summary.claude.count}): ${summary.claude.emails.join(', ')}`);
    }
    if (summary.codex.count > 0) {
      lines.push(`Codex (${summary.codex.count}): ${summary.codex.emails.join(', ')}`);
    }
    if (summary.agy.count > 0) {
      lines.push(`Antigravity (${summary.agy.count}): ${summary.agy.emails.join(', ')}`);
    }
    return lines;
  }

  private async buildSessionBundleForScope(
    binary: DetectedBinary | null,
    scope: { provider?: string; accountNumber?: number; label?: string },
  ): Promise<{ bundle: SessionBundle; warnings: string[] }> {
    const warnings: string[] = [];
    const includeClaude = !scope.provider || scope.provider === 'claude';
    const includeCodex = !scope.provider || scope.provider === 'codex';
    const includeAgy = !scope.provider || scope.provider === 'agy';
    const providers: SessionBundle['providers'] = {};

    if (includeClaude) {
      if (!binary) {
        if (scope.provider === 'claude') {
          throw new Error('ccswap / claude-swap CLI is required to export Claude Code accounts.');
        }
        warnings.push('Claude CLI not found — skipped Claude Code accounts.');
      } else if (this.state.compatibility && !this.state.compatibility.capabilities.exportImport) {
        if (scope.provider === 'claude') {
          throw new Error('Installed CLI does not support `export` / `import`. Upgrade ccswap first.');
        }
        warnings.push('Installed CLI does not advertise `export` — skipped Claude Code accounts.');
      } else {
        try {
          const exported = await this.client.exportClaudeAccounts(
            binary,
            scope.provider === 'claude' && scope.accountNumber !== undefined
              ? { account: scope.accountNumber }
              : {},
          );
          providers.claude = exported as ClaudeExportEnvelope;
        } catch (err) {
          const msg = redactSecrets(err instanceof Error ? err.message : String(err));
          if (scope.provider === 'claude' || !/no accounts to export|no exportable accounts/i.test(msg)) {
            throw err;
          }
        }
      }
    }

    if (includeCodex) {
      const codex = exportCodexAccounts({
        ...this.storeEnv,
        accountNumber: scope.provider === 'codex' ? scope.accountNumber : undefined,
      });
      if (codex) {
        providers.codex = codex;
      }
    }

    if (includeAgy) {
      const agy = exportAgyAccounts({
        ...this.storeEnv,
        accountNumber: scope.provider === 'agy' ? scope.accountNumber : undefined,
      });
      if (agy) {
        providers.agy = agy;
      }
    }

    const bundle: SessionBundle = {
      format: 'swapdeck-session-bundle',
      version: 1,
      exportedAt: new Date().toISOString(),
      exportedFrom: platformTag(this.platform),
      swapdeckVersion: this.state.extensionVersion || undefined,
      providers,
    };

    if (summarizeSessionBundle(bundle).totalAccounts === 0) {
      throw new Error('No exportable sessions found for the selected scope.');
    }

    return { bundle, warnings };
  }

  private async removeTransferredSlots(
    binary: DetectedBinary,
    bundle: SessionBundle,
    onStep?: (message: string) => void,
  ): Promise<{ removed: number; warnings: string[] }> {
    let removed = 0;
    const warnings: string[] = [];
    const sourceProviders =
      this.allProviders.length > 0 ? this.allProviders : (this.state.snapshot?.providers ?? []);

    const movedClaude = bundle.providers.claude?.accounts ?? [];
    const movedCodex = bundle.providers.codex?.accounts ?? [];
    const movedAgy = bundle.providers.agy?.accounts ?? [];

    const claudeNums = new Set(movedClaude.map((a) => a.number));
    const codexNums = new Set(movedCodex.map((a) => a.number));

    const claudeProv = sourceProviders.find((p) => p.id === 'claude');
    const codexProv = sourceProviders.find((p) => p.id === 'codex');

    // Accounts still in use here after a failed switch; deleting them would lose the login.
    const stillActive = new Set<string>();

    const claudeRemaining = (claudeProv?.accounts ?? []).filter((a) => !claudeNums.has(a.number));
    const codexRemaining = (codexProv?.accounts ?? []).filter((a) => !codexNums.has(a.number));

    // Rotate active live login away from moved accounts BEFORE deleting backup slots.
    if (
      movedClaude.length > 0 &&
      claudeRemaining.length > 0 &&
      claudeProv?.accounts.some((a) => a.active && claudeNums.has(a.number))
    ) {
      const next = claudeRemaining.find((a) => !a.disabled) ?? claudeRemaining[0];
      onStep?.('Switching active Claude account before removal...');
      try {
        const res = await this.client.switchAccount(binary, 'claude', { accountNumber: next.number });
        if (!res.switched && res.reason !== 'already-active') {
          throw new Error(res.reason ?? 'the CLI did not switch.');
        }
      } catch (err) {
        for (const a of claudeProv.accounts) if (a.active && claudeNums.has(a.number)) stillActive.add(`claude:${a.number}`);
        warnings.push(
          `Could not rotate active Claude account away before removal: ${redactSecrets(err instanceof Error ? err.message : String(err))}`,
        );
      }
    }
    if (
      movedCodex.length > 0 &&
      codexRemaining.length > 0 &&
      codexProv?.accounts.some((a) => a.active && codexNums.has(a.number))
    ) {
      const next = codexRemaining.find((a) => !a.disabled) ?? codexRemaining[0];
      onStep?.('Switching active Codex account before removal...');
      try {
        const res = await this.client.switchAccount(binary, 'codex', { accountNumber: next.number });
        if (!res.switched && res.reason !== 'already-active') {
          throw new Error(res.reason ?? 'the CLI did not switch.');
        }
      } catch (err) {
        for (const a of codexProv.accounts) if (a.active && codexNums.has(a.number)) stillActive.add(`codex:${a.number}`);
        warnings.push(
          `Could not rotate active Codex account away before removal: ${redactSecrets(err instanceof Error ? err.message : String(err))}`,
        );
      }
    }

    const tasks: Array<{ provider: string; accountNumber: number; label: string }> = [];
    for (const acc of movedClaude) {
      tasks.push({ provider: 'claude', accountNumber: acc.number, label: acc.alias || acc.email });
    }
    for (const acc of movedCodex) {
      tasks.push({ provider: 'codex', accountNumber: acc.number, label: acc.alias || acc.email });
    }
    for (const acc of movedAgy) {
      tasks.push({ provider: 'agy', accountNumber: acc.number, label: acc.email });
    }

    for (let i = 0; i < tasks.length; i += 1) {
      const t = tasks[i];
      if (stillActive.has(`${t.provider}:${t.accountNumber}`)) {
        warnings.push(`Kept ${t.provider} #${t.accountNumber} (${t.label}) here because it is still active.`);
        continue;
      }
      onStep?.(`Removing account ${i + 1} of ${tasks.length} (${t.label})...`);
      try {
        await this.client.removeAccount(binary, t.provider, t.accountNumber);
        removed += 1;
      } catch (err) {
        const msg = redactSecrets(err instanceof Error ? err.message : String(err));
        warnings.push(`Could not remove ${t.provider} #${t.accountNumber} (${t.label}): ${msg}`);
      }
    }

    // If no accounts remain for a provider on this machine, also clear its live login file
    // so open clients don't keep refreshing single-use tokens in the background.
    if (movedClaude.length > 0 && claudeRemaining.length === 0) {
      onStep?.('Clearing saved Claude login from this PC...');
      try {
        clearLiveClaudeCredentialsIfMoved(
          movedClaude,
          this.storeEnv,
        );
      } catch (err) {
        warnings.push(
          `Could not clear live Claude credentials: ${redactSecrets(err instanceof Error ? err.message : String(err))}`,
        );
      }
    }
    if (movedCodex.length > 0 && codexRemaining.length === 0) {
      onStep?.('Clearing saved Codex login from this PC...');
      try {
        clearLiveCodexAuthIfMoved(
          movedCodex,
          this.storeEnv,
        );
      } catch (err) {
        warnings.push(
          `Could not clear live Codex auth.json: ${redactSecrets(err instanceof Error ? err.message : String(err))}`,
        );
      }
    }

    return { removed, warnings };
  }

  async exportSessionsFlow(scope?: {
    provider?: string;
    accountNumber?: number;
    label?: string;
  }): Promise<void> {
    let resumeAutoSwitch = (): void => {};
    this.interactiveFlowDepth += 1;
    try {
      const resolvedScope = await this.resolveTransferScope(scope);
      if (!resolvedScope) {
        return;
      }

      const mode = await this.host.pickQuickItem(
        [
          {
            label: '$(arrow-right) Move to Another Machine (Recommended)',
            description: 'Removes from this PC after saving',
            detail: 'Best choice: only the new machine uses this login, so it will not expire or ask you to sign in again.',
            value: 'move',
          },
          {
            label: '$(copy) Keep a Copy on Both Machines',
            description: 'Stays on this PC too',
            detail: 'Both machines share one sign-in, and one is signed out when the other renews it. To prevent that, connect them in System → Your Devices (Claude), or press Re-authenticate on one of them.',
            value: 'copy',
          },
        ],
        'Choose "Move" so your login stays working without asking you to sign in again',
        'Step 1 of 3 — Move or Keep a Copy?',
      );
      if (!mode) {
        return;
      }

      const format = await this.host.pickQuickItem(
        [
          {
            label: '$(lock) Yes — Lock File with a New Password (Recommended)',
            description: '.swapdeck password-protected file',
            detail: 'You make up a new password right now, and enter that same password when loading the file on the other machine.',
            value: 'encrypted',
          },
          {
            label: '$(unlock) No Password — Plain JSON File',
            description: '.json unencrypted file',
            detail: 'Saves without a password. Keep this file private — anyone with it can use your accounts.',
            value: 'plain',
          },
        ],
        'Choose whether to protect the file with a new password',
        'Step 2 of 3 — Lock the File with a Password?',
      );
      if (!format) {
        return;
      }

      let passphrase = '';
      if (format === 'encrypted') {
        const pw = await this.host.promptInput({
          title: 'Step 3 of 3 — Create a New Password for This File',
          prompt: 'Make up a new password to lock this file (NOT your Claude, OpenAI, or Windows password). Remember it — you will type it again when loading this file.',
          placeHolder: 'Type any new password you want (at least 6 characters)...',
          password: true,
          validateInput: (val) => (val.length < 6 ? 'Password must be at least 6 characters.' : undefined),
        });
        if (!pw) {
          return;
        }
        const confirmPw = await this.host.promptInput({
          title: 'Repeat Your New File Password',
          prompt: 'Type that new password one more time so there are no typos.',
          placeHolder: 'Type the same new password again...',
          password: true,
          validateInput: (val) => (val !== pw ? 'Passwords do not match.' : undefined),
        });
        if (!confirmPw) {
          return;
        }
        passphrase = pw;
      }

      const defaultName =
        format === 'encrypted' ? 'swapdeck-sessions.swapdeck' : 'swapdeck-sessions.json';
      const savePath = await this.host.pickSaveFile({
        title: 'Choose Where to Save Your Accounts File',
        defaultFileName: defaultName,
        filters:
          format === 'encrypted'
            ? { 'Password-Locked Accounts File': ['swapdeck'], 'All Files': ['*'] }
            : { 'JSON Accounts File': ['json'], 'All Files': ['*'] },
      });
      if (!savePath) {
        return;
      }

      const binary = this.ensureBinary();
      resumeAutoSwitch = await this.pauseAutoSwitch();
      let exportedBundle: SessionBundle | null = null;
      let exportWarnings: string[] = [];

      try {
        await this.runWithProgress(
          'SwapDeck — Saving Accounts',
          'Reading signed-in accounts...',
          async (step) => {
            const built = await this.buildSessionBundleForScope(binary, resolvedScope);
            exportedBundle = built.bundle;
            exportWarnings = built.warnings;

            step(
              format === 'encrypted'
                ? 'Locking file with password...'
                : 'Saving accounts file...',
            );
            // Yield so the UI renders the spinner before synchronous scrypt encryption runs.
            await Promise.resolve();

            let fileContent: string;
            if (format === 'encrypted') {
              const encrypted = encryptSessionBundle(exportedBundle, passphrase);
              fileContent = `${JSON.stringify(encrypted, null, 2)}\n`;
            } else {
              const hasCodex = Boolean(exportedBundle.providers.codex);
              const hasAgy = Boolean(exportedBundle.providers.agy);
              const claudeOnly = Boolean(exportedBundle.providers.claude) && !hasCodex && !hasAgy;
              // Write native ccswap envelope for plain Claude-only exports so headless `ccswap import` works directly.
              const payloadToWrite = claudeOnly ? exportedBundle.providers.claude : exportedBundle;
              fileContent = `${JSON.stringify(payloadToWrite, null, 2)}\n`;
            }

            atomicWritePrivateFile(savePath, fileContent, this.platform);

            step('Verifying saved file...');
            await Promise.resolve();
            const readBack: unknown = JSON.parse(readFileSync(savePath, 'utf8'));
            if (format === 'encrypted') {
              if (!isEncryptedBundleObject(readBack)) {
                throw new Error('Verification failed: saved file is not a valid encrypted bundle.');
              }
              decryptSessionBundle(readBack, passphrase);
            } else {
              normalizeImportedBundle(readBack);
            }
          },
        );
      } catch (err) {
        const message = redactSecrets(err instanceof Error ? err.message : String(err));
        this.host.log('error', `Session export failed: ${message}`);
        this.addNotice('error', `Export failed: ${message}`);
        this.pushState();
        return;
      }

      if (!exportedBundle) {
        return;
      }
      const bundleToMove: SessionBundle = exportedBundle;
      const summary = summarizeSessionBundle(bundleToMove);
      const summaryLines = this.formatTransferSummaryLines(bundleToMove);
      let movedRemoved = 0;

      if (mode === 'move' && binary) {
        const removeConfirmed = await this.host.confirmModal(
          'File saved! Remove these accounts from this PC now?',
          [
            'Your file is saved and verified at:',
            savePath,
            '',
            ...summaryLines,
            '',
            'Click "Remove from This PC" to finish moving them so this PC does not log out your other machine.',
            '(Click Cancel if you want to keep them here too — your file is already saved.)',
          ].join('\n'),
          'Remove from This PC',
        );
        if (removeConfirmed) {
          await this.runWithProgress(
            'SwapDeck — Moving Accounts',
            'Removing moved accounts from this PC...',
            async (step) => {
              const rm = await this.removeTransferredSlots(binary, bundleToMove, step);
              movedRemoved = rm.removed;
              exportWarnings.push(...rm.warnings);
              step('Refreshing account list...');
              await this.refresh(true);
            },
          );
        }
      }

      const modeNote =
        mode === 'move'
          ? movedRemoved > 0
            ? ` Removed ${movedRemoved} account(s) from this PC — ready to load on your other machine.`
            : ' Also kept on this PC.'
          : ' Also kept on this PC.';
      const warnSuffix = exportWarnings.length > 0 ? ` (${exportWarnings.join(' ')})` : '';
      this.addNotice(
        exportWarnings.length > 0 ? 'warning' : 'success',
        `Saved ${summary.totalAccounts} account(s) to ${savePath}.${modeNote}${warnSuffix}`,
        { quiet: false },
      );
      this.pushState();
    } finally {
      this.interactiveFlowDepth -= 1;
      resumeAutoSwitch();
    }
  }

  async importSessionsFlow(): Promise<void> {
    let resumeAutoSwitch = (): void => {};
    this.interactiveFlowDepth += 1;
    try {
      const filePath = await this.host.pickOpenFile({
        title: 'Select Your Saved Accounts File (.swapdeck or .json)',
        filters: {
          'SwapDeck Accounts Files': ['swapdeck', 'json'],
          'All Files': ['*'],
        },
      });
      if (!filePath) {
        return;
      }

      let bundle: SessionBundle;
      try {
        const rawText = readFileSync(filePath, 'utf8');
        const parsed: unknown = JSON.parse(rawText);
        if (isEncryptedBundleObject(parsed)) {
          const pw = await this.host.promptInput({
            title: 'Unlock Saved Accounts File',
            prompt: 'Enter the file password you chose when you saved this .swapdeck file.',
            placeHolder: 'Type the password you created when saving this file...',
            password: true,
          });
          if (!pw) {
            return;
          }
          bundle = await this.runWithProgress(
            'SwapDeck — Unlocking File',
            'Unlocking password-protected file...',
            async () => {
              await Promise.resolve();
              return decryptSessionBundle(parsed, pw);
            },
          );
        } else {
          bundle = normalizeImportedBundle(parsed);
        }
      } catch (err) {
        const message = redactSecrets(err instanceof Error ? err.message : String(err));
        this.addNotice('error', `Could not open accounts file: ${message}`);
        this.pushState();
        return;
      }

      const summary = summarizeSessionBundle(bundle);
      if (summary.totalAccounts === 0) {
        this.addNotice('warning', 'This file has no accounts to load.');
        this.pushState();
        return;
      }

      const importMode = await this.host.pickQuickItem(
        [
          {
            label: '$(cloud-download) Load All & Make Ready to Use (Recommended)',
            description: 'Updates existing accounts & signs you in',
            detail: 'Adds new accounts, updates matching ones with the newer login, and activates them right away.',
            value: 'overwrite',
          },
          {
            label: '$(add) Only Add Missing Accounts',
            description: 'Skips accounts already here',
            detail: 'Leaves your current accounts untouched and only adds accounts you do not have here yet.',
            value: 'skip',
          },
        ],
        'Choose what to do if an account is already on this machine',
        'How Should SwapDeck Load These Accounts?',
      );
      if (!importMode) {
        return;
      }

      const force = importMode === 'overwrite';
      const activate = importMode === 'overwrite';
      const confirmed = await this.host.confirmModal(
        `Load ${summary.totalAccounts} account(s) into SwapDeck?`,
        [
          `Saved from: ${bundle.exportedFrom} (${bundle.exportedAt})`,
          '',
          ...this.formatTransferSummaryLines(bundle),
          '',
          force
            ? 'Any matching accounts will be updated with the newer login and signed in right away.'
            : 'Accounts already on this machine will be skipped; only new accounts will be added.',
          ...(bundle.providers.claude || bundle.providers.codex
            ? ['', 'If another machine still uses the sign-ins in this file, one of the two is signed out later. To prevent that, connect the machines in System → Your Devices (Claude), or press Re-authenticate on this one after loading. Accounts you signed in to separately on each machine are not affected.']
            : []),
        ].join('\n'),
        'Load Accounts',
      );
      if (!confirmed) {
        return;
      }

      const binary = this.ensureBinary();
      resumeAutoSwitch = await this.pauseAutoSwitch();
      const parts: string[] = [];
      const warnings: string[] = [];

      try {
        await this.runWithProgress(
          'SwapDeck — Loading Accounts',
          'Loading accounts...',
          async (step) => {
            if (bundle.providers.claude) {
              if (!binary) {
                throw new Error('Install ccswap or claude-swap first to import Claude Code accounts.');
              }
              if (this.state.compatibility && !this.state.compatibility.capabilities.exportImport) {
                throw new Error('Installed CLI does not support `import`. Upgrade ccswap first.');
              }
              step('Loading Claude Code accounts...');
              const { envelope, kept } = dropStaleClaudeAccounts(bundle.providers.claude, this.storeEnv);
              if (envelope.accounts.length > 0) {
                await this.client.importClaudeAccounts(binary, envelope, { force });
              }
              for (const email of kept) {
                warnings.push(`Kept the newer Claude sign-in already here for ${email}.`);
              }
              const claudeAccounts = bundle.providers.claude.accounts;
              const target =
                claudeAccounts.find((a) => a.number === bundle.providers.claude?.activeAccountNumber) ??
                claudeAccounts[0];
              let activatedSlot: number | null = null;
              if (target) {
                step('Activating Claude Code login...');
                try {
                  const supportsProviderFlag =
                    !binary.isLegacyBinary &&
                    Boolean(
                      this.state.compatibility?.capabilities.codex ||
                        this.state.compatibility?.capabilities.agy,
                    );
                  const listSnap = await this.client.list(
                    binary,
                    supportsProviderFlag ? { provider: 'claude' } : {},
                  );
                  const claudeProv = listSnap.providers.find((p) => p.id === 'claude');
                  const targetEmail = target.email.toLowerCase();
                  const targetOrgName = (target.organizationName ?? '').trim().toLowerCase();
                  const match =
                    (targetOrgName
                      ? claudeProv?.accounts.find(
                          (a) =>
                            a.email.toLowerCase() === targetEmail &&
                            (a.organizationName ?? '').trim().toLowerCase() === targetOrgName,
                        )
                      : undefined) ??
                    claudeProv?.accounts.find((a) => a.email.toLowerCase() === targetEmail);
                  const noActive = !claudeProv?.accounts.some((a) => a.active);
                  if (match && (activate || noActive)) {
                    if (match.active) {
                      // Reload the live login from the slot, unless the live one was newer.
                      if (activate && !kept.includes(target.email)) {
                        await this.client.forceSwitchAccount(binary, 'claude', match.number);
                      }
                    } else {
                      if (noActive) {
                        // An unsaved login may be in use here. Save it before replacing it.
                        try {
                          await this.client.addCurrentAccount(binary, 'claude');
                        } catch {
                          // Nobody is signed in.
                        }
                      }
                      // A forced switch would drop the outgoing account's newest token.
                      await this.client.switchAccount(binary, 'claude', { accountNumber: match.number });
                    }
                    activatedSlot = match.number;
                  }
                } catch {
                  warnings.push('Claude imported, but auto-activation could not finish.');
                }
              }
              ensureClaudeOnboardingComplete(this.storeEnv);
              parts.push(
                `Claude: ${claudeAccounts.length} processed${activatedSlot !== null ? ` (activated #${activatedSlot})` : ''}`,
              );
            }

            if (bundle.providers.codex) {
              step('Loading Codex accounts...');
              const res = importCodexAccounts(bundle.providers.codex, {
                ...this.storeEnv,
                force,
                activate,
              });
              warnings.push(...res.warnings);
              parts.push(
                `Codex: ${res.imported} imported, ${res.overwritten} overwritten, ${res.skipped} skipped${res.activatedSlot !== null ? ` (activated #${res.activatedSlot})` : ''}`,
              );
            }

            if (bundle.providers.agy) {
              step('Loading Antigravity accounts...');
              const res = importAgyAccounts(bundle.providers.agy, {
                ...this.storeEnv,
                force,
              });
              parts.push(
                `Antigravity: ${res.imported} imported, ${res.overwritten} overwritten, ${res.skipped} skipped`,
              );
            }

            step('Refreshing accounts & usage limits...');
            await this.refresh(true);
          },
        );
      } catch (err) {
        const message = redactSecrets(err instanceof Error ? err.message : String(err));
        this.host.log('error', `Session import failed: ${message}`);
        this.addNotice('error', `Import failed: ${message}`);
        this.pushState();
        return;
      }

      const warnText = warnings.length > 0 ? ` — ${warnings.join(' ')}` : '';
      this.addNotice(
        warnings.length > 0 ? 'warning' : 'success',
        `Loaded accounts (${parts.join(' · ')}) — ready to use!${warnText}`,
        { quiet: false },
      );
      this.pushState();
    } finally {
      this.interactiveFlowDepth -= 1;
      resumeAutoSwitch();
    }
  }

  async sendToWslFlow(scope?: {
    provider?: string;
    accountNumber?: number;
    label?: string;
  }): Promise<void> {
    if (this.platform !== 'win32') {
      this.host.showWarning('Direct WSL transfer is only available on Windows.');
      return;
    }
    let resumeAutoSwitch = (): void => {};

    this.interactiveFlowDepth += 1;
    try {
      const distros = await this.listWslDistrosFn();
      if (distros.length === 0) {
        this.host.showWarning('No WSL distributions found.');
        return;
      }

      const targetDistro = await this.host.pickQuickItem(
        distros.map((d) => ({ label: `$(terminal-linux) ${d}`, value: d })),
        'Pick which WSL distribution should receive your accounts',
        'Step 1 — Choose a WSL Linux Setup',
      );
      if (!targetDistro) {
        return;
      }

      const resolvedScope = await this.resolveTransferScope(scope);
      if (!resolvedScope) {
        return;
      }

      const mode = await this.host.pickQuickItem(
        [
          {
            label: `$(arrow-right) Move to "${targetDistro}" (Recommended)`,
            description: `Removes from Windows after "${targetDistro}" receives them`,
            detail: 'Best choice: stops Windows from refreshing the same login in the background and logging out WSL.',
            value: 'move',
          },
          {
            label: `$(copy) Copy to "${targetDistro}" (Keep on Windows Too)`,
            description: 'Stays on Windows as well',
            detail: 'Windows and WSL share one sign-in, and one is signed out when the other renews it. To prevent that, connect them in System → Your Devices (Claude), or press Re-authenticate on one of them.',
            value: 'copy',
          },
        ],
        'Choose "Move" so Windows and WSL do not log each other out',
        `Move to "${targetDistro}" or Keep a Copy on Windows?`,
      );
      if (!mode) {
        return;
      }

      const binary = this.ensureBinary();
      resumeAutoSwitch = await this.pauseAutoSwitch();
      let built: { bundle: SessionBundle; warnings: string[] };
      try {
        built = await this.runWithProgress(
          'SwapDeck — Preparing Accounts',
          'Reading signed-in accounts...',
          async () => this.buildSessionBundleForScope(binary, resolvedScope),
        );
      } catch (err) {
        const message = redactSecrets(err instanceof Error ? err.message : String(err));
        this.addNotice('error', `Could not prepare accounts for WSL: ${message}`);
        this.pushState();
        return;
      }

      const confirmed = await this.host.confirmModal(
        `${mode === 'move' ? 'Move' : 'Copy'} ${summarizeSessionBundle(built.bundle).totalAccounts} account(s) to WSL "${targetDistro}"?`,
        [
          ...this.formatTransferSummaryLines(built.bundle),
          '',
          mode === 'move'
            ? `SwapDeck signs these accounts in inside "${targetDistro}" first, and only removes them from Windows after WSL confirms it worked.`
            : `SwapDeck signs these accounts in inside "${targetDistro}". They will also stay on Windows.`,
        ].join('\n'),
        mode === 'move' ? 'Move to WSL' : 'Copy to WSL',
      );
      if (!confirmed) {
        return;
      }

      let wslRes: WslImportResult | null = null;
      const warnings = [...built.warnings];
      let movedRemoved = 0;
      try {
        await this.runWithProgress(
          `SwapDeck — Sending to ${targetDistro}`,
          `Signing in accounts inside WSL "${targetDistro}"...`,
          async (step) => {
            wslRes = await this.importBundleToWslFn(targetDistro, built.bundle, {
              force: true,
              activate: true,
            });
            warnings.push(...wslRes.warnings);

            if (mode === 'move' && binary && wslRes.ok) {
              const rm = await this.removeTransferredSlots(binary, built.bundle, step);
              movedRemoved = rm.removed;
              warnings.push(...rm.warnings);
              if (movedRemoved > 0) {
                step('Refreshing Windows accounts...');
                await this.refresh(true);
              }
            }
          },
        );
      } catch (err) {
        const message = redactSecrets(err instanceof Error ? err.message : String(err));
        this.host.log('error', `WSL transfer failed: ${message}`);
        this.addNotice('error', `WSL transfer to "${targetDistro}" failed: ${message}`);
        this.pushState();
        return;
      }

      if (!wslRes) {
        return;
      }
      const finalWsl: WslImportResult = wslRes;
      const parts: string[] = [];
      if (finalWsl.claude) {
        parts.push(
          `Claude: ${finalWsl.claude.imported} imported, ${finalWsl.claude.overwritten} overwritten${finalWsl.claude.activatedSlot !== null ? ` (activated #${finalWsl.claude.activatedSlot})` : ''}`,
        );
      }
      if (finalWsl.codex) {
        parts.push(
          `Codex: ${finalWsl.codex.imported} imported, ${finalWsl.codex.overwritten} overwritten${finalWsl.codex.activatedSlot !== null ? ` (activated #${finalWsl.codex.activatedSlot})` : ''}`,
        );
      }
      if (finalWsl.agy) {
        parts.push(
          `Antigravity: ${finalWsl.agy.imported} imported, ${finalWsl.agy.overwritten} overwritten`,
        );
      }
      const moveNote =
        mode === 'move' && movedRemoved > 0 ? ` Removed ${movedRemoved} account(s) from Windows.` : '';
      const warnSuffix = warnings.length > 0 ? ` — ${warnings.join(' ')}` : '';
      this.addNotice(
        warnings.length > 0 ? 'warning' : 'success',
        `Sent to WSL "${targetDistro}" (${parts.join(' · ')}).${moveNote}${warnSuffix}`,
        { quiet: false },
      );
      this.pushState();
    } finally {
      this.interactiveFlowDepth -= 1;
      resumeAutoSwitch();
    }
  }
}
