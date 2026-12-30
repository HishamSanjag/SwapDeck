# SwapDeck — Complete User, Multi-Device & Publishing Guide

This guide walks through setting up, using, deploying across devices/WSL, and publishing **SwapDeck — AI Account Switcher** (`hishamsanjag.swapdeck`).

---

## 1. First-Time Setup & 5-Step Interview

When SwapDeck is installed for the first time, the **SwapDeck Setup** tab automatically opens inside VS Code. You can reopen it anytime by clicking **`?`** in the header, clicking **System → Setup Guide**, or running `Ctrl+Shift+P` → **`SwapDeck: Open Setup Guide`**.

The 5-step interview walks you through:

1. **Your Tools** — Select the AI coding tools you use (`Claude Code`, `OpenAI Codex`, `Antigravity`, `OpenCode Ultra`). SwapDeck tailors the engine recommendation automatically.
2. **Preferences** — Preview quota presets with the same sample usage and choose an account sort order.
3. **Engine** — Check the status of **`ccswap`** (recommended multi-provider) and **`claude-swap`** (original `cswap`, Claude Desktop windows & local tokens). If `uv`/`pipx` is missing, click **Install uv** first, then click **Install Both (Recommended)** or install either engine individually. Every install command asks for confirmation first.
4. **AI CLIs** — Optional detection and one-click terminal install links for `claude` and `codex` CLIs.
5. **Launch** — Review your summary and a quick 4-step cheat sheet, then launch straight into the sidebar.

> **Tip:** Both `ccswap` and `claude-swap` automatically share your Claude accounts on disk — no credential copying needed.

---

## 2. Adding & Organizing Accounts

Click **`+ Add`** in the SwapDeck header (or run `SwapDeck: Add Account`).

1. Choose the provider (**Claude Code**, **Codex**, **Antigravity**, or **OpenCode Ultra**).
2. Choose how to enroll:
   - **Sign in with the browser:** Opens the official login command in a VS Code terminal without overwriting your active account. Works for every provider.
   - **Save the current sign-in:** Registers the session currently signed in for that provider (e.g. `ccswap codex add` or `ccswap add`).
   - **Setup token or API key (Claude):** Prompts with a masked input box and passes the value exclusively over `stdin` (`add-token -`) — never in argv or logs.

> **Antigravity:** SwapDeck switches the shared Antigravity login in Windows Credential Manager, or in the keyring on a Linux desktop (install `secret-tool`, package `libsecret-tools`). On a Mac, ccswap does it. The CLI, the Antigravity app and the VS Code extension all use it. The VS Code extension follows a switch by itself; restart the app or an open `agy` session if it still shows the old account. The separate Antigravity IDE keeps its own sign-in. Only personal Google accounts are supported.

### Signing In Again

When an account shows **Sign-in required**, click **Re-authenticate** and finish in your browser. This also works for the account you are using now. If you pick a different account in the browser, SwapDeck tells you.

### All Tools at a Glance

With accounts for two or more tools, click **All** next to the tool names. Each tool shows the account in use with its limits, its Auto-Switch, and your other accounts with a button to use them. A message appears when something needs you, such as signing in again. Click a tool's name to see everything about its accounts.

### What the Tags Mean

Point at a tag in SwapDeck to read this there.

| Tag | Meaning |
| --- | --- |
| **Active** | The account that this computer uses now. |
| **Next**, **Next 2** | The order in which Auto-Switch takes your accounts. |
| **Use now** | The best account to use now. Its weekly limit resets first, so unused quota there is lost soonest. |
| **Waiting** | The 5-hour limit is reached. The tag says when the account is ready again. |
| **Blocked** | A weekly limit is used up. The tag says when the account is ready again. |
| **Standby** | Kept in reserve. Auto-Switch uses it only when no other account is ready. |
| **Paused** | Auto-Switch skips this account. |
| **Limit 80%** | Auto-Switch leaves this account at its own limit. |
| **1 reset** | A free limit reset that you can use. |
| **Old reading** | The usage could not be checked just now. The numbers are the last known ones. |
| **Renewing** | The sign-in is being renewed. |
| **Sign-in conflict** | The saved sign-in is out of step with the one in use. Sign in again. |
| **!** after a limit | You use it faster than the time passes, so it may run out before it resets. |

