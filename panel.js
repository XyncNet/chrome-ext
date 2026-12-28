// API-auth fields an agent needs on top of the web-session cookies. The backend
// (POST /public/set-agent) reports which are still missing in its `need` reply;
// we render an input per missing field and merge what the admin types into the
// `auth` of the next request.
const AUTH_FIELDS = ['key', 'sec', '2fa', 'pass'];
const AUTH_LABELS = { key: 'API key', sec: 'API secret', pass: 'Password', '2fa': '2FA secret' };

// A known OTC page whose JS issues the signed user/info request we need to
// capture. If nothing was captured yet we navigate the tab here ourselves
// instead of asking the admin to do it by hand.
const HTX_OTC_URL = 'https://www.htx.com/en-us/fiat-crypto/c2c-common/buy-usdt-rub';

// Drive the page to emit a fresh, signed user/info request (caught by
// background.js) and wait until it lands in session storage. Returns the
// captured {htxMethod, htxHeaders, htxBody}; throws if it never shows up.
async function ensureHtxCapture(tab) {
  let cap = await chrome.storage.session.get(['htxMethod', 'htxHeaders', 'htxBody']);
  if (cap.htxHeaders) return cap;

  statusEl.textContent = 'Открываю страницу OTC HTX…';
  await chrome.tabs.update(tab.id, { url: HTX_OTC_URL });

  const deadline = Date.now() + 20000;
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 400));
    cap = await chrome.storage.session.get(['htxMethod', 'htxHeaders', 'htxBody']);
    if (cap.htxHeaders) return cap;
  }
  throw new Error('Не удалось перехватить запрос HTX — войдите в аккаунт и повторите');
}

const statusEl = document.getElementById('status');
const authBox = document.getElementById('auth');
const btn = document.getElementById('send');
const AKAMAI_COOKIES = ['_abck', 'bm_sz', 'ak_bmsc', 'bm_sv', 'bm_mi'];

const fail = (txt) => {
  statusEl.textContent = `⚠ ${txt}`;
};

// values the admin typed into the rendered auth inputs (non-empty only)
function collectAuth() {
  const extra = {};
  for (const f of AUTH_FIELDS) {
    const inp = document.getElementById('auth-' + f);
    if (inp && inp.value.trim()) extra[f] = inp.value.trim();
  }
  return extra;
}

// render an input for each missing field, preserving anything already typed
function renderAuthInputs(need) {
  const typed = collectAuth();
  authBox.innerHTML = '';
  for (const f of need) {
    const inp = document.createElement('input');
    inp.id = 'auth-' + f;
    inp.type = f === 'key' ? 'text' : 'password';
    inp.placeholder = AUTH_LABELS[f] || f;
    if (typed[f]) inp.value = typed[f];
    if (inp.type !== 'password') { authBox.appendChild(inp); continue; }
    const eye = document.createElement('button');
    eye.type = 'button';
    eye.className = 'eye';
    eye.textContent = '👁';
    eye.title = 'Показать / скрыть';
    eye.onclick = () => { inp.type = inp.type === 'password' ? 'text' : 'password'; };
    const wrap = document.createElement('div');
    wrap.className = 'pw';
    wrap.append(inp, eye);
    authBox.appendChild(wrap);
  }
}

// --- Bybit agent setup (Google 2FA, then the RSA API key), driven entirely from the extension ---
// set-agent starts the next missing step server-side and, when the exchange e-mailed/SMS'd a code,
// returns it as `code` {op, via, sent_to}. We show a 6-digit input and POST it to /public/agent-code;
// the server verifies the step and immediately starts the following one (`next`, another code). After
// the 2FA bind it also returns the new secret + a ready QR of its otpauth:// URI, which stays shown so
// the admin can mirror the same 2FA into their own authenticator.
const gaBox = document.getElementById('ga');
const gaMsg = document.getElementById('ga-msg');
const gaCode = document.getElementById('ga-code');
const gaSubmit = document.getElementById('ga-submit');
const gaQr = document.getElementById('ga-qr');
const STEP_TXT = { ga: 'привязки Google 2FA', key: 'создания API-ключа' };
let gaCtx = null; // {host, uid} of the agent being set up — for the code-submit click

