// Reads the device key that okx-hook.js (MAIN world) puts into documentElement.dataset and lets background.js store it
// under the current devId.
(() => {
  let last = '';
  const read = () => {
    const ds = document.documentElement?.dataset;
    if (!ds?.xyncOkxSec || !ds?.xyncOkxPub) return;
    const sig = `${ds.xyncOkxSec.length}:${ds.xyncOkxSec.slice(0, 32)}:${ds.xyncOkxPub}`;
    if (sig === last) return;
    last = sig;
    const key = { sec: ds.xyncOkxSec, pub: ds.xyncOkxPub };
    delete ds.xyncOkxSec;
    delete ds.xyncOkxPub;
    chrome.runtime
      .sendMessage({ okxKey: key })
      .catch(() => {
        last = '';
      });
  };
  read();
  new MutationObserver(read).observe(document.documentElement, {
    attributes: true,
    attributeFilter: ['data-xync-okx-sec', 'data-xync-okx-pub'],
  });
})();
