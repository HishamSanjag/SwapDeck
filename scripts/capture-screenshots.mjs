import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const rootDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const { version } = JSON.parse(readFileSync(join(rootDir, 'package.json'), 'utf8'));
const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';

const sidebarCss = readFileSync(join(rootDir, 'media', 'sidebar.css'), 'utf8');
const sidebarJs = readFileSync(join(rootDir, 'media', 'sidebar.js'), 'utf8');
const iconPngPath = join(rootDir, 'resources', 'icon.png');
let iconDataUri = '';

const outScreenshotsDir = join(rootDir, 'assets', 'screenshots');
mkdirSync(outScreenshotsDir, { recursive: true });
mkdirSync(join(rootDir, 'resources'), { recursive: true });

function buildBrandIconHtml() {
  return `<!DOCTYPE html>
<html>
<head>
<meta charset="UTF-8" />
<style>
  html, body {
    margin: 0;
    padding: 0;
    width: 256px;
    height: 256px;
    background: transparent;
    overflow: hidden;
  }
</style>
</head>
<body>
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 256 256" width="256" height="256" fill="none">
  <defs>
    <linearGradient id="bgGrad" x1="20" y1="12" x2="236" y2="248" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="#132930" />
      <stop offset="52%" stop-color="#0E1B20" />
      <stop offset="100%" stop-color="#0A1114" />
    </linearGradient>
    <radialGradient id="ambientGlow" cx="56%" cy="54%" r="54%">
      <stop offset="0%" stop-color="#10B981" stop-opacity="0.34" />
      <stop offset="48%" stop-color="#0EA5E9" stop-opacity="0.16" />
      <stop offset="100%" stop-color="#000000" stop-opacity="0" />
    </radialGradient>
    <linearGradient id="backCardGrad" x1="42" y1="88" x2="136" y2="212" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="#3B82F6" />
      <stop offset="55%" stop-color="#2563EB" />
      <stop offset="100%" stop-color="#1E3A5F" />
    </linearGradient>
    <linearGradient id="frontCardGrad" x1="94" y1="54" x2="216" y2="212" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="#34D399" />
      <stop offset="52%" stop-color="#10B981" />
      <stop offset="100%" stop-color="#0284C7" />
    </linearGradient>
    <linearGradient id="frontCardRim" x1="96" y1="56" x2="214" y2="210" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="#D1FAE5" stop-opacity="0.92" />
      <stop offset="45%" stop-color="#5EEAD4" stop-opacity="0.55" />
      <stop offset="100%" stop-color="#38BDF8" stop-opacity="0.7" />
    </linearGradient>
    <linearGradient id="arcGrad" x1="42" y1="68" x2="128" y2="20" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="#38BDF8" />
      <stop offset="100%" stop-color="#6EE7B7" />
    </linearGradient>
    <filter id="cardShadow" x="-25%" y="-25%" width="160%" height="160%">
      <feDropShadow dx="0" dy="10" stdDeviation="12" flood-color="#000000" flood-opacity="0.52" />
    </filter>
    <filter id="sparkGlow" x="-60%" y="-60%" width="220%" height="220%">
      <feGaussianBlur stdDeviation="5.5" result="blur" />
      <feMerge>
        <feMergeNode in="blur" />
        <feMergeNode in="SourceGraphic" />
      </feMerge>
    </filter>
    <filter id="arcGlow" x="-40%" y="-40%" width="180%" height="180%">
      <feGaussianBlur stdDeviation="3.5" result="blur" />
      <feMerge>
        <feMergeNode in="blur" />
        <feMergeNode in="SourceGraphic" />
      </feMerge>
    </filter>
  </defs>

  <!-- Rounded squircle container with transparent outer corners -->
  <rect x="6" y="6" width="244" height="244" rx="56" fill="url(#bgGrad)" />
  <rect x="6" y="6" width="244" height="244" rx="56" fill="url(#ambientGlow)" />
  <rect x="7" y="7" width="242" height="242" rx="55" stroke="rgba(110, 231, 183, 0.24)" stroke-width="2" />

  <!-- Subtle top-left specular arc -->
  <path d="M62 8 H194" stroke="rgba(255,255,255,0.14)" stroke-width="1.5" stroke-linecap="round" />

  <!-- Angled back card (deck motif matching ccswap-icon.svg) -->
  <g filter="url(#cardShadow)" transform="rotate(-20 82 146)">
    <rect x="40" y="88" width="92" height="122" rx="20" fill="url(#backCardGrad)" />
    <rect x="41.5" y="89.5" width="89" height="119" rx="18.5" stroke="rgba(191, 219, 254, 0.55)" stroke-width="3" />
    <!-- Subtle inner stripe suggesting a second account slot -->
    <rect x="58" y="112" width="40" height="8" rx="4" fill="rgba(255,255,255,0.28)" />
    <rect x="58" y="128" width="28" height="6" rx="3" fill="rgba(255,255,255,0.16)" />
  </g>

  <!-- Curved swap-arc arrow across top-left corner -->
  <g filter="url(#arcGlow)">
    <path
      d="M49 69 C65 40 94 27 126 32"
      stroke="url(#arcGrad)"
      stroke-width="11"
      stroke-linecap="round"
    />
    <path
      d="M111 17 L131 33 L107 43"
      stroke="#A7F3D0"
      stroke-width="10"
      stroke-linecap="round"
      stroke-linejoin="round"
    />
  </g>

  <!-- Front upright card -->
  <g filter="url(#cardShadow)">
    <rect x="96" y="58" width="118" height="150" rx="24" fill="url(#frontCardGrad)" />
    <!-- Glassy top sheen -->
    <path
      d="M120 60 H190 C202 60 212 70 212 82 V112 C180 124 134 128 98 118 V82 C98 70 108 60 120 60 Z"
      fill="rgba(255,255,255,0.16)"
    />
    <rect x="97.5" y="59.5" width="115" height="147" rx="22.5" stroke="url(#frontCardRim)" stroke-width="3" />
  </g>

  <!-- Sharp 4-point AI spark inside front card -->
  <g filter="url(#sparkGlow)">
    <path
      d="M155 95 L164.5 123.5 L193 133 L164.5 142.5 L155 171 L145.5 142.5 L117 133 L145.5 123.5 Z"
      fill="#FFFFFF"
    />
  </g>
</svg>
</body>
</html>`;
}