### Organizing Accounts (`⋯` Menu)

Drag and drop any group header on the **Accounts** tab (or click its hover `↑` / `↓` buttons) to reorder **Active**, **Sign-in required**, **Ready**, **Standby**, and **Paused & Attention** across both views.

Drag the grip (six dots) on an account card to move it inside its group, or focus the grip and press ↑ ↓. The sort menu changes to **My order**. This only changes the list: account numbers and Auto-Switch choices stay the same.

Every account card has a **`⋯`** button grouped into three clear sections:

- **Session:** `VS Code Tab`, `Terminal CLI`, `Claude Desktop` / `Codex Desktop`, `Remote Control (rc)`, `Pin Folder` (map the current workspace folder to this account for isolated `run` sessions).
- **Rotation:** `Pause Rotation` / `Resume Rotation`, `Move to Standby` / `Make Regular`, `Switch Threshold` (per-account override, 40–99.9%), `Priority Tier` (0–1000 for priority strategy).
- **Account:** `Set Alias` / `Edit Alias`, `Clear Alias`, `Change Slot #`, `Re-authenticate`, `Redeem Reset` (banked resets), and `Remove Account` (modal-confirmed).

---

## 3. Quotas & the 7-Day Weekly Reset Timeline

- **Quota display** — In Setup or Settings choose **Show used** (default) for a bar that fills toward 100% or **Show remaining** for a bar that drains toward 0%. Both apply to every provider.
- **Match each provider** — Claude Code shows used. Codex, Antigravity and OpenCode Ultra show remaining. The sidebar selector calls this option **By tool**. Changing presets only affects the display. Warnings and switching rules always use consumption.
- **Pace Warning (`!`):** Appears when current usage is ahead of pace for that reset window.
- **Resets in the next 7 days:** Located below the account groups in the **Accounts** tab. Shows every account with a weekly reset in the next 7 days on a unified `now` → `+7 days` axis with daily tick marks:
  - Sorted soonest-first (`in 1h 25m`, `in 11h 20m`, `in 3d 5h`, …).
  - Active account row is highlighted with a **blue ring** and blue-bordered slot badge.
  - Right column displays `% left` (red when `0% left`).
  - **Click any non-active row** to switch straight to that account.

---

## 4. Manual Switching, Auto-Switch & Queue Order

- **Manual Switch:** Click **`Use`** on any card, also in the compact Explorer view, **`Switch now`** in the top bar, or run `SwapDeck: Switch Account` / `SwapDeck: Switch to Best Account`.
- **Auto-Switch Toggle:** Starts **OFF by default**. Turn it ON to monitor quota in the background and rotate before limits fill.
  - The top bar and account badges show the exact upcoming order (**`Next`**, **`Next 2`**), also listed under **Auto → Next accounts**.
- **Each tool has its own switch:** the Auto tab lists your tools. Claude Code and Codex can both be on, and the rules below count for both. Antigravity has no Auto-Switch.
- **Several windows:** a switch counts for all VS Code windows on the computer. Turn it on or off in any of them. One window runs it, and the Auto tab says which. If that window closes, another open window carries on within a few seconds. It stays on when you open VS Code again.
- **Live limits (Auto → Rules, Claude Code):** Claude can be asked for your usage only every few minutes, and several chats at once can use up a limit in that time. With live limits on, Claude Code itself tells SwapDeck the numbers after every reply. SwapDeck passes them to `ccswap`, which switches within seconds of your limit, and chats that are working carry on with the next account.
  - It adds a small add-on, `swapdeck-live`, to Claude Code's `skills` folder. The add-on saves only the limit percentages and their reset times, on your computer. Turning live limits off removes it.
  - Chats that were already open join after you reload VS Code.
  - With live limits off, Auto-Switch still reacts within seconds when a chat stops at its limit. Send "continue" in that chat afterwards.
