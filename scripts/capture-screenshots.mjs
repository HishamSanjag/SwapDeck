// Draws the README pictures from the real panel, with made-up accounts.
// Run: node scripts/capture-screenshots.mjs [name of one picture]
import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { TRAY_DEFAULTS, buildTrayView } from '../src/core/trayLink.ts';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const { version } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
const browser = [
  process.env.CHROME,
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/usr/bin/google-chrome',
].find((path) => path && existsSync(path));
if (!browser) throw new Error('Install Chrome or Edge, or set CHROME to its path.');

const now = Date.now(), H = 3600e3, iso = (h) => new Date(now + h * H).toISOString();
const w = (id, pct, h, extra = {}) => ({ id, label: id === 'weekly' ? 'Weekly' : id, pct, resetsAt: h === null ? null : iso(h), durationS: id === '5h' ? 18000 : 604800, ...extra });
const row = (number, alias, email, five, seven, extra = {}) => ({ number, alias, email, organizationName: extra.org ?? '', active: false, disabled: false, standby: false, usageStatus: 'ok', windowsSource: 'usage', planType: 'max', planLabel: extra.plan ?? 'Max', usageFetchedAt: iso(-0.02), usageAgeSeconds: 60, windows: [w('5h', ...five), w('7d', ...seven)], ...extra });
const cap = (more = {}) => ({ switch: true, strategies: ['best'], disable: true, standby: true, autoSwitch: true, restartAfterSwitch: true, sessionMode: true, ...more });
const prov = (id, label, accounts, more) => ({ id, label, schemaVersion: 1, capabilities: cap(more), activeAccountNumber: 1, accounts, error: null });
const caps = Object.fromEntries(['switch','add','login','relogin','codex','agy','runSession','rc','auto','remove','disable','standby','alias','move','config','configJson','history','exportImport','usableFirstFlag','sortFlag','addTokenStdin','warmup','codexRedeemReset','threshold','desktop'].map((k) => [k, true]));
const providers = [
  prov('claude', 'Claude Code', [
    row(1, 'Work', 'alex@acme.dev', [64, 1.6], [46, 77], { active: true, org: 'Acme Labs', resetCredits: { available: 1, earliestExpiresAt: iso(200) } }),
    row(2, 'Personal', 'alex@home.dev', [12, 4.4], [22, 11.3], { planLabel: 'Pro' }),
    row(3, 'Team', 'team@acme.dev', [100, 1.4], [71, 40], { planLabel: 'Team', org: 'Acme Labs' }),
    row(4, 'Research', 'reserve@acme.dev', [0, null], [12, 146], { standby: true, planLabel: 'Pro' }),
  ]),
  prov('codex', 'Codex', [row(1, 'Main', 'alex@acme.dev', [38, 2.2], [57, 90], { active: true, planLabel: 'Plus' }), row(2, 'Spare', 'alex@home.dev', [4, 4.8], [9, 150], { planLabel: 'Plus' })]),
  prov('agy', 'Antigravity', [row(1, '', 'alex@gmail.com', [20, 3], [35, 100], { active: true, planLabel: 'Google AI Pro' })], { sessionMode: false, autoSwitch: false }),
];
const setting = (key, value, isSet = false, group = key.split('.')[0]) => ({ key, value, displayValue: value === null ? '(none)' : String(value), isSet, group });
const config = { schemaVersion: 1, format: 'json', unrecognizedKeys: [], entries: [setting('autoswitch.threshold', 98, true), setting('autoswitch.weeklyThreshold', null), setting('autoswitch.strategy', 'best'), setting('autoswitch.intervalSeconds', 60), setting('autoswitch.cooldownSeconds', 300), setting('autoswitch.model', null), setting('autoswitch.includeApiKeyAccounts', false), setting('claude.disableAccountDialog', true, true), setting('usage.resetGrants', true, true), setting('ui.theme', 'dark'), setting('notify.events', 'switch,error'), setting('history.enabled', true), setting('updates.check', true), setting('telemetry.enabled', false)] };
const base = { platform: 'win32', enabledProviders: ['claude', 'codex', 'agy'], extensionVersion: version, activeTab: 'accounts', selectedProvider: 'claude', homeOpen: false, quotaDisplay: 'used', sortOrder: 'usable-first', groupOrder: ['active', 'sign-in', 'ready', 'standby', 'attention'],
  loading: false, busyAction: null, binaryMissing: false, lastError: null, notices: [], autoSwitch: { claude: { running: true, lastMessage: 'below-threshold', startedAt: iso(-1), pid: 1 }, codex: { running: true, lastMessage: 'below-threshold', startedAt: iso(-1), pid: 2 } }, autoElsewhere: [],
  autoQueues: [{ strategy: 'best', provider: 'claude', items: [{ rank: 1, accountNumber: 2, label: 'Personal', standby: false, headroomPct: 78, reason: '78% left' }, { rank: 2, accountNumber: 4, label: 'Research', standby: true, headroomPct: 88, reason: 'standby' }] }, { strategy: 'best', provider: 'codex', items: [{ rank: 1, accountNumber: 2, label: 'Spare', standby: false, headroomPct: 91, reason: '91% left' }] }],
  compatibility: { binary: { kind: 'ccswap', path: 'ccswap', source: 'path' }, versionRaw: 'ccswap 1.15.0', losesRenewedLogins: false, tier: 'tested', tierLabel: 'Tested', platform: 'win32', capabilities: caps, gaps: [] },
  snapshot: { format: 'providers-array', providers, partialError: false }, history: null, historyDays: 7, tokenStats: null, tokenStatsHours: 24, workspaceFolder: 'C:\\code\\app',
  desktopWindows: [], trackedInstances: [{ id: 't1', kind: 'terminal-run', provider: 'claude', accountNumber: 2, label: 'Personal', title: 'Claude Code · Personal', startedAt: iso(-0.5) }], availableBackends: [{ id: 'ccswap', installed: true, active: true, version: '1.15.0', path: 'x' }, { id: 'claude-swap', installed: false, active: false }], aiTools: [], packageManager: 'uv',
  sessionLaunchers: { claudeCodeExt: true, codexExt: true, agyExt: true, agyCli: true, agyApp: true, claudeDesktop: true, codexDesktop: true, agyIde: false }, config, lastAutoResult: null, unclaimed: [], hubStatus: null, guardStatus: null, updatePlan: null, lastUpdateResult: null, ideReload: [], agyIde: null, checkingUsage: false, lastRefreshedAt: new Date().toISOString(), showClaudeResetTip: false, showClaudeSwitchTip: false,
  newsSeen: '1.4.0', newsBefore: '1.4.0', liveLimits: { on: true, lastAt: new Date(now - 4000).toISOString() }, devices: { name: 'Desk', accounts: [{ key: 'a', email: 'alex@acme.dev', organizationName: 'Acme Labs', shared: true }, { key: 'b', email: 'alex@home.dev', organizationName: '', shared: false }], peers: [{ id: '1', name: 'LAPTOP-7', connected: true, lastSeen: new Date().toISOString(), problem: null }], offered: [], pairing: null } };