// Helper to produce future ISO timestamps relative to now so the 7-day timeline always looks fresh.
const now = Date.now();
const inMs = (days, hours = 0, mins = 0) =>
  new Date(now + ((days * 24 + hours) * 60 + mins) * 60 * 1000).toISOString();

// VS Code Dark+ authentic CSS variables for realistic screenshots.
const VSCODE_DARK_VARS = `
  :root {
    --vscode-font-family: "Segoe UI", -apple-system, BlinkMacSystemFont, Roboto, Helvetica, Arial, sans-serif;
    --vscode-editor-font-family: "Cascadia Code", "Consolas", "Courier New", monospace;
    --vscode-font-size: 12px;
    --vscode-foreground: #d4d4d4;
    --vscode-sideBar-background: #181818;
    --vscode-sideBarTitle-foreground: #cccccc;
    --vscode-editorWidget-background: #202022;
    --vscode-list-hoverBackground: #2a2d2e;
    --vscode-descriptionForeground: #9d9d9d;
    --vscode-panel-border: #2f2f32;
    --vscode-button-background: #0e639c;
    --vscode-button-foreground: #ffffff;
    --vscode-button-secondaryBackground: #313134;
    --vscode-button-secondaryForeground: #e0e0e0;
    --vscode-input-background: #242426;
    --vscode-input-foreground: #e0e0e0;
    --vscode-input-border: #3c3c40;
    --vscode-charts-green: #4fa67b;
    --vscode-charts-yellow: #d7a645;
    --vscode-charts-orange: #e0823d;
    --vscode-charts-red: #d95d5d;
    --vscode-charts-blue: #4ea1d8;
  }
`;

