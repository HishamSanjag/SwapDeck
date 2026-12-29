import type { CliCapabilities, SortOrder } from './types.ts';

// Commands intentionally excluded to prevent leaking raw provider creds or destructively wiping all data.
const FORBIDDEN_TOP_LEVEL_COMMANDS = new Set([
  'export-cred',
  'purge',
]);

export class ForbiddenCommandError extends Error {
  constructor(command: string) {
    super(
      `Command "${command}" is intentionally blocked by SwapDeck safety policy (no raw credential dump or destructive purge).`,
    );
    this.name = 'ForbiddenCommandError';
  }
}

export function assertAllowedArgs(args: string[]): string[] {
  if (args.length === 0) {
    throw new Error('Refusing to invoke bare ccswap (opens interactive TUI). A subcommand is required.');
  }
  const first = args[0].toLowerCase();
  const second = args[1]?.toLowerCase();
  if (FORBIDDEN_TOP_LEVEL_COMMANDS.has(first)) {
    throw new ForbiddenCommandError(first);
  }
  if (first === 'opencode-ultra' && second === 'export-cred') {
    throw new ForbiddenCommandError('opencode-ultra export-cred');
  }
  return args;
}

function providerPrefix(provider: string): string[] {
  if (!provider || provider === 'claude') {
    return [];
  }
  return [provider];
}

export interface BuildListArgsOptions {
  provider?: string;
  sortOrder?: SortOrder;
  includeTokenStatus?: boolean;
  capabilities?: Partial<CliCapabilities>;
}

export function buildListArgs(options: BuildListArgsOptions = {}): string[] {
  const args: string[] = ['list', '--json'];
  if (options.provider && options.provider !== 'all') {
    args.push('--provider', options.provider);
  }
  if (options.sortOrder === 'usable-first' && (options.capabilities?.usableFirstFlag ?? true)) {
    args.push('--usable-first');
  } else if (options.sortOrder === 'reset' && options.capabilities?.sortFlag) {
    args.push('--sort', 'reset');
  }
  if (options.includeTokenStatus && (options.capabilities?.tokenStatusFlag ?? true)) {
    args.push('--token-status');
  }
  return assertAllowedArgs(args);
}

export function buildStatusArgs(provider?: string): string[] {
  return assertAllowedArgs([...providerPrefix(provider ?? 'claude'), 'status', '--json']);
}

export function buildSwitchArgs(
  provider: string,
  targetOrStrategy: { accountNumber: number } | { strategy: string },
): string[] {
  const args: string[] = [...providerPrefix(provider), 'switch'];
  if ('strategy' in targetOrStrategy) {
    args.push('--strategy', targetOrStrategy.strategy);
  } else {
    args.push(String(targetOrStrategy.accountNumber));
  }
  args.push('--json');
  return assertAllowedArgs(args);
}

export function buildForceSwitchArgs(provider: string, accountNumber: number): string[] {
  if (!provider || provider === 'claude') {
    return assertAllowedArgs(['switch', String(accountNumber), '--force', '--json']);
  }
  return buildSwitchArgs(provider, { accountNumber });
}

export function buildExportArgs(options: { account?: number | string; full?: boolean } = {}): string[] {
  const args: string[] = ['export', '-'];
  if (options.account !== undefined) {
    args.push('--account', String(options.account));
  }
  if (options.full) {
    args.push('--full');
  }
  return assertAllowedArgs(args);
}

export function buildImportArgs(options: { force?: boolean } = {}): string[] {
  const args: string[] = ['import', '-'];
  if (options.force) {
    args.push('--force');
  }
  return assertAllowedArgs(args);
}

export function buildAddArgs(
  provider: string,
  options: { slot?: number; alias?: string } = {},
): string[] {
  const args: string[] = [...providerPrefix(provider), 'add'];
  if (options.slot !== undefined) {
    args.push('--slot', String(options.slot));
  }
  if (options.alias && options.alias.trim().length > 0 && (!provider || provider === 'claude')) {
    args.push('--alias', options.alias.trim());
  }
  return assertAllowedArgs(args);
}