- **Auto-Switch Rules (Auto tab):** Plain-English controls for `5-Hour Limit`, `Weekly / Model Limit`, `Pick Next Account By` (`best`, `consume-first`, `weekly-first`, `priority-consume-first`), `Check Every`, `Switch Cooldown`, `Watched Models`, and `API-Key Fallback`.
- **Safe Testing:**
  - **Preview Decision (Safe — No Switch):** Runs `auto --once --dry-run --json` and tells you what Auto-Switch *would* do without changing your active account.
  - **Check & Switch Now:** Runs `auto --once --json` once right now.

---

## 5. Opening Sessions Anywhere (`Open ▾`)

Click **`Open`** on any account, in the full panel or the compact Explorer view, to choose where to launch. **`⋯`** next to it has the other account options.

| Target | What It Does |
| --- | --- |
| **VS Code Tab** | Switches active account if needed and opens a new **Claude Code** (`anthropic.claude-code`) or **Codex** (`openai.chatgpt`) tab inside VS Code. |
| **VS Code Tab (Antigravity)** | Switches active account if needed and opens the **Google Antigravity** (`google.google-antigravity`) panel. |
| **Terminal CLI** | Runs an isolated `ccswap [provider] run <N>` session in a VS Code terminal, tracked under **Running Instances** with 1-click **Focus**. |
| **Remote Control** | Starts Claude Code Remote Control (`rc`) in a tracked terminal. |
| **Claude Desktop / Codex Desktop** | Launches the Desktop app with an isolated `--user-data-dir` profile for that account. Automatically detects per-user installs, Windows Store/MSIX `WindowsApps` aliases, and macOS `.app` bundles. |
| **Antigravity App** | Switches active account if needed and opens the app. |
| **Antigravity IDE** | Opens the current workspace in the IDE with a separate profile for that account. Sign in once per account. |

### Switching Codex While It Is Open

The open Codex tab moves to the new account by itself, in every VS Code window. Your chats stay open and continue. If Codex is writing a reply, it switches when the reply ends.

- A free account may not offer the model your chat uses. Pick another model in Codex if it says the model is not supported.
- The Codex extension has no official way to do this, so an update of it can break the switch. SwapDeck then offers **Open New Window**, which leaves this window running, or **Reload This Window**.
- To turn it off, disable `ccswap.codexLiveSwitch` in Settings.

### Switching Antigravity While It Is Open

The open Antigravity panel reloads with the new account and returns to your chat, usually within a few seconds.

- Google shows **Before you get started** once for each account. Read it and press **Continue**; SwapDeck remembers that this account accepted it, and Google does not ask again when you switch back. SwapDeck never accepts it for you.
- Your data-sharing and email choices are saved by Google for each account, so they do not carry over to another one.
- Google's extension has no official way to do this, so an update of it can bring the page back. To turn it off, disable `ccswap.agyLiveSwitch` in Settings.

### Why Desktop Apps Ask You to Sign In Once

Desktop apps (**Claude Desktop** and **ChatGPT / Codex Desktop**) store their login inside separate browser cookies rather than sharing the CLI OAuth token. SwapDeck launches each account with its own isolated profile folder (MSIX-safe on Windows: `%LOCALAPPDATA%\Claude-Data\SwapDeck\account-<N>` and `%LOCALAPPDATA%\OpenAI\SwapDeck\account-<N>`). Sign in **once per account** in the new Desktop window and it stays signed in every time you open it afterward.

### App Not Auto-Detected?

If SwapDeck cannot find a Desktop executable automatically, it offers three quick choices:
1. **Search Installed Apps...** — Lists Start Menu / MSIX apps (Windows `Get-StartApps`) or `/Applications` (macOS).
2. **Browse for Executable…** — Standard file picker.
3. **Paste Path…** — Paste a full path or `shell:AppsFolder\<AppID>`.

