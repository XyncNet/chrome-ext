// Shared by the exchange content scripts and the chart's exchange lists.
function createAdEditor({ render, reload, report = () => {}, gone }) {
  const BOX = 'xync-tags';
  const FIX = 'xync-fix';
  const NO_LOGIN = 'Нужен вход в Xync';
  const FRESH = 300; // s: a parse this young isn't offered again
  const STATUS = 'status';
  // A field's place is its slot here, taken even with nothing in it, so it's the same in every ad.
  // Left, in the line under the ad, under the nick and the columns up to the payment: the maker's, what's known of
  // them whatever the ad (the backend's `MAKER`, and is_intermediary): who they are, the catch, what they ask.
  const MAKER = [
    ...['is_intermediary', 'intermed_forbid', 'abuser', 'mtl_like', 'contact'],
    ...['lk', 'cred', 'slavic', 'ppo', 'atm_qr'],
  ];
  // Right, in the page's payment cell: the condition's own, how the money goes; the parse's status under it. Bybit's own
  // methods say nothing in RUB: there they go (`bare`, bybit.css), elsewhere they stay beside ours.
  const PAYMENT = ['banks', 'cash_cities', 'from_party', 'to_party', 'trans_type', 'scale', 'fix_amounts', 'slip'];
  const PAYMENT_CELL = 3; // the columns before it are the maker's part of the line
  const BARE = (ad) => location.host === 'www.bybit.com' && ad.src?.cur === 'RUB';
  // The row's columns: Bybit's and Poloniex's are a table's cells, HTX's the children of its `.info-wrapper`.
  const cells = (row) => (row.tagName === 'TR' ? row.children : row.querySelector('.info-wrapper')?.children);
  let fixer; // the open fix of a tag

  async function api(path, body) {
    // Chrome ends a worker that's been waiting for 5 minutes: then there's no reply at all.
    const res = await chrome.runtime.sendMessage({ path, body }).catch((e) => ({ error: `Xync: ${e.message}` }))
      ?? { error: 'Xync: нет ответа от расширения' };
    if (res.error) report(res.status === 401 ? NO_LOGIN : res.error);
    return res;
  }
  const el = (tag, className = '', textContent = '') =>
    Object.assign(document.createElement(tag), { className, textContent });

  function ago(sec) {
    const min = Math.floor(sec / 60);
    if (min < 60) return min ? `${min} мин` : 'только что';
    return min < 1440 ? `${Math.floor(min / 60)} ч` : `${Math.floor(min / 1440)} дн`;
  }

  // Asks for the ad's parse or for the ad itself, then asks about the whole listing again: a
  // parse is its condition's, other ads of the page may share it. What it's doing lives in the
  // ad, not in the button: the page may rebuild the rows any moment.
  async function act(ad, path) {
    ad.busy = true;
    ad.err = '';
    render(ad);
    const load = path === '/ext/ad-load' && ad.src; // an ad the backend doesn't know: where it's to be found
    const { status, error } = await api(path, { host: ad.host, id: ad.id, ...load });
    // 410: the ad is gone from the exchange — say so, and read the page again: the row is stale
    ad.busy = false;
    if (status === 410 && gone) return gone(ad);
    ad.err = error;
    render(ad);
    if (error) return;
    report('');
    reload();
  }

  // Where the ad's parse stands, and the way forward: unknown ad → load, not parsed → parse, parsed long ago → parse
  // again. "нет условия" only for a text got and empty (`tags` {}, cond #0). Parse of an ad without a text of its own
  // (empty, or never got: 🔄 is in the source row) gives it its own empty condition, parsed from its chats, so its
  // slots can be set by hand.
  function status(ad) {
    const res = el('div', STATUS);
    const age = Date.now() / 1000 - ad.at;
    if (ad.masked) res.append('🎭');
    if (ad.cond) res.append(`#${ad.cond}`);
    if (ad.at) res.appendChild(el('time', '', ago(age))).title = `Разобрано ${new Date(ad.at * 1000).toLocaleString()}`;
    else if (ad.known && ad.tags) res.append('нет условия');
    // in the DB, its text never got (the agents were refused); an ad not in the DB is another thing, it says nothing
    else if (ad.known && ad.cond == null) res.append('условие не получено');
    // 🔄 asks the exchange, which gives nothing of an ad its maker shut the viewer out of (hook.js `barred`)
    const action = !ad.known
      ? !ad.barred && ['🔄', '/ext/ad-load']
      : !ad.at
        ? ['Parse', '/ext/ad-parse']
        : age > FRESH && ['ReParse', '/ext/ad-parse'];
    if (action) {
      const button = res.appendChild(el('button', '', ad.busy ? '…' : action[0]));
      button.disabled = ad.busy;
      button.onclick = () => act(ad, action[1]);
    }
    if (ad.err && !ad.upd) res.appendChild(el('b', '', ad.err)).title = ad.err;
    return res;
  }

  // The condition across the page's columns: reading the ad from the exchange again, our deals with its maker, how long
  // ago it was last read, and the text: "пусто" — got and empty, "не получено" — the exchange never gave it. Errors too, there's
  // room here.
  function source(row, ad) {
    const isTr = row.tagName === 'TR';
    const res = el(isTr ? 'tr' : 'div', `${BOX} source`);
    const cell = res.appendChild(el(isTr ? 'td' : 'div'));
    if (isTr) cell.colSpan = row.children.length;
    if (!ad.barred) {
      const button = cell.appendChild(el('button', '', ad.busy ? '…' : '🔄'));
      button.disabled = ad.busy;
      button.onclick = () => act(ad, '/ext/ad-load');
    }
    // Our agents' deals with the ad's maker, in the deals' window (deals.js)
    const query = new URLSearchParams({ host: ad.host, ad: ad.id, nick: ad.nick });
    const deals = cell.appendChild(el('button', '', 'сделки'));
    deals.onclick = () => chrome.runtime.sendMessage({ deals: `?${query}` });
    if (ad.deals) {
      const [ok, total] = ad.deals; // null: none with this maker
      const count = cell.appendChild(el('i', '', `${ok}/${total}`));
      count.onclick = deals.onclick;
      count.title = deals.title = `Сделок с мейкером: успешных ${ok}, всего ${total}`;
    }
    const checked = cell.appendChild(el('time', '', ago(Date.now() / 1000 - ad.upd)));
    checked.title = `Сверено с биржей ${new Date(ad.upd * 1000).toLocaleString()}`;
    if (ad.err) cell.appendChild(el('b', '', ad.err));
    cell.append(ad.cond == null ? 'не получено' : ad.txt || 'пусто');
    return res;
  }

  function closeFix() {
    fixer?.remove();
    fixer = null;
  }

  // Several of a list: the chosen first, a search over it, and the banks' switch of how they apply.
  function picker(pop, spec, send) {
    const chosen = new Set(spec.val);
    let side = spec.val ? spec.side : true;
    if (spec.sides) {
      const sides = pop.appendChild(el('div', 'sides'));
      for (const [label, value] of Object.entries(spec.sides)) {
        const button = sides.appendChild(el('button', '', label));
        button.disabled = value === side;
        button.onclick = () => {
          side = value;
          for (const b of sides.children) b.disabled = b === button;
        };
      }
    }
    const search = pop.appendChild(el('input'));
    search.placeholder = 'Поиск';
    const list = pop.appendChild(el('div', 'list'));
    const rows = Object.entries(spec.opts)
      .sort(([a, x], [b, y]) => chosen.has(b) - chosen.has(a) || x.localeCompare(y))
      .map(([id, label]) => {
        const row = list.appendChild(el('label', '', label));
        row.title = label;
        const tick = el('input');
        tick.type = 'checkbox';
        tick.checked = chosen.has(id);
        tick.onchange = () => chosen[tick.checked ? 'add' : 'delete'](id);
        row.prepend(tick);
        return [row, label.toLowerCase()];
      });
    search.oninput = () => {
      for (const [row, label] of rows) row.hidden = !label.includes(search.value.trim().toLowerCase());
    };
    pop.appendChild(el('button', '', 'OK')).onclick = () => send([...chosen], side);
  }

  // The input of a field, of the kind the backend gave it (`cond_form`).
  function input(pop, spec, send) {
    if (spec.kind === 'many') return picker(pop, spec, send);
    if (spec.kind === 'one') {
      for (const [value, label] of Object.entries(spec.opts)) {
        const option = pop.appendChild(el('button', '', label));
        option.disabled = value === spec.val;
        option.onclick = () => send(value);
      }
      return;
    }
    const form = pop.appendChild(el('form'));
    const field = form.appendChild(el('input'));
    field.required = true;
    if (spec.kind === 'int') Object.assign(field, { type: 'number', min: 1, max: spec.max, step: 1 });
    if (spec.kind === 'ints') field.pattern = '\\d+(\\s*,\\s*\\d+)*';
    field.value = [spec.val ?? []].flat().join(', ');
    form.appendChild(el('button', '', 'OK'));
    form.onsubmit = (e) => {
      e.preventDefault();
      const { value } = field;
      send({ int: +value, ints: value.split(',').map(Number) }[spec.kind] ?? value);
    };
  }

  // The popover under a slot, "…" in its note till the slot's data comes.
  // Outside of the body: what's in it wakes the observer, and rebuilt rows lose the next click.
  function popover(anchor) {
    const { left, bottom } = anchor.getBoundingClientRect();
    closeFix();
    const pop = (fixer = el('div', FIX));
    const note = pop.appendChild(el('b', '', '…'));
    const place = () => {
      pop.style.left = `${scrollX + Math.max(8, Math.min(left, innerWidth - pop.offsetWidth - 16))}px`;
      pop.style.top = `${scrollY + bottom + 4}px`;
    };
    document.documentElement.append(pop);
    place();
    return { pop, note, place };
  }

  // Sends what the popover says; done, it goes and the listing is asked for again.
  async function save(pop, note, path, body) {
    pop.inert = true;
    note.textContent = '…';
    const { error } = await api(path, body);
    pop.inert = false;
    note.textContent = error ?? '';
    if (error) return;
    pop.remove();
    report('');
    reload();
  }

  // A click on a slot, parsed or not.
  async function fix(anchor, ad, field) {
    const { pop, note, place } = popover(anchor);
    const { data, error } = await api(`/ext/cond-opts?cond_id=${ad.cond}`);
    note.textContent = error ?? '';
    if (!data) return;

    const send = (name, value, side) => save(pop, note, '/ext/cond-fix', { cond_id: ad.cond, field: name, value, side });

    function edit(name) {
      const spec = data[name];
      pop.replaceChildren(el('i', '', spec.name));
      input(pop, spec, (value, side) => send(name, value, side));
      if (spec.val !== null) pop.appendChild(el('button', 'drop', 'Убрать')).onclick = () => send(name, null);
      pop.append(note);
      const first = pop.querySelector('input');
      first?.focus();
      first?.select();
      place();
    }

    edit(field);
  }

  document.addEventListener('mousedown', ({ target }) => {
    if (!fixer?.contains(target)) closeFix();
  });
  document.addEventListener('keydown', ({ key }) => {
    if (key === 'Escape') closeFix();
  });

  // Computed on the server from the other fields (`schema.inter`): shown, never set by hand.
  const CALC = new Set(['is_intermediary']);

  // A contact of the parse → its chat: "@nick" (the backend's mark of a Telegram nick) and t.me/… — Telegram, a phone —
  // WhatsApp, in full international form (a Russian 8… is 7…). Anything else (a nick of an unknown messenger, an
  // email) stays text.
  function chat(contact) {
    const tg = contact.match(/^(?:@|(?:https?:\/\/)?t\.me\/)(\w+)$/)?.[1];
    if (tg) return `https://t.me/${tg}`;
    if (!/^\+?[\d\s()-]{9,}$/.test(contact)) return null;
    const phone = contact.replace(/\D/g, '').replace(/^8(\d{10})$/, '7$1');
    return `https://web.whatsapp.com/send/?phone=${phone}&type=phone_number`;
  }

  // The contacts of a tag, by commas, each one a link to its chat. A click on a link opens it, the rest of the tag fixes.
  function chats(tag) {
    return tag.split(', ').flatMap((contact, i) => {
      const href = chat(contact);
      let res = contact;
      if (href) {
        res = Object.assign(el('a', '', contact), { href, title: href, target: '_blank', rel: 'noopener' });
        res.onclick = (e) => e.stopPropagation();
      }
      return i ? [', ', res] : [res];
    });
  }

  function slot(ad, field) {
    const tag = ad.tags?.[field];
    // No parse, no field to set: the fix would make one out of nothing. A name in place of a value is faint, also where
    // it can't be set (the empty condition #0).
    const res = el('span', tag ? '' : 'blank', tag ?? (ad.at && ad.names?.[field]));
    res.dataset.field = field;
    res.title = res.textContent;
    if (tag && field === 'contact') res.replaceChildren(...chats(tag));
    res.classList.toggle('pending', !!(tag && ad.pending));
    res.classList.toggle('off', !!(tag && ad.offs?.includes(field))); // false: «нет» видно и без текста
    if (ad.cond && res.textContent && !CALC.has(field)) {
      res.classList.add('fix');
      res.onclick = () => fix(res, ad, field);
    }
    return res;
  }

  // The ATMs of an ad with cash by QR (`atm` of ad-tags; null: not such an ad) — required: till one is set the line
  // says so in red. A click opens their form, the whole list at once: bank, from what sum, how much cash is left, the
  // rate and how it's set (none: the ad's own).
  async function atmForm(anchor, ad) {
    const { pop, note, place } = popover(anchor);
    const { data, error } = await api(`/ext/atm-opts?host=${encodeURIComponent(ad.host)}&id=${ad.id}`);
    note.textContent = error ?? '';
    if (!data) return;
    const form = el('form');
    const list = form.appendChild(el('div', 'lines'));
    const select = (opts, value, none) => {
      const res = el('select');
      if (none) res.append(new Option(none, ''));
      for (const [v, label] of Object.entries(opts)) res.append(new Option(label, v));
      res.value = value ?? '';
      return res;
    };
    const num = (value, placeholder, step) =>
      Object.assign(el('input'), { type: 'number', min: 0, step, value: value ?? '', placeholder, title: placeholder });
    const line = (l = {}) => {
      const row = list.appendChild(el('div', 'line'));
      // empty sums are the ad's: its min and max limits (`AtmOffer.replace`), as an empty kind is its rate
      const [min, amount] = [num(l.min_limit, 'от: мин.', 1), num(l.amount, 'ост.: макс.', 1)];
      const rate = num(l.rate, 'курс', 'any');
      const typ = select(data.typs, l.typ, 'курс объявы');
      typ.onchange = () => {
        rate.required = !!typ.value; // the rate goes with its kind
        rate.disabled = !typ.value;
      };
      typ.onchange();
      const drop = el('button', 'drop', '×');
      drop.type = 'button';
      drop.onclick = () => row.remove();
      row.append(select(data.banks, l.pm ?? Object.keys(data.banks)[0]), min, amount, rate, typ, drop);
    };
    (data.lines.length ? data.lines : [{}]).forEach(line);
    const more = form.appendChild(el('button', '', '+ банкомат'));
    more.type = 'button';
    more.onclick = () => line();
    form.appendChild(el('button', '', 'OK'));
    form.onsubmit = (e) => {
      e.preventDefault();
      const lines = [...list.children].map((row) => {
        const [pm, min, amount, rate, typ] = row.querySelectorAll('select, input');
        const sum = (input) => (input.value === '' ? null : +input.value);
        const r = { pm: pm.value, min_limit: sum(min), amount: sum(amount) };
        return typ.value ? { ...r, rate: +rate.value, typ: typ.value } : r;
      });
      save(pop, note, '/ext/atm-offers', { host: ad.host, id: ad.id, lines });
    };
    pop.classList.add('atm');
    pop.replaceChildren(el('i', '', 'Банкоматы'), form, note);
    place();
  }

  function atmLine(row, ad) {
    const isTr = row.tagName === 'TR';
    const res = el(isTr ? 'tr' : 'div', `${BOX} atm`);
    const cell = res.appendChild(el(isTr ? 'td' : 'div'));
    if (isTr) cell.colSpan = row.children.length;
    const tag = cell.appendChild(el('span', 'fix', `🏧 ${ad.atm || 'банкоматы не заданы — заполнить'}`));
    tag.classList.toggle('need', !ad.atm);
    tag.title = tag.textContent;
    tag.onclick = () => atmForm(tag, ad);
    return res;
  }

  // The line is a sibling of the row, not its child: the page owns the row and re-renders it at will. Its left part,
  // under the columns before the payment, is the maker's; the right one, under the payment, the parse's status.
  // The payment does go in its cell, and render() puts it back after each of those re-renders.
  function box(row, ad) {
    const isTr = row.tagName === 'TR';
    const res = el(isTr ? 'tr' : 'div', BOX);
    const part = (span) => {
      const cell = res.appendChild(el(isTr ? 'td' : 'div'));
      if (isTr) cell.colSpan = Math.max(span, 1);
      return cell;
    };
    part(PAYMENT_CELL)
      .appendChild(el('div', 'maker'))
      .append(...MAKER.map((field) => slot(ad, field)));
    part(row.children.length - PAYMENT_CELL).append(status(ad));
    const payment = el('div', `${BOX} payment${BARE(ad) ? ' bare' : ''}`);
    payment.append(...PAYMENT.map((field) => slot(ad, field)));
    (cells(row)?.[PAYMENT_CELL] ?? res).append(payment);
    return res;
  }


  function decorate(row, ad) {
    row.after(box(row, ad), ...(ad.atm != null ? [atmLine(row, ad)] : []), ...(ad.upd ? [source(row, ad)] : []));
  }

  return { api, decorate, closeFix, el, selector: '.' + BOX, get editing() { return !!fixer?.isConnected; } };
}