/**
 * Token values MUST NEVER appear in command-line arguments.
 * Always passes "-" so ccswap reads the secret strictly from stdin.
 */
export function buildAddTokenArgs(options: { slot?: number; email?: string } = {}): string[] {
  const args: string[] = ['add-token', '-'];
  if (options.slot !== undefined) {
    args.push('--slot', String(options.slot));
  }
  if (options.email && options.email.trim().length > 0) {
    args.push('--email', options.email.trim());
  }
  return assertAllowedArgs(args);
}

export function buildRemoveArgs(provider: string, target: number | string, assumeYes = true): string[] {
  const args: string[] = [...providerPrefix(provider), 'remove', String(target)];
  // Top-level Claude `remove` does not accept --yes (it reads [y/N] from stdin);
  // provider subcommands (`codex`, `agy`, `opencode-ultra`) accept --yes.
  if (assumeYes && Boolean(provider && provider !== 'claude')) {
    args.push('--yes');
  }
  return assertAllowedArgs(args);
}

export function buildToggleDisableArgs(
  provider: string,
  target: number | string,
  disable: boolean,
): string[] {
  const verb = disable ? 'disable' : 'enable';
  return assertAllowedArgs([...providerPrefix(provider), verb, String(target)]);
}

export function buildStandbyArgs(
  provider: string,
  target: number | string | null,
  unset = false,
): string[] {
  const args: string[] = [...providerPrefix(provider), 'standby'];
  if (target !== null) {
    args.push(String(target));
  }
  if (unset) {
    args.push('--unset');
  }
  return assertAllowedArgs(args);
}

export function buildAliasArgs(
  target: number | string,
  aliasOrUnset: string | { unset: true },
): string[] {
  if (typeof aliasOrUnset === 'object') {
    return assertAllowedArgs(['alias', String(target), '--unset']);
  }
  return assertAllowedArgs(['alias', String(target), aliasOrUnset.trim()]);
}

export function buildMoveArgs(from: number | string, toSlot: number): string[] {
  return assertAllowedArgs(['move', String(from), String(toSlot)]);
}

export function buildThresholdArgs(
  target: number | string,
  pctOrUnset: number | { unset: true },
): string[] {
  if (typeof pctOrUnset === 'object') {
    return assertAllowedArgs(['threshold', String(target), '--unset']);
  }
  return assertAllowedArgs(['threshold', String(target), String(pctOrUnset)]);
}

export function buildPriorityArgs(
  target: number | string,
  tierOrUnset: number | { unset: true },
): string[] {
  if (typeof tierOrUnset === 'object') {
    return assertAllowedArgs(['priority', String(target), '--unset']);
  }
  return assertAllowedArgs(['priority', String(target), String(Math.round(tierOrUnset))]);
}

export function buildMapArgs(target: number | string, dirPath?: string): string[] {
  const args: string[] = ['map', String(target)];
  if (dirPath && dirPath.trim().length > 0) {
    args.push(dirPath.trim());
  }
  return assertAllowedArgs(args);
}

export function buildUnmapArgs(dirPath?: string): string[] {
  const args: string[] = ['unmap'];
  if (dirPath && dirPath.trim().length > 0) {
    args.push(dirPath.trim());
  }
  return assertAllowedArgs(args);
}

export function buildDesktopArgs(target: number | string): string[] {
  return assertAllowedArgs(['desktop', String(target)]);
}

export function buildDesktopListArgs(): string[] {
  return assertAllowedArgs(['desktop']);
}

export function buildRcArgs(target: number | string): string[] {
  return assertAllowedArgs(['rc', String(target)]);
}

export function buildTokensArgs(hours = 24, useJson = true): string[] {
  const clamped = Math.max(1, Math.min(192, Math.round(hours)));
  const args: string[] = ['tokens', '--hours', String(clamped), '--limit', '0'];
  if (useJson) {
    args.push('--json');
  }
  return assertAllowedArgs(args);
}

export function buildCodexUsageArgs(): string[] {
  return assertAllowedArgs(['codex', 'usage', '--json']);
}

