// Corre dentro de la página de pedidos de PedidosYa (web-ar.us.restaurant-partners.com).
// SOLO LECTURA: por ahora únicamente arma un diagnóstico de cómo está hecha la página,
// para después programar la lectura de pedidos. No hace clic en nada (nunca "Aceptar",
// "Rechazar" ni ningún otro botón), no llama a servidores y no lee cookies.
(() => {
  // Si ya hay uno de ESTA versión, no se carga dos veces. Si es de una versión vieja (extensión
  // actualizada con la pestaña abierta), el viejo quedó desconectado y se carga el nuevo.
  let VER = '?';
  try { VER = chrome.runtime.getManifest().version; } catch (_) {}
  if (window.__peyaPedidos && window.__peyaPedidos.v === VER) return;
  const clean = s => String(s == null ? '' : s).normalize('NFC').replace(/\s+/g, ' ').trim();
  function visible(el) {
    if (!el || !(el instanceof Element)) return false;
    const st = getComputedStyle(el);
    if (st.display === 'contents') return true;
    if (st.display === 'none' || st.visibility === 'hidden') return false;
    const r = el.getBoundingClientRect();
    return r.width > 0 || r.height > 0;
  }
  function deepAll(sel, root) {
    root = root || document;
    const out = Array.from(root.querySelectorAll(sel));
    for (const h of Array.from(root.querySelectorAll('*')).filter(e => e.shadowRoot)) out.push(...deepAll(sel, h.shadowRoot));
    return out;
  }
  // Teléfonos, mails y direcciones no hacen falta para entender la página: se tapan
  // (el número de orden es solo dígitos y se deja; un teléfono tiene + o espacios/guiones)
  const mask = t => t.replace(/[\w.+-]+@[\w-]+\.[\w.]+/g, '[mail]').replace(/\+\d[\d\s-]{7,}\d|\b\d{2,4}[\s-]\d{3,4}[\s-]?\d{3,4}\b/g, '[número]');

  // compact: para la grabación (sin menú izquierdo ni barra de arriba, sangría corta, clases sin ruido)
  function diag(compact) {
    const out = [];
    const IND = compact ? ' ' : '  ';
    const NOISE = /^(ng-star-inserted|ng-tns-|ng-trigger|cdk-|mat-|shepherd-enabled|shepherd-target)/;
    out.push('URL: ' + location.origin + location.pathname);
    out.push('Ventana: ' + window.innerWidth + 'x' + window.innerHeight + ' · marco: ' + (window.top === window ? 'principal' : 'incrustado'));
    out.push('Elementos: ' + document.querySelectorAll('*').length + ' · iframes: ' + document.querySelectorAll('iframe').length +
      ' · componentes encapsulados: ' + deepAll('*').filter(e => e.shadowRoot).length);
    const btns = deepAll('button, [role=button], a').filter(visible).map(b => clean(b.innerText || b.getAttribute('aria-label') || '')).filter(Boolean);
    out.push('Botones visibles: ' + Array.from(new Set(btns)).slice(0, 40).join(' | '));
    out.push('--- Estructura (resumida) ---');
    let count = 0;
    (function walk(el, depth) {
      if (count > 2000 || depth > 45) return;
      if (!(el instanceof Element) || /^(SCRIPT|STYLE|SVG|PATH|NOSCRIPT|META|LINK)$/i.test(el.tagName)) return;
      if (!visible(el) && el !== document.body) return;
      if (compact && el.matches('#webkick-navigation, wk-top-bar, wk-navigation > warning-box-v3, wk-help-center-floating-dropdown-button, #my-app, .cdk-live-announcer-element')) return;
      count++;
      const attrs = [];
      if (el.id) attrs.push('#' + el.id.slice(0, 30));
      if (typeof el.className === 'string' && el.className) {
        const cls = el.className.trim().split(/\s+/).filter(x => !compact || !NOISE.test(x)).slice(0, 3).join('.').slice(0, 60);
        if (cls) attrs.push('.' + cls);
      }
      ['role', 'aria-label', 'aria-selected', 'data-testid', 'data-test', 'data-qa', 'type', 'href'].forEach(a => {
        if (el.hasAttribute(a)) attrs.push(a + '=' + String(el.getAttribute(a)).slice(0, 40));
      });
      const own = Array.from(el.childNodes).filter(n => n.nodeType === 3).map(n => clean(n.textContent)).join(' ').slice(0, 60);
      out.push(IND.repeat(Math.min(depth, 30)) + el.tagName.toLowerCase() + (attrs.length ? ' ' + attrs.join(' ') : '') + (own ? ' "' + own + '"' : ''));
      if (el.tagName === 'IFRAME') out.push(IND.repeat(Math.min(depth + 1, 30)) + '[iframe ' + (() => { try { const u = new URL(el.src, location.href); return u.origin + u.pathname; } catch (_) { return el.src; } })() + ']');
      if (el.shadowRoot) { out.push(IND.repeat(Math.min(depth + 1, 30)) + '#shadow'); Array.from(el.shadowRoot.children).forEach(c => walk(c, depth + 2)); }
      Array.from(el.children).forEach(c => walk(c, depth + 1));
    })(document.body, 0);
    return mask(out.join('\n'));
  }

  // ---------- Vigía de pedidos (solo mira los contadores de la página /orders) ----------
  // Columnas: #new-orders ("Nuevo") y #accepted-orders ("Aceptado"), cada una con su
  // [data-test=ordersLength]; abajo "N pedidos perdidos hoy". Cuando sube un contador avisa
  // y guarda un diagnóstico de la página con el pedido a la vista (para programar la lectura).
  const countIn = sel => {
    const el = document.querySelector(sel + ' [data-test=ordersLength]');
    if (!el) return null;
    const n = parseInt(clean(el.textContent), 10);
    return isNaN(n) ? null : n;
  };
  function readState() {
    const lostEl = document.querySelector('.order-expired-counter');
    const lost = lostEl ? parseInt(clean(lostEl.textContent), 10) : null;
    const closed = !!document.querySelector('wk-warning-closed-restaurant-v3, wk-availability-circle-icon.CLOSED');
    // Tarjetas de la columna Nuevo: código corto, cantidad de productos y minutos que quedan para aceptar
    const tiles = Array.from(document.querySelectorAll('#new-orders wk-order-new-tile')).map(t => ({
      code: clean((t.querySelector('.order-id') || {}).textContent || ''), items: clean((t.querySelector('.items-count') || {}).textContent || ''),
      minutes: parseInt(clean((t.querySelector('wk-ui-display-remaining-time') || {}).textContent || ''), 10) || null }));
    return { onOrders: !!document.querySelector('#order-swimlanes, #new-orders') || /^\/(orders)?\/?$/.test(location.pathname), newCount: countIn('#new-orders'), accepted: countIn('#accepted-orders'),
      lost: isNaN(lost) ? null : lost, closed, tiles,
      acceptedTiles: Array.from(document.querySelectorAll('#accepted-orders wk-order-active-tile')).map(t => ({
        code: clean((t.querySelector('.short-code') || {}).textContent || ''), id: clean((t.querySelector('.order-id') || {}).textContent || ''),
        items: clean((t.querySelector('.items-count') || {}).textContent || ''),
        tags: Array.from(t.querySelectorAll('wk-order-tags-list wk-ui-tag')).map(x => clean(x.textContent)).filter(Boolean) })) };
  }
  // ---------- Lectura del DETALLE de un pedido (la ventana que se abre al tocar un pedido) ----------
  // Estructura vista (Pedidos recientes): wk-order-recent-modal > [data-test=order-state] (estado),
  // [data-test=order-header] ("Pedido n.º 26", .e2e-order-external-id, hora),
  // [data-test=order-customer] .name, wk-order-items .item-line (.item-amount, .item-name, .item-price),
  // .comment ("Medio de pago: Efectivo"), .total, .payment-tag. Solo lee lo que ya está en pantalla.
  const txt = el => el ? clean(el.innerText || el.textContent) : '';
  // "ARS5,400.00" / "ARS 5.400,00" / "$ 900" / "EUR3.95" → número
  function money(t) {
    const m = clean(t).replace(/ARS|EUR|USD|\$|\s/gi, '');
    if (!m) return null;
    if (/^\d{1,3}(,\d{3})*(\.\d+)?$/.test(m)) return parseFloat(m.replace(/,/g, ''));
    if (/^\d{1,3}(\.\d{3})*(,\d+)?$/.test(m)) return parseFloat(m.replace(/\./g, '').replace(',', '.'));
    const n = parseFloat(m.replace(/,/g, ''));
    return isNaN(n) ? null : n;
  }
  const MONEY_RE = /(ARS|EUR|USD|\$)\s?[\d.,]+/i;
  // Número de orden tal cual se ve (ej. "1234567890" o "XXXX-1234"), sin espacios
  const orderId = t => clean(t).replace(/\s+/g, '') || null;
  function readOrderDetail() {
    const itemsRoot = Array.from(document.querySelectorAll('wk-order-items')).find(visible);
    if (!itemsRoot) return null;
    // Dos ventanas: wk-order-recent-modal (Pedidos recientes) y wk-order-active-modal (pedido en curso)
    const box = itemsRoot.closest('wk-order-recent-modal, wk-order-active-modal, wk-order-new-modal, .wk-ui-drawer, [role=dialog], mat-dialog-container') || document.body;
    const kind = box.matches('wk-order-active-modal') || box.querySelector('wk-order-active-modal') ? 'aceptado'
      : box.matches('wk-order-recent-modal') || box.querySelector('wk-order-recent-modal') ? 'reciente'
      : box.querySelector('wk-order-new-modal') || box.closest('wk-order-new-modal') ? 'nuevo' : 'otro';
    const header = box.querySelector('[data-test=order-header], wk-order-modal-content-header');
    const title = txt(header && header.querySelector('.header'));                 // "Pedido n.º 26"
    const shortCode = ((title.match(/(\d+)\s*$/) || [])[1]) || null;
    const externalId = orderId(txt(box.querySelector('.e2e-order-external-id')));
    const time = ((txt(header).match(/\b\d{1,2}:\d{2}\b/) || [])[0]) || null;
    const remaining = parseInt(txt(header && header.querySelector('wk-ui-display-remaining-time')), 10) || null;
    const state = txt(box.querySelector('[data-test=order-state] [data-test=title]')) || (kind === 'aceptado' ? 'Aceptado' : null);
    const stateNote = txt(box.querySelector('[data-test=order-state] [data-test=description]')) || null;
    const customer = txt(box.querySelector('[data-test=order-customer] .name, wk-order-modal-customer-section .name')) || null;
    const items = [];
    for (const line of itemsRoot.querySelectorAll('.item-line')) {
      const qty = parseFloat(txt(line.querySelector('.item-amount')).replace(/[^\d.,]/g, '').replace(',', '.')) || 1;
      const name = txt(line.querySelector('.item-name p') || line.querySelector('.item-name'));
      const total = money(txt(line.querySelector('.item-price')));
      const item = line.closest('.item') || line.parentElement;
      // Extras: .item-modifier (cantidad, nombre, precio) y comentario del producto (.item-comment)
      const extras = [];
      let comment = null;
      if (item) {
        for (const mod of item.querySelectorAll('.item-modifier')) {
          const mq = parseFloat(txt(mod.querySelector('.modifier-amount')).replace(/[^\d.,]/g, '').replace(',', '.'));
          const mn = txt(mod.querySelector('.modifier-name'));
          if (mn) extras.push({ qty: isNaN(mq) ? null : mq, name: mn, price: money(txt(mod.querySelector('.modifier-price'))) });
        }
        // Por si viniera con otro formato: cualquier opción que no esté en .item-modifier
        for (const el of item.querySelectorAll('[class*="option" i], [class*="topping" i], [class*="choice" i], [class*="extra" i], [class*="sub-item" i]')) {
          if (line.contains(el) || el.closest('.item-modifier, .comment, .item-comment')) continue;
          const t = txt(el);
          if (t && !extras.some(x => x.name === t || t.includes(x.name))) extras.push({ qty: null, name: t, price: null });
        }
        comment = txt(item.querySelector('.item-comment')) || null;
      }
      if (name) items.push({ qty, name, total, unit: total != null && qty ? Math.round(total / qty * 100) / 100 : null, extras, comment });
    }
    const comments = Array.from(box.querySelectorAll('.comment')).filter(c => !c.classList.contains('item-comment')).map(txt).filter(Boolean);
    const payment = txt(box.querySelector('.payment-tag')) || ((comments.join(' ').match(/Medio de pago:\s*([^·]+)/i) || [])[1] || '').trim() || null;
    const total = money((txt(box.querySelector('.total')).match(MONEY_RE) || [])[0] || '');
    const discounts = Array.from(box.querySelectorAll('wk-order-discount')).map(txt).filter(Boolean);
    const tags = Array.from(box.querySelectorAll('wk-order-tags-list wk-ui-tag')).map(txt).filter(Boolean);
    if (!externalId && !shortCode) return null;
    return { externalId, shortCode, time, remaining, state, stateNote, customer, items, comments, payment, total, discounts, tags, kind,
      test: tags.some(t => /prueba/i.test(t)) || /prueba/i.test(stateNote || ''), page: location.pathname };
  }
  // Tabla de "Pedidos recientes": sirve para ver estados (ej. Cancelado) sin abrir cada pedido
  function readRecentRows() {
    return Array.from(document.querySelectorAll('mat-row')).filter(visible).map(r => ({
      time: txt(r.querySelector('.time-cell')) || null,
      externalId: orderId(txt(r.querySelector('.order-id-cell .text-content'))),
      shortCode: txt(r.querySelector('.short-code')).replace(/\D/g, '') || null,
      customer: txt(r.querySelector('.details-cell')) || null,
      total: money(txt(r.querySelector('.total-cell'))),
      status: txt(r.querySelector('.status-cell wk-ui-tag')) || null,
      reason: txt(r.querySelector('.decline-reason')) || null
    })).filter(x => x.externalId || x.shortCode);
  }

  let last = null;
  let lastDetailKey = '', lastRecentKey = '';
  // ---------- Lectura automática de los pedidos ACEPTADOS ----------
  // Cuando aparece un pedido en "Aceptado" que todavía no se leyó, se abre su detalle (clic en el
  // número del pedido, NUNCA en "Listo para la entrega"), se lee y se cierra con la flecha/cruz.
  // Si hay cualquier ventana abierta (la estás usando vos, o el tutorial) no hace nada.
  const readIds = new Set();
  let autoBusy = false;
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  async function waitFor(fn, ms) { const t0 = Date.now(); while (Date.now() - t0 < ms) { const v = fn(); if (v) return v; await sleep(250); } return fn(); }
  const drawerOpen = () => !!document.querySelector('.wk-ui-drawer.opened, mat-dialog-container, .shepherd-element.shepherd-enabled');
  // ---------- Aceptar pedidos solo (lo elegís en la página puente: no / simulación / sí) ----------
  // Solo toca el botón "Aceptar" de la ventana del pedido NUEVO, con retiro a tiempo fijo
  // (wk-order-fix-modal-footer-accept-button). Nunca "Rechazar", nunca "Listo para la entrega".
  // Si algo no coincide (otro pedido, sin productos, pide elegir tiempo) no toca nada y avisa.
  let acceptMode = 'off';
  const triedAccept = new Set();
  const newModal = () => Array.from(document.querySelectorAll('wk-order-new-modal')).find(visible) || null;
  const tileCode = t => clean(((t.querySelector('.order-id') || {}).textContent) || '');
  function acceptButton(modal) {
    const footer = modal.querySelector('wk-order-modal-footer-accept-button');
    if (!footer) return { error: 'no encontré el pie con el botón Aceptar' };
    if (!footer.querySelector('wk-order-fix-modal-footer-accept-button')) return { error: 'la ventana pide elegir el tiempo de preparación: aceptalo vos' };
    const btns = Array.from(footer.querySelectorAll('button')).filter(b => visible(b) && clean(txt(b.querySelector('.label')) || '') === 'Aceptar');
    if (btns.length !== 1) return { error: 'no encontré UN botón "Aceptar" (' + btns.length + ')' };
    if (btns[0].disabled) return { error: 'el botón Aceptar está deshabilitado' };
    return { btn: btns[0] };
  }
  async function autoAccept() {
    if (acceptMode === 'off' || autoBusy) return;
    const tiles = Array.from(document.querySelectorAll('#new-orders wk-order-new-tile'));
    if (!tiles.length && !newModal()) { triedAccept.clear(); return; }
    autoBusy = true;
    try {
      let modal = newModal();
      if (!modal) {
        if (document.querySelector('.wk-ui-drawer.opened')) return;          // estás mirando otro pedido
        const t = tiles.find(x => !triedAccept.has('tile:' + tileCode(x)));
        if (!t) return;
        triedAccept.add('tile:' + tileCode(t));
        const open = t.querySelector('wk-order-tile-info button');
        if (!open) return;
        open.click();                                                          // abre la ventana del pedido (no acepta)
        modal = await waitFor(newModal, 6000);
        if (!modal) { send({ type: 'acceptResult', ok: false, detail: 'No se abrió la ventana del pedido ' + tileCode(t) }); return; }
      }
      await sleep(600);
      const d = readOrderDetail();
      if (!d || !d.items.length) { send({ type: 'acceptResult', ok: false, detail: 'No pude leer los productos del pedido nuevo: no lo acepto.' }); return; }
      const key = d.externalId || d.shortCode;
      if (triedAccept.has(key)) return;
      triedAccept.add(key);
      send({ type: 'orderRead', order: d });
      const a = acceptButton(modal);
      if (a.error) { send({ type: 'acceptResult', ok: false, order: d, detail: 'Pedido #' + (d.shortCode || '') + ': ' + a.error + '. No lo acepté.' }); return; }
      if (acceptMode !== 'real') {
        send({ type: 'acceptResult', ok: true, simulated: true, order: d, detail: 'Simulación: aceptaría el pedido #' + (d.shortCode || '') + ' (' + d.items.map(i => i.qty + ' × ' + i.name).join(', ') + '). Aceptalo vos.' });
        return;                                                                // la ventana queda abierta para que lo aceptes vos
      }
      a.btn.click();                                                           // ÚNICO clic: Aceptar
      const closed = await waitFor(() => (!newModal() || !document.body.contains(a.btn)) ? true : null, 12000);
      send({ type: 'acceptResult', ok: !!closed, order: d, detail: closed ? 'Acepté el pedido #' + (d.shortCode || '') + '.' : 'Toqué Aceptar en el pedido #' + (d.shortCode || '') + ' pero la ventana no se cerró: revisalo.' });
    } finally { autoBusy = false; }
  }
  async function autoReadAccepted() {
    if (autoBusy || drawerOpen() || !document.querySelector('#accepted-orders')) return;
    const tiles = Array.from(document.querySelectorAll('#accepted-orders wk-order-active-tile'));
    if (!tiles.length) readIds.clear();
    const tile = tiles.find(t => { const id = orderId(txt(t.querySelector('.order-id'))); return id && !readIds.has(id); });
    if (!tile) return;
    const id = orderId(txt(tile.querySelector('.order-id')));
    const target = tile.querySelector('.short-code') || tile.querySelector('.main-info');
    readIds.add(id);   // se intenta una sola vez por pedido (si falla, lo abrís vos y se lee igual)
    if (!target || target.closest('button, wk-order-dispatch-on-tile, wk-ui-order-tile-cta-button')) return;
    autoBusy = true;
    try {
      target.click();
      const d = await waitFor(() => { const x = readOrderDetail(); return x && x.externalId === id && x.items.length ? x : null; }, 8000);
      if (d) { lastDetailKey = JSON.stringify(d); send({ type: 'orderRead', order: d, auto: true }); }
      // Cerrar: la flecha/cruz de arriba del detalle (nunca botones de abajo)
      const drawer = document.querySelector('.wk-ui-drawer.opened');
      const close = drawer && (drawer.querySelector('[data-test=close-icon]') || drawer.querySelector('header .left-icon, .title-bar .left-icon'));
      if (close && !close.closest('footer, button.cta-button')) close.click();
      await sleep(800);
    } finally { autoBusy = false; }
  }
  // ---------- Marcar "Listo para la entrega" (SOLO cuando lo pedís con el botón de Kiosco Pro o de la app de tickets) ----------
  // Busca el pedido ACEPTADO con ese número (XXXX-1234), toca su "Listo para la entrega" y, si PedidosYa
  // pregunta "¿listo antes de lo esperado?", toca "Confirmar". Si algo no coincide, no toca nada y avisa.
  const acceptedTiles = () => Array.from(document.querySelectorAll('#accepted-orders wk-order-active-tile'));
  const tileId = t => orderId(txt(t.querySelector('.order-id')));
  async function markReady(msg) {
    const want = orderId(msg.externalId || '');
    const code = '#' + (msg.shortCode || '');
    if (!want) return { ok: false, error: 'el pedido ' + code + ' no tiene número de PedidosYa' };
    if (!document.querySelector('#accepted-orders')) return { ok: false, error: 'la página de pedidos no está en "Resumen del pedido": abrila ahí' };
    if (autoBusy) await waitFor(() => !autoBusy, 15000);
    if (Array.from(document.querySelectorAll('mat-dialog-container')).some(visible)) return { ok: false, error: 'hay una ventana abierta en la página de pedidos: cerrala y tocá de nuevo' };
    const tiles = acceptedTiles().filter(t => tileId(t) === want);
    if (tiles.length !== 1) return { ok: false, error: 'no encontré el pedido ' + code + ' (' + want + ') entre los aceptados' + (tiles.length ? ' (hay ' + tiles.length + ')' : ': ¿ya está listo?') };
    const btns = Array.from(tiles[0].querySelectorAll('wk-order-dispatch-on-tile button')).filter(b => visible(b) && /listo para la entrega/i.test(txt(b)));
    if (btns.length !== 1) return { ok: false, error: 'no encontré UN botón "Listo para la entrega" en el pedido ' + code };
    if (btns[0].disabled) return { ok: false, error: 'el botón "Listo para la entrega" está deshabilitado' };
    autoBusy = true;
    try {
      btns[0].click();
      const stillThere = () => acceptedTiles().some(t => tileId(t) === want);
      const r = await waitFor(() => {
        const dlg = Array.from(document.querySelectorAll('wk-order-dispatch-early')).find(visible);
        if (dlg) return { dlg };
        return stillThere() ? null : { gone: true };
      }, 8000);
      if (r && r.dlg) {
        const c = Array.from(r.dlg.querySelectorAll('wk-ui-button[data-test=confirm] button')).filter(visible);
        if (c.length !== 1) return { ok: false, error: 'PedidosYa pidió confirmar pero no encontré "Confirmar": confirmalo vos' };
        c[0].click();
      }
      const gone = await waitFor(() => !stillThere(), 12000);
      return gone ? { ok: true } : { ok: false, error: 'toqué "Listo para la entrega" pero el pedido ' + code + ' sigue en Aceptados: revisalo' };
    } finally { autoBusy = false; }
  }
  function send(msg) { try { chrome.runtime.sendMessage(msg); } catch (_) {} }
  function check() {
    // Detalle abierto → mandar el pedido leído (una vez por pedido y estado)
    const d = readOrderDetail();
    if (d) {
      const k = JSON.stringify(d);
      if (d.externalId) readIds.add(d.externalId);
      if (k !== lastDetailKey) { lastDetailKey = k; send({ type: 'orderRead', order: d }); }
    }
    if (/^\/recent-orders/.test(location.pathname)) {
      const rows = readRecentRows();
      const k = JSON.stringify(rows);
      if (rows.length && k !== lastRecentKey) { lastRecentKey = k; send({ type: 'ordersRecent', rows }); }
    }
    const s = readState();
    const key = JSON.stringify(s);
    if (last && key === JSON.stringify(last)) return;
    const prev = last;
    last = s;
    send(Object.assign({ type: 'ordersState' }, s));
    if (!prev || !s.onOrders) return;
    const up = (a, b) => a != null && b != null && a > b;
    if (up(s.newCount, prev.newCount) || up(s.accepted, prev.accepted)) {
      // Esperar un momento a que se dibuje la tarjeta del pedido y guardar cómo se ve
      setTimeout(() => send({ type: 'ordersSnapshot', reason: up(s.newCount, prev.newCount) ? 'nuevo' : 'aceptado', text: diag() }), 2500);
    }
  }
  new MutationObserver(() => { clearTimeout(check.t); check.t = setTimeout(check, 400); })
    .observe(document.documentElement, { subtree: true, childList: true, characterData: true });
  setInterval(check, 5000);
  setInterval(() => { autoAccept().then(() => autoReadAccepted()).catch(() => {}); }, 4000);

  // ---------- Vigilancia: algo que la extensión no conoce ----------
  // No toca nada: avisa (sonido en la página puente y en Kiosco Pro) y guarda cómo se ve la página.
  const KNOWN_DIALOGS = /^(wk-self-service-tutorial-splash-screen|wk-wait-test-order-fullscreen-modal|wk-order-new-modal-carousel|wk-order-new-modal|wk-order-custom-modal|wk-order-dispatch-early|wk-order-active-modal|wk-order-recent-modal)$/;
  const KNOWN_BTN = /^(#\s?\d.*|listo para la entrega.*|aceptar.*|rechazar|cancelar|confirmar|cerrar|siguiente|anterior|saltar|omitir|entendido|listo|ok|volver|continuar|empezar|comenzar|finalizar|terminar|ver todo|ayuda en linea|enviar orden de prueba)$/;
  const normT = s => clean(s).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  const reported = new Set();
  const newSince = {};
  function report(sig, what, level) {
    if (reported.has(sig)) return;
    reported.add(sig);
    setTimeout(() => send({ type: 'uiUnknown', sig, what, level: level || 'aviso', page: location.pathname, text: diag(true) }), 800);
  }
  function watchUnknown() {
    // Sesión cerrada
    if (/login|signin|auth/i.test(location.pathname) || (!document.querySelector('#webkick') && Array.from(document.querySelectorAll('input[type=password]')).some(visible))) {
      report('logout', 'Se cerró la sesión en la página de pedidos de PedidosYa: entrá de nuevo (si no, no llegan los pedidos).', 'grave');
      return;
    }
    // Ventanas que no conoce
    for (const dlg of Array.from(document.querySelectorAll('mat-dialog-container')).filter(visible)) {
      const comp = Array.from(dlg.querySelectorAll('*')).find(el => /^wk-/i.test(el.tagName));
      const tag = comp ? comp.tagName.toLowerCase() : '(sin nombre)';
      if (!KNOWN_DIALOGS.test(tag)) report('dlg:' + tag, 'Apareció una ventana nueva en la página de pedidos de PedidosYa (' + tag + ': "' + clean(dlg.innerText).slice(0, 80) + '"). No toqué nada: mirala vos.');
    }
    // Botones que no conoce (en los pedidos, ventanas y tutorial; no en el menú)
    for (const b of Array.from(document.querySelectorAll('#order-swimlanes button, mat-dialog-container button, .shepherd-element button')).filter(visible)) {
      const t = normT(b.innerText);
      if (t && !KNOWN_BTN.test(t)) report('btn:' + t.replace(/\d+/g, '#').slice(0, 60), 'Hay un botón nuevo en la página de pedidos de PedidosYa: "' + clean(b.innerText).slice(0, 60) + '". No lo toqué.');
    }
    // Mensajes de PedidosYa (los cartelitos de abajo)
    for (const sb of Array.from(document.querySelectorAll('snack-bar-container, mat-snack-bar-container, simple-snack-bar')).filter(visible)) {
      const t = clean(sb.innerText).slice(0, 120);
      if (t) report('msg:' + normT(t).replace(/\d+/g, '#').slice(0, 60), 'Mensaje de PedidosYa en la página de pedidos: "' + t + '".');
    }
    // Pedido nuevo que lleva más de un minuto sin aceptarse (con "aceptar solo" prendido)
    const now = Date.now(), codes = new Set();
    for (const t of document.querySelectorAll('#new-orders wk-order-new-tile')) {
      const c = tileCode(t) || '?';
      codes.add(c);
      newSince[c] = newSince[c] || now;
      if (acceptMode === 'real' && now - newSince[c] > 75000) report('pend:' + c + ':' + newSince[c], 'El pedido nuevo ' + c + ' lleva más de un minuto sin aceptarse: aceptalo vos en la página de pedidos.', 'grave');
    }
    Object.keys(newSince).forEach(c => { if (!codes.has(c)) delete newSince[c]; });
  }
  setInterval(() => { try { watchUnknown(); } catch (_) {} }, 3000);

  // ---------- Grabación: una foto de la estructura cada vez que cambia la pantalla ----------
  let recording = false, lastSig = '';
  function screenSig() {
    const has = s => document.querySelector(s) ? 1 : 0;
    const sh = document.querySelector('.shepherd-element.shepherd-enabled .shepherd-title');
    return [location.pathname, has('wk-order-new-modal'), has('wk-order-active-modal'), has('wk-order-recent-modal'), has('.wk-ui-drawer.opened'),
      document.querySelectorAll('mat-dialog-container').length, document.querySelectorAll('snack-bar-container').length,
      countIn('#new-orders'), countIn('#accepted-orders'), sh ? clean(sh.textContent) : ''].join('|');
  }
  function recordTick() {
    if (!recording) return;
    const s = screenSig();
    if (s === lastSig) return;
    lastSig = s;
    setTimeout(() => send({ type: 'ordersRecord', sig: s, text: diag(true) }), 700);   // esperar a que termine de dibujarse
  }
  new MutationObserver(() => { clearTimeout(recordTick.t); recordTick.t = setTimeout(recordTick, 500); })
    .observe(document.documentElement, { subtree: true, childList: true });
  // Latido: el estado se manda cada 30 s aunque no cambie (así la página puente lo ve aunque se recargue)
  setInterval(() => send(Object.assign({ type: 'ordersState' }, readState())), 30000);
  check();

  chrome.runtime.onMessage.addListener((msg, _sender, reply) => {
    if (msg.type === 'ordersDiag') { reply({ ok: true, text: diag() }); return; }
    if (msg.type === 'ordersPing') { reply({ ok: true, url: location.pathname }); return; }
    if (msg.type === 'record') { recording = !!msg.on; lastSig = ''; if (recording) recordTick(); reply({ ok: true }); return; }
    if (msg.type === 'markReady') { markReady(msg).then(r => reply(r), e => reply({ ok: false, error: String(e && e.message || e) })); return true; }
    if (msg.type === 'acceptMode') { acceptMode = ['off', 'simulacion', 'real'].includes(msg.mode) ? msg.mode : 'off'; reply({ ok: true, mode: acceptMode }); return; }
  });
  window.__peyaPedidos = { v: VER, diag, readOrderDetail, readRecentRows };
})();
