import { AgyAccounts, LinuxAgyVault, WindowsCredentialVault } from './agyLogin.ts';
import {
  detectPackageManager,
  discoverAiTools,
  discoverBackendBinary,
  discoverBinary,
  type DiscoverBinaryOptions,
} from './binaryDiscovery.ts';
import { mergeProviderCapabilities, probeCapabilities } from './capabilities.ts';
import { LOGIN_SAFE_TIMEOUT_MS } from './cliRunner.ts';
import type { CliProcessHandle, CliRunner } from './cliRunner.ts';
import {
  buildAddArgs,
  buildAddTokenArgs,
  buildAgyUsageArgs,
  buildAliasArgs,
  buildAutoLoopArgs,
  buildAutoOnceArgs,
  buildCodexUsageArgs,
  buildConfigListArgs,
  buildConfigSetArgs,
  buildConfigUnsetArgs,
  buildDesktopArgs,
  buildDesktopListArgs,
  buildExportArgs,
  buildForceSwitchArgs,
  buildGuardStatusArgs,
  buildHistoryArgs,
  buildHubStatusArgs,
  buildImportArgs,
  buildListArgs,
  buildMapArgs,
  buildMoveArgs,
  buildPriorityArgs,
  buildRedeemResetArgs,
  buildRemoveArgs,
  buildStandbyArgs,
  buildStatusArgs,
  buildSwitchArgs,
  buildStatuslineArgs,
  buildThresholdArgs,
  buildToggleDisableArgs,
  buildTokensArgs,
  buildUnclaimedArgs,
  buildUnmapArgs,
  buildVersionArgs,
  buildWarmupArgs,
  type BuildListArgsOptions,
} from './commands.ts';
import {
  UnsupportedSchemaError,
  parseAutoOnceOutput,
  parseCodexLoginProblems,
  parseConfigListOutput,
  parseDesktopWindowsOutput,
  parseErrorEnvelope,
  parseHistoryOutput,
  parseListOutput,
  parseStatusOutput,
  parseSwitchOutput,
  parseTokensOutput,
  parseUnclaimedOutput,
} from './parser.ts';
import type { LiveReading, LiveWindow } from './liveLimits.ts';
import { redactSecrets } from './redactor.ts';
import type { SessionBundle, SessionStoreEnv } from './sessionTransfer.ts';
import { importBundleIntoWsl, type WslImportResult } from './wslTransfer.ts';
import type {
  AiToolStatus,
  AutoEvent,
  AutoOnceResult,
  CliBackendId,
  CliBackendStatus,
  CodexLoginProblem,
  CompatibilityReport,
  ConfigSnapshot,
  DesktopWindowEntry,
  DetectedBinary,
  HistorySnapshot,
  InstallBackendPlan,
  ListSnapshot,
  PackageManagerKind,
  ProviderCapabilities,
  StatusSnapshot,
  SwitchResult,
  TokenStatsSnapshot,
  UnclaimedEntry,
  UpdateExecutionResult,
  UpdatePlan,
} from './types.ts';
import {
  executeBackendInstall,
  executeToolUpdate,
  planBackendInstall,
  planToolUpdate,
} from './updater.ts';
import { parseVersionOutput } from './version.ts';

export interface CcswapClientOptions {
  runner: CliRunner;
  platform?: NodeJS.Platform;
  logger?: (level: 'info' | 'warn' | 'error', message: string) => void;
}

export class CcswapClient {
  private readonly runner: CliRunner;
  private readonly platform: NodeJS.Platform;
  private readonly logger: (level: 'info' | 'warn' | 'error', message: string) => void;
  private cachedReport: CompatibilityReport | null = null;
  private cachedBinaryKey: string | null = null;

  constructor(options: CcswapClientOptions) {
    this.runner = options.runner;
    this.platform = options.platform ?? process.platform;
    this.logger = options.logger ?? (() => {});
  }

  discover(options: DiscoverBinaryOptions = {}): DetectedBinary | null {
    return discoverBinary({ platform: this.platform, ...options });
  }

