// The Xync API's host is `ENV.API` (env.js): content.js and the panel reach it via this worker's `api()`.
importScripts('env.js');
const ALLOWED_HOSTS = ['www.bybit.com', 'www.htx.com', 'www.poloniex.com', 'www.mexc.com', 'www.okx.cab', 'p2p.binance.com', 'www.binance.com'];

// --- Прокси агента для захвата сессии биржи ---
// Akamai Bot Manager привязывает куку _abck к IP, на котором она снята. api-клиент ходит на биржу
// через прокси агента (agent.proxy или settings.prx), поэтому и браузерный захват должен идти через
// него же — иначе send/code (привязка 2FA/IP ключа) ловит 403. chrome.proxy настраивает ВЕСЬ профиль,
// так что скоупим PAC'ом: через прокси — только хост биржи, остальное DIRECT. Креды прокси Chrome сам
// не шлёт — отдаём их в onAuthRequired. Конфиг держим и в памяти, и в session storage (воркер засыпает).
let PROXY_CFG = null; // {scheme, host, port, username, password, exHost}
// Рехидрация после сна воркера. session storage живёт между снами, но ЧИСТИТСЯ при перезагрузке/обновлении
// расширения и рестарте браузера — а pac_script (scope regular) остаётся применённым на уровне браузера.
// Поэтому: нет конфига → сбрасываем возможный «залипший» прокси, иначе запросы к бирже уходят в мёртвый
// прокси и ловят «Failed to fetch». Есть конфиг → помним его.
chrome.storage.session.get('proxyCfg').then((r) => {
  if (r.proxyCfg) PROXY_CFG = r.proxyCfg;
  else chrome.proxy.settings.clear({ scope: 'regular' }).catch(() => {});
});

function pacFor(cfg) {
  const kind = (cfg.scheme || 'http').toLowerCase().startsWith('socks') ? 'SOCKS5' : 'PROXY';
  // Через прокси — хост биржи И api.ipify.org (чтобы панель могла показать реальный egress-IP захвата
  // и мы убедились, что _abck минтится на IP прокси == IP api-клиента). Остальное — DIRECT.
  return `function FindProxyForURL(url, host){return (host===${JSON.stringify(cfg.exHost)}||host==="api.ipify.org")?${JSON.stringify(
    kind + ' ' + cfg.host + ':' + cfg.port,
  )}:"DIRECT";}`;
}

async function setProxy(cfg) {
  PROXY_CFG = cfg;
  await chrome.storage.session.set({ proxyCfg: cfg });
  await chrome.proxy.settings.set({ value: { mode: 'pac_script', pacScript: { data: pacFor(cfg) } }, scope: 'regular' });
}

async function clearProxy() {
  PROXY_CFG = null;
  await chrome.storage.session.remove('proxyCfg');
  await chrome.proxy.settings.clear({ scope: 'regular' });
}

// Логин на прокси: только наш прокси (details.isProxy) и только когда у конфига есть креды.
chrome.webRequest.onAuthRequired.addListener(
  (details) => {
    if (details.isProxy && PROXY_CFG && PROXY_CFG.username)
      return { authCredentials: { username: PROXY_CFG.username, password: PROXY_CFG.password } };
    return {};
  },
  { urls: ['<all_urls>'] },
  ['blocking'],
);

function updateIcon(tabId, url) {
  try {
    const host = new URL(url).hostname;
    if (ALLOWED_HOSTS.includes(host)) {
      chrome.action.enable(tabId);
    } else {
      chrome.action.disable(tabId);
    }
  } catch {
    chrome.action.disable(tabId);
  }
}

// Disable by default for all tabs
chrome.action.disable();

// The icon opens the side panel: unlike a popup it stays when the focus leaves for Telegram or a
// page, so what's being done in it needs no help from this worker.
chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true });

// When a tab is updated (navigated)
chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  if (changeInfo.url || changeInfo.status === 'complete') {
    updateIcon(tabId, tab.url || '');
  }
});

// When the user switches tabs
chrome.tabs.onActivated.addListener(async (activeInfo) => {
  const tab = await chrome.tabs.get(activeInfo.tabId);
  updateIcon(tab.id, tab.url || '');
});

