import * as vscode from 'vscode';
import { CcswapClient } from './core/ccswapClient.ts';
import { NodeCliRunner } from './core/cliRunner.ts';
import { SidebarController } from './host/sidebarController.ts';
import { SetupWizardPanel, SidebarViewProvider } from './vscode/sidebarViewProvider.ts';
import { StatusBarController } from './vscode/statusBar.ts';
import { NEWS_SEEN_KEY, VscodeHostAdapter } from './vscode/vscodeHostAdapter.ts';

let controller: SidebarController | null = null;

export function activate(context: vscode.ExtensionContext): void {
  const pkgJson = context.extension?.packageJSON as { version?: unknown } | undefined;
  const extensionVersion = typeof pkgJson?.version === 'string' ? pkgJson.version : '';
  const firstRun = context.globalState?.get?.('swapdeck.onboardingShown') !== true;
  // Nothing is news to someone who just installed SwapDeck.
  if (firstRun) void context.globalState?.update?.(NEWS_SEEN_KEY, extensionVersion);
  const statusBar = new StatusBarController();
  const adapter = new VscodeHostAdapter(statusBar, extensionVersion, context.globalState, context.globalStorageUri?.fsPath, context.storageUri?.fsPath, context.secrets);
  const runner = new NodeCliRunner();
  const client = new CcswapClient({
    runner,
    logger: (level, msg) => adapter.log(level, msg),
  });
  controller = new SidebarController(client, adapter);

  const fullViewProvider = new SidebarViewProvider(
    context.extensionUri,
    controller,
    adapter,
    'full',
  );
  const compactViewProvider = new SidebarViewProvider(
    context.extensionUri,
    controller,
    adapter,
    'compact',
  );
  const setupPanel = new SetupWizardPanel(context.extensionUri, controller, adapter);
  adapter.setSetupHandlers(
    () => setupPanel.show(),
    () => setupPanel.close(),
  );

  context.subscriptions.push(
    statusBar,
    adapter,
    setupPanel,
    { dispose: () => void controller?.dispose() },
    vscode.window.registerWebviewViewProvider(SidebarViewProvider.viewType, fullViewProvider, {
      webviewOptions: { retainContextWhenHidden: true },
    }),
    vscode.window.registerWebviewViewProvider(
      SidebarViewProvider.compactViewType,
      compactViewProvider,
      { webviewOptions: { retainContextWhenHidden: true } },
    ),
    vscode.commands.registerCommand('ccswap.openPanel', async () => {
      await vscode.commands.executeCommand('workbench.view.extension.ccswap');
    }),
    vscode.commands.registerCommand('ccswap.openSetup', () => {
      setupPanel.show();
    }),
    vscode.commands.registerCommand('ccswap.refresh', async () => {
      await controller?.refresh(true);
    }),
    vscode.commands.registerCommand('ccswap.addAccount', async () => {
      await controller?.addAccountQuickPick();
    }),
    vscode.commands.registerCommand('ccswap.switchBest', async () => {
      await controller?.switchBestActiveProvider();
    }),
    vscode.commands.registerCommand('ccswap.switchAccount', async () => {
      await controller?.switchAccountQuickPick();
    }),
    vscode.commands.registerCommand('ccswap.openSession', async () => {
      await controller?.openSessionQuickPick();
    }),
    vscode.commands.registerCommand('ccswap.exportSessions', async () => {
      await controller?.exportSessionsFlow();
    }),
    vscode.commands.registerCommand('ccswap.importSessions', async () => {
      await controller?.importSessionsFlow();
    }),
    vscode.commands.registerCommand('ccswap.sendToWsl', async () => {
      await controller?.sendToWslFlow();
    }),
    vscode.commands.registerCommand('ccswap.connectDevice', async () => {
      await vscode.commands.executeCommand('workbench.view.extension.ccswap');
      await controller?.openTabAndLoad('system');
      await controller?.handleMessage({ type: 'connectDevice' });
    }),
    vscode.commands.registerCommand('ccswap.whatsNew', async () => {
      await vscode.commands.executeCommand('workbench.view.extension.ccswap');
      await controller?.openTabAndLoad('news');
    }),
    vscode.commands.registerCommand('ccswap.trayOptions', async () => {
      await vscode.commands.executeCommand('workbench.view.extension.ccswap');
      await controller?.openTabAndLoad('config');
    }),
    vscode.commands.registerCommand('ccswap.checkUpdate', async () => {
      await controller?.checkAndUpgradeTool();
    }),
    vscode.commands.registerCommand('ccswap.showDiagnostics', async () => {
      await vscode.commands.executeCommand('workbench.view.extension.ccswap');
      await controller?.openTabAndLoad('system');
    }),
    vscode.commands.registerCommand('ccswap.showOutput', () => {
      adapter.openOutput();
    }),
    vscode.workspace.onDidChangeConfiguration((event) => {
      if (event.affectsConfiguration('ccswap')) {
        controller?.onConfigChanged();
        void controller?.refresh(false);
      }
    }),
  );

  // Read-only initial refresh & optional background polling (never switches accounts).
  controller.startPolling();
  void controller.refresh(false);

  // Auto-open the Setup Wizard tab once on first install so users never have to hunt for the sidebar.
  if (firstRun) {
    void context.globalState?.update?.('swapdeck.onboardingShown', true);
    setupPanel.show();
  }
}

export async function deactivate(): Promise<void> {
  const closing = controller;
  controller = null;
  await closing?.dispose();
}
