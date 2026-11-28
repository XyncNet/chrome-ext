// The Xync API's host and the login bot: the defaults, overridden by a local `.env` (out of git) of `KEY=value`
// lines, e.g. `API=https://sse.xync.net:8443`. Shared by the worker (`importScripts`) and the panel (`<script>`).
// An API host outside `*.xync.net` also needs a line in `host_permissions` of manifest.json.
const ENV = fetch('/.env')
  .then((r) => (r.ok ? r.text() : ''))
  .catch(() => '')
  .then((text) => ({
    API: 'https://api.xync.net',
    BOT: 'XyncPayBot',
    ...Object.fromEntries([...text.matchAll(/^\s*(\w+)\s*=\s*(.*?)\s*$/gm)].map(([, k, v]) => [k, v])),
  }));
