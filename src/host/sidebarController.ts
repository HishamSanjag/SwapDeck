import { isForeignOsPath } from '../core/binaryDiscovery.ts';
import { computeAutoSwitchQueue } from '../core/autoOrder.ts';
import type { CcswapClient } from '../core/ccswapClient.ts';
import type { CliProcessHandle } from '../core/cliRunner.ts';
import { buildLoginArgs, buildRcArgs, buildReloginArgs, buildRunSessionArgs } from '../core/commands.ts';
import {
  detectAgyDesktop,
  detectClaudeDesktop,
  detectCodexDesktop,
  getDesktopProfileDir,
  isDesktopProfileEmpty,
  launchAgyAppDirect,
  launchClaudeDesktopDirect,
  launchCodexDesktopDirect,
  listInstalledApps,
} from '../core/desktopLauncher.ts';
import { redactSecrets } from '../core/redactor.ts';
import type {
  AutoSwitchLiveState,
  AvailableSessionLaunchers,
  DesktopAppProvider,
  DetectedBinary,
  SessionLaunchTarget,
  SidebarNotice,
  SidebarState,
  SidebarTab,
  SortOrder,
  StatusBarSummary,
  WebviewToHostMessage,
} from '../core/types.ts';
import type { HostAdapter, QuickPickOption } from './hostAdapter.ts';

const MAX_NOTICES = 10;
const PROVIDER_IDS = ['claude', 'codex', 'agy', 'opencode-ultra'];

function enabledProviders(value: unknown): string[] {
  const ids = PROVIDER_IDS.filter((id) => Array.isArray(value) && value.includes(id));
  return ids.length ? ids : ['claude', 'codex'];
}

const IDLE_AUTO_SWITCH: AutoSwitchLiveState = {
  running: false,
  provider: null,
  startedAt: null,
  lastEvent: null,
  lastMessage: null,
  pid: null,
};

export interface SidebarControllerOptions {
  detectDesktop?: typeof detectClaudeDesktop;
  detectCodexDesktop?: typeof detectCodexDesktop;
  detectAgyDesktop?: typeof detectAgyDesktop;
  launchDesktop?: typeof launchClaudeDesktopDirect;
  launchCodexDesktop?: typeof launchCodexDesktopDirect;
  launchAgyApp?: typeof launchAgyAppDirect;
  listApps?: typeof listInstalledApps;
}

export class SidebarController {
  private readonly client: CcswapClient;
  private readonly host: HostAdapter;
  private readonly detectDesktopFn: typeof detectClaudeDesktop;
  private readonly detectCodexDesktopFn: typeof detectCodexDesktop;
  private readonly detectAgyDesktopFn: typeof detectAgyDesktop;
  private readonly launchDesktopFn: typeof launchClaudeDesktopDirect;
  private readonly launchCodexDesktopFn: typeof launchCodexDesktopDirect;
  private readonly launchAgyAppFn: typeof launchAgyAppDirect;
  private readonly listAppsFn: typeof listInstalledApps;
  private state: SidebarState;
  private binary: DetectedBinary | null = null;
  private pollTimer: ReturnType<typeof setInterval> | null = null;
  private autoSwitchHandle: CliProcessHandle | null = null;
  private noticeSeq = 0;
  private allProviders: NonNullable<SidebarState['snapshot']>['providers'] = [];

