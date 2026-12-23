import { execFile, spawn } from 'node:child_process';

export interface CliRunOptions {
  timeoutMs?: number;
  stdinText?: string;
  env?: Record<string, string | undefined>;
  cwd?: string;
}

export interface CliExecResult {
  exitCode: number;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  errorCode?: string;
}

export interface CliStreamCallbacks {
  onStdoutLine(line: string): void;
  onStderrLine(line: string): void;
  onExit(code: number | null, signal: NodeJS.Signals | null): void;
}

export interface CliProcessHandle {
  readonly pid: number | null;
  stop(): void;
  /** Settles once the process is gone. */
  readonly exited?: Promise<void>;
}

export interface CliRunner {
  run(binaryPath: string, args: string[], options?: CliRunOptions): Promise<CliExecResult>;
  spawnLineStream?(
    binaryPath: string,
    args: string[],
    callbacks: CliStreamCallbacks,
    options?: CliRunOptions,
  ): CliProcessHandle;
}

const DEFAULT_TIMEOUT_MS = 60_000;
/**
 * For commands that may renew a login. Refresh tokens work once, and the CLI allows
 * 30 s for a single renewal: killing it midway spends the token and loses the login.
 */
export const LOGIN_SAFE_TIMEOUT_MS = 180_000;
const MAX_BUFFER_BYTES = 10 * 1024 * 1024;

function createLineSplitter(onLine: (line: string) => void): {
  push(chunk: string): void;
  flush(): void;
} {
  let buffer = '';
  return {
    push(chunk: string): void {
      buffer += chunk;
      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() ?? '';
      for (const line of lines) {
        const trimmed = line.trim();
        if (trimmed.length > 0) {
          onLine(trimmed);
        }
      }
    },
    flush(): void {
      const trimmed = buffer.trim();
      buffer = '';
      if (trimmed.length > 0) {
        onLine(trimmed);
      }
    },
  };
}

export class NodeCliRunner implements CliRunner {
  run(binaryPath: string, args: string[], options: CliRunOptions = {}): Promise<CliExecResult> {
    const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    return new Promise((resolve) => {
      const child = execFile(
        binaryPath,
        args,
        {
          shell: false,
          windowsHide: true,
          timeout: timeoutMs,
          maxBuffer: MAX_BUFFER_BYTES,
          cwd: options.cwd,
          env: options.env ? { ...process.env, ...options.env } : process.env,
        },
        (error, stdout, stderr) => {
          if (!error) {
            resolve({
              exitCode: 0,
              stdout: String(stdout ?? ''),
              stderr: String(stderr ?? ''),
              timedOut: false,
            });
            return;
          }
          const err = error as NodeJS.ErrnoException & { killed?: boolean; signal?: string; code?: string | number };
          const timedOut = Boolean(err.killed && err.signal === 'SIGTERM');
          const exitCode = typeof err.code === 'number' ? err.code : 1;
          resolve({
            exitCode,
            stdout: String(stdout ?? ''),
            stderr: String(stderr ?? err.message ?? ''),
            timedOut,
            errorCode: typeof err.code === 'string' ? err.code : undefined,
          });
        },
      );

      if (child.stdin) {
        // The CLI may exit before reading its input; the exit code already says why.
        child.stdin.on('error', () => {});
        if (options.stdinText !== undefined) {
          child.stdin.write(options.stdinText, 'utf8');
        }
        // Always close stdin immediately so interactive CLI prompts fail cleanly instead of hanging.
        child.stdin.end();
      }
    });
  }

  spawnLineStream(
    binaryPath: string,
    args: string[],
    callbacks: CliStreamCallbacks,
    options: CliRunOptions = {},
  ): CliProcessHandle {
    const child = spawn(binaryPath, args, {
      shell: false,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
      cwd: options.cwd,
      env: options.env ? { ...process.env, ...options.env } : process.env,
    });

    const outSplitter = createLineSplitter((line) => callbacks.onStdoutLine(line));
    const errSplitter = createLineSplitter((line) => callbacks.onStderrLine(line));
    let exited = false;
    let markExited = (): void => {};
    const exitedPromise = new Promise<void>((resolve) => {
      markExited = resolve;
    });

    const finish = (code: number | null, signal: NodeJS.Signals | null): void => {
      if (exited) {
        return;
      }
      exited = true;
      outSplitter.flush();
      errSplitter.flush();
      markExited();
      callbacks.onExit(code, signal);
    };

    if (child.stdout) {
      child.stdout.setEncoding('utf8');
      child.stdout.on('data', (chunk: string) => outSplitter.push(chunk));
    }
    if (child.stderr) {
      child.stderr.setEncoding('utf8');
      child.stderr.on('data', (chunk: string) => errSplitter.push(chunk));
    }
    child.on('error', (err) => {
      callbacks.onStderrLine(err.message);
      finish(1, null);
    });
    child.on('close', (code, signal) => finish(code, signal));

    return {
      pid: child.pid ?? null,
      exited: exitedPromise,
      stop(): void {
        if (!exited && !child.killed) {
          child.kill();
        }
      },
    };
  }
}