function showCode(step, keepQr = false) {
  if (!keepQr) gaQr.innerHTML = '';
  gaBox.hidden = false;
  // step.wait > 0 (cool_down): письма ещё нет — Bybit не шлёт новый код, пока не истечёт окно (бывает на коде ключа
  // сразу после кода 2FA). Показываем обратный отсчёт и по нулю дёргаем /public/agent-resend — тогда придёт письмо.
  if (step.wait > 0) return countdownThenResend(step);
  gaCode.value = '';
  gaCode.hidden = gaSubmit.hidden = false;
  const to = step.sent_to ? ` на ${step.sent_to}` : '';
  gaMsg.textContent = `Для ${STEP_TXT[step.op] || step.op} Bybit выслал код${to}. Введите его:`;
  gaCode.focus();
}

function countdownThenResend(step) {
  gaCode.hidden = gaSubmit.hidden = true;
  const what = STEP_TXT[step.op] || step.op;
  let n = step.wait;
  const tick = async () => {
    if (n > 0) {
      gaMsg.textContent = `Код для ${what} можно запросить через ${n} с…`;
      n -= 1;
      setTimeout(tick, 1000);
      return;
    }
    gaMsg.textContent = `Запрашиваю код для ${what}…`;
    try {
      const { data, error } = await chrome.runtime.sendMessage({ path: '/public/agent-resend', body: gaCtx });
      if (error) throw new Error(error);
      if (!data.ok) {
        gaMsg.textContent = `✗ ${data.err || 'не удалось выслать код'}`;
        return;
      }
      showCode(data.next, true); // wait 0 → ввод; снова >0 → ещё отсчёт
    } catch (err) {
      gaMsg.textContent = `✗ ${err.message}`;
    }
  };
  tick();
}

gaSubmit.addEventListener('click', async () => {
  if (!gaCtx) return;
  const code = gaCode.value.trim();
  if (!/^\d{6}$/.test(code)) {
    gaMsg.textContent = 'Код — 6 цифр из письма.';
    return;
  }
  gaSubmit.disabled = true;
  gaMsg.textContent = 'Проверяю код…';
  try {
    const { data, error } = await chrome.runtime.sendMessage({ path: '/public/agent-code', body: { ...gaCtx, code } });
    if (error) throw new Error(error);
    if (!data.ok) {
      gaMsg.textContent = `✗ ${data.err || 'неверный код'} — попробуйте ещё раз`;
      return;
    }
    if (data.qr) {
      // 2FA bound — QR + secret stay shown for the admin to mirror the 2FA locally
      const img = document.createElement('img');
      img.src = data.qr;
      img.alt = '2FA QR';
      const sec = document.createElement('code');
      sec.textContent = data.secret;
      const cap = document.createElement('div');
      cap.textContent = 'Google 2FA привязан. Продублировать себе — отсканируйте QR или введите секрет:';
      gaQr.append(cap, img, sec);
    }
    if (data.next) return showCode(data.next, true); // next step (API key) already sent its code
    gaCode.hidden = gaSubmit.hidden = true;
    gaMsg.textContent = data.err ? `✗ ${data.err}` : '✓ Агент настроен: Google 2FA и API-ключ есть.';
  } catch (err) {
    gaMsg.textContent = `✗ ${err.message}`;
  } finally {
    gaSubmit.disabled = false;
  }
});