Saved paths are stored per-machine (`ccswap.claudeDesktopPath`, `ccswap.codexDesktopPath`, `ccswap.agyDesktopPath`).

---

## 6. Notifications & Activity History

SwapDeck keeps the panel calm by default:

- Routine actions (switching accounts, toggling Auto-Switch, changing aliases) are recorded quietly inside **System → Recent Activity** without popping banner toasts.
- Errors and requested info (update checks, first-time Desktop sign-in notice) appear in a single top strip with one-click dismiss (`×`) and automatic fade-out for non-errors.
- Turn on **`ccswap.showActionToasts`** in Settings if you prefer banner toasts for routine actions too.

---

### The Icon Next to the Clock (Windows)

SwapDeck offers it once above your accounts. You can also turn it on in **Settings → Icon next to the clock**, the first group there. If Windows hides the icon, press the `˄` arrow beside the clock and drag it out.

- **The icon:** the logo with one bar for each tool. Each bar shows the limit of the account in use that runs out first: green, yellow from 50%, red from 90% and when a sign-in is needed, gray when the numbers are more than 20 minutes old. You can choose a gauge or a number for the fullest tool instead, or rings or larger bars for each tool, and whether it shows the 5-hour or the weekly limit.
- **Click** it for the panel. **Use** switches, the same way as in VS Code. Choose how it looks: **Cards** (the account in use and the next one), **All accounts** (every account with both limits), **Rings** (the smallest one to read at a glance; click a tool for its accounts) or **Small**.
- **Options** open with the button at the top right of the panel. They are the same as in Settings, and both places change together.
- **Right-click** it for the accounts in a menu, **Options** and **Quit**. After **Quit** it comes back when you open a VS Code window, or with **Start it** in Settings.
- **Messages:** when Auto-Switch changed an account, and once when an account is almost out (from 80, 90 or 95%) while Auto-Switch is off for that tool. Each can be turned off.
- **With VS Code closed** it asks `ccswap` once a minute. You can switch Claude Code and Codex then. Auto-Switch and switching Antigravity need VS Code.

---

## 7. Moving Sessions to Another Server, Device, or WSL

1. **Save / Move Accounts (any OS):** Click **`Save / Move`** in the **Accounts** quick bar, open **System → Move or Backup Accounts → Save to File…**, click **`⋯ → Save / Move to File`** on any account card, or run `SwapDeck: Save / Move Accounts to File...`.
   - Choose **All Saved Accounts** (Claude, Codex, Antigravity) or a single provider/account.
   - Choose **Move to Another Machine (Recommended)** to remove transferred accounts from this machine after the file is saved and verified. This prevents single-use rotating OAuth refresh tokens from conflicting and asking you to re-auth.
   - Choose **Password-Protected File (`.swapdeck` — Recommended)** for AES-256-GCM password protection, or **Plain JSON (`.json`)**. Plain Claude-only exports can also be imported directly on headless servers via `ccswap import <file> --force`.
2. **Load Accounts (target server/PC):** Click **`Load File`** in the **Accounts** quick bar, choose **`+ Add → Load from Saved File`**, open **System → Move or Backup Accounts → Load from File…**, or run `SwapDeck: Load Accounts from File...`.
   - Accepts encrypted `.swapdeck`, plain SwapDeck multi-provider `.json`, and native `ccswap export` `.json` files.
   - Automatically activates the imported active account, ensures `~/.claude.json` marks onboarding complete when absent, and sets `cli_auth_credentials_store = "file"` at the top of `~/.codex/config.toml` when unset.
3. **Send Directly to WSL (Windows):** Click **`Send to WSL`** in the **Accounts** quick bar, open **System → Move or Backup Accounts → Send to WSL…**, click **`⋯ → Send to WSL`** on an account card, or run `SwapDeck: Move / Copy Accounts to WSL...`.
   - Pick any installed WSL distribution (Docker Desktop internal distros are hidden).
   - Transfers the bundle over `stdin` directly into that distro — never writing decrypted temp files on disk. Works even if `ccswap` is not installed in WSL yet.
   - In **Move** mode, Windows accounts are removed only after WSL confirms import succeeded.