const THEME = 'color-scheme:dark;--vscode-foreground:#cccccc;--vscode-sideBar-background:#181818;--vscode-font-family:"Segoe WPC","Segoe UI",sans-serif;--vscode-font-size:13px;--vscode-button-background:#0078d4;--vscode-button-foreground:#ffffff;--vscode-button-hoverBackground:#026ec1;--vscode-button-secondaryBackground:#313131;--vscode-button-secondaryForeground:#cccccc;--vscode-button-secondaryHoverBackground:#3c3c3c;--vscode-panel-border:#2b2b2b;--vscode-widget-border:#313131;--vscode-descriptionForeground:#9d9d9d;--vscode-editor-background:#1f1f1f;--vscode-editorWidget-background:#202020;--vscode-focusBorder:#0078d4;--vscode-input-background:#313131;--vscode-input-foreground:#cccccc;--vscode-input-border:#3c3c3c;--vscode-dropdown-background:#313131;--vscode-dropdown-foreground:#cccccc;--vscode-dropdown-border:#3c3c3c;--vscode-list-hoverBackground:#2a2d2e;--vscode-textLink-foreground:#4daafc;--vscode-charts-green:#89d185;--vscode-charts-yellow:#cca700;--vscode-charts-orange:#d18616;--vscode-charts-red:#f14c4c;--vscode-charts-blue:#3794ff;--vscode-editor-font-family:Consolas,monospace';

const pages = {
  all: { homeOpen: true },
  accounts: {},
  auto: { activeTab: 'auto' },
  options: { _click: 'Account options' },
  news: { activeTab: 'news', newsBefore: '1.1.0' },
  explorer: { _mode: 'compact' },
  setup: { _mode: 'wizard' },
};

// width and height of a picture, and where each page sits in it: [page, x, y, width, height]
const GROUND = 'radial-gradient(120% 140% at 15% 0%, #0f8a68 0%, #0a5f47 45%, #083b2e 100%)';
const pictures = {
  'hero-showcase': { w: 1180, h: 760, panels: [['all', 50, 56, 340, 720], ['accounts', 420, 56, 340, 720], ['auto', 790, 56, 340, 720]] },
  'auto-and-instances': { w: 420, h: 700, panels: [['auto', 40, 36, 340, 680]] },
  'actions-and-system': { w: 420, h: 700, panels: [['options', 40, 36, 340, 680]] },
  'explorer-compact': { w: 420, h: 480, panels: [['explorer', 50, 38, 320, 404]] },
  'whats-new': { w: 420, h: 480, panels: [['news', 40, 36, 340, 460]] },
  'setup-guide': { w: 1080, h: 860, panels: [['setup', 60, 48, 960, 830]] },
  tray: { w: 420, h: 480, panels: [['clock', 50, 28, 350, 366]], taskbar: true },
  // For Settings → Social preview on GitHub.
  social: { w: 1280, h: 640, panels: [['all', 700, 60, 340, 620], ['accounts', 1062, 130, 340, 560]], title: true },
};

