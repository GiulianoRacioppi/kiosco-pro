// Service worker de la extensión: recibe la cola desde la página puente y se la
// pasa de a una a la pestaña del portal. Etapa 3: SOLO LECTURA (modo simulación).
// No llama a los servidores de PedidosYa ni lee cookies: solo habla con las dos
// pestañas (puente y portal).

const PORTAL = 'https://portal-app.pedidosya.com/*';
const GAP_MS = 10000;          // 10 s entre cambios (o lecturas de simulación)

let puente = null;             // puerto con la página puente
let queue = [];                // última cola recibida
let mode = 'simulacion';
let priceMode = 'simulacion';  // los precios tienen su propio modo
// Las fotos las pide la persona tocando una foto en Kiosco Pro: se suben de verdad (no hay simulación)
const isReal = x => x.action === 'photo' || x.action === 'create' || (x.action === 'price' ? priceMode : mode) === 'real';
let busy = false;
let lastAction = 0;
const done = new Set();        // órdenes ya resueltas en esta sesión (listingId:pendingAt)

// Candado: UNA sola cosa por vez en la pestaña del portal (pausar, activar, precio, leer, diagnóstico).
// Si pedís pausar y cambiar el precio a la vez, se hacen uno detrás del otro, cada uno verificado.
let lockChain = Promise.resolve();
let lockDepth = 0;
function exclusive(fn, label) {
  if (lockDepth > 0 && label) status('Espero a que termine lo que está haciendo en el portal y sigo con: ' + label + '…');
  lockDepth++;
  const run = lockChain.then(() => fn());
  lockChain = run.catch(() => {}).then(() => { lockDepth--; });
  return run;
}

// Progreso que manda el portal mientras lee
chrome.runtime.onMessage.addListener((m, sender) => {
  if (m && m.type === 'progress' && sender.tab) status(m.text);
  if (m && m.type === 'ordersState' && sender.tab) { ordersState = Object.assign({ at: Date.now() }, m); send(Object.assign({}, m, { type: 'orders' })); }
  if (m && m.type === 'ordersSnapshot' && sender.tab) saveOrdersSnapshot(m);
  if (m && m.type === 'ordersRecord' && sender.tab) saveRecord(m);
  if (m && m.type === 'uiUnknown' && sender.tab) reportUnknown(m);
  if (m && (m.type === 'orderRead' || m.type === 'ordersRecent' || m.type === 'acceptResult') && sender.tab) send(m);   // la página puente lo anota en Kiosco Pro
});

chrome.runtime.onConnect.addListener(p => {
  if (p.name !== 'puente') return;
  puente = p;
  p.onMessage.addListener(onPuenteMessage);
  // Al conectarse la página puente: mandarle el último estado de la página de pedidos y engancharla si hace falta
  if (ordersState) { try { p.postMessage(Object.assign({}, ordersState, { type: 'orders' })); } catch (_) {} }
  hookOrdersTabs();
  ensureOrdersTab();
  p.onDisconnect.addListener(() => { if (puente === p) puente = null; });
});

// ---- Que arranque siempre solo ----
// Sin la página puente la extensión no recibe nada. Si no está abierta, la abro yo (fijada, en segundo
// plano): al abrir Chrome y cada minuto. Si está abierta pero no se conecta hace rato, la recargo.
const BRIDGE_URL = 'https://giulianoracioppi.github.io/kiosco-pro/peya-puente.html';
const BRIDGE_MATCH = ['https://giulianoracioppi.github.io/kiosco-pro/peya-puente.html*', 'http://localhost:8765/peya-puente.html*'];
let noBridgeSince = 0, lastBridgeOpen = 0;
async function ensureBridge() {
  if (puente) { noBridgeSince = 0; return; }
  try {
    const tabs = await chrome.tabs.query({ url: BRIDGE_MATCH });
    if (tabs.length) {
      if (!noBridgeSince) { noBridgeSince = Date.now(); return; }
      if (Date.now() - noBridgeSince > 2 * 60000) { noBridgeSince = Date.now(); await chrome.tabs.reload(tabs[0].id); }
      return;
    }
    if (Date.now() - lastBridgeOpen < 3 * 60000) return;   // no abrir pestañas en cadena
    lastBridgeOpen = Date.now();
    const t = await chrome.tabs.create({ url: BRIDGE_URL, active: false, pinned: true });
    try { await chrome.tabs.update(t.id, { autoDiscardable: false }); } catch (_) {}
  } catch (_) {}
}
chrome.runtime.onStartup.addListener(() => setTimeout(ensureBridge, 3000));
chrome.runtime.onInstalled.addListener(() => { setTimeout(ensureBridge, 3000); chrome.alarms.create('vigia', { periodInMinutes: 1 }); });
chrome.alarms.get('vigia', a => { if (!a) chrome.alarms.create('vigia', { periodInMinutes: 1 }); });
chrome.alarms.onAlarm.addListener(a => { if (a.name === 'vigia') ensureBridge(); });

