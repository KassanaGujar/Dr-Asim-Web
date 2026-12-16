// Registers /_lab/sw.js (repeat-visit cache). On localhost only when the URL has ?sw=1.
(() => {
  const sw = new URL('sw.js', document.currentScript.src).href;
  if (!('serviceWorker' in navigator)) return;
  const local = /^(localhost|127\.|\[::1\])/.test(location.hostname);
  if (local && !/[?&]sw(=|&|$)/.test(location.search)) return;
  addEventListener('load', () => navigator.serviceWorker.register(sw).catch(() => {}));
})();
