# Changelog

All notable changes to **SwapDeck — AI Account Switcher** (`hishamsanjag.swapdeck`) are documented here.

## [1.5.0]

- **Icon next to the clock (Windows):** see your limits without opening VS Code. The icon is the SwapDeck logo with one small bar for each tool you use, green, yellow from 50% and red from 90%. Point at it for the numbers, click it for a small panel, and right-click it for a menu. You can switch accounts and turn Auto-Switch on or off from there. SwapDeck offers it once; until you turn it on, nothing is installed.
- **Its options** are first on the Settings page, and behind the button at the top right of its own panel: four panels (cards, all accounts, rings, small) in three sizes, dark or light, five icons (logo, gauge, number, rings, bars), which limit the icon shows, which tools, when Windows tells you something, and whether it starts with Windows.
- With the icon on, Windows shows a message when Auto-Switch moved to another account. Where Auto-Switch is off, it tells you once when an account is almost out, with a button to switch.
- The icon keeps working when VS Code is closed: it then reads the accounts with `ccswap` once a minute and can switch Claude Code and Codex. Auto-Switch and switching Antigravity need an open VS Code window.
- It uses SwapDeck's numbers while VS Code is open, so it makes no extra usage checks, and it never sees your sign-ins. Not available for Mac, Linux and Windows on ARM yet.

## [1.4.1]

- The timer after **Warm up** is right from the start. Claude counts a 5-hour window from the last full ten minutes, so the estimate was up to ten minutes too long and then jumped.
- Warming up an account again no longer pushes its timer back, and **Warm up** is not offered while the window is already running.

## [1.4.0]

