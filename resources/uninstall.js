// VS Code runs this after SwapDeck was uninstalled. It closes the icon next to the clock and removes its files.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const dir = path.join(os.homedir(), '.claude-swap-backup', 'swapdeck', 'tray');
const local = path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'SwapDeck', 'tray');

async function main() {
  if (process.platform !== 'win32' || !fs.existsSync(dir)) return;
  const running = path.join(dir, 'app.json');
  const wasRunning = fs.existsSync(running);
  // An app that is not running reads this the next time it starts, cleans up and ends.
  fs.writeFileSync(path.join(dir, 'off'), '');
  for (let i = 0; i < 50 && fs.existsSync(running); i += 1) await new Promise((resolve) => setTimeout(resolve, 100));
  if (!wasRunning || fs.existsSync(running)) return;
  const options = { recursive: true, force: true, maxRetries: 20, retryDelay: 100 };
  for (const name of ['swapdeck-tray.exe', 'webview']) fs.rmSync(path.join(local, name), options);
  fs.rmdirSync(local);
}

main().catch(() => {});
