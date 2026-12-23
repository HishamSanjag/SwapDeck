import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { redactSecrets } from './redactor.ts';

/** What a sign-in command printed, so a failure can be explained outside its terminal. */
export interface SignInReport {
  /** Undefined when the person closed the terminal. */
  exitCode: number | undefined;
  reason: string | null;
  /** Page the provider asks the person to open, for example to verify an account. */
  link: string | null;
}

const LINK_RE = /https:\/\/[^\s)"'<>]+/g;
const TRUSTED_HOST_RE = /(^|\.)(google\.com|openai\.com|chatgpt\.com)$/;

/**
 * Runs a sign-in in a terminal and records its output and exit code in `dir`. The terminal
 * itself always exits cleanly, because VS Code would add a second, vaguer error message.
 */
export function recordedSignIn(
  cliPath: string,
  args: string[],
  dir: string,
  platform: NodeJS.Platform,
): { command: string; args: string[] } {
  const output = join(dir, 'output.txt');
  const code = join(dir, 'exit-code.txt');
  if (platform !== 'win32') {
    const script = 'out=$1; code=$2; shift 2; { "$@" 2>&1; echo $? > "$code"; } | tee "$out"';
    return { command: '/bin/sh', args: ['-c', script, 'swapdeck', output, code, cliPath, ...args] };
  }
  const quote = (text: string): string => `'${text.replaceAll("'", "''")}'`;
  const script = [
    '[Console]::OutputEncoding = [Text.Encoding]::UTF8',
    '$lines = New-Object Collections.Generic.List[string]',
    `& ${[cliPath, ...args].map(quote).join(' ')} 2>&1 | ForEach-Object { $lines.Add([string]$_); Write-Host ([string]$_) }`,
    '$code = $LASTEXITCODE',
    `[IO.File]::WriteAllLines(${quote(output)}, $lines)`,
    `[IO.File]::WriteAllText(${quote(code)}, [string]$code)`,
    'exit 0',
  ].join('; ');
  return {
    command: 'powershell.exe',
    args: ['-NoLogo', '-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', script],
  };
}

export function readSignInReport(dir: string): SignInReport {
  const read = (name: string): string => {
    try {
      return readFileSync(join(dir, name), 'utf8');
    } catch {
      return '';
    }
  };
  const code = Number.parseInt(read('exit-code.txt'), 10);
  if (!Number.isInteger(code)) {
    return { exitCode: undefined, reason: null, link: null };
  }
  const lines = read('output.txt').split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  const line = lines.filter((text) => /^error\b/i.test(text)).at(-1) ?? lines.at(-1) ?? '';
  const link = (line.match(LINK_RE) ?? []).find((url) => {
    try {
      return TRUSTED_HOST_RE.test(new URL(url).hostname);
    } catch {
      return false;
    }
  });
  // Links hold one-time sign-in codes, so they go behind a button and never into text.
  const reason = redactSecrets(line.replace(LINK_RE, ''))
    .replace(/^error:?\s*/i, '')
    .replace(/\(\s*\)/g, '')
    .replace(/([.!?])(?=[A-Z])/g, '$1 ')
    .replace(/\s+/g, ' ')
    .trim();
  return { exitCode: code, reason: reason ? reason.slice(0, 400) : null, link: code === 0 ? null : (link ?? null) };
}
