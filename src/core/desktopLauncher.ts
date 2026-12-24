import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export interface InstalledAppEntry {
  name: string;
  launchTarget: string;
  detail: string;
}

const SHELL_APPS_FOLDER_RE = /^shell:appsfolder[\\/]/i;
const HELPER_EXE_RE =
  /(?:askpass|proxy|make-data|native-host|command-runner|taskbar|crashpad|updater)/i;

/**
 * Checks whether an executable path exists, including Windows Store/MSIX
 * App Execution Alias reparse points where `fs.existsSync` returns false
 * even though `fs.lstatSync` and `spawn` work.
 */
export function defaultPathExists(targetPath: string): boolean {
  const trimmed = targetPath.trim();
  if (!trimmed) {
    return false;
  }
  if (SHELL_APPS_FOLDER_RE.test(trimmed)) {
    return true;
  }
  if (fs.existsSync(trimmed)) {
    return true;
  }
  try {
    fs.lstatSync(trimmed);
    return true;
  } catch {
    return false;
  }
}

function findAliasInSubdir(
  windowsAppsDir: string,
  dirPattern: RegExp,
  exeName: string,
  exists: (p: string) => boolean,
): string | null {
  try {
    for (const entry of fs.readdirSync(windowsAppsDir, { withFileTypes: true })) {
      if (!entry.isDirectory() || !dirPattern.test(entry.name)) {
        continue;
      }
      const candidate = path.join(windowsAppsDir, entry.name, exeName);
      if (exists(candidate)) {
        return candidate;
      }
    }
  } catch {
    // Ignore unreadable directory.
  }
  return null;
}

export type ClaudeDesktopKind = 'custom' | 'squirrel' | 'msix' | 'macos-app';
export type DesktopAppKind = ClaudeDesktopKind | 'desktop-app';

export interface DetectedClaudeDesktop {
  kind: ClaudeDesktopKind;
  path: string;
}

export interface DetectedDesktopApp {
  kind: DesktopAppKind;
  path: string;
}

export interface DetectClaudeDesktopOptions {
  configuredPath?: string;
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  homeDir?: string;
  existsSync?: (p: string) => boolean;
}

const EXACT_STRIPPED_ENV_KEYS = new Set([
  'ELECTRON_RUN_AS_NODE',
  'ELECTRON_NO_ATTACH_CONSOLE',
  'NODE_OPTIONS',
  'CLAUDE_CONFIG_DIR',
  'CLAUDE_CODE_OAUTH_TOKEN',
  'CLAUDE_CODE_ENTRYPOINT',
]);

/**
 * Removes VS Code / Electron host variables and CLI auth overrides so GUI
 * Electron apps launch normally instead of starting as headless Node processes
 * or inheriting the wrong CLI token.
 */
export function buildCleanDesktopEnv(
  baseEnv: NodeJS.ProcessEnv = process.env,
): NodeJS.ProcessEnv {
  const clean: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(baseEnv)) {
    const upper = key.toUpperCase();
    if (EXACT_STRIPPED_ENV_KEYS.has(upper) || upper.startsWith('VSCODE_')) {
      continue;
    }
    clean[key] = value;
  }
  return clean;
}

function detectFirstExisting(
  candidates: Array<{ kind: DesktopAppKind; path: string }>,
  exists: (p: string) => boolean,
): DetectedDesktopApp | null {
  for (const item of candidates) {
    if (item.path && exists(item.path)) {
      return item;
    }
  }
  return null;
}

