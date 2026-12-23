import { existsSync as nodeExistsSync } from 'node:fs';
import { homedir as nodeHomedir } from 'node:os';
import { posix, win32 } from 'node:path';
import type { AiToolStatus, BinaryKind, CliBackendId, DetectedBinary } from './types.ts';

export interface DiscoverBinaryOptions {
  configuredPath?: string;
  platform?: NodeJS.Platform;
  env?: Record<string, string | undefined>;
  homeDir?: string;
  existsSync?: (targetPath: string) => boolean;
}

const CANDIDATE_NAMES: ReadonlyArray<{ base: string; kind: BinaryKind; isLegacyBinary: boolean }> = [
  { base: 'ccswap', kind: 'ccswap', isLegacyBinary: false },
  { base: 'claude-swap', kind: 'claude-swap', isLegacyBinary: true },
  { base: 'cswap', kind: 'cswap', isLegacyBinary: true },
];

function pathsFor(platform: NodeJS.Platform) {
  return platform === 'win32' ? win32 : posix;
}

export function inferBinaryKind(filePath: string, platform: NodeJS.Platform = process.platform): { kind: BinaryKind; isLegacyBinary: boolean } {
  const lower = pathsFor(platform).basename(filePath).toLowerCase().replace(/\.(exe|cmd|bat)$/i, '');
  if (lower === 'ccswap') {
    return { kind: 'ccswap', isLegacyBinary: false };
  }
  if (lower === 'claude-swap') {
    return { kind: 'claude-swap', isLegacyBinary: true };
  }
  if (lower === 'cswap') {
    return { kind: 'cswap', isLegacyBinary: true };
  }
  return { kind: 'custom', isLegacyBinary: false };
}

function executableExtensions(platform: NodeJS.Platform): string[] {
  if (platform === 'win32') {
    return ['.exe', '.cmd', '.bat', ''];
  }
  return [''];
}

function knownDirectories(platform: NodeJS.Platform, homeDir: string, env: Record<string, string | undefined>): string[] {
  const { join } = pathsFor(platform);
  if (platform === 'win32') {
    const dirs = [join(homeDir, '.local', 'bin')];
    if (env.LOCALAPPDATA) {
      dirs.push(join(env.LOCALAPPDATA, 'hermes', 'bin'));
    }
    return dirs;
  }
  return [join(homeDir, '.local', 'bin'), '/opt/homebrew/bin', '/usr/local/bin'];
}

function findNamedCandidates(
  candidates: ReadonlyArray<{ base: string; kind: BinaryKind; isLegacyBinary: boolean }>,
  options: DiscoverBinaryOptions,
): DetectedBinary | null {
  const platform = options.platform ?? process.platform;
  const env = options.env ?? process.env;
  const homeDir = options.homeDir ?? nodeHomedir();
  const exists = options.existsSync ?? nodeExistsSync;
  const { delimiter, join } = pathsFor(platform);

  const pathEnv = env.PATH ?? env.Path ?? '';
  const pathDirs = pathEnv
    .split(delimiter)
    .map((dir) => dir.trim())
    .filter((dir) => dir.length > 0);
  const exts = executableExtensions(platform);

  for (const candidate of candidates) {
    for (const dir of pathDirs) {
      for (const ext of exts) {
        const fullPath = join(dir, `${candidate.base}${ext}`);
        if (exists(fullPath)) {
          return {
            path: fullPath,
            kind: candidate.kind,
            isLegacyBinary: candidate.isLegacyBinary,
            source: 'path',
          };
        }
      }
    }
  }

  const fallbackDirs = knownDirectories(platform, homeDir, env);
  for (const candidate of candidates) {
    for (const dir of fallbackDirs) {
      for (const ext of exts) {
        const fullPath = join(dir, `${candidate.base}${ext}`);
        if (exists(fullPath)) {
          return {
            path: fullPath,
            kind: candidate.kind,
            isLegacyBinary: candidate.isLegacyBinary,
            source: 'known-location',
          };
        }
      }
    }
  }

  return null;
}

export function discoverBackendBinary(
  backend: CliBackendId,
  options: DiscoverBinaryOptions = {},
): DetectedBinary | null {
  const candidates =
    backend === 'ccswap'
      ? CANDIDATE_NAMES.filter((c) => c.base === 'ccswap')
      : CANDIDATE_NAMES.filter((c) => c.base === 'claude-swap' || c.base === 'cswap');
  return findNamedCandidates(candidates, options);
}