  inspectAiTools(options: DiscoverBinaryOptions = {}): AiToolStatus[] {
    return discoverAiTools({ platform: this.platform, ...options });
  }

  invalidateCache(): void {
    this.cachedReport = null;
    this.cachedBinaryKey = null;
  }

  async probe(binary: DetectedBinary, force = false): Promise<CompatibilityReport> {
    const key = `${binary.path}::${binary.kind}`;
    if (!force && this.cachedReport && this.cachedBinaryKey === key) {
      return this.cachedReport;
    }
    const report = await probeCapabilities(this.runner, binary, this.platform);
    this.cachedReport = report;
    this.cachedBinaryKey = key;
    this.logger('info', `Probed ${binary.path} -> ${report.versionRaw} (${report.tier})`);
    return report;
  }

  private async runChecked(binary: DetectedBinary, args: string[], stdinText?: string): Promise<string> {
    const res = await this.runner.run(binary.path, args, { stdinText, timeoutMs: LOGIN_SAFE_TIMEOUT_MS });
    if (res.timedOut) {
      throw new Error(`Command timed out: ${binary.kind} ${args.join(' ')}`);
    }
    if (res.exitCode !== 0) {
      const env = parseErrorEnvelope(res.stdout, res.stderr);
      throw new Error(env?.message ?? `Command exited with code ${res.exitCode}.`);
    }
    return res.stdout;
  }

  async list(binary: DetectedBinary, options: BuildListArgsOptions = {}): Promise<ListSnapshot> {
    const args = buildListArgs(options);
    const res = await this.runner.run(binary.path, args, { timeoutMs: LOGIN_SAFE_TIMEOUT_MS });
    if (res.timedOut) {
      throw new Error('ccswap list --json timed out.');
    }

    // `list --json` exits 1 on partial provider failure while still returning valid JSON.
    let snapshot: ListSnapshot;
    try {
      snapshot = parseListOutput(res.stdout, res.exitCode, options.provider ?? 'claude');
    } catch (err) {
      if (err instanceof UnsupportedSchemaError) {
        this.cachedReport = await probeCapabilities(
          this.runner,
          binary,
          this.platform,
          err.schemaVersion,
        );
        this.cachedBinaryKey = `${binary.path}::${binary.kind}`;
        throw err;
      }
      if (res.exitCode !== 0) {
        const env = parseErrorEnvelope(res.stdout, res.stderr);
        throw new Error(env?.message ?? (err as Error).message);
      }
      throw err;
    }

    if (this.cachedReport && this.cachedBinaryKey === `${binary.path}::${binary.kind}`) {
      const capsMap: Record<string, ProviderCapabilities> = {};
      for (const provider of snapshot.providers) {
        capsMap[provider.id] = provider.capabilities;
      }
      this.cachedReport = {
        ...this.cachedReport,
        schemaVersion: snapshot.schemaVersion,
        capabilities: mergeProviderCapabilities(this.cachedReport.capabilities, capsMap),
      };
    }

    return snapshot;
  }

  async status(binary: DetectedBinary, provider = 'claude'): Promise<StatusSnapshot> {
    const stdout = await this.runChecked(binary, buildStatusArgs(provider));
    return parseStatusOutput(stdout, provider);
  }

  /**
   * Best-effort cache warmer for Codex usage; `list --json` only reads cached
   * Codex quota until `codex usage` has fetched it. Returns the accounts whose login
   * was refused; `list --json` only says "unavailable" for those.
   */
  async fetchCodexUsage(binary: DetectedBinary): Promise<CodexLoginProblem[] | null> {
    const res = await this.runner.run(binary.path, buildCodexUsageArgs(), {
      timeoutMs: LOGIN_SAFE_TIMEOUT_MS,
    });
    return parseCodexLoginProblems(res.stdout);
  }

  /** On a Mac ccswap reaches the live Antigravity login itself. Elsewhere SwapDeck has to. */
  createAgyAccounts(env: SessionStoreEnv): AgyAccounts {
    const vault =
      this.platform === 'win32'
        ? new WindowsCredentialVault(this.runner)
        : this.platform === 'linux'
          ? new LinuxAgyVault(this.runner, env.homeDir)
          : null;
    return new AgyAccounts(vault, env);
  }