export function detectClaudeDesktop(
  options: DetectClaudeDesktopOptions = {},
): DetectedClaudeDesktop | null {
  const exists = options.existsSync ?? defaultPathExists;
  const platform = options.platform ?? process.platform;
  const env = options.env ?? process.env;
  const home = options.homeDir ?? os.homedir();

  const configured = options.configuredPath?.trim();
  if (configured && exists(configured)) {
    return { kind: 'custom', path: configured };
  }

  if (platform === 'win32') {
    const localAppData = env.LOCALAPPDATA || path.join(home, 'AppData', 'Local');
    const squirrel = path.join(localAppData, 'AnthropicClaude', 'claude.exe');
    if (exists(squirrel)) {
      return { kind: 'squirrel', path: squirrel };
    }
    const windowsApps = path.join(localAppData, 'Microsoft', 'WindowsApps');
    const msix = path.join(windowsApps, 'claude-desktop.exe');
    if (exists(msix)) {
      return { kind: 'msix', path: msix };
    }
    if (!options.existsSync) {
      const subAlias = findAliasInSubdir(windowsApps, /^Claude_/i, 'claude-desktop.exe', exists);
      if (subAlias) {
        return { kind: 'msix', path: subAlias };
      }
    }
    return null;
  }

  if (platform === 'darwin') {
    const macApp = '/Applications/Claude.app/Contents/MacOS/Claude';
    if (exists(macApp)) {
      return { kind: 'macos-app', path: macApp };
    }
    return null;
  }

  return null;
}

export function detectCodexDesktop(
  options: DetectClaudeDesktopOptions = {},
): DetectedDesktopApp | null {
  const exists = options.existsSync ?? defaultPathExists;
  const platform = options.platform ?? process.platform;
  const env = options.env ?? process.env;
  const home = options.homeDir ?? os.homedir();

  const configured = options.configuredPath?.trim();
  if (configured && exists(configured)) {
    return { kind: 'custom', path: configured };
  }

  if (platform === 'win32') {
    const localAppData = env.LOCALAPPDATA || path.join(home, 'AppData', 'Local');
    const windowsApps = path.join(localAppData, 'Microsoft', 'WindowsApps');
    const found = detectFirstExisting(
      [
        {
          kind: 'msix',
          path: path.join(windowsApps, 'chatgpt-desktop.exe'),
        },
        {
          kind: 'squirrel',
          path: path.join(localAppData, 'Programs', 'ChatGPT', 'ChatGPT.exe'),
        },
        {
          kind: 'squirrel',
          path: path.join(localAppData, 'Programs', 'Codex', 'Codex.exe'),
        },
      ],
      exists,
    );
    if (found) {
      return found;
    }
    if (!options.existsSync) {
      const subAlias = findAliasInSubdir(
        windowsApps,
        /^OpenAI\.Codex_/i,
        'chatgpt-desktop.exe',
        exists,
      );
      if (subAlias) {
        return { kind: 'msix', path: subAlias };
      }
    }
    return null;
  }

  if (platform === 'darwin') {
    return detectFirstExisting(
      [
        { kind: 'macos-app', path: '/Applications/ChatGPT.app/Contents/MacOS/ChatGPT' },
        { kind: 'macos-app', path: '/Applications/Codex.app/Contents/MacOS/Codex' },
      ],
      exists,
    );
  }

  return null;
}

/**
 * Antigravity ships two programs. The app shares the CLI's login; the IDE keeps its own.
 * `agy` itself is a console program: starting it here would open nothing the user can see.
 */
function detectAgyProgram(kind: 'app' | 'ide', options: DetectClaudeDesktopOptions): DetectedDesktopApp | null {
  const exists = options.existsSync ?? defaultPathExists;
  const platform = options.platform ?? process.platform;
  const env = options.env ?? process.env;
  const home = options.homeDir ?? os.homedir();
  const name = kind === 'ide' ? 'Antigravity IDE' : 'Antigravity';

  // One setting covers both programs, so the file name decides which one it is for.
  const configured = options.configuredPath?.trim();
  if (configured && !/[\\/]agy(\.exe)?$/i.test(configured) && exists(configured)) {
    if (/antigravity[ -]ide/i.test(configured) === (kind === 'ide')) {
      return { kind: 'custom', path: configured };
    }
  }

  if (platform === 'win32') {
    const roots = [
      path.join(env.LOCALAPPDATA || path.join(home, 'AppData', 'Local'), 'Programs'),
      env.ProgramFiles || 'C:\\Program Files',
    ];
    return detectFirstExisting(
      roots.map((root) => ({ kind: 'desktop-app' as const, path: path.join(root, name, `${name}.exe`) })),
      exists,
    );
  }

  if (platform === 'darwin') {
    return detectFirstExisting(
      [name, 'Electron'].map((exe) => ({
        kind: 'macos-app' as const,
        path: `/Applications/${name}.app/Contents/MacOS/${exe}`,
      })),
      exists,
    );
  }

  const command = kind === 'ide' ? 'antigravity-ide' : 'antigravity';
  const dirs = (env.PATH || '').split(':').map((dir) => dir.trim()).filter(Boolean);
  return detectFirstExisting(
    dirs.map((dir) => ({ kind: 'desktop-app' as const, path: path.join(dir, command) })),
    exists,
  );
}