4. **Install the `.vsix` on the target machine/WSL:**
   ```bash
   code --install-extension release/swapdeck-1.3.0.vsix --force
   ```
5. **Keep Accounts on Several Devices:** use **Your Devices**, described below, instead of keeping a copy on both.
6. **Cross-OS Settings Safety:** `ccswap.executablePath`, `ccswap.claudeDesktopPath`, `ccswap.codexDesktopPath`, and `ccswap.agyDesktopPath` use `"scope": "machine-overridable"`, and SwapDeck automatically ignores foreign-OS paths (e.g., a Windows `C:\...` path synced into Linux/WSL).
7. **Testing the First-Run Flow:** Enable **`ccswap.simulateFreshInstall`** in Settings (`Ctrl+,`) or set `SWAPDECK_SIMULATE_FRESH=1` to preview SwapDeck as if no CLI engines, `uv`/`pipx`, or AI CLIs are installed.

### Your Devices: the same Claude accounts on several devices

Claude replaces a login each time it renews it, every few hours, and the old one stops working. Two devices with a copy of one login therefore sign each other out. Connected devices send each other the new login instead.

1. Open **System → Your Devices** on both devices and press **Connect a Device**, or run `SwapDeck: Connect a Device...`.
2. Pick the other device in the list on either one. If it is not listed, press **Connect by Address…** and type an address that the other device shows.
3. Compare the six digits. Press **Yes, Same Code** on both devices only if they match.
4. Tick the accounts to share. They appear on the other device by themselves. The account in use there does not change.

Good to know:

- Each device needs `ccswap` 1.15.0 or newer and an open VS Code window. A device that was off catches up when VS Code opens. If you use Claude there before that, it may be signed out for a moment until SwapDeck repairs it.
- Devices must reach each other: the same network, or a VPN such as Tailscale. SwapDeck refuses addresses on the public internet. If Windows asks about the firewall, allow VS Code on private networks. One open direction is enough. It uses TCP ports 47615–47644 and UDP port 47610.
- Windows and WSL: open a WSL window with SwapDeck installed in it, and start the connection from the Windows window.
- An account that you signed in to separately on each device keeps its own login while that works.
- An account you remove or untick on a device stays off it. **Add** brings it back.
- A connected device can use the accounts you share with it, also after you disconnect it. To end that, revoke the login in your Claude account settings.
- Only Claude subscription accounts are shared. API keys and Antigravity accounts can be copied with **Save / Move**, because they are not replaced. For Codex, press **Re-authenticate** on one of the two machines.

---

## 8. Publishing & Updating on the VS Code Marketplace

SwapDeck uses [Marketplace Trusted Publishing](https://code.visualstudio.com/api/working-with-extensions/publishing-extension#publish-with-github-actions-and-trusted-publishing) from GitHub Actions. No personal access token is required.

1. In [publisher settings](https://marketplace.visualstudio.com/manage/publishers/hishamsanjag), open **Trusted Publishing** and create a policy for owner `HishamSanjag`, repository `SwapDeck`, workflow `release.yml`. Leave the environment blank.
2. Set the release version in `package.json` and `package-lock.json` with `npm version <version> --no-git-tag-version`, and in `tray/Cargo.toml` and `tray/Cargo.lock`. Update the changelog.
3. Run `npm ci`, `npm run typecheck`, `npm run build:esbuild`, `npm run package:marketplace`, then `npm test`. On Windows, `npm run build:tray` and `npm run package:windows` make the package with the icon next to the clock. Install it locally for a final check.
4. Commit the changes and push to main. When ready to publish, tag that commit with the exact version prefixed by `v` and push that tag. For example, `git tag v1.0.2` followed by `git push origin v1.0.2` **publishes version 1.0.2**. Review the release run in GitHub Actions.

If migrating from the preview package, uninstall `ccswap-tools.ccswap-vscode` before installing `hishamsanjag.swapdeck`. VS Code treats them as distinct extensions.
