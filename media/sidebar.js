(() => {
  // @ts-ignore - provided by VS Code webview runtime
  const vscode = acquireVsCodeApi();
  const root = document.getElementById('app');
  const rawMode = document.body?.dataset?.mode;
  const viewMode = rawMode === 'compact' ? 'compact' : rawMode === 'wizard' ? 'wizard' : 'full';
  const logoUri = document.body?.dataset?.icon || '';

  /** @type {any} */
  let state = null;
  let tipsOpen = false;
  let resetFilterProvider = null;
  const recommendedKeys = new Set(['claude.disableAccountDialog', 'usage.resetGrants']);
  let configFilter = '';
  let addDrawerOpen = false;
  let onboardingStep = 0;
  let interviewStep = 0;
  const providerNames = {
    claude: 'Claude Code',
    codex: 'OpenAI Codex',
    agy: 'Antigravity',
    'opencode-ultra': 'OpenCode Ultra',
  };
  let selectedTools = new Set();
  function providerEnabled(id) {
    return !state.enabledProviders || state.enabledProviders.includes(id);
  }
  let stayInSidebarWizard = false;
  /** @type {string | null} */
  let addProviderId = null;
  let toastExpanded = false;
  let lastToastKey = '';
  /** @type {string | null} */
  let dismissedNoticeId = null;
  /** @type {number | null} */
  let toastAutoTimer = null;
  let firstStateLoaded = false;
  /** @type {string | null} */
  let expandedCardKey = null;
  /** @type {string | null} */
  let openSessionCardKey = null;
  /** @type {Set<string>} */
  const collapsedGroups = new Set();
  let resetTimelineCollapsed = false;
  /** The tool that Check now is about. */
  let checkProviderId = null;
  /** The card on the System page to scroll to once it is drawn. */
  let showNext = '';

  function post(msg) {
    vscode.postMessage(msg);
  }

  const icon = window.swapdeckIcon;

  /** A button that shows only an icon. Its name is the tooltip and what a screen reader says. */
  function iconButton(name, title, onClick, attrs = {}) {
    return el('button', { icon: name, title, 'aria-label': title, onClick, ...attrs, class: `btn icon-btn ghost ${attrs.class || ''}`.trim() });
  }

  /**
   * Safe DOM element builder — never uses innerHTML for CLI/external data.
   */
  function el(tag, attrs = {}, children = []) {
    const node = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (v === undefined || v === null || v === false || k === 'icon' || k === 'iconEnd') continue;
      if (k === 'class') {
        node.className = String(v);
      } else if (k === 'text') {
        node.textContent = String(v);
      } else if (k === 'title') {
        node.title = String(v);
      } else if (k === 'tip') {
        node.dataset.tip = String(v);
        node.setAttribute('aria-description', String(v));
      } else if (k.startsWith('on') && typeof v === 'function') {
        node.addEventListener(k.slice(2).toLowerCase(), v);
      } else if (v === true) {
        node.setAttribute(k, '');
      } else {
        node.setAttribute(k, String(v));
      }
    }
    for (const child of children) {
      if (child === null || child === undefined || child === false) continue;
      if (typeof child === 'string' || typeof child === 'number') {
        node.appendChild(document.createTextNode(String(child)));
      } else {
        node.appendChild(child);
      }
    }
    if (attrs.icon) node.prepend(icon(attrs.icon));
    if (attrs.iconEnd) node.append(icon(attrs.iconEnd));
    return node;
  }

  // Explanations on hover. Unlike a `title` they appear at once, and a refresh of the panel does not close them.
  const tipBox = el('div', { class: 'tip', role: 'tooltip', hidden: true });
  document.body?.appendChild(tipBox);
  let tipText = '';
  let tipTimer = 0;
  let pointer = null;

  function hideTip() {
    window.clearTimeout(tipTimer);
    tipText = '';
    tipBox.hidden = true;
  }

  function showTip(node) {
    tipBox.textContent = node.dataset.tip;
    tipBox.hidden = false;
    const at = node.getBoundingClientRect();
    const box = tipBox.getBoundingClientRect();
    const width = document.documentElement.clientWidth;
    const below = at.bottom + 6;
    tipBox.style.left = `${Math.max(6, Math.min(at.left, width - box.width - 6))}px`;
    tipBox.style.top = `${below + box.height > window.innerHeight - 4 && at.top > box.height + 8 ? at.top - box.height - 6 : below}px`;
  }

  function tipUnderPointer() {
    return pointer && document.elementFromPoint(pointer.x, pointer.y)?.closest('[data-tip]');
  }

  function followTip(node) {
    if (!node) return hideTip();
    if (node.dataset.tip === tipText) {
      if (!tipBox.hidden) showTip(node);
      return undefined;
    }
    const wasOpen = !tipBox.hidden;
    hideTip();
    tipText = node.dataset.tip;
    // From one tag to the next there is nothing to wait for.
    tipTimer = window.setTimeout(() => {
      const now = tipUnderPointer();
      if (now?.dataset.tip === tipText) showTip(now);
    }, wasOpen ? 0 : 250);
    return undefined;
  }

  document.addEventListener('pointermove', (e) => {
    pointer = { x: e.clientX, y: e.clientY };
    followTip(e.target instanceof Element ? e.target.closest('[data-tip]') : null);
  });
  document.documentElement.addEventListener('pointerleave', () => {
    pointer = null;
    hideTip();
  });
  document.addEventListener('scroll', hideTip, true);
  document.addEventListener('pointerdown', hideTip);
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') hideTip(); });
  document.addEventListener('focusin', (e) => {
    const node = e.target.matches(':focus-visible') ? e.target.closest('[data-tip]') : null;
    if (node) showTip(node);
  });
  document.addEventListener('focusout', hideTip);

  function tierClass(tier) {
    if (tier === 'tested') return 'ok';
    if (tier === 'legacy-compatible' || tier === 'forward-unverified') return 'warn';
    if (tier === 'unsupported-schema') return 'danger';
    return '';
  }

  function shortCliLabel(compat) {
    const kind = compat.binary?.kind === 'claude-swap' ? 'cswap' : compat.binary?.kind || 'cli';
    const verMatch = compat.versionRaw?.match(/\d+(?:\.\d+)*(?:[a-zA-Z0-9._-]+)?/);
    const ver = verMatch ? `v${verMatch[0]}` : compat.versionRaw;
    return `${kind} ${ver}`;
  }

  function barLevel(pct) {
    if (pct === null || pct === undefined) return 'ok';
    if (pct >= 90) return 'danger';
    if (pct >= 75) return 'high';
    if (pct >= 50) return 'warn';
    return 'ok';
  }

  function formatReset(win) {
    if (win.elapsed) return '';
    if (win.countdown) return win.countdown;
    if (!win.resetsAt) return win.clock || '';
    const d = new Date(win.resetsAt);
    if (Number.isNaN(d.getTime())) return '';
    const diffMs = d.getTime() - Date.now();
    if (diffMs <= 0) return 'reset';
    if (diffMs < 60000) return '<1m';
    const mins = Math.floor(diffMs / 60000);
    if (mins < 60) return `${mins}m`;
    const hrs = Math.floor(mins / 60);
    const remMins = mins % 60;
    if (hrs < 24) return remMins > 0 ? `${hrs}h ${remMins}m` : `${hrs}h`;
    const days = Math.floor(hrs / 24);
    const remHrs = hrs % 24;
    return remHrs > 0 ? `${days}d ${remHrs}h` : `${days}d`;
  }

  /** Time left on a bar, or a blank clock for a window that has not started. */
  function resetLabel(win) {
    return formatReset(win) || (win.pct === 0 ? '--:--' : '');
  }

  /** Plain-English hover text: which limit, how much is used, and when it resets. */
  function windowTooltip(win, provider) {
    const name = win.scope?.model ? `${win.label} limit` : { '5h': '5-hour limit', '24h': '24-hour limit', '7d': 'Weekly limit', Weekly: 'Weekly limit' }[win.label] || `${win.label} limit`;
    const parts = [`${name}: ${quotaReading(win.pct, provider).label}.`];
    const clock = formatResetClock(win);
    if (win.elapsed) return `${parts[0]} It reset at ${clock}. The next timer starts with your next message.`;
    const reset = formatReset(win);
    if (reset) parts.push(`Resets in ${reset}${clock ? ` (${clock})` : ''}.`);
    else if (win.pct === 0) parts.push('The timer starts with your next message.');
    if (win.aheadOfPace) parts.push('The ! means that you use it faster than the time passes, so it may run out before it resets.');
    return parts.join(' ');
  }

  /** "2:00 AM" today, otherwise with the date. */
  function formatMoment(iso) {
    const at = new Date(iso || '');
    if (Number.isNaN(at.getTime())) return '';
    const today = at.toDateString() === new Date().toDateString();
    return at.toLocaleString(undefined, { ...(today ? {} : { month: 'short', day: 'numeric' }), hour: 'numeric', minute: '2-digit' });
  }

  function formatResetClock(win) {
    if (!win.resetsAt) return '';
    const d = new Date(win.resetsAt);
    if (Number.isNaN(d.getTime())) return '';
    return d.toLocaleString(undefined, {
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  }

  const quotaPresets = {
    used: { name: 'Show used', short: 'Used', hint: 'Fills as you work. Full means the limit is reached.' },
    remaining: { name: 'Show remaining', short: 'Left', hint: 'Drains as you work. Empty means the limit is reached.' },
    provider: { name: 'Match each provider', short: 'By tool' },
  };

  function quotaReading(pct, provider, preset = state.quotaDisplay) {
    if (!Number.isFinite(pct)) return { value: 0, label: '—' };
    const left = preset === 'remaining' || (preset === 'provider' && provider !== 'claude');
    const value = Math.round(Math.max(0, Math.min(100, left ? 100 - pct : pct)));
    return { value, label: `${value}% ${left ? 'left' : 'used'}` };
  }

  function quotaSelector() {
    return el('select', {
      class: 'select quota-selector',
      'aria-label': 'Quota display',
      title: 'Quota display · Preview the options in Settings',
      onChange: (e) => post({ type: 'setQuotaDisplay', quotaDisplay: e.target.value }),
    }, Object.entries(quotaPresets).map(([id, preset]) =>
      el('option', { value: id, text: preset.short, selected: state.quotaDisplay === id }),
    ));
  }

  function quotaChoices() {
    const providers = viewMode === 'wizard' ? [...selectedTools] : state.enabledProviders || ['claude', 'codex'];
    return el('div', { class: 'quota-choices', role: 'group', 'aria-label': 'Quota display' },
      Object.entries(quotaPresets).map(([id, preset]) => {
        const selected = state.quotaDisplay === id;
        const examples = id === 'provider' ? providers : [null];
        return el('button', {
          class: `choice-card quota-choice${selected ? ' selected' : ''}`,
          'aria-pressed': String(selected),
          onClick: () => post({ type: 'setQuotaDisplay', quotaDisplay: id }),
        }, [
          el('span', { class: 'choice-card-top' }, [
            el('strong', { text: preset.name }),
            el('span', { class: `choice-check${selected ? ' checked' : ''}`, 'aria-hidden': 'true', icon: selected && 'check' }),
          ]),
          ...examples.map((provider) => {
            const sample = quotaReading(30, provider, id);
            return el('span', { class: 'quota-example' }, [
              provider ? el('span', { text: providerNames[provider] }) : null,
              el('progress', { class: 'quota-bar ok', max: 100, value: sample.value, 'aria-hidden': 'true' }),
              el('b', { text: sample.label }),
            ]);
          }),
          preset.hint ? el('span', { class: 'account-sub wrap', text: preset.hint }) : null,
        ]);
      }),
    );
  }

  function needsLogin(account) {
    // `token_expired` alone is temporary: the CLI renews it. The host upgrades a lasting one.
    return account.usageStatus === 'relogin_required';
  }

  function canRenew(provider, account, caps) {
    if (account.authMode === 'api_key' || account.usageStatus === 'api_key') return false;
    if (provider.id === 'codex') return Boolean(caps.codex);
    if (provider.id === 'agy') return Boolean(caps.agy);
    return provider.id === 'claude' && Boolean(caps.relogin || caps.login);
  }

  function renewAccount(provider, account) {
    post({ type: 'reloginAccount', provider: provider.id, accountNumber: account.number, label: account.alias || account.email });
  }

  function loginWarning(provider, account, caps) {
    if (!needsLogin(account)) return null;
    const canSignIn = canRenew(provider, account, caps);
    const guidance = `Sign in again using the ${provider.label} CLI.`;
    return el('div', { class: 'login-warning' }, [
      el('strong', { icon: 'alert', text: 'Sign-in required' }),
      canSignIn
        ? el('button', {
            class: 'btn primary compact',
            text: 'Re-authenticate',
            title: 'Sign in again in your browser. SwapDeck saves it for you.',
            'aria-label': `Re-authenticate account #${account.number} (${account.alias || account.email})`,
            disabled: Boolean(state.busyAction),
            onClick: () => renewAccount(provider, account),
          })
        : el('span', { class: 'login-help', text: guidance }),
    ]);
  }

  /** This ccswap can drop a Claude login while switching; 1.15.0 fixed it. */
  function unsafeCliBanner(provider) {
    if (provider.id !== 'claude' || !state.compatibility?.losesRenewedLogins) return null;
    return el('div', { class: 'login-warning reload-note', role: 'status' }, [
      el('span', {
        class: 'login-help',
        text: `${state.compatibility.versionRaw} can sign an account out when you switch away from it. Version 1.15.0 fixes this.`,
      }),
      el('button', {
        class: 'btn primary compact',
        text: 'Update ccswap',
        disabled: Boolean(state.busyAction),
        onClick: () => post({ type: 'checkAndUpgradeTool' }),
      }),
    ]);
  }

  /** An open extension keeps the login it started with until the window reloads. */
  function reloadBanner(provider) {
    if (provider.id === 'agy' && state.agyIde) {
      const own = state.agyIde.profileEmail;
      return el('div', {
        class: 'banner info',
        role: 'status',
        text: `This Antigravity IDE has its own sign-in${own ? `, in the profile for ${own}` : ''}. “Active” below is the account of the agy CLI, the Antigravity app and VS Code. To use another account in the IDE, choose Open → Antigravity IDE on it.`,
      });
    }
    const item = (state.ideReload || []).find((p) => p.provider === provider.id && !p.dismissed);
    if (!item) return null;
    const name = item.provider === 'codex' ? 'Codex' : 'Antigravity';
    if (item.following) {
      return el('div', {
        class: 'banner info',
        role: 'status',
        text: `${name} switches to ${item.activeLabel} when the reply it is writing ends.`,
      });
    }
    return el('div', { class: 'login-warning reload-note', role: 'status' }, [
      el('span', {
        class: 'login-help',
        text: `The ${name} tab in this window still uses ${item.loadedLabel || 'the old sign-in'}. It loads its account only when a window opens.`,
      }),
      el('button', {
        class: 'btn primary compact',
        text: 'Open New Window',
        title: `Use ${item.activeLabel} in a second window. Everything here keeps running.`,
        onClick: () => post({ type: 'openNewWindow', provider: item.provider }),
      }),
      el('button', {
        class: 'btn compact',
        text: 'Reload This Window',
        title: 'AI chats running in tabs of this window stop',
        onClick: () => post({ type: 'reloadWindow' }),
      }),
      el('button', {
        class: 'btn compact ghost',
        text: 'Not now',
        title: `Keep using ${item.loadedLabel || 'the old sign-in'} here and hide this message`,
        onClick: () => post({ type: 'dismissReload', provider: item.provider }),
      }),
    ]);
  }

  /** Claude names a personal account's organization after its email, which says nothing new. */
  function organizationLabel(account) {
    const name = (account.organizationName || '').trim();
    return name.toLowerCase() === `${account.email}'s organization`.toLowerCase() ? '' : name;
  }

  function usageStamp(account) {
    if (!account.windows?.length) return null;
    const cached = account.windowsSource === 'lastGood' || needsLogin(account);
    const fetched = account.windowsSource === 'lastGood' ? account.lastGoodFetchedAt : account.usageFetchedAt;
    const age = account.windowsSource === 'lastGood' ? account.lastGoodAgeSeconds : account.usageAgeSeconds;
    const time = Date.parse(fetched);
    const checked = Date.parse(state.lastRefreshedAt);
    const measured = Number.isFinite(time) ? time
      : Number.isFinite(age) && Number.isFinite(checked) ? checked - age * 1000 : null;
    // With a fresh reading the time says nothing; the bars show it on hover.
    if (!cached && (measured === null || Date.now() - measured < 10 * 60_000)) return null;
    const label = cached ? 'Last known usage' : 'Usage as of';
    return el('span', {
      class: `usage-stamp${cached ? ' cached' : ''}`,
      text: measured === null ? label : `${label} ${new Date(measured).toLocaleTimeString()}`,
      title: measured === null ? 'Current usage unavailable' : new Date(measured).toLocaleString(),
    });
  }

  function isAttentionAccount(account) {
    if (account.disabled) return true;
    if (
      needsLogin(account) ||
      account.usageStatus === 'pilot_expired' ||
      account.usageStatus === 'refresh_conflict'
    ) {
      return true;
    }
    if (account.usePlan?.state === 'blocked') return true;
    if (account.error) return true;
    return false;
  }

  const DEFAULT_GROUP_ORDER = ['active', 'sign-in', 'ready', 'standby', 'attention'];
  let suppressNextGroupClick = false;
  // A refresh during a drag would replace the element being dragged, so it waits.
  let dragging = false;
  let renderAfterDrag = false;

  function setDragging(on) {
    dragging = on;
    if (!on && renderAfterDrag) {
      renderAfterDrag = false;
      render();
    }
  }

  function moveAccount(provider, movedNumber, targetNumber, position) {
    const accounts = provider.accounts.filter((a) => a.number !== movedNumber);
    const moved = provider.accounts.find((a) => a.number === movedNumber);
    const index = accounts.findIndex((a) => a.number === targetNumber);
    if (!moved || index < 0) return;
    accounts.splice(position === 'before' ? index : index + 1, 0, moved);
    if (accounts.every((a, i) => a === provider.accounts[i])) return;
    provider.accounts = accounts;
    state.sortOrder = 'custom';
    render();
    post({ type: 'setAccountOrder', provider: provider.id, accountNumbers: accounts.map((a) => a.number) });
  }

  /** Grip on a card: drag it, or focus it and press the up and down arrow keys. */
  function accountGrip(provider, account, group, displayName) {
    if (group.length < 2) return null;
    const index = group.findIndex((a) => a.number === account.number);
    const grip = el('button', {
      type: 'button',
      class: 'account-grip',
      id: `grip-${provider.id}-${account.number}`,
      icon: 'grip',
      title: 'Drag to reorder, or press the up and down arrow keys',
      'aria-label': `Move ${displayName}. Use the up and down arrow keys.`,
    });
    grip.addEventListener('keydown', (e) => {
      const step = e.key === 'ArrowUp' ? -1 : e.key === 'ArrowDown' ? 1 : 0;
      if (!step) return;
      e.preventDefault();
      const target = group[index + step];
      if (!target) return;
      moveAccount(provider, account.number, target.number, step < 0 ? 'before' : 'after');
      document.getElementById(grip.id)?.focus();
    });
    grip.addEventListener('pointerdown', (e) => {
      const card = grip.closest('.card');
      const list = card?.parentElement;
      if (e.button !== 0 || !list) return;
      e.preventDefault();
      const cards = Array.from(list.querySelectorAll('.card[data-account]'));
      let drop = null;
      const clear = () => cards.forEach((c) => c.classList.remove('drop-before', 'drop-after'));
      const onMove = (ev) => {
        if (!dragging && Math.abs(ev.clientY - e.clientY) < 5) return;
        setDragging(true);
        card.classList.add('is-dragging');
        clear();
        const next = cards.find((c) => {
          const box = c.getBoundingClientRect();
          return ev.clientY < box.top + box.height / 2;
        });
        drop = next ? { card: next, position: 'before' } : { card: cards[cards.length - 1], position: 'after' };
        if (drop.card === card) drop = null;
        else drop.card.classList.add(`drop-${drop.position}`);
      };
      const finish = (ev) => {
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', finish);
        window.removeEventListener('pointercancel', finish);
        clear();
        card.classList.remove('is-dragging');
        const target = ev.type === 'pointerup' ? drop : null;
        setDragging(false);
        const current = (state.snapshot?.providers || []).find((p) => p.id === provider.id);
        if (target && current) moveAccount(current, account.number, Number(target.card.dataset.account), target.position);
      };
      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', finish);
      window.addEventListener('pointercancel', finish);
    });
    return grip;
  }

  function normalizeGroupOrder(raw) {
    const out = [];
    const seen = new Set();
    if (Array.isArray(raw)) {
      for (const item of raw) {
        if (DEFAULT_GROUP_ORDER.includes(item) && !seen.has(item)) {
          seen.add(item);
          out.push(item);
        }
      }
    }
    for (const id of DEFAULT_GROUP_ORDER) {
      if (!seen.has(id)) out.push(id);
    }
    return out;
  }

  function reorderGroupList(currentOrder, draggedId, targetId, position) {
    const normalized = normalizeGroupOrder(currentOrder);
    if (draggedId === targetId) return normalized;
    const without = normalized.filter((id) => id !== draggedId);
    const targetIdx = without.indexOf(targetId);
    if (targetIdx < 0) return normalized;
    without.splice(position === 'before' ? targetIdx : targetIdx + 1, 0, draggedId);
    return without;
  }

  function commitGroupReorder(draggedId, targetId, position) {
    const current = normalizeGroupOrder(state?.groupOrder);
    const next = reorderGroupList(current, draggedId, targetId, position);
    if (next.join(',') === current.join(',')) return;
    state.groupOrder = next;
    render();
    post({ type: 'setGroupOrder', groupOrder: next });
  }

  function attachGroupDrag(headerEl, blockEl, groupId) {
    headerEl.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      if (e.target && e.target.closest && e.target.closest('.group-move-btn')) return;

      const startY = e.clientY;
      let started = false;
      /** @type {string | null} */
      let dropTargetId = null;
      /** @type {'before' | 'after'} */
      let dropPos = 'after';
      const container = blockEl.parentElement;

      const clearIndicators = () => {
        if (!container) return;
        for (const sib of container.querySelectorAll('.group-block')) {
          sib.classList.remove('drop-before', 'drop-after');
        }
      };

      const onMove = (ev) => {
        if (!started && Math.abs(ev.clientY - startY) < 5) return;
        if (!started) {
          started = true;
          setDragging(true);
          suppressNextGroupClick = true;
          blockEl.classList.add('is-dragging');
          container?.classList.add('is-reordering-groups');
          try {
            headerEl.setPointerCapture(ev.pointerId);
          } catch {
            // Pointer capture is optional.
          }
        }
        ev.preventDefault();
        if (!container) return;

        const siblings = Array.from(container.querySelectorAll('.group-block[data-group-id]'));
        clearIndicators();
        dropTargetId = null;

        let chosen = null;
        for (const sib of siblings) {
          const rect = sib.getBoundingClientRect();
          const mid = rect.top + rect.height / 2;
          if (ev.clientY < mid) {
            chosen = { el: sib, id: sib.dataset.groupId, pos: 'before' };
            break;
          }
        }
        if (!chosen && siblings.length > 0) {
          const last = siblings[siblings.length - 1];
          chosen = { el: last, id: last.dataset.groupId, pos: 'after' };
        }
        if (chosen && chosen.id && chosen.id !== groupId) {
          dropTargetId = chosen.id;
          dropPos = chosen.pos;
          chosen.el.classList.add(chosen.pos === 'before' ? 'drop-before' : 'drop-after');
        }
      };

      const finish = () => {
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', finish);
        window.removeEventListener('pointercancel', finish);
        clearIndicators();
        blockEl.classList.remove('is-dragging');
        container?.classList.remove('is-reordering-groups');
        if (started) {
          setDragging(false);
          const target = dropTargetId;
          const pos = dropPos;
          window.setTimeout(() => {
            suppressNextGroupClick = false;
          }, 0);
          if (target && target !== groupId) {
            commitGroupReorder(groupId, target, pos);
          }
        }
      };

      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', finish);
      window.addEventListener('pointercancel', finish);
    });
  }

  function groupAccounts(accounts) {
    const active = [];
    const ready = [];
    const standby = [];
    const signIn = [];
    const attention = [];

    for (const acc of accounts) {
      if (acc.active) {
        active.push(acc);
      } else if (needsLogin(acc)) {
        signIn.push(acc);
      } else if (isAttentionAccount(acc)) {
        attention.push(acc);
      } else if (acc.standby) {
        standby.push(acc);
      } else {
        ready.push(acc);
      }
    }

    const byId = {
      active: { id: 'active', label: 'Active', hint: 'The account that this computer uses now.', items: active },
      'sign-in': { id: 'sign-in', label: 'Sign-in required', hint: 'The saved sign-in no longer works. Sign in again to use these accounts.', items: signIn },
      ready: { id: 'ready', label: 'Ready', hint: 'You can switch to these accounts. Auto-Switch picks from here first.', items: ready },
      standby: { id: 'standby', label: 'Standby', hint: 'Kept in reserve. Auto-Switch uses them only when no ready account is left.', items: standby },
      attention: { id: 'attention', label: 'Paused & Attention', hint: 'Accounts that you paused, that are out of weekly quota, or that have a problem.', items: attention },
    };
    const order = normalizeGroupOrder(state?.groupOrder);
    return order.map((id) => byId[id]).filter((g) => g && g.items.length > 0);
  }

  const settingText = window.swapdeckSettings.settings;

  const STRATEGY_LABELS = {
    best: 'Most quota left',
    'consume-first': 'Soonest weekly reset',
  };

  function configValueOf(key) {
    const entry = (state.config?.entries || []).find((e) => e.key === key);
    return entry || null;
  }

  function queueOf(providerId) {
    return (state.autoQueues || []).find((q) => q.provider === providerId) || null;
  }

  function queueMapFor(providerId) {
    const map = new Map();
    for (const item of queueOf(providerId)?.items || []) map.set(item.accountNumber, item);
    return map;
  }

  function formatAutoOutcome(auto) {
    if (auto.outcome === 'no-action') {
      return { cls: 'info', text: 'No switch needed — active account is within limits.' };
    }
    if (auto.outcome === 'switched') {
      return {
        cls: 'ok',
        text: auto.dryRun
          ? 'Preview: Auto-Switch would switch your account right now.'
          : 'Switched to a better account.',
      };
    }
    if (auto.outcome === 'blocked') {
      return { cls: 'warn', text: 'Wanted to switch, but no eligible account is available.' };
    }
    return { cls: 'danger', text: auto.errorMessage || 'Check failed. See details below.' };
  }

  /** Each tool has its own Auto-Switch. It counts for the whole computer, though a single window runs it. */
  function autoState(providerId) {
    const here = state.autoSwitch?.[providerId];
    if (here?.running) return { on: true, elsewhere: null, message: here.lastMessage };
    const other = (state.autoElsewhere || []).find((a) => a.provider === providerId) || null;
    return { on: Boolean(other), elsewhere: other, message: other ? other.message : null };
  }

  function canAutoSwitch(provider) {
    return Boolean(state.compatibility?.capabilities.auto && provider.capabilities?.autoSwitch);
  }

  /** What Auto-Switch does for a tool right now, in one line. */
  function autoStatus(provider) {
    const { on, message } = autoState(provider.id);
    if (!canAutoSwitch(provider)) return 'Not available. You switch accounts yourself.';
    if (provider.accounts.length < 2) return 'Needs a second account to switch to';
    if (!on) return 'Off';
    const next = (queueOf(provider.id)?.items || [])[0];
    if (!next) return 'On · no other account is ready';
    // Only what the user may have to act on is worth more than the next account.
    if (['no-active-account', 'unmanaged-active-account', 'active-api-key'].includes(message)) return autoText(message);
    return `On · next: ${next.label} (${next.reason})`;
  }

  function autoToggle(provider) {
    const { on } = autoState(provider.id);
    return el('button', {
      class: 'switch',
      role: 'switch',
      'aria-checked': String(on),
      'aria-label': `Auto-Switch for ${provider.label}`,
      title: !canAutoSwitch(provider) ? `Not available for ${provider.label}` : on ? `Turn off for ${provider.label}` : `Turn on for ${provider.label}`,
      disabled: !canAutoSwitch(provider) || Boolean(state.busyAction),
      onClick: () => post({ type: 'toggleAutoSwitch', provider: provider.id, enabled: !on }),
    });
  }

  function autoWhere(elsewhere) {
    return elsewhere.window ? `Runs in the window “${elsewhere.window}”` : 'Runs in another VS Code window';
  }

  /** ccswap explains each decision with a code word. */
  const AUTO_WORDS = {
    'below-threshold': 'Below your limit',
    cooldown: 'Waiting a moment after the last switch',
    'already-active': 'The best account is in use',
    'no-active-account': 'No saved account is in use',
    'unmanaged-active-account': 'The account in use is not saved here',
    'active-api-key': 'An API key is in use',
    'active-idle': 'Waiting for Claude to be used',
    'active-usage-unknown': 'Waiting for a usage reading',
    'active-usage-stale': 'Waiting for a usage reading',
    'stale-usage': 'Waiting for a usage reading',
    'no-candidates': 'No other account to switch to',
    'no-viable-target': 'No other account has quota left',
    'no-qualifying-candidate': 'No other account has enough quota left',
    'no-verified-target': 'Checking the other accounts',
  };
  function autoText(message) {
    if (!message) return 'Watching your usage';
    return AUTO_WORDS[message] || (/^[a-z]+(-[a-z]+)+$/.test(message) ? message.charAt(0).toUpperCase() + message.slice(1).replaceAll('-', ' ') : message);
  }

  function isNewer(a, b) {
    const x = a.split('.').map(Number), y = b.split('.').map(Number);
    for (let i = 0; i < 3; i += 1) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0);
    return false;
  }

  /** Every update after `seen`. Someone who never opened this page sees the latest few. */
  function newsSince(seen) {
    const all = (window.swapdeckNews || []).filter((n) => !isNewer(n.version, state.extensionVersion || '0'));
    return seen ? all.filter((n) => isNewer(n.version, seen)) : all.slice(0, 3);
  }

  function openNews() {
    post({ type: 'selectTab', tab: 'news' });
    if (viewMode === 'compact') post({ type: 'openFullPanel' });
  }

  /** One line after an update, until the news were opened or dismissed. */
  function renderNewsStrip() {
    const news = newsSince(state.newsSeen);
    if (!news.length || state.activeTab === 'news') return null;
    const titles = news.flatMap((n) => n.items).slice(0, 3).map((i) => i.title).join(', ');
    return el('div', { class: 'news-strip' }, [
      el('button', { class: 'news-open', icon: 'news', title: `New: ${titles}`, onClick: openNews }, [
        el('span', { class: 'news-text' }, [
          el('strong', { text: `What’s new in ${news[0].version}` }),
          viewMode === 'compact' ? null : el('span', { text: news.length > 1 ? `${news.length} updates since you last looked` : titles }),
        ]),
      ]),
      iconButton('close', 'Hide', () => post({ type: 'newsSeen' })),
    ]);
  }

  /** Offered once, until it is turned on or declined. The news of the same version wait until then. */
  function renderTrayOffer() {
    if (!state.tray?.offer || state.tray.on || !['accounts', 'auto'].includes(state.activeTab) || !state.snapshot?.providers.some((p) => p.accounts.length > 0)) return null;
    return el('section', { class: 'tray-offer', 'aria-label': 'Icon next to the clock' }, [
      viewMode === 'compact' ? null : el('div', { class: 'tray-scene', 'aria-hidden': 'true' }, [el('span', { class: 'scene-icon' }, [el('i'), el('i'), el('i')]), new Date().toLocaleTimeString([], { timeStyle: 'short' })]),
      el('strong', { text: 'See your limits next to the clock' }),
      el('p', { text: 'An icon in the Windows taskbar shows what you used, warns you, and switches accounts. It works with VS Code closed too.' }),
      el('div', { class: 'tray-offer-actions' }, [
        el('button', { class: 'btn primary compact', text: 'Turn it on', onClick: () => post({ type: 'setTrayIcon', on: true }) }),
        el('button', { class: 'btn ghost compact', text: 'Not now', title: 'You can turn it on later: Settings → Icon next to the clock', onClick: () => post({ type: 'dismissTrayOffer' }) }),
      ]),
    ]);
  }

  function renderNewsTab() {
    const fresh = new Set(newsSince(state.newsBefore).map((n) => n.version));
    const all = (window.swapdeckNews || []).filter((n) => !isNewer(n.version, state.extensionVersion || '0'));
    const list = (n) => el('ul', { class: 'news-list' }, n.items.map((item) =>
      el('li', { icon: item.icon }, [
        el('div', {}, [
          el('strong', { text: item.title }),
          el('p', { text: item.text }),
          item.tab ? el('button', { class: 'link', iconEnd: 'right', text: 'Show me', onClick: () => post({ type: 'selectTab', tab: item.tab }) }) : null,
        ]),
      ]),
    ));
    const [shown, older] = [all.filter((n, i) => fresh.has(n.version) || i === 0), all.filter((n, i) => !fresh.has(n.version) && i > 0)];
    return el('div', { class: 'news' }, [
      el('div', { class: 'news-head' }, [
        iconButton('arrow-left', 'Back to accounts', () => post({ type: 'selectTab', tab: 'accounts' })),
        el('h2', { text: 'What’s new' }),
      ]),
      ...shown.map((n) => el('section', { class: 'news-version' }, [
        el('h3', {}, [`Version ${n.version}`, fresh.has(n.version) ? el('span', { class: 'badge ok', text: 'New for you' }) : null]),
        list(n),
      ])),
      ...older.map((n) => el('details', { class: 'news-version' }, [el('summary', { icon: 'right' }, [`Version ${n.version}`]), list(n)])),
      el('a', { class: 'link', href: 'https://github.com/HishamSanjag/SwapDeck/blob/main/CHANGELOG.md', iconEnd: 'external', text: 'All changes' }),
    ]);
  }

  function renderHeader() {
    const compat = state.compatibility;
    const version = state.extensionVersion || '';
    const unseen = newsSince(state.newsSeen).length > 0;

    return el('div', { class: 'header' }, [
      el('div', { class: 'header-left' }, [
        logoUri ? el('img', { class: 'logo', src: logoUri, alt: '' }) : null,
        el('div', { class: 'header-names' }, [
          el('div', { class: 'brand' }, ['SwapDeck', el('span', { class: 'brand-version', text: version })]),
          compat
            ? el('button', {
                class: `cli-version ${tierClass(compat.tier)}`,
                text: shortCliLabel(compat),
                title: `${compat.versionRaw} · ${compat.tierLabel}. Open System to change or update it.`,
                onClick: () => post({ type: 'selectTab', tab: 'system' }),
              })
            : state.binaryMissing
              ? el('span', { class: 'cli-version warn', text: 'ccswap is missing' })
              : null,
        ]),
      ]),
      el('div', { class: 'header-actions' }, [
        !state.binaryMissing
          ? el('button', {
              class: `btn${addDrawerOpen ? ' primary' : ''}`,
              icon: 'plus',
              text: 'Add',
              title: 'Add an account',
              'aria-expanded': String(addDrawerOpen),
              onClick: () => {
                addDrawerOpen = !addDrawerOpen;
                if (addDrawerOpen) addProviderId = state.selectedProvider || 'claude';
                if (state.activeTab !== 'accounts') post({ type: 'selectTab', tab: 'accounts' });
                else render();
              },
            })
          : null,
        iconButton('refresh', 'Refresh accounts and usage', () => post({ type: 'refresh' }), {
          class: state.loading || Boolean(state.busyAction) ? 'is-spinning' : '',
          disabled: Boolean(state.loading),
        }),
        iconButton('news', unseen ? 'What’s new: updates you have not seen' : 'What’s new', openNews, { class: unseen ? 'has-news' : '' }),
        iconButton('help', 'Setup and quick guide', () => post({ type: 'openSetupGuide' })),
      ]),
    ]);
  }

  function renderTabs() {
    const tabs = [
      { id: 'accounts', label: 'Accounts', icon: 'accounts' },
      { id: 'auto', label: 'Auto', icon: 'swap' },
      { id: 'config', label: 'Settings', icon: 'sliders' },
      { id: 'system', label: 'System', icon: 'system' },
    ];
    return el(
      'div',
      { class: 'tabs', role: 'tablist' },
      tabs.map((t) =>
        el('button', {
          class: `tab-btn${state.activeTab === t.id ? ' active' : ''}`,
          role: 'tab',
          'aria-selected': String(state.activeTab === t.id),
          icon: t.icon,
          onClick: () => post({ type: 'selectTab', tab: t.id }),
        }, [el('span', { text: t.label })]),
      ),
    );
  }

  /**
   * Calm single-slot toast strip: only shows errors or explicitly non-quiet notices,
   * auto-dismisses non-errors, and hides in a single click.
   */
  function clearToastTimer() {
    if (toastAutoTimer !== null) {
      window.clearTimeout(toastAutoTimer);
      toastAutoTimer = null;
    }
  }

  function renderBusyBanner() {
    const text = state.busyAction || (state.loading ? 'Refreshing accounts & usage...' : null);
    if (!text) return null;
    return el('div', { class: 'busy-bar', role: 'status', 'aria-live': 'polite' }, [
      el('span', { class: 'busy-spinner', 'aria-hidden': 'true' }),
      el('span', { class: 'busy-text', text, title: text }),
    ]);
  }

  function renderQuickTransferBar(busy) {
    return el('div', { class: 'quick-transfer-bar', role: 'group', 'aria-label': 'Move or backup accounts' }, [
      el('button', {
        class: 'btn compact transfer-pill',
        icon: 'save',
        text: 'Save / Move',
        title: 'Save or move signed-in accounts to a file for another server or PC',
        disabled: busy,
        onClick: () => post({ type: 'exportSessions' }),
      }),
      el('button', {
        class: 'btn compact transfer-pill',
        icon: 'load',
        text: 'Load File',
        title: 'Load signed-in accounts from a .swapdeck or .json file',
        disabled: busy,
        onClick: () => post({ type: 'importSessions' }),
      }),
      state.platform === 'win32'
        ? el('button', {
            class: 'btn compact transfer-pill',
            icon: 'terminal',
            text: 'Send to WSL',
            title: 'Move or copy signed-in accounts straight into one of your WSL Linux setups',
            disabled: busy,
            onClick: () => post({ type: 'sendToWsl' }),
          })
        : null,
    ]);
  }

  function deviceStatus(peer) {
    if (peer.connected) return 'Connected';
    const seen = peer.lastSeen ? `Last seen ${new Date(peer.lastSeen).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })}. ` : '';
    return seen + (peer.problem || 'Waiting for an answer.');
  }

  function accountName(account) {
    const name = String(account.organizationName || '').trim();
    // Claude names a personal organization after its owner's email.
    return name && !name.toLowerCase().startsWith(account.email.toLowerCase()) ? `${account.email} · ${name}` : account.email;
  }

  function renderPairing(pairing) {
    if (pairing.stage === 'code') {
      return el('div', { class: 'device-pairing', role: 'status' }, [
        el('div', { class: 'account-sub wrap', text: `Does ${pairing.device} show the same code?` }),
        el('div', { class: 'device-code', text: pairing.code }),
        pairing.waiting
          ? el('div', { class: 'account-sub wrap', text: `Now confirm it on ${pairing.device}.` })
          : null,
        el('div', { class: 'toolbar-group' }, [
          pairing.waiting
            ? null
            : el('button', { class: 'btn primary compact', text: 'Yes, Same Code', onClick: () => post({ type: 'confirmDevice', same: true }) }),
          el('button', { class: 'btn compact', text: pairing.waiting ? 'Cancel' : 'No', onClick: () => post({ type: 'cancelConnect' }) }),
        ]),
      ]);
    }
    return el('div', { class: 'device-pairing', role: 'status' }, [
      el('div', { class: 'account-sub wrap', text: 'On the other device, open SwapDeck → System and press “Connect a Device” too. Then pick it here, or pick this one there.' }),
      ...pairing.found.map((device) =>
        el('div', { class: 'kv-row' }, [
          el('span', { class: 'kv-val', text: `${device.name} (${device.address})` }),
          el('button', { class: 'btn primary compact', text: 'Connect', onClick: () => post({ type: 'connectTo', id: device.id }) }),
        ]),
      ),
      pairing.found.length === 0 ? el('div', { class: 'account-sub', text: 'Looking for devices on your network…' }) : null,
      pairing.problem ? el('div', { class: 'banner warning', text: pairing.problem }) : null,
      pairing.addresses.length > 0
        ? el('div', { class: 'account-sub wrap', text: `Not listed? Connect by address. This device: ${pairing.addresses.join(', ')}` })
        : null,
      el('div', { class: 'toolbar-group' }, [
        el('button', { class: 'btn compact', text: 'Connect by Address…', onClick: () => post({ type: 'connectByAddress' }) }),
        el('button', { class: 'btn compact ghost', text: 'Cancel', onClick: () => post({ type: 'cancelConnect' }) }),
      ]),
    ]);
  }

  /** Claude accounts kept signed in on several devices. */
  function renderDevicesCard() {
    const devices = state.devices;
    const outdated = state.compatibility?.losesRenewedLogins;
    if (!devices && !outdated) return null;
    const head = [
      el('div', { class: 'account-name', text: 'Your devices' }),
      el('div', {
        class: 'account-sub wrap',
        text: 'Use the same Claude accounts on more than one device without being signed out. When one device renews a sign-in, SwapDeck sends it straight to the others, encrypted. Nothing is stored online.',
      }),
    ];
    if (!devices) {
      return el('div', { class: 'card', id: 'devices-card' }, [
        ...head,
        el('div', { class: 'banner warning', text: `This needs ccswap 1.15.0 or newer. You have ${state.compatibility.versionRaw}.` }),
        el('div', { class: 'toolbar-group' }, [
          el('button', { class: 'btn primary compact', text: 'Update ccswap', disabled: Boolean(state.busyAction), onClick: () => post({ type: 'checkAndUpgradeTool' }) }),
        ]),
      ]);
    }
    const connected = devices.peers.length > 0;
    return el('div', { class: 'card', id: 'devices-card' }, [
      ...head,
      ...devices.peers.map((peer) =>
        el('div', { class: 'kv-row device-row' }, [
          el('span', { class: 'kv-val' }, [
            el('strong', { text: peer.name }),
            el('span', { class: `device-status${peer.connected ? ' ok' : ''}`, text: deviceStatus(peer) }),
          ]),
          el('button', { class: 'btn compact ghost', text: 'Disconnect', onClick: () => post({ type: 'removeDevice', id: peer.id }) }),
        ]),
      ),
      connected ? el('div', { class: 'device-heading', text: 'Claude accounts to share' }) : null,
      ...(connected ? devices.accounts : []).map((account) =>
        el('label', { class: 'device-account' }, [
          el('input', {
            type: 'checkbox',
            checked: account.shared,
            onChange: (event) => post({ type: 'shareAccount', key: account.key, shared: event.target.checked }),
          }),
          el('span', { text: accountName(account) }),
        ]),
      ),
      ...devices.offered.map((account) =>
        el('div', { class: 'kv-row' }, [
          el('span', { class: 'kv-val', text: `${accountName(account)}: shared by ${account.from}, not on this device` }),
          el('button', { class: 'btn compact', text: 'Add', onClick: () => post({ type: 'shareAccount', key: account.key, shared: true }) }),
        ]),
      ),
      connected
        ? el('div', { class: 'account-sub wrap', text: 'Shared accounts appear on the other devices by themselves. Each device needs VS Code open to receive new sign-ins.' })
        : null,
      devices.pairing
        ? renderPairing(devices.pairing)
        : el('div', { class: 'toolbar-group' }, [
            el('button', { class: connected ? 'btn compact' : 'btn primary compact', icon: 'plus', text: 'Connect a Device', onClick: () => post({ type: 'connectDevice' }) }),
          ]),
    ]);
  }

  function renderSingleToast() {
    const nodes = [];
    const busyNode = renderBusyBanner();
    if (busyNode) {
      nodes.push(busyNode);
    }

    const notices = state.notices || [];
    if (state.lastError) {
      clearToastTimer();
      const key = `err:${state.lastError}`;
      if (key !== lastToastKey) {
        lastToastKey = key;
        toastExpanded = false;
      }
      const isLong = state.lastError.length > 110;
      nodes.push(
        el('div', { class: 'toast error', icon: 'alert' }, [
          el('span', {
            class: `toast-msg${isLong && !toastExpanded ? ' clamped' : ''}`,
            text: state.lastError,
            title: isLong ? (toastExpanded ? 'Click to collapse' : 'Click to expand full message') : state.lastError,
            onClick: isLong
              ? () => {
                  toastExpanded = !toastExpanded;
                  render();
                }
              : undefined,
          }),
          el('div', { class: 'toast-controls' }, [
            isLong
              ? el('button', {
                  class: 'toast-link',
                  text: toastExpanded ? 'Less' : 'More',
                  onClick: () => {
                    toastExpanded = !toastExpanded;
                    render();
                  },
                })
              : null,
            el('button', {
              class: 'toast-link',
              text: 'Log',
              onClick: () => post({ type: 'openOutput' }),
            }),
            iconButton('close', 'Clear', () => post({ type: 'clearNotices' })),
          ]),
        ]),
      );
      return nodes;
    }

    const top = notices[0];
    if (top && !top.quiet && top.id !== dismissedNoticeId) {
      const key = top.id;
      if (key !== lastToastKey) {
        clearToastTimer();
        lastToastKey = key;
        toastExpanded = false;
        if (top.severity !== 'error') {
          const delay = top.severity === 'warning' ? 5500 : 3200;
          toastAutoTimer = window.setTimeout(() => {
            toastAutoTimer = null;
            dismissedNoticeId = key;
            render();
          }, delay);
        }
      }
      const isLong = top.message.length > 110;
      nodes.push(
        el('div', { class: `toast ${top.severity}`, icon: top.severity === 'success' ? 'check' : top.severity === 'info' ? 'info' : 'alert' }, [
          el('span', {
            class: `toast-msg${isLong && !toastExpanded ? ' clamped' : ''}`,
            text: top.message,
            title: isLong ? (toastExpanded ? 'Click to collapse' : 'Click to expand full message') : top.message,
            onClick: isLong
              ? () => {
                  toastExpanded = !toastExpanded;
                  render();
                }
              : undefined,
          }),
          el('div', { class: 'toast-controls' }, [
            isLong
              ? el('button', {
                  class: 'toast-link',
                  text: toastExpanded ? 'Less' : 'More',
                  onClick: () => {
                    toastExpanded = !toastExpanded;
                    render();
                  },
                })
              : null,
            iconButton('close', 'Dismiss', () => {
              clearToastTimer();
              dismissedNoticeId = top.id;
              render();
            }),
          ]),
        ]),
      );
    } else {
      clearToastTimer();
    }

    return nodes;
  }

  function renderCliBackendCard() {
    const backends = state.availableBackends || [];
    const pkgMgr = state.packageManager;
    const busy = Boolean(state.busyAction);
    const fallback = [
      {
        id: 'ccswap',
        name: 'ccswap (Multi-Provider)',
        tagline: 'Claude Code, Codex, Antigravity & OpenCode Ultra · standby, history, usePlan',
        recommended: true,
        installed: false,
        active: false,
        version: null,
      },
      {
        id: 'claude-swap',
        name: 'claude-swap (Original cswap)',
        tagline: 'Claude Code only · Desktop windows, RC, folder map, threshold, priority, tokens',
        recommended: false,
        installed: false,
        active: false,
        version: null,
      },
    ];
    const items = backends.length > 0 ? backends : fallback;

    return el('div', { class: 'card' }, [
      el('div', { class: 'toolbar' }, [
        el('span', { class: 'account-name', text: 'Switching tool' }),
        el('button', {
          class: 'btn compact ghost',
          text: 'Auto',
          title: 'Auto-detect CLI (prefers ccswap)',
          disabled: busy,
          onClick: () => post({ type: 'selectCliBackend', backend: 'auto' }),
        }),
      ]),
      el('div', {
        class: 'account-sub wrap',
        text: 'Switch between ccswap (Claude, Codex, Antigravity & OpenCode) and the original claude-swap. Both share your saved Claude accounts automatically.',
      }),
      ...items.map((b) =>
        el('div', { class: 'kv-row' }, [
          el('div', { class: 'backend-info' }, [
            el('div', { class: 'badge-row' }, [
              el('span', { class: 'account-name', text: b.name }),
              b.recommended ? el('span', { class: 'badge ok', text: 'recommended' }) : null,
              b.active
                ? el('span', { class: 'badge active', text: 'Active' })
                : b.installed
                  ? el('span', { class: 'badge info', text: 'Installed' })
                  : el('span', { class: 'badge', text: 'Not installed' }),
            ]),
            el('div', {
              class: 'account-sub wrap',
              text: b.version || (b.id === 'ccswap' ? 'Supports multiple providers' : b.tagline),
            }),
          ]),
          el('div', { class: 'toolbar-group' }, [
            b.active
              ? null
              : b.installed
                ? el('button', {
                    class: 'btn compact primary',
                    text: 'Use',
                    disabled: busy,
                    onClick: () => post({ type: 'selectCliBackend', backend: b.id }),
                  })
                : el('button', {
                    class: `btn compact${b.recommended ? ' primary' : ''}`,
                    text: pkgMgr ? `Install (${pkgMgr})` : 'Install',
                    disabled: busy,
                    onClick: () => post({ type: 'installCliBackend', backend: b.id }),
                  }),
          ]),
        ]),
      ),
    ]);
  }

  function renderWelcomeShowcase() {
    const provider = [...selectedTools][0] || 'claude';
    const previewDeck = el('div', { class: 'preview-deck' }, [
      el('div', { class: 'preview-head' }, [
        el('span', { class: 'section-title', text: `${providerNames[provider]} preview` }),
        el('span', { class: 'badge ok', text: 'Auto-Switch ON · Next: #2' }),
      ]),
      el('div', { class: 'preview-row is-active' }, [
        el('div', { class: 'card-top' }, [
          el('div', { class: 'card-identity' }, [
            el('span', { class: 'status-dot ok' }),
            el('span', { class: 'slot-num', text: '#1' }),
            el('span', { class: 'account-name', text: 'work@team.dev' }),
          ]),
          el('div', { class: 'card-top-actions' }, [
            el('span', { class: 'badge', text: 'Open', iconEnd: 'down' }),
            el('span', { class: 'badge active', text: 'Active' }),
          ]),
        ]),
        el('div', { class: 'window-grid' }, [
          renderCompactWindow({ label: '5h', pct: 28, countdown: '1h 40m' }, provider),
          renderCompactWindow({ label: '7d', pct: 54, countdown: '3d 11h' }, provider),
        ]),
      ]),
      el('div', { class: 'preview-row' }, [
        el('div', { class: 'card-top' }, [
          el('div', { class: 'card-identity' }, [
            el('span', { class: 'status-dot ok' }),
            el('span', { class: 'slot-num', text: '#2' }),
            el('span', { class: 'account-name', text: 'backup@team.dev' }),
            el('span', { class: 'badge ok', text: 'Next' }),
          ]),
          el('span', { class: 'badge info', text: 'Use' }),
        ]),
        el('div', { class: 'window-grid' }, [
          renderCompactWindow({ label: '5h', pct: 0, countdown: '' }, provider),
          renderCompactWindow({ label: '7d', pct: 12, countdown: '5d 04h' }, provider),
        ]),
      ]),
      el('div', { class: 'preview-timeline' }, [
        el('div', { class: 'rt-title', text: 'Resets in the next 7 days' }),
        el('div', { class: 'rt-grid preview-rt-grid' }, [
          el('div', { class: 'rt-axis-row' }, [
            el('span', { class: 'rt-axis-spacer' }),
            el('div', { class: 'rt-axis-labels' }, [
              el('span', { text: 'now' }),
              el('span', { text: '+7 days' }),
            ]),
            el('span', { class: 'rt-axis-spacer' }),
            el('span', { class: 'rt-axis-spacer' }),
          ]),
          el('div', { class: 'rt-row is-active' }, [
            el('span', { class: 'rt-time', text: 'in 3d 11h' }),
            el('div', { class: 'rt-track' }, [buildResetTimelineSvg(0.49, 'ok', true)]),
            el('div', { class: 'rt-account' }, [
              el('span', { class: 'rt-slot', text: '1' }),
              el('span', { class: 'rt-name', text: 'work@team.dev' }),
            ]),
            el('span', { class: 'rt-pct', text: quotaReading(54, provider).label }),
          ]),
          el('div', { class: 'rt-row' }, [
            el('span', { class: 'rt-time', text: 'in 5d 04h' }),
            el('div', { class: 'rt-track' }, [buildResetTimelineSvg(0.74, 'ok', false)]),
            el('div', { class: 'rt-account' }, [
              el('span', { class: 'rt-slot', text: '2' }),
              el('span', { class: 'rt-name', text: 'backup@team.dev' }),
            ]),
            el('span', { class: 'rt-pct', text: quotaReading(12, provider).label }),
          ]),
        ]),
      ]),
      el('div', { class: 'preview-strip' }, [
        el('span', { class: 'preview-chip', text: 'VS Code Tab' }),
        el('span', { class: 'preview-chip', text: 'Terminal CLI' }),
        el('span', { class: 'preview-chip', text: 'Claude Desktop' }),
        el('span', { class: 'preview-chip', text: 'Codex Desktop' }),
      ]),
    ]);

    const features = [
      {
        title: 'Quota Display & 7-Day Timeline',
        desc: 'See usage or remaining quota alongside weekly resets.',
      },
      {
        title: 'Smart Auto-Switch & Queue',
        desc: 'See which account comes next before a limit fills.',
      },
      {
        title: 'Open anywhere',
        desc: 'VS Code tabs, isolated terminals, Remote Control, or Desktop windows.',
      },
      {
        title: 'Nothing stored online',
        desc: 'Your sign-ins stay on your computer. Only devices you connect yourself receive them, encrypted.',
      },
    ];

    const featureGrid = el(
      'div',
      { class: 'feature-grid' },
      features.map((f) =>
        el('div', { class: 'feature-tile' }, [
          el('div', { class: 'account-name', text: f.title }),
          el('div', { class: 'account-sub wrap', text: f.desc }),
        ]),
      ),
    );

    const credit = el('div', {
      class: 'welcome-credit',
      text: 'Powered by errhythm/ccswap (Multi-Provider) & realiti4/claude-swap (Original cswap)',
    });

    return el('div', { class: 'welcome-showcase' }, [previewDeck, featureGrid, credit]);
  }

  function renderWelcomeInterviewPage() {
    const busy = Boolean(state.busyAction);
    const pkgMgr = state.packageManager;
    const extVer = state.extensionVersion ? `v${state.extensionVersion}` : '';
    const steps = ['Your Tools', 'Preferences', 'Engine', 'AI CLIs', 'Launch'];
    if (interviewStep < 0) interviewStep = 0;
    if (interviewStep >= steps.length) interviewStep = steps.length - 1;

    const backends =
      state.availableBackends && state.availableBackends.length > 0
        ? state.availableBackends
        : [
            {
              id: 'ccswap',
              name: 'ccswap',
              tagline: 'Multi-provider: Claude Code, Codex, Antigravity & OpenCode',
              recommended: true,
              installed: false,
            },
            {
              id: 'claude-swap',
              name: 'claude-swap',
              tagline: 'Original cswap: Claude Desktop windows & local tokens',
              recommended: false,
              installed: false,
            },
          ];
    const ccEntry = backends.find((b) => b.id === 'ccswap');
    const cswapEntry = backends.find((b) => b.id === 'claude-swap');
    const bothMissing = !ccEntry?.installed && !cswapEntry?.installed;

    const aiTools =
      state.aiTools && state.aiTools.length > 0
        ? state.aiTools
        : [
            { id: 'claude', name: 'Claude Code', installed: false, installCommand: 'official installer' },
            { id: 'codex', name: 'Codex CLI', installed: false, installCommand: 'npm install -g @openai/codex' },
          ];
    const claudeTool = aiTools.find((t) => t.id === 'claude');
    const codexTool = aiTools.find((t) => t.id === 'codex');

    const hero = el('div', { class: 'welcome-hero' }, [
      el('div', { class: 'welcome-hero-main' }, [
        logoUri
          ? el('img', { class: 'welcome-logo', src: logoUri, alt: 'SwapDeck logo' })
          : null,
        el('div', { class: 'welcome-hero-copy' }, [
          el('div', { class: 'badge-row' }, [
            el('span', { class: 'welcome-brand', text: 'SwapDeck' }),
            el('span', { class: 'ver-pill ok', text: extVer }),
            el('span', { class: 'ver-pill', text: 'Local-First AI Switcher' }),
          ]),
          el('div', {
            class: 'welcome-tagline',
            text: 'Switch AI accounts, track live 5h/7d quotas, and launch sessions across Claude Code, Codex & more — without leaving VS Code.',
          }),
          el('div', { class: 'badge-row' }, [
            el('span', { class: 'badge ok', text: 'Nothing stored online' }),
            el('span', { class: 'badge info', text: 'Works Across Workspaces' }),
            el('span', { class: 'badge', text: 'Multi-Provider' }),
          ]),
        ]),
      ]),
    ]);

    function goToStep(next) {
      if (interviewStep === 0 && next > 0) {
        post({ type: 'setEnabledProviders', providers: [...selectedTools] });
      }
      interviewStep = next;
      render();
    }

    const stepperChildren = [];
    for (let i = 0; i < steps.length; i += 1) {
      const isActive = i === interviewStep;
      const isDone = i < interviewStep;
      stepperChildren.push(
        el(
          'button',
          {
            class: `stepper-item${isActive ? ' active' : isDone ? ' done' : ''}`,
            onClick: () => goToStep(i),
          },
          [
            el('span', {
              class: `stepper-circle${isActive ? ' active' : isDone ? ' done' : ''}`,
              icon: isDone && 'check',
              text: isDone ? undefined : String(i + 1),
            }),
            el('span', { class: 'stepper-label', text: steps[i] }),
          ],
        ),
      );
      if (i < steps.length - 1) {
        stepperChildren.push(
          el('span', { class: `stepper-line${i < interviewStep ? ' done' : ''}` }),
        );
      }
    }
    const stepperRail = el('div', { class: 'stepper-rail', role: 'tablist' }, stepperChildren);

    const toolChoices = [
      { id: 'claude', name: 'Claude Code', sub: 'Anthropic CLI, VS Code & Desktop', installed: Boolean(claudeTool?.installed) },
      { id: 'codex', name: 'OpenAI Codex', sub: 'Codex CLI, VS Code & ChatGPT app', installed: Boolean(codexTool?.installed) },
      { id: 'agy', name: 'Antigravity', sub: 'CLI, IDE & VS Code extension', installed: Boolean(aiTools.find((t) => t.id === 'agy')?.installed) },
      { id: 'opencode-ultra', name: 'OpenCode Ultra', sub: 'Google AI Ultra isolated pool', installed: false },
    ];

    const wantsMulti =
      selectedTools.has('codex') ||
      selectedTools.has('agy') ||
      selectedTools.has('opencode-ultra');

    let stepBody;
    if (interviewStep === 0) {
      stepBody = el('div', { class: 'wizard-body' }, [
        el('div', { class: 'wizard-eyebrow', text: 'QUICK INTERVIEW · 1 OF 5' }),
        el('div', { class: 'wizard-title', text: 'Which AI tools do you use?' }),
        el('div', {
          class: 'wizard-desc',
          text: 'Choose the providers to show in SwapDeck and Add Account. Change them later in Settings.',
        }),
        el(
          'div',
          { class: 'choice-grid' },
          toolChoices.map((t) => {
            const isSelected = selectedTools.has(t.id);
            return el(
              'button',
              {
                class: `choice-card${isSelected ? ' selected' : ''}`,
                onClick: () => {
                  if (selectedTools.has(t.id)) {
                    if (selectedTools.size > 1) selectedTools.delete(t.id);
                  } else {
                    selectedTools.add(t.id);
                  }
                  render();
                },
              },
              [
                el('div', { class: 'choice-card-top' }, [
                  el('span', { class: 'account-name', text: t.name }),
                  el('span', {
                    class: `choice-check${isSelected ? ' checked' : ''}`,
                    icon: isSelected && 'check',
                  }),
                ]),
                el('div', { class: 'account-sub wrap', text: t.sub }),
                t.installed ? el('span', { class: 'badge ok', text: 'Installed' }) : null,
              ],
            );
          }),
        ),
      ]);
    } else if (interviewStep === 1) {
      const sortMode = state.sortOrder || 'usable-first';
      stepBody = el('div', { class: 'wizard-body' }, [
        el('div', { class: 'wizard-eyebrow', text: 'QUICK INTERVIEW · 2 OF 5' }),
        el('div', { class: 'wizard-title', text: 'How do you like quotas displayed?' }),
        el('div', {
          class: 'wizard-desc',
          text: 'These examples all use 30% of the quota. Pick one format for every account or let it vary by provider.',
        }),
        quotaChoices(),
        el('div', { class: 'section-title', text: 'Default Account Sort' }),
        el(
          'div',
          { class: 'choice-grid three' },
          [
            { id: 'usable-first', title: 'Usable First', desc: 'Ready accounts on top' },
            { id: 'reset', title: 'Soonest Reset', desc: 'Expiring quota first' },
            { id: 'default', title: 'Slot Order', desc: '#1, #2, #3...' },
          ].map((s) =>
            el(
              'button',
              {
                class: `choice-card${sortMode === s.id ? ' selected' : ''}`,
                onClick: () => post({ type: 'setSortOrder', sortOrder: s.id }),
              },
              [
                el('span', { class: 'account-name', text: s.title }),
                el('div', { class: 'account-sub wrap', text: s.desc }),
              ],
            ),
          ),
        ),
      ]);
    } else if (interviewStep === 2) {
      stepBody = el('div', { class: 'wizard-body' }, [
        el('div', { class: 'wizard-eyebrow', text: 'SETUP · 3 OF 5' }),
        el('div', { class: 'wizard-title', text: 'Install Your Switching Engine' }),
        el('div', {
          class: 'wizard-desc',
          text: wantsMulti
            ? 'Because you selected multi-provider tools, we recommend ccswap + claude-swap (both share your Claude accounts automatically).'
            : 'For Claude Code + Desktop windows, installing both engines gives you the full feature set.',
        }),
        !state.binaryMissing
          ? el('div', {
              class: 'banner success',
              text: 'Engine ready! Click Next to verify AI CLIs and launch SwapDeck.',
            })
          : null,
        !pkgMgr
          ? el('div', { class: 'wizard-callout' }, [
              el('div', {
                class: 'account-sub wrap',
                text: 'No Python package manager (uv or pipx) detected yet. Install uv first to enable 1-click engine setup.',
              }),
              el('div', { class: 'toolbar-group' }, [
                el('button', {
                  class: 'btn primary compact',
                  text: 'Install uv',
                  disabled: busy,
                  onClick: () => post({ type: 'installUv' }),
                }),
                el('button', {
                  class: 'btn ghost compact',
                  icon: 'refresh',
                  text: 'Re-check',
                  disabled: Boolean(state.loading),
                  onClick: () => post({ type: 'refresh' }),
                }),
              ]),
            ])
          : null,
        el('div', { class: 'wizard-list' }, [
          ...backends.map((b) =>
            el('div', { class: 'kv-row' }, [
              el('div', { class: 'backend-info' }, [
                el('div', { class: 'badge-row' }, [
                  el('span', { class: 'account-name', text: b.id === 'ccswap' ? 'ccswap' : 'claude-swap' }),
                  b.recommended ? el('span', { class: 'badge ok', text: 'Recommended' }) : null,
                  b.installed
                    ? el('span', { class: 'badge ok', text: 'Ready' })
                    : el('span', { class: 'badge', text: 'Missing' }),
                ]),
                el('div', { class: 'account-sub wrap', text: b.id === 'ccswap' ? 'Supports multiple providers' : b.tagline }),
              ]),
              !b.installed
                ? el('button', {
                    class: 'btn compact',
                    text: pkgMgr ? 'Install' : 'Setup',
                    disabled: busy,
                    onClick: () => post({ type: 'installCliBackend', backend: b.id }),
                  })
                : null,
            ]),
          ),
        ]),
        el('div', { class: 'onboarding-cta' }, [
          bothMissing
            ? el('button', {
                class: 'btn primary',
                text: pkgMgr ? 'Install Both (Recommended)' : 'Setup uv & Install Both',
                disabled: busy,
                onClick: () => post({ type: 'installBothBackends' }),
              })
            : null,
          !ccEntry?.installed
            ? el('button', {
                class: `btn${bothMissing ? '' : ' primary'}`,
                text: 'Install ccswap Only',
                disabled: busy,
                onClick: () => post({ type: 'installCliBackend', backend: 'ccswap' }),
              })
            : null,
        ]),
      ]);
    } else if (interviewStep === 3) {
      stepBody = el('div', { class: 'wizard-body' }, [
        el('div', { class: 'wizard-eyebrow', text: 'SETUP · 4 OF 5' }),
        el('div', { class: 'wizard-title', text: 'Check Your AI Coding CLIs' }),
        el('div', {
          class: 'wizard-desc',
          text: 'Optional — install missing CLIs directly in a terminal so SwapDeck can manage and launch them.',
        }),
        selectedTools.has('claude') && claudePreferences(),
        el('div', { class: 'wizard-list' }, [
          ...aiTools.filter((tool) => selectedTools.has(tool.id)).map((tool) =>
            el('div', { class: 'kv-row' }, [
              el('div', { class: 'backend-info' }, [
                el('div', { class: 'badge-row' }, [
                  el('span', { class: 'account-name', text: tool.name }),
                  el('span', {
                    class: `badge ${tool.installed ? 'ok' : ''}`,
                    text: tool.installed ? 'Installed' : 'Not found',
                  }),
                ]),
                el('div', {
                  class: 'account-sub wrap',
                  text: tool.installed ? tool.path || 'Detected on PATH' : tool.installCommand,
                }),
              ]),
              !tool.installed
                ? el('button', {
                    class: 'btn compact',
                    text: 'Install',
                    disabled: busy,
                    onClick: () => post({ type: 'installAiTool', tool: tool.id }),
                  })
                : null,
            ]),
          ),
        ]),
        el('div', { class: 'toolbar-group' }, [
          el('button', {
            class: 'btn ghost compact',
            icon: 'refresh',
            text: 'Re-check Tools',
            disabled: Boolean(state.loading),
            onClick: () => post({ type: 'refresh' }),
          }),
        ]),
      ]);
    } else {
      const selectedLabels = toolChoices
        .filter((t) => selectedTools.has(t.id))
        .map((t) => t.name)
        .join(', ');
      stepBody = el('div', { class: 'wizard-body' }, [
        el('div', { class: 'wizard-eyebrow', text: 'ALL SET · 5 OF 5' }),
        el('div', { class: 'wizard-title', text: 'Ready to Launch SwapDeck' }),
        el('div', {
          class: 'wizard-desc',
          text: 'Your personalized setup summary is below. You can re-open this guide anytime from System → Setup Guide.',
        }),
        el('div', { class: 'wizard-list' }, [
          el('div', { class: 'kv-row' }, [
            el('span', { class: 'kv-key', text: 'Selected Tools' }),
            el('span', { class: 'kv-val', text: selectedLabels || 'Claude Code' }),
          ]),
          el('div', { class: 'kv-row' }, [
            el('span', { class: 'kv-key', text: 'Engine Status' }),
            el('span', {
              class: `badge ${state.binaryMissing ? 'warn' : 'ok'}`,
              text: state.binaryMissing
                ? 'Not installed yet'
                : ccEntry?.installed && cswapEntry?.installed
                  ? 'Both Ready'
                  : 'Ready',
            }),
          ]),
          el('div', { class: 'kv-row' }, [
            el('span', { class: 'kv-key', text: 'Quota display' }),
            el('span', {
              class: 'kv-val',
              text: `${quotaPresets[state.quotaDisplay].name} · ${state.sortOrder}`,
            }),
          ]),
        ]),
        el('div', { class: 'section-title', text: 'Quick Usage Guide' }),
        el('div', { class: 'guide-list' }, [
          el('div', { class: 'guide-step' }, [
            el('span', { class: 'guide-num', text: '1' }),
            el('div', { class: 'guide-copy' }, [
              el('div', { class: 'account-name', text: '+ Add accounts' }),
              el('div', {
                class: 'account-sub wrap',
                text: 'Choose an enabled provider and follow the sign-in options it supports.',
              }),
            ]),
          ]),
          el('div', { class: 'guide-step' }, [
            el('span', { class: 'guide-num', text: '2' }),
            el('div', { class: 'guide-copy' }, [
              el('div', { class: 'account-name', text: 'Swap or Auto-Switch' }),
              el('div', {
                class: 'account-sub wrap',
                text: 'Press Use on an account or Switch now, click a row in Resets in the next 7 days, or turn on Auto-Switch. Next marks the account it takes.',
              }),
            ]),
          ]),
          el('div', { class: 'guide-step' }, [
            el('span', { class: 'guide-num', text: '3' }),
            el('div', { class: 'guide-copy' }, [
              el('div', { class: 'account-name', text: 'Open sessions anywhere' }),
              el('div', {
                class: 'account-sub wrap',
                text: 'Launch VS Code tabs, isolated CLI terminals, Remote Control (rc), or per-account Claude / Codex Desktop windows.',
              }),
            ]),
          ]),
          el('div', { class: 'guide-step' }, [
            el('span', { class: 'guide-num', text: '4' }),
            el('div', { class: 'guide-copy' }, [
              el('div', { class: 'account-name', text: 'Two views + quiet status bar' }),
              el('div', {
                class: 'account-sub wrap',
                text: 'Use the full Activity Bar panel or the compact Explorer → SwapDeck view across every project.',
              }),
            ]),
          ]),
        ]),
        el('div', { class: 'onboarding-cta' }, [
          el('button', {
            class: 'btn primary',
            iconEnd: 'arrow-right',
            text: state.binaryMissing ? 'Open SwapDeck & Check' : 'Launch SwapDeck',
            onClick: () => {
              stayInSidebarWizard = false;
              post({ type: 'finishOnboarding', providers: [...selectedTools] });
            },
          }),
        ]),
      ]);
    }

    const navBar = el('div', { class: 'wizard-nav' }, [
      interviewStep > 0
        ? el('button', {
            class: 'btn ghost compact',
            icon: 'arrow-left',
            text: 'Back',
            onClick: () => {
              interviewStep = Math.max(0, interviewStep - 1);
              render();
            },
          })
        : el('button', {
            class: 'btn ghost compact',
            text: 'Custom Path',
            onClick: () => post({ type: 'openSettings' }),
          }),
      interviewStep < steps.length - 1
        ? el('button', {
            class: 'btn primary',
            iconEnd: 'arrow-right', text: 'Next',
            onClick: () => goToStep(Math.min(steps.length - 1, interviewStep + 1)),
          })
        : el('button', {
            class: 'btn compact',
            text: 'Settings',
            onClick: () => post({ type: 'openSettings' }),
          }),
    ]);

    const interviewCard = el('div', { class: 'wizard-card' }, [stepBody, navBar]);

    return el('div', { class: 'welcome-page' }, [
      hero,
      stepperRail,
      el('div', { class: 'welcome-grid' }, [interviewCard, renderWelcomeShowcase()]),
      el('footer', { class: 'welcome-author' }, [
        'Built by ',
        el('a', { href: 'https://www.hishamsanjag.com/', text: 'Hisham Sanjag', title: 'Visit Hisham Sanjag’s portfolio' }),
        ' · AI engineer and software developer in Jordan',
      ]),
    ]);
  }

  function renderBinaryMissing() {
    const busy = Boolean(state.busyAction);
    const pkgMgr = state.packageManager;
    const stepCount = 4;
    if (onboardingStep < 0) onboardingStep = 0;
    if (onboardingStep >= stepCount) onboardingStep = stepCount - 1;

    const backends =
      state.availableBackends && state.availableBackends.length > 0
        ? state.availableBackends
        : [
            {
              id: 'ccswap',
              name: 'ccswap',
              tagline: 'Multi-provider: Claude Code, Codex, Antigravity & OpenCode',
              recommended: true,
              installed: false,
            },
            {
              id: 'claude-swap',
              name: 'claude-swap',
              tagline: 'Original cswap: Claude Desktop windows & local tokens',
              recommended: false,
              installed: false,
            },
          ];
    const ccEntry = backends.find((b) => b.id === 'ccswap');
    const cswapEntry = backends.find((b) => b.id === 'claude-swap');
    const bothMissing = !ccEntry?.installed && !cswapEntry?.installed;

    const aiTools =
      state.aiTools && state.aiTools.length > 0
        ? state.aiTools
        : [
            {
              id: 'claude',
              name: 'Claude Code',
              installed: false,
              installCommand: 'official installer',
            },
            {
              id: 'codex',
              name: 'Codex CLI',
              installed: false,
              installCommand: 'npm install -g @openai/codex',
            },
          ];

    const stepNames = ['Welcome', 'Engine', 'AI Tools', 'Quick Tour'];

    const topProgress = el('div', { class: 'wizard-top' }, [
      el('span', {
        class: 'wizard-step-label',
        text: `Step ${onboardingStep + 1} of ${stepCount} · ${stepNames[onboardingStep]}`,
      }),
      el(
        'div',
        { class: 'wizard-dots', role: 'tablist' },
        stepNames.map((name, idx) =>
          el('button', {
            class: `wizard-dot${idx === onboardingStep ? ' active' : idx < onboardingStep ? ' done' : ''}`,
            title: `Go to step ${idx + 1}: ${name}`,
            'aria-label': `Step ${idx + 1}: ${name}`,
            onClick: () => {
              onboardingStep = idx;
              render();
            },
          }),
        ),
      ),
    ]);

    let bodyNode;

    if (onboardingStep === 0) {
      bodyNode = el('div', { class: 'wizard-body' }, [
        el('div', { class: 'wizard-eyebrow', text: 'FIRST-TIME SETUP' }),
        el('div', { class: 'wizard-title', text: 'Welcome to SwapDeck' }),
        el('div', {
          class: 'wizard-desc',
          text: 'Switch AI accounts, monitor live 5h/7d quotas, and launch sessions across Claude Code & Codex — without leaving VS Code.',
        }),
        el('div', { class: 'wizard-status-grid' }, [
          el('div', { class: 'wizard-status-tile' }, [
            el('span', { class: 'wizard-tile-name', text: 'ccswap' }),
            el('span', {
              class: `badge ${ccEntry?.installed ? 'ok' : ''}`,
              text: ccEntry?.installed ? 'Ready' : 'Missing',
            }),
          ]),
          el('div', { class: 'wizard-status-tile' }, [
            el('span', { class: 'wizard-tile-name', text: 'claude-swap' }),
            el('span', {
              class: `badge ${cswapEntry?.installed ? 'ok' : ''}`,
              text: cswapEntry?.installed ? 'Ready' : 'Missing',
            }),
          ]),
          el('div', { class: 'wizard-status-tile' }, [
            el('span', { class: 'wizard-tile-name', text: pkgMgr || 'uv / pipx' }),
            el('span', {
              class: `badge ${pkgMgr ? 'info' : 'warn'}`,
              text: pkgMgr ? 'Ready' : 'Needed',
            }),
          ]),
        ]),
        el('div', {
          class: 'wizard-note',
          text: 'SwapDeck works on your computer with ccswap. It stores nothing online.',
        }),
        viewMode === 'full'
          ? el('div', { class: 'onboarding-cta' }, [
              el('button', {
                class: 'btn ghost compact',
                text: 'Open Full Setup Guide',
                onClick: () => post({ type: 'openSetupGuide' }),
              }),
            ])
          : null,
      ]);
    } else if (onboardingStep === 1) {
      bodyNode = el('div', { class: 'wizard-body' }, [
        el('div', { class: 'wizard-title', text: 'Install Switching Engine' }),
        el('div', {
          class: 'wizard-desc',
          text: 'SwapDeck controls the official CLI engine under the hood. Pick one or install both (recommended).',
        }),
        !state.binaryMissing
          ? el('div', {
              class: 'banner success',
              text: 'Engine ready! Click Next to check AI tools & quick tour.',
            })
          : null,
        !pkgMgr
          ? el('div', { class: 'wizard-callout' }, [
              el('div', {
                class: 'account-sub wrap',
                text: 'No Python package manager (uv or pipx) detected yet. Install uv first to enable 1-click setup.',
              }),
              el('div', { class: 'toolbar-group' }, [
                el('button', {
                  class: 'btn primary compact',
                  text: 'Install uv',
                  disabled: busy,
                  onClick: () => {
                    if (viewMode === 'full') stayInSidebarWizard = true;
                    post({ type: 'installUv' });
                  },
                }),
                el('button', {
                  class: 'btn ghost compact',
                  icon: 'refresh',
                  text: 'Re-check',
                  disabled: Boolean(state.loading),
                  onClick: () => post({ type: 'refresh' }),
                }),
              ]),
            ])
          : null,
        el('div', { class: 'wizard-list' }, [
          ...backends.map((b) =>
            el('div', { class: 'kv-row' }, [
              el('div', { class: 'backend-info' }, [
                el('div', { class: 'badge-row' }, [
                  el('span', { class: 'account-name', text: b.id === 'ccswap' ? 'ccswap' : 'claude-swap' }),
                  b.recommended ? el('span', { class: 'badge ok', text: 'Recommended' }) : null,
                  b.installed
                    ? el('span', { class: 'badge ok', text: 'Ready' })
                    : el('span', { class: 'badge', text: 'Missing' }),
                ]),
                el('div', { class: 'account-sub wrap', text: b.id === 'ccswap' ? 'Supports multiple providers' : b.tagline }),
              ]),
              !b.installed
                ? el('button', {
                    class: 'btn compact',
                    text: pkgMgr ? 'Install' : 'Setup',
                    disabled: busy,
                    onClick: () => {
                      if (viewMode === 'full') stayInSidebarWizard = true;
                      post({ type: 'installCliBackend', backend: b.id });
                    },
                  })
                : null,
            ]),
          ),
        ]),
        el('div', { class: 'onboarding-cta' }, [
          bothMissing
            ? el('button', {
                class: 'btn primary',
                text: pkgMgr ? 'Install Both (Recommended)' : 'Setup uv & Install Both',
                title: 'Installs ccswap (multi-provider) and claude-swap (Claude Desktop helper)',
                disabled: busy,
                onClick: () => {
                  if (viewMode === 'full') stayInSidebarWizard = true;
                  post({ type: 'installBothBackends' });
                },
              })
            : null,
          !ccEntry?.installed
            ? el('button', {
                class: `btn${bothMissing ? '' : ' primary'}`,
                text: 'Install ccswap Only',
                disabled: busy,
                onClick: () => {
                  if (viewMode === 'full') stayInSidebarWizard = true;
                  post({ type: 'installCliBackend', backend: 'ccswap' });
                },
              })
            : null,
        ]),
      ]);
    } else if (onboardingStep === 2) {
      bodyNode = el('div', { class: 'wizard-body' }, [
        el('div', { class: 'wizard-title', text: 'AI Coding Tools' }),
        el('div', {
          class: 'wizard-desc',
          text: 'Optional — check which AI CLIs are installed on this machine or install them in a terminal.',
        }),
        selectedTools.has('claude') && claudePreferences(),
        el('div', { class: 'wizard-list' }, [
          ...aiTools.filter((tool) => providerEnabled(tool.id)).map((tool) =>
            el('div', { class: 'kv-row' }, [
              el('div', { class: 'backend-info' }, [
                el('div', { class: 'badge-row' }, [
                  el('span', { class: 'account-name', text: tool.name }),
                  el('span', {
                    class: `badge ${tool.installed ? 'ok' : ''}`,
                    text: tool.installed ? 'Installed' : 'Not found',
                  }),
                ]),
                el('div', {
                  class: 'account-sub wrap',
                  text: tool.installed ? tool.path || 'Detected on PATH' : tool.installCommand,
                }),
              ]),
              !tool.installed
                ? el('button', {
                    class: 'btn compact',
                    text: 'Install',
                    title: `Run official installer in terminal: ${tool.installCommand}`,
                    disabled: busy,
                    onClick: () => post({ type: 'installAiTool', tool: tool.id }),
                  })
                : null,
            ]),
          ),
        ]),
        el('div', { class: 'toolbar-group' }, [
          el('button', {
            class: 'btn ghost compact',
            icon: 'refresh',
            text: 'Re-check Tools',
            disabled: Boolean(state.loading),
            onClick: () => post({ type: 'refresh' }),
          }),
        ]),
      ]);
    } else {
      bodyNode = el('div', { class: 'wizard-body' }, [
        el('div', { class: 'wizard-title', text: "You're Ready to Go" }),
        el('div', {
          class: 'wizard-desc',
          text: 'Here is everything you need to start using SwapDeck in 30 seconds:',
        }),
        el('div', { class: 'guide-list' }, [
          el('div', { class: 'guide-step' }, [
            el('span', { class: 'guide-num', text: '1' }),
            el('div', { class: 'guide-copy' }, [
              el('div', { class: 'account-name', text: 'Add your accounts' }),
              el('div', {
                class: 'account-sub wrap',
                text: 'Click + Add to sign in via browser, save your active login, or paste a token.',
              }),
            ]),
          ]),
          el('div', { class: 'guide-step' }, [
            el('span', { class: 'guide-num', text: '2' }),
            el('div', { class: 'guide-copy' }, [
              el('div', { class: 'account-name', text: 'Swap or Auto-Switch' }),
              el('div', {
                class: 'account-sub wrap',
                text: 'Click Use to switch immediately, or toggle Auto-Switch to rotate before limits fill.',
              }),
            ]),
          ]),
          el('div', { class: 'guide-step' }, [
            el('span', { class: 'guide-num', text: '3' }),
            el('div', { class: 'guide-copy' }, [
              el('div', { class: 'account-name', text: 'Open sessions anywhere' }),
              el('div', {
                class: 'account-sub wrap',
                text: 'Click Open on any account for VS Code tabs, isolated terminals, or Desktop windows.',
              }),
            ]),
          ]),
          el('div', { class: 'guide-step' }, [
            el('span', { class: 'guide-num', text: '4' }),
            el('div', { class: 'guide-copy' }, [
              el('div', { class: 'account-name', text: 'Track 7-day resets & Explorer mini-view' }),
              el('div', {
                class: 'account-sub wrap',
                text: 'Click any row in Resets in the next 7 days to switch, or enable SwapDeck in Explorer.',
              }),
            ]),
          ]),
        ]),
        el('div', { class: 'onboarding-cta' }, [
          el('button', {
            class: 'btn primary',
            iconEnd: 'arrow-right',
            text: state.binaryMissing ? 'Check & Launch SwapDeck' : 'Launch SwapDeck',
            disabled: Boolean(state.loading),
            onClick: () => {
              stayInSidebarWizard = false;
              post({ type: 'finishOnboarding' });
            },
          }),
        ]),
      ]);
    }

    const navBar = el('div', { class: 'wizard-nav' }, [
      onboardingStep > 0
        ? el('button', {
            class: 'btn ghost compact',
            icon: 'arrow-left',
            text: 'Back',
            onClick: () => {
              onboardingStep = Math.max(0, onboardingStep - 1);
              render();
            },
          })
        : el('button', {
            class: 'btn ghost compact',
            text: 'Custom Path',
            title: 'Set ccswap.executablePath manually in VS Code Settings',
            onClick: () => post({ type: 'openSettings' }),
          }),
      onboardingStep === 0
        ? el('button', {
            class: 'btn primary',
            iconEnd: 'arrow-right',
            text: 'Get Started',
            onClick: () => {
              onboardingStep = 1;
              render();
            },
          })
        : onboardingStep < stepCount - 1
          ? el('button', {
              class: 'btn primary',
              iconEnd: 'arrow-right', text: 'Next',
              onClick: () => {
                onboardingStep = Math.min(stepCount - 1, onboardingStep + 1);
                render();
              },
            })
          : el('button', {
              class: 'btn compact',
              icon: 'sliders',
              text: 'VS Code settings',
              onClick: () => post({ type: 'openSettings' }),
            }),
    ]);

    return el('div', { class: 'wizard-shell' }, [
      el('div', { class: 'wizard-card' }, [topProgress, bodyNode, navBar]),
    ]);
  }

  function getAddableProviders(snapshot, caps) {
    const seen = new Set();
    const list = [];
    const push = (id, label) => {
      if (!id || !providerEnabled(id) || seen.has(id)) return;
      seen.add(id);
      list.push({ id, label });
    };
    for (const p of snapshot?.providers || []) {
      push(p.id, p.label || p.id);
    }
    push('claude', 'Claude Code');
    if (caps.codex) push('codex', 'Codex');
    if (caps.agy) push('agy', 'Antigravity');
    if (caps.opencodeUltra) push('opencode-ultra', 'OpenCode Ultra');
    return list;
  }

  function renderAddAccountDrawer(current, caps, snapshot) {
    if (!addDrawerOpen) return null;
    const addable = getAddableProviders(snapshot, caps);
    const target =
      addable.find((p) => p.id === addProviderId) ||
      addable.find((p) => p.id === current.id) ||
      addable[0] ||
      current;
    const options = [];

    if (target.id === 'codex' || target.id === 'agy' || caps.login) {
      options.push(
        el(
          'button',
          {
            class: 'option-card',
            icon: 'login',
            onClick: () => {
              addDrawerOpen = false;
              post({ type: 'loginAccount', provider: target.id });
            },
          },
          [
            el('span', { class: 'option-title', text: 'Sign in with the browser' }),
            el('span', {
              class: 'option-desc',
              text: 'Sign in with your browser. The account you use now stays signed in.',
            }),
          ],
        ),
      );
    }

    if (caps.add) {
      const saveDesc =
        target.id === 'codex'
          ? 'Saves whichever Codex account is signed in on this computer right now.'
          : target.id === 'agy'
            ? 'Saves whichever Antigravity account is signed in on this computer right now.'
            : `Saves whichever ${target.label} account is signed in on this computer right now.`;
      options.push(
        el(
          'button',
          {
            class: 'option-card',
            icon: 'save',
            onClick: () => {
              addDrawerOpen = false;
              post({ type: 'addCurrentAccount', provider: target.id });
            },
          },
          [
            el('span', { class: 'option-title', text: `Save the current ${target.label} sign-in` }),
            el('span', {
              class: 'option-desc',
              text: saveDesc,
            }),
          ],
        ),
      );
    }

    if (target.id === 'claude' && caps.addTokenStdin) {
      options.push(
        el(
          'button',
          {
            class: 'option-card',
            icon: 'key',
            onClick: () => {
              addDrawerOpen = false;
              post({ type: 'addTokenAccount' });
            },
          },
          [
            el('span', { class: 'option-title', text: 'Setup token or API key' }),
            el('span', {
              class: 'option-desc',
              text: 'Paste a sk-ant-... token or API key (hidden while typing and never logged).',
            }),
          ],
        ),
      );
    }

    options.push(
      el(
        'button',
        {
          class: 'option-card',
            icon: 'file',
          onClick: () => {
            addDrawerOpen = false;
            post({ type: 'importSessions' });
          },
        },
        [
          el('span', { class: 'option-title', text: 'Load from a file' }),
          el('span', {
            class: 'option-desc',
            text: 'Import a .swapdeck or .json file saved from another machine.',
          }),
        ],
      ),
    );

    if (target.id === 'claude' && state.devices) {
      options.push(
        el(
          'button',
          {
            class: 'option-card',
            icon: 'devices',
            onClick: () => {
              addDrawerOpen = false;
              showNext = 'devices-card';
              post({ type: 'selectTab', tab: 'system' });
            },
          },
          [
            el('span', { class: 'option-title', text: 'Share with another device' }),
            el('span', {
              class: 'option-desc',
              text: 'Use the same Claude accounts on both devices without being signed out.',
            }),
          ],
        ),
      );
    }

    const pickerRow =
      addable.length > 1
        ? el(
            'div',
            { class: 'providers' },
            addable.map((p) =>
              el('button', {
                class: `provider-pill${p.id === target.id ? ' active' : ''}`,
                text: p.label,
                onClick: () => {
                  addProviderId = p.id;
                  render();
                },
              }),
            ),
          )
        : null;

    return el('div', { class: 'drawer' }, [
      el('div', { class: 'drawer-head' }, [
        el('span', { text: 'Add an account' }),
        iconButton('close', 'Close', () => {
          addDrawerOpen = false;
          render();
        }),
      ]),
      pickerRow,
      ...(options.length > 0
        ? options
        : [el('div', { class: 'account-sub wrap', text: 'No add methods reported by this CLI.' })]),
    ]);
  }

  function renderAutoSwitchBar(current, caps) {
    const { on, elsewhere } = autoState(current.id);
    const statusText = autoStatus(current);

    const primaryStrategy = (current.capabilities?.strategies || [])[0];

    return el('div', { class: `autoswitch-bar${on ? ' is-on' : ''}` }, [
      el('div', { class: 'autoswitch-left' }, [
        autoToggle(current),
        el('div', { class: 'autoswitch-meta' }, [
          el('span', { class: 'autoswitch-title', text: 'Auto-Switch' }),
          el('span', { class: 'autoswitch-sub', text: statusText, title: elsewhere ? `${statusText}. ${autoWhere(elsewhere)}.` : statusText }),
        ]),
      ]),
      primaryStrategy && caps.switch
        ? el('button', {
            class: 'btn primary',
            text: primaryStrategy === 'best' ? 'Switch now' : primaryStrategy,
            title: primaryStrategy === 'best' ? 'Switch to the account with the most quota left' : `Run ccswap switch --strategy ${primaryStrategy}`,
            disabled: Boolean(state.busyAction),
            onClick: () =>
              post({
                type: 'switchStrategy',
                provider: current.id,
                strategy: primaryStrategy,
              }),
          })
        : null,
    ]);
  }

  function resetStatus(account) {
    const credits = account.resetCredits;
    const count = credits?.available;
    const expiry = Date.parse(credits?.earliestExpiresAt);
    const expired = expiry <= Date.now();
    const stale = account.windowsSource === 'lastGood' || needsLogin(account);
    const known = Number.isInteger(count) && count >= 0;
    const usable = known && count > 0 && !expired && !stale;
    return { count, expiry, expired, stale, known, usable };
  }

  function resetBalance(provider, account, caps, compact = false) {
    const claude = provider.id === 'claude';
    if (!claude && provider.id !== 'codex') return null;
    const { count, expiry, expired, stale, known, usable } = resetStatus(account);
    if (compact && !usable) return null;
    const tracking = configValueOf('usage.resetGrants');
    const off = claude && tracking && !isOn(tracking);
    const label = !known ? (off ? 'Tracking off' : 'Not reported')
      : expired ? 'Check balance'
      : (stale ? 'Last known · ' : '') + count + (count === 1 ? ' reset' : ' resets');
    const expires = known && count > 0 && Number.isFinite(expiry) && !expired
      ? (count > 1 ? 'First expires ' : 'Expires ') + new Date(expiry).toLocaleString(undefined,
          { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : null;
    const name = account.alias || account.email;
    const help = 'Confirm the browser is signed in to ' + account.email + ' before using a reset. Choose Reset for free in Claude Settings → Usage.';
    const title = [expires, claude ? 'Claude may cache reset counts for 6 hours. ' + help : 'Use one Codex reset after confirmation'].filter(Boolean).join(' · ');
    const action = compact ? { class: 'badge ok reset-chip', text: label, tip: `${claude ? 'Claude' : 'Codex'} gave this account ${count === 1 ? 'a free limit reset' : 'free limit resets'}: using one empties a full limit at once. ${expires ? `${expires}. ` : ''}${claude ? 'Click to open Claude and use it there.' : 'Click to use one.'}`, 'aria-label': label + ' for ' + name + (claude ? ', open Claude Usage' : caps.codexRedeemReset ? ', use a reset' : '') } : { title };
    if (compact && !claude && !caps.codexRedeemReset) return el('span', { ...action, tip: expires || label });
    const control = claude
      ? el('a', { href: 'https://claude.ai/settings/usage', iconEnd: 'external', text: usable ? 'Use in Claude' : 'Check limits', ...action })
      : usable && caps.codexRedeemReset ? el('button', {
          class: 'btn compact primary', text: 'Use reset', disabled: Boolean(state.busyAction), ...action,
          onClick: () => post({ type: 'redeemCodexReset', accountNumber: account.number, label: name }),
        }) : null;
    if (compact) return control;
    return el('div', { class: 'reset-balance' + (usable ? ' available' : ''), title: claude ? help : name }, [
      el('div', {}, [
        el('strong', { text: known && !expired ? label : 'Resets · ' + label }),
        expires && el('span', { class: 'reset-expiry', text: expires }),
      ]),
      control,
    ]);
  }

  function renderCompactWindow(win, provider) {
    const pct = typeof win.pct === 'number' ? Math.max(0, Math.min(100, win.pct)) : null;
    const isExhausted = pct !== null && pct >= 100;
    const reading = quotaReading(pct, provider);
    const reset = resetLabel(win);
    const rightParts = [reading.label];
    if (reset) rightParts.push(reset);
    if (win.aheadOfPace) rightParts.push('!');

    return el('div', { class: 'win-cell', tip: windowTooltip(win, provider) }, [
      el('div', { class: 'win-meta' }, [
        el('span', { class: 'win-label', text: win.label }),
        el('span', { class: `win-right${isExhausted ? ' exhausted' : ''}`, text: rightParts.join(' · ') }),
      ]),
      el('progress', {
        class: `quota-bar ${isExhausted ? 'exhausted' : barLevel(pct)}`,
        max: 100,
        value: reading.value,
        'aria-label': `${win.label} quota`,
        'aria-valuetext': reading.label,
      }),
    ]);
  }

  const ACTION_ICONS = {
    'Switch Active': 'swap', 'VS Code Tab': 'tab', 'VS Code Codex': 'tab', 'Terminal CLI': 'terminal', 'Remote Control': 'remote',
    'Warm up 5h Window': 'flame', 'Pin Folder': 'pin', 'Map Folder': 'pin', 'Pause Rotation': 'pause', 'Resume Rotation': 'play',
    'Make Regular': 'accounts', 'Move to Standby': 'shield', 'Switch Threshold': 'gauge', 'Priority Tier': 'star',
    'Edit Alias': 'tag', 'Set Alias': 'tag', 'Clear Alias': 'close', 'Change Slot #': 'hash', 'Re-authenticate': 'login',
    'Save Account to File…': 'save', 'Send Account to WSL…': 'terminal', 'Remove Account': 'trash',
  };

  function actionChip(label, desc, onClick, opts = {}) {
    return el('button', {
      class: `action-chip${opts.danger ? ' danger' : ''}`,
      icon: ACTION_ICONS[label] || 'window',
      text: label,
      title: desc,
      disabled: Boolean(opts.disabled),
      onClick: () => {
        expandedCardKey = null;
        onClick();
      },
    });
  }

  function getSessionOptionsFor(provider, account, caps) {
    const launchers = state.sessionLaunchers || {};
    const pCaps = provider.capabilities || {};
    const opts = [];

    if (provider.id === 'claude') {
      if (launchers.claudeCodeExt) {
        opts.push({
          target: 'vscode-chat',
          label: 'VS Code Tab',
          desc: account.active
            ? 'Open a new Claude Code session tab in VS Code'
            : 'Switch to this account and open a new Claude Code tab in VS Code',
        });
      }
      if (pCaps.sessionMode && caps.runSession) {
        opts.push({
          target: 'terminal-run',
          label: 'Terminal CLI',
          desc: 'Run isolated Claude CLI in terminal without changing active default',
        });
      }
      opts.push({
        target: 'desktop-app',
        label: 'Claude Desktop',
        desc: launchers.claudeDesktop
          ? 'Open Claude Desktop (isolated profile — sign in once per account)'
          : 'Asks you to locate Claude Desktop if not auto-detected (sign in once per account)',
      });
      if (caps.rc) {
        opts.push({
          target: 'terminal-rc',
          label: 'Remote Control',
          desc: 'Start Claude Code Remote Control (rc) in terminal',
        });
      }
    } else if (provider.id === 'codex') {
      if (launchers.codexExt) {
        opts.push({
          target: 'vscode-chat',
          label: 'VS Code Codex',
          desc: account.active
            ? 'Open a new Codex Agent panel in VS Code'
            : 'Switch to this account and open a new Codex Agent panel in VS Code',
        });
      }
      if (pCaps.sessionMode && caps.runSession) {
        opts.push({
          target: 'terminal-run',
          label: 'Terminal CLI',
          desc: state.platform === 'darwin'
            ? 'Switch to this account if needed and run Codex in a terminal'
            : 'Run isolated Codex CLI in terminal without changing active default',
        });
      }
      opts.push({
        target: 'desktop-app',
        label: 'Codex Desktop',
        desc: launchers.codexDesktop
          ? 'Open ChatGPT / Codex Desktop (isolated profile — sign in once per account)'
          : 'Asks you to locate Codex / ChatGPT Desktop if not auto-detected (sign in once per account)',
      });
    } else if (provider.id === 'opencode-ultra') {
      if (pCaps.sessionMode && caps.runSession) {
        opts.push({
          target: 'terminal-run',
          label: 'Terminal CLI',
          desc: 'Run isolated OpenCode CLI session in terminal',
        });
      }
    } else if (provider.id === 'agy') {
      const lead = account.active ? 'Open' : 'Switch to this account and open';
      if (launchers.agyExt) {
        opts.push({ target: 'vscode-chat', label: 'VS Code Tab', desc: `${lead} the Antigravity panel in VS Code` });
      }
      if (launchers.agyCli) {
        opts.push({ target: 'terminal-run', label: 'Terminal CLI', desc: `${lead} agy in a terminal` });
      }
      opts.push({
        target: 'desktop-app',
        label: 'Antigravity App',
        desc: launchers.agyApp
          ? `${lead} the Antigravity app`
          : 'Asks you to locate the Antigravity app if not auto-detected',
      });
      if (launchers.agyIde) {
        opts.push({
          target: 'agy-ide',
          label: 'Antigravity IDE',
          desc: 'Open this workspace in the IDE with a separate profile (sign in once per account)',
        });
      }
    }

    return opts;
  }

  function canWarmupAccount(provider, account, caps) {
    if ((provider.id !== 'claude' && provider.id !== 'codex') || !caps.runSession) return false;
    if (account.disabled || needsLogin(account)) return false;
    // On a Mac ccswap runs Codex only as the active account.
    if (provider.id === 'codex' && state.platform === 'darwin' && !account.active) return false;
    const weeklyExhausted = (account.windows || []).some(
      (w) =>
        (w.id === '7d' || w.id === 'weekly' || w.durationS === 604800) &&
        typeof w.pct === 'number' &&
        w.pct >= 100,
    );
    return !weeklyExhausted;
  }

  function isFiveHourWindowIdle(provider, account) {
    const windows = account.windows || [];
    const w5 = windows.find((w) => w.id === '5h' || w.durationS === 18000 || /^5h/i.test(w.label || ''));
    if (!w5) {
      // A weekly-only Codex plan has no 5-hour window to start.
      return provider.id !== 'codex' && windows.length > 0;
    }
    const resetMs = w5.resetsAt ? Date.parse(w5.resetsAt) : NaN;
    if (Number.isFinite(resetMs) && resetMs <= Date.now()) return true;
    // Codex reports an unused window as resetting a full five hours after the reading.
    const readAt = Date.parse(account.usageFetchedAt || account.lastGoodFetchedAt || '');
    if (provider.id === 'codex' && w5.pct === 0 && Math.abs(resetMs - readAt - 18000000) <= 120000) return true;
    const hasFutureReset = Number.isFinite(resetMs);
    const hasCountdown = Boolean(
      w5.countdown &&
        String(w5.countdown).trim().length > 0 &&
        !/^(now|0m|0s)$/i.test(String(w5.countdown).trim()),
    );
    return (w5.pct === 0 || w5.pct === null || w5.pct === undefined) && !hasFutureReset && !hasCountdown;
  }

  /** The Open button and the options menu of one account, shared by the full and the Explorer view. */
  function accountControls(provider, account, caps) {
    const cardKey = `${provider.id}:${account.number}`;
    const isExpanded = expandedCardKey === cardKey;
    const isSessionOpen = openSessionCardKey === cardKey;
    const displayName = account.alias || account.email;
    const busy = Boolean(state.busyAction);
    const pCaps = provider.capabilities || {};
    const sessionOptions = getSessionOptionsFor(provider, account, caps);

    const sessionActions = [];
    const rotationActions = [];
    const accountActions = [];
    let removeAction = null;

    if (!account.active && pCaps.switch && caps.switch) {
      sessionActions.push(
        actionChip(
          'Switch Active',
          'Make this the active default login',
          () =>
            post({
              type: 'switchAccount',
              provider: provider.id,
              accountNumber: account.number,
              label: displayName,
            }),
          { disabled: busy },
        ),
      );
    }
    for (const opt of sessionOptions) {
      sessionActions.push(
        actionChip(
          opt.label,
          opt.desc,
          () => {
            openSessionCardKey = null;
            post({
              type: 'openSession',
              provider: provider.id,
              accountNumber: account.number,
              label: displayName,
              target: opt.target,
            });
          },
          { disabled: busy },
        ),
      );
    }
    // A window that is running cannot be started again; that would only use quota.
    if (canWarmupAccount(provider, account, caps) && (isFiveHourWindowIdle(provider, account) || !account.windows?.length)) {
      sessionActions.push(
        actionChip(
          'Warm up 5h Window',
          'Send a tiny isolated request as this account to start its 5-hour reset clock early (uses a small amount of quota)',
          () =>
            post({
              type: 'warmupAccount',
              provider: provider.id,
              accountNumber: account.number,
              label: displayName,
            }),
          { disabled: busy },
        ),
      );
    }
    if (provider.id === 'claude' && caps.map) {
      sessionActions.push(
        actionChip(
          state.workspaceFolder ? 'Pin Folder' : 'Map Folder',
          'Map a folder so terminal `run` auto-picks this account',
          () => post({ type: 'mapWorkspaceToAccount', accountNumber: account.number, label: displayName }),
          { disabled: busy },
        ),
      );
    }

    if (pCaps.disable && caps.disableEnable) {
      rotationActions.push(
        actionChip(
          account.disabled ? 'Resume Rotation' : 'Pause Rotation',
          account.disabled
            ? 'Include this login in automatic switching again'
            : 'Keep saved login, skip it during auto-switching',
          () =>
            post({
              type: 'toggleDisable',
              provider: provider.id,
              accountNumber: account.number,
              disable: !account.disabled,
              label: displayName,
            }),
          { disabled: busy },
        ),
      );
    }
    if (pCaps.standby && caps.standby) {
      rotationActions.push(
        actionChip(
          account.standby ? 'Make Regular' : 'Move to Standby',
          account.standby
            ? 'Return to normal rotation order'
            : 'Reserve for when all regular accounts are exhausted',
          () =>
            post({
              type: 'toggleStandby',
              provider: provider.id,
              accountNumber: account.number,
              standby: !account.standby,
              label: displayName,
            }),
          { disabled: busy },
        ),
      );
    }
    if (provider.id === 'claude' && caps.threshold) {
      rotationActions.push(
        actionChip(
          'Switch Threshold',
          'Override switch-away % just for this account (40–99.9%)',
          () => post({ type: 'setAccountThreshold', accountNumber: account.number, label: displayName }),
          { disabled: busy },
        ),
      );
    }
    if (provider.id === 'claude' && caps.priority) {
      rotationActions.push(
        actionChip(
          'Priority Tier',
          'Higher tier (0–1000) is picked first with priority strategy',
          () => post({ type: 'setAccountPriority', accountNumber: account.number, label: displayName }),
          { disabled: busy },
        ),
      );
    }

    if (provider.id === 'claude' && caps.alias) {
      accountActions.push(
        actionChip(
          account.alias ? 'Edit Alias' : 'Set Alias',
          'Short nickname shown instead of email (e.g. work, dev)',
          () =>
            post({
              type: 'setAlias',
              accountNumber: account.number,
              currentAlias: account.alias,
              label: displayName,
            }),
          { disabled: busy },
        ),
      );
      if (account.alias) {
        accountActions.push(
          actionChip(
            'Clear Alias',
            'Remove nickname and show email address',
            () => post({ type: 'unsetAlias', accountNumber: account.number, label: displayName }),
            { disabled: busy },
          ),
        );
      }
    }
    if (provider.id === 'claude' && caps.move) {
      accountActions.push(
        actionChip(
          'Change Slot #',
          'Move or swap this account to another slot number',
          () => post({ type: 'moveAccount', accountNumber: account.number, label: displayName }),
          { disabled: busy },
        ),
      );
    }
    if (canRenew(provider, account, caps) && !needsLogin(account)) {
      accountActions.push(
        actionChip(
          'Re-authenticate',
          'Sign in again in your browser and update this saved account',
          () => renewAccount(provider, account),
          { disabled: busy },
        ),
      );
    }
    if (provider.id === 'claude' || provider.id === 'codex' || provider.id === 'agy') {
      accountActions.push(
        actionChip(
          'Save Account to File…',
          'Save this signed-in account to a file so you can load it on another server or PC',
          () =>
            post({
              type: 'exportSessions',
              provider: provider.id,
              accountNumber: account.number,
              label: displayName,
            }),
          { disabled: busy },
        ),
      );
      if (state.platform === 'win32') {
        accountActions.push(
          actionChip(
            'Send Account to WSL…',
            'Move or copy this signed-in account straight into one of your WSL Linux setups',
            () =>
              post({
                type: 'sendToWsl',
                provider: provider.id,
                accountNumber: account.number,
                label: displayName,
              }),
            { disabled: busy },
          ),
        );
      }
    }
    if (caps.remove) {
      removeAction = actionChip(
        'Remove Account',
        'Delete this saved slot from ccswap (asks confirmation)',
        () =>
          post({
            type: 'removeAccount',
            provider: provider.id,
            accountNumber: account.number,
            label: displayName,
          }),
        { danger: true, disabled: busy },
      );
    }

    const actionGroups = [
      sessionActions.length > 0 ? { label: 'Session', items: sessionActions } : null,
      rotationActions.length > 0 ? { label: 'Rotation', items: rotationActions } : null,
      accountActions.length > 0 ? { label: 'Account', items: accountActions } : null,
    ].filter(Boolean);
    const balance = resetBalance(provider, account, caps);
    const hasMenuActions = Boolean(balance) || actionGroups.length > 0 || removeAction !== null;

    const actionMenuNode =
      isExpanded && hasMenuActions
        ? el('div', { class: 'action-menu' }, [
            balance,
            ...actionGroups.map((group) =>
              el('div', { class: 'action-group' }, [
                el('div', { class: 'action-group-label', text: group.label }),
                el('div', { class: 'action-grid' }, group.items),
              ]),
            ),
            removeAction ? el('div', { class: 'action-footer' }, [removeAction]) : null,
          ])
        : null;

    const sessionStripNode =
      isSessionOpen && sessionOptions.length > 0
        ? el('div', { class: 'session-strip' }, [
            el('div', { class: 'action-group-label', text: 'Open a session in' }),
            el(
              'div',
              { class: 'action-grid' },
              sessionOptions.map((opt) =>
                el('button', {
                  class: 'action-chip session-chip',
                  icon: ACTION_ICONS[opt.label] || 'window',
                  text: opt.label,
                  title: opt.desc,
                  disabled: busy,
                  onClick: () => {
                    openSessionCardKey = null;
                    post({
                      type: 'openSession',
                      provider: provider.id,
                      accountNumber: account.number,
                      label: displayName,
                      target: opt.target,
                    });
                  },
                }),
              ),
            ),
          ])
        : null;

    const warmupButton =
      canWarmupAccount(provider, account, caps) && isFiveHourWindowIdle(provider, account)
        ? el('button', {
            class: 'btn compact ghost warmup-btn',
            icon: 'flame',
            text: 'Warm up',
            title: "Start this account's idle 5-hour reset clock with a tiny request (uses a small amount of quota)",
            disabled: busy,
            onClick: () =>
              post({
                type: 'warmupAccount',
                provider: provider.id,
                accountNumber: account.number,
                label: displayName,
              }),
          })
        : null;
    const openButton =
      sessionOptions.length > 0
        ? el('button', {
            class: `btn compact ghost open-btn${isSessionOpen ? ' is-open' : ''}`,
            iconEnd: sessionOptions.length > 1 && (isSessionOpen ? 'up' : 'down'),
            'aria-expanded': sessionOptions.length > 1 ? String(isSessionOpen) : undefined,
            text: 'Open',
            title:
              sessionOptions.length > 1
                ? 'Choose where to open a session (VS Code tab, terminal, desktop app)'
                : sessionOptions[0].desc,
            disabled: busy,
            onClick: () => {
              if (sessionOptions.length === 1) {
                post({
                  type: 'openSession',
                  provider: provider.id,
                  accountNumber: account.number,
                  label: displayName,
                  target: sessionOptions[0].target,
                });
                return;
              }
              expandedCardKey = null;
              openSessionCardKey = isSessionOpen ? null : cardKey;
              render();
            },
          })
        : null;
    const menuButton =
      hasMenuActions
        ? iconButton(isExpanded ? 'close' : 'more', isExpanded ? 'Close the options' : 'Account options', () => {
            openSessionCardKey = null;
            expandedCardKey = isExpanded ? null : cardKey;
            render();
          }, { class: isExpanded ? 'is-open' : '', 'aria-expanded': String(isExpanded) })
        : null;

    return { warmupButton, openButton, menuButton, sessionStrip: sessionStripNode, actionMenu: actionMenuNode };
  }

  function tag(text, tone, tip) {
    return el('span', { class: `badge ${tone}`.trim(), text, tip });
  }

  const STANDBY_TIP = 'Kept in reserve. Auto-Switch uses it only when no other account is ready.';

  function nextTag(provider, account) {
    const item = autoState(provider.id).on ? queueMapFor(provider.id).get(account.number) : null;
    if (!item) return null;
    return item.rank === 1
      ? tag('Next', 'ok', `Auto-Switch moves here when the account in use reaches your limit (${item.reason}).`)
      : tag(`Next ${item.rank}`, 'info', `Number ${item.rank} in line for Auto-Switch (${item.reason}).`);
  }

  /** ccswap's advice: which account to use, and which to leave alone for now. */
  function planTag(account) {
    const plan = account.usePlan;
    const until = formatMoment(plan?.until);
    const ready = until ? ` Ready again ${until}.` : '';
    if (plan?.state === 'use-now') {
      return tag('Use now', 'ok', findWeeklyWindow(account)?.resetsAt
        ? 'The best account to use now. Its weekly limit resets first, so quota you leave unused here is lost soonest.'
        : 'The best account to use now. It has the most left.');
    }
    if (plan?.state === 'blocked') return tag('Blocked', 'danger', `A weekly limit is used up.${ready}`);
    if (plan?.state === 'waiting') {
      const five = (account.windows || []).find((w) => w.id === '5h');
      const why = typeof five?.pct !== 'number' ? 'A limit is reached.'
        : five.pct >= 100 ? 'The 5-hour limit is used up.'
        : `The 5-hour limit is at ${Math.round(five.pct)}%, so it needs a break.`;
      return tag('Waiting', 'warn', `${why}${ready}`);
    }
    return null;
  }

  /** What is unusual about the sign-in or the numbers. */
  function conditionTag(account) {
    if (account.usageStatus === 'pilot_expired') return tag('Expired', 'danger', 'OpenCode Ultra no longer accepts this account.');
    if (account.usageStatus === 'refresh_conflict') return tag('Sign-in conflict', 'warn', 'The saved sign-in is out of step with the one in use. Sign in to this account again.');
    if (account.usageStatus === 'token_expired') return tag('Renewing', 'info', 'The sign-in is being renewed. This usually takes a moment.');
    if (!needsLogin(account) && account.windowsSource === 'lastGood') {
      const at = formatMoment(account.lastGoodFetchedAt);
      return tag('Old reading', 'warn', `The usage could not be checked just now. These numbers are ${at ? `from ${at}` : 'the last known ones'}.`);
    }
    return null;
  }

  function sessionTag(account) {
    const session = account.session?.state;
    if (session === 'live') return tag('Running', 'info', 'A Codex session of this account is open.');
    if (!session || session === 'absent' || session === 'idle') return null;
    return tag('Session unclear', 'warn', 'A Codex session of this account may still be open, or did not end cleanly.');
  }

  function renderAccountCard(provider, account, caps, group) {
    const displayName = account.alias || account.email;
    const busy = Boolean(state.busyAction);
    const pCaps = provider.capabilities || {};

    const dotClass = account.active
      ? 'ok'
      : isAttentionAccount(account)
        ? 'danger'
        : account.standby
          ? 'info'
          : account.windowsSource === 'lastGood'
            ? 'warn'
            : 'ok';

    const microBadges = [];
    const resetChip = resetBalance(provider, account, caps, true);
    if (resetChip) microBadges.push(resetChip);
    microBadges.push(nextTag(provider, account), planTag(account));
    if (account.planLabel) {
      microBadges.push(tag(account.planLabel, account.planExpired ? 'danger' : '', account.planExpired ? 'This subscription has ended.' : 'The subscription of this account.'));
    }
    if (typeof account.threshold === 'number') {
      microBadges.push(tag(`Limit ${account.threshold}%`, '', `Auto-Switch leaves this account at ${account.threshold}% instead of your general limit.`));
    }
    if (account.disabled) microBadges.push(tag('Paused', 'danger', 'Auto-Switch skips this account. Choose Resume Rotation in its options to include it.'));
    microBadges.push(conditionTag(account), sessionTag(account));
    if (account.spend && account.spend.used !== null && account.spend.used !== undefined) {
      const { used, limit, limitReached } = account.spend;
      const unit = account.spend.currency || '$';
      microBadges.push(tag(`${unit}${used}${limit ? `/${limit}` : ''}`, limitReached ? 'danger' : '',
        `Paid extra usage on top of the plan: ${unit}${used}${limit ? ` of ${unit}${limit}` : ''}.${limitReached ? ' The spending limit is reached.' : ''}`));
    }

    const subParts = [];
    if (account.alias) subParts.push(account.email);
    const organization = organizationLabel(account);
    if (organization) subParts.push(organization);
    if (account.planType && !account.planLabel) subParts.push(account.planType);
    if (account.usageError) subParts.push(`err: ${account.usageError}`);

    const windowNodes =
      account.windows && account.windows.length > 0
        ? el(
            'div',
            { class: 'window-grid' },
            account.windows.map((w) => renderCompactWindow(w, provider.id)),
          )
        : el('div', {
            class: 'account-sub',
            text: noUsageText(provider, account),
          });

    const controls = accountControls(provider, account, caps);

    return el(
      'div',
      {
        class: `card${account.active ? ' active-card' : ''}${account.disabled ? ' disabled-card' : ''}`,
        'data-account': account.number,
      },
      [
        el('div', { class: 'card-top' }, [
          el('div', { class: 'card-identity', title: `${account.email}${organization ? ` · ${organization}` : ''}` }, [
            accountGrip(provider, account, group, displayName),
            el('span', { class: `status-dot ${dotClass}` }),
            el('span', { class: 'slot-num', text: account.number, title: `Account #${account.number}` }),
            el('span', { class: 'account-name', text: displayName }),
          ]),
          el('div', { class: 'card-top-actions' }, [
            controls.openButton,
            account.active
              ? tag('Active', 'active', 'The account that this computer uses now.')
              : pCaps.switch && caps.switch
                ? el('button', {
                    class: 'btn tonal compact',
                    text: 'Use',
                    title: `Switch to #${account.number} (${displayName})`,
                    disabled: busy,
                    onClick: () =>
                      post({
                        type: 'switchAccount',
                        provider: provider.id,
                        accountNumber: account.number,
                        label: displayName,
                      }),
                  })
                : null,
            controls.menuButton,
          ]),
        ]),
        subParts.length > 0 || microBadges.some(Boolean) || controls.warmupButton
          ? el('div', { class: 'badge-row' }, [
              ...microBadges,
              subParts.length > 0
                ? el('span', { class: 'account-sub', text: subParts.join(' · ') })
                : null,
              controls.warmupButton,
            ])
          : null,
        loginWarning(provider, account, caps),
        windowNodes,
        usageStamp(account),
        controls.sessionStrip,
        controls.actionMenu,
      ],
    );
  }

  function parseCountdownMs(text) {
    if (!text || typeof text !== 'string') return null;
    const raw = text.trim().toLowerCase();
    if (!raw) return null;
    if (raw === 'now' || raw === 'reset' || raw === 'soon') return 0;
    let totalMs = 0;
    let matched = false;
    const pattern = /(\d+)\s*(d|h|m|s)\b/g;
    let m;
    while ((m = pattern.exec(raw)) !== null) {
      matched = true;
      const val = Number(m[1]);
      const unit = m[2];
      if (unit === 'd') totalMs += val * 86400000;
      else if (unit === 'h') totalMs += val * 3600000;
      else if (unit === 'm') totalMs += val * 60000;
      else if (unit === 's') totalMs += val * 1000;
    }
    return matched ? totalMs : null;
  }

  function findWeeklyWindow(account) {
    const wins = account?.windows || [];
    for (const win of wins) {
      const id = String(win.id || '');
      const label = String(win.label || '');
      if (/7d|week|weekly/i.test(id) || /7d|week|weekly/i.test(label)) {
        return win;
      }
      if (typeof win.durationS === 'number' && win.durationS >= 5 * 86400) {
        return win;
      }
    }
    return null;
  }

  function formatInDuration(ms) {
    if (ms < 60000) return 'now';
    const mins = Math.floor(ms / 60000);
    if (mins < 60) return `in ${mins}m`;
    const hrs = Math.floor(mins / 60);
    const remMins = mins % 60;
    if (hrs < 24) return remMins > 0 ? `in ${hrs}h ${remMins}m` : `in ${hrs}h`;
    const days = Math.floor(hrs / 24);
    const remHrs = hrs % 24;
    return remHrs > 0 ? `in ${days}d ${remHrs}h` : `in ${days}d`;
  }

  function buildResetTimelineSvg(fraction, level, isActive) {
    const svgNS = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(svgNS, 'svg');
    svg.setAttribute('class', 'rt-track-svg');
    svg.setAttribute('height', '20');

    const axis = document.createElementNS(svgNS, 'line');
    axis.setAttribute('x1', '0%');
    axis.setAttribute('y1', '10');
    axis.setAttribute('x2', '100%');
    axis.setAttribute('y2', '10');
    axis.setAttribute('class', 'rt-axis');
    svg.appendChild(axis);

    for (let i = 0; i <= 7; i += 1) {
      const xPct = `${((i * 100) / 7).toFixed(3)}%`;
      const tick = document.createElementNS(svgNS, 'line');
      tick.setAttribute('x1', xPct);
      tick.setAttribute('y1', '5.5');
      tick.setAttribute('x2', xPct);
      tick.setAttribute('y2', '14.5');
      tick.setAttribute('class', 'rt-tick');
      svg.appendChild(tick);
    }

    const clamped = Math.max(0, Math.min(1, fraction));
    const cxPct = `${(clamped * 100).toFixed(3)}%`;

    if (isActive) {
      const ring = document.createElementNS(svgNS, 'circle');
      ring.setAttribute('cx', cxPct);
      ring.setAttribute('cy', '10');
      ring.setAttribute('r', '6.2');
      ring.setAttribute('class', 'rt-active-ring');
      svg.appendChild(ring);

      const dot = document.createElementNS(svgNS, 'circle');
      dot.setAttribute('cx', cxPct);
      dot.setAttribute('cy', '10');
      dot.setAttribute('r', '3');
      dot.setAttribute('class', `rt-dot ${level}`);
      svg.appendChild(dot);
    } else {
      const halo = document.createElementNS(svgNS, 'circle');
      halo.setAttribute('cx', cxPct);
      halo.setAttribute('cy', '10');
      halo.setAttribute('r', '4.4');
      halo.setAttribute('class', 'rt-dot-halo');
      svg.appendChild(halo);

      const dot = document.createElementNS(svgNS, 'circle');
      dot.setAttribute('cx', cxPct);
      dot.setAttribute('cy', '10');
      dot.setAttribute('r', '3.1');
      dot.setAttribute('class', `rt-dot ${level}`);
      svg.appendChild(dot);
    }

    return svg;
  }

  function renderResetTimeline(provider, caps) {
    const accounts = provider?.accounts || [];
    const nowMs = Date.now();
    const maxWindowMs = 7.5 * 86400 * 1000;
    const sevenDaysMs = 7 * 86400 * 1000;
    const entries = [];

    for (const account of accounts) {
      const win = findWeeklyWindow(account);
      if (!win) continue;
      let remainingMs = null;
      if (win.resetsAt) {
        const parsed = Date.parse(win.resetsAt);
        if (!Number.isNaN(parsed)) {
          remainingMs = Math.max(0, parsed - nowMs);
        }
      }
      if (remainingMs === null && win.countdown) {
        remainingMs = parseCountdownMs(win.countdown);
      }
      if (remainingMs === null || remainingMs > maxWindowMs) continue;

      const remainingPct =
        typeof win.pct === 'number' ? Math.round(Math.max(0, Math.min(100, 100 - win.pct))) : null;
      const level =
        remainingPct === 0
          ? 'danger'
          : remainingPct !== null && remainingPct <= 15
            ? 'warn'
            : 'ok';
      const fraction = Math.max(0, Math.min(1, remainingMs / sevenDaysMs));
      const label = account.alias || account.email;
      const inText = formatInDuration(remainingMs);
      const clock = formatResetClock(win);
      entries.push({
        account,
        remainingMs,
        remainingPct,
        pctText: quotaReading(win.pct, provider.id).label,
        level,
        fraction,
        label,
        inText,
        clock,
      });
    }

    if (entries.length === 0) return null;
    entries.sort((a, b) => a.remainingMs - b.remainingMs);

    const canSwitch = Boolean(provider.capabilities?.switch && caps.switch);
    const busy = Boolean(state.busyAction);

    const title = el('div', { class: 'rt-title', text: 'Resets in the next 7 days' });

    const axisRow = el('div', { class: 'rt-axis-row' }, [
      el('span', { class: 'rt-axis-spacer' }),
      el('div', { class: 'rt-axis-labels' }, [
        el('span', { text: 'now' }),
        el('span', { text: '+7 days' }),
      ]),
      el('span', { class: 'rt-axis-spacer' }),
      el('span', { class: 'rt-axis-spacer' }),
    ]);

    const rows = entries.map((entry) => {
      const { account, remainingPct, level, fraction, label, inText, clock } = entry;
      const isActive = Boolean(account.active);
      const pctText = entry.pctText;
      const tooltipParts = [`#${account.number} ${label}`, pctText, `resets ${inText}`];
      if (clock) tooltipParts.push(`(${clock})`);
      if (!isActive && canSwitch) tooltipParts.push('Click to switch');

      const clickable = !isActive && canSwitch && !busy;
      return el(
        'div',
        {
          class: `rt-row${isActive ? ' is-active' : ''}${clickable ? ' is-clickable' : ''}`,
          role: clickable ? 'button' : undefined,
          tabindex: clickable ? '0' : undefined,
          title: tooltipParts.join(' · '),
          onClick: clickable
            ? () =>
                post({
                  type: 'switchAccount',
                  provider: provider.id,
                  accountNumber: account.number,
                  label,
                })
            : undefined,
          onKeydown: clickable
            ? (e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  post({
                    type: 'switchAccount',
                    provider: provider.id,
                    accountNumber: account.number,
                    label,
                  });
                }
              }
            : undefined,
        },
        [
          el('span', { class: 'rt-time', text: inText }),
          el('div', { class: 'rt-track' }, [buildResetTimelineSvg(fraction, level, isActive)]),
          el('div', { class: 'rt-account' }, [
            el('span', { class: 'rt-slot', text: String(account.number) }),
            el('span', { class: 'rt-name', text: label }),
          ]),
          el('span', {
            class: `rt-pct${remainingPct === 0 ? ' exhausted' : ''}`,
            text: pctText,
          }),
        ],
      );
    });

    return el('div', { class: 'reset-timeline-card' }, [
      title,
      el('div', { class: 'rt-grid' }, [axisRow, ...rows]),
    ]);
  }

  /** The overview only helps when there is more than one tool to compare. */
  function homeProviders() {
    return (state.snapshot?.providers || []).filter((p) => p.accounts.length > 0);
  }

  function isHome() {
    return Boolean(state.homeOpen) && homeProviders().length > 1;
  }

  function homePill() {
    if (homeProviders().length < 2) return null;
    return el('button', {
      class: `provider-pill${isHome() ? ' active' : ''}`,
      text: 'All',
      title: 'Every tool at a glance',
      onClick: () => post({ type: 'showHome' }),
    });
  }

  /** The limit that will stop this account first. Per-model Claude limits do not stop it. */
  function tightestWindow(account) {
    const windows = (account.windows || []).filter((w) => typeof w.pct === 'number');
    const shared = windows.filter((w) => !w.scope?.model);
    return (shared.length ? shared : windows).reduce((top, w) => (!top || w.pct > top.pct ? w : top), null);
  }

  function noUsageText(provider, account) {
    if (account.error) return account.error;
    if (account.usageStatus !== 'unavailable') return `No quota data (${account.usageStatus}).`;
    return provider.id === 'agy' && state.checkingUsage ? 'Checking usage…' : 'Usage not available yet.';
  }

  /** At most one thing to do per tool, the most urgent first. */
  function homeAction(provider, caps) {
    const active = provider.accounts.find((a) => a.active);
    if (!active) return { text: 'No account in use', button: 'Choose', run: () => post({ type: 'selectProvider', providerId: provider.id }) };
    if (needsLogin(active)) {
      return canRenew(provider, active, caps)
        ? { text: 'Sign-in required', button: 'Re-authenticate', run: () => renewAccount(provider, active) }
        : { text: 'Sign-in required', button: 'Open', run: () => post({ type: 'selectProvider', providerId: provider.id }) };
    }
    const stale = (state.ideReload || []).find((p) => p.provider === provider.id && !p.dismissed && !p.following);
    if (stale) {
      return {
        text: 'The tab in this window is on another account',
        button: 'Open New Window',
        title: `Use ${stale.activeLabel} in a second window. Everything here keeps running.`,
        run: () => post({ type: 'openNewWindow', provider: provider.id }),
      };
    }
    const autoOn = autoState(provider.id).on;
    if ((tightestWindow(active)?.pct ?? 0) >= 90 && !autoOn && provider.capabilities?.switch && caps.switch) {
      const next = provider.accounts
        .filter((a) => !a.active && !isAttentionAccount(a) && (tightestWindow(a)?.pct ?? 100) < 80)
        .sort((a, b) => Number(a.standby) - Number(b.standby) || tightestWindow(a).pct - tightestWindow(b).pct)[0];
      if (next) {
        const name = next.alias || next.email;
        return {
          text: 'Almost out',
          button: `Switch to #${next.number}`,
          title: `Switch to ${name}`,
          run: () => post({ type: 'switchAccount', provider: provider.id, accountNumber: next.number, label: name }),
        };
      }
    }
    return null;
  }

  /** The limits that count for everything, such as 5h and 7d. Per-model ones are on the tool's own page. */
  function mainWindows(account) {
    const windows = account.windows || [];
    const shared = windows.filter((w) => !w.scope?.model);
    return (shared.length ? shared : windows).slice(0, 2);
  }

  /** Another account of a tool, in one line: how full it is, and a button to use it. */
  function homeAccount(provider, account, caps) {
    const name = account.alias || account.email;
    const win = tightestWindow(account);
    const full = win && win.pct >= 100;
    const signIn = needsLogin(account);
    const back = full ? formatReset(win) : '';
    return el('div', { class: `home-other${account.disabled ? ' muted' : ''}` }, [
      el('span', { class: 'slot-num', text: account.number, title: `Account #${account.number}` }),
      el('span', { class: 'home-name', text: name, title: account.email }),
      nextTag(provider, account)?.textContent === 'Next' ? nextTag(provider, account) : null,
      el('span', { class: `home-state${full || signIn ? ' out' : ''}`, tip: win && !signIn ? windowTooltip(win, provider.id) : undefined,
        text: signIn ? 'Sign-in required' : full ? (back ? `back in ${back}` : 'used up') : win ? quotaReading(win.pct, provider.id).label : '' }),
      signIn
        ? canRenew(provider, account, caps)
          ? el('button', { class: 'btn tonal compact', text: 'Sign in', disabled: Boolean(state.busyAction), onClick: () => renewAccount(provider, account) })
          : null
        : provider.capabilities?.switch && caps.switch
          ? el('button', {
              class: `btn compact ${full || account.disabled ? 'ghost' : 'tonal'}`,
              text: 'Use',
              title: `Switch ${provider.label} to ${name}`,
              disabled: Boolean(state.busyAction),
              onClick: () => post({ type: 'switchAccount', provider: provider.id, accountNumber: account.number, label: name }),
            })
          : null,
    ]);
  }

  function renderHome(caps) {
    const rows = homeProviders().map((provider) => ({ provider, action: homeAction(provider, caps) }));
    const todo = rows.filter((r) => r.action);
    const accounts = rows.flatMap(({ provider }) => provider.accounts);
    const ready = accounts.filter((a) => !isAttentionAccount(a) && (tightestWindow(a)?.pct ?? 0) < 100).length;
    return el('div', { class: 'home' }, [
      el('div', { class: `home-status${todo.length ? ' attention' : ''}`, role: 'status', icon: todo.length ? 'alert' : 'check' }, [
        todo.length === 0 ? 'Nothing to do' : todo.length === 1 ? `${todo[0].provider.label} needs you` : `${todo.length} tools need you`,
        el('span', { class: 'home-count', text: `${ready} of ${accounts.length} accounts ready` }),
      ]),
      ...rows.map(({ provider, action }) => {
        const active = provider.accounts.find((a) => a.active);
        const queue = queueMapFor(provider.id);
        // The next one first, those that cannot be used last.
        const order = (a) => queue.get(a.number)?.rank ?? (needsLogin(a) || a.disabled ? 900 : 500) + (tightestWindow(a)?.pct ?? 0) / 10;
        const others = provider.accounts.filter((a) => !a.active).sort((a, b) => order(a) - order(b));
        const shown = others.slice(0, others.length === 4 ? 4 : 3);
        const open = () => post({ type: 'selectProvider', providerId: provider.id });
        return el('section', { class: `home-row${action ? ' attention' : ''}` }, [
          el('div', { class: 'home-head' }, [
            el('button', { class: 'home-open', iconEnd: 'right', title: `Show all ${provider.label} accounts`, onClick: open }, [el('strong', { text: provider.label })]),
            canAutoSwitch(provider)
              ? el('label', { class: 'home-auto', tip: `Auto-Switch for ${provider.label}: ${autoStatus(provider)}` }, ['Auto', autoToggle(provider)])
              : null,
          ]),
          active
            ? el('div', { class: 'home-active' }, [
                el('div', { class: 'home-other' }, [
                  el('span', { class: 'slot-num', text: active.number, title: `Account #${active.number}` }),
                  el('span', { class: 'home-name', text: active.alias || active.email, title: active.email }),
                  conditionTag(active),
                  tag('Active', 'active', 'The account that this computer uses now.'),
                ]),
                mainWindows(active).length > 0
                  ? el('div', { class: 'window-grid' }, mainWindows(active).map((w) => renderCompactWindow(w, provider.id)))
                  : el('div', { class: 'account-sub', text: noUsageText(provider, active) }),
              ])
            : null,
          action
            ? el('div', { class: 'home-action' }, [
                el('span', { text: action.text }),
                el('button', {
                  class: 'btn primary compact',
                  text: action.button,
                  title: action.title || action.button,
                  disabled: Boolean(state.busyAction),
                  onClick: action.run,
                }),
              ])
            : null,
          shown.length > 0
            ? el('div', { class: 'home-others' }, [
                ...shown.map((account) => homeAccount(provider, account, caps)),
                others.length > shown.length ? el('button', { class: 'link', iconEnd: 'right', text: `${others.length - shown.length} more`, onClick: open }) : null,
              ])
            : null,
        ]);
      }),
    ]);
  }

  function renderAccountsTab() {
    if (state.binaryMissing) return renderBinaryMissing();
    const snapshot = state.snapshot;
    if (!snapshot) {
      return el('div', {
        class: 'empty-state',
        text: state.loading ? 'Loading accounts...' : 'No account data yet.',
      });
    }

    const caps = state.compatibility?.capabilities || {};
    const providers = snapshot.providers || [];
    const current = providers.find((p) => p.id === state.selectedProvider) || providers[0];
    if (!current) {
      const first = getAddableProviders(snapshot, caps)[0];
      return el('div', { class: 'account-list' }, [
        first ? renderAddAccountDrawer(first, caps, snapshot) : null,
        el('div', { class: 'empty-state' }, [
          el('div', { text: first ? 'Choose + Add to save an account.' : 'No enabled providers available. Check Settings or switch the tool in System.' }),
          el('button', {
            class: 'btn compact',
            icon: 'load',
            text: 'Load Accounts from File',
            disabled: Boolean(state.busyAction),
            onClick: () => post({ type: 'importSessions' }),
          }),
        ]),
      ]);
    }

    const home = isHome();
    const tips = !home && current.id === 'claude' ? claudePreferences(true) : null;
    const providerBar =
      providers.length > 1 || tips
        ? el(
            'div',
            { class: 'providers' },
            [homePill(), ...providers.map((p) =>
              el('button', {
                class: `provider-pill${!home && p.id === current.id ? ' active' : ''}${p.error ? ' has-error' : ''}`,
                text: p.label,
                title: p.capabilities?.restartAfterSwitch
                  ? `${p.label} (restart CLI/IDE session after switch)`
                  : p.label,
                onClick: () => {
                  expandedCardKey = null;
                  post({ type: 'selectProvider', providerId: p.id });
                },
              }, [el('span', { class: 'pill-count', text: p.accounts.length })]),
            )],
          )
        : null;

    if (tips) {
      const toggle = el('button', {
        class: 'provider-pill tips-toggle', title: 'Recommended Claude settings',
        'aria-expanded': String(tipsOpen), 'aria-controls': tips.id,
        onClick: () => {
          tipsOpen = !tipsOpen;
          tips.hidden = !tipsOpen;
          toggle.setAttribute('aria-expanded', String(tipsOpen));
        },
      }, ['Tips', el('span', { text: String(tips.childElementCount - 1) })]);
      providerBar.append(toggle);
    }

    if (home) {
      return el('div', { class: 'account-list' }, [renderAddAccountDrawer(current, caps, snapshot), providerBar, renderHome(caps)]);
    }

    const liveCount =
      (state.trackedInstances || []).filter((item) => providerEnabled(item.provider)).length +
      (state.desktopWindows || []).filter((w) => w.open).length +
      (snapshot.providers || []).reduce(
        (sum, p) =>
          sum +
          (p.accounts || []).filter((a) => a.session?.state === 'live' || a.liveSession).length,
        0,
      );

    const withResets = ['claude', 'codex'].includes(current.id)
      ? current.accounts.filter(account => resetStatus(account).usable) : [];
    if (!withResets.length || resetFilterProvider !== current.id) resetFilterProvider = null;
    const filtering = resetFilterProvider === current.id;
    const filterBar = el('div', { class: 'toolbar' }, [
      el('div', { class: 'toolbar-group' }, [
        quotaSelector(),
        withResets.length > 0 && el('button', {
          class: 'badge ok reset-filter', iconEnd: filtering && 'close', text: filtering ? 'Show all' : 'Resets · ' + withResets.length,
          'aria-pressed': String(filtering),
          tip: filtering ? 'Show all accounts.' : 'Accounts that can empty a full limit at once with a free reset. Click to show only those.',
          onClick: () => {
            resetFilterProvider = filtering ? null : current.id;
            render();
            root.querySelector('.reset-filter')?.focus({ preventScroll: true });
          },
        }),
        liveCount > 0
          ? el('button', {
              class: 'badge ok',
              text: `${liveCount} running`,
              tip: 'Open sessions and windows. Click to see them on the Auto page.',
              onClick: () => post({ type: 'selectTab', tab: 'auto' }),
            })
          : null,
      ]),
      el(
        'select',
        {
          class: 'select',
          title: 'Sort order',
          onChange: (e) => post({ type: 'setSortOrder', sortOrder: e.target.value }),
        },
        [
          el('option', { value: 'default', text: 'Slot order', selected: state.sortOrder === 'default' }),
          caps.usableFirstFlag
            ? el('option', {
                value: 'usable-first',
                text: 'Usable first',
                selected: state.sortOrder === 'usable-first',
              })
            : null,
          caps.sortFlag
            ? el('option', { value: 'reset', text: 'Soonest reset', selected: state.sortOrder === 'reset' })
            : null,
          el('option', { value: 'custom', text: 'My order', selected: state.sortOrder === 'custom' }),
        ],
      ),
    ]);

    const groups = groupAccounts(filtering ? withResets : current.accounts);

    return el('div', { class: 'account-list' }, [
      renderAddAccountDrawer(current, caps, snapshot),
      providerBar,
      renderAutoSwitchBar(current, caps),
      tips,
      unsafeCliBanner(current),
      reloadBanner(current),
      current.error
        ? el('div', { class: 'banner warning' }, [
            el('span', { text: `${current.label}: ${current.error}` }),
          ])
        : null,
      filterBar,
      current.accounts.length === 0
        ? el('div', { class: 'empty-state' }, [
            el('div', { text: `No saved accounts for ${current.label}.` }),
            el('div', { class: 'toolbar-group' }, [
              el('button', {
                class: 'btn primary compact',
                text: `+ Add ${current.label} Account`,
                onClick: () => {
                  addProviderId = current.id;
                  addDrawerOpen = true;
                  render();
                },
              }),
              el('button', {
                class: 'btn compact',
                icon: 'load',
            text: 'Load Accounts from File',
                disabled: Boolean(state.busyAction),
                onClick: () => post({ type: 'importSessions' }),
              }),
            ]),
          ])
        : el(
            'div',
            { class: 'account-list groups-container' },
            groups.map((group, idx) => {
              const gKey = `${current.id}:${group.id}${filtering ? ':resets' : ''}`;
              const isCollapsed = collapsedGroups.has(gKey);
              const canReorder = groups.length > 1;
              const toggleCollapse = () => {
                if (isCollapsed) collapsedGroups.delete(gKey);
                else collapsedGroups.add(gKey);
                render();
              };
              const headerEl = el(
                'div',
                {
                  class: `group-header${canReorder ? ' is-draggable' : ''}`,
                  role: 'button',
                  tabindex: '0',
                  'aria-expanded': String(!isCollapsed),
                  tip: `${group.hint} Click to ${isCollapsed ? 'open' : 'close'} the group${canReorder ? ', drag to move it' : ''}.`,
                  onClick: () => {
                    if (suppressNextGroupClick) {
                      suppressNextGroupClick = false;
                      return;
                    }
                    toggleCollapse();
                  },
                  onKeydown: (e) => {
                    if (e.target !== headerEl) return;
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      toggleCollapse();
                    }
                  },
                },
                [
                  el('span', { class: 'group-header-left' }, [
                    canReorder
                      ? el('span', {
                          class: 'group-drag-grip',
                          'aria-hidden': 'true',
                          icon: 'grip',
                          
                        })
                      : null,
                    icon(isCollapsed ? 'right' : 'down'),
                    el('span', { text: group.label }),
                  ]),
                  el('span', { class: 'group-header-right' }, [
                    canReorder
                      ? el('button', {
                          type: 'button',
                          class: 'group-move-btn',
                          icon: 'up',
                          title: `Move "${group.label}" group up`,
                          'aria-label': `Move ${group.label} group up`,
                          disabled: idx === 0,
                          onClick: (e) => {
                            e.stopPropagation();
                            if (idx > 0) commitGroupReorder(group.id, groups[idx - 1].id, 'before');
                          },
                        })
                      : null,
                    canReorder
                      ? el('button', {
                          type: 'button',
                          class: 'group-move-btn',
                          icon: 'down',
                          title: `Move "${group.label}" group down`,
                          'aria-label': `Move ${group.label} group down`,
                          disabled: idx === groups.length - 1,
                          onClick: (e) => {
                            e.stopPropagation();
                            if (idx < groups.length - 1) commitGroupReorder(group.id, groups[idx + 1].id, 'after');
                          },
                        })
                      : null,
                    el('span', { class: 'group-count', text: String(group.items.length) }),
                  ]),
                ],
              );
              const blockEl = el('div', { class: 'group-block', 'data-group-id': group.id }, [
                headerEl,
                !isCollapsed
                  ? el(
                      'div',
                      { class: 'account-list' },
                      group.items.map((acc) => renderAccountCard(current, acc, caps, filtering ? [] : group.items)),
                    )
                  : null,
              ]);
              if (canReorder) {
                attachGroupDrag(headerEl, blockEl, group.id);
              }
              return blockEl;
            }),
          ),
      !filtering && renderResetTimeline(current, caps),
    ]);
  }

  function renderSparkline(points) {
    const svgNS = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(svgNS, 'svg');
    svg.setAttribute('viewBox', '0 0 120 26');
    svg.setAttribute('class', 'sparkline');
    if (!points || points.length < 2) {
      return svg;
    }
    const coords = points.map((p, idx) => {
      const x = (idx / (points.length - 1)) * 116 + 2;
      const y = 24 - (Math.max(0, Math.min(100, p.pct)) / 100) * 22;
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    });
    const polyline = document.createElementNS(svgNS, 'polyline');
    polyline.setAttribute('fill', 'none');
    polyline.setAttribute('stroke', 'currentColor');
    polyline.setAttribute('stroke-width', '1.8');
    polyline.setAttribute('points', coords.join(' '));
    svg.appendChild(polyline);
    return svg;
  }

  /** Claude Code can report its own limits, which are newer than any check SwapDeck may make. */
  function renderLiveLimits() {
    const live = state.liveLimits;
    if (!live || !providerEnabled('claude')) return null;
    const age = live.lastAt ? Date.now() - Date.parse(live.lastAt) : null;
    const heard = age === null ? 'Waiting for the next reply.' : `Last reply ${age < 60_000 ? 'just now' : `${Math.round(age / 60_000)} min ago`}.`;
    return el('div', { class: 'setting-row' }, [
      el('div', { class: 'setting-line' }, [
        el('label', { for: 'setting-live-limits', text: 'Live limits for Claude Code' }),
        el('button', {
          class: 'switch',
          id: 'setting-live-limits',
          role: 'switch',
          'aria-checked': String(live.on),
          onClick: () => post({ type: 'setLiveLimits', on: !live.on }),
        }),
      ]),
      el('div', {
        class: 'setting-hint',
        text: live.on
          ? `Claude Code reports your usage after every reply. ${heard} Chats that were open before you turned this on join after you reload VS Code.`
          : 'Usage is checked every few minutes, and several chats at once can hit the limit in between. With this on, Claude Code reports it after every reply. It adds a small add-on to Claude Code that saves only the percentages, on this computer.',
      }),
    ]);
  }

  function renderAutoTab() {
    if (state.binaryMissing) return renderBinaryMissing();
    const caps = state.compatibility?.capabilities || {};
    const auto = state.lastAutoResult;
    const history = state.history && {
      ...state.history,
      projections: state.history.projections.filter((item) => providerEnabled(item.provider)),
    };
    const tokenStats = state.tokenStats;
    const busy = Boolean(state.busyAction);
    const providers = (state.snapshot?.providers || []).filter((p) => p.accounts.length > 0);
    const switching = providers.filter(canAutoSwitch);
    const provider = switching.some((p) => p.id === checkProviderId) ? checkProviderId
      : switching.some((p) => p.id === state.selectedProvider) ? state.selectedProvider : switching[0]?.id || 'claude';
    const canAuto = switching.length > 0;
    const limit = configValueOf('autoswitch.threshold')?.displayValue;

    // 1. One switch per tool
    const liveCard = el('div', { class: 'card' }, [
      el('span', { class: 'account-name', text: 'Auto-Switch' }),
      el('div', {
        class: 'account-sub wrap',
        text: `When the account in use reaches ${/^\d/.test(limit || '') ? `${Number(limit)}% of a limit` : 'your limit'}, SwapDeck moves to the next one by itself. Turn it on for each tool you want.`,
      }),
      ...(providers.length > 0
        ? providers.map((p) => {
            const { on, elsewhere } = autoState(p.id);
            return el('div', { class: `auto-row${on ? ' is-on' : ''}` }, [
              el('div', { class: 'autoswitch-meta' }, [
                el('span', { class: 'account-name', text: p.label }),
                el('span', { class: 'account-sub wrap', text: autoStatus(p) }),
                elsewhere ? el('span', { class: 'account-sub wrap', text: autoWhere(elsewhere) }) : null,
              ]),
              canAutoSwitch(p) ? autoToggle(p) : null,
            ]);
          })
        : [el('div', { class: 'account-sub wrap', text: 'Add an account first.' })]),
    ]);

    // 1b. Who comes next, for each tool that switches by itself
    const queues = switching.filter((p) => autoState(p.id).on).map((p) => ({ label: p.label, ...queueOf(p.id) })).filter((q) => q.items);
    const queueCard = queues.length === 0 ? null : el('div', { class: 'card' }, [
      el('div', { class: 'toolbar' }, [
        el('span', { class: 'account-name', text: 'Next accounts' }),
        el('span', { class: 'account-sub', text: STRATEGY_LABELS[queues[0].strategy] || queues[0].strategy }),
      ]),
      ...queues.flatMap((queue) => [
        queues.length > 1 ? el('div', { class: 'queue-tool', text: queue.label }) : null,
        ...(queue.items.length > 0
          ? queue.items.map((item) =>
              el('div', { class: 'kv-row' }, [
                el('div', { class: 'queue-left' }, [
                  el('span', { class: `queue-rank${item.rank === 1 ? ' is-next' : ''}`, text: item.rank }),
                  el('span', { class: 'account-name', text: item.label }),
                  item.standby ? tag('Standby', 'info', STANDBY_TIP) : null,
                ]),
                el('span', { class: 'kv-val', text: item.reason }),
              ]),
            )
          : [el('div', { class: 'account-sub wrap', text: 'No other account is ready.' })]),
      ]),
      el('div', { class: 'account-sub wrap', text: 'Tried from top to bottom. Standby accounts are a last resort.' }),
    ]);

    // 2. Editable Auto-Switch Rules
    const thresholdEntry = configValueOf('autoswitch.threshold');
    const weeklyEntry = configValueOf('autoswitch.weeklyThreshold') || configValueOf('autoswitch.threshold7d');
    const strategyEntry = configValueOf('autoswitch.strategy');
    const intervalEntry = configValueOf('autoswitch.intervalSeconds');
    const cooldownEntry = configValueOf('autoswitch.cooldownSeconds');
    const modelEntry = configValueOf('autoswitch.model');
    const apiKeyEntry = configValueOf('autoswitch.includeApiKeyAccounts');

    const rulesRows = [thresholdEntry, weeklyEntry, strategyEntry, intervalEntry, cooldownEntry, modelEntry, apiKeyEntry]
      .filter(Boolean).map(renderSettingRow);
    const rulesCard = caps.config
      ? el('div', { class: 'card' }, [
          el('div', { class: 'toolbar' }, [
            el('div', { class: 'autoswitch-meta' }, [
              el('span', { class: 'account-name', text: 'Rules' }),
              switching.length > 1 ? el('span', { class: 'account-sub', text: `For ${switching.map((p) => p.label).join(' and ')}` }) : null,
            ]),
            el('button', {
              class: 'btn compact ghost',
              text: state.config ? 'Reload' : 'Load Rules',
              disabled: busy,
              onClick: () => post({ type: 'loadConfig' }),
            }),
          ]),
          renderLiveLimits(),
          ...(rulesRows.length > 0
            ? rulesRows
            : [
                el('div', {
                  class: 'account-sub wrap',
                  text: state.config ? 'No autoswitch.* keys reported by this CLI.' : 'Click Load Rules to view and edit thresholds.',
                }),
              ]),
          caps.map && state.workspaceFolder
            ? el('div', { class: 'toolbar-group' }, [
                el('button', {
                  class: 'btn compact ghost',
                  text: 'Unpin Workspace Folder',
                  disabled: busy,
                  onClick: () => post({ type: 'unmapWorkspace' }),
                }),
              ])
            : null,
        ])
      : null;

    // 3. Plain-English One-Time Check (replaces cryptic Dry Run / Run Once)
    const outcomeSummary = auto ? formatAutoOutcome(auto) : null;
    const checkCard = el('div', { class: 'card' }, [
      el('div', { class: 'toolbar' }, [
        el('span', { class: 'account-name', text: 'Check now' }),
        switching.length > 1
          ? el('select', { class: 'select', 'aria-label': 'Tool to check', onChange: (e) => { checkProviderId = e.target.value; } },
              switching.map((p) => el('option', { value: p.id, text: p.label, selected: p.id === provider })))
          : null,
      ]),
      el(
        'button',
        {
          class: 'option-card',
          disabled: busy || !canAuto,
          icon: 'eye',
          onClick: () => post({ type: 'runAutoOnce', provider: checkProviderId || provider, dryRun: true }),
        },
        [
          el('span', { class: 'option-title', text: 'Preview' }),
          el('span', {
            class: 'option-desc',
            text: 'See what Auto-Switch would do right now. Nothing changes.',
          }),
        ],
      ),
      el(
        'button',
        {
          class: 'option-card',
          disabled: busy || !canAuto,
          icon: 'swap',
          onClick: () => post({ type: 'runAutoOnce', provider: checkProviderId || provider, dryRun: false }),
        },
        [
          el('span', { class: 'option-title', text: 'Check and switch' }),
          el('span', {
            class: 'option-desc',
            text: 'Check once, and switch only if the account in use is past its limit.',
          }),
        ],
      ),
      auto && outcomeSummary
        ? el('div', { class: `banner ${outcomeSummary.cls === 'ok' ? 'success' : outcomeSummary.cls === 'warn' ? 'warning' : outcomeSummary.cls === 'danger' ? 'error' : 'info'}` }, [
            el('div', {}, [
              el('div', { class: 'account-name', text: outcomeSummary.text }),
              ...(auto.events || []).slice(0, 3).map((ev) =>
                el('div', {
                  class: 'account-sub wrap',
                  text: `${ev.event}: ${ev.reason || ev.message || (ev.to ? `-> #${ev.to.number ?? ev.to}` : ev.ts || 'ok')}`,
                }),
              ),
            ]),
          ])
        : null,
    ]);

    // 4. Running sessions: terminals, desktop windows, Codex and OpenCode
    const instanceRows = [];
    for (const inst of state.trackedInstances || []) {
      if (!providerEnabled(inst.provider)) continue;
      instanceRows.push(
        el('div', { class: 'kv-row' }, [
          el('div', {}, [
            el('div', {
              class: 'account-name',
              text: `#${inst.accountNumber} ${inst.label} (${inst.kind === 'remote-control' ? 'RC' : 'Session'})`,
            }),
            el('div', { class: 'account-sub', text: `${inst.provider} terminal launched from panel` }),
          ]),
          el('div', { class: 'toolbar-group' }, [
            el('button', {
              class: 'btn compact',
              text: 'Focus',
              onClick: () => post({ type: 'focusTrackedInstance', id: inst.id }),
            }),
          ]),
        ]),
      );
    }
    for (const win of state.desktopWindows || []) {
      const claudeNum = win.accountHint && /^\d+$/.test(win.accountHint) ? Number(win.accountHint) : null;
      const codexMatch = win.accountHint && /^codex-(\d+)$/.exec(win.accountHint);
      const codexNum = codexMatch ? Number(codexMatch[1]) : null;
      instanceRows.push(
        el('div', { class: 'kv-row' }, [
          el('div', {}, [
            el('div', { class: 'account-name', text: `Desktop · ${win.label}` }),
            el('div', { class: 'account-sub wrap', text: win.detail }),
          ]),
          el('div', { class: 'toolbar-group' }, [
            el('span', { class: `badge ${win.open ? 'ok' : ''}`, text: win.open ? 'open' : 'closed' }),
            claudeNum !== null
              ? el('button', {
                  class: 'btn compact',
                  text: win.open ? 'Focus' : 'Open',
                  onClick: () => post({ type: 'openSession', provider: 'claude', accountNumber: claudeNum, label: win.label, target: 'desktop-app' }),
                })
              : codexNum !== null
                ? el('button', {
                    class: 'btn compact',
                    text: win.open ? 'Focus' : 'Open',
                    onClick: () => post({ type: 'openSession', provider: 'codex', accountNumber: codexNum, label: win.label, target: 'desktop-app' }),
                  })
                : null,
          ]),
        ]),
      );
    }
    for (const prov of state.snapshot?.providers || []) {
      for (const acc of prov.accounts || []) {
        if (acc.session?.state === 'live' || acc.liveSession) {
          instanceRows.push(
            el('div', { class: 'kv-row' }, [
              el('div', {}, [
                el('div', { class: 'account-name', text: `${prov.label} · #${acc.number} ${acc.alias || acc.email}` }),
                el('div', {
                  class: 'account-sub',
                  text: acc.session ? `${acc.session.runCount || 1} active supervisor(s)` : 'active isolated session',
                }),
              ]),
              el('span', { class: 'badge ok', text: 'live' }),
            ]),
          );
        }
      }
    }

    const hasDesktopRefresh = Boolean(
      caps.desktop ||
        (state.availableBackends || []).some((b) => b.id === 'claude-swap' && b.installed),
    );
    const instancesCard = el('div', { class: 'card' }, [
      el('div', { class: 'toolbar' }, [
        el('span', { class: 'account-name', text: 'Running now' }),
        hasDesktopRefresh
          ? el('button', {
              class: 'btn compact ghost',
              text: 'Refresh',
              disabled: busy,
              onClick: () => post({ type: 'refreshInstances' }),
            })
          : null,
      ]),
      ...(instanceRows.length > 0
        ? instanceRows
        : [el('div', { class: 'account-sub wrap', text: 'No open sessions or desktop windows.' })]),
    ]);

    // 5. Usage History (v1.9+) or Local Prompt Tokens (v1.7+)
    const dataCard = caps.history
      ? el('div', { class: 'card' }, [
          el('div', { class: 'toolbar' }, [
            el('span', { class: 'account-name', text: 'Usage History' }),
            el('div', { class: 'toolbar-group' }, [
              ...[7, 14, 30].map((d) =>
                el('button', {
                  class: `btn compact${state.historyDays === d ? ' primary' : ''}`,
                  text: `${d}d`,
                  onClick: () => post({ type: 'loadHistory', days: d }),
                }),
              ),
            ]),
          ]),
          history && history.projections.length > 0
            ? el(
                'div',
                { class: 'account-list' },
                history.projections.map((proj) =>
                  el('div', { class: 'card' }, [
                    el('div', { class: 'win-meta' }, [
                      el('span', {
                        class: 'win-label',
                        text: `${proj.provider} #${proj.accountNumber} · ${proj.window}`,
                      }),
                      el('span', {
                        class: 'win-right',
                        text: proj.latestPct !== null ? `${Math.round(proj.latestPct)}%` : '?',
                      }),
                    ]),
                    renderSparkline(proj.points),
                    proj.summary ? el('div', { class: 'account-sub', text: proj.summary }) : null,
                  ]),
                ),
              )
            : el('div', {
                class: 'empty-state',
                text: history ? 'No history readings recorded yet.' : 'Choose a range to load history.',
              }),
        ])
      : caps.tokens
        ? el('div', { class: 'card' }, [
            el('div', { class: 'toolbar' }, [
              el('span', { class: 'account-name', text: 'Local Prompt Tokens' }),
              el('div', { class: 'toolbar-group' }, [
                ...[24, 72, 168].map((h) =>
                  el('button', {
                    class: `btn compact${state.tokenStatsHours === h ? ' primary' : ''}`,
                    text: h === 168 ? '7d' : `${h}h`,
                    onClick: () => post({ type: 'loadTokenStats', hours: h }),
                  }),
                ),
              ]),
            ]),
            tokenStats
              ? el('div', { class: 'account-sub wrap', text: tokenStats.summary })
              : el('div', { class: 'account-sub wrap', text: 'Select a time range to read local Claude Code prompt token totals.' }),
          ])
        : null;

    return el('div', { class: 'account-list' }, [liveCard, queueCard, instancesCard, rulesCard, checkCard, dataCard]);
  }

  function providerSettings() {
    const enabled = Object.keys(providerNames).filter(providerEnabled);
    return el('div', { class: 'card provider-settings' }, [
      el('div', { class: 'account-sub wrap', text: 'Choose at least one. Hiding a provider keeps its accounts and stops its auto-switch loop.' }),
      ...Object.entries(providerNames).map(([id, name]) =>
        el('label', { class: 'provider-choice' }, [
          el('input', {
            type: 'checkbox',
            checked: enabled.includes(id),
            disabled: enabled.length === 1 && enabled.includes(id),
            onChange: (event) => {
              const providers = event.target.checked ? [...enabled, id] : enabled.filter((item) => item !== id);
              post({ type: 'setEnabledProviders', providers });
            },
          }),
          name,
        ]),
      ),
    ]);
  }

  const configDrafts = new Map();
  // The icon next to the clock is the first group, and open from the start.
  const expandedSettings = new Set(['tray']);
  let modifiedOnly = false;
  const groupText = window.swapdeckSettings.groups;
  const sectionIcons = {
    providers: 'accounts', quota: 'eye', tray: 'gauge', autoswitch: 'swap', claude: 'star', usage: 'gauge', run: 'terminal', history: 'chart', ui: 'palette',
    guard: 'shield', notify: 'bell', credentials: 'key', updates: 'load', telemetry: 'live', menubar: 'window', burn: 'flame',
  };
  const choices = {
    'autoswitch.strategy': Object.keys(STRATEGY_LABELS), 'autoswitch.windows': ['both', '5h', '7d'],
    'ui.theme': ['auto', 'dark', 'light'], 'ui.orgTag': ['auto', 'on', 'off'],
    'ui.quotaDisplay': ['used', 'remaining'], 'ui.quotaLabels': ['none', 'used', 'left', 'both'],
    'ui.view': ['combined', ...Object.keys(providerNames)], 'credentials.backend': ['auto', 'file'],
    'menubar.style': ['popover', 'classic'], 'menubar.titleProvider': ['auto', ...Object.keys(providerNames)],
    'menubar.titlePct': ['off', '5h', '7d', 'both'], 'menubar.background': ['translucent', 'solid'],
  };
  const ranges = {
    'autoswitch.threshold': [40, 99.9, '%'], 'autoswitch.weeklyThreshold': [50, 99.9, '%'],
    'autoswitch.threshold5h': [1, 99.9, '%'], 'autoswitch.threshold7d': [1, 99.9, '%'],
    'autoswitch.codexThreshold': [1, 99.9, '%'], 'autoswitch.hysteresisPct': [0, 50, '%'],
    'autoswitch.intervalSeconds': [15, 3600, 'sec'], 'autoswitch.cooldownSeconds': [0, 86400, 'sec'],
    'autoswitch.unhealthyTicks': [1, 100], 'autoswitch.refreshAheadMinutes': [10, 240, 'min'],
    'usage.wasteWarningHours': [1, 168, 'hours'], 'usage.wasteWarningPct': [1, 100, '%'],
    'run.reservePercent5h': [0, 50, '%'], 'run.reservePercent7d': [0, 50, '%'],
    'history.retentionDays': [1, 3650, 'days'], 'guard.blockThreshold': [50, 100, '%'], 'guard.port': [1024, 65535],
    'notify.spendStepUsd': [0.01, 10000], 'menubar.refreshInterval': [15, 3600, 'sec'],
    'burn.minUnusedPct': [5, 95, '%'], 'burn.minUrgencyGain': [0, 100, '%'],
    'burn.minHoldSeconds': [0, 86400, 'sec'], 'burn.manualOverrideCooldownSeconds': [0, 604800, 'sec'],
  };
  const wholeNumbers = new Set(['autoswitch.unhealthyTicks', 'usage.wasteWarningHours', 'usage.wasteWarningPct', 'history.retentionDays', 'guard.port',
    'menubar.refreshInterval', 'burn.minHoldSeconds', 'burn.manualOverrideCooldownSeconds']);
  function settingName(key) {
    const name = key.slice(key.indexOf('.') + 1).replace(/([a-z])([A-Z])/g, (_, a, b) => a + ' ' + b.toLowerCase());
    return settingText[key]?.[0] || name.charAt(0).toUpperCase() + name.slice(1);
  }
  function isOn(entry) {
    return /^true$/i.test(entry.displayValue);
  }
  function saveSetting(key, value) {
    configDrafts.delete(key);
    post({ type: 'setConfigDirect', key, value });
  }
  function settingSwitch(entry) {
    const on = isOn(entry);
    return el('button', {
      class: 'switch', id: 'setting-' + entry.key, role: 'switch', 'aria-label': settingName(entry.key),
      'aria-checked': String(on), title: entry.key, disabled: Boolean(state.busyAction),
      onClick: () => saveSetting(entry.key, String(!on)),
    });
  }
  function resetSetting(key) {
    return el('button', {
      class: 'setting-reset', title: 'Reset ' + key + ' to default', text: 'Reset', disabled: Boolean(state.busyAction),
      onClick: () => { configDrafts.delete(key); post({ type: 'unsetConfig', key }); },
    });
  }
  function claudePreferences(accounts = false) {
    if (!state.compatibility?.capabilities.config) return null;
    const suggestions = [
      ['claude.disableAccountDialog', state.showClaudeSwitchTip, 'dismissClaudeSwitchTip',
        'Skip the prompt when switching. The new account may receive context from this chat.'],
      ['usage.resetGrants', state.showClaudeResetTip, 'dismissClaudeResetTip',
        'Check eligible accounts up to once every 6 hours with Claude Code. Resets are never spent automatically.'],
    ];
    const rows = [];
    for (const [key, show, dismiss, description] of suggestions) {
      const entry = configValueOf(key);
      if (!entry || (accounts && (show === false || !/^false$/i.test(entry.displayValue)))) continue;
      rows.push(el('div', { class: 'tip-row' }, [
        el('div', { class: 'setting-line' }, [
          el('label', { for: 'setting-' + key, text: settingName(key) }),
          settingSwitch(entry),
        ]),
        el('div', { class: 'setting-hint', text: description }),
        accounts && el('button', { class: 'setting-reset', text: 'Don’t show again',
          title: 'Hide this suggestion on Accounts', onClick: () => post({ type: dismiss }) }),
      ]));
    }
    if (!rows.length) {
      if (accounts) tipsOpen = false;
      return null;
    }
    return el('section', { id: 'claude-preferences', class: 'tip-panel', hidden: accounts && !tipsOpen }, [
      el('strong', { class: 'tip-caption', text: 'Recommended for Claude Code' }), ...rows,
    ]);
  }
  function recommendedTag() {
    return el('small', { class: 'recommended-tag', icon: 'star', text: 'Recommended' });
  }
  function settingControl(entry) {
    const { key, displayValue } = entry;
    const attrs = { id: 'setting-' + key, 'aria-label': settingName(key), title: key, disabled: Boolean(state.busyAction) };
    const options = Object.hasOwn(choices, key) && choices[key];
    if (options) {
      return el('select', { ...attrs, class: 'select', onChange: e => saveSetting(key, e.target.value) },
        [...new Set([...options, displayValue])].map(value => el('option', {
          value, selected: value === displayValue,
          text: (key === 'autoswitch.strategy' && STRATEGY_LABELS[value]) || providerNames[value] || settingName(value),
        })));
    }
    if (typeof entry.value === 'boolean' || (state.config.format !== 'json' && /^(true|false)$/i.test(displayValue))) return settingSwitch(entry);

    const [min, max, unit] = ranges[key] || [];
    const numeric = Boolean(ranges[key]) || typeof entry.value === 'number';
    const original = entry.value === null ? '' : displayValue;
    const input = el('input', {
      ...attrs, class: 'input', type: numeric ? 'number' : 'text', min, max, required: true,
      step: wholeNumbers.has(key) ? 1 : 'any',
      value: configDrafts.get(key) ?? original, placeholder: 'Default',
      onInput: () => {
        if (input.value === original) configDrafts.delete(key);
        else configDrafts.set(key, input.value);
        save.hidden = !configDrafts.has(key);
      },
      onKeydown: e => {
        if (e.key === 'Escape') {
          input.value = original;
          configDrafts.delete(key);
          save.hidden = true;
        }
      },
    });
    const save = el('button', { class: 'btn primary compact', text: 'Save', hidden: !configDrafts.has(key), disabled: attrs.disabled });
    return el('form', {
      class: numeric ? 'setting-number' : 'setting-text',
      onSubmit: e => {
        e.preventDefault();
        if (input.value.trim() && configDrafts.has(key)) saveSetting(key, input.value.trim());
      },
    }, [input, unit && el('span', { text: unit }), save]);
  }
  function renderSettingRow(entry) {
    const { key, isSet } = entry;
    // A newer ccswap may have settings that SwapDeck does not know yet.
    const hint = settingText[key]?.[1] || `A setting of ccswap (${key}). SwapDeck has no description for it yet.`;
    return el('div', { class: 'setting-row', title: key }, [
      el('div', { class: 'setting-line' }, [
        el('label', { for: 'setting-' + key }, [settingName(key), recommendedKeys.has(key) && recommendedTag()]),
        isSet && resetSetting(key),
        settingControl(entry),
      ]),
      el('div', { class: 'setting-hint', text: hint }),
    ]);
  }

  function renderConfigTab() {
    const cfg = state.config;
    const supported = state.compatibility?.capabilities?.config;
    const results = el('div', { class: 'settings-list' });
    const input = el('input', {
      class: 'input', id: 'setting-search', type: 'search', placeholder: 'Search settings', 'aria-label': 'Search settings',
      value: configFilter, onInput: () => { configFilter = input.value; update(); },
    });
    const modified = el('button', {
      class: 'btn compact ghost', text: 'Modified', title: 'Show only customized CLI settings',
      'aria-pressed': String(modifiedOnly),
      onClick: () => {
        modifiedOnly = !modifiedOnly;
        modified.setAttribute('aria-pressed', String(modifiedOnly));
        update();
      },
    });
    const filters = el('div', { class: 'setting-tools' }, [
      input, supported && modified,
      supported && iconButton('refresh', 'Reload settings', () => post({ type: 'loadConfig' }), { disabled: Boolean(state.busyAction) }),
    ]);
    function update() {
      const words = configFilter.trim().toLowerCase().split(/\s+/);
      const matches = text => words.every(word => text.toLowerCase().includes(word));
      const groups = new Map(Object.keys(groupText).map(group => [group, []]));
      const nodes = [];
      for (const entry of cfg?.entries || []) {
        const { key, group } = entry;
        if (modifiedOnly && !entry.isSet) continue;
        if (group === 'menubar' && state.platform !== 'darwin') continue;
        if (!providerEnabled('claude') && (key === 'usage.resetGrants' || group === 'claude' || key === 'autoswitch.warmupFiveHour' || key === 'autoswitch.refreshAheadMinutes')) continue;
        if (!providerEnabled('codex') && /[.]codex/i.test(key)) continue;
        if (!providerEnabled('agy') && /[.]antigravity/i.test(key)) continue;
        const recommended = recommendedKeys.has(key);
        const tags = recommended ? 'recommended important Claude Code' : '';
        if (!matches([key, settingName(key), groupText[group]?.[0], settingText[key]?.[1], tags].join(' '))) continue;
        if (!groups.has(group)) groups.set(group, []);
        if (recommended) groups.get(group).unshift(entry);
        else groups.get(group).push(entry);
      }
      function section(id, summary, build) {
        const details = el('details', { class: 'setting-group', open: Boolean(configFilter.trim()) || modifiedOnly || expandedSettings.has(id) }, [
          el('summary', { icon: sectionIcons[id] || 'sliders' }, [
            el('span', { class: 'summary-text' }, [
              el('span', { class: 'summary-title' }, [el('strong', { text: groupText[id]?.[0] || settingName(id) }), groups.get(id)?.some(entry => recommendedKeys.has(entry.key)) && recommendedTag()]),
              groupText[id] && el('span', { class: 'summary-hint', text: groupText[id][1] }),
            ]),
            el('span', { class: 'summary-note', text: summary })]),
        ]);
        const populate = () => {
          if (details.open && details.childElementCount === 1) details.append(...build());
        };
        populate();
        details.addEventListener('toggle', () => {
          populate();
          if (configFilter.trim() || modifiedOnly || !details.isConnected) return;
          if (details.open) expandedSettings.add(id);
          else expandedSettings.delete(id);
        });
        nodes.push(details);
      }
      if (!modifiedOnly) {
        if (state.tray && matches('Icon next to the clock taskbar tray Windows usage limits panel look size colors messages start')) {
          section('tray', state.tray.on ? 'On' : 'Off', traySettings);
        }
        if (matches('Visible providers ' + Object.values(providerNames).join(' '))) {
          section('providers', Object.keys(providerNames).filter(providerEnabled).length + ' active', () => [providerSettings()]);
        }
        if (matches('Quota display usage bars used remaining match each provider')) {
          section('quota', state.quotaDisplay === 'used' ? 'Used' : state.quotaDisplay === 'remaining' ? 'Remaining' : 'By provider',
            () => [el('div', { class: 'setting-row' }, [quotaChoices()])]);
        }
      }
      for (const [group, entries] of groups) {
        if (entries.length) section(group, String(entries.length), () => entries.map(renderSettingRow));
      }
      if (!supported || !cfg) nodes.push(el('div', { class: 'empty-state',
        text: supported ? 'Press the reload button to load the settings.' : 'This CLI does not support configuration.' }));
      if (!nodes.length) nodes.push(el('div', { class: 'empty-state' }, [
        el('p', { text: 'No matching settings' }),
        el('button', { class: 'btn', text: 'Clear filters', onClick: () => {
          input.value = configFilter = '';
          modifiedOnly = false;
          modified.setAttribute('aria-pressed', 'false');
          update();
          input.focus();
        } }),
      ]));
      results.replaceChildren(...nodes);
    }
    update();
    return el('div', { class: 'settings' }, [filters, results]);
  }


  function traySettings() {
    const { on, running, busy, problem, options } = state.tray;
    const hint = busy
      ? on ? 'Starting…' : 'Closing…'
      : problem || (on
        ? running
          ? 'If you cannot see it, press the ˄ arrow beside the clock and drag it out.'
          : 'The icon was closed.'
        : 'Shows what you used in the Windows taskbar. Click it for details and to switch accounts. It works with VS Code closed too.');
    const tools = (state.snapshot?.providers || []).filter((p) => p.accounts.length > 0).map((p) => [p.id, p.label]);
    const set = (key, value) => post({ type: 'setTrayOption', key, value });
    return [el('div', { class: 'setting-row' }, [
      el('div', { class: 'setting-line' }, [
        el('label', { for: 'setting-tray', text: 'Show the icon next to the clock' }),
        el('button', {
          class: 'switch',
          id: 'setting-tray',
          role: 'switch',
          'aria-checked': String(on),
          disabled: busy,
          onClick: () => post({ type: 'setTrayIcon', on: !on }),
        }),
      ]),
      el('div', { class: `setting-hint${problem && !busy ? ' problem' : ''}`, role: 'status', text: hint }),
      on && !running && !busy
        ? el('button', { class: 'btn compact', text: problem ? 'Try again' : 'Start it', onClick: () => post({ type: 'startTrayIcon' }) })
        : null,
    ]), ...(on ? window.swapdeckTray.build(options, tools, set) : [])];
  }

  function renderAboutCard() {
    const link = (icon, text, href) => el('a', { class: 'action-chip', icon, text, href });
    return el('div', { class: 'card', id: 'about-card' }, [
      el('div', { class: 'about-head' }, [
        logoUri ? el('img', { class: 'logo', src: logoUri, alt: '' }) : null,
        el('div', {}, [
          el('div', { class: 'account-name', text: `SwapDeck ${state.extensionVersion || ''}` }),
          el('div', { class: 'account-sub wrap' }, [
            'Made by ',
            el('a', { class: 'link', href: 'https://www.hishamsanjag.com/', text: 'Hisham Sanjag' }),
            ', AI engineer and software developer in Jordan.',
          ]),
        ]),
      ]),
      el('div', { class: 'action-grid' }, [
        link('external', 'Website', 'https://www.hishamsanjag.com/'),
        link('book', 'Source on GitHub', 'https://github.com/HishamSanjag/SwapDeck'),
        link('alert', 'Report a problem', 'https://github.com/HishamSanjag/SwapDeck/issues'),
        link('star', 'Rate SwapDeck', 'https://marketplace.visualstudio.com/items?itemName=hishamsanjag.swapdeck&ssr=false#review-details'),
        el('button', { class: 'action-chip', icon: 'news', text: 'What’s new', onClick: openNews }),
      ]),
      el('div', { class: 'account-sub wrap' }, [
        'Free and open source under the MIT License. Thanks to ',
        el('a', { class: 'link', href: 'https://github.com/errhythm/ccswap', text: 'ccswap' }),
        ' by Ehsanur Rahman Rhythm and ',
        el('a', { class: 'link', href: 'https://github.com/realiti4/claude-swap', text: 'claude-swap' }),
        ' by Onur Cetinkol, which do the switching.',
      ]),
    ]);
  }

  function renderSystemTab() {
    const compat = state.compatibility;
    const plan = state.updatePlan;
    const lastUpd = state.lastUpdateResult;
    const notices = state.notices || [];

    const versionCard = el('div', { class: 'card' }, [
      el('div', { class: 'account-name', text: 'Versions' }),
      el('div', { class: 'kv-row' }, [
        el('span', { class: 'kv-key', text: 'SwapDeck' }),
        el('span', { class: 'kv-val', text: state.extensionVersion || 'unknown' }),
      ]),
      compat
        ? el('div', {}, [
            el('div', { class: 'kv-row' }, [
              el('span', { class: 'kv-key', text: 'Switching tool' }),
              el('span', { class: 'kv-val', text: compat.versionRaw }),
            ]),
            el('div', { class: 'kv-row' }, [
              el('span', { class: 'kv-key', text: 'Installed at' }),
              el('span', { class: 'kv-val mono', text: compat.binary.path }),
            ]),
            el('div', { class: 'kv-row' }, [
              el('span', { class: 'kv-key', text: 'Compatibility' }),
              el('span', {
                class: `badge ${tierClass(compat.tier)}`,
                text: compat.tierLabel,
              }),
            ]),
          ])
        : renderBinaryMissing(),
      compat
        ? el('div', { class: 'toolbar-group' }, [
            el('button', {
              class: 'btn primary compact',
              icon: 'load',
              text: 'Check for updates',
              disabled: Boolean(state.busyAction),
              onClick: () => post({ type: 'checkAndUpgradeTool' }),
            }),
            el('button', {
              class: 'btn compact',
              icon: 'refresh',
              text: 'Check again',
              disabled: Boolean(state.busyAction),
              onClick: () => post({ type: 'loadDiagnostics' }),
            }),
            el('button', {
              class: 'btn compact',
              icon: 'file',
              text: 'Log',
              onClick: () => post({ type: 'openOutput' }),
            }),
            el('button', {
              class: 'btn compact',
              icon: 'book',
              text: 'Setup guide',
              onClick: () => post({ type: 'openSetupGuide' }),
            }),
            el('button', {
              class: 'btn compact',
              icon: 'sliders',
              text: 'VS Code settings',
              onClick: () => post({ type: 'openSettings' }),
            }),
          ])
        : null,
      plan ? el('div', { class: 'account-sub wrap mono', text: `Update cmd: ${plan.displayCommand}` }) : null,
      lastUpd
        ? el('div', {
            class: `banner ${lastUpd.success ? 'success' : 'error'}`,
            text: lastUpd.success
              ? `${lastUpd.beforeVersion} -> ${lastUpd.afterVersion || 'unchanged'}`
              : lastUpd.error || 'Update failed',
          })
        : null,
    ]);

    const activityCard = el('div', { class: 'card' }, [
      el('div', { class: 'toolbar' }, [
        el('span', { class: 'account-name', text: 'Recent activity' }),
        notices.length > 0
          ? el('button', {
              class: 'btn compact ghost',
              text: 'Clear All',
              onClick: () => post({ type: 'clearNotices' }),
            })
          : null,
      ]),
      notices.length === 0
        ? el('div', { class: 'account-sub', text: 'Nothing yet. Switches and other actions are listed here.' })
        : el(
            'div',
            { class: 'account-list' },
            notices.map((n) =>
              el('div', { class: 'kv-row' }, [
                el('span', { class: `badge ${n.severity === 'error' ? 'danger' : n.severity === 'warning' ? 'warn' : n.severity === 'success' ? 'ok' : 'info'}`, text: n.severity }),
                el('span', { class: 'kv-val', text: n.message }),
              ]),
            ),
          ),
    ]);

    const transferCard = el('div', { class: 'card' }, [
      el('div', { class: 'account-name', text: 'Move or back up accounts' }),
      el('div', {
        class: 'account-sub wrap',
        text: 'Move your signed-in accounts to another server, PC, or WSL without signing in again.',
      }),
      renderQuickTransferBar(Boolean(state.busyAction)),
      el('div', {
        class: 'account-sub wrap',
        text: 'Tip: Choose "Move" when only the other machine will use the accounts. To use Claude accounts on both, connect the machines under Your Devices.',
      }),
    ]);

    const capItems = compat
      ? [
          ['list', compat.capabilities.list],
          ['status', compat.capabilities.status],
          ['switch', compat.capabilities.switch],
          ['add-token', compat.capabilities.addTokenStdin],
          ['standby', compat.capabilities.standby],
          ['relogin', compat.capabilities.relogin],
          ['history', compat.capabilities.history],
          ['config', compat.capabilities.config],
          ['export/import', compat.capabilities.exportImport],
          ['codex', compat.capabilities.codex],
          ['agy', compat.capabilities.agy],
          ['opencode-ultra', compat.capabilities.opencodeUltra],
          ['upgrade', compat.capabilities.upgrade],
        ]
      : [];

    const capsCard = compat
      ? el('details', { class: 'card diagnostics' }, [
          el('summary', { icon: 'right' }, ['What your version can do']),
          el(
            'div',
            { class: 'cap-grid' },
            capItems.filter(([name]) => !(name in providerNames) || providerEnabled(name)).map(([name, ok]) =>
              el('div', { class: 'cap-item' }, [
                el('span', { class: 'mono', text: String(name) }),
                el('span', { class: `badge ${ok ? 'ok' : ''}`, text: ok ? 'yes' : 'no' }),
              ]),
            ),
          ),
        ])
      : null;

    const gapsCard = compat?.gaps?.length
      ? el('div', { class: 'card' }, [
          el('div', { class: 'account-name', text: 'Good to know' }),
          ...(compat.gaps || []).map((g) =>
            el('div', { class: `banner ${g.severity === 'warning' ? 'warning' : 'info'}` }, [
              el('div', {}, [
                el('div', { class: 'account-name', text: g.title }),
                el('div', { text: g.detail }),
              ]),
            ]),
          ),
        ])
      : null;

    const unclaimedCard =
      state.unclaimed && state.unclaimed.length > 0
        ? el('div', { class: 'card' }, [
            el('div', { class: 'account-name', text: 'Set-aside sign-ins' }),
            el('div', { class: 'account-sub wrap', text: 'ccswap keeps a copy instead of throwing a Claude sign-in away.' }),
            ...state.unclaimed.map((u) => {
              const date = u.savedAt ? new Date(u.savedAt).toLocaleDateString(undefined, { dateStyle: 'medium' }) : '';
              return el('div', { class: 'kv-row' }, [
                el('div', {}, [
                  el('div', { text: `${u.slot ? `Account #${u.slot}` : 'A sign-in that was not saved'}${date ? `, ${date}` : ''}` }),
                  el('div', {
                    class: 'account-sub wrap',
                    text: u.needed
                      ? 'Keep it. It is the newest sign-in of this account, and ccswap puts it in place by itself.'
                      : u.reason === 'displaced-live-login'
                        ? 'It was replaced when you switched accounts. You can delete it if all your accounts work.'
                        : `Kept by ccswap (${u.reason.replaceAll('-', ' ')}). You can delete it if all your accounts work.`,
                  }),
                ]),
                el('div', { class: 'toolbar-group' }, [
                  el('button', {
                    class: `btn compact ${u.needed ? 'ghost' : 'danger'}`,
                    icon: 'trash',
                    text: 'Delete',
                    disabled: Boolean(state.busyAction),
                    onClick: () => post({ type: 'purgeUnclaimed', id: u.id }),
                  }),
                ]),
              ]);
            }),
          ])
        : null;

    return el('div', { class: 'account-list' }, [versionCard, renderDevicesCard(), transferCard, renderCliBackendCard(), activityCard, capsCard, gapsCard, unclaimedCard, renderAboutCard()]);
  }

  function renderCompactExplorerView() {
    if (state.binaryMissing) {
      return [
        el('div', { class: 'mini-bar' }, [
          el('span', { class: 'badge warn', text: 'Setup needed' }),
          el('div', { class: 'mini-actions' }, [
            el('button', {
              class: 'btn compact primary',
              iconEnd: 'external',
              text: 'Setup',
              onClick: () => post({ type: 'openFullPanel' }),
            }),
            el('button', {
              class: 'btn compact ghost',
              text: 'Settings',
              onClick: () => post({ type: 'openSettings' }),
            }),
          ]),
        ]),
      ];
    }

    const snapshot = state.snapshot;
    const caps = state.compatibility?.capabilities || {};
    const providers = snapshot?.providers || [];
    const current = providers.find((p) => p.id === state.selectedProvider) || providers[0];
    const autoHere = current ? autoState(current.id) : { on: false, elsewhere: null };
    const isRunningHere = autoHere.on;
    const primaryStrategy = current ? (current.capabilities?.strategies || [])[0] : null;
    const busy = Boolean(state.busyAction);
    const queueMap = current && isRunningHere ? queueMapFor(current.id) : new Map();
    const topBar = el('div', { class: 'mini-bar' }, [
      el('div', { class: 'mini-auto', title: current ? `Auto-Switch for ${current.label}: ${autoStatus(current)}${autoHere.elsewhere ? `. ${autoWhere(autoHere.elsewhere)}` : ''}` : '' }, [
        current ? autoToggle(current) : null,
        el('span', { text: 'Auto' }),
      ]),
      el('div', { class: 'mini-actions' }, [
        quotaSelector(),
        current && primaryStrategy && caps.switch
          ? el('button', {
              class: 'btn compact primary',
              text: primaryStrategy === 'best' ? 'Switch now' : primaryStrategy,
              title: primaryStrategy === 'best' ? 'Switch to the account with the most quota left' : `Quick switch (--strategy ${primaryStrategy})`,
              disabled: busy,
              onClick: () =>
                post({
                  type: 'switchStrategy',
                  provider: current.id,
                  strategy: primaryStrategy,
                }),
            })
          : null,
        iconButton('external', 'Open the full SwapDeck panel', () => post({ type: 'openFullPanel' })),
      ]),
    ]);

    const providerChips =
      providers.length > 1
        ? el(
            'div',
            { class: 'providers' },
            [homePill(), ...providers.map((p) =>
              el('button', {
                class: `provider-pill${!isHome() && current && p.id === current.id ? ' active' : ''}`,
                text: p.label,
                onClick: () => post({ type: 'selectProvider', providerId: p.id }),
              }, [el('span', { class: 'pill-count', text: p.accounts.length })]),
            )],
          )
        : null;

    const busyNode = renderBusyBanner();
    const statusLine = busyNode
      ? busyNode
      : state.lastError
        ? el('div', { class: 'toast error' }, [
            el('span', { class: 'toast-msg', text: state.lastError, title: state.lastError }),
            iconButton('close', 'Clear', () => post({ type: 'clearNotices' })),
          ])
        : null;

    if (isHome()) {
      const bar = el('div', { class: 'mini-bar' }, [
        quotaSelector(),
        iconButton('external', 'Open the full SwapDeck panel', () => post({ type: 'openFullPanel' })),
      ]);
      return [renderTrayOffer() ?? renderNewsStrip(), bar, providerChips, statusLine, renderHome(caps)];
    }

    if (!current || current.accounts.length === 0) {
      return [
        topBar,
        providerChips,
        statusLine,
        el('div', {
          class: 'empty-state',
          text: state.loading ? 'Loading...' : 'No saved accounts.',
        }),
      ];
    }

    const ordered = groupAccounts(current.accounts).flatMap((g) => g.items);
    const list = el(
      'div',
      { class: 'mini-list' },
      ordered.map((acc) => {
        const controls = accountControls(current, acc, caps);
        const displayName = acc.alias || acc.email;
        const windows = acc.windows || [];
        const dotClass = acc.active
          ? 'ok'
          : isAttentionAccount(acc)
            ? 'danger'
            : acc.standby
              ? 'info'
              : acc.windowsSource === 'lastGood'
                ? 'warn'
                : 'ok';
        const stateTag = acc.disabled
          ? tag('Paused', 'warn', 'Auto-Switch skips this account.')
          : conditionTag(acc) || (acc.standby ? tag('Standby', 'info', STANDBY_TIP) : null);

        const windowGrid =
          windows.length > 0
            ? el(
                'div',
                { class: 'mini-win-grid' },
                windows.map((win) => {
                  const pct =
                    typeof win.pct === 'number' ? Math.max(0, Math.min(100, win.pct)) : null;
                  const isExhausted = pct !== null && pct >= 100;
                  const reading = quotaReading(pct, current.id);
                  const reset = resetLabel(win);

                  return el(
                    'div',
                    { class: 'mini-win-cell', tip: windowTooltip(win, current.id) },
                    [
                      el('div', { class: 'mini-win-meta' }, [
                        el('span', { class: 'mini-win-label', text: win.label }),
                        el('span', { class: 'mini-win-vals' }, [
                          el('span', {
                            class: `mini-quota${isExhausted ? ' exhausted' : ''}`,
                            text: `${reading.label}${win.aheadOfPace ? '!' : ''}`,
                          }),
                          reset
                            ? el('span', { class: 'mini-win-reset', text: reset })
                            : null,
                        ]),
                      ]),
                      el('progress', {
                        class: `quota-bar mini ${isExhausted ? 'exhausted' : barLevel(pct)}`,
                        max: 100,
                        value: reading.value,
                        'aria-label': `${win.label} quota`,
                        'aria-valuetext': reading.label,
                      }),
                    ],
                  );
                }),
              )
            : el('div', {
                class: 'account-sub',
                text: acc.usageError
                  ? `last error: ${acc.usageError}`
                  : noUsageText(current, acc),
              });

        return el(
          'div',
          {
            class: `mini-row${acc.active ? ' active' : ''}${acc.disabled ? ' muted' : ''}`,
            title: acc.email,
          },
          [
            el('div', { class: 'mini-row-top' }, [
              el('div', { class: 'mini-id' }, [
                el('span', { class: `status-dot ${dotClass}` }),
                el('span', { class: 'slot-num', text: acc.number, title: `Account #${acc.number}` }),
                el('span', { class: 'mini-name', text: displayName }),
                resetBalance(current, acc, caps, true),
                queueMap.get(acc.number)?.rank === 1 ? nextTag(current, acc) : null,
                stateTag,
              ]),
              el('div', { class: 'mini-right' }, [
                controls.openButton,
                acc.active
                  ? tag('Active', 'active', 'The account that this computer uses now.')
                  : current.capabilities?.switch && caps.switch
                    ? el('button', {
                        class: 'btn tonal compact',
                        text: 'Use',
                        title: `Switch to #${acc.number} (${displayName})`,
                        disabled: busy,
                        onClick: () =>
                          post({
                            type: 'switchAccount',
                            provider: current.id,
                            accountNumber: acc.number,
                            label: displayName,
                          }),
                      })
                    : null,
                controls.menuButton,
              ]),
            ]),
            loginWarning(current, acc, caps),
            windowGrid,
            controls.warmupButton ? el('div', { class: 'mini-foot' }, [usageStamp(acc), controls.warmupButton]) : usageStamp(acc),
            controls.sessionStrip,
            controls.actionMenu,
          ],
        );
      }),
    );

    return [renderTrayOffer() ?? renderNewsStrip(), topBar, providerChips, statusLine, unsafeCliBanner(current), reloadBanner(current), list];
  }

  function render() {
    if (!root || !state) return;
    const focused = document.activeElement;
    const restore = focused?.id?.startsWith('setting-') && {
      id: focused.id, start: focused.selectionStart, end: focused.selectionEnd,
    };
    root.replaceChildren();
    // The tag under the pointer is a new element now.
    queueMicrotask(() => { if (tipText) followTip(tipUnderPointer()); });

    if (viewMode === 'compact') {
      for (const node of renderCompactExplorerView()) {
        if (node) root.appendChild(node);
      }
      return;
    }

    if (viewMode === 'wizard') {
      const wizardNodes = [...renderSingleToast(), renderWelcomeInterviewPage()];
      for (const node of wizardNodes) {
        if (node) root.appendChild(node);
      }
      return;
    }

    const tabContent =
      state.activeTab === 'accounts'
        ? renderAccountsTab()
        : state.activeTab === 'auto'
          ? renderAutoTab()
          : state.activeTab === 'config'
            ? renderConfigTab()
            : state.activeTab === 'news'
              ? renderNewsTab()
              : renderSystemTab();

    const footer = el('div', { class: 'footer-meta' }, [
      state.lastRefreshedAt ? `Checked at ${new Date(state.lastRefreshedAt).toLocaleTimeString([], { timeStyle: 'short' })}` : null,
      el('button', {
        class: 'link',
        text: 'SwapDeck by Hisham Sanjag',
        title: 'About SwapDeck',
        onClick: () => {
          showNext = 'about-card';
          if (state.activeTab === 'system') render();
          else post({ type: 'selectTab', tab: 'system' });
        },
      }),
    ]);

    const nodes =
      state.binaryMissing || stayInSidebarWizard
        ? [renderHeader(), ...renderSingleToast(), renderBinaryMissing()]
        : [renderHeader(), renderTabs(), ...renderSingleToast(), renderTrayOffer() ?? renderNewsStrip(), tabContent, footer];
    for (const node of nodes) {
      if (node) root.appendChild(node);
    }
    if (showNext && state.activeTab === 'system') {
      document.getElementById(showNext)?.scrollIntoView({ block: 'start' });
      showNext = '';
    }
    if (restore) {
      const target = document.getElementById(restore.id);
      target?.focus({ preventScroll: true });
      if (restore.start != null) target?.setSelectionRange(restore.start, restore.end);
    }
  }

  window.addEventListener('message', (event) => {
    const msg = event.data;
    if (msg && msg.type === 'state' && msg.state) {
      state = msg.state;
      if (!firstStateLoaded) {
        firstStateLoaded = true;
        selectedTools = new Set(state.enabledProviders || ['claude', 'codex']);
        const firstNotice = (state.notices || [])[0];
        if (firstNotice && firstNotice.severity !== 'error') {
          dismissedNoticeId = firstNotice.id;
        }
      }
      if (dragging) renderAfterDrag = true;
      else render();
    }
  });

  post({ type: 'ready' });
})();