export function detectAgyDesktop(options: DetectClaudeDesktopOptions = {}): DetectedDesktopApp | null {
  return detectAgyProgram('app', options);
}

export function detectAgyIde(options: DetectClaudeDesktopOptions = {}): DetectedDesktopApp | null {
  return detectAgyProgram('ide', options);
}

/** Named after the account, not its number, which another account can take over later. */
export function getAgyIdeProfileDir(
  email: string,
  options: { platform?: NodeJS.Platform; env?: NodeJS.ProcessEnv; homeDir?: string } = {},
): string {
  const platform = options.platform ?? process.platform;
  const env = options.env ?? process.env;
  const home = options.homeDir ?? os.homedir();
  const folder = email.toLowerCase().replace(/[^a-z0-9._@-]/g, '_');
  return platform === 'win32'
    ? path.join(env.LOCALAPPDATA || path.join(home, 'AppData', 'Local'), 'SwapDeck', 'antigravity-ide', folder)
    : path.join(home, '.swapdeck', 'antigravity-ide', folder);
}

/** Account of a profile made by `getAgyIdeProfileDir`, from any path inside it. */
export function agyIdeProfileEmail(pathInside: string): string | null {
  return /[\\/]\.?swapdeck[\\/]antigravity-ide[\\/]([^\\/]+@[^\\/]+)[\\/]/i.exec(pathInside)?.[1] ?? null;
}

export function launchAgyIdeDirect(
  executablePath: string,
  profileDir: string,
  workspaceFolder: string | null,
): { pid: number | null } {
  fs.mkdirSync(profileDir, { recursive: true });
  return launchDesktopAppDirect(executablePath, [
    `--user-data-dir=${profileDir}`,
    ...(workspaceFolder ? [workspaceFolder] : []),
  ]);
}

export function getDesktopProfileDir(
  accountNumber: number,
  options: {
    provider?: 'claude' | 'codex';
    platform?: NodeJS.Platform;
    env?: NodeJS.ProcessEnv;
    homeDir?: string;
  } = {},
): string {
  const provider = options.provider ?? 'claude';
  const platform = options.platform ?? process.platform;
  const env = options.env ?? process.env;
  const home = options.homeDir ?? os.homedir();
  const folder = `account-${accountNumber}`;
  if (platform === 'win32') {
    const localAppData = env.LOCALAPPDATA || path.join(home, 'AppData', 'Local');
    const unvirtualizedRoot = provider === 'codex' ? 'OpenAI' : 'Claude-Data';
    return path.join(localAppData, unvirtualizedRoot, 'SwapDeck', folder);
  }
  return path.join(home, '.swapdeck', `${provider}-desktop`, folder);
}

export function isDesktopProfileEmpty(profileDir: string): boolean {
  try {
    return !fs.existsSync(profileDir) || fs.readdirSync(profileDir).length === 0;
  } catch {
    return false;
  }
}

export function launchDesktopAppDirect(
  executablePath: string,
  args: string[],
  baseEnv: NodeJS.ProcessEnv = process.env,
): { pid: number | null } {
  const trimmed = executablePath.trim();
  if (SHELL_APPS_FOLDER_RE.test(trimmed)) {
    const child = spawn('explorer.exe', [trimmed], {
      detached: true,
      stdio: 'ignore',
      windowsHide: false,
      env: buildCleanDesktopEnv(baseEnv),
    });
    child.on('error', () => {});
    child.unref();
    return { pid: child.pid ?? null };
  }
  const child = spawn(executablePath, args, {
    detached: true,
    stdio: 'ignore',
    windowsHide: false,
    env: buildCleanDesktopEnv(baseEnv),
  });
  // A missing file is reported later as an event, which would otherwise crash the host.
  child.on('error', () => {});
  child.unref();
  return { pid: child.pid ?? null };
}