  /** Same cache warmer for Antigravity. Off a Mac ccswap only runs it in file mode. */
  async fetchAgyUsage(binary: DetectedBinary): Promise<void> {
    await this.runner.run(binary.path, buildAgyUsageArgs(), {
      timeoutMs: LOGIN_SAFE_TIMEOUT_MS,
      env: this.platform === 'darwin' ? undefined : { SSH_CONNECTION: 'swapdeck' },
    });
  }

  /**
   * Sends a minimal isolated prompt as a specific account without switching
   * the active default login so its 5-hour quota clock starts immediately.
   */
  async warmupAccount(
    binary: DetectedBinary,
    provider: string,
    accountNumber: number,
  ): Promise<void> {
    const args = buildWarmupArgs(provider, accountNumber);
    const res = await this.runner.run(binary.path, args, { timeoutMs: LOGIN_SAFE_TIMEOUT_MS });
    if (res.timedOut) {
      throw new Error('Warm up timed out. Check that the AI CLI is installed and can reach the network.');
    }
    if (res.exitCode !== 0) {
      const env = parseErrorEnvelope(res.stdout, res.stderr);
      const raw = env?.message ?? (res.stderr.trim() || res.stdout.trim() || `Warm up failed with exit code ${res.exitCode}.`);
      throw new Error(redactSecrets(raw));
    }
  }

  async switchAccount(
    binary: DetectedBinary,
    provider: string,
    target: { accountNumber: number } | { strategy: string },
  ): Promise<SwitchResult> {
    const args = buildSwitchArgs(provider, target);
    const res = await this.runner.run(binary.path, args, { timeoutMs: LOGIN_SAFE_TIMEOUT_MS });
    if (res.timedOut) {
      throw new Error('Switch command timed out.');
    }
    if (res.exitCode !== 0) {
      const env = parseErrorEnvelope(res.stdout, res.stderr);
      throw new Error(env?.message ?? `Switch failed with exit code ${res.exitCode}.`);
    }
    return parseSwitchOutput(res.stdout);
  }

  async forceSwitchAccount(
    binary: DetectedBinary,
    provider: string,
    accountNumber: number,
  ): Promise<SwitchResult> {
    const args = buildForceSwitchArgs(provider, accountNumber);
    const res = await this.runner.run(binary.path, args, { timeoutMs: LOGIN_SAFE_TIMEOUT_MS });
    if (res.timedOut) {
      throw new Error('Switch command timed out.');
    }
    if (res.exitCode !== 0) {
      const env = parseErrorEnvelope(res.stdout, res.stderr);
      throw new Error(env?.message ?? `Switch failed with exit code ${res.exitCode}.`);
    }
    return parseSwitchOutput(res.stdout);
  }

  /**
   * Exports Claude accounts as a parsed JSON envelope over stdout.
   * Never logs stdout because it contains OAuth refresh tokens.
   */
  async exportClaudeAccounts(
    binary: DetectedBinary,
    options: { account?: number | string; full?: boolean } = {},
  ): Promise<Record<string, unknown>> {
    const args = buildExportArgs(options);
    const res = await this.runner.run(binary.path, args, { timeoutMs: LOGIN_SAFE_TIMEOUT_MS });
    if (res.timedOut) {
      throw new Error('Claude session export timed out.');
    }
    if (res.exitCode !== 0) {
      const env = parseErrorEnvelope(res.stdout, res.stderr);
      throw new Error(redactSecrets(env?.message ?? `Export failed with exit code ${res.exitCode}.`));
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(res.stdout);
    } catch {
      throw new Error('Export did not return valid JSON.');
    }
    if (
      parsed === null ||
      typeof parsed !== 'object' ||
      !Array.isArray((parsed as Record<string, unknown>).accounts)
    ) {
      throw new Error('Export payload is missing an accounts list.');
    }
    return parsed as Record<string, unknown>;
  }

