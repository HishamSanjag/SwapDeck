(() => {
  const { core, event } = window.__TAURI__;
  const $ = (id) => document.getElementById(id);
  const FULL_PCT = 90;
  /** Tools whose other accounts are shown. */
  const opened = new Set(JSON.parse(localStorage.getItem('opened') ?? '[]'));
  let view = { tools: [], checkedAt: null, vsCode: false, checking: false, problem: null };
  let busy = false;
  let problem = null;

  function el(tag, props = {}, children = []) {
    const node = document.createElement(tag);
    for (const [key, value] of Object.entries(props)) {
      if (key === 'text') node.textContent = value;
      else if (key === 'onClick') node.addEventListener('click', value);
      else if (typeof value === 'boolean') node.toggleAttribute(key, value);
      else if (value !== null && value !== undefined) node.setAttribute(key, value);
    }
    node.append(...children.filter(Boolean));
    return node;
  }

  function chevron(up) {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 16 16');
    svg.setAttribute('aria-hidden', 'true');
    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    path.setAttribute('d', up ? 'm4 9.800 4-4 4 4' : 'm4 6.200 4 4 4-4');
    svg.append(path);
    return svg;
  }

  function until(resetsAt) {
    const minutes = Math.floor((Date.parse(resetsAt ?? '') - Date.now()) / 60_000);
    if (!(minutes >= 0)) return '';
    if (minutes < 60) return `${minutes}m`;
    return minutes < 1440 ? `${Math.floor(minutes / 60)}h ${minutes % 60}m` : `${Math.floor(minutes / 1440)}d ${Math.floor((minutes % 1440) / 60)}h`;
  }

  const pctOf = (account) => account.top?.pct ?? 0;
  const pctText = (tool, pct) => (tool.left ? `${100 - pct}% left` : `${pct}% used`);

  function limit(tool, item) {
    const value = tool.left ? 100 - item.pct : item.pct;
    const back = until(item.resetsAt);
    const fill = el('i');
    fill.style.width = `${value}%`;
    return el('div', { class: `limit${item.pct >= FULL_PCT ? ' full' : item.pct >= 50 ? ' warn' : ''}`, title: `${pctText(tool, item.pct)}${back ? `, resets in ${back}` : ''}` }, [
      el('div', {}, [el('b', { text: item.label }), el('span', { text: `${value}%${tool.left ? ' left' : ''}` }), el('span', { text: back })]),
      el('div', { class: 'bar' }, [fill]),
    ]);
  }

  async function act(request) {
    if (busy) return;
    busy = true;
    problem = null;
    render();
    try {
      await core.invoke('act', { request });
    } catch (err) {
      problem = String(err);
    }
    busy = false;
    render();
  }

  function other(tool, account) {
    const back = until(account.top?.resetsAt);
    const full = pctOf(account) >= 100;
    const needsVsCode = tool.id === 'agy' && !view.vsCode;
    const text = account.signIn ? 'Sign-in required' : full ? (back ? `back in ${back}` : 'used up') : account.top ? pctText(tool, account.top.pct) : '';
    const active = tool.accounts.find((a) => a.active);
    return el('div', { class: 'row' }, [
      el('div', { class: 'name', title: account.next ? `${account.name}, next in line` : account.name, text: account.name }),
      el('span', { class: `state${account.signIn || full ? ' bad' : ''}`, text }),
      account.signIn
        ? el('button', { class: 'use', text: 'Fix', title: 'Sign in again in VS Code', disabled: busy, 'data-key': `fix ${tool.id} ${account.number}`, onClick: () => act({ do: 'open' }) })
        : el('button', {
            class: `use${account.next && active && pctOf(active) >= FULL_PCT ? ' go' : ''}`,
            text: 'Use',
            title: needsVsCode ? 'Open VS Code to switch Antigravity' : `Switch ${tool.label} to ${account.name}`,
            'aria-label': `Use ${account.name} for ${tool.label}`,
            disabled: busy || needsVsCode,
            'data-key': `use ${tool.id} ${account.number}`,
            onClick: () => act({ do: 'use', tool: tool.id, number: account.number }),
          }),
    ]);
  }

  function card(tool) {
    const active = tool.accounts.find((a) => a.active);
    // The next one first, those that cannot be used last.
    const order = (a) => (a.next ? -1 : a.signIn || a.off ? 1000 : pctOf(a));
    const others = tool.accounts.filter((a) => !a.active).sort((a, b) => order(a) - order(b));
    const open = opened.has(tool.id);
    // Closed, it shows another account only when it is time to use one.
    const needsOne = !active || active.signIn || pctOf(active) >= FULL_PCT;
    const shown = open ? others : needsOne ? others.filter((a) => a.next) : [];
    const toggle = () => {
      if (!opened.delete(tool.id)) opened.add(tool.id);
      localStorage.setItem('opened', JSON.stringify([...opened]));
      render();
    };
    const title = [el('h2', { text: tool.label }), el('span', { text: active ? active.name : 'no account in use' })];
    return el('section', { class: 'tool' }, [
      el('div', { class: 'head' }, [
        others.length > 0
          ? el('button', { class: 'open', 'aria-expanded': String(open), title: open ? 'Hide the other accounts' : 'Show the other accounts', 'data-key': `more ${tool.id}`, onClick: toggle }, [...title, chevron(open)])
          : el('div', { class: 'open' }, title),
        tool.auto === null
          ? null
          : el('button', {
              class: 'switch',
              role: 'switch',
              'aria-checked': String(tool.auto),
              'aria-label': `Auto switch for ${tool.label}`,
              title: view.vsCode ? 'Moves to the next account when a limit is reached' : 'Auto switch works while VS Code is open',
              disabled: busy || !view.vsCode,
              'data-key': `auto ${tool.id}`,
              onClick: () => act({ do: 'auto', tool: tool.id, on: !tool.auto }),
            }, ['Auto', el('i')]),
      ]),
      active?.signIn
        ? el('div', { class: 'row' }, [
            el('div', { class: 'name hint bad', text: 'Sign-in required' }),
            el('button', { class: 'use', text: 'Fix', title: 'Sign in again in VS Code', disabled: busy, 'data-key': `fix ${tool.id} ${active.number}`, onClick: () => act({ do: 'open' }) }),
          ])
        : active && active.limits.length > 0
          ? el('div', { class: 'limits' }, active.limits.map((item) => limit(tool, item)))
          : active
            ? el('div', { class: 'hint', text: 'No usage yet' })
            : null,
      shown.length > 0 ? el('div', { class: 'others' }, shown.map((account) => other(tool, account))) : null,
    ]);
  }

  /** The one line on top: what needs the user, or else how fresh the numbers are. */
  function status() {
    const actives = view.tools.map((tool) => ({ tool, account: tool.accounts.find((a) => a.active) }));
    const out = actives.find(({ account }) => account?.signIn);
    if (out) return { bad: true, text: `${out.tool.label} needs a sign-in` };
    const low = actives.find(({ account }) => account && pctOf(account) >= FULL_PCT);
    if (low) return { bad: true, text: `${low.tool.label} is almost out` };
    if (!view.vsCode && view.tools.length > 0) return { text: 'VS Code is closed' };
    return { text: 'SwapDeck' };
  }

  function checkedText() {
    const minutes = Math.floor((Date.now() - Date.parse(view.checkedAt ?? '')) / 60_000);
    if (!(minutes >= 0)) return 'Not checked yet';
    return minutes < 1 ? 'Checked just now' : minutes < 60 ? `Checked ${minutes} min ago` : `Checked at ${new Date(view.checkedAt).toLocaleString()}`;
  }

  function render() {
    const focused = document.activeElement?.dataset?.key;
    document.body.classList.toggle('busy', busy || view.checking);
    $('check').disabled = busy || view.checking;
    const shown = problem ?? view.problem;
    $('problem').hidden = !shown;
    if ($('problem').textContent !== (shown ?? '')) $('problem').textContent = shown ?? '';
    const { text, bad = false } = status();
    if ($('status').textContent !== text) $('status').textContent = text;
    $('status').classList.toggle('bad', bad);
    $('status').title = checkedText();
    $('check').title = `Check usage now. ${checkedText()}.`;
    $('tools').replaceChildren(
      ...(view.tools.length > 0
        ? view.tools.map(card)
        : [el('p', { class: 'empty', text: view.checking ? 'Reading your accounts…' : 'No accounts yet. Open SwapDeck in VS Code to add one.' })]),
    );
    if (focused) document.querySelector(`[data-key="${CSS.escape(focused)}"]`)?.focus();
    fit();
  }

  let told = 0;
  function fit() {
    const height = Math.ceil(document.body.getBoundingClientRect().height);
    if (height === told) return;
    told = height;
    void core.invoke('fit', { height });
  }

  function show(next) {
    view = next;
    render();
  }

  $('check').addEventListener('click', () => act({ do: 'check' }));
  $('open').addEventListener('click', () => act({ do: 'open' }));
  addEventListener('keydown', (e) => {
    if (e.key === 'Escape') void core.invoke('hide');
  });
  // The panel is an app, not a web page.
  addEventListener('contextmenu', (e) => e.preventDefault());
  void event.listen('view', (e) => show(e.payload));
  void event.listen('open', () => {
    problem = null;
    scrollTo(0, 0);
    document.activeElement?.blur();
    render();
  });
  setInterval(render, 30_000);
  void core.invoke('current').then(show);
})();