function send(msg) { if (puente) { try { puente.postMessage(msg); } catch (_) {} } }
function status(text) { send({ type: 'status', text }); }
function alertPuente(text, extra) { send(Object.assign({ type: 'alert', text }, extra || {})); }

async function onPuenteMessage(m) {
  if (m.type === 'queue') {
    queue = Array.isArray(m.items) ? m.items : [];
    mode = m.mode === 'real' ? 'real' : 'simulacion';
    priceMode = m.priceMode === 'real' ? 'real' : 'simulacion';
    process();
    ensureOrdersTab().then(() => sendAcceptMode(m.acceptMode));
  } else if (m.type === 'testApply') {
    await exclusive(() => testApply(m), (m.action === 'price' ? 'precio de ' : m.action === 'pause' ? 'pausar ' : 'activar ') + '"' + m.name + '"');
  } else if (m.type === 'fetch') {
    await exclusive(() => fetchCatalog(), 'leer el portal');
  } else if (m.type === 'priceDiag') {
    await exclusive(async () => {
    const tab = await portalTab();
    if (!tab) return status('✖ No pude abrir el portal de PedidosYa.');
    status('Abriendo la edición de "' + m.name + '" para mirarla (no guarda nada)…');
    const r = await ask(tab.id, { type: 'priceDiag', category: m.category, name: m.name, price: m.price }, 90000);
    if (r && r.text) send({ type: 'diag', price: true, text: r.text });
    else status('✖ ' + ((r && r.error) || 'El portal no respondió: recargá la pestaña del portal.'));
    }, 'diagnóstico de precio');
  } else if (m.type === 'markReady') {
    readyChain = readyChain.then(async () => {
      const tab = await ensureOrdersTab();
      const r = tab ? await ask(tab.id, { type: 'markReady', externalId: m.externalId, shortCode: m.shortCode }, 45000, 'pedidos.js')
        : { ok: false, error: 'no está abierta la página de pedidos de PedidosYa' };
      send({ type: 'readyResult', key: m.key, at: m.at, ok: !!(r && r.ok), error: (r && r.error) || '' });
    }).catch(() => {});
  } else if (m.type === 'ordersDiag') {
    await ordersDiag();
  } else if (m.type === 'recordStart' || m.type === 'recordStop') {
    await setRecording(m.type === 'recordStart');
  } else if (m.type === 'recordCopy') {
    await copyRecord();
  } else if (m.type === 'recordSend') {
    const s = await chrome.storage.local.get('record');
    send({ type: 'recordData', list: s.record || [] });
  } else if (m.type === 'ordersSnapCopy') {
    await copyOrdersSnapshot();
  } else if (m.type === 'diag') {
    await exclusive(async () => {
    const tab = await portalTab();
    if (!tab) return status('✖ No encontré una pestaña del portal de PedidosYa abierta.');
    const r = await ask(tab.id, { type: 'diag' });
    if (r && r.text) send({ type: 'diag', text: r.text });
    else status('✖ El portal no respondió: recargá la pestaña del portal.');
    }, 'diagnóstico');
  }
}

const MENU_URL = 'https://portal-app.pedidosya.com/menu-management-v2';
let openedTabId = null;        // pestaña del portal que abrió la extensión

