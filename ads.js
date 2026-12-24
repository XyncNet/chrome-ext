// Each (exchange, pair side) has its own timeline. Only the axes are shared.
(() => {
  const $ = (id) => document.getElementById(id);
  const key = (line) => `${line.ex_id}:${line.side_id}`;
  const lines = new Map();
  const price = new Intl.NumberFormat('ru-RU', { minimumFractionDigits: 2, maximumFractionDigits: 10 });
  const axisPrice = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 2 });
  const HOUR = 3600;
  let clockOffset = 0;
  const serverTime = () => Date.now() / 1000 + clockOffset;
  const time = (at) => new Date(at * 1000).toLocaleTimeString('ru-RU');
  const dateTime = (at) => new Date(at * 1000).toLocaleString('ru-RU');
  const dashes = ['', '10 5', '2 5', '10 4 2 4', '16 6'];
  let origin, base, range;
  let connection, retry, watchdog;

  function svg(parent, name, attrs) {
    const node = document.createElementNS('http://www.w3.org/2000/svg', name);
    for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
    return parent.appendChild(node);
  }

  // Relative coordinates keep sub-second and small price differences precise in SVG.
  function drawLine(line, start) {
    const { ticks } = line;
    const [at, rate] = ticks.at(-1);
    base ??= rate;
    line.low = line.high = ticks[0][1];
    let path = `M${Math.max(start, ticks[0][0]) - origin} ${base - ticks[0][1]}`;
    for (let i = 1; i < ticks.length; i++) {
      const [t, value] = ticks[i];
      path += ` H${t - origin} V${base - value}`;
      line.low = Math.min(line.low, value);
      line.high = Math.max(line.high, value);
    }
    line.path.setAttribute('d', path);
    line.dot.setAttribute('d', `M${at - origin} ${base - rate} h0`);
    line.value.textContent = price.format(rate);
    line.time.textContent = time(at);
    line.time.title = dateTime(at);
  }

  // Keep grid positions in whole seconds and integer hundredths. Prices themselves are never rounded here.
  function gridStep(span, count) {
    const target = Math.max(1, span / count);
    const unit = 10 ** Math.floor(Math.log10(target));
    return [1, 2, 5, 10].find((n) => n * unit >= target) * unit;
  }

  function axes(now = serverTime()) {
    const grid = $('axes');
    grid.replaceChildren();
    const end = now, start = end - HOUR;
    let low = Infinity, high = -Infinity;
    for (const line of lines.values()) {
      if (!line.visible || !line.ticks.length) continue;
      low = Math.min(low, line.low);
      high = Math.max(high, line.high);
      const [at, rate] = line.ticks.at(-1);
      line.tail.setAttribute('d', `M${Math.max(start, at) - origin} ${base - rate} H${end - origin}`);
    }
    $('empty').hidden = low !== Infinity;
    if (low === Infinity) {
      range = undefined;
      $('tip').hidden = true;
      $('empty').textContent = [...lines.values()].some((l) => l.visible) ? 'Нет данных о курсах' : 'Все линии скрыты';
      return;
    }

    const plot = $('plot');
    const { width, height, left, top } = plot.getBoundingClientRect();
    const box = grid.getBoundingClientRect();
    const x = left - box.left, y = top - box.top;
    const pad = Math.max((high - low) * 0.08, 0.005);
    const step = gridStep((high - low + 2 * pad) * 100, Math.max(2, Math.floor(height / 50)));
    const bottom = Math.floor((low - pad) * 100 / step) * step;
    const topValue = Math.ceil((high + pad) * 100 / step) * step;
    const min = bottom / 100, max = topValue / 100;
    range = { start, end, min, max };
    plot.setAttribute('viewBox', `${start - origin} ${base - max} ${HOUR} ${max - min}`);
    for (let value = bottom; value <= topValue; value += step) {
      const row = y + height * (topValue - value) / (topValue - bottom);
      svg(grid, 'line', { x1: x, x2: x + width, y1: row, y2: row, stroke: '#e4e9f1' });
      svg(grid, 'text', { x: x - 12, y: row + 4, 'text-anchor': 'end' }).textContent = axisPrice.format(value / 100);
    }
    const spacing = HOUR / Math.max(1, Math.floor(width / 90));
    const seconds = [60, 120, 180, 300, 600, 900, 1200, 1800, 3600].find((s) => s >= spacing);
    for (let at = Math.ceil(start / seconds) * seconds; at <= end; at += seconds) {
      const col = x + width * (at - start) / HOUR;
      svg(grid, 'line', { x1: col, x2: col, y1: y, y2: y + height, stroke: '#f1f4f8' });
      svg(grid, 'text', { x: col, y: y + height + 24, 'text-anchor': 'middle' }).textContent = time(at);
    }
  }

  // The window advances even when no prices change. Only redraw paths that gained or lost points.
  function refresh() {
    if (!lines.size) return;
    const now = serverTime();
    for (const line of lines.values()) {
      let expired = 0;
      while (line.ticks[expired + 1]?.[0] < now - HOUR) expired++;
      if (expired) line.ticks.splice(0, expired);
      if (line.ticks.length && (expired || line.low === undefined)) drawLine(line, now - HOUR);
    }
    axes(now);
  }

  function addLine(line, cell, index) {
    const color = line.sell ? '#df344b' : '#009568';
    const dash = dashes[index % dashes.length];
    line.visible = true;
    line.group = svg($('plot'), 'g', { stroke: color });
    const stroke = { 'stroke-width': 2.3, 'stroke-dasharray': dash || 'none' };
    line.path = svg(line.group, 'path', stroke);
    line.tail = svg(line.group, 'path', stroke);
    line.dot = svg(line.group, 'path', { 'stroke-width': 8 });
    const button = cell.appendChild(document.createElement('button'));
    button.className = line.sell ? 'sell' : 'buy';
    button.title = 'Скрыть или показать линию';
    button.setAttribute('aria-pressed', 'true');
    const sample = svg(button, 'svg', { width: 36, height: 12 });
    svg(sample, 'path', { d: 'M1 6 H35', stroke: color, 'stroke-width': 3, 'stroke-dasharray': dash || 'none' });
    line.value = button.appendChild(document.createElement('span'));
    line.value.textContent = '—';
    line.time = button.appendChild(document.createElement('time'));
    button.onclick = () => {
      line.visible = !line.visible;
      line.group.style.display = line.visible ? '' : 'none';
      button.setAttribute('aria-pressed', String(line.visible));
      axes();
    };
    lines.set(key(line), line);
  }

  function snapshot(data) {
    clockOffset = Number.isFinite(data.now) ? data.now - Date.now() / 1000 : 0;
    $('tip').hidden = true;
    $('pair').replaceChildren(...Object.entries(data.pairs).sort((a, b) => a[1].localeCompare(b[1]))
      .map(([id, name]) => new Option(name, id, false, +id === data.pair_id)));
    $('pair').disabled = !data.pair_id;
    $('rows').replaceChildren();
    $('plot').replaceChildren();
    $('quotes').hidden = !data.lines.length;
    lines.clear();
    origin = serverTime();
    base = range = undefined;
    const rows = new Map();
    for (const line of data.lines.sort((a, b) => a.ex.localeCompare(b.ex))) {
      if (!rows.has(line.ex_id)) {
        const row = $('rows').insertRow();
        row.appendChild(document.createElement('th')).textContent = line.ex;
        rows.set(line.ex_id, { sell: row.insertCell(), buy: row.insertCell(), index: rows.size });
      }
      const row = rows.get(line.ex_id);
      addLine(line, line.sell ? row.sell : row.buy, row.index);
    }
    refresh();
    if (!data.pair_id) {
      $('empty').hidden = false;
      $('empty').textContent = 'Нет отслеживаемых пар';
    }
  }

  function receive(data) {
    if (data.pairs) return snapshot(data);
    const line = lines.get(key(data));
    if (!line || !Number.isFinite(data.tick[1]) || line.ticks.at(-1)?.[1] === data.tick[1]) return;
    line.ticks.push(data.tick);
    line.low = undefined;
    refresh();
  }

  $('plot').onpointermove = (e) => {
    if (!range) return;
    const { start, end, min, max } = range;
    const rect = $('plot').getBoundingClientRect();
    let best = Infinity, text;
    const cursor = start + (e.clientX - rect.left) * (end - start) / rect.width;
    for (const l of lines.values()) {
      if (!l.visible) continue;
      const tick = l.ticks.findLast(([at]) => at <= cursor);
      if (!tick) continue;
      const [at, rate] = tick;
      const y = rect.top + rect.height * (max - rate) / (max - min);
      const dist = Math.abs(y - e.clientY);
      if (dist >= best) continue;
      best = dist;
      text = `${l.ex} · ${l.sell ? 'Продажа' : 'Покупка'}   ${price.format(rate)}\n${dateTime(at)}`;
    }
    const tip = $('tip');
    tip.hidden = best > 45;
    if (tip.hidden) return;
    tip.textContent = text;
    const box = $('chart').getBoundingClientRect();
    tip.style.left = Math.min(box.width - tip.offsetWidth, e.clientX - box.left + 14) + 'px';
    tip.style.top = Math.max(0, e.clientY - box.top - tip.offsetHeight - 10) + 'px';
  };
  $('plot').onpointerleave = () => { $('tip').hidden = true; };
  setInterval(refresh, 1000);
  new ResizeObserver(() => { if (lines.size) axes(); }).observe($('chart'));

  function status(text, kind = '') {
    $('status').className = kind;
    $('status').textContent = text;
    $('retry').hidden = kind !== 'error';
  }

  // EventSource can't set the extension's Authorization header. Keep the stream in this window,
  // independent of the service worker lifetime. Litestar sends one JSON data line per event.
  async function connect(pair = '') {
    connection?.abort();
    clearTimeout(retry);
    clearTimeout(watchdog);
    const controller = connection = new AbortController();
    const { signal } = controller;
    const arm = () => {
      clearTimeout(watchdog);
      watchdog = setTimeout(() => controller.abort(), 45000);
    };
    status('Подключение…');
    $('pair').disabled = true;
    arm();
    let auto = true;
    try {
      const { token } = await chrome.storage.local.get('token');
      const url = new URL('/ext/rates', (await ENV).API);
      if (pair) url.searchParams.set('pair_id', pair);
      const res = await fetch(url, { signal, headers: token ? { Authorization: token } : {} });
      if (connection !== controller) return;
      const auth = res.headers.get('authorization');
      if (auth) await chrome.storage.local.set({ token: auth });
      if (!res.ok) {
        auto = res.status >= 500;
        throw new Error(res.status === 401 ? '401 · Войдите в Xync через панель расширения' : `Xync ${res.status} · ${res.statusText}`);
      }
      if (!res.headers.get('content-type')?.includes('text/event-stream')) throw new Error('Xync · Ожидался поток курсов');
      let buffer = '';
      const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
      for (;;) {
        const { done, value: chunk } = await reader.read();
        if (done) break;
        if (connection !== controller) return;
        arm();
        const rows = (buffer + chunk).split('\n');
        buffer = rows.pop();
        for (const row of rows) {
          if (!row.startsWith('data:')) continue;
          const data = JSON.parse(row.slice(5));
          receive(data);
          if (data.pairs) {
            if (!data.pair_id) {
              status('Нет пар', 'error');
              return;
            }
            status('В сети', 'live');
          }
        }
      }
      throw new Error('Связь потеряна');
    } catch (e) {
      if (connection !== controller) return;
      const reason = signal.aborted ? 'Нет ответа от Xync' : e.message;
      status(auto ? `${reason} · Переподключение…` : reason, 'error');
      $('pair').disabled = !$('pair').value;
      if (!lines.size) $('empty').textContent = 'Курсы недоступны';
      if (auto) retry = setTimeout(() => connect($('pair').value || pair), 3000);
    } finally {
      controller.abort();
      if (connection === controller) clearTimeout(watchdog);
    }
  }

  $('pair').onchange = () => {
    lines.clear();
    range = undefined;
    $('quotes').hidden = $('tip').hidden = true;
    $('axes').replaceChildren();
    $('plot').replaceChildren();
    $('empty').hidden = false;
    $('empty').textContent = 'Загрузка курсов…';
    connect($('pair').value);
  };
  $('retry').onclick = () => connect($('pair').value);
  $('close').onclick = () => window.close();
  connect();
})();
