import { detectPackageManager, type DiscoverBinaryOptions } from './binaryDiscovery.ts';
import type { CliRunner } from './cliRunner.ts';
import { buildUpgradeArgs, buildVersionArgs } from './commands.ts';
import { redactSecrets } from './redactor.ts';
import type {
  CliBackendId,
  CliCapabilities,
  DetectedBinary,
  InstallBackendPlan,
  UpdateExecutionResult,
  UpdatePlan,
} from './types.ts';
import { parseVersionOutput } from './version.ts';

const ALLOWED_UPGRADE_PATTERNS: ReadonlyArray<{
  regex: RegExp;
  command: string;
  args: string[];
}> = [
  { regex: /\buv\s+tool\s+upgrade\s+ccswap\b/i, command: 'uv', args: ['tool', 'upgrade', 'ccswap'] },
  { regex: /\buv\s+tool\s+upgrade\s+claude-swap\b/i, command: 'uv', args: ['tool', 'upgrade', 'claude-swap'] },
  { regex: /\bpipx\s+upgrade\s+ccswap\b/i, command: 'pipx', args: ['upgrade', 'ccswap'] },
  { regex: /\bpipx\s+upgrade\s+claude-swap\b/i, command: 'pipx', args: ['upgrade', 'claude-swap'] },
];

function stripAnsi(text: string): string {
  return text.replace(/\x1b\[[0-9;]*m/g, '');
}

export function parseAllowlistedUpgradeCommand(
  text: string,
): { command: string; args: string[]; displayCommand: string } | null {
  const clean = stripAnsi(text);
  for (const candidate of ALLOWED_UPGRADE_PATTERNS) {
    if (candidate.regex.test(clean)) {
      return {
        command: candidate.command,
        args: [...candidate.args],
        displayCommand: [candidate.command, ...candidate.args].join(' '),
      };
    }
  }
  return null;
}

function extractHeldBackNotice(text: string): string | null {
  const lines = stripAnsi(text)
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => /cooldown|exclude-newer|held back/i.test(line));
  if (lines.length === 0) {
    return null;
  }
  return redactSecrets(lines.join(' '));
}

export async function planToolUpdate(
  runner: CliRunner,
  binary: DetectedBinary,
  currentVersion: string,
  _capabilities: CliCapabilities,
  platform: NodeJS.Platform = process.platform,
  discoveryOptions: DiscoverBinaryOptions = {},
): Promise<UpdatePlan> {
  const legacyMigrationNote = binary.isLegacyBinary
    ? `You are running legacy "${binary.kind}". Upgrading it stays on that package; to switch to the newer errhythm/ccswap line (multi-provider, history, standby), run "uv tool install ccswap" manually in a terminal.`
    : null;

  if (platform === 'win32') {
    // On Windows, `ccswap upgrade` prints the real uv/pipx command and exits 1 without modifying disk.
    const inspect = await runner.run(binary.path, buildUpgradeArgs(), { timeoutMs: 15_000 });
    const combined = `${inspect.stdout}\n${inspect.stderr}`;
    const parsedCmd = parseAllowlistedUpgradeCommand(combined);
    const heldBackNotice = extractHeldBackNotice(combined);

    if (parsedCmd) {
      const pkgMgr = detectPackageManager({ platform, ...discoveryOptions });
      const resolvedCommand =
        pkgMgr && pkgMgr.kind === parsedCmd.command ? pkgMgr.path : parsedCmd.command;
      return {
        currentVersion,
        binary,
        platform,
        canRunDirectly: true,
        command: resolvedCommand,
        args: parsedCmd.args,
        displayCommand: parsedCmd.displayCommand,
        reason:
          'On Windows, the CLI cannot replace its own running executable. Run the recommended package-manager command after confirmation.',
        legacyMigrationNote,
        heldBackNotice,
      };
    }

    const fallbackPkg = binary.isLegacyBinary ? 'claude-swap' : 'ccswap';
    return {
      currentVersion,
      binary,
      platform,
      canRunDirectly: false,
      command: 'uv',
      args: ['tool', 'upgrade', fallbackPkg],
      displayCommand: `uv tool upgrade ${fallbackPkg}`,
      reason:
        'Could not automatically detect an allowlisted upgrade command from the CLI output. Please run the upgrade command manually in a terminal.',
      legacyMigrationNote,
      heldBackNotice,
    };
  }

  return {
    currentVersion,
    binary,
    platform,
    canRunDirectly: true,
    command: binary.path,
    args: buildUpgradeArgs(),
    displayCommand: `${binary.path} upgrade`,
    reason: 'Runs the documented CLI self-upgrade command directly after your confirmation.',
    legacyMigrationNote,
    heldBackNotice: null,
  };
}

