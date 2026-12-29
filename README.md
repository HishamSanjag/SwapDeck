<p align="center">
  <img src="resources/icon.png" width="104" alt="SwapDeck logo" />
</p>

<h1 align="center">SwapDeck — AI Account Switcher</h1>

<p align="center">
  <strong>Native VS Code sidebar GUI for managing multiple AI coding accounts, usage limits, 7-day weekly reset timelines, auto-switching, and running instances — without leaving your editor.</strong>
</p>

<p align="center">
  <img src="https://img.shields.io/badge/Extension-v1.0.4-4FA67B?labelColor=173F33" alt="Extension v1.0.4" />
  <img src="https://img.shields.io/badge/VS%20Code-%5E1.95.0-007ACC?labelColor=1E293B" alt="VS Code ^1.95.0" />
  <img src="https://img.shields.io/badge/CLI-ccswap%20%7C%20cswap-4EA1D8?labelColor=1E293B" alt="Supports ccswap and claude-swap" />
  <img src="https://img.shields.io/badge/Credentials-Zero%20Access-2D8A68?labelColor=173F33" alt="Zero credential access" />
  <img src="https://img.shields.io/badge/License-MIT-94A3B8?labelColor=1E293B" alt="MIT License" />
</p>

<p align="center">
  <a href="#what-is-swapdeck">About</a> ·
  <a href="#screenshots">Screenshots</a> ·
  <a href="#features">Features</a> ·
  <a href="#quick-start">Quick Start</a> ·
  <a href="./GUIDE.md">Full Guide</a> ·
  <a href="#configuration">Settings</a> ·
  <a href="./CHANGELOG.md">Changelog</a> ·
  <a href="./COMPATIBILITY.md">Compatibility</a>
</p>

<p align="center">
  <img src="assets/screenshots/hero-showcase.png" width="920" alt="SwapDeck showing the compact Explorer switcher alongside the full 4-tab Activity Bar panel and 7-day weekly reset timeline" />
</p>

---

## What Is SwapDeck?

**SwapDeck** is a **Viewer / Controller VS Code extension** — it is **not** a replacement CLI, proxy, or credential store. It wraps the documented commands and `--json` output of the original account switcher installed on your machine, giving you a clean, cross-workspace UI right inside VS Code (even when no folder is open).

Built to work seamlessly with both upstream projects:

