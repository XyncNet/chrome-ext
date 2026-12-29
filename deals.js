// The deals of our agents, newest first, with the chat of each (`GET /ext/deals`, `/ext/deal-msgs`): an admin sees all
// our agents', anyone else only their own's — the backend decides. Opened from an ad, only those with its maker. The
// API through background.js, as everywhere, files too: they come as data URLs.
(() => {
  const $ = (id) => document.getElementById(id);
  const PAGE = 100;
  const STATUS = {
    created: 'создана',
    paid: 'оплачена',
    completed: 'завершена',
    cancel_requested_by_seller: 'продавец отменяет',
    canceled: 'отменена',
    appealed_by_seller: 'апелляция продавца',
    appealed_by_buyer: 'апелляция покупателя',
    appeal_disputed: 'апелляция оспорена',
  };
  // From an ad (content.js): only the deals with its maker.
  const params = new URLSearchParams(location.search);
  const maker = params.get('ad') ? `&host=${params.get('host')}&ad=${params.get('ad')}` : '';
  if (maker) document.title = `Сделки с ${params.get('nick')} — Xync`;
  let last; // the oldest deal shown: the next page goes before it
  let open = 0; // the deal whose chat is asked for: a late reply of another one must not win

  const el = (tag, className = '', textContent = '') =>
    Object.assign(document.createElement(tag), { className, textContent });
  const when = (sec) => new Date(sec * 1000).toLocaleString('ru-RU', { dateStyle: 'short', timeStyle: 'short' });
  const num = (n, digits) => n?.toLocaleString('ru-RU', { maximumFractionDigits: digits }) ?? '';

  async function api(path) {
    const res = await chrome.runtime.sendMessage({ path }).catch((e) => ({ error: `Xync: ${e.message}` }));
    if (res.error) $('note').textContent = res.status === 401 ? 'Нужен вход в Xync: войдите в панели расширения' : res.error;
    return res;
  }

  const tail = new IntersectionObserver(([e]) => e.isIntersecting && more(), { root: $('list'), rootMargin: '300px' });

  async function more() {
    tail.disconnect();
    const { data } = await api(`/ext/deals?limit=${PAGE}${last ? `&before=${last}` : ''}${maker}`);
    if (!data) return;
    $('note').textContent = data.length || last ? '' : 'Сделок нет';
    for (const d of data) {
      const row = $('rows').appendChild(el('tr'));
      const cells = [
        [when(d.at)],
        [d.ex],
        [d.agent],
        [d.sell ? 'продажа' : 'покупка', d.sell ? 'sell' : 'buy'],
        [`${num(d.amount, 2)} ${d.cur}`, 'num'],
        [`${num(d.qty, 6)} ${d.coin}`, 'num'],
        [d.peer],
        [STATUS[d.status] ?? d.status, d.status],
        [d.msgs || '', 'num'],
      ];
      for (const [text, cls] of cells) row.appendChild(el('td', cls, text));
      row.onclick = () => chat(d, row);
    }
    last = data.at(-1)?.id ?? last;
    // The next page once the bottom comes into view: observed anew after each one, as it may still be in view.
    if (data.length === PAGE) tail.observe($('more'));
  }

  // A file of the chat: a picture in place, anything else a link.
  async function file(m, box) {
    const { data } = await api(`/ext/deal-file?id=${m.id}`);
    if (!data) return box.append(' 📎 не загружен');
    const url = URL.createObjectURL(await (await fetch(data)).blob());
    if (data.startsWith('data:image/')) {
      const img = box.appendChild(el('img'));
      img.src = url;
      img.onclick = () => window.open(url);
    } else Object.assign(box.appendChild(el('a', '', `📎 ${m.file}`)), { href: url, target: '_blank' });
  }

  async function chat(d, row) {
    const me = ++open;
    for (const r of $('rows').children) r.classList.toggle('on', r === row);
    const link = Object.assign(el('a', '', `#${d.exid}`), { href: d.url, target: '_blank' });
    $('head').replaceChildren(`${d.ex} · ${d.agent} ↔ ${d.peer} · `, link);
    $('msgs').replaceChildren(el('div', 'empty', '…'));
    const { data, error } = await api(`/ext/deal-msgs?id=${d.id}`);
    if (me !== open) return;
    if (!data) return $('msgs').replaceChildren(el('div', 'empty', error));
    if (!data.length) return $('msgs').replaceChildren(el('div', 'empty', 'Сообщений нет'));
    $('msgs').replaceChildren(
      ...data.map((m) => {
        const box = el('div', `msg${m.ours ? ' ours' : ''}`, m.txt ?? '');
        box.prepend(el('time', '', [m.ours ? d.agent : d.peer, m.at && when(m.at), m.ours && (m.read ? '✓✓' : '✓')].filter(Boolean).join(' · ')));
        if (m.file) file(m, box);
        return box;
      }),
    );
    $('msgs').scrollTop = $('msgs').scrollHeight;
  }

  more();
})();