const MOCK_STATE_BASE = {
  extensionVersion: version,
  activeTab: 'accounts',
  selectedProvider: 'claude',
  quotaDisplay: 'used',
  sortOrder: 'usable-first',
  loading: false,
  busyAction: null,
  binaryMissing: false,
  lastError: null,
  notices: [],
  packageManager: 'uv',
  availableBackends: [
    {
      id: 'ccswap',
      name: 'ccswap (Multi-Provider)',
      tagline: 'Claude Code, Codex, Antigravity & OpenCode Ultra · standby, history, usePlan',
      repoUrl: 'https://github.com/errhythm/ccswap',
      recommended: true,
      installed: true,
      active: true,
      path: 'C:\\Users\\demo\\.local\\bin\\ccswap.exe',
      version: 'ccswap 1.10.0',
    },
    {
      id: 'claude-swap',
      name: 'claude-swap (Original cswap)',
      tagline: 'Claude Code only · Desktop windows, RC, folder map, threshold, priority, tokens',
      repoUrl: 'https://github.com/realiti4/claude-swap',
      recommended: false,
      installed: true,
      active: false,
      path: 'C:\\Users\\demo\\.local\\bin\\claude-swap.exe',
      version: 'claude-swap 1.7.0',
    },
  ],
  aiTools: [
    { id: 'claude', name: 'Claude Code', installed: true, path: 'C:\\Users\\demo\\.local\\bin\\claude.exe', installCommand: 'official installer' },
    { id: 'codex', name: 'Codex CLI', installed: true, path: 'C:\\Users\\demo\\AppData\\Roaming\\npm\\codex.cmd', installCommand: 'npm install -g @openai/codex' },
  ],
  sessionLaunchers: {
    claudeCodeExt: true,
    codexExt: true,
    claudeDesktop: true,
    codexDesktop: true,
    agyApp: false,
  },
  autoSwitch: {
    running: true,
    provider: 'claude',
    startedAt: new Date(now - 15 * 60 * 1000).toISOString(),
    lastEvent: { schemaVersion: 1, event: 'poll', ts: new Date(now).toISOString() },
    lastMessage: 'monitoring quota',
    pid: 12480,
  },
  autoQueue: {
    strategy: 'best',
    provider: 'claude',
    items: [
      { rank: 1, accountNumber: 2, label: 'ci-work', standby: false, headroomPct: 71, reason: '71% headroom' },
      { rank: 2, accountNumber: 3, label: 'standby', standby: true, headroomPct: 92, reason: 'standby reserve' },
    ],
  },
  compatibility: {
    binary: {
      path: 'C:\\Users\\demo\\.local\\bin\\ccswap.exe',
      kind: 'ccswap',
      isLegacyBinary: false,
      source: 'path',
    },
    versionRaw: 'ccswap 1.10.0',
    parsedVersion: { raw: '1.10.0', release: [1, 10, 0], preRank: 3, preNumber: 0 },
    schemaVersion: 1,
    tier: 'tested',
    tierLabel: 'Tested (1.8–1.10)',
    platform: 'win32',
    capabilities: {
      list: true,
      status: true,
      switch: true,
      switchStrategies: ['best', 'next-available', 'consume-first'],
      add: true,
      addTokenStdin: true,
      remove: true,
      disableEnable: true,
      standby: true,
      alias: true,
      move: true,
      relogin: true,
      login: true,
      runSession: true,
      auto: true,
      config: true,
      configJson: true,
      history: true,
      tokens: true,
      threshold: true,
      priority: true,
      map: true,
      desktop: true,
      unclaimed: true,
      hub: true,
      guard: true,
      upgrade: true,
      codex: true,
      codexRedeemReset: true,
      agy: true,
      opencodeUltra: true,
      sortFlag: true,
      usableFirstFlag: true,
      tokenStatusFlag: true,
      rc: true,
      providers: {},
    },
    notices: [],
    gaps: [
      {
        id: 'interactive-auth',
        severity: 'limitation',
        title: 'Interactive login & session commands require a terminal',
        detail: 'OAuth sign-in and interactive run sessions launch in a VS Code terminal after confirmation.',
      },
      {
        id: 'windows-agy-unsupported',
        severity: 'info',
        title: 'Antigravity switching on Windows is not yet supported upstream',
        detail: 'ccswap currently requires macOS Keychain or a Linux/SSH file backend for Antigravity.',
      },
      {
        id: 'credential-safety-exclusions',
        severity: 'info',
        title: 'Credential export/import & purge are intentionally excluded',
        detail: 'Commands that copy raw credentials or wipe data are blocked by design.',
      },
    ],
    probedAt: new Date(now).toISOString(),
  },
  snapshot: {
    format: 'providers-array',
    schemaVersion: 1,
    partialError: false,
    fetchedAt: new Date(now).toISOString(),
    providers: [
      {
        id: 'claude',
        label: 'Claude Code',
        schemaVersion: 1,
        capabilities: {
          switch: true,
          strategies: ['best', 'next-available', 'consume-first'],
          disable: true,
          standby: true,
          autoSwitch: true,
          restartAfterSwitch: false,
          sessionMode: true,
        },
        activeAccountNumber: 1,
        error: null,
        accounts: [
          {
            number: 1,
            email: 'alex@acme.dev',
            alias: 'Work',
            organizationName: 'Acme Labs',
            planType: 'Max',
            active: true,
            disabled: false,
            standby: false,
            usageStatus: 'ok',
            windowsSource: 'usage',
            usePlan: { state: 'use-now', until: null, unusedPct: null },
            windows: [
              { id: '5h', label: '5h', pct: 34, resetsAt: inMs(0, 2, 14), countdown: '2h 14m', durationS: 18000, scope: null },
              { id: '7d', label: '7d', pct: 46, resetsAt: inMs(3, 5), countdown: '3d 5h', durationS: 604800, scope: null, aheadOfPace: false },
            ],
            spend: { used: 14, limit: 50, currency: '$' },
            resetCredits: { available: 1 },
          },
          {
            number: 2,
            email: 'build@acme.dev',
            alias: 'Personal',
            organizationName: 'Acme Labs',
            planType: 'Pro',
            active: false,
            disabled: false,
            standby: false,
            usageStatus: 'ok',
            windowsSource: 'usage',
            windows: [
              { id: '5h', label: '5h', pct: 12, resetsAt: inMs(0, 4, 28), countdown: '4h 28m', durationS: 18000, scope: null },
              { id: '7d', label: '7d', pct: 22, resetsAt: inMs(0, 11, 20), countdown: '11h 20m', durationS: 604800, scope: null },
            ],
          },
          {
            number: 3,
            email: 'team@acme.dev',
            alias: 'Team',
            planType: 'Team',
            active: false,
            disabled: false,
            standby: false,
            usageStatus: 'ok',
            windowsSource: 'usage',
            windows: [
              { id: '5h', label: '5h', pct: 100, resetsAt: inMs(0, 1, 25), countdown: '1h 25m', durationS: 18000, scope: null },
              { id: '7d', label: '7d', pct: 100, resetsAt: inMs(0, 1, 25), countdown: '1h 25m', durationS: 604800, scope: null },
            ],
          },
          {
            number: 4,
            email: 'reserve@acme.dev',
            alias: 'Research',
            planType: 'Pro',
            active: false,
            disabled: false,
            standby: true,
            usageStatus: 'ok',
            windowsSource: 'usage',
            windows: [
              { id: '5h', label: '5h', pct: 0, resetsAt: inMs(0, 5, 0), countdown: '5h', durationS: 18000, scope: null },
              { id: '7d', label: '7d', pct: 12, resetsAt: inMs(6, 2), countdown: '6d 2h', durationS: 604800, scope: null },
            ],
          },
        ],
      },
      {
        id: 'codex',
        label: 'Codex',
        schemaVersion: 1,
        capabilities: {
          switch: true,
          strategies: ['best'],
          disable: true,
          standby: true,
          autoSwitch: true,
          restartAfterSwitch: true,
          sessionMode: true,
        },
        activeAccountNumber: 1,
        error: null,
        accounts: [
          {
            number: 1,
            email: 'codex@acme.dev',
            planType: 'plus',
            active: true,
            disabled: false,
            standby: false,
            usageStatus: 'ok',
            windowsSource: 'usage',
            session: { state: 'live', capturePending: false, runCount: 1, shared: false },
            resetCredits: { available: 2 },
            windows: [{ id: 'weekly', label: 'Weekly', pct: 25, resetsAt: inMs(4, 20), countdown: '4d 20h', durationS: 604800, scope: null }],
          },
        ],
      },
      {
        id: 'agy',
        label: 'Antigravity',
        schemaVersion: 1,
        capabilities: {
          switch: true,
          strategies: [],
          disable: true,
          standby: true,
          autoSwitch: true,
          restartAfterSwitch: true,
          sessionMode: false,
        },
        activeAccountNumber: null,
        error: null,
        accounts: [],
      },
    ],
  },
  history: null,
  historyDays: 7,
  tokenStats: null,
  tokenStatsHours: 24,
  workspaceFolder: 'F:\\dev\\my-project',
  desktopWindows: [
    { label: 'Work', accountHint: '1', open: true, detail: '#1 Work · MSIX profile · running', rawLine: 'C:\\Users\\demo\\AppData\\Local\\Claude-Data\\SwapDeck\\account-1' },
    { label: 'Codex #1 codex@acme.dev', accountHint: 'codex-1', open: true, detail: 'msix profile', rawLine: 'C:\\Users\\demo\\AppData\\Local\\OpenAI\\SwapDeck\\account-1' },
  ],
  trackedInstances: [
    { id: 'term-1', kind: 'session', provider: 'claude', accountNumber: 2, label: 'Personal', startedAt: new Date(now - 8 * 60 * 1000).toISOString() },
  ],
  config: {
    schemaVersion: 1,
    format: 'json',
    unrecognizedKeys: [],
    entries: [
      { key: 'autoswitch.threshold', value: 90, displayValue: '90', isSet: false, group: 'autoswitch' },
      { key: 'autoswitch.weeklyThreshold', value: 95, displayValue: '95', isSet: true, group: 'autoswitch' },
      { key: 'autoswitch.strategy', value: 'best', displayValue: 'best', isSet: false, group: 'autoswitch' },
      { key: 'autoswitch.intervalSeconds', value: 60, displayValue: '60', isSet: false, group: 'autoswitch' },
      { key: 'autoswitch.cooldownSeconds', value: 300, displayValue: '300', isSet: false, group: 'autoswitch' },
      { key: 'autoswitch.model', value: 'Fable', displayValue: 'Fable', isSet: true, group: 'autoswitch' },
      { key: 'autoswitch.includeApiKeyAccounts', value: false, displayValue: 'false', isSet: false, group: 'autoswitch' },
    ],
  },
  lastAutoResult: {
    provider: 'claude',
    dryRun: true,
    exitCode: 2,
    outcome: 'no-action',
    events: [{ schemaVersion: 1, event: 'no-switch', reason: '5h at 34% (threshold 90%)' }],
    errorMessage: null,
  },
  unclaimed: [],
  hubStatus: null,
  guardStatus: null,
  updatePlan: null,
  lastUpdateResult: null,
  lastRefreshedAt: new Date(now).toISOString(),
};