// HTX signs its OTC API calls with several per-session headers (Vtoken, AppId,
// sign, nonce, ...) that the page's own JS generates and we can't reproduce. So
// instead of rebuilding the request we capture the page's real user/info call —
// method, headers and body — and let the panel replay it verbatim.
const HTX_USERINFO = 'https://www.htx.com/-/x/otc/v1/user/info';

chrome.webRequest.onBeforeRequest.addListener(
  (details) => {
    const raw = details.requestBody?.raw?.[0]?.bytes;
    const body = raw ? new TextDecoder().decode(new Uint8Array(raw)) : null;
    chrome.storage.session.set({ htxBody: body });
  },
  { urls: [HTX_USERINFO + '*'] },
  ['requestBody']
);

chrome.webRequest.onBeforeSendHeaders.addListener(
  (details) => {
    const headers = {};
    for (const h of details.requestHeaders || []) headers[h.name] = h.value;
    chrome.storage.session.set({ htxMethod: details.method, htxHeaders: headers });
  },
  { urls: [HTX_USERINFO + '*'] },
  ['requestHeaders', 'extraHeaders']
);

// Poloniex (a gateway into HTX's P2P book) authenticates by its cookies, but tags every API call with the page's
// device fingerprint headers (vToken, POLO-FINGERPRINT) that its JS computes: we keep the latest ones for the panel.
chrome.webRequest.onBeforeSendHeaders.addListener(
  (details) => {
    const headers = {};
    for (const h of details.requestHeaders || []) headers[h.name.toLowerCase()] = h.value;
    // not every call has both (the site's frame sends some without the fingerprint): only a full one is kept
    if (headers.vtoken && headers['polo-fingerprint']) chrome.storage.session.set({ poloHeaders: headers });
  },
  { urls: ['https://www.poloniex.com/proxy/sapi/*'] },
  ['requestHeaders', 'extraHeaders']
);

// Binance: its cookies are the session, but a private call also wants the page's `csrftoken` and device headers, which
// its JS computes: we keep the latest full set for the panel.
chrome.webRequest.onBeforeSendHeaders.addListener(
  (details) => {
    const headers = {};
    for (const h of details.requestHeaders || []) headers[h.name.toLowerCase()] = h.value;
    if (headers.csrftoken && headers['device-info']) chrome.storage.session.set({ binanceHeaders: headers });
  },
  { urls: ['https://p2p.binance.com/bapi/*', 'https://www.binance.com/bapi/*'] },
  ['requestHeaders', 'extraHeaders']
);

// What Bybit's P2P listing, cut down by content.css, has no use for: not to load it at all.
// Chrome can't match the page's address, so the rules go by tab, and only on requests of Bybit:
// in the same tab on another site they would break its Google login. The rest of Bybit keeps
// its support and popups. Never here: Akamai (/akam and the long random path), finger_device.js,
// t1.js, turingfraud, compliance and anti-phishing are what login and orders rely on; data-core
// and the A/B results too: the page calls the former directly, the latter picks its variant.
const LISTING = /^https:\/\/www\.bybit\.com\/[^/]+\/p2p\/(buy|sell)\//;
const CUT = [
  // trackers
  '||googletagmanager.com^',
  '||analytics.tiktok.com^',
  '||tiktokw.us^',
  '||appsflyersdk.com^',
  '||onelink.me^',
  '||sc-datasink.',
  '||monitor-frontend-collector.',
  '/x-api/data/trace/report',
  // support
  '/static/by-globals/globals.ada.',
  '/static/fe-lib-user-security/ada.',
  '/common-static/cht-static/custom-service-svc/',
  // popups and the Notice dialog: the activity list is what brings it and the banners
  '/x-api/fiat/otc/configuration/activity/list',
  '/x-api/v3/private/popup/config/list',
  '/static/by-globals/globals.campaign.',
  '/static/fe-lib-user-security/campaign.',
  '/static/by-globals/globals.globalPopup.',
  '/static/fe-lib-ujtools/',
  '||pup-resource.',
  // Google's login prompt and web push
  '||accounts.google.com/gsi/',
  '/static/by-globals/globals.googleOneTap.',
  '/static/fe-lib-login/googleOneTap.',
  '/static/by-globals/globals.webPush.',
  // the blocks content.css hides: footer, "Recommended", FAQ, coupon banner
  '/static/by-globals/globals.navFooter.',
  '/static/fe-lib-footer/',
  '/x-api/fiat/otc/item/recommend/online',
  '/x-api/fiat/public/channel/faq-list',
  '/x-api/fiat/otc/user/unlogin/deduction',
];

