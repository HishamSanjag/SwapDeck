// The main changes of each version in plain words, newest first. The full list is in CHANGELOG.md.
// `tab` offers a button that opens that page.
window.swapdeckNews = [
  {
    version: '1.5.0',
    date: 'December 2026',
    items: [
      { icon: 'gauge', title: 'Your limits next to the clock', text: 'An icon in the Windows taskbar shows what you used of each tool. Click it for details and to switch accounts. Choose from four panels and five icons in Settings.', tab: 'config' },
      { icon: 'bell', title: 'A message when it matters', text: 'With the icon on, Windows tells you when Auto-Switch changed an account, or when one is almost out and Auto-Switch is off.' },
    ],
  },
  {
    version: '1.4.0',
    date: 'December 2026',
    items: [
      { icon: 'live', title: 'Live limits', text: 'Claude Code tells SwapDeck your usage after every reply, so Auto-Switch acts within seconds of your limit and your chats keep working.', tab: 'auto' },
      { icon: 'swap', title: 'Auto-Switch for each tool, in every window', text: 'Claude Code and Codex have their own switch and can both be on. Every VS Code window shows it, and another one carries on if one closes.', tab: 'auto' },
      { icon: 'eye', title: 'All accounts on one page', text: 'All shows both limits of each account in use, your other accounts, and a button to use any of them.', tab: 'accounts' },
      { icon: 'info', title: 'Tags explain themselves', text: 'Point at a tag such as Use now or Waiting, at a limit or at a group to read what it means.' },
      { icon: 'palette', title: 'A new look', text: 'New logo and icons, larger text, calmer account cards and clearer settings.' },
      { icon: 'news', title: "What's new, all in one place", text: 'This page lists everything since the version you had before, even if you skipped a few updates.' },
    ],
  },
  {
    version: '1.3.0',
    date: 'December 2026',
    items: [
      { icon: 'devices', title: 'Your Devices', text: 'Use the same Claude accounts on several computers without being signed out. Your devices send each other renewed sign-ins directly, encrypted.', tab: 'system' },
      { icon: 'shield', title: 'Lost sign-ins', text: 'SwapDeck asks you to update ccswap versions that could sign an account out, and shows Sign-in required right away.' },
      { icon: 'flame', title: 'Warm up in the Explorer', text: 'Start an idle 5-hour window from the small view too.' },
    ],
  },
  {
    version: '1.2.0',
    date: 'December 2026',
    items: [
      { icon: 'tab', title: 'Codex follows a switch by itself', text: 'The open Codex tab moves to the new account. No reload, and open chats continue.' },
      { icon: 'window', title: 'Antigravity too', text: 'The open Antigravity panel moves to the new account within seconds and returns to your chat.' },
    ],
  },
  {
    version: '1.1.0',
    date: 'December 2026',
    items: [
      { icon: 'login', title: 'Browser sign-in for every tool', text: 'Add or renew Claude, Codex and Antigravity accounts without losing the one in use.' },
      { icon: 'eye', title: 'All your tools at a glance', text: 'Choose All to see each tool, its tightest limit and what needs you.', tab: 'accounts' },
      { icon: 'grip', title: 'Your own order', text: 'Drag accounts, or use the arrow keys on the grip.' },
    ],
  },
  {
    version: '1.0.5',
    date: 'December 2026',
    items: [
      { icon: 'save', title: 'Move accounts between computers', text: 'Save to a file, load it elsewhere, or send accounts straight to WSL.', tab: 'system' },
      { icon: 'list', title: 'Groups you can arrange', text: 'Drag Active, Ready and Standby into the order you like.' },
    ],
  },
];