function escapeAttr(html) {
  return html
    .replaceAll('&', '&amp;')
    .replaceAll('"', '&quot;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');
}

function buildPanelDoc(mode, stateOverride = {}, afterScript = '') {
  const stateJson = JSON.stringify({ ...MOCK_STATE_BASE, ...stateOverride }).replaceAll('</script', '<\\/script');
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <style>
    ${VSCODE_DARK_VARS}
    ${sidebarCss}
    body { overflow: hidden; }
  </style>
</head>
<body data-mode="${mode}" data-icon="${iconDataUri}">
  <div id="app"></div>
  <script>
    window.acquireVsCodeApi = () => ({
      postMessage(msg) {
        if (msg && msg.type === 'ready') {
          setTimeout(() => {
            window.postMessage({ type: 'state', state: ${stateJson} }, '*');
            ${afterScript}
          }, 30);
        }
      }
    });
  </script>
  <script>
    ${sidebarJs}
  </script>
</body>
</html>`;
}

function buildShowcaseShellCss() {
  return `
    ${VSCODE_DARK_VARS}
    * { box-sizing: border-box; }
    html, body {
      margin: 0; padding: 0;
      width: 100%; height: 100%;
      font-family: var(--vscode-font-family);
      color: var(--vscode-foreground);
      background: radial-gradient(circle at 18% 12%, #1d352e 0%, #101214 55%, #0c0d0f 100%);
      overflow: hidden;
    }
    .canvas {
      width: 100%; height: 100%;
      padding: 22px 26px;
      display: flex;
      flex-direction: column;
      gap: 14px;
    }
    .canvas-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
    }
    .canvas-head-left {
      display: flex;
      align-items: center;
      gap: 11px;
      min-width: 0;
    }
    .canvas-logo {
      width: 34px;
      height: 34px;
      border-radius: 8px;
      flex-shrink: 0;
      box-shadow: 0 4px 14px rgba(0, 0, 0, 0.45);
    }
    .canvas-title {
      font-size: 16px;
      font-weight: 700;
      letter-spacing: -0.02em;
      color: #f3f6f4;
    }
    .canvas-sub {
      font-size: 11.5px;
      color: #9bb3aa;
    }
    .pill {
      font-size: 10.5px;
      font-family: var(--vscode-editor-font-family);
      color: #76d6a6;
      background: rgba(79,166,123,0.14);
      border: 1px solid rgba(118,214,166,0.35);
      padding: 3px 9px;
      border-radius: 999px;
    }
    .grid {
      flex: 1;
      display: grid;
      gap: 20px;
      min-height: 0;
    }
    .grid.two {
      grid-template-columns: 330px 1fr;
    }
    .grid.even {
      grid-template-columns: 1fr 1fr;
    }
    .pane {
      background: #181818;
      border: 1px solid #2e3235;
      border-radius: 10px;
      box-shadow: 0 18px 42px rgba(0, 0, 0, 0.55);
      overflow: hidden;
      display: flex;
      flex-direction: column;
      min-height: 0;
    }
    .pane-chrome {
      height: 30px;
      background: #202022;
      border-bottom: 1px solid #2e3235;
      padding: 0 12px;
      display: flex;
      align-items: center;
      justify-content: space-between;
      font-size: 10.5px;
      font-weight: 600;
      letter-spacing: 0.04em;
      text-transform: uppercase;
      color: #cccccc;
      flex-shrink: 0;
    }
    .explorer-section {
      height: 22px;
      padding: 0 10px;
      display: flex;
      align-items: center;
      gap: 6px;
      font-size: 10.5px;
      font-weight: 700;
      letter-spacing: 0.03em;
      text-transform: uppercase;
      color: #bbbbbb;
      background: #1b1b1d;
      border-bottom: 1px solid #29292c;
      flex-shrink: 0;
    }
    .explorer-section.dim {
      color: #8f8f94;
      font-weight: 600;
    }
    .pane iframe {
      border: 0;
      width: 100%;
      flex: 1;
      background: #181818;
    }
  `;
}

function buildHeroHtml() {
  const compactSrc = buildPanelDoc('compact');
  const fullSrc = buildPanelDoc('full');
  return `<!DOCTYPE html>
<html>
<head><meta charset="UTF-8" /><style>${buildShowcaseShellCss()}</style></head>
<body>
  <div class="canvas">
    <div class="canvas-head">
      <div class="canvas-head-left">
        <img class="canvas-logo" src="${iconDataUri}" alt="SwapDeck" />
        <div>
          <div class="canvas-title">SwapDeck — Two Views &amp; 7-Day Reset Timeline</div>
          <div class="canvas-sub">Compact Explorer switcher beside your files + full 4-tab Activity Bar panel with visual reset ruler</div>
        </div>
      </div>
      <span class="pill">Ext v${version} · ccswap v1.10.0</span>
    </div>
    <div class="grid two">
      <div class="pane">
        <div class="pane-chrome"><span>Explorer</span><span>Sidebar</span></div>
        <div class="explorer-section dim"><span>›</span><span>Folders — my-project</span></div>
        <div class="explorer-section dim"><span>›</span><span>Claude Code: Sessions</span></div>
        <div class="explorer-section"><span>▾</span><span>SwapDeck</span></div>
        <iframe srcdoc="${escapeAttr(compactSrc)}"></iframe>
      </div>
      <div class="pane">
        <div class="pane-chrome"><span>SwapDeck</span><span>Activity Bar</span></div>
        <iframe srcdoc="${escapeAttr(fullSrc)}"></iframe>
      </div>
    </div>
  </div>
</body>
</html>`;
}

function buildSetupGuideHtml() {
  const wizardSrc = buildPanelDoc('wizard', {}, "setTimeout(() => document.querySelectorAll('.stepper-item')[1].click(), 100);");
  return `<!DOCTYPE html>
<html>
<head><meta charset="UTF-8" /><style>${buildShowcaseShellCss()}
  .canvas { padding: 20px 24px; }
</style></head>
<body>
  <div class="canvas">
    <div class="canvas-head">
      <div class="canvas-head-left">
        <img class="canvas-logo" src="${iconDataUri}" alt="SwapDeck" />
        <div>
          <div class="canvas-title">SwapDeck Setup — Interactive Welcome &amp; 5-Step Interview</div>
          <div class="canvas-sub">Auto-opens on first install · Pick your tools, quota style, engines &amp; AI CLIs with a live preview</div>
        </div>
      </div>
      <span class="pill">v${version}</span>
    </div>
    <div class="pane" style="flex:1">
      <div class="pane-chrome"><span>SwapDeck Setup</span><span>Editor Tab</span></div>
      <iframe srcdoc="${escapeAttr(wizardSrc)}"></iframe>
    </div>
  </div>
</body>
</html>`;
}

function buildExplorerCloseupHtml() {
  const compactSrc = buildPanelDoc('compact');
  return `<!DOCTYPE html>
<html>
<head><meta charset="UTF-8" /><style>${buildShowcaseShellCss()}
  .canvas { padding: 18px 20px; align-items: center; justify-content: center; }
  .pane { width: 344px; height: 420px; flex: none; }
</style></head>
<body>
  <div class="canvas">
    <div class="pane">
      <div class="pane-chrome"><span>Explorer</span><span>Compact View</span></div>
      <div class="explorer-section dim"><span>›</span><span>Claude Code: Sessions</span></div>
      <div class="explorer-section"><span>▾</span><span>SwapDeck</span></div>
      <iframe srcdoc="${escapeAttr(compactSrc)}"></iframe>
    </div>
  </div>
</body>
</html>`;
}

function buildActionsAndSystemHtml() {
  const actionsSrc = buildPanelDoc(
    'full',
    { activeTab: 'accounts', notices: [] },
    `setTimeout(() => {
      const btn = document.querySelector('.card .card-top-actions button[title*="Account options"]');
      if (btn) btn.click();
      document.querySelectorAll('.group-header').forEach((g) => {
        if (g.textContent && g.textContent.includes('Standby')) g.click();
      });
    }, 80);`,
  );
  const systemSrc = buildPanelDoc('full', { activeTab: 'system' });
  return `<!DOCTYPE html>
<html>
<head><meta charset="UTF-8" /><style>${buildShowcaseShellCss()}</style></head>
<body>
  <div class="canvas">
    <div class="canvas-head">
      <div class="canvas-head-left">
        <img class="canvas-logo" src="${iconDataUri}" alt="SwapDeck" />
        <div>
          <div class="canvas-title">Clear Account Controls &amp; Version Compatibility</div>
          <div class="canvas-sub">Self-explanatory session &amp; account menu + backend switcher, capability probing &amp; gaps report</div>
        </div>
      </div>
      <span class="pill">Zero Credential Access</span>
    </div>
    <div class="grid even">
      <div class="pane">
        <div class="pane-chrome"><span>Account Options Menu (⋯)</span><span>Accounts</span></div>
        <iframe srcdoc="${escapeAttr(actionsSrc)}"></iframe>
      </div>
      <div class="pane">
        <div class="pane-chrome"><span>Versions, Backends &amp; Diagnostics</span><span>System</span></div>
        <iframe srcdoc="${escapeAttr(systemSrc)}"></iframe>
      </div>
    </div>
  </div>
</body>
</html>`;
}

function buildAutoAndInstancesHtml() {
  const autoSrc = buildPanelDoc('full', { activeTab: 'auto', notices: [] });
  return `<!DOCTYPE html>
<html>
<head><meta charset="UTF-8" /><style>${buildShowcaseShellCss()}
  .canvas { padding: 20px 24px; align-items: center; }
  .wrap-grid { width: 100%; max-width: 520px; flex: 1; display: flex; flex-direction: column; min-height: 0; }
</style></head>
<body>
  <div class="canvas">
    <div class="canvas-head" style="width:100%;max-width:520px;">
      <div class="canvas-head-left">
        <img class="canvas-logo" src="${iconDataUri}" alt="SwapDeck" />
        <div>
          <div class="canvas-title">Auto-Switch &amp; Running Instances</div>
          <div class="canvas-sub">Plain-English rules, switch order queue, safe preview check, terminals &amp; Desktop windows</div>
        </div>
      </div>
      <span class="pill">v${version}</span>
    </div>
    <div class="wrap-grid">
      <div class="pane" style="flex:1">
        <div class="pane-chrome"><span>Auto &amp; Running Instances</span><span>SwapDeck</span></div>
        <iframe srcdoc="${escapeAttr(autoSrc)}"></iframe>
      </div>
    </div>
  </div>
</body>
</html>`;
}

function capture(htmlPath, outPng, width, height, scale = 2, transparent = false) {
  const url = `file:///${htmlPath.replaceAll('\\', '/')}`;
  const args = [
    '--headless=new',
    '--disable-gpu',
    '--no-sandbox',
    '--hide-scrollbars',
    `--force-device-scale-factor=${scale}`,
    `--window-size=${width},${height}`,
    '--virtual-time-budget=2000',
  ];
  if (transparent) {
    args.push('--default-background-color=00000000');
  }
  args.push(`--screenshot=${outPng}`, url);
  execFileSync(CHROME, args, { stdio: 'pipe' });
}