async function cut(tabId, on) {
  const rules = await chrome.declarativeNetRequest.getSessionRules();
  const tabs = new Set(rules[0]?.condition.tabIds);
  tabs[on ? 'add' : 'delete'](tabId);
  const condition = { tabIds: [...tabs], initiatorDomains: ['www.bybit.com'] };
  await chrome.declarativeNetRequest.updateSessionRules({
    removeRuleIds: rules.map((r) => r.id),
    addRules: tabs.size
      ? CUT.map((urlFilter, i) => ({ id: i + 1, action: { type: 'block' }, condition: { ...condition, urlFilter } }))
      : [],
  });
}

// Every full page load of Bybit: moves within the listing's app don't need the rules changed.
chrome.webRequest.onBeforeRequest.addListener(({ tabId, url }) => void cut(tabId, LISTING.test(url)), {
  urls: ['https://www.bybit.com/*'],
  types: ['main_frame'],
});

// Xync API for content.js, the panel and the deals' window: bound by the page's CORS, content.js can't reach
// api.xync.net itself, this worker can (host_permissions). The login's token comes in the
// `Authorization` response header and is kept here for good: the backend renews an expired
// one by itself.
// A file goes back as a data URL: a message carries JSON only.
const dataUrl = (blob) =>
  new Promise((resolve) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.readAsDataURL(blob);
  });

async function api({ path, body }) {
  const { token } = await chrome.storage.local.get('token');
  const headers = { ...(token && { Authorization: token }), ...(body && { 'content-type': 'application/json' }) };
  try {
    const init = { method: body ? 'POST' : 'GET', headers, body: body && JSON.stringify(body) };
    const res = await fetch(`${(await ENV).API}${path}`, init);
    const auth = res.headers.get('authorization');
    if (auth) await chrome.storage.local.set({ token: auth });
    if (!res.ok) return { status: res.status, error: `Xync ${res.status}: ${await res.text()}` };
    if (!res.headers.get('content-type')?.includes('json')) return { data: await dataUrl(await res.blob()) }; // a file
    const text = await res.text();
    return { data: text && JSON.parse(text) };
  } catch (e) {
    return { error: `Xync: ${e.message}` };
  }
}

chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  if ('badge' in msg) chrome.action.setBadgeText({ tabId: sender.tab.id, text: msg.badge });
  // The deals' window, from the panel (all) or from an ad (its maker's: `?host=&ad=&nick=`): a content script can't
  // open a window, the panel's button comes here too so that both open it alike.
  else if ('deals' in msg) chrome.windows.create({ url: `deals.html${msg.deals}`, type: 'popup', width: 1280, height: 800 });
  else if ('setProxy' in msg) {
    setProxy(msg.setProxy).then(() => reply({ data: true })).catch((e) => reply({ error: e.message }));
    return true;
  } else if ('clearProxy' in msg) {
    clearProxy().then(() => reply({ data: true })).catch((e) => reply({ error: e.message }));
    return true;
  } else if ('okxKey' in msg) {
    // Ключ устройства OKX привязан к cookie devId (её же заголовком devid шлёт сам сайт). Храним по devId:
    // панель возьмёт пару именно для устройства текущей сессии.
    chrome.cookies
      .get({ url: 'https://www.okx.cab/', name: 'devId' })
      .then(async (cookie) => {
        const devid = cookie && decodeURIComponent(cookie.value);
        if (devid) await chrome.storage.local.set({ [`okxDevice:${devid}`]: { devid, ...msg.okxKey } });
        reply({ data: Boolean(devid) });
      })
      .catch((e) => reply({ error: e.message }));
    return true;
  } else {
    api(msg).then(reply);
    return true; // the reply is async
  }
});
