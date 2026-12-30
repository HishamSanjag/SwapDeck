(() => {
  const { core, event } = window.__TAURI__;
  const $ = (id) => document.getElementById(id);
  const FULL_PCT = 90;
  const NS = 'http://www.w3.org/2000/svg';
  /** Tools whose other accounts are shown. */
  const opened = new Set(JSON.parse(localStorage.getItem('opened') ?? '[]'));
  let view = { tools: [], checkedAt: null, vsCode: false, checking: false, problem: null, options: { look: 'cards', theme: 'auto', hide: [] } };
  let inOptions = false;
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

  function draw(viewBox, shapes) {
    const svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('viewBox', viewBox);
    svg.setAttribute('aria-hidden', 'true');
    for (const [tag, attributes] of shapes) {
      const shape = document.createElementNS(NS, tag);
      for (const [key, value] of Object.entries(attributes)) shape.setAttribute(key, value);
      svg.append(shape);
    }
    return svg;
  }
  const chevron = (up) => draw('0 0 16 16', [['path', { d: up ? 'm4 9.800 4-4 4 4' : 'm4 6.200 4 4 4-4' }]]);

  function until(resetsAt) {
    const minutes = Math.floor((Date.parse(resetsAt ?? '') - Date.now()) / 60_000);
    if (!(minutes >= 0)) return '';
    if (minutes < 60) return `${minutes}m`;
    return minutes < 1440 ? `${Math.floor(minutes / 60)}h ${minutes % 60}m` : `${Math.floor(minutes / 1440)}d ${Math.floor((minutes % 1440) / 60)}h`;
  }

  const pctOf = (account) => account.top?.pct ?? 0;
  const pctText = (tool, pct) => (tool.left ? `${100 - pct}% left` : `${pct}% used`);
  const tone = (pct) => (pct >= FULL_PCT ? 'full' : pct >= 50 ? 'warn' : '');
  const activeOf = (tool) => tool.accounts.find((a) => a.active);

  /** Without the part after the @ where that is enough to tell the accounts of a tool apart. */
  function nameOf(tool, account) {
    const short = (a) => a.name.replace(/@[^@\s]+$/, '');
    return tool.accounts.filter((a) => short(a) === short(account)).length === 1 ? short(account) : account.name;
  }

  // The next one first, those that cannot be used last.
  const order = (a) => (a.next ? -1 : a.signIn || a.off ? 1000 : pctOf(a));
  const othersOf = (tool) => tool.accounts.filter((a) => !a.active).sort((a, b) => order(a) - order(b));

  function limit(tool, item) {
    const value = tool.left ? 100 - item.pct : item.pct;
    const back = until(item.resetsAt);
    const fill = el('i');
    fill.style.width = `${value}%`;
    return el('div', { class: `limit ${tone(item.pct)}`, title: `${item.label}: ${pctText(tool, item.pct)}${back ? `, resets in ${back}` : ''}` }, [
      el('div', {}, [el('b', { text: item.label }), el('strong', { text: `${value}%` }), el('span', { text: back })]),
      el('div', { class: 'bar' }, [fill]),
    ]);
  }
  const limits = (tool, account) => el('div', { class: 'limits' }, account.limits.map((item) => limit(tool, item)));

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

  function useButton(tool, account, text = 'Use') {
    if (account.signIn) {
      return el('button', { class: 'use', text: 'Fix', title: 'Sign in again in VS Code', disabled: busy, 'data-key': `fix ${tool.id} ${account.number}`, onClick: () => act({ do: 'open' }) });
    }
    const active = activeOf(tool);
    const needsVsCode = tool.id === 'agy' && !view.vsCode;
    return el('button', {
      class: `use${account.next && active && pctOf(active) >= FULL_PCT && tool.auto !== true ? ' go' : ''}`,
      text,
      title: needsVsCode ? 'Open VS Code to switch Antigravity' : `Switch ${tool.label} to ${account.name}`,
      'aria-label': `Use ${account.name} for ${tool.label}`,
      disabled: busy || needsVsCode,
      'data-key': `use ${tool.id} ${account.number}`,
      onClick: () => act({ do: 'use', tool: tool.id, number: account.number }),
    });
  }

  function stateText(tool, account) {
    const back = until(account.top?.resetsAt);
    const full = pctOf(account) >= 100;
    return el('span', {
      class: `state${account.signIn || full ? ' bad' : ''}`,
      text: account.signIn ? 'Sign-in required' : full ? (back ? `back in ${back}` : 'used up') : account.top ? pctText(tool, account.top.pct) : '',
    });
  }

  function other(tool, account) {
    return el('div', { class: 'row' }, [
      el('div', { class: 'name', title: account.name }, [nameOf(tool, account), account.next ? el('em', { text: 'Next' }) : null]),
      stateText(tool, account),
      useButton(tool, account),
    ]);
  }

  function autoSwitch(tool) {
    if (tool.auto === null) return null;
    return el('button', {
      class: 'auto',
      role: 'switch',
      'aria-checked': String(tool.auto),
      'aria-label': `Auto switch for ${tool.label}`,
      title: view.vsCode ? 'Moves to the next account when a limit is reached' : 'Auto switch works while VS Code is open',
      disabled: busy || !view.vsCode,
      'data-key': `auto ${tool.id}`,
      onClick: () => act({ do: 'auto', tool: tool.id, on: !tool.auto }),
    }, ['Auto', el('i', { class: 'switch' })]);
  }

  function toggle(tool, only = false) {
    const was = opened.has(tool.id);
    if (only) opened.clear();
    if (was) opened.delete(tool.id);
    else opened.add(tool.id);
    localStorage.setItem('opened', JSON.stringify([...opened]));
    render();
  }

  /** What the account in use shows when it has no limits to draw. */
  function noLimits(tool, active) {
    if (!active) return el('div', { class: 'hint', text: 'No account in use. Choose one below.' });
    if (!active.signIn) return el('div', { class: 'hint', text: 'No usage yet' });
    return el('div', { class: 'row' }, [el('div', { class: 'name hint bad', text: 'Sign-in required' }), useButton(tool, active)]);
  }

  const looks = {
    cards(tools) {
      return tools.map((tool) => {
        const active = activeOf(tool);
        const others = othersOf(tool);
        const open = opened.has(tool.id);
        return el('section', { class: 'tool' }, [
          el('div', { class: 'head' }, [el('h2', { text: tool.label }), autoSwitch(tool)]),
          el('div', { class: 'active' }, [
            active ? el('div', { class: 'row' }, [el('div', { class: 'name', title: active.name, text: nameOf(tool, active) }), active.signIn ? null : el('span', { class: 'state ok', text: 'In use' })]) : null,
            active && !active.signIn && active.limits.length > 0 ? limits(tool, active) : noLimits(tool, active),
          ]),
          ...(open || others.length === 2 ? others : others.slice(0, 1)).map((account) => other(tool, account)),
          others.length > 2
            ? el('button', { class: 'more', 'aria-expanded': String(open), 'data-key': `more ${tool.id}`, onClick: () => toggle(tool) }, [open ? 'Show less' : `${others.length - 1} more accounts`, chevron(open)])
            : null,
        ]);
      });
    },

    accounts(tools) {
      return tools.map((tool) => el('section', { class: 'tool' }, [
        el('div', { class: 'head' }, [el('h2', { text: tool.label }), autoSwitch(tool)]),
        ...[activeOf(tool), ...othersOf(tool)].filter(Boolean).map((account) => {
          const plain = account.signIn || account.limits.length === 0 || (pctOf(account) >= 100 && !account.active);
          return el('div', { class: `account${account.active ? ' in-use' : ''}` }, [
            el('div', { class: 'name', title: account.name }, [nameOf(tool, account), account.next ? el('em', { text: 'Next' }) : null]),
            ...(plain ? [stateText(tool, account)] : [account.limits[0], account.limits[1]].map((item) => (item ? limit(tool, item) : el('div')))),
            account.active && !account.signIn ? el('span', { class: 'now', text: 'In use' }) : useButton(tool, account),
          ]);
        }),
      ]));
    },

    rings(tools) {
      const chosen = tools.find((tool) => opened.has(tool.id)) ?? tools.find((tool) => needsUser(tool));
      const arc = (item, r) => [
        ['circle', { cx: 39, cy: 39, r }],
        ...(item && item.pct > 0 ? [['circle', { class: `on ${tone(item.pct)}`, cx: 39, cy: 39, r, pathLength: 100, 'stroke-dasharray': `${Math.max(1, item.pct)} 100` }]] : []),
      ];
      const tiles = el('div', { class: 'tiles' }, tools.map((tool) => {
        const active = activeOf(tool);
        const [first, second] = active?.limits ?? [];
        const top = active?.top;
        const back = until(top?.resetsAt);
        return el('button', {
          class: 'tile',
          title: active ? `${active.name}\n${active.limits.map((l) => `${l.label}: ${pctText(tool, l.pct)}${until(l.resetsAt) ? `, resets in ${until(l.resetsAt)}` : ''}`).join('\n')}` : '',
          'aria-expanded': String(tool === chosen),
          'data-key': `more ${tool.id}`,
          onClick: () => toggle(tool, true),
        }, [
          el('div', { class: 'dial' }, [
            draw('0 0 78 78', [...arc(first, 35), ...(second ? arc(second, 26) : [])]),
            el('div', {}, active?.signIn ? ['!'] : [top ? `${tool.left ? 100 - top.pct : top.pct}%` : '–', top ? el('small', { text: top.label }) : null]),
          ]),
          el('strong', { text: tool.label }),
          el('span', { text: active ? nameOf(tool, active) : 'none in use' }),
          el('span', { class: active?.signIn ? 'bad' : '', text: active?.signIn ? 'Sign in' : back ? `reset ${back}` : ' ' }),
        ]);
      }));
      tiles.style.setProperty('--n', String(tools.length === 4 ? 2 : Math.min(3, tools.length)));
      if (!chosen) return [tiles];
      const active = activeOf(chosen);
      return [tiles, el('section', { class: 'detail' }, [
        el('div', { class: 'head' }, [el('h2', { text: chosen.label }), autoSwitch(chosen)]),
        active && !active.signIn && active.limits.length > 0 ? limits(chosen, active) : noLimits(chosen, active),
        ...othersOf(chosen).map((account) => other(chosen, account)),
      ])];
    },

    small(tools) {
      return tools.map((tool) => {
        const active = activeOf(tool);
        const others = othersOf(tool);
        const open = opened.has(tool.id);
        // Closed, it shows another account only when it is time to use one.
        const shown = open ? others : needsUser(tool) ? others.filter((a) => a.next) : [];
        const title = [el('h2', { text: tool.label }), el('span', { text: active ? nameOf(tool, active) : 'no account in use', title: active?.name })];
        return el('section', { class: 'tool' }, [
          el('div', { class: 'head' }, [
            others.length > 0
              ? el('button', { class: 'title', 'aria-expanded': String(open), title: open ? 'Hide the other accounts' : 'Show the other accounts', 'data-key': `more ${tool.id}`, onClick: () => toggle(tool) }, [...title, chevron(open)])
              : el('div', { class: 'title' }, title),
            autoSwitch(tool),
          ]),
          active && !active.signIn && active.limits.length > 0 ? limits(tool, active) : noLimits(tool, active),
          ...shown.map((account) => other(tool, account)),
        ]);
      });
    },
  };

  /** Auto-Switch takes care of a full limit by itself. */
  function needsUser(tool) {
    const active = activeOf(tool);
    return !active || active.signIn || (pctOf(active) >= FULL_PCT && tool.auto !== true);
  }

  /** The one line on top: what needs the user. */
  function status(tools) {
    const tool = tools.find((t) => activeOf(t)?.signIn) ?? tools.find((t) => activeOf(t) && needsUser(t));
    if (tool) return { bad: true, text: activeOf(tool).signIn ? `${tool.label} needs a sign-in` : `${tool.label} is almost out` };
    return { text: !view.vsCode && tools.length > 0 ? 'VS Code is closed' : 'SwapDeck' };
  }

  function checkedText() {
    const minutes = Math.floor((Date.now() - Date.parse(view.checkedAt ?? '')) / 60_000);
    if (!(minutes >= 0)) return 'Not checked yet';
    return minutes < 1 ? 'Checked just now' : minutes < 60 ? `Checked ${minutes} min ago` : `Checked at ${new Date(view.checkedAt).toLocaleString()}`;
  }

  async function setOption(key, value) {
    view = { ...view, options: { ...view.options, [key]: value } };
    render();
    try {
      await core.invoke('set_option', { key, value });
    } catch (err) {
      problem = String(err);
      render();
    }
  }

  function render() {
    const focused = document.activeElement?.dataset?.key;
    const { look, theme, hide } = view.options;
    const visible = view.tools.filter((tool) => !hide.includes(tool.id));
    const tools = visible.length > 0 ? visible : view.tools;
    const name = inOptions ? 'options' : Object.hasOwn(looks, look) ? look : 'cards';
    if (theme === 'auto') delete document.documentElement.dataset.theme;
    else document.documentElement.dataset.theme = theme;
    document.body.className = `${name}${tools.length < 3 ? ' two' : ''}${busy || view.checking ? ' busy' : ''}`;
    $('check').disabled = busy || view.checking;
    const { text, bad = false } = inOptions ? { text: 'Options' } : status(tools);
    if ($('status').textContent !== text) $('status').textContent = text;
    $('status').classList.toggle('bad', bad);
    $('status').title = inOptions ? '' : checkedText();
    $('check').title = `Check usage now. ${checkedText()}.`;
    $('back').hidden = !inOptions;
    $('logo').hidden = inOptions;
    for (const id of ['check', 'open', 'options']) $(id).hidden = inOptions;
    const shown = problem ?? view.problem;
    $('problem').hidden = !shown;
    if ($('problem').textContent !== (shown ?? '')) $('problem').textContent = shown ?? '';
    $('tools').replaceChildren(
      ...(inOptions
        ? window.swapdeckTray.build(view.options, view.tools.map((tool) => [tool.id, tool.label]), setOption)
        : tools.length > 0
          ? looks[name](tools)
          : [el('p', { class: 'empty', text: view.checking ? 'Reading your accounts…' : 'No accounts yet. Open SwapDeck in VS Code to add one.' })]),
    );
    if (focused) document.querySelector(`[data-key="${CSS.escape(focused)}"]`)?.focus();
    fit();
  }

  let told = '';
  function fit() {
    const { width, height } = document.body.getBoundingClientRect();
    const size = { width: Math.ceil(width), height: Math.ceil(height) };
    if (JSON.stringify(size) === told) return;
    told = JSON.stringify(size);
    void core.invoke('fit', size);
  }

  function show(next) {
    view = next;
    render();
  }

  function openOptions(on) {
    inOptions = on;
    problem = null;
    scrollTo(0, 0);
    render();
  }

  $('check').addEventListener('click', () => act({ do: 'check' }));
  $('open').addEventListener('click', () => act({ do: 'open' }));
  $('options').addEventListener('click', () => openOptions(true));
  $('back').addEventListener('click', () => openOptions(false));
  addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    if (inOptions) openOptions(false);
    else void core.invoke('hide');
  });
  // The panel is an app, not a web page.
  addEventListener('contextmenu', (e) => e.preventDefault());
  void event.listen('view', (e) => show(e.payload));
  void event.listen('open', (e) => {
    document.activeElement?.blur();
    openOptions(e.payload === 'options');
  });
  setInterval(render, 30_000);
  void core.invoke('current').then(show);
})();
