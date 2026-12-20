export const HELP_V1_7_LEGACY = `
usage: claude-swap <command> [args] [options]
Commands:
  claude-swap list
  claude-swap status
  claude-swap switch [num|email]
  claude-swap add
  claude-swap login
  claude-swap add-token [TOKEN|-]
  claude-swap remove <num|email>
  claude-swap disable <num|email>
  claude-swap enable <num|email>
  claude-swap threshold <num|email> <pct>
  claude-swap priority <num|email> <tier>
  claude-swap map <num|email> [path]
  claude-swap desktop <num|email>
  claude-swap tokens [--hours N]
  claude-swap alias <num|email> <name>
  claude-swap move <a> <slot>
  claude-swap run <num|email>
  claude-swap auto
  claude-swap config [set KEY VALUE]
  claude-swap unclaimed [--purge ID]
  claude-swap upgrade
options:
  --json
  --usable-first
  --token-status
  --strategy {best,next-available}
`;

export const HELP_V1_9_FULL = `
usage: ccswap <command> [args] [options]
Commands:
  ccswap list
  ccswap status
  ccswap switch [num|email]
  ccswap add
  ccswap login
  ccswap relogin <num|email>
  ccswap add-token [TOKEN|-]
  ccswap remove <num|email>
  ccswap disable <num|email>
  ccswap enable <num|email>
  ccswap standby [num|email]
  ccswap alias <num|email> <name>
  ccswap move <a> <slot>
  ccswap run <num|email>
  ccswap auto
  ccswap config [list|get|set|unset]
  ccswap history
  ccswap unclaimed [--purge ID]
  ccswap hub status
  ccswap guard status
  ccswap codex list
  ccswap agy list
  ccswap opencode-ultra list
  ccswap upgrade
options:
  --json
  --sort reset
  --usable-first
  --token-status
  --strategy {best,next-available,consume-first}
  --email EMAIL  since these tokens carry no real email metadata.
`;

export const HELP_V1_10_CCSWAP = `
usage: ccswap [--remaining | --used] <command> [args] [options]

Multi-Account Switcher for Claude Code, Codex and Antigravity

Commands:
  ccswap help                       show this help
  ccswap list                       list managed accounts
  ccswap status                     show current account
  ccswap switch                     rotate to the next account
  ccswap switch <num|email>         switch to a specific account
  ccswap add                        add the current account
  ccswap add-token [TOKEN|-]        register a setup-token or API key
  ccswap remove <num|email>         remove an account
  ccswap login                      sign in to an account and save it, without switching
  ccswap relogin <num|email>        renew a saved account's login without switching
  ccswap disable <num|email>        hold an account out of auto-rotation
  ccswap enable <num|email>         return a disabled account to rotation
  ccswap standby <num|email>        use an account only when no regular one qualifies
  ccswap standby <num|email> --unset  make it a regular account again
  ccswap standby                    list standby accounts
  ccswap run <num|email> [-- ...]   run as an account, this terminal only
  ccswap run                        run the current dir's mapped account
  ccswap rc <num|email> [name]      Remote Control as an account
  ccswap map <num|email> [path]     map a directory to an account
  ccswap map 4,1 [path]             prefer 4, fall back to 1 (--add appends)
  ccswap map                        list directory mappings
  ccswap unmap [path]               remove a directory mapping
  ccswap alias <num|email> <name>   set a short alias for an account
  ccswap alias <num|email> --unset  remove an account's alias
  ccswap alias                      list all aliases
  ccswap swap <a> <b>               exchange two accounts' slot numbers
  ccswap move <a> <slot>            assign an account to a slot (swaps if taken)
  ccswap codex <command>            manage Codex CLI accounts
  ccswap agy <command>              manage Antigravity accounts
  ccswap auto                       auto-switch when nearing rate limits
  ccswap burn [status|sync|...]     rank expiring peers and sync T3 default model
  ccswap hub install | serve | key  serve usage to T3 Code as a CLIProxyAPI hub
  ccswap guard serve | install      block paid extra usage via a loopback proxy
  ccswap guard status               show whether the guard proxy is up
  ccswap config [set KEY VALUE]     show or change settings (settings.json)
  ccswap history [--days N]         weekly usage over time and when it runs out
  ccswap unclaimed [--purge ID]     list or drop stashed credential entries
  ccswap export <path>              export accounts
  ccswap import <path>              import accounts
  ccswap import-usage <path>        adopt usage another machine read (list --json)
  ccswap tui                        interactive dashboard (also: bare ccswap)
  ccswap watch                      dashboard, opened on the live watch page
  ccswap menubar                    macOS menu bar app
  ccswap upgrade                    self-upgrade to latest
  ccswap purge                      remove all ccswap data

Aliases: ls=list  rm=remove  update=upgrade

options:
  -h, --help            show this help message and exit
  --version             show program's version number and exit
  --debug               Enable debug logging
  --token-status        Show source-labelled OAuth token diagnostics (use with 'list')
  --json                Emit machine-readable JSON to stdout (use with 'list', 'status', or 'switch').
  --provider {claude,codex,agy,opencode-ultra,all}
                        Which provider 'list' covers.
  --sort {reset,5h,7d}  Order each provider's accounts by their next reset, soonest first.
  --usable-first        Usable accounts first, then those at a limit by when it resets.
  --strategy {best,next-available,consume-first}
                        With bare 'switch': pick the target by remaining 5h/7d quota.
  --email EMAIL         Optional with 'add-token'; defaults to setup-token-{slot}@token.local
                        since these tokens carry no real email metadata.
`;