// Busca la pestaña del portal en Menú. Si no hay ninguna del portal, la abre sola (en segundo
// plano); si hay una del portal en otra página, la lleva a Menú. Así no hace falta dejarla abierta a mano.
// También le pide a Chrome que no la duerma (el ahorro de memoria descarta pestañas inactivas).
async function portalTab() {
  const tabs = await chrome.tabs.query({ url: PORTAL });
  let tab = tabs.find(t => /menu-management/.test(t.url || ''));
  if (!tab && tabs.length) {
    tab = tabs[0];
    status('Llevando la pestaña del portal a Menú…');
    try { await chrome.tabs.update(tab.id, { url: MENU_URL }); } catch (_) { return null; }
    await waitTabComplete(tab.id, 30000);
    await new Promise(r => setTimeout(r, 4000));
  }
  if (!tab && openedTabId !== null) {
    // La que abrí antes sigue abierta pero fuera del portal (ej. pantalla de inicio de sesión): no abro otra
    const prev = await chrome.tabs.get(openedTabId).catch(() => null);
    if (prev) { await showTab(prev); status('✖ La pestaña de PedidosYa pide iniciar sesión: te la puse adelante, entrá con tu usuario.'); return null; }
    openedTabId = null;
  }
  if (!tab) {
    status('Abriendo el portal de PedidosYa en Menú…');
    try { tab = await chrome.tabs.create({ url: MENU_URL, active: false }); } catch (_) { return null; }
    openedTabId = tab.id;
    await waitTabComplete(tab.id, 30000);
    await new Promise(r => setTimeout(r, 4000));
  }
  try { await chrome.tabs.update(tab.id, { autoDiscardable: false }); } catch (_) {}
  return tab;
}

// Si la pestaña del portal se abrió antes de instalar o recargar la extensión, no tiene
// el lector cargado: se le carga (es el mismo portal.js de siempre) y se reintenta una vez.
// Pone adelante una pestaña (para que veas el portal cuando pide iniciar sesión)
async function showTab(tab) {
  try {
    if (typeof tab === 'number') tab = await chrome.tabs.get(tab);
    await chrome.tabs.update(tab.id, { active: true });
    await chrome.windows.update(tab.windowId, { focused: true });
  } catch (_) {}
}