export function detectPackageManager(
  options: DiscoverBinaryOptions = {},
): { kind: 'uv' | 'pipx'; path: string } | null {
  const platform = options.platform ?? process.platform;
  const env = options.env ?? process.env;
  const homeDir = options.homeDir ?? nodeHomedir();
  const exists = options.existsSync ?? nodeExistsSync;
  const { delimiter, join } = pathsFor(platform);

  const pathDirs = (env.PATH ?? env.Path ?? '')
    .split(delimiter)
    .map((dir) => dir.trim())
    .filter((dir) => dir.length > 0);
  const dirs = [...pathDirs, ...knownDirectories(platform, homeDir, env)];
  const exts = executableExtensions(platform);

  for (const kind of ['uv', 'pipx'] as const) {
    for (const dir of dirs) {
      for (const ext of exts) {
        const fullPath = join(dir, `${kind}${ext}`);
        if (exists(fullPath)) {
          return { kind, path: fullPath };
        }
      }
    }
  }
  return null;
}

export function isForeignOsPath(targetPath: string, platform: NodeJS.Platform = process.platform): boolean {
  const trimmed = targetPath.trim();
  if (!trimmed) {
    return false;
  }
  if (platform === 'win32') {
    return trimmed.startsWith('/');
  }
  return /^[a-zA-Z]:[\\/]/.test(trimmed);
}

function extraAgyDirs(
  platform: NodeJS.Platform,
  homeDir: string,
  env: Record<string, string | undefined>,
): string[] {
  const { join } = pathsFor(platform);
  const dirs = [join(homeDir, '.gemini', 'bin')];
  if (platform === 'win32') {
    dirs.unshift(join(env.LOCALAPPDATA ?? join(homeDir, 'AppData', 'Local'), 'agy', 'bin'));
  }
  return dirs;
}

export function discoverAiTools(options: DiscoverBinaryOptions = {}): AiToolStatus[] {
  const platform = options.platform ?? process.platform;
  const env = options.env ?? process.env;
  const homeDir = options.homeDir ?? nodeHomedir();
  const exists = options.existsSync ?? nodeExistsSync;
  const { delimiter, join } = pathsFor(platform);

  const pathDirs = (env.PATH ?? env.Path ?? '')
    .split(delimiter)
    .map((dir) => dir.trim())
    .filter((dir) => dir.length > 0);
  const extraDirs = [...knownDirectories(platform, homeDir, env)];
  if (platform === 'win32' && env.APPDATA) {
    extraDirs.push(join(env.APPDATA, 'npm'));
  }
  const allDirs = [...pathDirs, ...extraDirs];
  const exts = platform === 'win32' ? ['.exe', '.cmd', '.ps1', '.bat', ''] : [''];

  const findOne = (base: string): string | null => {
    for (const dir of allDirs) {
      for (const ext of exts) {
        const candidate = join(dir, `${base}${ext}`);
        if (exists(candidate)) {
          return candidate;
        }
      }
    }
    return null;
  };

  const claudePath = findOne('claude');
  const codexPath = findOne('codex');
  // The VS Code extension brings its own copy under ~/.gemini/bin.
  extraAgyDirs(platform, homeDir, env).forEach((dir) => allDirs.push(dir));
  const agyPath = findOne('agy');

  return [
    {
      id: 'claude',
      name: 'Claude Code',
      installed: claudePath !== null,
      path: claudePath,
      installCommand:
        platform === 'win32'
          ? 'irm https://claude.ai/install.ps1 | iex'
          : 'curl -fsSL https://claude.ai/install.sh | bash',
    },
    {
      id: 'codex',
      name: 'Codex CLI',
      installed: codexPath !== null,
      path: codexPath,
      installCommand: 'npm install -g @openai/codex',
    },
    {
      id: 'agy',
      name: 'Antigravity CLI',
      installed: agyPath !== null,
      path: agyPath,
      installCommand:
        platform === 'win32'
          ? 'irm https://antigravity.google/cli/install.ps1 | iex'
          : 'curl -fsSL https://antigravity.google/cli/install.sh | bash',
    },
  ];
}

export function discoverBinary(options: DiscoverBinaryOptions = {}): DetectedBinary | null {
  const platform = options.platform ?? process.platform;
  const exists = options.existsSync ?? nodeExistsSync;
  const configured = options.configuredPath?.trim();
  if (configured && !isForeignOsPath(configured, platform)) {
    if (exists(configured)) {
      const { kind, isLegacyBinary } = inferBinaryKind(configured, platform);
      return { path: configured, kind, isLegacyBinary, source: 'configured' };
    }
    return null;
  }
  return findNamedCandidates(CANDIDATE_NAMES, options);
}