btn.addEventListener('click', async () => {
  try {
    btn.disabled = true;
    statusEl.textContent = 'Working...';

    // Get active tab
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });

    const host = new URL(tab.url).hostname
    const extra = collectAuth();  // key/sec/2fa the admin may have entered
    let payload = {}
    let egressNote = "";  // IP, с которого реально ушёл захват (через прокси агента) — для Bybit
    if (host === 'www.bybit.com') {
      // Bybit: веб-сессия — это secure-token + deviceId, но send/code (привязка 2FA, IP ключа)
      // сидит за Akamai Bot Manager, который пускает только с живыми Akamai-куками
      // _abck/bm_sz/ak_bmsc/bm_sv/bm_mi. Берём их все; обязателен лишь secure-token, остальные — если есть.
      // _by_l_g_d — значение заголовка `guid`, которым сайт шлёт все x-api; by_token_print/isLogin — device-print
      // и флаг логина, их браузер тоже шлёт в send/code (не Akamai, кладутся в jar)
      const names = ['secure-token', 'deviceId', '_by_l_g_d', 'by_token_print', 'isLogin', '_abck', 'bm_sz', 'ak_bmsc', 'bm_sv', 'bm_mi'];
      const cookies = {};
      for (const name of names) {
        const c = await chrome.cookies.get({ url: tab.url, name });
        if (c) cookies[name] = c.value;
      }
      if (!cookies['secure-token']) return fail('Cookie "secure-token" not found');
      // personal/info идёт через прокси агента (PAC скоупит только bybit.com). Если прокси МЁРТВ (сменили/
      // сдох) и залип — этот запрос падает «Failed to fetch», а переармить на живой неоткуда (это ниже).
      // Поэтому при падении сбрасываем залипший прокси и повторяем напрямую: uid получим, а /agent-proxy
      // ниже заармит актуальный живой прокси и попросит F5.
      const fetchProfile = async () =>
        (await (await fetch("https://www.bybit.com/x-api/fiat/otc/user/personal/info", { method: "POST" })).json())["result"];
      let profile;
      try {
        profile = await fetchProfile();
      } catch {
        await chrome.runtime.sendMessage({ clearProxy: true });
        profile = await fetchProfile();
      }
      const uid = Number(profile['userId']);
      // Прокси агента: захват Akamai-кук должен идти с того же IP, что и api-клиент, иначе send/code → 403.
      // Каждый раз сверяем с бэкендом (прокси агента мог смениться): если он отличается от уже включённого
      // (или не включён) — включаем и просим обновить страницу, чтобы _abck переснялся на нужном IP; на
      // повторный клик (тот же прокси уже включён) снимаем куки сразу. Прокси сняли у агента — выключаем.
      const { data: cfg, error: ce } = await chrome.runtime.sendMessage({ path: `/public/agent-proxy?host=${host}&uid=${uid}` });
      if (ce) throw new Error(ce);
      const armed = (await chrome.storage.session.get('proxyCfg')).proxyCfg;
      const same = cfg && armed && armed.exHost === host && armed.host === cfg.host && String(armed.port) === String(cfg.port);
      if (cfg && !same) {
        const { error: pe } = await chrome.runtime.sendMessage({ setProxy: { ...cfg, exHost: host } });
        if (pe) throw new Error(pe);
        // _abck/bm_* Akamai привязывает к IP, на котором их СМИНЧИЛ сенсор. Снятые сейчас — с домашнего IP,
        // а обычный F5 ещё валидную _abck НЕ пересминчивает (оставляет домашнюю) → захват остаётся с домашним
        // IP, и send/code из api (через прокси агента) ловит 403. Удаляем их — тогда перезагрузка (уже через
        // прокси) заставит сенсор выдать свежие на IP прокси, совпадающем с тем, с которого шлёт api-клиент.
        for (const name of AKAMAI_COOKIES) {
          await chrome.cookies.remove({ url: tab.url, name });
        }
        statusEl.textContent = `Прокси ${cfg.host}:${cfg.port} включён для Bybit. Обнови страницу (F5) и нажми ещё раз.`;
        return;
      }
      if (!cfg && armed) await chrome.runtime.sendMessage({ clearProxy: true });
      // send/code Akamai пускает только с ПОДТВЕРЖДЁННОЙ _abck — `<id>~0~…`. Свежая (после F5 / очистки выше) —
      // `~-1~`, пока сенсор не отчитался (его POST'ы, обычно — по движениям мыши на странице); с ней send/code → 403
      // даже с верного IP. Ждём `~0~` и снимаем Akamai-куки заново; не дождались — шлём как есть, но предупреждаем.
      const abckOk = async () => ((await chrome.cookies.get({ url: tab.url, name: '_abck' }))?.value || '').split('~')[1] === '0';
      let akamaiOk = await abckOk();
      for (let i = 0; !akamaiOk && i < 30; i++) {
        statusEl.textContent = 'Жду подтверждения Akamai (_abck)… поводи мышью по странице Bybit';
        await new Promise((r) => setTimeout(r, 500));
        akamaiOk = await abckOk();
      }
      for (const name of AKAMAI_COOKIES) {
        const c = await chrome.cookies.get({ url: tab.url, name });
        if (c) cookies[name] = c.value;
        else delete cookies[name];
      }
      if (!akamaiOk) egressNote += ' · ⚠ Akamai не подтвердил браузер (_abck ~-1~): коды на почту/SMS не уйдут — поводи мышью по странице и нажми ещё раз';
      // bm_mi нужен ТОЛЬКО для send/code (привязка 2FA/ключа), и он короткоживущий. Захват НЕ блокируем из-за него:
      // просто обновление сессии агента кода не шлёт. Если код реально понадобится, а bm_mi/_abck устарели — сервер
      // (_send_code) вернёт просьбу обновить страницу, и она покажется в статусе (err шага настройки).
      // Реальный egress-IP захвата: ipify ходит через тот же прокси (PAC), что и хост биржи, поэтому
      // показывает IP, на котором СЕЙЧАС минтится _abck. Он обязан совпасть с egress api-клиента (PRX),
      // иначе send/code → 403. Если прокси нет — это домашний IP.
      try {
        const ip = (await (await fetch("https://api.ipify.org")).text()).trim();
        egressNote += ` · захват с IP ${ip}`;
      } catch {}
      // UA + client hints (sec-ch-ua*): Akamai ждёт их согласованными с UA, поэтому берём из
      // navigator, а не хардкодим — рассинхрон версии Chrome сам по себе триггерит 403. navigator.userAgent
      // — тот же клиент, что только что сходил fetch'ем выше. sec-fetch-* ставит бэкенд (тип запроса).
      const ua = navigator.userAgentData;
      const hints = ua ? {
        "sec-ch-ua": ua.brands.map((b) => `"${b.brand}";v="${b.version}"`).join(", "),
        "sec-ch-ua-mobile": ua.mobile ? "?1" : "?0",
        "sec-ch-ua-platform": `"${ua.platform}"`,
      } : {};
      payload = {
        host: host,
        uid: uid,
        auth: {cookies, headers: {"user-agent": navigator.userAgent, ...hints}, ...extra},
        profile: {rname: profile['realName'], nick: profile['nickName'], email: profile['email'], cc: profile['kycCountryCode']},
      }
    } else if (host === 'www.htx.com') {
      // HTX: session lives in the HB_SSO cookie, and OTC calls carry several
      // signed headers the page generates. Rather than rebuild them we replay the
      // page's own user/info request, captured by background.js — and if nothing
      // was captured yet we navigate the tab to an OTC page to trigger it.
      const hbSso = await chrome.cookies.get({ url: tab.url, name: 'HB_SSO' });
      if (!hbSso) return fail('Cookie "HB_SSO" not found');
      // replay the page's signed user/info request, navigating to an OTC page
      // ourselves to trigger a fresh capture if we don't have one yet
      const { htxMethod, htxHeaders, htxBody } = await ensureHtxCapture(tab);
      // headers the browser controls itself can't be forwarded via fetch — drop them
      const FORBIDDEN = /^(accept-encoding|accept-charset|access-control|connection|content-length|cookie|date|dnt|expect|host|keep-alive|origin|permissions-policy|proxy-|sec-|referer|te|trailer|transfer-encoding|upgrade|via|user-agent)/i;
      const headers = {};
      for (const [k, v] of Object.entries(htxHeaders)) {
        if (!k.startsWith(':') && !FORBIDDEN.test(k)) headers[k] = v;
      }
      const method = htxMethod || 'GET';
      const res = await fetch("https://www.htx.com/-/x/otc/v1/user/info", {
        method,
        credentials: "include",
        headers,
        body: method === 'GET' || method === 'HEAD' ? undefined : htxBody,
      });
      const json = await res.json();
      const data = json['data'];
      if (!data) throw new Error(`HTX user/info: ${json['message'] || json['msg'] || 'code ' + json['code']}`);
      const vtoken = Object.entries(htxHeaders).find(([k]) => k.toLowerCase() === 'vtoken')?.[1];
      const userAgent = Object.entries(htxHeaders).find(([k]) => k.toLowerCase() === 'user-agent')?.[1];
      payload = {
        host: host,
        uid: Number(data['uid']),
        auth: {cookies: {"HB_SSO": hbSso.value}, headers: {"vtoken": vtoken, "user-agent": userAgent}, ...extra},
        profile: {rname: data['realName'], nick: data['userName']},
      }
    } else if (host === 'www.poloniex.com') {
      // Poloniex: a gateway into HTX's P2P book — the agent is the HTX user `channelUid` (the backend maps the host).
      // The session is the httpOnly POLOSESSID cookie. Every API call of the page also carries its fingerprint
      // headers (vToken, POLO-FINGERPRINT): a private call without them Poloniex takes for a hijack and kills the
      // session. background.js keeps the latest call that has both — none yet: open a P2P page to make one.
      const sess = await chrome.cookies.get({ url: 'https://www.poloniex.com/', name: 'POLOSESSID' });
      if (!sess) return fail('Cookie "POLOSESSID" not found — войдите в Poloniex');
      const full = (h) => h?.vtoken && h['polo-fingerprint'];
      let { poloHeaders } = await chrome.storage.session.get('poloHeaders');
      if (!full(poloHeaders)) {
        statusEl.textContent = 'Открываю P2P Poloniex…';
        await chrome.tabs.update(tab.id, { url: 'https://www.poloniex.com/en/p2p/markets/buy/usdt-rub' });
        for (let i = 0; !full(poloHeaders) && i < 50; i++) {
          await new Promise((r) => setTimeout(r, 400));
          ({ poloHeaders } = await chrome.storage.session.get('poloHeaders'));
        }
        if (!full(poloHeaders)) throw new Error('Не удалось перехватить запрос Poloniex — войдите в аккаунт и повторите');
      }
      const keep = ['vtoken', 'polo-fingerprint', 'x-app-id', 'lang', 'accept-language', 'user-agent'];
      const headers = Object.fromEntries(keep.filter((k) => poloHeaders[k]).map((k) => [k, poloHeaders[k]]));
      const cookies = { POLOSESSID: sess.value };
      const { 'user-agent': _, ...sent } = headers; // the browser sets its own user-agent
      // P2P profile: uid in HTX's book (`channelUid`) and nick; the real (KYC) name, e-mail and country are in the
      // account's profile (`getUserProfile`, which the page itself polls), P2P's has no name
      const get = async (path) => {
        const json = await (await fetch(`https://www.poloniex.com/proxy/sapi/${path}`, { credentials: 'include', headers: sent })).json();
        if (!json['data']) throw new Error(`Poloniex ${path}: ${json['message'] || 'code ' + json['code']} — войдите в аккаунт`);
        return json['data'];
      };
      const p2p = await get('spot/otc/user/userInfo');
      const { kycInfo, accountInfo } = await get('uc/customer/private/v2/getUserProfile');
      payload = {
        host: host,
        uid: Number(p2p['channelUid']),
        auth: { cookies, headers, ...extra },
        profile: { rname: kycInfo?.name, nick: p2p['nickName'], email: accountInfo?.email, cc: kycInfo?.country },
      };
    } else if (host === 'www.okx.cab') {
      // OKX: сессия — кука `token`, JWT, который сайт шлёт обратно заголовком Authorization. Ею одной private-ручки
      // и открываются: ни подписи запроса (X-Client-Signature), ни отпечатка устройства они не требуют — без
      // Authorization 403, с ним одним 200. Срок сессии бэкенд читает из самого JWT (`exp`). Ещё — кука `devId`
      // (веб шлёт её заголовком `devid`): от неё бэкенд считает анти-бот `x-sec-token` (объявы, ордер, отпуск), а
      // токен с чужим устройством OKX отвергает и отзывает сессию.
      const [tok, dev] = await Promise.all(['token', 'devId'].map((name) => chrome.cookies.get({ url: tab.url, name })));
      if (!tok || !dev) return fail(`Cookie "${tok ? 'devId' : 'token'}" not found — войдите в OKX`);
      const authorization = decodeURIComponent(tok.value);
      const devid = decodeURIComponent(dev.value);
      // Ключ устройства (ECDSA P-256): страница держит его в localStorage.ok_ont зашифрованным, а при загрузке
      // расшифровывает и отдаёт в crypto.subtle.importKey("pkcs8", …). okx-hook.js ловит его и кладёт сюда по devId.
      const keyName = `okxDevice:${devid}`;
      let { [keyName]: device } = await chrome.storage.local.get(keyName);
      if (!device?.sec || !device?.pub || device.devid !== devid) {
        statusEl.textContent = 'Загружаю ключ устройства OKX…';
        await chrome.tabs.reload(tab.id);
        for (let i = 0; i < 40 && !(device?.sec && device?.pub && device.devid === devid); i++) {
          await new Promise((r) => setTimeout(r, 400));
          ({ [keyName]: device } = await chrome.storage.local.get(keyName));
        }
        if (!device?.sec || !device?.pub || device.devid !== devid) {
          throw new Error('Не удалось получить ключ устройства OKX — обновите страницу OKX и повторите');
        }
      }
      const get = async (path) => {
        const json = await (await fetch(`https://${host}${path}`, { headers: { authorization } })).json();
        if (!json['data']) throw new Error(`OKX ${path}: ${json['msg'] || json['error_message'] || 'code ' + json['code']} — войдите в аккаунт`);
        return json['data'];
      };
      // Профиль P2P: имя по KYC, ник, страна и `publicUserId` — id мейкера в стакане OKX. Он hex-строкой, а
      // actor.exid числовой — переводим (как маску мейкера Bybit), на бэкенде так же разбирается листинг.
      const p = await get('/v3/c2c/merchant/liteProfile');
      payload = {
        host: host,
        uid: parseInt(p['publicUserId'], 16),
        auth: { headers: { authorization, devid }, ...extra, device: { devid, pub: device.pub, sec: device.sec } },
        profile: { rname: p['realName'], nick: p['nickName'], cc: p['countryId'] },
      };
    } else if (host === 'p2p.binance.com' || host === 'www.binance.com') {
      // Binance: the session is the httpOnly `p20t` cookie (of .binance.com, one for both hosts) plus the page's
      // `csrftoken` and device headers, kept by background.js off its latest call — none yet: open P2P to make one.
      const site = 'https://p2p.binance.com/';
      const cookies = {};
      const names = ['p20t', 'cr00', 'd1og', 'r2o1', 'f30l', 'logined', 'bnc-uuid', 'aws-waf-token', 'BNC_FV_KEY', 'BNC-Location'];
      for (const name of names) {
        const c = await chrome.cookies.get({ url: site, name });
        if (c) cookies[name] = c.value;
      }
      if (!cookies.p20t) return fail('Cookie "p20t" not found — войдите в Binance');
      let { binanceHeaders } = await chrome.storage.session.get('binanceHeaders');
      if (!binanceHeaders) {
        statusEl.textContent = 'Открываю P2P Binance…';
        await chrome.tabs.update(tab.id, { url: `${site}en/fiatOrder` });
        for (let i = 0; !binanceHeaders && i < 50; i++) {
          await new Promise((r) => setTimeout(r, 400));
          ({ binanceHeaders } = await chrome.storage.session.get('binanceHeaders'));
        }
        if (!binanceHeaders) throw new Error('Не удалось перехватить запрос Binance — войдите в аккаунт и повторите');
      }
      const keep = ['csrftoken', 'device-info', 'bnc-uuid', 'fvideo-id', 'fvideo-token', 'clienttype', 'x-passthrough-token',
        'lang', 'c2ctype', 'bnc-location', 'bnc-time-zone', 'user-agent'];
      const headers = Object.fromEntries(keep.filter((k) => binanceHeaders[k]).map((k) => [k, binanceHeaders[k]]));
      const { 'user-agent': _, ...sent } = headers; // the browser sets its own user-agent
      const get = async (path, body) => {
        const init = body && { method: 'POST', body: JSON.stringify(body) };
        const res = await fetch(`${site}bapi/${path}`, {
          ...init, credentials: 'include', headers: { ...sent, 'content-type': 'application/json' },
        });
        const json = await res.json();
        if (!json['data']) throw new Error(`Binance ${path}: ${json['message'] || 'code ' + json['code']} — войдите в аккаунт`);
        return json['data'];
      };
      // the account's numeric id is the agent's uid (P2P knows its users by another one, `userNo`)
      const user = await get('accounts/v1/private/account/get-user-base-info');
      const p2p = await get('c2c/v1/private/c2c/user/base-detail', {});
      // P2P shows the real name to some accounts only; the KYC status always has it
      const { fillInfo } = await get('kyc/v2/private/certificate/user-kyc/current-kyc-status', {});
      const rname = p2p['kycFullName'] || [fillInfo?.firstName, fillInfo?.lastName].filter(Boolean).join(' ');
      payload = {
        host: 'binance.com', // the exchange's host in Xync, whichever of its two the page is on
        uid: Number(user['userId']),
        auth: { cookies, headers, ...extra },
        profile: { rname, nick: p2p['nickname'], email: user['email'], cc: p2p['countryCode'] },
      };
    } else if (host === 'www.mexc.com') {
      // MEXC: the web-session token is the u_id cookie; requests are also tagged
      // with a device fingerprint that lives in the x-mxc-fingerprint cookie and
      // is replayed back as the device-id header. We read both from cookies, then
      // hit two endpoints: P2P user (realName + nickName) and user_info (numeric uid).
      const uId = await chrome.cookies.get({ url: tab.url, name: 'u_id' });
      if (!uId) return fail('Cookie "u_id" not found');
      const fp = await chrome.cookies.get({ url: tab.url, name: 'x-mxc-fingerprint' });
      // chash is not exposed on profile reads (nor in cookies). If MEXC ever sets it
      // as a cookie we forward it; otherwise it stays out until we know its carrier.
      const chash = await chrome.cookies.get({ url: tab.url, name: 'chash' });

      // Profile (realName + nickName) comes from the P2P user endpoint — a plain
      // cookie-authed GET. It carries no numeric id (only a memberId hash)...
      const p2pRes = await fetch("https://www.mexc.com/api/platform/p2p/api/user", {
        method: "GET",
        credentials: "include",
        headers: { "language": "en-US", "x-platform-type": "web", "x-device-id": "unknowndeviceid" },
      });
      const p2pJson = await p2pRes.json();
      const p2p = p2pJson['data'];
      if (!p2p) throw new Error(`MEXC p2p/user: ${p2pJson['msg'] || 'code ' + p2pJson['code']}`);

      // ...so the numeric uid still comes from ucenter/user_info's digitalId
      // (= the trochilus-uid request header).
      const uiRes = await fetch("https://www.mexc.com/ucenter/api/user_info", {
        method: "POST",
        credentials: "include",
        headers: { "ucenter-token": uId.value, "device-id": fp?.value || "", "language": "en-US" },
      });
      const uiJson = await uiRes.json();
      const ui = uiJson['data'];
      if (!ui) throw new Error(`MEXC user_info: ${uiJson['msg'] || 'code ' + uiJson['code']}`);

      const headers = { "device-id": fp?.value };
      if (chash?.value) headers["chash"] = chash.value;
      payload = {
        host: host,
        uid: Number(ui['digitalId']),
        auth: {cookies: {"u_id": uId.value}, headers, ...extra},
        profile: {rname: p2p['realName'], nick: p2p['nickName']},
      }
    } else {
      statusEl.textContent = `⚠ Unsupported host: ${host}`;
      btn.disabled = false;
      return;
    }

    // POST to API
    const { data, error } = await chrome.runtime.sendMessage({ path: '/public/set-agent', body: payload });
    if (error) throw new Error(error);

    const { exp, need, code, err } = data;
    const date = exp ? new Date(exp * 1000).toLocaleString('ru-RU') : null;

    // Настройка Bybit-агента (2FA → API-ключ): сервер выслал код — показываем поле ввода (дальше —
    // /public/agent-code). Нет шага — прячем блок; err — почему автонастройка не вышла.
    gaCtx = { host: payload.host, uid: payload.uid };
    if (code) showCode(code);
    else gaBox.hidden = true;
    if (err) egressNote += ` · ✗ настройка: ${err}`;

    if (need && need.length) {
      // agent saved, but still missing API auth — prompt for the missing fields
      renderAuthInputs(need);
      btn.textContent = 'Send Data';
      const labels = need.map((f) => AUTH_LABELS[f] || f).join(', ');
      const head = date ? `Агент ${host} активен до ${date}.` : `Агент ${host} сохранён.`;
      statusEl.textContent = `${head} Добавьте ${labels} и нажмите снова.${egressNote}`;
    } else {
      // fully provisioned — clear any inputs and show the expiry
      authBox.innerHTML = '';
      btn.textContent = 'Send Token';
      statusEl.textContent = (date
        ? `Your ${host} agent on Xync available until: ${date}`
        : `Your ${host} agent on Xync is set.`) + egressNote;
    }
  } catch (err) {
    statusEl.textContent = `✗ ${err.message}`;
  } finally {
    btn.disabled = false;
  }
});