  constructor(client: CcswapClient, host: HostAdapter, options?: SidebarControllerOptions) {
    this.client = client;
    this.host = host;
    this.detectDesktopFn = options?.detectDesktop ?? detectClaudeDesktop;
    this.detectCodexDesktopFn = options?.detectCodexDesktop ?? detectCodexDesktop;
    this.detectAgyDesktopFn = options?.detectAgyDesktop ?? detectAgyDesktop;
    this.launchDesktopFn = options?.launchDesktop ?? launchClaudeDesktopDirect;
    this.launchCodexDesktopFn = options?.launchCodexDesktop ?? launchCodexDesktopDirect;
    this.launchAgyAppFn = options?.launchAgyApp ?? launchAgyAppDirect;
    this.listAppsFn = options?.listApps ?? listInstalledApps;
    const cfg = host.getConfig();
    const providers = enabledProviders(cfg.enabledProviders);
    this.state = {
      enabledProviders: providers,
      extensionVersion: host.getExtensionVersion(),
      activeTab: 'accounts',
      selectedProvider: providers[0],
      showClaudeResetTip: cfg.showClaudeResetTip !== false,
      showClaudeSwitchTip: cfg.showClaudeSwitchTip !== false,
      quotaDisplay: cfg.quotaDisplay,
      sortOrder: cfg.sortOrder,
      loading: false,
      busyAction: null,
      binaryMissing: false,
      lastError: null,
      notices: [],
      autoSwitch: { ...IDLE_AUTO_SWITCH },
      autoQueue: null,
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
      },
      config: null,
      lastAutoResult: null,
      unclaimed: [],
      hubStatus: null,
      guardStatus: null,
      updatePlan: null,
      lastUpdateResult: null,
      lastRefreshedAt: null,
    };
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
      // Read-only polling only; never switches accounts automatically.
      if (!this.state.busyAction) void this.refresh(false, true);
    }, intervalMs);
  }

  stopPolling(): void {
    if (this.pollTimer !== null) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
  }

  private applyProviders(ids: string[]): void {
    const { snapshot, selectedProvider, autoSwitch } = this.state;
    const providers = this.allProviders.filter((p) => ids.includes(p.id));
    if (autoSwitch.running && autoSwitch.provider && !ids.includes(autoSwitch.provider)) {
      this.stopAutoSwitchProcess(true);
    }
    this.state = {
      ...this.state,
      enabledProviders: ids,
      snapshot: snapshot ? { ...snapshot, providers } : null,
      selectedProvider: providers.some((p) => p.id === selectedProvider)
        ? selectedProvider : providers[0]?.id ?? ids[0],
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
      sessionLaunchers: this.computeSessionLaunchers(),
    };
    this.applyProviders(enabledProviders(cfg.enabledProviders));
    this.startPolling();
    this.pushState();
    this.updateStatusBar();
  }

  dispose(): void {
    this.stopPolling();
    this.stopAutoSwitchProcess(false);
  }

  private stopAutoSwitchProcess(updateMessage: boolean): void {
    if (this.autoSwitchHandle) {
      const handle = this.autoSwitchHandle;
      this.autoSwitchHandle = null;
      handle.stop();
    }
    if (this.state.autoSwitch.running || updateMessage) {
      this.state = {
        ...this.state,
        autoSwitch: {
          ...this.state.autoSwitch,
          running: false,
          pid: null,
          lastMessage: updateMessage ? 'Stopped' : this.state.autoSwitch.lastMessage,
        },
      };
    }
  }

  private recomputeAutoQueue(): void {
    const providers = this.state.snapshot?.providers ?? [];
    const provider =
      providers.find((p) => p.id === this.state.selectedProvider) ?? providers[0];
    if (!provider) {
      this.state = { ...this.state, autoQueue: null };
      return;
    }
    const strategy =
      this.state.config?.entries.find((e) => e.key === 'autoswitch.strategy')?.displayValue ||
      'best';
    this.state = {
      ...this.state,
      autoQueue: computeAutoSwitchQueue(provider, strategy),
    };
  }

  private toggleAutoSwitch(provider: string, enabled: boolean): void {
    if (!enabled) {
      this.stopAutoSwitchProcess(true);
      this.recomputeAutoQueue();
      this.addNotice('info', `Auto-switch stopped for ${provider}.`);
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

    this.stopAutoSwitchProcess(false);
    try {
      const handle = this.client.startAutoSwitchLoop(binary, provider, {
        onEvent: (event) => {
          this.state = {
            ...this.state,
            autoSwitch: {
              ...this.state.autoSwitch,
              lastEvent: event,
              lastMessage: event.reason || event.message || event.event,
            },
          };
          if (event.event === 'switch') {
            this.addNotice(
              'success',
              `Auto-switched ${provider} to #${event.to ?? '?'}${event.reason ? ` (${event.reason})` : ''}.`,
            );
            void this.refresh();
          } else if (event.event === 'all-exhausted') {
            this.addNotice('warning', `Auto-switch: all ${provider} accounts exhausted.`);
          } else if (event.event === 'error') {
            this.addNotice('error', event.message || `Auto-switch error on ${provider}.`);
          }
          this.pushState();
        },
        onMessage: (message) => {
          this.host.log('info', `[auto] ${message}`);
          this.state = {
            ...this.state,
            autoSwitch: {
              ...this.state.autoSwitch,
              lastMessage: message,
            },
          };
          this.pushState();
        },
        onExit: (code) => {
          if (this.autoSwitchHandle !== handle) {
            return;
          }
          this.autoSwitchHandle = null;
          const exitNote =
            this.state.autoSwitch.lastMessage && code === 0
              ? this.state.autoSwitch.lastMessage
              : `Exited (code ${code ?? 'signal'})`;
          this.state = {
            ...this.state,
            autoSwitch: {
              ...this.state.autoSwitch,
              running: false,
              pid: null,
              lastMessage: exitNote,
            },
          };
          this.updateStatusBar();
          this.pushState();
        },
      });
      this.autoSwitchHandle = handle;
      this.state = {
        ...this.state,
        autoSwitch: {
          running: true,
          provider,
          startedAt: new Date().toISOString(),
          lastEvent: null,
          lastMessage: 'Monitoring quota...',
          pid: handle.pid,
        },
      };
      this.addNotice('success', `Auto-switch enabled for ${provider}.`);
      this.recomputeAutoQueue();
      this.updateStatusBar();
      this.pushState();
      if (!this.state.config && this.state.compatibility?.capabilities.config) {
        void this.loadConfig();
      }
    } catch (err) {
      const message = redactSecrets(err instanceof Error ? err.message : String(err));
      this.addNotice('error', `Failed to start auto-switch: ${message}`);
      this.pushState();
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
      this.host.showWarning('No enabled providers available. Check SwapDeck Config or switch CLI.');
      return;
    }
    let provider = providers[0].id;
    if (providers.length > 1) {
      const pickedProvider = await this.host.pickQuickItem(
        providers.map((p) => ({
          label: p.label,
          description: `${p.count} saved`,
          detail: p.id === 'codex'
            ? 'Save the currently signed-in Codex account (ccswap codex add)'
            : p.id === 'agy'
              ? 'Save the currently signed-in Antigravity account (ccswap agy add)'
              : p.id === 'opencode-ultra'
                ? 'Enroll or save an OpenCode Ultra account'
                : 'Browser login, save active login, or paste setup-token',
          value: p.id,
        })),
        'Select provider to add an account for',
      );
      if (!pickedProvider) {
        return;
      }
      provider = pickedProvider;
    }

    const items: QuickPickOption[] = [];
    if (caps?.login && (provider === 'claude' || provider === 'opencode-ultra')) {
      items.push({
        label: '$(globe) Browser Login (Recommended)',
        description: 'Open official login in terminal',
        detail: 'Sign in without replacing your active account.',
        value: 'login',
      });
    }
    if (caps?.add ?? true) {
      items.push({
        label: `$(save) Save Current ${providerMap.get(provider)?.label ?? provider} Login`,
        description: `Register active ${provider} session`,
        detail: provider === 'codex'
          ? 'Runs ccswap codex add (run codex login first if needed).'
          : 'Runs the CLI add command.',
        value: 'add',
      });
    }
    if (provider === 'claude' && (caps?.addTokenStdin ?? true)) {
      items.push({
        label: '$(key) Setup-Token or API Key',
        description: 'Paste sk-ant-... securely via stdin',
        detail: 'Token is masked and never written to argv or logs.',
        value: 'token',
      });
    }
    if (items.length === 0) {
      this.host.showWarning('No account enrollment methods advertised by this CLI.');
      return;
    }
    const picked =
      items.length === 1
        ? items[0].value
        : await this.host.pickQuickItem(items, `Add ${providerMap.get(provider)?.label ?? provider} account`);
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
    if (primaryWin && primaryWin.pct !== null) {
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

    const autoTag = this.state.autoSwitch.running ? ' $(sync)' : '';
    this.host.updateStatusBar({
      text: `$(arrow-swap) #${activeAccount.number} ${label}${pctText}${autoTag}`,
      tooltip: `${activeProvider.label}: ${activeAccount.email} · Ext v${this.state.extensionVersion}${this.state.autoSwitch.running ? ' · Auto-Switch ON' : ''}`,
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

  async refresh(forceProbe = false, background = false): Promise<void> {
    if (this.state.loading) {
      return;
    }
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
      let snapshot = await this.client.list(binary, {
        sortOrder: this.state.sortOrder,
        includeTokenStatus: cfg.includeTokenStatus,
        capabilities: report.capabilities,
      });

      const codexProvider = snapshot.providers.find((p) => p.id === 'codex');
      if (this.state.enabledProviders.includes('codex') && report.capabilities.codex && codexProvider && codexProvider.accounts.length > 0) {
        const needsCodexFetch =
          forceProbe ||
          codexProvider.accounts.some(
            (a) => !a.disabled && a.usageStatus === 'unavailable' && a.windows.length === 0,
          );
        if (needsCodexFetch) {
          try {
            await this.client.fetchCodexUsage(binary);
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
      this.allProviders = snapshot.providers;
      this.applyProviders(this.state.enabledProviders);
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
    const picked = await this.host.pickQuickItem(items, `Switch ${provider.label} account`);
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

  async openTabAndLoad(tab: SidebarTab): Promise<void> {
    this.state = { ...this.state, activeTab: tab, workspaceFolder: this.host.getWorkspaceFolder() };
    this.pushState();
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

      this.state = { ...this.state, busyAction: 'Updating tool...' };
      this.pushState();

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
      out.push({
        target: 'desktop-app',
        label: 'Antigravity Window',
        description: launchers.agyApp
          ? 'Open Antigravity in current workspace'
          : 'Not auto-detected — click to set path',
      });
    }
    return out;
  }

  private async switchBeforeIdeLaunch(
    provider: string,
    accountNumber: number,
    label: string,
  ): Promise<boolean> {
    const provSnap = this.state.snapshot?.providers.find((p) => p.id === provider);
    const acc = provSnap?.accounts.find((a) => a.number === accountNumber);
    if (!acc || acc.active || !provSnap?.capabilities.switch) {
      return true;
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
    const binary = this.ensureBinary();
    if (!binary) {
      return false;
    }
    await this.runBusyAction(`Switching ${provider} to #${accountNumber}`, async () => {
      await this.client.switchAccount(binary, provider, { accountNumber });
      await this.refresh();
    });
    return true;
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
      const ideProvider: 'claude' | 'codex' = provider === 'codex' ? 'codex' : 'claude';
      const switched = await this.switchBeforeIdeLaunch(ideProvider, accountNumber, label);
      if (!switched) {
        return;
      }
      const opened = await this.host.openIdeSession(ideProvider);
      if (opened) {
        this.addNotice(
          'success',
          `Opened ${ideProvider === 'codex' ? 'Codex' : 'Claude Code'} tab in VS Code for #${accountNumber} (${label}).`,
        );
      } else {
        this.addNotice(
          'warning',
          `VS Code ${ideProvider === 'codex' ? 'Codex' : 'Claude Code'} extension command was not available.`,
        );
      }
      this.pushState();
      return;
    }

    if (target === 'terminal-run') {
      const binary = this.ensureBinary();
      if (!binary) return;
      const args = buildRunSessionArgs(provider, accountNumber);
      let termId = '';
      termId = this.host.runInTerminal(
        `SwapDeck Session (${provider} #${accountNumber})`,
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
        `Opened isolated ${provider} CLI terminal for #${accountNumber} (${label}).`,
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

      const switched = await this.switchBeforeIdeLaunch('codex', accountNumber, label);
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
      try {
        this.launchAgyAppFn(detected.path, this.host.getWorkspaceFolder());
        this.addNotice('success', 'Opened Antigravity window.');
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
        this.state = { ...this.state, selectedProvider: msg.providerId };
        this.recomputeAutoQueue();
        this.updateStatusBar();
        this.pushState();
        return;

      case 'setSortOrder':
        this.state = { ...this.state, sortOrder: msg.sortOrder as SortOrder };
        await this.refresh();
        return;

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

      case 'toggleAutoSwitch':
        this.toggleAutoSwitch(msg.provider, msg.enabled);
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
        await this.runBusyAction(`Switching to #${msg.accountNumber}`, async (binary) => {
          const res = await this.client.switchAccount(binary, msg.provider, {
            accountNumber: msg.accountNumber,
          });
          const providerMeta = this.state.snapshot?.providers.find((p) => p.id === msg.provider);
          const needsRestart = res.restartRequired ?? providerMeta?.capabilities.restartAfterSwitch ?? false;
          if (res.switched) {
            const suffix = needsRestart ? ' Restart the provider CLI/IDE session to apply.' : '';
            this.addNotice(
              'success',
              `Switched ${msg.provider} to #${res.to ?? msg.accountNumber}.${suffix}`,
            );
          } else {
            this.addNotice('info', res.reason ?? 'No switch occurred.');
          }
          await this.refresh();
        });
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
          prompt: `Set alias for #${msg.accountNumber} (${msg.label})`,
          placeHolder: 'e.g. work, dev, personal',
          value: msg.currentAlias ?? '',
          validateInput: (val) => {
            const t = val.trim();
            if (!t) return 'Alias cannot be empty.';
            if (/\s/.test(t)) return 'Alias cannot contain spaces.';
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
          prompt: `Move #${msg.accountNumber} (${msg.label}) to slot number`,
          placeHolder: '1, 2, 3...',
          validateInput: (val) => {
            const num = Number.parseInt(val.trim(), 10);
            if (!Number.isInteger(num) || num <= 0 || String(num) !== val.trim()) {
              return 'Enter a positive integer slot number.';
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
          `Add current ${msg.provider} login?`,
          'Runs the official CLI `add` command to register whichever login is currently active.',
          'Add Account',
        );
        if (!confirmed) return;
        await this.runBusyAction(`Adding current ${msg.provider} account`, async (binary) => {
          const out = await this.client.addCurrentAccount(binary, msg.provider);
          this.state = { ...this.state, selectedProvider: msg.provider };
          if (msg.provider === 'codex') {
            try {
              await this.client.fetchCodexUsage(binary);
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
          prompt: 'Enter setup-token or API key (sent strictly via stdin, never stored or logged by this extension)',
          placeHolder: 'sk-ant-...',
          password: true,
          validateInput: (val) => (val.trim().length < 8 ? 'Token appears too short.' : undefined),
        });
        if (!token) return;
        const email = await this.host.promptInput({
          prompt: 'Optional label / email (leave blank for CLI default)',
          placeHolder: 'user@example.com',
        });
        await this.runBusyAction('Registering token via stdin', async (binary) => {
          await this.client.addTokenAccount(binary, token, {
            email: email?.trim() || undefined,
          });
          this.addNotice('success', 'Token account registered securely via stdin.');
          await this.refresh();
        });
        return;
      }

      case 'removeAccount': {
        const confirmed = await this.host.confirmModal(
          `Remove ${msg.provider} account #${msg.accountNumber} (${msg.label})?`,
          'This invokes the CLI remove command for this saved slot.',
          'Remove Account',
        );
        if (!confirmed) return;
        await this.runBusyAction(`Removing #${msg.accountNumber}`, async (binary) => {
          await this.client.removeAccount(binary, msg.provider, msg.accountNumber);
          this.addNotice('success', `Removed #${msg.accountNumber} (${msg.label}).`);
          await this.refresh();
        });
        return;
      }

      case 'reloginAccount': {
        const binary = this.ensureBinary();
        if (!binary) return;
        const caps = this.state.compatibility?.capabilities ?? { relogin: false };
        const args = buildReloginArgs(msg.accountNumber, caps);
        const confirmed = await this.host.confirmModal(
          `Re-authenticate #${msg.accountNumber} (${msg.label}) in terminal?`,
          `Interactive browser login requires a terminal.\nCommand: ${binary.kind} ${args.join(' ')}`,
          'Open Terminal',
        );
        if (!confirmed) return;
        this.host.runInTerminal(`SwapDeck Relogin #${msg.accountNumber}`, binary.path, args, () => {
          void this.refresh();
        });
        this.addNotice('info', 'Complete sign-in from the terminal. Usage refreshes when it closes.');
        this.pushState();
        return;
      }

      case 'loginAccount': {
        if (!this.state.enabledProviders.includes(msg.provider)) return;
        const binary = this.ensureBinary();
        if (!binary) return;
        const args = buildLoginArgs(msg.provider);
        const confirmed = await this.host.confirmModal(
          `Start ${msg.provider} login in terminal?`,
          `Interactive sign-in requires a terminal.\nCommand: ${binary.kind} ${args.join(' ')}`,
          'Open Terminal',
        );
        if (!confirmed) return;
        this.host.runInTerminal(`SwapDeck Login (${msg.provider})`, binary.path, args);
        this.state = { ...this.state, selectedProvider: msg.provider };
        this.addNotice('info', 'Launched login in terminal. Refresh when finished.');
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
          `Redeem a banked Codex reset for #${msg.accountNumber} (${msg.label})?`,
          'This consumes one banked limit reset credit for this ChatGPT account. This action cannot be undone.',
          'Redeem Reset',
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
            `Run live auto-switch check for ${msg.provider}?`,
            'Runs `auto --once --json`. If the active account is above threshold, ccswap will switch accounts.',
            'Run Once',
          );
          if (!confirmed) return;
        }
        await this.runBusyAction(
          `${msg.dryRun ? 'Dry run' : 'Running'} auto-switch (${msg.provider})`,
          async (binary) => {
            const result = await this.client.runAutoOnce(binary, msg.provider, msg.dryRun);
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
          prompt: `Custom switch-away threshold (%) for #${msg.accountNumber} (${msg.label})`,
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
          prompt: `Priority tier for #${msg.accountNumber} (${msg.label}) — higher numbers are used first`,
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
          prompt: `Folder path to pin to #${msg.accountNumber} (${msg.label})`,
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
          this.addNotice('success', `Saved ${msg.key}`);
          await this.loadConfig();
          if (msg.key === 'usage.resetGrants') await this.refresh();
        });
        return;

      case 'unsetConfig': {
        const confirmed = await this.host.confirmModal(
          `Reset "${msg.key}" to default?`,
          `Runs \`config unset ${msg.key}\`.`,
          'Reset Setting',
        );
        if (!confirmed) return;
        await this.runBusyAction(`Resetting ${msg.key}`, async (binary) => {
          await this.client.configUnset(binary, msg.key);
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
        const confirmed = await this.host.confirmModal(
          `Drop unclaimed entry "${msg.id}"?`,
          'Deletes the stashed bytes recorded by ccswap for this entry. Cannot be undone.',
          'Drop Entry',
        );
        if (!confirmed) return;
        await this.runBusyAction(`Dropping unclaimed ${msg.id}`, async (binary) => {
          await this.client.purgeUnclaimed(binary, msg.id);
          this.addNotice('success', `Dropped unclaimed entry ${msg.id}.`);
          await this.loadDiagnostics();
        });
        return;
      }

      case 'checkAndUpgradeTool':
        await this.checkAndUpgradeTool();
        return;

      case 'selectCliBackend': {
        if (msg.backend === 'auto') {
          await this.host.setExecutablePath('');
          this.client.invalidateCache();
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
        this.stopAutoSwitchProcess(false);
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

      case 'openSettings':
        this.host.openSettings();
        return;

      case 'openOutput':
        this.host.openOutput();
        return;
    }
  }
}