const dir = mkdtempSync(join(tmpdir(), 'swapdeck-pictures-'));
const url = (path) => pathToFileURL(join(root, path)).href;
for (const [name, { _mode = 'full', _click = '', ...over }] of Object.entries(pages)) {
  const scripts = ['icons', 'whats-new', 'settings-text', 'tray-options', 'sidebar'].map((file) => `<script src="${url(`media/${file}.js`)}"></script>`).join('');
  writeFileSync(join(dir, `${name}.html`), `<!DOCTYPE html><html style='${THEME};background:var(--vscode-sideBar-background)'><meta charset="utf8"><link rel="stylesheet" href="${url('media/sidebar.css')}">
<style>body { overflow: hidden }</style><body class="vscode-dark" data-mode="${_mode}" data-icon="${url('resources/icon.png')}"><div id="app"></div>
<script>window.acquireVsCodeApi = () => ({ postMessage() {}, getState() {}, setState() {} });</script>${scripts}
<script>dispatchEvent(new MessageEvent('message', { data: { type: 'state', state: ${JSON.stringify({ ...base, ...over })} } }));
const click = ${JSON.stringify(_click)}; if (click) [...document.querySelectorAll('button')].find((b) => b.title === click).click();</script></body></html>`);
}

// The panel of the icon next to the clock, with the same accounts. It gets them from the app instead.
const trayUi = readFileSync(join(root, 'tray', 'ui', 'index.html'), 'utf8').replace('<script', `<script>
const answers = { current: ${JSON.stringify({ ...buildTrayView(base), vsCode: true, checking: false, problem: null, options: { ...TRAY_DEFAULTS, look: 'accounts', theme: 'dark' } })} };
window.__TAURI__ = { core: { invoke: async (name) => answers[name] }, event: { listen: async () => {} } };
</script><script`);
writeFileSync(join(dir, 'clock.html'), trayUi.replaceAll(/(src|href)="([a-z.-]+)"/g, (_, key, file) => `${key}="${url(`tray/ui/${file}`)}"`));
const bars = [64, 57, 35].map((pct) => `<i><b style="width:${pct}%;background:${pct >= 50 ? '#f2b632' : '#5fd193'}"></b></i>`).join('');
const TASKBAR = `<div class="bar"><span class="icon"><img src="${url('resources/icon.png')}"><span>${bars}</span></span><span>5:30 PM<br>12/30/2026</span></div><style>
.bar { position: absolute; inset: auto 0 0; height: 48px; display: flex; align-items: center; justify-content: flex-end; gap: 14px; padding: 0 16px; background: #1b1f1d; color: #fff; font-size: 12px; line-height: 1.35; text-align: right }
.icon { display: grid; justify-items: center; gap: 2px; width: 40px; padding: 9px; border-radius: 5px; background: #ffffff1c; box-sizing: border-box } .icon img { width: 17px } .icon span { display: flex; gap: 1.5px; width: 22px }
.icon i { flex: 1; height: 4px; border-radius: 2px; background: #ffffff48; overflow: hidden } .icon b { display: block; height: 100%; border-radius: 2px }</style>`;

const run = promisify(execFile);
const only = process.argv[2];
const outDir = join(root, 'assets', 'screenshots');
mkdirSync(outDir, { recursive: true });
try {
  await Promise.all(Object.entries(pictures).filter(([name]) => !only || name === only).map(async ([name, { w: width, h: height, panels, title, taskbar }]) => {
    const frames = panels.map(([page, x, y, pw, ph]) => `<iframe src="${page}.html" style="left:${x}px;top:${y}px;width:${pw}px;height:${ph}px"></iframe>`).join('');
    const words = title ? `<div class="words"><img src="${url('resources/icon.png')}"><h1>SwapDeck</h1><p>All your AI coding accounts in one VS&nbsp;Code panel</p></div>` : '';
    const file = join(dir, `_${name}.html`);
    writeFileSync(file, `<!DOCTYPE html><meta charset="utf8"><style>body { margin: 0; width: ${width}px; height: ${height}px; position: relative; overflow: hidden; background: ${GROUND}; font-family: "Segoe UI", system-ui, sans-serif }
iframe { position: absolute; border: 0; border-radius: 12px; box-shadow: 0 18px 44px rgba(0, 20, 14, .45) }
.words { position: absolute; left: 80px; top: 150px; width: 540px; color: #fff } .words img { width: 120px } h1 { margin: 26px 0 10px; font-size: 76px; letter-spacing: -.02em; line-height: 1 } p { margin: 0; font-size: 32px; line-height: 1.3; color: #c9f5e4 }</style>${words}${frames}${taskbar ? TASKBAR : ''}`);
    const out = title ? join(root, 'assets', 'social-preview.png') : join(outDir, `${name}.png`);
    await run(browser, ['--headless=new', '--disable-gpu', '--allow-file-access-from-files', '--hide-scrollbars', '--virtual-time-budget=2000', `--user-data-dir=${join(dir, `profile-${name}`)}`,
      `--window-size=${width},${height}`, `--force-device-scale-factor=${title ? 1 : 2}`, `--screenshot=${out}`, pathToFileURL(file).href]);
    console.log(`${out} (${width} × ${height})`);
  }));
} finally {
  rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
}
