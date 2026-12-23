// Each (exchange, pair side) has its own timeline. Only the axes are shared.
(() => {
  const $ = (id) => document.getElementById(id);
  const key = (line) => `${line.ex_id}:${line.side_id}`;
  const lines = new Map();
  const price = new Intl.NumberFormat('ru-RU', { minimumFractionDigits: 2, maximumFractionDigits: 10 });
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
  function drawLine(line) {
    const last = line.ticks.at(-1);
    if (!last) return;
    origin ??= last[0];
    base ??= last[1];
    const point = ([at, rate]) => `${at - origin} ${base - rate}`;
    line.path.setAttribute('d', 'M' + line.ticks.map(point).join(' L'));
    line.dot.setAttribute('d', `M${point(last)} h0`);
    line.value.textContent = price.format(last[1]);
    line.time.textContent = time(last[0]);
    line.time.title = dateTime(last[0]);
  }

  function axes() {
    $('tip').hidden = true;
    const grid = $('axes');
    grid.replaceChildren();
    const points = [...lines.values()].filter((l) => l.visible).flatMap((l) => l.ticks);
    $('empty').hidden = !!points.length;
    if (!points.length) {
      $('empty').textContent = [...lines.values()].some((l) => l.ticks.length) ? 'Все линии скрыты' : 'Ждём первые цены';
      return;
    }
    const times = points.map(([t]) => t);
    const rates = points.map(([, r]) => r);
    let start = Math.min(...times), end = Math.max(...times);
    if (start === end) { start -= 30; end += 30; }
    const low = Math.min(...rates), high = Math.max(...rates);
    const pad = (high - low) * 0.1 || Math.abs(high) * 0.001 || 0.01;
    const min = low - pad, max = high + pad;
    const plot = $('plot');
    plot.setAttribute('viewBox', `${start - origin} ${base - max} ${end - start} ${max - min}`);
    const { width, height, left, top } = plot.getBoundingClientRect();
    const box = grid.getBoundingClientRect();
    const x = left - box.left, y = top - box.top;
    range = { start, end, min, max };
    const n = Math.max(2, Math.floor(height / 55));
    for (let i = 0; i <= n; i++) {
      const row = y + height * i / n;
      svg(grid, 'line', { x1: x, x2: x + width, y1: row, y2: row, stroke: '#e4e9f1' });
      svg(grid, 'text', { x: x - 12, y: row + 4, 'text-anchor': 'end' }).textContent = price.format(max - (max - min) * i / n);
    }
    const count = Math.max(1, Math.floor(width / 115));
    for (let i = 0; i <= count; i++) {
      const col = x + width * i / count;
      const at = start + (end - start) * i / count;
      const date = new Date(at * 1000);
      const label = end - start >= 86400 ? date.toLocaleString('ru-RU', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })
        : end - start < count ? date.toISOString().slice(14, 23) : time(at);
      svg(grid, 'line', { x1: col, x2: col, y1: y, y2: y + height, stroke: '#f1f4f8' });
      svg(grid, 'text', { x: col, y: y + height + 24, 'text-anchor': i === count ? 'end' : i ? 'middle' : 'start' }).textContent = label;
    }
  }

  function addLine(line, cell, index) {
    const color = line.sell ? '#df344b' : '#009568';
    const dash = dashes[index % dashes.length];
    line.visible = true;
    line.group = svg($('plot'), 'g', { stroke: color });
    line.path = svg(line.group, 'path', { 'stroke-width': 2.3, 'stroke-dasharray': dash || 'none' });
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
    drawLine(line);
  }

  function snapshot(data) {
    $('pair').replaceChildren(...Object.entries(data.pairs).sort((a, b) => a[1].localeCompare(b[1]))
      .map(([id, name]) => new Option(name, id, false, +id === data.pair_id)));
    $('pair').disabled = !data.pair_id;
    $('rows').replaceChildren();
    $('plot').replaceChildren();
    $('quotes').hidden = !data.lines.length;
    lines.clear();
    origin = base = range = undefined;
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
    axes();
    if (!data.pair_id) $('empty').textContent = 'Нет отслеживаемых пар';
  }

  function receive(data) {
    if (data.pairs) return snapshot(data);
    const line = lines.get(key(data));
    if (!line || !Number.isFinite(data.tick[1]) || line.ticks.at(-1)?.[1] === data.tick[1]) return;
    line.ticks.push(data.tick);
    if (line.ticks.length > 30) line.ticks.shift();
    drawLine(line);
    if (line.visible) axes();
  }

  $('plot').onpointermove = (e) => {
    if (!range) return;
    const { start, end, min, max } = range;
    const rect = $('plot').getBoundingClientRect();
    let best = Infinity, text;
    for (const l of lines.values()) {
      if (!l.visible) continue;
      for (const [at, rate] of l.ticks) {
        const x = rect.left + rect.width * (at - start) / (end - start);
        const y = rect.top + rect.height * (max - rate) / (max - min);
        const dist = Math.hypot(x - e.clientX, y - e.clientY);
        if (dist >= best) continue;
        best = dist;
        text = `${l.ex} · ${l.sell ? 'Продажа' : 'Покупка'}   ${price.format(rate)}\n${dateTime(at)}`;
      }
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
