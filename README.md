<p align="center">
  <img src="resources/icon.png" width="112" alt="SwapDeck logo: a deck of cards with a swap on the top one" />
</p>

<h1 align="center">SwapDeck</h1>

<p align="center">
  <strong>All your AI coding accounts in one VS Code panel.</strong><br />
  See what is left of every limit, switch with one click, or let Auto-Switch do it before you run out.
</p>

<p align="center">
  <a href="https://marketplace.visualstudio.com/items?itemName=hishamsanjag.swapdeck"><img src="https://img.shields.io/github/v/tag/HishamSanjag/SwapDeck?label=version&color=0c9470&labelColor=173F33" alt="Latest version" /></a>
  <img src="https://img.shields.io/badge/VS%20Code-%5E1.95.0-0c9470?labelColor=173F33" alt="VS Code 1.95 or newer" />
  <a href="https://open-vsx.org/extension/hishamsanjag/swapdeck"><img src="https://img.shields.io/badge/Open%20VSX-available-0c9470?labelColor=173F33" alt="Available on Open VSX" /></a>
  <img src="https://img.shields.io/badge/License-MIT-0c9470?labelColor=173F33" alt="MIT License" />
</p>

<p align="center">
  <a href="#whats-new">What's new</a> ·
  <a href="#screenshots">Screenshots</a> ·
  <a href="#features">Features</a> ·
  <a href="#quick-start">Quick start</a> ·
  <a href="./GUIDE.md">Full guide</a> ·
  <a href="#configuration">Settings</a> ·
  <a href="./CHANGELOG.md">All changes</a>
</p>

<p align="center">
  <img src="assets/screenshots/hero-showcase.png" width="920" alt="SwapDeck: all tools at a glance, the accounts of one tool, and the Auto page" />
</p>

---

## What's New

<!-- A test checks that the newest feature release is listed here. -->

**1.5.0**: See your limits next to the Windows clock, and switch accounts from there without opening VS Code.

**1.4.0**: Auto-Switch acts within seconds of your limit, works for Claude Code and Codex at the same time and in all windows, and there is a new look.

**1.3.0**: Use the same Claude accounts on several devices without being signed out.

**1.2.0**: The open Codex tab and Antigravity panel follow an account switch by themselves.

After an update, SwapDeck shows the main changes of every version since the one you had. See the [changelog](./CHANGELOG.md) for the rest.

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

<table>
  <tr>
    <td width="50%" align="center" valign="top">
      <img src="assets/screenshots/auto-and-instances.png" width="400" alt="The Auto page with Auto-Switch, Live limits, the next accounts and the rules" />
      <br />
      <sub><strong>Auto-Switch</strong>: which account comes next, what runs now, and the rules in plain words.</sub>
    </td>
    <td width="50%" align="center" valign="top">
      <img src="assets/screenshots/actions-and-system.png" width="400" alt="All options of an account" />
      <br />
      <sub><strong>Account options</strong>: open a session, warm up, reorder, rename or move an account.</sub>
    </td>
  </tr>
  <tr>
    <td width="50%" align="center" valign="top">
      <img src="assets/screenshots/tray.png" width="400" alt="The panel above the Windows taskbar with the limits of Claude Code, Codex and Antigravity" />
      <br />
      <sub><strong>Next to the clock</strong>: your limits and a quick switch, without opening VS Code.</sub>
    </td>
    <td width="50%" align="center" valign="top">
      <img src="assets/screenshots/explorer-compact.png" width="400" alt="The small SwapDeck view in the Explorer" />
      <br />
      <sub><strong>Explorer view</strong>: the same accounts beside your files.</sub>
    </td>
  </tr>
  <tr>
    <td colspan="2" align="center" valign="top">
      <img src="assets/screenshots/whats-new.png" width="400" alt="The What's new page" />
      <br />
      <sub><strong>What's new</strong>: everything since the version you had, even if you skipped a few.</sub>
    </td>
  </tr>
</table>

<p align="center">
  <img src="assets/screenshots/setup-guide.png" width="880" alt="The setup guide with a live preview" />
  <br />
  <sub><strong>Setup guide</strong>: opens once after the first install. Open it again with the question mark in the header.</sub>
</p>

---

## Features

