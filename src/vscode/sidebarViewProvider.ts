import { randomBytes } from 'node:crypto';
import * as vscode from 'vscode';
import type { HostToWebviewMessage, WebviewToHostMessage } from '../core/types.ts';
import type { SidebarController } from '../host/sidebarController.ts';
import type { VscodeHostAdapter } from './vscodeHostAdapter.ts';

export type WebviewDisplayMode = 'full' | 'compact' | 'wizard';

export function buildWebviewHtml(
  cspSource: string,
  styleUri: vscode.Uri,
  scriptUris: vscode.Uri[],
  nonce: string,
  mode: WebviewDisplayMode,
  iconUri?: vscode.Uri,
): string {
  const iconAttr = iconUri ? ` data-icon="${iconUri.toString()}"` : '';
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <meta
    http-equiv="Content-Security-Policy"
    content="default-src 'none'; style-src ${cspSource}; script-src 'nonce-${nonce}'; img-src ${cspSource};"
  />
  <link rel="stylesheet" href="${styleUri.toString()}" />
  <title>SwapDeck</title>
</head>
<body data-mode="${mode}"${iconAttr}>
  <div id="app"></div>
${scriptUris.map((uri) => `  <script nonce="${nonce}" src="${uri.toString()}"></script>`).join('\n')}
</body>
</html>`;
}

/** The panel script comes last; it uses the others. */
function panelScripts(webview: vscode.Webview, extensionUri: vscode.Uri): vscode.Uri[] {
  return ['icons.js', 'whats-new.js', 'settings-text.js', 'tray-options.js', 'sidebar.js'].map((name) => webview.asWebviewUri(vscode.Uri.joinPath(extensionUri, 'media', name)));
}

export class SidebarViewProvider implements vscode.WebviewViewProvider {
  public static readonly viewType = 'ccswap.panel';
  public static readonly compactViewType = 'ccswap.explorerView';

  private readonly extensionUri: vscode.Uri;
  private readonly controller: SidebarController;
  private readonly adapter: VscodeHostAdapter;
  private readonly mode: 'full' | 'compact';

  constructor(
    extensionUri: vscode.Uri,
    controller: SidebarController,
    adapter: VscodeHostAdapter,
    mode: 'full' | 'compact' = 'full',
  ) {
    this.extensionUri = extensionUri;
    this.controller = controller;
    this.adapter = adapter;
    this.mode = mode;
  }

  resolveWebviewView(webviewView: vscode.WebviewView): void {
    const { webview } = webviewView;

    webview.options = {
      enableScripts: true,
      localResourceRoots: [
        vscode.Uri.joinPath(this.extensionUri, 'media'),
        vscode.Uri.joinPath(this.extensionUri, 'resources'),
      ],
    };

    const styleUri = webview.asWebviewUri(
      vscode.Uri.joinPath(this.extensionUri, 'media', 'sidebar.css'),
    );
    const iconUri = webview.asWebviewUri(
      vscode.Uri.joinPath(this.extensionUri, 'resources', 'icon.png'),
    );
    const nonce = randomBytes(16).toString('base64');

    webview.html = buildWebviewHtml(
      webview.cspSource,
      styleUri,
      panelScripts(webview, this.extensionUri),
      nonce,
      this.mode,
      iconUri,
    );

    const removeListener = this.adapter.addPostMessageListener((message: HostToWebviewMessage) => {
      void webview.postMessage(message);
    });

    const msgSub = webview.onDidReceiveMessage((raw: unknown) => {
      if (raw && typeof raw === 'object' && 'type' in raw) {
        void this.controller.handleMessage(raw as WebviewToHostMessage);
      }
    });

    webviewView.onDidDispose(() => {
      msgSub.dispose();
      removeListener();
    });
  }
}

export class SetupWizardPanel implements vscode.Disposable {
  public static readonly viewType = 'ccswap.setupWizard';

  private readonly extensionUri: vscode.Uri;
  private readonly controller: SidebarController;
  private readonly adapter: VscodeHostAdapter;
  private panel: vscode.WebviewPanel | null = null;
  private cleanupFns: Array<() => void> = [];

  constructor(
    extensionUri: vscode.Uri,
    controller: SidebarController,
    adapter: VscodeHostAdapter,
  ) {
    this.extensionUri = extensionUri;
    this.controller = controller;
    this.adapter = adapter;
  }

  show(): void {
    if (this.panel) {
      this.panel.reveal(vscode.ViewColumn.One);
      return;
    }

    const panel = vscode.window.createWebviewPanel(
      SetupWizardPanel.viewType,
      'SwapDeck Setup',
      vscode.ViewColumn.One,
      {
        enableScripts: true,
        retainContextWhenHidden: true,
        localResourceRoots: [
          vscode.Uri.joinPath(this.extensionUri, 'media'),
          vscode.Uri.joinPath(this.extensionUri, 'resources'),
        ],
      },
    );
    this.panel = panel;

    const { webview } = panel;
    const styleUri = webview.asWebviewUri(
      vscode.Uri.joinPath(this.extensionUri, 'media', 'sidebar.css'),
    );
    const iconUri = webview.asWebviewUri(
      vscode.Uri.joinPath(this.extensionUri, 'resources', 'icon.png'),
    );
    const nonce = randomBytes(16).toString('base64');
    webview.html = buildWebviewHtml(
      webview.cspSource,
      styleUri,
      panelScripts(webview, this.extensionUri),
      nonce,
      'wizard',
      iconUri,
    );

    const removeListener = this.adapter.addPostMessageListener((message: HostToWebviewMessage) => {
      void webview.postMessage(message);
    });
    const msgSub = webview.onDidReceiveMessage((raw: unknown) => {
      if (raw && typeof raw === 'object' && 'type' in raw) {
        void this.controller.handleMessage(raw as WebviewToHostMessage);
      }
    });

    this.cleanupFns = [removeListener, () => msgSub.dispose()];

    panel.onDidDispose(() => {
      for (const fn of this.cleanupFns) {
        fn();
      }
      this.cleanupFns = [];
      this.panel = null;
    });
  }

  close(): void {
    if (this.panel) {
      this.panel.dispose();
    }
  }

  dispose(): void {
    this.close();
  }
}