  /**
   * Imports a Claude export envelope exclusively via stdin.
   * Never logs stdin or raw credential material.
   */
  async importClaudeAccounts(
    binary: DetectedBinary,
    claudeEnvelope: Record<string, unknown>,
    options: { force?: boolean } = {},
  ): Promise<string> {
    const args = buildImportArgs(options);
    const res = await this.runner.run(binary.path, args, {
      stdinText: `${JSON.stringify(claudeEnvelope)}\n`,
      timeoutMs: LOGIN_SAFE_TIMEOUT_MS,
    });
    if (res.timedOut) {
      throw new Error('Claude session import timed out.');
    }
    if (res.exitCode !== 0) {
      const env = parseErrorEnvelope(res.stdout, res.stderr);
      throw new Error(redactSecrets(env?.message ?? `Import failed with exit code ${res.exitCode}.`));
    }
    return redactSecrets((res.stderr || res.stdout).trim());
  }

  async importBundleToWsl(
    distro: string,
    bundle: SessionBundle,
    options: { force: boolean; activate: boolean },
  ): Promise<WslImportResult> {
    return importBundleIntoWsl(distro, bundle, options, this.runner);
  }

  async addCurrentAccount(
    binary: DetectedBinary,
    provider: string,
    options: { slot?: number; alias?: string } = {},
  ): Promise<string> {
    const stdout = await this.runChecked(binary, buildAddArgs(provider, options));
    return redactSecrets(stdout.trim());
  }

  /**
   * Passes the token exclusively over stdin ("add-token -"). Never places secrets in argv or logs.
   */
  async addTokenAccount(
    binary: DetectedBinary,
    token: string,
    options: { slot?: number; email?: string } = {},
  ): Promise<string> {
    const trimmed = token.trim();
    if (!trimmed) {
      throw new Error('Token must not be empty.');
    }
    const args = buildAddTokenArgs(options);
    const stdout = await this.runChecked(binary, args, `${trimmed}\n`);
    return redactSecrets(stdout.trim());
  }

  async removeAccount(binary: DetectedBinary, provider: string, target: number | string): Promise<string> {
    const isClaude = !provider || provider === 'claude';
    const stdout = await this.runChecked(
      binary,
      buildRemoveArgs(provider, target, true),
      isClaude ? 'y\n' : undefined,
    );
    if (/^cancelled$/im.test(stdout.trim())) {
      throw new Error('Account removal was cancelled by CLI.');
    }
    return redactSecrets(stdout.trim());
  }

  async setDisabled(
    binary: DetectedBinary,
    provider: string,
    target: number | string,
    disable: boolean,
  ): Promise<string> {
    const stdout = await this.runChecked(binary, buildToggleDisableArgs(provider, target, disable));
    return redactSecrets(stdout.trim());
  }

  async setStandby(
    binary: DetectedBinary,
    provider: string,
    target: number | string,
    standby: boolean,
  ): Promise<string> {
    const stdout = await this.runChecked(binary, buildStandbyArgs(provider, target, !standby));
    return redactSecrets(stdout.trim());
  }

  async setAlias(binary: DetectedBinary, target: number | string, alias: string): Promise<string> {
    const stdout = await this.runChecked(binary, buildAliasArgs(target, alias));
    return redactSecrets(stdout.trim());
  }

  async unsetAlias(binary: DetectedBinary, target: number | string): Promise<string> {
    const stdout = await this.runChecked(binary, buildAliasArgs(target, { unset: true }));
    return redactSecrets(stdout.trim());
  }

  async moveAccount(binary: DetectedBinary, from: number | string, toSlot: number): Promise<string> {
    const stdout = await this.runChecked(binary, buildMoveArgs(from, toSlot));
    return redactSecrets(stdout.trim());
  }

  async setAccountThreshold(binary: DetectedBinary, target: number | string, pct: number): Promise<string> {
    const stdout = await this.runChecked(binary, buildThresholdArgs(target, pct));
    return redactSecrets(stdout.trim());
  }

  async unsetAccountThreshold(binary: DetectedBinary, target: number | string): Promise<string> {
    const stdout = await this.runChecked(binary, buildThresholdArgs(target, { unset: true }));
    return redactSecrets(stdout.trim());
  }

