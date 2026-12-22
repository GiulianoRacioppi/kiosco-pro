// Corre en la página puente (peya-puente.html). Pasa mensajes entre la página y
// el service worker de la extensión. No lee nada más de la página.
(function () {
  let port = null;
  let dead = false;

  // Si la extensión se recargó o se actualizó, este script queda "huérfano" (chrome.runtime
  // deja de existir y tira error). Se recarga la página una vez para que entre el script nuevo.
  function alive() {
    try { return !!(chrome.runtime && chrome.runtime.id); } catch (_) { return false; }
  }
  function onDead() {
    if (dead) return;
    dead = true;
    port = null;
    post({ type: 'status', text: 'La extensión se actualizó: recargando la página…' });
    setTimeout(() => window.location.reload(), 1500);
  }
  function version() {
    try { return chrome.runtime.getManifest().version; } catch (_) { return null; }
  }

  function connect() {
    if (dead) return;
    if (!alive()) return onDead();
    try {
      port = chrome.runtime.connect({ name: 'puente' });
    } catch (_) { port = null; if (!alive()) return onDead(); setTimeout(connect, 3000); return; }
    port.onMessage.addListener(msg => window.postMessage(Object.assign({ src: 'peya-ext' }, msg), window.location.origin));
    port.onDisconnect.addListener(() => { port = null; if (!alive()) return onDead(); setTimeout(connect, 1000); });
    post({ type: 'hello', version: version() });
  }
  function post(msg) {
    window.postMessage(Object.assign({ src: 'peya-ext' }, msg), window.location.origin);
  }

  window.addEventListener('message', ev => {
    if (ev.source !== window || !ev.data || ev.data.src !== 'peya-puente') return;
    if (dead) return;
    if (!alive()) return onDead();
    const m = ev.data;
    if (m.type === 'ping') { post({ type: 'hello', version: version() }); }
    if (!port) connect();
    if (port) { try { port.postMessage(m); } catch (_) { port = null; if (!alive()) onDead(); } }
  });

  connect();
})();
