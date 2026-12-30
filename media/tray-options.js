// The options of the icon next to the clock. SwapDeck's Settings page and the icon's own panel both show
// them, so this file exists twice: media/tray-options.js and tray/ui/tray-options.js. A test compares them.
(() => {
  const NS = 'http://www.w3.org/2000/svg';
  const bar = (x, y, w, on, tone = '') => `<rect class="t" x="${x}" y="${y}" width="${w}" height="3" rx="1.5"/><rect class="${tone || 'g'}" x="${x}" y="${y}" width="${on}" height="3" rx="1.5"/>`;
  const line = (x, y, w, c = 'l') => `<rect class="${c}" x="${x}" y="${y}" width="${w}" height="3" rx="1.5"/>`;
  const ring = (x, y, r, on, tone, w = 3) => `<circle class="rt" cx="${x}" cy="${y}" r="${r}" stroke-width="${w}"/><circle class="r${tone}" cx="${x}" cy="${y}" r="${r}" stroke-width="${w}" pathLength="100" stroke-dasharray="${on} 100" transform="rotate(-90 ${x} ${y})"/>`;
  // Small drawings of each choice, made of shapes only.
  const pictures = {
    cards: [0, 1].map((i) => `<rect class="c" x="5" y="${4 + i * 26}" width="86" height="23" rx="3"/>${line(10, 8 + i * 26, 24, 'i')}${line(76, 8 + i * 26, 10, 'g')}${bar(10, 15 + i * 26, 36, i ? 12 : 24, i ? 'g' : 'y')}${bar(50, 15 + i * 26, 36, 14)}${line(10, 22 + i * 26, 18)}<rect class="b" x="74" y="${20.5 + i * 26}" width="12" height="5" rx="1.5"/>`).join(''),
    accounts: [0, 1, 2, 3, 4].map((i) => `${line(8, 7 + i * 10, 26, i ? 'l' : 'i')}${bar(40, 7 + i * 10, 15, [10, 5, 13, 3, 7][i], i === 2 ? 'y' : 'g')}${bar(59, 7 + i * 10, 15, [6, 9, 15, 4, 2][i], i === 2 ? 'd' : 'g')}<rect class="${i ? 'b' : 'g'}" x="79" y="${6 + i * 10}" width="10" height="5" rx="1.5"/>`).join(''),
    panelRings: [20, 48, 76].map((x, i) => `${ring(x, 22, 11, [64, 38, 20][i], i ? 'g' : 'y')}${ring(x, 22, 6.5, [46, 57, 35][i], i === 1 ? 'y' : 'g')}${line(x - 9, 41, 18, 'i')}${line(x - 6, 47, 12)}`).join(''),
    small: [0, 1, 2].map((i) => `${line(8, 8 + i * 16, 24, 'i')}${bar(8, 14 + i * 16, 37, [24, 14, 8][i], i ? 'g' : 'y')}${bar(51, 14 + i * 16, 37, [17, 21, 13][i], i === 1 ? 'y' : 'g')}`).join(''),
    logo: `<rect class="k" x="33" y="3" width="24" height="24" rx="6"/><rect class="m" x="37" y="8" width="9" height="14" rx="2" transform="rotate(-14 41 15)"/><rect class="w" x="42.500" y="7" width="11" height="16" rx="2.500" transform="rotate(6 48 15)"/>${[[29, 6.500, 'y'], [40, 5, 'g'], [51, 3.500, 'g']].map(([x, on, tone]) => `<rect class="t" x="${x}" y="31" width="9.500" height="5" rx="2.500"/><rect class="${tone}" x="${x}" y="31" width="${on}" height="5" rx="2.500"/>`).join('')}`,
    gauge: `${ring(45, 20, 13, 64, 'y', 4)}<path class="a" d="M39 17h11M47 13.800 50.300 17 47 20.200M51 23H40M43 19.800 39.700 23 43 26.200"/>`,
    number: '<text class="ny" x="45" y="30" text-anchor="middle">64</text>',
    rings: `${ring(45, 20, 14, 64, 'y', 3.500)}${ring(45, 20, 9, 38, 'g', 3.500)}${ring(45, 20, 4, 20, 'g', 3.500)}`,
    bars: [[32, 64, 'y'], [41, 38, 'g'], [50, 20, 'g']].map(([x, on, tone]) => `<rect class="t" x="${x}" y="5" width="7.500" height="30" rx="2.500"/><rect class="${tone}" x="${x}" y="${35 - on * 0.3}" width="7.500" height="${on * 0.3}" rx="2.500"/>`).join(''),
  };

  const options = [
    { key: 'look', title: 'Panel', kind: 'pictures', choices: [['cards', 'Cards'], ['accounts', 'All accounts'], ['rings', 'Rings'], ['small', 'Small']] },
    { key: 'size', title: 'Panel size', choices: [['small', 'Small'], ['normal', 'Normal'], ['large', 'Large']] },
    { key: 'theme', title: 'Panel colors', choices: [['auto', 'Like Windows'], ['dark', 'Dark'], ['light', 'Light']] },
    { key: 'icon', title: 'Icon', kind: 'pictures', choices: [['logo', 'Logo'], ['gauge', 'Gauge'], ['number', 'Number'], ['rings', 'Rings'], ['bars', 'Bars']] },
    { key: 'limit', title: 'The icon shows', choices: [['first', 'Fullest limit'], ['5h', '5-hour'], ['7d', 'Weekly']] },
    { key: 'hide', title: 'Tools to show', kind: 'tools' },
    { key: 'warnAt', title: 'Tell me when an account is almost out', hint: 'Once for each limit, and only where Auto-Switch is off.', choices: [[0, 'Never'], [80, '80%'], [90, '90%'], [95, '95%']] },
    { key: 'switched', title: 'Tell me when Auto-Switch changed an account', kind: 'switch' },
    { key: 'autostart', title: 'Start with Windows', hint: 'Shows the icon even before you open VS Code.', kind: 'switch' },
  ];

  function node(tag, attributes, children = []) {
    const made = document.createElement(tag);
    for (const [key, value] of Object.entries(attributes)) made.setAttribute(key, String(value));
    made.append(...children);
    return made;
  }

  function picture(option, choice) {
    const name = option === 'look' && choice === 'rings' ? 'panelRings' : choice;
    const svg = new DOMParser().parseFromString(`<svg xmlns="${NS}" viewBox="${option === 'icon' ? '22 0 46 40' : '0 0 96 58'}" aria-hidden="true" focusable="false">${pictures[name]}</svg>`, 'image/svg+xml').documentElement;
    return document.importNode(svg, true);
  }

  /** `tools` are [id, name] pairs. `set` gets the key and the new value. */
  function build(values, tools, set) {
    return options.filter((o) => o.kind !== 'tools' || tools.length > 1).map((option) => {
      const id = `tray-option-${option.key}`;
      const value = values[option.key];
      const button = (label, on, next, content) => {
        const made = node('button', { type: 'button', id: `setting-${id}-${label.replaceAll(' ', '-')}`, 'aria-pressed': on, 'data-key': `${option.key} ${label}` }, content ?? [label]);
        made.addEventListener('click', () => next !== undefined && set(option.key, next));
        return made;
      };
      const hint = option.hint ? [node('div', { class: 'tray-hint' }, [option.hint])] : [];
      if (option.kind === 'switch') {
        const toggle = node('button', { type: 'button', id: `setting-${id}`, class: 'switch', role: 'switch', 'aria-checked': value === true, 'aria-labelledby': id, 'data-key': option.key });
        toggle.addEventListener('click', () => set(option.key, !value));
        return node('div', { class: 'tray-option' }, [node('div', { class: 'tray-line' }, [node('span', { id, class: 'tray-title' }, [option.title]), toggle]), ...hint]);
      }
      const choices = option.kind === 'tools'
        ? tools.map(([tool, name]) => {
            const shown = !value.includes(tool);
            const last = shown && tools.every(([other]) => other === tool || value.includes(other));
            return button(name, shown, last ? undefined : shown ? [...value, tool] : value.filter((other) => other !== tool));
          })
        : option.choices.map(([choice, name]) => button(name, value === choice, choice, option.kind === 'pictures' ? [picture(option.key, choice), node('span', {}, [name])] : undefined));
      return node('div', { class: 'tray-option' }, [
        node('div', { id, class: 'tray-title' }, [option.title]),
        node('div', { class: `tray-choices ${option.kind ?? 'words'} n${choices.length}`, role: 'group', 'aria-labelledby': id }, choices),
        ...hint,
      ]);
    });
  }

  window.swapdeckTray = { options, build };
})();
