// Service worker de la extensión: recibe la cola desde la página puente y se la
// pasa de a una a la pestaña del portal. Etapa 3: SOLO LECTURA (modo simulación).
// No llama a los servidores de PedidosYa ni lee cookies: solo habla con las dos
// pestañas (puente y portal).

const PORTAL = 'https://portal-app.pedidosya.com/*';
const GAP_MS = 10000;          // 10 s entre cambios (o lecturas de simulación)

let puente = null;             // puerto con la página puente
let queue = [];                // última cola recibida
let mode = 'simulacion';
let busy = false;
let lastAction = 0;
const done = new Set();        // órdenes ya resueltas en esta sesión (listingId:pendingAt)
let realWarned = false;

// Progreso que manda el portal mientras lee
chrome.runtime.onMessage.addListener((m, sender) => {
  if (m && m.type === 'progress' && sender.tab) status(m.text);
});

chrome.runtime.onConnect.addListener(p => {
  if (p.name !== 'puente') return;
  puente = p;
  p.onMessage.addListener(onPuenteMessage);
  p.onDisconnect.addListener(() => { if (puente === p) puente = null; });
});

function send(msg) { if (puente) { try { puente.postMessage(msg); } catch (_) {} } }
function status(text) { send({ type: 'status', text }); }
function alertPuente(text, extra) { send(Object.assign({ type: 'alert', text }, extra || {})); }

async function onPuenteMessage(m) {
  if (m.type === 'queue') {
    queue = Array.isArray(m.items) ? m.items : [];
    mode = m.mode === 'real' ? 'real' : 'simulacion';
    process();
  } else if (m.type === 'fetch') {
    await fetchCatalog();
  } else if (m.type === 'diag') {
    const tab = await portalTab();
    if (!tab) return status('✖ No encontré una pestaña del portal de PedidosYa abierta.');
    const r = await ask(tab.id, { type: 'diag' });
    if (r && r.text) send({ type: 'diag', text: r.text });
    else status('✖ El portal no respondió: recargá la pestaña del portal.');
  }
}

async function portalTab() {
  const tabs = await chrome.tabs.query({ url: PORTAL });
  if (!tabs.length) return null;
  return tabs.find(t => /menu-management/.test(t.url || '')) || tabs[0];
}

// Si la pestaña del portal se abrió antes de instalar o recargar la extensión, no tiene
// el lector cargado: se le carga (es el mismo portal.js de siempre) y se reintenta una vez.
async function ask(tabId, msg, timeoutMs = 90000) {
  let r = await askOnce(tabId, msg, timeoutMs);
  if (!r.ok && r.noReceiver) {
    try {
      await chrome.scripting.executeScript({ target: { tabId }, files: ['portal.js'] });
      r = await askOnce(tabId, msg, timeoutMs);
    } catch (e) { r = { ok: false, error: 'No pude engancharme al portal: recargá la pestaña del portal (F5). ' + (e && e.message || '') }; }
  }
  return r;
}

function askOnce(tabId, msg, timeoutMs) {
  return new Promise(resolve => {
    const t = setTimeout(() => resolve({ ok: false, error: 'El portal no respondió a tiempo' }), timeoutMs);
    chrome.tabs.sendMessage(tabId, msg, r => {
      clearTimeout(t);
      if (chrome.runtime.lastError) resolve({ ok: false, noReceiver: /Receiving end|establish connection/i.test(chrome.runtime.lastError.message), error: 'El portal no responde: recargá la pestaña del portal (F5). ' + chrome.runtime.lastError.message });
      else resolve(r || { ok: false, error: 'sin respuesta' });
    });
  });
}

async function fetchCatalog() {
  const tab = await portalTab();
  if (!tab) return status('✖ No encontré una pestaña del portal de PedidosYa abierta. Abrí portal-app.pedidosya.com/menu-management-v2.');
  status('Leyendo el portal… (solo lectura)');
  const r = await ask(tab.id, { type: 'readAll' }, 300000);
  if (!r.ok) {
    alertPuente('No pude leer el portal: ' + r.error);
    return;
  }
  send({ type: 'catalog', items: r.items, warnings: r.warnings || [], partial: !!r.partial });
}

async function process() {
  if (busy) return;
  busy = true;
  try {
    while (true) {
      const item = queue.find(x => !done.has(x.listingId + ':' + x.pendingAt) && (mode === 'real' || !x.simulated));
      if (!item) break;
      if (mode === 'real') {
        // Etapa 4: todavía no se hace clic de verdad
        if (!realWarned) { realWarned = true; alertPuente('Modo REAL todavía no está habilitado en esta versión de la extensión (llega en la etapa 4). No se hizo ningún cambio.'); }
        break;
      }
      const wait = lastAction + GAP_MS - Date.now();
      if (wait > 0) await new Promise(r => setTimeout(r, wait));
      lastAction = Date.now();
      const tab = await portalTab();
      if (!tab) { status('Hay cambios en cola pero el portal no está abierto.'); break; }
      const r = await ask(tab.id, { type: 'locate', category: item.category, name: item.name });
      done.add(item.listingId + ':' + item.pendingAt);
      let detail;
      if (!r.ok) {
        detail = 'NO SE TOCARÍA: ' + r.error;
        alertPuente('"' + item.category + ' › ' + item.name + '": ' + r.error + '. No se toca.', { name: item.name, category: item.category });
      } else {
        const now = r.active ? 'activa' : 'pausada';
        const verbo = item.action === 'pause' ? 'Pausaría' : 'Activaría';
        detail = verbo + ' "' + item.name + '" en ' + item.category + ' (hoy en el portal está ' + now + ')' +
          (item.action === 'pause' ? ' → interruptor + "Hasta que lo vuelva a activar" + Confirmar' : ' → un clic en el interruptor');
        if ((item.action === 'pause' && !r.active) || (item.action === 'activate' && r.active)) detail += ' · ya está así en el portal';
      }
      send({ type: 'result', listingId: item.listingId, pendingAt: item.pendingAt, simulated: true, ok: !!r.ok, detail });
    }
  } finally {
    busy = false;
  }
}