  async setAccountPriority(binary: DetectedBinary, target: number | string, tier: number): Promise<string> {
    const stdout = await this.runChecked(binary, buildPriorityArgs(target, tier));
    return redactSecrets(stdout.trim());
  }

  async unsetAccountPriority(binary: DetectedBinary, target: number | string): Promise<string> {
    const stdout = await this.runChecked(binary, buildPriorityArgs(target, { unset: true }));
    return redactSecrets(stdout.trim());
  }

  async mapDirectory(binary: DetectedBinary, target: number | string, dirPath: string): Promise<string> {
    const stdout = await this.runChecked(binary, buildMapArgs(target, dirPath));
    return redactSecrets(stdout.trim());
  }

  async unmapDirectory(binary: DetectedBinary, dirPath: string): Promise<string> {
    const stdout = await this.runChecked(binary, buildUnmapArgs(dirPath));
    return redactSecrets(stdout.trim());
  }

  async openDesktopWindow(binary: DetectedBinary, target: number | string): Promise<string> {
    const stdout = await this.runChecked(binary, buildDesktopArgs(target));
    return redactSecrets(stdout.trim());
  }

  async listDesktopWindows(binary: DetectedBinary): Promise<DesktopWindowEntry[]> {
    const res = await this.runner.run(binary.path, buildDesktopListArgs());
    if (res.exitCode !== 0) {
      return [];
    }
    return parseDesktopWindowsOutput(res.stdout);
  }

  async tokenStats(binary: DetectedBinary, hours = 24): Promise<TokenStatsSnapshot> {
    const res = await this.runner.run(binary.path, buildTokensArgs(hours, true));
    if (res.exitCode !== 0) {
      const fallback = await this.runner.run(binary.path, buildTokensArgs(hours, false));
      if (fallback.exitCode !== 0) {
        const env = parseErrorEnvelope(fallback.stdout, fallback.stderr);
        throw new Error(env?.message ?? 'Failed to read local token stats.');
      }
      return parseTokensOutput(fallback.stdout, hours);
    }
    return parseTokensOutput(res.stdout, hours);
  }

  async redeemCodexReset(binary: DetectedBinary, target: number | string): Promise<string> {
    const stdout = await this.runChecked(binary, buildRedeemResetArgs(target));
    return redactSecrets(stdout.trim());
  }

  async runAutoOnce(binary: DetectedBinary, provider: string, dryRun: boolean): Promise<AutoOnceResult> {
    const args = buildAutoOnceArgs(provider, dryRun);
    const res = await this.runner.run(binary.path, args, { timeoutMs: LOGIN_SAFE_TIMEOUT_MS });
    if (res.timedOut) {
      return {
        provider,
        dryRun,
        exitCode: 1,
        outcome: 'error',
        events: [],
        errorMessage: 'auto --once timed out.',
      };
    }
    return parseAutoOnceOutput(res.stdout, res.stderr, res.exitCode, provider, dryRun);
  }

  /**
   * Hands ccswap the limits Claude Code just reported for the account in use, which costs no
   * request to Claude. ccswap takes a chat's first numbers only as a starting point, so a
   * made-up first line goes ahead of the real one.
   */
  async reportClaudeUsage(binary: DetectedBinary, windows: LiveReading['windows']): Promise<void> {
    const line = (pct: (value: number) => number): string => {
      const limit = (w: LiveWindow | undefined): unknown =>
        w && { used_percentage: pct(w.pct), ...(w.resetsAt ? { resets_at: Date.parse(w.resetsAt) / 1000 } : {}) };
      return JSON.stringify({ session_id: chat, rate_limits: { five_hour: limit(windows['5h']), seven_day: limit(windows['7d']) } });
    };
    const chat = `swapdeck-${Date.now()}`;
    for (const stdinText of [line(() => 0), line((value) => value)]) {
      const res = await this.runner.run(binary.path, buildStatuslineArgs(), { stdinText });
      if (res.exitCode !== 0) throw new Error('ccswap did not take the live usage.');
    }
  }