- **Two Synchronized Views** — Compact **SwapDeck** switcher in **Explorer** + full 4-tab **SwapDeck** panel in the **Activity Bar**, always in sync with the status bar.
- **Quota presets and weekly resets** — Show usage everywhere, show remaining quota everywhere, or match each provider. The number and bar always agree. The seven-day timeline shows when each account resets.
- **Interactive Setup & Quick Guide** — First-run **SwapDeck Setup** 5-step interview tab (reopen anytime via question mark in the header or **System → Setup Guide**).
- **`Open` a session anywhere** — Launch **VS Code Tabs** (Claude Code / Codex / Antigravity), **Isolated Terminal CLI** sessions (`run`), **Remote Control (`rc`)**, **Claude Desktop**, **Codex / ChatGPT Desktop** (MSIX-safe isolated profiles + searchable Start Menu app picker), or **Antigravity IDE** from any account.
- **Running Instances Tracker** — See active **Auto-Switch loops**, panel-launched **Session (`run`)** & **Remote Control (`rc`)** terminals (1-click **Focus**), **Desktop** windows, and live **Codex** / **OpenCode** sessions in one place.
- **Live Limits for Claude** — Claude Code reports its limits after every reply, so Auto-Switch moves on within seconds of your limit and working chats carry on. Optional, and nothing leaves your computer.
- **Auto-Switch** — Off by default. Moves you to the next account before a limit stops you, shows which account comes next, and can preview its decision. Claude Code and Codex each have a switch. It counts for all VS Code windows on the computer, and another window carries on if one closes.
- **Next to the Windows clock** — An optional icon with what you used of each tool. Click it for your limits and to switch accounts, and get a message when an account changed or is almost out. Four panels and five icons to choose from. Works while VS Code is closed too.
- **Smart Grouping & Clear `⋯` Menu** — Collapsible **Active**, **Sign-in required**, **Ready**, **Standby**, and **Paused & Attention** groups with **drag-and-drop group reordering** (`↑`/`↓` buttons + `ccswap.groupOrder`) and self-explanatory options organized into *Session*, *Rotation*, and *Account*.
- **1-Click Account Transfer & WSL Handoff** — Save / Move, Load File, and Windows Send to WSL (AES-256-GCM `.swapdeck` or plain `.json`) with clean rotating refresh-token handoff across Claude Code, Codex, and Antigravity.
- **Your Devices** — Use the same Claude accounts on several devices without being signed out. Connected devices send each other renewed logins directly and encrypted; nothing is stored online
- **Multi-Provider `+ Add` Flow** — Choose provider first, then sign in with the browser, save the current sign-in, or paste a setup token or API key (masked `stdin` only).
- **Quiet by default** — Routine actions are listed under **System → Recent activity** (turn on banners with `ccswap.showActionToasts`). After an update, one line leads to the main changes.
- **On-Demand Updates** — Check and upgrade your CLI only when you ask, with modal confirmation and Windows-safe `uv` / `pipx` handling.

| Capability | Explorer (`SwapDeck`) | Activity Bar (`SwapDeck`) |
| --- | :---: | :---: |
| 1-click Swap, `Best` switch & `Open` | ✅ | ✅ |
| `5h` / `7d` / `Weekly` quota bars + timers | ✅ | ✅ |
| `Used` / `Left` toggle & multi-provider chips | ✅ | ✅ |
| Auto-Switch toggle & `Next` account | ✅ | ✅ |
| **Resets in the next 7 days** timeline | — | ✅ |
| Running Instances tracker & Focus buttons | — | ✅ |
| Next accounts, rules & preview | — | ✅ |
| Collapsible groups & full `⋯` options menu | — | ✅ |
| Guided `+ Add` account drawer | Title bar action | ✅ |
| Usage History sparklines / Token stats | — | ✅ |
| Grouped `config` editor with descriptions | — | ✅ |
| Backend switcher, compatibility matrix & updater | — | ✅ |

---

## Quick Start

**Choose providers** in Setup or **Settings → Visible providers**. Your choice applies to the full panel, compact Explorer view and both Add Account menus. Older versions did not save this preference, so the initial selection is Claude Code and Codex.

If a saved Claude account expires, choose **Re-authenticate** on its card. Confirm the terminal prompt and complete sign-in. For the active account, use `/login` in Claude Code and then `ccswap add`. Last known usage stays labeled until fresh data is available.