const tempDir = mkdtempSync(join(tmpdir(), 'ccswap-shots-'));
try {
  // 1. Render the unified full-color SwapDeck icon (256x256 transparent squircle).
  const iconHtmlPath = join(tempDir, 'brand-icon.html');
  writeFileSync(iconHtmlPath, buildBrandIconHtml(), 'utf8');
  capture(iconHtmlPath, iconPngPath, 256, 256, 1, true);
  console.log(`Captured ${iconPngPath}`);

  // 2. Embed the freshly rendered icon into every screenshot.
  iconDataUri = `data:image/png;base64,${readFileSync(iconPngPath).toString('base64')}`;

  const jobs = [
    { name: 'hero', html: buildHeroHtml(), out: join(outScreenshotsDir, 'hero-showcase.png'), w: 980, h: 920, scale: 2 },
    { name: 'setup-guide', html: buildSetupGuideHtml(), out: join(outScreenshotsDir, 'setup-guide.png'), w: 1060, h: 920, scale: 2 },
    { name: 'explorer', html: buildExplorerCloseupHtml(), out: join(outScreenshotsDir, 'explorer-compact.png'), w: 500, h: 480, scale: 2 },
    { name: 'auto-instances', html: buildAutoAndInstancesHtml(), out: join(outScreenshotsDir, 'auto-and-instances.png'), w: 620, h: 1160, scale: 2 },
    { name: 'actions-system', html: buildActionsAndSystemHtml(), out: join(outScreenshotsDir, 'actions-and-system.png'), w: 920, h: 1120, scale: 2 },
  ];

  for (const job of jobs) {
    const htmlPath = join(tempDir, `${job.name}.html`);
    writeFileSync(htmlPath, job.html, 'utf8');
    capture(htmlPath, job.out, job.w, job.h, job.scale);
    console.log(`Captured ${job.out}`);
  }
} finally {
  rmSync(tempDir, { recursive: true, force: true });
}