/**
 * Lists installed desktop/Start-Menu apps so users can search by app name
 * instead of hunting for `.exe` files manually.
 */
export function listInstalledApps(
  options: { platform?: NodeJS.Platform; env?: NodeJS.ProcessEnv } = {},
): Promise<InstalledAppEntry[]> {
  const platform = options.platform ?? process.platform;
  const env = options.env ?? process.env;

  if (platform === 'win32') {
    const localAppData = env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
    const windowsAppsDir = path.join(localAppData, 'Microsoft', 'WindowsApps');
    return new Promise((resolve) => {
      execFile(
        'powershell.exe',
        [
          '-NoProfile',
          '-NonInteractive',
          '-Command',
          'Get-StartApps | Sort-Object Name | Select-Object Name, AppID | ConvertTo-Json -Compress',
        ],
        { timeout: 8000, windowsHide: true, maxBuffer: 4 * 1024 * 1024 },
        (err, stdout) => {
          if (err || !stdout.trim()) {
            resolve([]);
            return;
          }
          try {
            const parsed = JSON.parse(stdout.trim()) as
              | Array<{ Name?: string; AppID?: string }>
              | { Name?: string; AppID?: string };
            const rows = Array.isArray(parsed) ? parsed : [parsed];
            const seen = new Set<string>();
            const entries: InstalledAppEntry[] = [];

            for (const row of rows) {
              const name = (row.Name ?? '').trim();
              const appId = (row.AppID ?? '').trim();
              if (!name || !appId) {
                continue;
              }

              let launchTarget = `shell:AppsFolder\\${appId}`;
              let detail = 'Start Menu App';

              if (/\.exe$/i.test(appId) && defaultPathExists(appId)) {
                launchTarget = appId;
                detail = appId;
              } else if (appId.includes('!')) {
                const pkgFamily = appId.split('!')[0];
                const pkgDir = path.join(windowsAppsDir, pkgFamily);
                try {
                  const exes = fs
                    .readdirSync(pkgDir)
                    .filter((f) => /\.exe$/i.test(f) && !HELPER_EXE_RE.test(f));
                  if (exes.length > 0) {
                    launchTarget = path.join(pkgDir, exes[0]);
                    detail = launchTarget;
                  } else {
                    detail = `Windows Start App (${appId})`;
                  }
                } catch {
                  detail = `Windows Start App (${appId})`;
                }
              }

              const dedupKey = `${name}::${launchTarget}`;
              if (seen.has(dedupKey)) {
                continue;
              }
              seen.add(dedupKey);
              entries.push({ name, launchTarget, detail });
            }

            resolve(entries);
          } catch {
            resolve([]);
          }
        },
      );
    });
  }

  if (platform === 'darwin') {
    const dirs = ['/Applications', path.join(os.homedir(), 'Applications')];
    const entries: InstalledAppEntry[] = [];
    for (const dir of dirs) {
      try {
        for (const item of fs.readdirSync(dir)) {
          if (!item.endsWith('.app')) continue;
          const base = item.slice(0, -4);
          const appPath = path.join(dir, item);
          const innerBin = path.join(appPath, 'Contents', 'MacOS', base);
          const launchTarget = defaultPathExists(innerBin) ? innerBin : appPath;
          entries.push({ name: base, launchTarget, detail: appPath });
        }
      } catch {
        continue;
      }
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    return Promise.resolve(entries);
  }

  return Promise.resolve([]);
}

export function launchClaudeDesktopDirect(
  executablePath: string,
  profileDir: string,
): { pid: number | null } {
  fs.mkdirSync(profileDir, { recursive: true });
  return launchDesktopAppDirect(executablePath, [`--user-data-dir=${profileDir}`]);
}

export function launchCodexDesktopDirect(
  executablePath: string,
  profileDir: string,
): { pid: number | null } {
  fs.mkdirSync(profileDir, { recursive: true });
  return launchDesktopAppDirect(executablePath, [`--user-data-dir=${profileDir}`]);
}

export function launchAgyAppDirect(executablePath: string): { pid: number | null } {
  return launchDesktopAppDirect(executablePath, []);
}