export function buildAgyUsageArgs(): string[] {
  return assertAllowedArgs(['agy', 'usage', '--json']);
}

export function buildRedeemResetArgs(target: number | string): string[] {
  return assertAllowedArgs(['codex', 'redeem-reset', String(target), '--yes', '--json']);
}

export function buildHistoryArgs(options: { days?: number; provider?: string } = {}): string[] {
  const args: string[] = ['history'];
  if (options.days !== undefined && Number.isFinite(options.days) && options.days > 0) {
    args.push('--days', String(Math.round(options.days)));
  }
  if (options.provider) {
    args.push('--provider', options.provider);
  }
  args.push('--json');
  return assertAllowedArgs(args);
}

export function buildConfigListArgs(useJson: boolean): string[] {
  const args: string[] = ['config', 'list'];
  if (useJson) {
    args.push('--json');
  }
  return assertAllowedArgs(args);
}

export function buildConfigSetArgs(key: string, value: string): string[] {
  return assertAllowedArgs(['config', 'set', key.trim(), value]);
}

export function buildConfigUnsetArgs(key: string): string[] {
  return assertAllowedArgs(['config', 'unset', key.trim()]);
}

export function buildAutoOnceArgs(provider: string, dryRun: boolean): string[] {
  const args: string[] = [...providerPrefix(provider), 'auto', '--once'];
  if (dryRun) {
    args.push('--dry-run');
  }
  args.push('--json');
  return assertAllowedArgs(args);
}

export function buildAutoLoopArgs(provider: string): string[] {
  return assertAllowedArgs([...providerPrefix(provider), 'auto', '--json']);
}

/** ccswap takes the numbers Claude Code gives its status line, and Auto-Switch then uses them. */
export function buildStatuslineArgs(): string[] {
  return assertAllowedArgs(['statusline']);
}

export function buildReloginArgs(target: number | string, capabilities: Pick<CliCapabilities, 'relogin'>): string[] {
  const verb = capabilities.relogin ? 'relogin' : 'login';
  return assertAllowedArgs([verb, String(target)]);
}

export function buildLoginArgs(provider: string): string[] {
  if (provider === 'opencode-ultra') {
    return assertAllowedArgs(['opencode-ultra', 'login']);
  }
  if (provider && provider !== 'claude') {
    return assertAllowedArgs([provider, 'add']);
  }
  return assertAllowedArgs(['login']);
}

export function buildRunSessionArgs(provider: string, target: number | string): string[] {
  return assertAllowedArgs([...providerPrefix(provider), 'run', String(target)]);
}

export function buildWarmupArgs(provider: string, accountNumber: number): string[] {
  if (provider === 'claude') {
    return assertAllowedArgs([
      'run',
      String(accountNumber),
      '--quiet',
      '--',
      '-p',
      'hi',
      '--model',
      'haiku',
      '--no-session-persistence',
    ]);
  }
  if (provider === 'codex') {
    return assertAllowedArgs([
      'codex',
      'run',
      String(accountNumber),
      '--',
      'exec',
      '--ephemeral',
      '--skip-git-repo-check',
      '--sandbox',
      'read-only',
      'hi',
    ]);
  }
  throw new Error('Warm up is supported for Claude Code and Codex accounts only.');
}

export function buildUnclaimedArgs(purgeId?: string): string[] {
  if (purgeId && purgeId.trim().length > 0) {
    return assertAllowedArgs(['unclaimed', '--purge', purgeId.trim()]);
  }
  return assertAllowedArgs(['unclaimed']);
}

export function buildHubStatusArgs(): string[] {
  return assertAllowedArgs(['hub', 'status']);
}

export function buildGuardStatusArgs(): string[] {
  return assertAllowedArgs(['guard', 'status']);
}

export function buildUpgradeArgs(): string[] {
  return assertAllowedArgs(['upgrade']);
}

export function buildHelpArgs(): string[] {
  return assertAllowedArgs(['--help']);
}

export function buildVersionArgs(): string[] {
  return assertAllowedArgs(['--version']);
}