| Project | CLI | Role | What It Provides |
| --- | --- | --- | --- |
| **[`errhythm/ccswap`](https://github.com/errhythm/ccswap)** | `ccswap` | **Recommended (Primary)** | Multi-provider fork supporting **Claude Code**, **OpenAI Codex**, **Antigravity**, and **OpenCode Ultra** — unified `providers[]` JSON, `standby` accounts, `relogin`, `usePlan`, and `history --json`. |
| **[`realiti4/claude-swap`](https://github.com/realiti4/claude-swap)** | `claude-swap` / `cswap` | **Supported (Original)** | Original Claude-only switcher — quotas, auto-switch, session mode (`run` / `rc`), directory mapping, per-account `threshold` & `priority`, Claude Desktop windows, and local token stats. |

> **Built-in Backend Switcher & Installer:** Switch between `ccswap` and `claude-swap` anytime — or install either one via `uv` / `pipx` after confirmation — right inside the **System** tab or the **SwapDeck Setup** interview. Both share your Claude accounts automatically.

> **Full credit** goes to the authors of [`realiti4/claude-swap`](https://github.com/realiti4/claude-swap) (Onur Cetinkol) and [`errhythm/ccswap`](https://github.com/errhythm/ccswap) (Ehsanur Rahman Rhythm). **SwapDeck** gives those tools a polished, organized VS Code UI.

---

## Screenshots

<p align="center">
  <img src="assets/screenshots/setup-guide.png" width="880" alt="SwapDeck Setup interactive welcome page and 5-step interview with live sidebar preview" />
  <br />
  <sub><strong>Interactive Setup &amp; 5-Step Interview</strong> — Auto-opens once on first install (or click <code>?</code> anytime). Pick your AI tools, quota display style, switching engines, and CLIs with a live preview.</sub>
</p>

<br />

<p align="center">
  <img src="assets/screenshots/explorer-compact.png" width="400" alt="Compact Explorer SwapDeck switcher" />
  <br />
  <sub><strong>Explorer Compact View</strong> — Sits right alongside <em>Folders</em> and <em>Claude Code: Sessions</em> with Auto-Switch, <code>→ #2</code> next-up indicator, 5h &amp; 7d quota bars, reset timers, and 1-click Swap / Open.</sub>
</p>

<br />

<table>
  <tr>
    <td width="44%" align="center" valign="top">
      <img src="assets/screenshots/auto-and-instances.png" width="380" alt="Auto-Switch rules, switch order queue, safe preview check, and running instances tracker" />
      <br />
      <sub><strong>Auto-Switch, Queue &amp; Running Instances</strong> — Switch order queue, plain-English rules, safe <em>Preview Decision</em> check, live terminals, and Desktop windows.</sub>
    </td>
    <td width="56%" align="center" valign="top">
      <img src="assets/screenshots/actions-and-system.png" width="500" alt="Account options menu and System diagnostics tab" />
      <br />
      <sub><strong>Clear Options &amp; Diagnostics</strong> — Organized <code>⋯</code> menu (Session, Rotation, Account) plus dual versions, backend switcher, capability matrix, and compatibility gaps.</sub>
    </td>
  </tr>
</table>

---

## Features

- **Two Synchronized Views** — Compact **SwapDeck** switcher in **Explorer** + full 4-tab **SwapDeck** panel in the **Activity Bar**, always in sync with the status bar.
- **Quota presets and weekly resets** — Show usage everywhere, show remaining quota everywhere, or match each provider. The number and bar always agree. The seven-day timeline shows when each account resets.
- **Interactive Setup & Quick Guide** — First-run **SwapDeck Setup** 5-step interview tab (reopen anytime via header **`?`** button or **System → Setup Guide**).
- **Universal `Open ▾` Session Launcher** — Launch **VS Code Tabs** (Claude Code / Codex / Antigravity), **Isolated Terminal CLI** sessions (`run`), **Remote Control (`rc`)**, **Claude Desktop**, **Codex / ChatGPT Desktop** (MSIX-safe isolated profiles + searchable Start Menu app picker), or **Antigravity IDE** from any account.
- **Running Instances Tracker** — See active **Auto-Switch loops**, panel-launched **Session (`run`)** & **Remote Control (`rc`)** terminals (1-click **Focus**), **Desktop** windows, and live **Codex** / **OpenCode** sessions in one place.
- **Live Limits for Claude** — Claude Code reports its limits after every reply, so Auto-Switch moves on within seconds of your limit and working chats carry on. Optional, and nothing leaves your computer.
- **Auto-Switch & Next-Up Queue Order** — Live ON/OFF toggle (**OFF by default**), `Next #1` / `Queue #2` badges, inline plain-English rules, safe **Preview Decision (Safe — No Switch)**, and **Check & Switch Now**.
- **Smart Grouping & Clear `⋯` Menu** — Collapsible **Active**, **Sign-in required**, **Ready**, **Standby**, and **Paused & Attention** groups with **drag-and-drop group reordering** (`↑`/`↓` buttons + `ccswap.groupOrder`) and self-explanatory options organized into *Session*, *Rotation*, and *Account*.
- **1-Click Account Transfer & WSL Handoff** — Save / Move, Load File, and Windows Send to WSL (AES-256-GCM `.swapdeck` or plain `.json`) with clean rotating refresh-token handoff across Claude Code, Codex, and Antigravity.
- **Your Devices** — Use the same Claude accounts on several devices without being signed out. Connected devices send each other renewed logins directly and encrypted; nothing is stored online
- **Multi-Provider `+ Add` Flow** — Choose provider first, then **Browser Login (Recommended)**, **Save Current Login**, or **Setup-Token / API Key** (masked `stdin` only).
- **Calm Notifications & Dual Versions** — Routine actions stay quiet inside **System → Recent Activity** by default (opt-in banner toasts via `ccswap.showActionToasts`); errors and requested info auto-fade or dismiss in one click. Header shows both `Ext v1.2.1` and your active CLI version (`ccswap v1.11.1` / `cswap v1.7.0`).
- **On-Demand Updates** — Check and upgrade your CLI only when you ask, with modal confirmation and Windows-safe `uv` / `pipx` handling.

| Capability | Explorer (`SwapDeck`) | Activity Bar (`SwapDeck`) |
| --- | :---: | :---: |
| 1-click Swap, `Best` switch & `Open` | ✅ | ✅ |
| `5h` / `7d` / `Weekly` quota bars + timers | ✅ | ✅ |
| `Used` / `Left` toggle & multi-provider chips | ✅ | ✅ |
| Auto-Switch toggle & `→ #N` next-up pill | ✅ | ✅ |
| **Resets in the next 7 days** timeline | — | ✅ |
| Running Instances tracker & Focus buttons | — | ✅ |
| Auto-Switch Order, Rules & Preview | — | ✅ |
| Collapsible groups & full `⋯` options menu | — | ✅ |
| Guided `+ Add` account drawer | Title bar action | ✅ |
| Usage History sparklines / Token stats | — | ✅ |
| Grouped `config` editor with descriptions | — | ✅ |
| Backend switcher, compatibility matrix & updater | — | ✅ |

---

## Quick Start

**Choose providers** in Setup or **Config → Visible providers**. Your choice applies to the full panel, compact Explorer view and both Add Account menus. Older versions did not save this preference, so the initial selection is Claude Code and Codex.

If a saved Claude account expires, choose **Re-authenticate** on its card. Confirm the terminal prompt and complete sign-in. For the active account, use `/login` in Claude Code and then `ccswap add`. Last known usage stays labeled until fresh data is available.

1. **Install SwapDeck** from the Extensions view in VS Code, or install a local `.vsix` file. If you used the preview, uninstall `ccswap-tools.ccswap-vscode` first to avoid duplicate commands.
   ```bash
   code --install-extension release/swapdeck-1.3.0.vsix --force
   ```
2. **Follow the auto-opened `SwapDeck Setup` interview** (or install manually):
   - **Recommended multi-provider (`ccswap`):** `uv tool install ccswap` — [`errhythm/ccswap`](https://github.com/errhythm/ccswap)
   - **Original Claude-only (`claude-swap` / `cswap`):** `uv tool install claude-swap` — [`realiti4/claude-swap`](https://github.com/realiti4/claude-swap)
3. **Show both views in VS Code:**
   - **Activity Bar:** Click the **SwapDeck** icon (or `Ctrl+Shift+P` → `SwapDeck: Open Panel`).
   - **Explorer sidebar:** Right-click any section header (e.g. `Folders` or `Claude Code: Sessions`) → check **`SwapDeck`**.

For full walkthroughs (Desktop profiles, WSL/multi-device setup, and Marketplace publishing), see **[GUIDE.md](./GUIDE.md)**.

---

## Commands

| Command | Title |
| --- | --- |
| `ccswap.openPanel` | SwapDeck: Open Panel |
| `ccswap.openSetup` | SwapDeck: Open Setup Guide |
| `ccswap.refresh` | SwapDeck: Refresh |
| `ccswap.addAccount` | SwapDeck: Add Account... |
| `ccswap.switchBest` | SwapDeck: Switch to Best Account |
| `ccswap.switchAccount` | SwapDeck: Switch Account... |
| `ccswap.openSession` | SwapDeck: Open Session... |
| `ccswap.exportSessions` | SwapDeck: Save / Move Accounts to File... |
| `ccswap.importSessions` | SwapDeck: Load Accounts from File... |
| `ccswap.sendToWsl` | SwapDeck: Move / Copy Accounts to WSL... |
| `ccswap.connectDevice` | SwapDeck: Connect a Device... |
| `ccswap.checkUpdate` | SwapDeck: Check / Update CLI Tool |
| `ccswap.showDiagnostics` | SwapDeck: Show Compatibility Diagnostics |
| `ccswap.showOutput` | SwapDeck: Show Output Log |

---

## Configuration

**Free limit resets** are separate from scheduled quota resets. In Setup or Config, enable **Track Claude limit resets** (`usage.resetGrants`) to check eligible accounts up to once every six hours. This requires Claude Code. To restore the Accounts recommendation, enable `ccswap.showClaudeResetTip` in VS Code Settings.

Click **Has resets** to show accounts with available resets. Its count is the number of matching accounts. Each account’s badge shows its own reset count. Open an account’s **⋯** menu for its balance and earliest known expiry. **Use in Claude** opens [Claude Usage](https://claude.ai/settings/usage). Verify the browser account before redeeming a reset. Cached balances can lag. **Not reported** means no balance was returned. Codex asks for confirmation before spending a reset.

Open **Config** to search by name, description or CLI key. Search for **recommended** or **important** to find the starred Claude settings. **Modified** shows explicitly set CLI options. Switches and dropdowns save immediately. For numbers and text, press Enter or click **Save**. Press Escape to discard an edit.

**Claude Code** users who switch between their own accounts can enable **Continue chats after switching** (`claude.disableAccountDialog`) when the CLI supports it. This skips the account prompt. Leave it off if you need to keep conversation context separate across accounts.

Find the same switch in **Setup → AI CLIs**. When the option is off, open **Accounts → Claude Code → Tips** to enable it or choose **Don’t show again**. To restore a dismissed tip, enable `ccswap.showClaudeSwitchTip` in VS Code Settings.

| Setting | Default | Scope | Description |
| --- | --- | --- | --- |
| `ccswap.executablePath` | `""` | machine-overridable | Optional path to `ccswap`, `claude-swap`, or `cswap` (empty = auto-discover). Foreign-OS paths are ignored automatically. |
| `ccswap.claudeDesktopPath` | `""` | machine-overridable | Optional path to Claude Desktop executable (empty = auto-detect Squirrel, MSIX, or macOS). |
| `ccswap.codexDesktopPath` | `""` | machine-overridable | Optional path to OpenAI Codex / ChatGPT Desktop executable. |
| `ccswap.agyDesktopPath` | `""` | machine-overridable | Optional path to Antigravity executable. |
| `ccswap.autoRefreshSeconds` | `15` | window | Seconds between CLI checks (minimum 15, `0` disables). Usage timestamps reflect the last available reading, which may be cached. |
| `ccswap.enabledProviders` | `["claude", "codex"]` | application | Select visible providers in Config. Hiding a provider keeps its accounts and stops its SwapDeck auto-switch loop. |
| `ccswap.quotaDisplay` | `"used"` | window | Choose `"used"`, `"remaining"` or `"provider"` in Setup or Config. |
| `ccswap.sortOrder` | `"usable-first"` | window | Default account ordering (`"default"`, `"usable-first"`, `"reset"`). |
| `ccswap.groupOrder` | `["active", "sign-in", "ready", "standby", "attention"]` | application | Order of account groups on the Accounts page and Explorer view (drag group headers to reorder). |
| `ccswap.confirmBeforeSwitch` | `false` | window | Show a modal confirmation dialog before switching accounts. |
| `ccswap.showStatusBar` | `true` | window | Show the active account and primary quota in the status bar across projects. |
| `ccswap.includeTokenStatus` | `false` | window | Pass `--token-status` when listing (diagnostics only; never exposes tokens). |
| `ccswap.showActionToasts` | `false` | window | Show top banner toasts for routine actions (errors and requested info always appear; history stays in **System → Recent Activity**). |
| `ccswap.simulateFreshInstall` | `false` | window | Preview SwapDeck as if no CLI engines, `uv`/`pipx`, or AI CLIs are installed. |

---

## Security & Privacy

- **No background credential reads:** Routine quota and switching operations never access `~/.claude/.credentials.json`, `~/.ccswap/`, Keychain, or any secret store. Explicit user-initiated **Save / Move / Load / Send to WSL** transfers handle local session files on your machine only after confirmation, with optional AES-256-GCM encryption.
- **Your Devices (off until you connect one):** While a device is connected, SwapDeck reads the Claude logins in the background and sends only the accounts you ticked, only to devices whose code you confirmed. Connections use X25519 and AES-256-GCM and stay on private networks. The pairing keys are kept next to the logins that `ccswap` stores, readable only by you.
- **Live limits (asked once, off until you agree):** An add-on in Claude Code's `skills` folder saves the limit percentages and reset times of each reply to a local file. While Auto-Switch is on for Claude, SwapDeck also looks at new lines in the logs of open Claude chats, only to notice that a limit stopped a chat. It keeps and sends none of that text.
- **No secrets in argv:** `add-token` strictly uses `add-token -` and writes the token over `stdin` only.
- **Encrypted session transfer:** Export/import uses explicit user confirmation, optional AES-256-GCM password-protected `.swapdeck` bundles (`scrypt` + `aes-256-gcm`), and `stdin` piping (no decrypted temp files, no tokens in argv or logs).
- **Dangerous commands blocked:** `opencode-ultra export-cred` and `purge` remain refused by `assertAllowedArgs`.
- **Automatic redaction:** Scrubs `sk-ant-...`, `sk-...`, JWTs, Bearer headers, and sensitive JSON/key-value fields from logs and diagnostics.
- **Safe Webview UI:** Strict nonce-based CSP and pure DOM construction (`document.createElement` + `textContent` + `replaceChildren` — zero `innerHTML`, zero inline `style:`).

---

## About the author

I’m [Hisham Sanjag](https://www.hishamsanjag.com/), an AI engineer and software developer based in Jordan. I built SwapDeck to make it easier to check usage limits and switch accounts while coding in VS Code.

I also build [Keepfin](https://keepfin.hishamsanjag.com/) for managing and playing media and [Tabulary](https://tabulary.hishamsanjag.com/) for organizing browser tabs. [Explore my portfolio](https://www.hishamsanjag.com/#work) or [report a SwapDeck issue](https://github.com/HishamSanjag/SwapDeck/issues).

---

## Development & Offline Testing

Core modules (`src/core/*`) and the controller (`src/host/*`) have zero `vscode` imports and run directly on Node 26:

```bash
npm run build                          # offline build -> dist/ (delegates to esbuild if installed)
npm run package:vsix                   # offline VSIX packager -> release/swapdeck-<version>.vsix
npm test                               # includes tests of the built extension and VSIX
node scripts/capture-screenshots.mjs   # regenerate README screenshots with mock data
```

With dev dependencies installed (`npm ci`):

```bash
npm run typecheck                      # tsc --noEmit
npm run build:esbuild                  # single-file esbuild bundle with sourcemaps
```

---

<p align="center">
  MIT License · Companion UI for
  <a href="https://github.com/realiti4/claude-swap">realiti4/claude-swap</a> and
  <a href="https://github.com/errhythm/ccswap">errhythm/ccswap</a>
</p>
