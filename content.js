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
  const FILTER = 'xyncFilter'; // localStorage, hook.js reads it at request time
  const MISSES = 20; // × 250 ms: how long a listing's rows are waited for
  const saved = JSON.parse(localStorage.getItem(FILTER));

  let ads = []; // current listing in page order: [{id, nick, src, barred, known, tags, at, cond, pending, offs, upd, masked, txt, names, atm, busy, err}]
  let latest = null; // the same as hook.js gave it
  let listing = 0; // latest listing's number: an older one's late reply must not win
  let timer = 0;
  let misses = 0; // renders since the listing came that didn't find all its rows shown
  let on = false; // a listing's page (hook.js): the exchange changes the currency without a page load
  let count = ''; // what the filter kept
  let error = '';

  // Only about 4 characters fit on the badge: "14/500" would read "4/50", the panel has it all.
  const badge = () => chrome.runtime.sendMessage({ badge: !on ? '' : error ? '!' : count.split('/')[0] });
  function report(text) {
    error = text;
    badge();
  }
  const { api, decorate, selector } = createAdEditor({
    render, report, reload: () => listed(latest),
    gone(ad) {
      alert(`Объява ${ad.id} уже снята с биржи — страница обновится`);
      location.reload();
    },
  });
  const norm = (s) => s.replace(/\s+/g, ' ').trim();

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

  // The page re-renders rows on its own, reusing them for other ads: the only safe state is
  // "rebuilt from scratch". Rows are reused without a new listing too, hence the observer.
  const observer = new MutationObserver(() => {
    timer ||= setTimeout(render, 100);
  });

  function render() {
    timer = 0;
    observer.disconnect(); // our own writes must not wake it
    for (const old of document.querySelectorAll(selector)) old.remove();
    if (!ads.length) return;
    const rows = placed();
    for (const [row, ad] of rows) decorate(row, ad);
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
      ? list.map((a) => ({ host: location.host, id: a.id, nick: norm(a.nick), src: a.src, barred: a.barred, known: a.id in data, ...data[a.id] }))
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
