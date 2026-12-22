import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import Module, { createRequire } from 'node:module';
import { join } from 'node:path';
import test from 'node:test';

const rootDir = join(import.meta.dirname, '..');
const distEntry = join(rootDir, 'dist', 'extension.js');
const pkg = JSON.parse(readFileSync(join(rootDir, 'package.json'), 'utf8')) as {
  version: string;
  contributes: { commands: Array<{ command: string }> };
};

interface MockUri {
  fsPath: string;
  toString(): string;
}

function makeUri(p: string): MockUri {
  return {
    fsPath: p,
    toString: () => `file://${p.replaceAll('\\', '/')}`,
  };
}

test('compiled dist/extension.js registers full + compact Explorer views, all commands, and nonce-CSP HTML', async () => {
  const registeredCommands: string[] = [];
  const registeredViews = new Map<
    string,
    { provider: { resolveWebviewView(view: unknown): void }; options: unknown }
  >();
  let disposedCount = 0;

  const mockVscode = {
    StatusBarAlignment: { Left: 1, Right: 2 },
    ConfigurationTarget: { Global: 1, Workspace: 2, WorkspaceFolder: 3 },
    ProgressLocation: { Notification: 15, Window: 10, SourceControl: 1 },
    ViewColumn: { One: 1 },
    ThemeColor: class ThemeColor {
      readonly id: string;
      constructor(id: string) {
        this.id = id;
      }
    },
    Uri: {
      joinPath: (base: MockUri, ...segments: string[]) => makeUri(join(base.fsPath, ...segments)),
      file: (p: string) => makeUri(p),
    },
    window: {
      createStatusBarItem: () => ({
        text: '',
        tooltip: '',
        command: '',
        backgroundColor: undefined,
        show() {},
        hide() {},
        dispose() {
          disposedCount += 1;
        },
      }),
      createOutputChannel: () => ({
        appendLine() {},
        show() {},
        dispose() {
          disposedCount += 1;
        },
      }),
      registerWebviewViewProvider: (
        viewType: string,
        provider: { resolveWebviewView(view: unknown): void },
        options: unknown,
      ) => {
        registeredViews.set(viewType, { provider, options });
        return { dispose() {} };
      },
      createWebviewPanel: () => ({
        webview: {
          options: {},
          cspSource: 'vscode-webview://mock',
          html: '',
          asWebviewUri: (uri: MockUri) => uri,
          postMessage: async () => true,
          onDidReceiveMessage: () => ({ dispose() {} }),
        },
        reveal() {},
        onDidDispose: () => ({ dispose() {} }),
        dispose() {},
      }),
      showInformationMessage: async () => undefined,
      showWarningMessage: async () => undefined,
      showErrorMessage: async () => undefined,
      withProgress: async (_opts: unknown, task: (p: { report(): void }) => unknown) => task({ report() {} }),
      showInputBox: async () => undefined,
      showQuickPick: async () => undefined,
      showOpenDialog: async () => undefined,
      showSaveDialog: async () => undefined,
      createTerminal: () => ({ show() {} }),
      onDidCloseTerminal: () => ({ dispose() {} }),
    },
    extensions: {
      getExtension: () => undefined,
    },
    workspace: {
      workspaceFolders: undefined,
      getConfiguration: () => ({
        get: <T>(key: string, defaultValue: T): T => {
          // Point to a guaranteed nonexistent path so this test NEVER executes the real CLI.
          if (key === 'executablePath') return '__nonexistent_mock_ccswap_binary__' as unknown as T;
          if (key === 'autoRefreshSeconds') return 0 as unknown as T;
          return defaultValue;
        },
        update: async () => undefined,
      }),
      onDidChangeConfiguration: () => ({ dispose() {} }),
    },
    commands: {
      registerCommand: (id: string, _handler: (...args: unknown[]) => unknown) => {
        registeredCommands.push(id);
        return { dispose() {} };
      },
      executeCommand: async () => undefined,
    },
  };

  const originalResolve = (Module as unknown as { _resolveFilename: (request: string, ...args: unknown[]) => string })._resolveFilename;
  const req = createRequire(import.meta.url);
  (Module as unknown as { _resolveFilename: (request: string, ...args: unknown[]) => string })._resolveFilename = function (
    request: string,
    ...rest: unknown[]
  ) {
    if (request === 'vscode') {
      return 'vscode';
    }
    return originalResolve.call(this, request, ...rest);
  };
  (Module as unknown as { _cache: Record<string, unknown> })._cache.vscode = {
    id: 'vscode',
    filename: 'vscode',
    loaded: true,
    exports: mockVscode,
  };

  try {
    const ext = req(distEntry) as {
      activate(context: unknown): void;
      deactivate(): void;
    };
    const subscriptions: Array<{ dispose(): void }> = [];
    ext.activate({
      extension: { packageJSON: { version: pkg.version } },
      extensionUri: makeUri(rootDir),
      subscriptions,
    });

    assert.equal(registeredViews.has('ccswap.panel'), true);
    assert.equal(registeredViews.has('ccswap.explorerView'), true);
    assert.deepEqual(registeredViews.get('ccswap.panel')?.options, {
      webviewOptions: { retainContextWhenHidden: true },
    });
    assert.deepEqual(registeredViews.get('ccswap.explorerView')?.options, {
      webviewOptions: { retainContextWhenHidden: true },
    });

    const expectedCommands = pkg.contributes.commands.map((c) => c.command).sort();
    assert.deepEqual([...registeredCommands].sort(), expectedCommands);

    // Resolve full panel webview.
    const fullWebview = {
      options: {},
      cspSource: 'vscode-webview://mock',
      html: '',
      asWebviewUri: (uri: MockUri) => uri,
      postMessage: async () => true,
      onDidReceiveMessage: () => ({ dispose() {} }),
    };
    registeredViews.get('ccswap.panel')?.provider.resolveWebviewView({
      webview: fullWebview,
      onDidDispose: () => ({ dispose() {} }),
    });
    assert.match(fullWebview.html, /Content-Security-Policy/);
    assert.match(fullWebview.html, /script-src 'nonce-[A-Za-z0-9+/=]+'/);
    assert.match(fullWebview.html, /data-mode="full"/);

    // Resolve compact Explorer webview.
    const compactWebview = {
      options: {},
      cspSource: 'vscode-webview://mock',
      html: '',
      asWebviewUri: (uri: MockUri) => uri,
      postMessage: async () => true,
      onDidReceiveMessage: () => ({ dispose() {} }),
    };
    registeredViews.get('ccswap.explorerView')?.provider.resolveWebviewView({
      webview: compactWebview,
      onDidDispose: () => ({ dispose() {} }),
    });
    assert.match(compactWebview.html, /data-mode="compact"/);
    assert.match(compactWebview.html, /media\/sidebar\.css/);
    assert.match(compactWebview.html, /media\/sidebar\.js/);

    ext.deactivate();
    for (const sub of subscriptions) {
      sub.dispose();
    }
    assert.ok(disposedCount >= 2);
  } finally {
    (Module as unknown as { _resolveFilename: (request: string, ...args: unknown[]) => string })._resolveFilename = originalResolve;
    delete (Module as unknown as { _cache: Record<string, unknown> })._cache.vscode;
  }
});

test('media/sidebar.js avoids inline style attributes so strict CSP never breaks quota bars', () => {
  const sidebarSource = readFileSync(join(rootDir, 'media', 'sidebar.js'), 'utf8');
  assert.equal(/\bstyle\s*:/.test(sidebarSource), false, 'Found inline style: attribute in media/sidebar.js');
});
