// Runs in the page's MAIN world: only here are the page's own fetch/XHR visible.
// Hands the ad list the exchange's P2P page loads over to content.js (isolated world). With a Xync
// filter on, also swaps that list in the response, so the page renders the result itself: rows,
// pagination and "Buy" stay its own. Ad ids go as strings: Bybit's don't fit a JS number.
(() => {
  // What differs per exchange: where the listing comes from and how its request and reply are built.
  // `pos`: the page and its size the page asked for; `at`: the same request for another page.
  const EXES = {
    'www.bybit.com': {
      ads: /\/otc\/item\/online/,
      page: /^\/[^/]+\/p2p\/(buy|sell)\/USDT\/RUB\b/,
      size: 300, // Bybit's maximum, 301 is refused (912120002)
      items: (d) => d?.result?.items,
      count: (d) => d.result.count,
      with: (d, items, count) => ({ ...d, result: { ...d.result, count, items } }),
      pos: (call) => JSON.parse(call.body),
      at: (call, page, size) => ({ ...call, body: JSON.stringify({ ...JSON.parse(call.body), page: `${page}`, size: `${size}` }) }),
      // What the backend needs to read an ad it doesn't know from Bybit: its maker (masked: userId is
      // "0") and its direction. Bybit gives an ad's details to its owner alone. `fast`: "Fast release"
      // of an ad that sells, "Fast payment" of one that buys: the page reads just that flag.
      ad: (a) => ({
        nick: a.nickName,
        fast: a.side ? a.latestReleaseTimeHighlight : a.latestPayTimeHighlight,
        src: { maker: +a.userId ? a.userId : a.userMaskId, coin: a.tokenId, cur: a.currencyId, sell: !!a.side },
      }),
    },
    'www.htx.com': {
      // `seaViewRoom` is another block of the page, a list of its own, mostly empty
      ads: /\/otc\/v1\/data\/trade-market\?(?!.*seaViewRoom)/,
      page: /^\/[^/]+\/fiat-crypto\/c2c-common\/(buy|sell)-usdt-(rub|thb)\b/,
      size: 10, // HTX's page is 10 whatever is asked
      items: (d) => (Array.isArray(d?.data) ? d.data : undefined),
      count: (d) => d.totalCount,
      with: (d, items, count) => ({ ...d, data: items, totalCount: count, totalPage: Math.ceil(count / d.pageSize) }),
      pos: (call, d) => ({ page: +new URL(call.url, location.origin).searchParams.get('currPage') || 1, size: d.pageSize }),
      at: (call, page) => {
        const url = new URL(call.url, location.origin);
        url.searchParams.set('currPage', page);
        return { ...call, url: url.href };
      },
      // `barred`: the maker's requirement shuts out this viewer (his region etc): HTX shows "Requirement Attached"
      // instead of "Buy" (bit 8 of `takerLimit`, the viewer's own; the rest of its bits are what the viewer lacks),
      // and gives an agent of the same kind no condition either.
      ad: (a) => ({
        nick: a.userName,
        fast: false,
        barred: !!(a.takerLimit & 8),
        src: { maker: `${a.uid}`, coin: `${a.coinId}`, cur: `${a.currency}`, sell: !!a.tradeType },
      }),
    },
    // A gateway into HTX's book: the same ads, makers and ids (the backend maps the host), its own API and page.
    'www.poloniex.com': {
      ads: /\/otc\/advertisement\/public\/list\?/,
      page: /^\/[^/]+\/p2p\/markets\/(buy|sell)\/usdt-(rub|thb)\b/i,
      size: 10, // the page is 10 whatever is asked
      items: (d) => (Array.isArray(d?.data?.list) ? d.data.list : undefined),
      count: (d) => d.data.count,
      with: (d, items, count) => ({ ...d, data: { ...d.data, list: items, count } }),
      pos: (call, d) => ({ page: +new URL(call.url, location.origin).searchParams.get('page') || 1, size: d.data.pageSize }),
      at: (call, page) => {
        const url = new URL(call.url, location.origin);
        url.searchParams.set('page', page);
        return { ...call, url: url.href };
      },
      // `tradeType` 2: the maker sells; `takerLimit` as HTX's
      ad: (a) => ({
        nick: a.userName,
        fast: false,
        barred: !!(a.takerLimit & 8),
        src: { maker: `${a.uid}`, coin: `${a.cryptoAssetId}`, cur: `${a.quoteAssetId}`, sell: a.tradeType === 2 },
      }),
    },
  };
  const ex = EXES[location.host];
  if (!ex) return;
  const FILTER = 'xyncFilter'; // localStorage: set by content.js, readable here synchronously
  const BOOK_MAX = 600; // the backend loads the first 500, further ads have no parse anyway
  const BOOK_PAR = 5; // pages asked at once: HTX's are of 10 ads
  const BOOK_TTL = 60000; // page turns and the page's refreshes reuse the filtered book

  const pageFetch = window.fetch;
  const onPage = () => ex.page.test(location.pathname);
  const filtering = () => onPage() && !!localStorage.getItem(FILTER);
  const post = (msg) => window.postMessage(msg, location.origin);
  const ad = (a) => ({ id: `${a.id}`, ...ex.ad(a) });

  function forward(body) {
    try {
      const items = ex.items(typeof body === 'string' ? JSON.parse(body) : body);
      if (items) post({ xyncAds: onPage() ? items.map(ad) : null });
    } catch {} // not json (WAF page etc): nothing to show
  }

  // The whole listing under the page's own request, by its session and headers (the page waits
  // for it all): the first page tells how many there are, the rest are asked a few at once.
  async function book(call) {
    const get = async (page) => {
      const { url, method, headers, body } = ex.at(call, page, ex.size);
      const res = await pageFetch(url, { method, headers, body, credentials: 'include' });
      if (!res.ok) throw new Error(`${location.host} ${res.status}`);
      const data = await res.json();
      const items = ex.items(data);
      if (!items) throw new Error(`${location.host}: ${data.ret_msg ?? data.message}`);
      return [items, data];
    };
    const [items, first] = await get(1);
    const pages = items.length ? Math.ceil(Math.min(ex.count(first), BOOK_MAX) / items.length) : 1;
    for (let page = 2; page <= pages; page += BOOK_PAR) {
      const next = Array.from({ length: Math.min(BOOK_PAR, pages - page + 1) }, (_, i) => get(page + i));
      for (const [more] of await Promise.all(next)) items.push(...more);
    }
    return items;
  }

  // → the ads that pass the filter, decided by the backend through content.js; null: it
  // failed, and content.js has said why.
  let asks = 0;
  const kept = (items) =>
    new Promise((done) => {
      const id = ++asks;
      const onReply = ({ source, data }) => {
        if (source !== window || data?.xyncKept !== id) return;
        window.removeEventListener('message', onReply);
        done(data.ids && items.filter((a) => data.ids.includes(`${a.id}`)));
      };
      window.addEventListener('message', onReply);
      const ads = items.map(ad);
      post({ xyncBook: id, ids: ads.map((a) => a.id), fast: ads.filter((a) => a.fast).map((a) => a.id) });
    });

  let memo = {};
  function matching(call) {
    const { url, body } = ex.at(call, 0, 0);
    const key = JSON.stringify([localStorage.getItem(FILTER), url, body]);
    if (memo.key !== key || Date.now() - memo.at > BOOK_TTL)
      memo = { key, at: Date.now(), ads: book(call).then(kept) };
    return memo.ads;
  }

  // → the response body the page gets: the filtered book's page, or `text` if that failed or
  // it's no listing (a refusal of the page's own request).
  async function rewrite(call, text) {
    try {
      const data = JSON.parse(text);
      if (!ex.items(data)) return text;
      const ads = await matching(call);
      if (!ads) {
        memo = {};
        return text;
      }
      const { page, size } = ex.pos(call, data);
      return JSON.stringify(ex.with(data, ads.slice((page - 1) * size, page * size), ads.length));
    } catch (e) {
      memo = {};
      post({ xyncFail: e.message });
      return text;
    }
  }

  const { open, send, setRequestHeader } = XMLHttpRequest.prototype;
  const calls = new WeakMap(); // ads XHR → {method, url, headers, body, held, done}

  XMLHttpRequest.prototype.open = function (method, url) {
    if (ex.ads.test(url)) {
      const call = { method, url: String(url), headers: {} };
      calls.set(this, call);
      // All added before the page's own handlers, so these can withhold events from them;
      // this one goes first: the withholding stops all that come after it.
      this.addEventListener('loadend', () => settle(this, call));
      for (const type of ['readystatechange', 'load', 'loadend'])
        this.addEventListener(type, (e) => {
          if (!call.held) return;
          e.stopImmediatePropagation();
          call.held.add(type);
        });
    }
    return open.apply(this, arguments);
  };

  XMLHttpRequest.prototype.setRequestHeader = function (name, value) {
    const call = calls.get(this);
    if (call) call.headers[name] = value;
    return setRequestHeader.apply(this, arguments);
  };

  XMLHttpRequest.prototype.send = function (body) {
    const call = calls.get(this);
    if (call) {
      call.body = body ?? undefined;
      if (filtering()) call.held = new Set();
    }
    return send.apply(this, arguments);
  };

  // The filter's answer is async and a finished XHR can't wait, so its events are held till
  // it's in, then replayed with the swapped body.
  async function settle(xhr, call) {
    if (call.done) return; // our own replay
    call.done = true;
    if (!call.held) return forward(xhr.response);
    const raw = xhr.response;
    const text = await rewrite(call, typeof raw === 'string' ? raw : JSON.stringify(raw));
    Object.defineProperty(xhr, 'responseText', { get: () => text });
    Object.defineProperty(xhr, 'response', { get: () => (xhr.responseType === 'json' ? JSON.parse(text) : text) });
    const events = [...call.held];
    call.held = null;
    for (const type of events) xhr.dispatchEvent(new Event(type));
    forward(text);
  }

  window.fetch = function (input, init) {
    const url = String(input?.url ?? input);
    if (!ex.ads.test(url)) return pageFetch.apply(this, arguments);
    const req = input instanceof Request ? input.clone() : null;
    const res = pageFetch.apply(this, arguments);
    return res.then(async (r) => {
      const text = await r.clone().text();
      if (!filtering()) {
        forward(text);
        return r;
      }
      const method = init?.method ?? req?.method ?? 'GET';
      const headers = Object.fromEntries(new Headers(init?.headers ?? input.headers));
      const body = init?.body ?? ((await req?.text()) || undefined);
      const out = await rewrite({ method, url, headers, body }, text);
      forward(out);
      return out === text ? r : new Response(out, r);
    });
  };
})();