export async function executeToolUpdate(
  runner: CliRunner,
  plan: UpdatePlan,
): Promise<UpdateExecutionResult> {
  if (!plan.canRunDirectly) {
    return {
      success: false,
      beforeVersion: plan.currentVersion,
      afterVersion: null,
      changed: false,
      command: plan.displayCommand,
      output: '',
      error: plan.reason,
    };
  }

  const runRes = await runner.run(plan.command, plan.args, { timeoutMs: 120_000 });
  const output = redactSecrets(`${runRes.stdout}\n${runRes.stderr}`.trim());

  if (runRes.exitCode !== 0 || runRes.timedOut) {
    return {
      success: false,
      beforeVersion: plan.currentVersion,
      afterVersion: null,
      changed: false,
      command: plan.displayCommand,
      output,
      error: runRes.timedOut
        ? 'Update command timed out after 120s.'
        : `Update command exited with code ${runRes.exitCode}.`,
    };
  }

  // Re-probe the binary version on disk to honestly report whether an upgrade actually happened.
  const versionRes = await runner.run(plan.binary.path, buildVersionArgs(), { timeoutMs: 10_000 });
  const { versionRaw } = parseVersionOutput(versionRes.stdout || versionRes.stderr);
  const afterVersion = versionRes.exitCode === 0 && versionRaw !== 'unknown' ? versionRaw : null;
  const changed = afterVersion !== null && afterVersion !== plan.currentVersion;

  return {
    success: true,
    beforeVersion: plan.currentVersion,
    afterVersion,
    changed,
    command: plan.displayCommand,
    output,
    error: null,
  };
}

const ALLOWED_INSTALL_BACKENDS = new Set<CliBackendId>(['ccswap', 'claude-swap']);

export function planBackendInstall(
  backend: CliBackendId,
  pkgMgr: { kind: 'uv' | 'pipx'; path: string } | null,
): InstallBackendPlan {
  if (!ALLOWED_INSTALL_BACKENDS.has(backend)) {
    throw new Error(`Refusing to install unrecognized backend "${backend}".`);
  }
  if (!pkgMgr) {
    return {
      backend,
      canInstall: false,
      packageManager: null,
      command: 'uv',
      args: ['tool', 'install', backend],
      displayCommand: `uv tool install ${backend}`,
      reason: `Neither uv nor pipx was found on this machine. Install uv first, then run "uv tool install ${backend}".`,
    };
  }
  if (pkgMgr.kind === 'uv') {
    return {
      backend,
      canInstall: true,
      packageManager: 'uv',
      command: pkgMgr.path,
      args: ['tool', 'install', backend],
      displayCommand: `uv tool install ${backend}`,
      reason: `Installs ${backend} cleanly into an isolated uv tool environment. Existing accounts and credentials are not modified.`,
    };
  }
  return {
    backend,
    canInstall: true,
    packageManager: 'pipx',
    command: pkgMgr.path,
    args: ['install', backend],
    displayCommand: `pipx install ${backend}`,
    reason: `Installs ${backend} cleanly into an isolated pipx environment. Existing accounts and credentials are not modified.`,
  };
}

export async function executeBackendInstall(
  runner: CliRunner,
  plan: InstallBackendPlan,
): Promise<{ success: boolean; output: string; error: string | null }> {
  if (!plan.canInstall) {
    return { success: false, output: '', error: plan.reason };
  }
  const res = await runner.run(plan.command, plan.args, { timeoutMs: 180_000 });
  const output = redactSecrets(`${res.stdout}\n${res.stderr}`.trim());
  if (res.timedOut) {
    return { success: false, output, error: 'Install command timed out after 180s.' };
  }
  if (res.exitCode !== 0) {
    return {
      success: false,
      output,
      error: `Install command exited with code ${res.exitCode}.`,
    };
  }
  return { success: true, output, error: null };
}