  startAutoSwitchLoop(
    binary: DetectedBinary,
    provider: string,
    callbacks: {
      onEvent: (event: AutoEvent) => void;
      onMessage: (message: string) => void;
      onExit: (code: number | null) => void;
    },
  ): CliProcessHandle {
    if (!this.runner.spawnLineStream) {
      throw new Error('This CLI runner does not support streaming auto-switch processes.');
    }
    const args = buildAutoLoopArgs(provider);
    return this.runner.spawnLineStream(binary.path, args, {
      onStdoutLine: (line) => {
        if (line.startsWith('{')) {
          try {
            const parsed = JSON.parse(line) as Record<string, unknown>;
            // A refusal to start comes as an error envelope instead of an event.
            const refusal = parsed.error as { message?: unknown } | undefined;
            if (typeof refusal?.message === 'string') {
              callbacks.onEvent({ schemaVersion: 1, event: 'error', message: redactSecrets(refusal.message) });
              return;
            }
            const event: AutoEvent = {
              ...parsed,
              schemaVersion: typeof parsed.schemaVersion === 'number' ? parsed.schemaVersion : 1,
              event: typeof parsed.event === 'string' ? parsed.event : 'event',
              ts: typeof parsed.ts === 'string' ? parsed.ts : undefined,
              provider: typeof parsed.provider === 'string' ? parsed.provider : undefined,
              message: typeof parsed.message === 'string' ? redactSecrets(parsed.message) : undefined,
              reason: typeof parsed.reason === 'string' ? redactSecrets(parsed.reason) : undefined,
            };
            callbacks.onEvent(event);
            return;
          } catch {
            // Fall through to plain message notice.
          }
        }
        callbacks.onMessage(redactSecrets(line));
      },
      onStderrLine: (line) => {
        callbacks.onMessage(redactSecrets(line));
      },
      onExit: (code) => {
        callbacks.onExit(code);
      },
    });
  }

  async history(
    binary: DetectedBinary,
    options: { days?: number; provider?: string } = {},
  ): Promise<HistorySnapshot> {
    const stdout = await this.runChecked(binary, buildHistoryArgs(options));
    return parseHistoryOutput(stdout);
  }

  async configList(binary: DetectedBinary, preferJson = true): Promise<ConfigSnapshot> {
    const res = await this.runner.run(binary.path, buildConfigListArgs(preferJson));
    if (res.exitCode !== 0 && preferJson) {
      // Fallback for older CLIs whose `config list` does not support --json.
      const fallback = await this.runner.run(binary.path, buildConfigListArgs(false));
      if (fallback.exitCode !== 0) {
        const env = parseErrorEnvelope(fallback.stdout, fallback.stderr);
        throw new Error(env?.message ?? 'Failed to read configuration.');
      }
      return parseConfigListOutput(fallback.stdout);
    }
    if (res.exitCode !== 0) {
      const env = parseErrorEnvelope(res.stdout, res.stderr);
      throw new Error(env?.message ?? 'Failed to read configuration.');
    }
    return parseConfigListOutput(res.stdout);
  }

  async configSet(binary: DetectedBinary, key: string, value: string): Promise<string> {
    const stdout = await this.runChecked(binary, buildConfigSetArgs(key, value));
    return redactSecrets(stdout.trim());
  }

  async configUnset(binary: DetectedBinary, key: string): Promise<string> {
    const stdout = await this.runChecked(binary, buildConfigUnsetArgs(key));
    return redactSecrets(stdout.trim());
  }

  async listUnclaimed(binary: DetectedBinary): Promise<UnclaimedEntry[]> {
    const res = await this.runner.run(binary.path, buildUnclaimedArgs());
    if (res.exitCode !== 0) {
      return [];
    }
    return parseUnclaimedOutput(res.stdout);
  }

  async purgeUnclaimed(binary: DetectedBinary, id: string): Promise<string> {
    const stdout = await this.runChecked(binary, buildUnclaimedArgs(id));
    return redactSecrets(stdout.trim());
  }

