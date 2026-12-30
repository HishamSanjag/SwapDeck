# Compatibility Matrix & Known Gaps

This extension is built around the documented `errhythm/ccswap` and `realiti4/claude-swap` CLI contracts (`--json` output, `schemaVersion: 1`, and capability probing via `--version`, `--help`, and `providers[].capabilities`). It **does not guarantee compatibility with unknown future major versions or breaking JSON schemas**.

## Version Matrix

| CLI Line / Version | Tier | JSON Payload Shape | Notes |
| --- | --- | --- | --- |
| `claude-swap` / `cswap` `1.6.x–1.7.x` (checked locally: `v1.7.0`) | `legacy-compatible` | Bare Claude payload (`{ schemaVersion: 1, activeAccountNumber, accounts }`) | Single-provider (Claude). Adds Desktop windows, RC, folder mapping, per-account `threshold` & `priority`, and local token stats. Missing `codex`, `agy`, `opencode-ultra`, `standby`, `history`, `relogin` (falls back to `login`). |
| `ccswap` `1.8.x` | `tested` | Merged top-level keys (`{ claude: ..., codex: ..., agy: ... }`) | Multi-provider supported with default capability inference when `providers[]` is absent. |
| `ccswap` `1.9.x–1.15.x` (checked locally: `v1.11.1`, `v1.15.0`) | `tested` | Merged `providers[]` array + top-level keys | Full support for `windows[]`, `usePlan`, `standby`, `history --json`, partial provider errors (exit code `1` with valid JSON), automatic `codex usage --json`, session transfer (`export`/`import`), and `providers[].capabilities`. |
| `ccswap` `1.16.x+` (same `schemaVersion: 1`) | `forward-unverified` | Additive fields & new providers tolerated | Unknown additive JSON fields and event kinds are ignored safely. Compatibility is **explicitly marked unverified**, not guaranteed. |
| Any version emitting `schemaVersion >= 2` | `unsupported-schema` | Breaking schema | Fails loudly with `UnsupportedSchemaError` instead of guessing fields. Update the extension. |

## How Detection Works

1. **Binary discovery:** Uses `ccswap.executablePath` if configured (automatically ignoring foreign-OS paths synced from another machine); otherwise searches `PATH` and known directories (`~/.local/bin`, `/opt/homebrew/bin`, `/usr/local/bin`) in order: `ccswap` → `claude-swap` → `cswap`.
2. **Version & help probe:** Runs read-only `[binary, "--version"]` and `[binary, "--help"]` to build `CliCapabilities` (strategies, subcommands, flags).
3. **Runtime merge:** When `list --json` returns `providers[].capabilities`, those flags are merged into the cached compatibility report.
4. **Cross-engine Desktop delegation:** When `ccswap` is active and `claude-swap` is also installed, `desktop` window commands delegate automatically to `claude-swap`.
5. **Compatibility test fixtures:** `test/fixtures/` validates `v1.7`, `v1.8`, `v1.9`, partial-error `v1.9`, simulated forward `v1.12`, and breaking `v2.0` (`schemaVersion: 2`).

## Known Gaps & Intentional Limitations

1. **Interactive auth & sessions require a terminal:** Browser OAuth (`login`, `relogin`) and interactive `run` sessions cannot run inside a sidebar Webview. Clicking them opens the official CLI command in a VS Code terminal after confirmation.
2. **Destructive & raw credential dump commands are excluded:** `purge` and `opencode-ultra export-cred` remain blocked by `assertAllowedArgs`. Session transfer (`export` / `import`) uses explicit confirmation, optional AES-256-GCM encryption (`.swapdeck`), and `stdin` piping.
3. **Antigravity switching off a Mac:** `ccswap` (checked with `1.11.1`) reaches the Antigravity login only on a Mac or over SSH. On Linux, SwapDeck uses the keyring through `secret-tool`, or agy's private file in WSL, containers and SSH. On Windows, it uses Credential Manager (`gemini:antigravity`, plus `gemini:antigravity-unified` when agy's `~/.gemini/antigravity-unified-session` marker exists) and keeps accounts in ccswap's own store. `ccswap agy switch` in a terminal still fails there. Enterprise sign-ins are not supported.
4. **Windows Desktop MSIX & separate sign-in cookies:** Modern Windows Store/MSIX installs of **Claude Desktop** and **ChatGPT / Codex Desktop** use App Execution Aliases (`WindowsApps\claude-desktop.exe`, `chatgpt-desktop.exe`). SwapDeck detects these via `lstat` fallback and launches isolated profiles inside MSIX-unvirtualized directories (`%LOCALAPPDATA%\Claude-Data\SwapDeck\account-<N>` and `%LOCALAPPDATA%\OpenAI\SwapDeck\account-<N>`). Because Desktop apps use browser cookies separate from CLI OAuth tokens, users sign in once per account.
5. **Windows self-upgrade lock behavior:** On Windows, `ccswap upgrade` cannot overwrite its own running executable; it prints the recommended `uv tool upgrade` / `pipx upgrade` command and exits `1`. The extension parses only allowlisted upgrade commands and requires explicit confirmation before executing them.
6. **Lost Claude logins before `ccswap` 1.15.0:** when an account is switched away from right after Claude Code renewed its login, older versions can keep the used-up copy and drop the working one. SwapDeck asks to update. 1.15.0 fixes it.
7. **macOS-only background service:** `auto --install-service` (launchd) is macOS-only in `ccswap`. On Windows/Linux, SwapDeck runs its own cancellable live `auto` loop toggle and supports on-demand `auto --once --json` checks.
8. **Icon next to the clock:** Windows 10 and 11 on x64 only for now. It needs Microsoft Edge WebView2 for its panel, which Windows 11 includes; the icon and its right-click menu work without it. While VS Code is closed, it can switch Claude Code and Codex, not Antigravity.
