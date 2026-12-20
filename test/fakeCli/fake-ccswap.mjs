import { appendFileSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const fixturesDir = join(__dirname, '..', 'fixtures');

const mode = process.env.FAKE_CCSWAP_MODE ?? 'v1.9';
const logPath = process.env.FAKE_CCSWAP_LOG;
const args = process.argv.slice(2);

let stdinData = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => {
  stdinData += chunk;
});

process.stdin.on('end', () => {
  if (logPath) {
    appendFileSync(logPath, `${JSON.stringify({ mode, args, stdin: stdinData })}\n`, 'utf8');
  }

  const first = args[0] ?? '';

  if (first === '--version') {
    if (mode === 'v1.7') console.log('claude-swap 1.7.0');
    else if (mode === 'v1.12-forward') console.log('ccswap 1.12.0');
    else if (mode === 'v2.0-breaking') console.log('ccswap 2.0.0');
    else if (mode === 'win-upgrade') console.log('ccswap 1.9.0');
    else console.log('ccswap 1.9.1');
    process.exit(0);
  }

  if (first === '--help') {
    if (mode === 'v1.7') {
      console.log(`usage: claude-swap <command>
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
  --strategy {best,next-available}`);
    } else {
      console.log(`usage: ccswap [--remaining | --used] <command> [args] [options]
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
  ccswap rc <num|email>
  ccswap map <num|email> [path]
  ccswap auto
  ccswap config [set KEY VALUE]
  ccswap history [--days N]
  ccswap unclaimed [--purge ID]
  ccswap hub install | serve | key
  ccswap guard status
  ccswap codex <command>
  ccswap agy <command>
  ccswap upgrade
options:
  --json
  --provider {claude,codex,agy,opencode-ultra,all}
  --sort {reset,5h,7d}
  --usable-first
  --token-status
  --strategy {best,next-available,consume-first}
  --email EMAIL         Optional with 'add-token'; since these tokens carry no real email metadata.`);
    }
    process.exit(0);
  }

  if (first === 'list') {
    if (mode === 'v1.7') {
      console.log(readFileSync(join(fixturesDir, 'list-v1.7-legacy.json'), 'utf8'));
      process.exit(0);
    }
    if (mode === 'v1.9-partial') {
      console.log(readFileSync(join(fixturesDir, 'list-v1.9-partial-error.json'), 'utf8'));
      process.exit(1);
    }
    if (mode === 'v1.12-forward') {
      console.log(readFileSync(join(fixturesDir, 'list-v1.12-forward.json'), 'utf8'));
      process.exit(0);
    }
    if (mode === 'v2.0-breaking') {
      console.log(readFileSync(join(fixturesDir, 'list-v2.0-breaking.json'), 'utf8'));
      process.exit(0);
    }
    console.log(readFileSync(join(fixturesDir, 'list-v1.9-full.json'), 'utf8'));
    process.exit(0);
  }

  if (first === 'switch') {
    console.log(JSON.stringify({ schemaVersion: 1, switched: true, from: 1, to: 2, reason: 'requested' }));
    process.exit(0);
  }

  if (first === 'codex' && args[1] === 'switch') {
    console.log(JSON.stringify({ schemaVersion: 1, switched: true, from: 1, to: 2, reason: 'requested' }));
    process.exit(0);
  }

  if (first === 'add-token') {
    if (args[1] !== '-') {
      console.error('Expected token via stdin (-)!');
      process.exit(2);
    }
    if (!stdinData.trim()) {
      console.error('Empty stdin!');
      process.exit(1);
    }
    console.log('Added token account to slot 3');
    process.exit(0);
  }

  if (first === 'history') {
    console.log(readFileSync(join(fixturesDir, 'history-v1.9.json'), 'utf8'));
    process.exit(0);
  }

  if (first === 'config' && args[1] === 'list') {
    console.log(readFileSync(join(fixturesDir, 'config-v1.9.json'), 'utf8'));
    process.exit(0);
  }

  if (first === 'auto' && args.includes('--once')) {
    console.log(readFileSync(join(fixturesDir, 'auto-events-v1.9.jsonl'), 'utf8'));
    process.exit(2);
  }

  if (first === 'upgrade') {
    if (mode === 'win-upgrade') {
      console.log('To upgrade ccswap on Windows, run:\n  uv tool upgrade ccswap');
      process.exit(1);
    }
    console.log('ccswap upgraded: 1.9.0 -> 1.9.1');
    process.exit(0);
  }

  if (first === 'unclaimed') {
    console.log('No unclaimed entries');
    process.exit(0);
  }

  console.log('ok');
  process.exit(0);
});
