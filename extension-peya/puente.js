// Corre en la página puente (peya-puente.html). Pasa mensajes entre la página y
// el service worker de la extensión. No lee nada más de la página.
(function () {
  let port = null;

  function connect() {
    try {
      port = chrome.runtime.connect({ name: 'puente' });
    } catch (_) { port = null; setTimeout(connect, 3000); return; }
    port.onMessage.addListener(msg => window.postMessage(Object.assign({ src: 'peya-ext' }, msg), window.location.origin));
    port.onDisconnect.addListener(() => { port = null; setTimeout(connect, 1000); });
    post({ type: 'hello', version: chrome.runtime.getManifest().version });
  }
  function post(msg) {
    window.postMessage(Object.assign({ src: 'peya-ext' }, msg), window.location.origin);
  }

  window.addEventListener('message', ev => {
    if (ev.source !== window || !ev.data || ev.data.src !== 'peya-puente') return;
    const m = ev.data;
    if (m.type === 'ping') { post({ type: 'hello', version: chrome.runtime.getManifest().version }); }
    if (!port) connect();
    if (port) { try { port.postMessage(m); } catch (_) { port = null; } }
  });

  connect();
})();
