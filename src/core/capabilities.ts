import type { CliRunner } from './cliRunner.ts';
import { buildHelpArgs, buildVersionArgs } from './commands.ts';
import type {
  CliCapabilities,
  CompatibilityGap,
  CompatibilityReport,
  DetectedBinary,
  ProviderCapabilities,
} from './types.ts';
import { classifyCompatibilityTier, compatibilityTierLabel, losesRenewedLogins, parseVersionOutput } from './version.ts';

function hasWord(text: string, token: string): boolean {
  const escaped = token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(?:^|[\\s,|(\\[{/])${escaped}(?:$|[\\s,|)\\]}/:])`, 'im').test(text);
}

/**
 * Extracts subcommand names strictly from the `Commands:` block of `--help`,
 * never from prose inside `options:` descriptions (e.g. "since these tokens carry...").
 */
export function extractSubcommandsFromHelp(helpText: string): Set<string> {
  const lines = helpText.split(/\r?\n/);
  const blockLines: string[] = [];
  let inCommands = false;

  for (const line of lines) {
    if (!inCommands) {
      if (/^\s*commands\s*:/i.test(line)) {
        inCommands = true;
      }
      continue;
    }
    if (/^\s*(?:options|aliases|flags combine|display quota)\b/i.test(line)) {
      break;
    }
    blockLines.push(line);
  }

  const targetLines = blockLines.length > 0 ? blockLines : lines;
  const prefixed = new Set<string>();
  for (const line of targetLines) {
    const m = /^\s*(?:ccswap|claude-swap|cswap)\s+([a-z0-9-]+)\b/i.exec(line);
    if (m) {
      prefixed.add(m[1].toLowerCase());
    }
  }
  if (prefixed.size > 0) {
    return prefixed;
  }

  // Fallback for compact synthetic help stubs with no binary prefix inside `Commands:`.
  const fallback = new Set<string>();
  for (const line of blockLines) {
    for (const token of line.split(/[\s,|()\[\]{}/:]+/)) {
      const clean = token.trim().toLowerCase();
      if (/^[a-z][a-z0-9-]*$/.test(clean)) {
        fallback.add(clean);
      }
    }
  }
  return fallback;
}

export function detectCapabilitiesFromHelp(helpText: string): CliCapabilities {
  const commands = extractSubcommandsFromHelp(helpText);
  const switchStrategies: string[] = [];
  if (hasWord(helpText, 'best')) {
    switchStrategies.push('best');
  }
  if (hasWord(helpText, 'next-available')) {
    switchStrategies.push('next-available');
  }
  if (hasWord(helpText, 'consume-first')) {
    switchStrategies.push('consume-first');
  }

  return {
    list: commands.has('list'),
    status: commands.has('status'),
    switch: commands.has('switch'),
    switchStrategies,
    add: commands.has('add'),
    addTokenStdin: commands.has('add-token'),
    remove: commands.has('remove'),
    disableEnable: commands.has('disable') && commands.has('enable'),
    standby: commands.has('standby'),
    alias: commands.has('alias'),
    move: commands.has('move'),
    relogin: commands.has('relogin'),
    login: commands.has('login'),
    runSession: commands.has('run'),
    rc: commands.has('rc'),
    auto: commands.has('auto'),
    config: commands.has('config'),
    configJson: commands.has('config') && helpText.includes('--json'),
    history: commands.has('history'),
    tokens: commands.has('tokens'),
    threshold: commands.has('threshold'),
    priority: commands.has('priority'),
    map: commands.has('map'),
    desktop: commands.has('desktop'),
    unclaimed: commands.has('unclaimed'),
    hub: commands.has('hub'),
    guard: commands.has('guard'),
    upgrade: commands.has('upgrade') || commands.has('update'),
    exportImport: commands.has('export') && commands.has('import'),
    codex: commands.has('codex'),
    codexRedeemReset: hasWord(helpText, 'redeem-reset') || commands.has('codex'),
    agy: commands.has('agy'),
    opencodeUltra: hasWord(helpText, 'opencode-ultra'),
    sortFlag: helpText.includes('--sort'),
    usableFirstFlag: helpText.includes('--usable-first'),
    tokenStatusFlag: helpText.includes('--token-status'),
    providers: {},
  };
}

export function mergeProviderCapabilities(
  capabilities: CliCapabilities,
  providerCapsMap: Record<string, ProviderCapabilities>,
): CliCapabilities {
  return {
    ...capabilities,
    providers: {
      ...capabilities.providers,
      ...providerCapsMap,
    },
  };
}

export function buildCompatibilityGaps(
  binary: DetectedBinary,
  tier: CompatibilityReport['tier'],
  capabilities: CliCapabilities,
  platform: NodeJS.Platform,
): CompatibilityGap[] {
  const gaps: CompatibilityGap[] = [
    {
      id: 'interactive-auth',
      severity: 'limitation',
      title: 'Browser sign-in opens in a VS Code terminal',
      detail:
        'Sign-in pages and live CLI chats open in a VS Code terminal rather than inside the sidebar.',
    },
    {
      id: 'credential-safety-exclusions',
      severity: 'info',
      title: 'Full data wipe commands stay blocked',
      detail:
        'Commands that wipe all data (purge) or dump raw provider keys stay blocked for safety. Moving accounts always asks confirmation first and supports password locking.',
    },
  ];

  if (platform !== 'darwin' && capabilities.agy) {
    gaps.push({
      id: 'agy-native-switch',
      severity: 'info',
      title: 'SwapDeck switches Antigravity itself on this system',
      detail:
        'ccswap reaches the Antigravity login only on a Mac or over SSH, so here SwapDeck reads and writes it in the system keyring. Running `ccswap agy switch` in a terminal may still fail.',
    });
  }

  if (platform === 'win32') {
    gaps.push({
      id: 'windows-self-upgrade',
      severity: 'warning',
      title: 'How CLI updates work on Windows',
      detail:
        'Windows locks running .exe files, so SwapDeck pauses Auto-Switch and updates the CLI through uv or pipx after you confirm.',
    });
  } else {
    gaps.push({
      id: 'macos-launchd',
      severity: 'info',
      title: 'Background daemon service install is macOS launchd only',
      detail:
        'Automatic background service installation (--install-service) is only provided by ccswap on macOS; other platforms can run `auto --once` on demand.',
    });
  }

  if (binary.isLegacyBinary || tier === 'legacy-compatible') {
    const missing: string[] = [];
    if (!capabilities.codex) missing.push('Codex');
    if (!capabilities.agy) missing.push('Antigravity');
    if (!capabilities.opencodeUltra) missing.push('OpenCode Ultra');
    if (!capabilities.standby) missing.push('standby');
    if (!capabilities.history) missing.push('history');
    if (!capabilities.relogin) missing.push('relogin (falls back to login)');
    if (missing.length > 0) {
      gaps.push({
        id: 'legacy-feature-gaps',
        severity: 'warning',
        title: 'Legacy binary detected (claude-swap/cswap)',
        detail: `This older release does not advertise newer ccswap features: ${missing.join(', ')}. Install errhythm/ccswap (v1.9+) to unlock them.`,
      });
    }
  }

  if (tier === 'forward-unverified') {
    gaps.push({
      id: 'future-version-unverified',
      severity: 'warning',
      title: 'Newer CLI version (unverified)',
      detail:
        'This version is newer than the tested 1.8–1.15 range. Compatibility with unknown future releases is not guaranteed; new additive JSON fields are ignored safely, and new schema versions fail loudly.',
    });
  }

  if (tier === 'unsupported-schema') {
    gaps.push({
      id: 'unsupported-schema',
      severity: 'warning',
      title: 'Unsupported JSON schema version',
      detail:
        'The CLI emitted a schemaVersion greater than 1. Parsing stops loudly instead of guessing fields. Update the extension to match.',
    });
  }

  return gaps;
}

export async function probeCapabilities(
  runner: CliRunner,
  binary: DetectedBinary,
  platform: NodeJS.Platform = process.platform,
  schemaVersion: number | null = null,
): Promise<CompatibilityReport> {
  const [versionRes, helpRes] = await Promise.all([
    runner.run(binary.path, buildVersionArgs(), { timeoutMs: 10_000 }),
    runner.run(binary.path, buildHelpArgs(), { timeoutMs: 10_000 }),
  ]);

  const { versionRaw, parsed } = parseVersionOutput(versionRes.stdout || versionRes.stderr);
  const helpText = `${helpRes.stdout}\n${helpRes.stderr}`;
  const capabilities = detectCapabilitiesFromHelp(helpText);
  const tier = classifyCompatibilityTier(parsed, binary.kind, schemaVersion);
  const notices: string[] = [];

  if (versionRes.timedOut || helpRes.timedOut) {
    notices.push('CLI version or help probe timed out; some capabilities may appear disabled.');
  }
  if (binary.isLegacyBinary) {
    notices.push(`Detected legacy binary "${binary.kind}" (${binary.path}).`);
  }
  if (tier === 'forward-unverified') {
    notices.push(
      `Version ${versionRaw} is newer than tested versions (1.8–1.15). Run compatibility checks after upgrading.`,
    );
  }

  const gaps = buildCompatibilityGaps(binary, tier, capabilities, platform);

  return {
    binary,
    versionRaw,
    parsedVersion: parsed,
    losesRenewedLogins: losesRenewedLogins(parsed, binary.kind),
    schemaVersion,
    tier,
    tierLabel: compatibilityTierLabel(tier),
    platform,
    capabilities,
    notices,
    gaps,
    probedAt: new Date().toISOString(),
  };
}