- **Auto-Switch for each tool:** the Auto page lists your tools, each with its own switch, and Claude Code and Codex can both be on. Before, turning it on for one turned it off for the other without saying so. **All** marks the tools that switch by themselves.
- **The same in all windows:** turning Auto-Switch on or off in one VS Code window now shows in every window on the computer, and any window can change it. One window does the work. If it closes or crashes, another open window carries on within a few seconds. Auto-Switch stays on when you reopen VS Code until you turn it off. A rule changed in one window reaches the loop in another.
- **What's new:** after an update, one line in the panel leads to a page with the main changes of every version since the one you had, even if you skipped some. Open it any time with the star in the header or `SwapDeck: What's New`.
- **All** shows more: both limits of each account in use, your other accounts with a button to use or sign in to them, and each tool's Auto-Switch.
- **Tags explain themselves:** point at a tag, a limit or a group to read what it means, and when a full account is ready again. Unclear words are gone: *stale* is now **Old reading**, *conflict* is **Sign-in conflict**.
- **Settings** explains every setting and every group in plain words. Before, 45 of 75 settings had no description. Settings for the Mac menu bar show only on a Mac.
- Set-aside sign-ins (System page) say what they are, and whether you can delete them. The text no longer runs past the edge and hides the **Delete** button.
- The reset timeline fits narrow side bars again.
- **About** at the end of the System page: who made SwapDeck, and links to the source, to report a problem and to rate it. The line at the bottom of each page leads there.
- **New look:** a new logo, one set of icons, larger text, calmer account cards, and tabs like those of VS Code. **Config** is now called **Settings**. The panel follows light, dark and high-contrast themes.
- An account change made in one window shows in the others at once.
- **Live limits** (Auto page): Claude Code tells SwapDeck your usage after every reply, so Auto-Switch acts within seconds of your switch limit, and open chats carry on with the next account. Before, usage was checked every few minutes, because Claude refuses more frequent requests, and several chats at once could use up a limit in between. SwapDeck asks once before it turns this on. It adds a small add-on to Claude Code that saves only the limit percentages, on your computer. Needs `ccswap` 1.15.0 and a recent Claude Code.
- Without live limits, Auto-Switch now reacts within seconds when a Claude chat stops at its limit. Before, that could take several minutes. The notice says how many chats stopped, so you know where to send "continue".
- **Check & Switch Now** works while Auto-Switch is on. Before, `ccswap` refused the check and SwapDeck still reported a switch.
- The Auto-Switch notice shows the number of the new account again.

## [1.3.0]

- **Your Devices** (System page): use the same Claude accounts on more than one device without being signed out. Connect two devices once by comparing a code, and choose the accounts to share. When one device renews a login, SwapDeck sends it straight to the others, encrypted. If a device is signed out anyway, it gets a working login from another one. Nothing is stored online. Needs `ccswap` 1.15.0 on each device, and VS Code open there. Windows and WSL on one computer can be connected too. Codex accounts are not shared this way yet.
- SwapDeck asks you to update `ccswap` when it is older than 1.15.0. Those versions could sign a Claude account out when you switched away from it soon after its login was renewed.
- An account whose login was deleted now shows **Sign-in required** and **Re-authenticate**. Before, it only looked out of date until you switched away. The status bar shows it too, and a notification tells you once.
- **Save** and **Load** explain that a copied Claude or Codex sign-in cannot stay in use on two machines, and what to do instead. Accounts you signed in to separately on each machine are not affected.
- **Warm up** is in the small Explorer view too.
- Checked with `ccswap` 1.15.0.
- Changing an Auto-Switch rule, such as the limit, now applies to a running Auto-Switch at once. Before, it kept the old value until you turned it off and on.

## [1.2.0]

- The open Codex tab follows an account switch by itself. No reload, no second window, and open chats continue. If a reply is being written, Codex switches when it ends. Every open window follows, and so does Auto-Switch. This uses a part of Codex that OpenAI does not officially support for extensions, so SwapDeck still offers **Open New Window** if it fails. Turn it off with `ccswap.codexLiveSwitch`.
- The open Antigravity panel in VS Code moves to the new account within a few seconds and returns to your open chat. Before, it noticed a switch only when you clicked it, and then started an empty chat.
- Google's **Before you get started** page no longer appears on every Antigravity switch. Each account shows it until you press **Continue** once; SwapDeck remembers that and never presses it for you. Your data-sharing and email choices stay with each Google account. This changes what Google's extension saved, which Google does not officially support. Turn it off with `ccswap.agyLiveSwitch`.
- A switch shows immediately. Antigravity switches on Windows take a fraction of a second instead of several.
- The small SwapDeck view in the Explorer has the same **Open ▾** menu and **⋯** account options as the full panel.
- Inside the Antigravity IDE, SwapDeck explains that the IDE has its own sign-in and which account its profile is for.

## [1.1.0]

This release fixes several ways a saved login could be lost. Update before you use **Load File** or **Send to WSL** again.

### Fixed: lost logins

- Two Codex accounts in the same ChatGPT workspace, or one email in two workspaces, no longer overwrite each other during **Load File** or **Send to WSL**.
- Loading a file saves the newest login of the account in use before it switches. An older file no longer replaces a newer login.
- SwapDeck gives the CLI time to finish renewing a login. Stopping it early could use up a sign-in without saving its replacement.
- **Move** keeps an account on this PC when SwapDeck could not switch away from it first.
- Auto-Switch pauses while accounts are being moved or loaded.

### Fixed: wrong account

- The VS Code Codex tab keeps the account it started with until the window reloads. SwapDeck now says which account the tab is using. **Open New Window** uses the new account in a second window while everything in this one keeps running. You can also reload this window or keep the old account for now.
- SwapDeck checks which account is active before it opens a session. A failed switch no longer opens a session under the wrong name.

### Added

- **Re-authenticate** works for the active account, and for Codex and Antigravity accounts. Signing in as the wrong account changes nothing. If a sign-in fails after the browser step, a notification says why and links to the page the provider asks for.
- **+ Add → Browser Login** for Codex and Antigravity. The account you use now stays signed in.
- Antigravity works on Windows and Linux: save, switch, sign in and see quota. Linux desktops need `secret-tool`. Open an account in the Antigravity app, the VS Code extension or the CLI. The Antigravity IDE keeps its own sign-in, so each account gets its own IDE profile.
- **All** shows every tool at a glance: the account in use, the limit that will stop it first, and one button when something needs you.
- Drag accounts into your own order with the grip on each card, or focus it and press ↑ ↓. Choose **My order** in the sort menu to return to it.
- **Warm up** starts an account's idle 5-hour window with one tiny request (Claude Code and Codex). The timer shows as an estimate (`~4h 59m`) until the next usage check.

### Improved

- Codex quota refreshes by itself instead of staying on old numbers. Accounts that cannot be read no longer cause a check on every poll.
- Antigravity shows limits you have not used yet, such as the 5-hour limit for Claude and GPT models, instead of leaving them out.
- When a limit resets, its bar empties right away and the timer shows `--:--` until the next session starts, instead of keeping the old percentage and a reset time that has passed. Hover any bar for the time left.
- A sign-in that the CLI is still renewing shows **renewing** instead of **Sign-in required**.
- Codex free plans show their limit as **24h** instead of **5h**.
- The sort menu keeps your choice after a restart, and SwapDeck reopens on the AI tool you were viewing.
- The account list refreshes when a sign-in terminal closes.
- **Antigravity IDE** opens the IDE. On Windows it started the console program, which showed nothing.
- Codex and Antigravity quota refreshes at least every 5 minutes, and right away when you press Refresh.

## [1.0.5]

- Simplified Accounts by moving the quick transfer bar to System.
- Added separate Marketplace and Open VSX publishing jobs with shared release eligibility and package integrity checks.

## [1.0.4]

- Added multi-provider **Session Transfer** (**Save / Move**, **Load File**, and Windows **Send to WSL**) via the Quick Transfer bar on **Accounts**, **System → Move or Backup Accounts** (**Save to File…**, **Load from File…**, **Send to WSL…**), **`+ Add → Load from Saved File`**, the account **`⋯`** menu, and Command Palette (`ccswap.exportSessions`, `ccswap.importSessions`, `ccswap.sendToWsl`).
- Supports AES-256-GCM passphrase-protected `.swapdeck` bundles and plain JSON (Claude-only plain exports stay compatible with native `ccswap import`), capturing live OAuth refresh tokens for Claude Code, Codex, and Antigravity.
- **Move** mode hands off single-use rotating refresh tokens cleanly: rotates away from moved active accounts before removing backup slots, and clears live `~/.claude/.credentials.json` / `~/.codex/auth.json` when no accounts remain for a provider.
- Post-import activation automatically marks Claude onboarding complete (`hasCompletedOnboarding: true` in `~/.claude.json` when absent) and prepends `cli_auth_credentials_store = "file"` before any `[table]` headers in `~/.codex/config.toml`.
- Added **Pick One Account…** to the Session Transfer scope picker, and hardened legacy `claude-swap` / WSL compatibility (including `python3` / `python` fallback and `~/.local/bin` on `PATH`).
- Added **drag-and-drop Account Group Reordering**: drag group headers (`Active`, `Sign-in required`, `Ready`, `Standby`, `Paused & Attention`) or use hover `↑` / `↓` buttons on **Accounts** to customize group order across both views (`ccswap.groupOrder`).
- Added **Live Progress & Plain-English UI**: VS Code progress notifications and a sticky animated sidebar spinner during account transfers/removals, queued foreground refreshes so list updates never stall behind background polls, and clearer plain-English prompts throughout SwapDeck.
- Fixed top-level Claude `remove` confirmation (sends `y\n` on `stdin` instead of unsupported `--yes`, while keeping `--yes` for `codex`/`agy`/`opencode-ultra` subcommands).
- Hardened CLI updates: pauses running Auto-Switch before upgrading (releases the Windows binary lock) and resumes it afterward, strips ANSI codes when parsing upgrade commands, and resolves `uv`/`pipx` outside GUI `PATH`.
- Updated compatibility range to mark `ccswap 1.11.x` as tested (`1.8–1.11`).

## [1.0.3]

- Filter accounts by available resets and find starred settings in Config.
- Recommend optional Claude reset tracking in Setup and Accounts. Show per-account balances, expiry dates, a Claude Usage link and a confirmed Codex reset action.
- Find settings by name, description or key, browse collapsible groups and filter to modified CLI settings.
- Edit settings and Auto rules inline with switches, dropdowns and numeric fields.
- Offer an optional Claude Code switch in Setup and a dismissible Accounts tip for continuing chats after an account change.

## [1.0.2]

- Quota bars and numbers now agree in both sidebars. Show used is the default for every provider. Choose Show remaining or Match each provider in Setup or Config.
- Remember the selected display across restarts and apply it to the status bar and weekly reset timeline.

## [1.0.1]

- Highlight expired logins and offer re-authentication directly on supported saved accounts in both views.
- Check the CLI every 15 seconds by default, label the last usage reading and refresh after the sign-in terminal closes.
- Save setup choices and filter the sidebar, Explorer and Add Account menus. Manage providers under Config or in VS Code settings.

## [1.0.0]

- Prepared the first Marketplace release under `hishamsanjag.swapdeck`. Existing `ccswap.*` settings and commands retain their names.
- Added author information and a portfolio link to the setup guide and extension listing.
- If you installed the earlier VSIX, uninstall `ccswap-tools.ccswap-vscode` before installing this version to avoid duplicate commands.

## [0.6.0] — 2026-12-20

### Added
- **1-click `?` Guide button** in the header to open the **SwapDeck Setup & Quick Guide** from any tab.
- **Complete `GUIDE.md`** covering first-run setup, account organization, 7-day reset timeline, Auto-Switch queue, `Open ▾` session launching, Desktop profile isolation, multi-device/WSL usage, and Marketplace publishing.
- **Live 7-Day Reset Timeline preview** inside the **SwapDeck Setup** welcome showcase and a 4-step **Quick Usage Guide** on Step 5.
- **Full `CHANGELOG.md` bundled into the VSIX** (`Microsoft.VisualStudio.Services.Content.Changelog` asset) and `assets/**` added to `.vscodeignore`.
- **Refreshed `v0.6.0` screenshots** in `assets/screenshots/`, including the new `setup-guide.png` and updated `hero-showcase.png` showing the 7-day reset ruler.

### Changed
- Updated Marketplace categories to `["AI", "Other"]` and refreshed `README.md` & `COMPATIBILITY.md` for `v0.6.0` and `ccswap v1.10.0`.
- `scripts/capture-screenshots.mjs` now preserves the custom `resources/icon.png` instead of overwriting it.

## [0.5.5] — 2026-12-20

### Fixed
- **Redesigned "Resets in the next 7 days" timeline** to remove SVG circle distortion (uses percentage `x` coordinates with fixed pixel `y`/radii), align all rows and axis labels on a unified `subgrid`, match reference mint/amber/coral dot colors, add a hollow `#3b8eea` active ring, and keep `% left` visible down to `210px`.
- **Quieter notifications by default:** added `ccswap.showActionToasts` (default `false`); routine action notices stay in **System → Recent Activity**, duplicate corner popups were removed for panel actions, non-error toasts auto-dismiss (`3.2s` info/success, `5.5s` warning), and `×` hides the toast slot in one click.

## [0.5.4] — 2026-12-20

### Added
- **7-Day Weekly Reset Timeline** card below account groups in the **Accounts** tab with click-to-switch support.
- **`ccswap.simulateFreshInstall` preview setting** (and `SWAPDECK_SIMULATE_FRESH=1`) to test the zero-CLI first-run setup flow directly on Windows without WSL.

## [0.5.0 – 0.5.3] — 2026-12-20

### Added
- **Interactive `SwapDeck Setup` Welcome & 5-Step Interview tab** (`Your Tools`, `Preferences`, `Engine`, `AI CLIs`, `Launch`) with horizontal stepper rail, live sidebar preview card, and 1-click auto-open on first install (`swapdeck.onboardingShown`).
- **AI CLI detection & install actions** (`claude` / `codex`), plus `installBothBackends` and `installUv`.
- **Redesigned monochrome Activity Bar icon** (`resources/ccswap-icon.svg`: fanned card deck + AI spark + swap arc).
- **Cross-OS path safety:** `isForeignOsPath()` and `"scope": "machine-overridable"` prevent synced Windows paths from breaking Linux/WSL setups.

## [0.4.0 – 0.4.2] — 2026-12-20

### Added
- **Unified `Open ▾` session launcher** across all providers: VS Code Tabs (`anthropic.claude-code`, `openai.chatgpt`), isolated CLI terminals (`run` / `rc`), and isolated Desktop app profiles.
- **Multi-install Desktop detection:** Windows Squirrel, Windows Store/MSIX `WindowsApps` aliases (`fs.lstatSync` reparse-point check), macOS `.app`, and custom path settings.
- **Interactive app fallback picker:** `Search Installed Apps...` (`Get-StartApps` / `/Applications`, supporting `shell:AppsFolder\<AppID>`), **Browse for Executable…**, and **Paste Path…**.
- **First-time Desktop sign-in notice** explaining separate browser cookie storage per profile.

## [0.3.0 – 0.3.4] — 2026-12-20

### Added
- **Rebrand to SwapDeck — AI Account Switcher** with custom `256×256` icon (`resources/icon.png`).
- **Single-window full-width layout** for Weekly-only plans (no `5h` window).
- **Cross-engine Claude Desktop delegation** so `ccswap` users can launch Desktop windows via installed `claude-swap`.
- **Wrapping multi-line toast notifications** with `More` / `Less` expand toggle.

## [0.2.7 – 0.2.9] — 2026-12-20

### Added
- **Auto-Switch Queue / Next-Up Order** (`Next #1`, `Queue #2` badges, top bar preview, and **Auto → Switch Order** card).
- **Battery-style draining quota bars** (full → empty with red-bordered exhausted state).
- **Multi-provider `+ Add` picker** (`Claude Code`, `Codex`, `Antigravity`, `OpenCode Ultra`).
- **Automatic Codex usage refresh** (`ccswap codex usage --json`) and Windows Antigravity compatibility note.

## [0.1.0 – 0.2.6] — 2026-12-20

### Added
- Initial release of the SwapDeck VS Code Viewer/Controller wrapping both [`errhythm/ccswap`](https://github.com/errhythm/ccswap) and [`realiti4/claude-swap`](https://github.com/realiti4/claude-swap).
- Dual synchronized views (compact Explorer switcher + full 4-tab Activity Bar panel) + cross-workspace status bar.
- Capability probing, forward-version tolerance, strict nonce-CSP pure-DOM webview UI, secret redaction, command allowlisting, and offline build/test/VSIX pipeline.