1. **Install SwapDeck** from the Extensions view in VS Code, or install a local `.vsix` file. If you used the preview, uninstall `ccswap-tools.ccswap-vscode` first to avoid duplicate commands.
   ```bash
   code --install-extension release/swapdeck-1.5.0.vsix --force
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
| `ccswap.whatsNew` | SwapDeck: What's New |
| `ccswap.trayOptions` | SwapDeck: Icon Next to the Clock |
| `ccswap.checkUpdate` | SwapDeck: Check / Update CLI Tool |
| `ccswap.showDiagnostics` | SwapDeck: Show Compatibility Diagnostics |
| `ccswap.showOutput` | SwapDeck: Show Output Log |

---

## Configuration

**Free limit resets** are separate from scheduled quota resets. In Setup or Settings, enable **Track Claude limit resets** (`usage.resetGrants`) to check eligible accounts up to once every six hours. This requires Claude Code. To restore the Accounts recommendation, enable `ccswap.showClaudeResetTip` in VS Code Settings.

Click **Resets** to show accounts with available resets. Its count is the number of matching accounts. Each account’s badge shows its own reset count. Open an account’s **⋯** menu for its balance and earliest known expiry. **Use in Claude** opens [Claude Usage](https://claude.ai/settings/usage). Verify the browser account before redeeming a reset. Cached balances can lag. **Not reported** means no balance was returned. Codex asks for confirmation before spending a reset.

Open **Settings** in the panel to search by name, description or CLI key. Search for **recommended** or **important** to find the starred Claude settings. **Modified** shows explicitly set CLI options. Switches and dropdowns save immediately. For numbers and text, press Enter or click **Save**. Press Escape to discard an edit.

**Claude Code** users who switch between their own accounts can enable **Continue chats after switching** (`claude.disableAccountDialog`) when the CLI supports it. This skips the account prompt. Leave it off if you need to keep conversation context separate across accounts.

Find the same switch in **Setup → AI CLIs**. When the option is off, open **Accounts → Claude Code → Tips** to enable it or choose **Don’t show again**. To restore a dismissed tip, enable `ccswap.showClaudeSwitchTip` in VS Code Settings.

| Setting | Default | Scope | Description |
| --- | --- | --- | --- |
| `ccswap.executablePath` | `""` | machine-overridable | Optional path to `ccswap`, `claude-swap`, or `cswap` (empty = auto-discover). Foreign-OS paths are ignored automatically. |
| `ccswap.claudeDesktopPath` | `""` | machine-overridable | Optional path to Claude Desktop executable (empty = auto-detect Squirrel, MSIX, or macOS). |
| `ccswap.codexDesktopPath` | `""` | machine-overridable | Optional path to OpenAI Codex / ChatGPT Desktop executable. |
| `ccswap.agyDesktopPath` | `""` | machine-overridable | Optional path to Antigravity executable. |
| `ccswap.autoRefreshSeconds` | `15` | window | Seconds between CLI checks (minimum 15, `0` disables). Usage timestamps reflect the last available reading, which may be cached. |
| `ccswap.enabledProviders` | `["claude", "codex"]` | application | Select visible providers in Settings. Hiding a provider keeps its accounts and stops its SwapDeck auto-switch loop. |
| `ccswap.trayIcon` | `false` | application | Show the icon next to the Windows clock. Its options are in SwapDeck → Settings. Not on Mac, Linux or Windows on ARM yet. |
| `ccswap.quotaDisplay` | `"used"` | window | Choose `"used"`, `"remaining"` or `"provider"` in Setup or Settings. |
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
- **Icon next to the clock (off until you turn it on):** A small app that SwapDeck puts in `%LOCALAPPDATA%\SwapDeck\tray`. It shows the names and limits that SwapDeck writes to a local file, passes your clicks to VS Code or `ccswap`, and connects to nothing on the internet itself. It never reads sign-ins. Turning it off or uninstalling SwapDeck closes it and removes its start entry. Source: [`tray/`](./tray).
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
npm run build:tray                     # the icon next to the clock -> bin/ (Windows, needs Rust)
npm run package:windows                # VSIX for Windows with that icon -> release/
npm run build:esbuild                  # single-file esbuild bundle with sourcemaps
```

---

<p align="center">
  MIT License · Companion UI for
  <a href="https://github.com/realiti4/claude-swap">realiti4/claude-swap</a> and
  <a href="https://github.com/errhythm/ccswap">errhythm/ccswap</a>
</p>