  async hubStatus(binary: DetectedBinary): Promise<string | null> {
    const res = await this.runner.run(binary.path, buildHubStatusArgs());
    if (res.exitCode !== 0) {
      return null;
    }
    return redactSecrets(res.stdout.trim() || 'No hub status output.');
  }

  async guardStatus(binary: DetectedBinary): Promise<string | null> {
    const res = await this.runner.run(binary.path, buildGuardStatusArgs());
    if (res.exitCode !== 0) {
      return null;
    }
    return redactSecrets(res.stdout.trim() || 'No guard status output.');
  }

  async planUpdate(binary: DetectedBinary, report: CompatibilityReport): Promise<UpdatePlan> {
    return planToolUpdate(
      this.runner,
      binary,
      report.versionRaw,
      report.capabilities,
      this.platform,
    );
  }

  async executeUpdate(plan: UpdatePlan): Promise<UpdateExecutionResult> {
    const result = await executeToolUpdate(this.runner, plan);
    if (result.changed) {
      this.invalidateCache();
    }
    return result;
  }

  async inspectBackends(
    activeBinary: DetectedBinary | null,
    discoveryOptions: DiscoverBinaryOptions = {},
  ): Promise<{
    backends: CliBackendStatus[];
    packageManager: PackageManagerKind;
    packageManagerBinary: { kind: 'uv' | 'pipx'; path: string } | null;
  }> {
    const opts: DiscoverBinaryOptions = { platform: this.platform, ...discoveryOptions };
    const pkgMgr = detectPackageManager(opts);
    const catalog: ReadonlyArray<{
      id: CliBackendId;
      name: string;
      tagline: string;
      repoUrl: string;
      recommended: boolean;
    }> = [
      {
        id: 'ccswap',
        name: 'ccswap (Multi-Provider)',
        tagline: 'Claude Code, Codex, Antigravity & OpenCode Ultra · standby, history, usePlan',
        repoUrl: 'https://github.com/errhythm/ccswap',
        recommended: true,
      },
      {
        id: 'claude-swap',
        name: 'claude-swap (Original cswap)',
        tagline: 'Claude Code only · Desktop windows, RC, folder map, threshold, priority, tokens',
        repoUrl: 'https://github.com/realiti4/claude-swap',
        recommended: false,
      },
    ];

    const backends: CliBackendStatus[] = [];
    for (const item of catalog) {
      const found = discoverBackendBinary(item.id, opts);
      let version: string | null = null;
      if (found) {
        try {
          const res = await this.runner.run(found.path, buildVersionArgs(), { timeoutMs: 8_000 });
          const parsed = parseVersionOutput(res.stdout || res.stderr);
          version = parsed.versionRaw !== 'unknown' ? parsed.versionRaw : null;
        } catch {
          version = null;
        }
      }
      const isActive = Boolean(
        activeBinary &&
          found &&
          (activeBinary.path.toLowerCase() === found.path.toLowerCase() ||
            (item.id === 'ccswap' && activeBinary.kind === 'ccswap') ||
            (item.id === 'claude-swap' && activeBinary.isLegacyBinary)),
      );
      backends.push({
        id: item.id,
        name: item.name,
        tagline: item.tagline,
        repoUrl: item.repoUrl,
        recommended: item.recommended,
        installed: found !== null,
        active: isActive,
        path: found?.path ?? null,
        version,
      });
    }

    return {
      backends,
      packageManager: pkgMgr?.kind ?? null,
      packageManagerBinary: pkgMgr,
    };
  }

  planBackendInstall(
    backend: CliBackendId,
    discoveryOptions: DiscoverBinaryOptions = {},
  ): InstallBackendPlan {
    const pkgMgr = detectPackageManager({ platform: this.platform, ...discoveryOptions });
    return planBackendInstall(backend, pkgMgr);
  }

  async executeBackendInstall(
    plan: InstallBackendPlan,
  ): Promise<{ success: boolean; output: string; error: string | null }> {
    const res = await executeBackendInstall(this.runner, plan);
    if (res.success) {
      this.invalidateCache();
    }
    return res;
  }
}