async function ask(tabId, msg, timeoutMs = 90000, file = 'portal.js') {
  let r = await askOnce(tabId, msg, timeoutMs);
  if (!r.ok && r.noReceiver) {
    try {
      await chrome.scripting.executeScript({ target: { tabId }, files: [file] });
      r = await askOnce(tabId, msg, timeoutMs);
    } catch (e) { r = { ok: false, error: 'No pude engancharme al portal: recargá la pestaña del portal (F5). ' + (e && e.message || '') }; }
  }
  // Si el portal pide iniciar sesión, se pone adelante esa pestaña para que entres
  if (r && !r.ok && /sesi[oó]n/i.test(r.error || '')) await showTab(tabId);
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
      const item = queue.find(x => !done.has(x.action + x.listingId + ':' + x.pendingAt) && (isReal(x) || !x.simulated));
      if (!item) break;
      const doneKey = item.action + item.listingId + ':' + item.pendingAt;
      if (isReal(item)) {
        // Modo real: mismo mecanismo que la prueba a mano (un producto, 10 s entre cambios, 20 por hora, verificación)
        const r = await exclusive(() => applyOne(item), (item.action === 'price' ? 'precio de ' : item.action === 'photo' ? 'foto de ' : item.action === 'pause' ? 'pausar ' : 'activar ') + '"' + item.name + '"');
        if (r.retryLater) { status(r.detail + ' · queda pendiente'); break; }
        done.add(doneKey); // no se reintenta: si falló, queda en Error
        send({ type: 'result', action: item.action, listingId: item.listingId, pendingAt: item.pendingAt, simulated: false, ok: r.ok, state: r.state || null, price: r.price || null, photo: r.photo, photoUrl: r.photoUrl || null, exists: !!r.exists, created: !!r.created, detail: r.detail, review: !!r.review });
        if (!r.ok && !r.review) alertPuente('"' + item.category + ' › ' + item.name + '": ' + r.detail, { name: item.name, category: item.category });
        continue;
      }
      const wait = lastAction + GAP_MS - Date.now();
      if (wait > 0) await new Promise(r => setTimeout(r, wait));
      lastAction = Date.now();
      const tab = await portalTab();
      if (!tab) { status('Hay cambios en cola pero no pude abrir el portal (¿pide iniciar sesión?).'); break; }
      const r = await exclusive(() => ask(tab.id, { type: 'locate', category: item.category, name: item.name }));
      done.add(doneKey);
      let detail;
      if (item.action === 'price') {
        detail = !r.ok ? 'NO SE TOCARÍA: ' + r.error
          : 'Cambiaría el precio de "' + item.name + '" a $' + item.price + ' (hoy en el portal: $' + (r.price != null ? r.price : '?') + ')' +
            (r.price != null && Math.abs(r.price - item.price) < 0.5 ? ' · ya está así en el portal' : '');
        if (!r.ok) alertPuente('"' + item.category + ' › ' + item.name + '": ' + r.error + '. No se toca.', { name: item.name, category: item.category });
        send({ type: 'result', action: 'price', listingId: item.listingId, pendingAt: item.pendingAt, simulated: true, ok: !!r.ok, detail });
        continue;
      }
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


// ---------- ETAPA 4: prueba real con UN producto, pedida a mano desde la página puente ----------
const MAX_PER_HOUR = 20;
let applying = false;

async function changeLog() {
  const s = await chrome.storage.local.get('changes');
  return (s.changes || []).filter(t => Date.now() - t < 3600000);
}

function waitTabComplete(tabId, ms) {
  return new Promise(resolve => {
    const t = setTimeout(() => { chrome.tabs.onUpdated.removeListener(fn); resolve(false); }, ms);
    function fn(id, info) { if (id === tabId && info.status === 'complete') { clearTimeout(t); chrome.tabs.onUpdated.removeListener(fn); resolve(true); } }
    chrome.tabs.onUpdated.addListener(fn);
  });
}

async function testApply(m) {
  const r = await applyOne(m);
  send({ type: 'testResult', listingId: m.listingId, action: m.action, ok: r.ok, detail: r.detail, state: r.state || null, price: r.price || null });
  if (!r.ok) alertPuente('Prueba real: ' + r.detail, { name: m.name, category: m.category });
}

// Cambia el precio de UN producto y lo verifica volviendo a Menú y leyéndolo.
// Se llama desde applyOne (mismos límites: 10 s entre cambios, 20 por hora).
async function applyPrice(tab, m) {
  const want = Math.round((parseFloat(m.price) || 0) * 100) / 100;
  if (!(want > 0)) return { ok: false, detail: 'Precio inválido' };
  // Freno: no más del doble ni menos de la mitad del precio actual (evita un error de tipeo)
  const from = parseFloat(m.from) || 0;
  if (from > 0 && (want > from * 2 || want < from / 2)) return { ok: false, detail: 'El precio nuevo ($' + want + ') es más del doble o menos de la mitad del actual ($' + from + '): no lo cambio solo. Cambialo a mano o probalo desde la página puente.' };
  status('Cambiando el precio de "' + m.name + '" a $' + want + '…');
  const r = await ask(tab.id, { type: 'setPrice', category: m.category, name: m.name, price: want }, 90000);
  // Si el portal tardó en contestar, puede que igual haya guardado (pasó con '1/2 docena de medialunas'): se va a mirar
  const timedOut = !r.ok && /no respondió a tiempo/i.test(r.error || '');
  if (!r.ok && r.inReview) return { ok: false, review: true, detail: r.error };
  if (!r.ok && !timedOut) return { ok: false, detail: r.error || 'falló' };
  if (r.already) return { ok: true, detail: 'Ya estaba a $' + want + ' en el portal: no toqué nada', price: want };
  if (!timedOut) await chrome.storage.local.set({ changes: (await changeLog()).concat(Date.now()) });
  status('Hecho. Volviendo a Menú para verificar el precio…');
  try { await chrome.tabs.update(tab.id, { url: MENU_URL }); } catch (_) { await chrome.tabs.reload(tab.id); }
  await waitTabComplete(tab.id, 30000);
  await new Promise(r2 => setTimeout(r2, 4000));
  let v = await ask(tab.id, { type: 'locate', category: m.category, name: m.name }, 60000);
  if (!v.ok) { await new Promise(r2 => setTimeout(r2, 4000)); v = await ask(tab.id, { type: 'locate', category: m.category, name: m.name }, 60000); }
  if (!v.ok) return { ok: false, detail: (timedOut ? 'El portal tardó en contestar y no pude ver si guardó: ' : 'Escribí el precio pero no pude verificarlo: ') + v.error };
  if (v.price != null && Math.abs(v.price - want) < 0.5) return { ok: true, detail: 'Precio cambiado a $' + want + ' y verificado en el portal' + (v.inReview ? ' (PedidosYa lo está revisando: lo publica en unos minutos)' : ''), price: want, review: !!v.inReview };
  // Guardado pero 'Cambios en revisión': la lista sigue mostrando el precio viejo hasta que PedidosYa lo publique
  if (v.inReview && !timedOut) return { ok: true, review: true, detail: 'Guardado a $' + want + ': PedidosYa lo está revisando (Cambios en revisión) y lo publica en unos minutos', price: want };
  if (v.inReview) return { ok: false, review: true, detail: 'El portal tardó en contestar y "' + m.name + '" quedó en revisión: cuando PedidosYa lo publique se vuelve a mirar el precio.' };
  if (timedOut) return { ok: false, detail: 'El portal no respondió a tiempo y sigue mostrando $' + v.price + ' para "' + m.name + '".' };
  if (v.price == null || Math.abs(v.price - want) >= 0.5) return { ok: false, detail: 'Después de guardar, el portal muestra $' + v.price + ' para "' + m.name + '" (esperaba $' + want + '). No reintento. Si la publicación no tiene foto, PedidosYa no guarda el precio hasta que le pongas una.', price: v.price };
}

// Sube la foto elegida en Kiosco Pro a UN producto y lo verifica volviendo a Menú.
// Baja una foto (dirección https o una foto sacada con el celu, que llega como data:image) y la deja lista para el portal
async function fetchPhoto(url) {
  if (/^data:image\//.test(url || '')) return { dataUrl: url };
  if (!/^https:\/\//.test(url || '')) return { error: 'La foto no tiene una dirección válida' };
  try {
    const res = await fetch(url, { credentials: 'omit' });
    if (!res.ok) return { error: 'No pude bajar la foto (' + res.status + ')' };
    const blob = await res.blob();
    if (!/^image\//.test(blob.type)) return { error: 'La dirección no es una imagen' };
    if (blob.size > 15 * 1024 * 1024) return { error: 'La foto pesa demasiado' };
    const buf = new Uint8Array(await blob.arrayBuffer());
    let bin = ''; for (let i = 0; i < buf.length; i += 0x8000) bin += String.fromCharCode.apply(null, buf.subarray(i, i + 0x8000));
    return { dataUrl: 'data:' + blob.type + ';base64,' + btoa(bin) };
  } catch (e) { return { error: 'No pude bajar la foto: ' + e.message }; }
}
// Crea UN producto nuevo en el portal (lo pidió la persona con "Publicar" en Kiosco Pro) y lo verifica
async function applyCreate(tab, m) {
  status('Bajando la foto para "' + m.name + '"…');
  const f = await fetchPhoto(m.url);
  if (f.error) return { ok: false, detail: f.error };
  status('Creando "' + m.name + '" en ' + m.category + ' (PedidosYa)…');
  try { await chrome.tabs.update(tab.id, { url: MENU_URL }); await waitTabComplete(tab.id, 30000); await new Promise(r => setTimeout(r, 4000)); } catch (_) {}
  const r = await ask(tab.id, { type: 'createProduct', category: m.category, name: m.name, description: m.description, price: m.price, createCategory: !!m.createCategory, dataUrl: f.dataUrl, filename: (m.name || 'foto').replace(/[^\w]+/g, '_') + '.jpg' }, 240000);
  if (r.created || r.ok) await chrome.storage.local.set({ changes: (await changeLog()).concat(Date.now()) });
  if (!r.ok) {
    if (r.structure) reportUnknown({ type: 'uiUnknown', sig: 'alta:' + m.name + ':' + Date.now(), what: 'No pude crear "' + m.name + '": ' + r.error, level: 'error', page: 'menú', text: r.structure });
    return { ok: false, exists: !!r.exists, created: !!r.created, detail: r.error || 'falló' };
  }
  return { ok: true, price: r.price, state: r.active === true ? 'active' : 'paused', photo: r.photo, photoUrl: r.photoUrl, detail: 'Creado en PedidosYa: queda "en revisión" hasta que lo aprueben' };
}
async function applyPhoto(tab, m) {
  status('Bajando la foto para "' + m.name + '"…');
  const f = await fetchPhoto(m.url);
  if (f.error) return { ok: false, detail: f.error };
  const dataUrl = f.dataUrl;
  status('Subiendo la foto de "' + m.name + '" al portal…');
  const r = await ask(tab.id, { type: 'setPhoto', category: m.category, name: m.name, dataUrl, filename: /^data:/.test(m.url) ? 'foto.jpg' : (m.url.split('/').pop() || 'foto').split('?')[0] }, 180000);
  if (!r.ok) {
    if (r.structure) reportUnknown({ type: 'uiUnknown', sig: 'foto:' + m.name + ':' + Date.now(), what: 'No pude subir la foto de "' + m.name + '": ' + r.error, level: 'error', page: 'menú', text: r.structure });
    return { ok: false, detail: r.error || 'falló' };
  }
  await chrome.storage.local.set({ changes: (await changeLog()).concat(Date.now()) });
  status('Foto subida. Volviendo a Menú para verificar…');
  try { await chrome.tabs.update(tab.id, { url: MENU_URL }); } catch (_) { await chrome.tabs.reload(tab.id); }
  await waitTabComplete(tab.id, 30000);
  await new Promise(r2 => setTimeout(r2, 4000));
  let v = await ask(tab.id, { type: 'locate', category: m.category, name: m.name }, 60000);
  if (!v.ok) { await new Promise(r2 => setTimeout(r2, 4000)); v = await ask(tab.id, { type: 'locate', category: m.category, name: m.name }, 60000); }
  if (!v.ok) return { ok: true, detail: 'Foto subida (PedidosYa la revisa y la publica en unos minutos). No pude volver a leerla: ' + v.error };
  return { ok: true, photo: !!v.photo, photoUrl: v.photoUrl || null, detail: v.photo ? 'Foto subida y visible en el portal (PedidosYa la revisa y la publica en unos minutos)' : 'Foto subida; PedidosYa la muestra "en revisión" y la publica en unos minutos' };
}

// Cambia UN producto en el portal y lo verifica recargando. Devuelve { ok, detail, state, retryLater }.
async function applyOne(m) {
  const done = (ok, detail, state) => ({ ok, detail, state: state || null });
  const later = detail => ({ ok: false, retryLater: true, detail });
  if (applying) return later('Ya hay un cambio en curso');
  applying = true;
  try {
    const log = await changeLog();
    if (log.length >= MAX_PER_HOUR) return later('Límite de ' + MAX_PER_HOUR + ' cambios por hora alcanzado');
    const last = log.length ? Math.max(...log) : 0;
    const wait = last + GAP_MS - Date.now();
    if (wait > 0) { status('Esperando ' + Math.ceil(wait / 1000) + ' s entre cambios…'); await new Promise(r => setTimeout(r, wait)); }
    const tab = await portalTab();
    if (!tab) return later('No encontré la pestaña del portal abierta');
    if (m.action === 'price') return await applyPrice(tab, m);
    if (m.action === 'photo') return await applyPhoto(tab, m);
    if (m.action === 'create') return await applyCreate(tab, m);
    const verbo = m.action === 'pause' ? 'Pausando' : 'Activando';
    status(verbo + ' "' + m.name + '" en ' + m.category + '…');
    const r = await ask(tab.id, { type: 'apply', category: m.category, name: m.name, action: m.action }, 60000);
    if (!r.ok) return done(false, r.error || 'falló');
    const want = m.action === 'pause' ? 'paused' : 'active';
    if (r.already) return done(true, 'Ya estaba ' + (want === 'paused' ? 'pausada' : 'activa') + ' en el portal: no toqué nada', want);
    await chrome.storage.local.set({ changes: (await changeLog()).concat(Date.now()) });
    // Verificación: recargar, abrir la categoría y leer el estado
    status('Hecho. Recargando el portal para verificar…');
    await chrome.tabs.reload(tab.id);
    await waitTabComplete(tab.id, 30000);
    await new Promise(r2 => setTimeout(r2, 4000));
    let v = await ask(tab.id, { type: 'locate', category: m.category, name: m.name }, 60000);
    if (!v.ok) { await new Promise(r2 => setTimeout(r2, 4000)); v = await ask(tab.id, { type: 'locate', category: m.category, name: m.name }, 60000); }
    if (!v.ok) return done(false, 'Hice el cambio pero no pude verificarlo: ' + v.error);
    const got = v.active ? 'active' : 'paused';
    if (got !== want) return done(false, 'Después de recargar, el portal muestra "' + m.name + '" ' + (v.active ? 'ACTIVA' : 'PAUSADA') + ': no coincide. No reintento.', got);
    return done(true, (want === 'paused' ? 'Pausada' : 'Activada') + ' y verificada en el portal', got);
  } finally {
    applying = false;
  }
}


// ---------- Pedidos (web-ar.us.restaurant-partners.com) — por ahora SOLO diagnóstico ----------
const ORDERS_URL = 'https://web-ar.us.restaurant-partners.com/*';
// Algo desconocido en la página de pedidos: se avisa una vez cada 6 h por cosa (si la página puente está abierta)
async function reportUnknown(m) {
  if (!puente) return;
  const s = await chrome.storage.local.get('uiSeen');
  const seen = s.uiSeen || {};
  if (seen[m.sig] && Date.now() - seen[m.sig] < 6 * 3600000) return;
  seen[m.sig] = Date.now();
  const keep = Object.entries(seen).sort((a, b) => b[1] - a[1]).slice(0, 200);
  await chrome.storage.local.set({ uiSeen: Object.fromEntries(keep) });
  send(m);
}
let readyChain = Promise.resolve();   // de a un "listo" por vez
async function ordersTab() {
  const tabs = await chrome.tabs.query({ url: ORDERS_URL });
  return tabs.find(t => /\/orders/.test(t.url || '')) || tabs[0] || null;
}
// Busca la página de pedidos (web-ar.us.restaurant-partners.com). Si no hay ninguna pestaña de ese
// sitio, la abre sola en segundo plano en "Resumen del pedido". Si hay una, la deja como está.
const ORDERS_HOME = 'https://web-ar.us.restaurant-partners.com/orders';
let lastOrdersOpen = 0;
let offOrdersSince = 0;
async function ensureOrdersTab() {
  try {
    const t = await ordersTab();
    if (t) {
      try { await chrome.tabs.update(t.id, { autoDiscardable: false }); } catch (_) {}
      // Si quedó en otra página (Pedidos recientes, Ayuda…) y nadie la está mirando, después de 3 min
      // vuelve a "Resumen del pedido", que es donde aparecen los pedidos nuevos
      const onOrders = /\/orders(\?|#|\/?$)/.test((t.url || '').replace(/^https:\/\/[^/]+/, ''));
      let looking = false;
      if (!onOrders && t.active) { try { looking = (await chrome.windows.get(t.windowId)).focused; } catch (_) {} }
      if (onOrders || looking) offOrdersSince = 0;
      else if (!offOrdersSince) offOrdersSince = Date.now();
      else if (Date.now() - offOrdersSince > 3 * 60000) {
        offOrdersSince = 0;
        status('La página de pedidos estaba en otra sección: la llevo a Resumen del pedido.');
        try { await chrome.tabs.update(t.id, { url: ORDERS_HOME }); } catch (_) {}
      }
      return t;
    }
    if (Date.now() - lastOrdersOpen < 5 * 60000) return null;   // no abrir pestañas en cadena (ej. si pide iniciar sesión)
    lastOrdersOpen = Date.now();
    const nt = await chrome.tabs.create({ url: ORDERS_HOME, active: false });
    try { await chrome.tabs.update(nt.id, { autoDiscardable: false }); } catch (_) {}
    status('Abrí la página de pedidos de PedidosYa en otra pestaña (Resumen del pedido).');
    return nt;
  } catch (_) { return null; }
}
async function ordersDiag() {
  const tab = await ordersTab();
  if (!tab) return status('✖ No encontré la página de pedidos abierta. Abrí https://web-ar.us.restaurant-partners.com/orders en este Chrome (con la sesión iniciada) y volvé a tocar el botón.');
  status('Mirando la página de pedidos (solo lectura)…');
  const r = await ask(tab.id, { type: 'ordersDiag' }, 30000, 'pedidos.js');
  if (r && r.text) send({ type: 'diag', orders: true, text: r.text });
  else status('✖ ' + ((r && r.error) || 'La página de pedidos no respondió: recargala (F5).'));
}

let ordersState = null;
// Guarda los últimos diagnósticos tomados cuando entró un pedido (para programar la lectura)
async function saveOrdersSnapshot(m) {
  const s = await chrome.storage.local.get('orderSnaps');
  const list = (s.orderSnaps || []).concat({ at: Date.now(), reason: m.reason, text: m.text }).slice(-3);
  await chrome.storage.local.set({ orderSnaps: list });
  send({ type: 'ordersSnapshot', reason: m.reason, at: Date.now() });
}
async function copyOrdersSnapshot() {
  const s = await chrome.storage.local.get('orderSnaps');
  const last = (s.orderSnaps || []).slice(-1)[0];
  if (!last) return status('Todavía no se guardó ninguno: se guarda solo cuando entra un pedido con la página de pedidos abierta.');
  send({ type: 'diag', orders: true, text: 'Guardado al entrar un pedido (' + last.reason + ') el ' + new Date(last.at).toLocaleString('es-AR') + '\n' + last.text });
}
// Si la página de pedidos ya estaba abierta antes de instalar/recargar la extensión, se le carga el vigía
async function hookOrdersTabs() {
  try {
    for (const t of await chrome.tabs.query({ url: ORDERS_URL })) {
      try { await chrome.scripting.executeScript({ target: { tabId: t.id }, files: ['pedidos.js'] }); } catch (_) {}
    }
  } catch (_) {}
}
hookOrdersTabs();

// Modo de "aceptar pedidos solo" (lo elige la página puente): se le pasa a la página de pedidos
async function sendAcceptMode(mode) {
  const md = ['off', 'simulacion', 'real'].includes(mode) ? mode : 'off';
  try {
    for (const t of await chrome.tabs.query({ url: ORDERS_URL })) {
      chrome.tabs.sendMessage(t.id, { type: 'acceptMode', mode: md }, () => { void chrome.runtime.lastError; });
    }
  } catch (_) {}
}

// ---------- Grabación de pantallas de la página de pedidos ----------
let recordingOn = false;
async function setRecording(on) {
  recordingOn = on;
  if (on) await chrome.storage.local.set({ record: [], recordLast: '' });
  try {
    for (const t of await chrome.tabs.query({ url: ORDERS_URL })) {
      try { await chrome.scripting.executeScript({ target: { tabId: t.id }, files: ['pedidos.js'] }); } catch (_) {}
      chrome.tabs.sendMessage(t.id, { type: 'record', on }, () => { void chrome.runtime.lastError; });
    }
    // También el portal del menú (para grabar, por ejemplo, cómo se crea un producto)
    for (const t of await chrome.tabs.query({ url: PORTAL })) {
      try { await chrome.scripting.executeScript({ target: { tabId: t.id }, files: ['portal.js'] }); } catch (_) {}
      chrome.tabs.sendMessage(t.id, { type: 'record', on }, () => { void chrome.runtime.lastError; });
    }
  } catch (_) {}
  const s = await chrome.storage.local.get('record');
  send({ type: 'recordState', on, count: (s.record || []).length });
}
// Solo lo distinto: la 1.ª pantalla entera; las siguientes, los bloques de renglones nuevos (con el
// renglón de arriba como referencia) y cuántos renglones desaparecieron.
function screenDiff(prev, cur) {
  const p = prev.split('\n'), c = cur.split('\n');
  const left = new Map();
  p.forEach(l => left.set(l, (left.get(l) || 0) + 1));
  const isNew = c.map(l => { const n = left.get(l) || 0; if (n > 0) { left.set(l, n - 1); return false; } return true; });
  const out = [];
  for (let i = 0; i < c.length; i++) {
    if (!isNew[i]) continue;
    if (i > 0 && !isNew[i - 1]) out.push('  ' + c[i - 1]);           // referencia (ya estaba)
    out.push('+ ' + c[i]);
  }
  const gone = [];
  left.forEach((n, l) => { for (let k = 0; k < n; k++) gone.push(l); });
  if (gone.length) out.push('- (' + gone.length + ' renglones que ya no están; ej.: ' + gone.slice(0, 5).map(x => x.trim()).join(' / ') + ')');
  return out.length ? out.join('\n') : '(sin cambios en la estructura)';
}
async function saveRecord(m) {
  if (!recordingOn) return;
  const s = await chrome.storage.local.get(['record', 'recordLast']);
  const prev = s.recordLast || '';
  const body = m.text.split('--- Estructura (resumida) ---');
  const struct = body.length > 1 ? body[1] : m.text;
  const text = prev ? (body[0] + 'CAMBIOS respecto de la pantalla anterior:\n' + screenDiff(prev, struct)) : m.text;
  const list = (s.record || []).concat({ at: Date.now(), sig: m.sig, text }).slice(-30);
  await chrome.storage.local.set({ record: list, recordLast: struct });
  send({ type: 'recordState', on: true, count: list.length });
}
async function copyRecord() {
  const s = await chrome.storage.local.get('record');
  const list = s.record || [];
  if (!list.length) return status('La grabación está vacía.');
  send({ type: 'diag', orders: true, text: 'GRABACIÓN de la página de pedidos (' + list.length + ' pantallas)\n' +
    list.map((r, i) => '===== Pantalla ' + (i + 1) + ' · ' + new Date(r.at).toLocaleTimeString('es-AR') + ' · ' + r.sig + ' =====\n' + r.text).join('\n\n') });
}
