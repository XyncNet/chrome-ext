// On the P2P pages of Bybit (USDT/RUB), HTX and Poloniex (USDT/RUB, USDT/THB): shows what Xync knows of an ad's condition,
// each parsed field in a place of its own: the maker's in a line under the ad, on the left, under the nick; the
// condition's own in the page's payment cell, instead of its methods, with a button to get what's missing under it.
// Keeps the filter set in the panel (filter.js). Anyone sees the fields the parse has missed, faintly: a click sets any
// field; a parse of a non-admin the admin hasn't approved yet has dashed tags. Everyone also sees the condition's
// id and text and reads the ad from the exchange again: an admin differs only in that their parse and fixes stand at
// once.
// Ads come from hook.js, which also applies the filter to the page; the backend is reached
// through background.js (the page's CORS binds content scripts) and needs a Xync login.
// The outcome goes on the extension's badge: how many the filter kept, "!" on an error, whose
// text the panel shows. An error stays till the page reloads.
(() => {
  const BOX = 'xync-tags';
  const FIX = 'xync-fix';
  const FILTER = 'xyncFilter'; // localStorage, hook.js reads it at request time
  const NO_LOGIN = 'Нужен вход в Xync';
  const FRESH = 300; // s: a parse this young isn't offered again
  const STATUS = 'status';
  const MISSES = 20; // × 250 ms: how long a listing's rows are waited for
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
  const saved = JSON.parse(localStorage.getItem(FILTER));

  let ads = []; // current listing in page order: [{id, nick, src, barred, known, tags, at, cond, pending, offs, upd, masked, txt, names, atm, busy, err}]
  let latest = null; // the same as hook.js gave it
  let listing = 0; // latest listing's number: an older one's late reply must not win
  let timer = 0;
  let misses = 0; // renders since the listing came that didn't find all its rows shown
  let on = false; // a listing's page (hook.js): the exchange changes the currency without a page load
  let count = ''; // what the filter kept
  let error = '';
  let fixer; // the open fix of a tag

  // Only about 4 characters fit on the badge: "14/500" would read "4/50", the panel has it all.
  const badge = () => chrome.runtime.sendMessage({ badge: !on ? '' : error ? '!' : count.split('/')[0] });
  function report(text) {
    error = text;
    badge();
  }
  async function api(path, body) {
    // Chrome ends a worker that's been waiting for 5 minutes: then there's no reply at all.
    const res = await chrome.runtime.sendMessage({ path, body }).catch((e) => ({ error: `Xync: ${e.message}` }));
    if (res.error) report(res.status === 401 ? NO_LOGIN : res.error);
    return res;
  }
  const norm = (s) => s.replace(/\s+/g, ' ').trim();
  const el = (tag, className = '', textContent = '') =>
    Object.assign(document.createElement(tag), { className, textContent });

  // Bybit's class names are hashed and change, so rows are found by content: a listing's
  // nicks sit in the DOM in text nodes, and the row is what holds them inside the list.
  // → [[row, ad]]. A maker with several ads: same order in the listing and on the page.
  function placed() {
    const nicks = new Set(ads.map((a) => a.nick));
    const hits = [];
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) {
      const hit = walker.currentNode;
      // A nick in a block content.css hides isn't a row: its ad would take the row's tags.
      if (nicks.has(norm(hit.nodeValue)) && hit.parentElement.checkVisibility()) hits.push(hit);
    }
    if (!hits.length) return [];

    // The list is the deepest ancestor of most hits: a nick elsewhere on the page can't shift it.
    const counts = new Map();
    for (const hit of hits)
      for (let n = hit.parentElement; n; n = n.parentElement) counts.set(n, (counts.get(n) || 0) + 1);
    let list = hits[hits.length >> 1].parentElement;
    while (list && (counts.get(list) < 2 || counts.get(list) * 2 <= hits.length)) list = list.parentElement;

    const rowOf = (hit) => {
      if (!list) return hit.parentElement.closest('tr, .otc-trade-list') ?? hit.parentElement; // the only row: nothing to compare with
      let node = hit;
      while (node.parentElement !== list) node = node.parentElement;
      return node;
    };

    const queue = Object.groupBy(ads, (a) => a.nick);
    const rows = new Set();
    const res = [];
    for (const hit of hits) {
      if (list && !list.contains(hit)) continue;
      const row = rowOf(hit);
      if (rows.has(row)) continue; // a nick shown twice in one row
      rows.add(row);
      const ad = queue[norm(hit.nodeValue)]?.shift();
      if (ad) res.push([row, ad]);
    }
    return res;
  }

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
    render();
    const load = path === '/ext/ad-load' && ad.src; // an ad the backend doesn't know: where it's to be found
    const { status, error } = await api(path, { host: location.host, id: ad.id, ...load });
    // 410: the ad is gone from the exchange — say so, and read the page again: the row is stale
    if (status === 410) {
      alert(`Объява ${ad.id} уже снята с биржи — страница обновится`);
      return location.reload();
    }
    ad.busy = false;
    ad.err = error;
    if (error) return render();
    report('');
    listed(latest);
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
    const query = new URLSearchParams({ host: location.host, ad: ad.id, nick: ad.nick });
    cell.appendChild(el('button', '', 'сделки')).onclick = () => chrome.runtime.sendMessage({ deals: `?${query}` });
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
      pop.style.left = `${scrollX + Math.min(left, innerWidth - pop.offsetWidth - 16)}px`;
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
    listed(latest);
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
    const { data, error } = await api(`/ext/atm-opts?host=${location.host}&id=${ad.id}`);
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
      save(pop, note, '/ext/atm-offers', { host: location.host, id: ad.id, lines });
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

  // The page re-renders rows on its own, reusing them for other ads: the only safe state is
  // "rebuilt from scratch". Rows are reused without a new listing too, hence the observer.
  const observer = new MutationObserver(() => {
    timer ||= setTimeout(render, 100);
  });

  function render() {
    timer = 0;
    observer.disconnect(); // our own writes must not wake it
    for (const old of document.querySelectorAll(`.${BOX}`)) old.remove();
    if (!ads.length) return;
    const rows = placed();
    for (const [row, ad] of rows)
      row.after(box(row, ad), ...(ad.atm != null ? [atmLine(row, ad)] : []), ...(ad.upd ? [source(row, ad)] : []));
    observer.observe(document.body, { childList: true, subtree: true, characterData: true });
    // HTX fills its rows hidden and then shows them by a style, which the observer doesn't watch: it would wake on
    // every hover. So a listing not all found is looked for again, for a few seconds.
    if (rows.length < ads.length && ++misses < MISSES) timer ||= setTimeout(render, 250);
  }

  async function listed(list) {
    const me = ++listing;
    latest = list;
    misses = 0;
    on = !!list;
    badge();
    const ids = list?.map((a) => a.id) ?? [];
    const fast = list?.filter((a) => a.fast).map((a) => a.id);
    const { data } = ids.length ? await api('/ext/ad-tags', { host: location.host, ids, fast }) : {};
    if (me !== listing) return;
    // No reply is no news of these ads, not that the backend doesn't know them.
    ads = data
      ? list.map((a) => ({ id: a.id, nick: norm(a.nick), src: a.src, barred: a.barred, known: a.id in data, ...data[a.id] }))
      : [];
    render();
  }

  async function filter({ xyncBook, ids, fast }) {
    on = true;
    count = '…';
    badge();
    const { data } = await api('/ext/ad-tags', { host: location.host, ids, fast, ...saved });
    window.postMessage({ xyncKept: xyncBook, ids: data ? Object.keys(data) : null }, location.origin);
    count = data ? `${Object.keys(data).length}/${ids.length}` : '';
    badge();
  }

  window.addEventListener('message', ({ source, data }) => {
    if (source !== window || !data) return;
    if (data.xyncAds !== undefined) listed(data.xyncAds);
    if (data.xyncBook) filter(data);
    if (data.xyncFail) report(data.xyncFail);
  });

  // Ages grow with no change on the page.
  setInterval(render, 60000);

  // The panel asks for the state or sets a new filter: a change reloads the page, as its list
  // can't be re-requested from outside, and hook.js applies the filter to what it requests next.
  chrome.runtime.onMessage.addListener((msg, _sender, reply) => {
    if ('badge' in msg) return; // for the panel, the listener is any page's
    if (!msg.filter) reply({ on, filter: saved, error, count });
    else {
      const { only, skip } = msg.filter;
      if (Object.keys({ ...only, ...skip }).length) localStorage.setItem(FILTER, JSON.stringify(msg.filter));
      else localStorage.removeItem(FILTER);
      reply();
      location.reload();
    }
  });
})();
