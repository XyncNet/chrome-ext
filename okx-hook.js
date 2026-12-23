// Runs in OKX's MAIN world at document_start: the device key (ECDSA P-256) is kept encrypted in
// `localStorage.ok_ont`; on load the page decrypts it and calls `crypto.subtle.importKey("pkcs8", …)`, and when it
// generates a new keypair it calls `exportKey("pkcs8")`. Catch the PKCS#8 bytes there, derive the matching SPKI
// public key and expose both in documentElement.dataset for okx-key.js — the server signs orders with this pair
// (`X-Client-Signature`).
(() => {
  const subtle = crypto.subtle;
  const importKey = subtle.importKey.bind(subtle);
  const exportKey = subtle.exportKey.bind(subtle);
  const P256 = { name: 'ECDSA', namedCurve: 'P-256' };
  const mark = (k, v) => {
    if (document.documentElement) document.documentElement.dataset[k] = v;
  };
  const b64 = (buf) => {
    const bytes = new Uint8Array(buf);
    let s = '';
    for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return btoa(s);
  };
  const copy = (data) =>
    ArrayBuffer.isView(data) ? data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) : data.slice(0);
  const isEcdsa = (alg) => alg?.name === 'ECDSA' && (!alg.namedCurve || alg.namedCurve === 'P-256');

  const emit = (sec) => {
    importKey('pkcs8', sec, P256, true, ['sign'])
      .then((key) => exportKey('jwk', key))
      .then((jwk) =>
        importKey('jwk', { kty: 'EC', crv: 'P-256', x: jwk.x, y: jwk.y, ext: true }, P256, true, ['verify']),
      )
      .then((pubKey) => exportKey('spki', pubKey))
      .then((pub) => {
        mark('xyncOkxPub', b64(pub));
        mark('xyncOkxSec', b64(sec));
      })
      .catch(() => {});
  };

  subtle.importKey = function (format, keyData, algorithm, extractable, keyUsages) {
    if (format === 'pkcs8' && isEcdsa(algorithm) && (keyData instanceof ArrayBuffer || ArrayBuffer.isView(keyData))) {
      emit(copy(keyData));
    }
    return importKey(format, keyData, algorithm, extractable, keyUsages);
  };

  subtle.exportKey = function (format, key) {
    const res = exportKey(format, key);
    if (format === 'pkcs8' && isEcdsa(key?.algorithm)) {
      res.then((data) => emit(copy(data))).catch(() => {});
    }
    return res;
  };

  // Проброс исходящих/входящих кадров IM-WebSocket в DOM/localStorage: по ним снимаем протокол чата ордера.
  const WS = window.WebSocket;
  if (WS) {
    const frames = [];
    const log = (o) => {
      frames.push(o);
      if (frames.length > 200) frames.shift();
      try {
        const raw = JSON.stringify(frames);
        if (document.documentElement) document.documentElement.dataset.xyncOkxWs = raw;
        localStorage.setItem('xyncOkxWs', raw);
      } catch {}
    };
    const Wrapped = function (url, protocols) {
      const ws = protocols === undefined ? new WS(url) : new WS(url, protocols);
      const u = String(url);
      log({ d: 'new', u, t: Date.now() });
      ws.addEventListener('message', (ev) => log({ d: 'in', u, t: Date.now(), m: String(ev.data).slice(0, 8000) }));
      const send = ws.send.bind(ws);
      ws.send = (data) => {
        log({ d: 'out', u, t: Date.now(), m: String(data).slice(0, 8000) });
        return send(data);
      };
      return ws;
    };
    Wrapped.prototype = WS.prototype;
    Wrapped.CONNECTING = WS.CONNECTING;
    Wrapped.OPEN = WS.OPEN;
    Wrapped.CLOSING = WS.CLOSING;
    Wrapped.CLOSED = WS.CLOSED;
    window.WebSocket = Wrapped;
  }
})();
