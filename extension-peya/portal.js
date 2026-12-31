// Corre dentro del portal de PedidosYa (portal-app.pedidosya.com).
// Lee el menú (abre categorías para ver sus productos), pausa/activa con el interruptor
// y, desde la 0.6, cambia el PRECIO de un producto (un campo y un "Guardar", con controles
// estrictos). NUNCA toca promociones, pedidos, el estado del local ni ningún otro botón.
// No llama a servidores ni lee cookies o tokens: solo mira la página.
(function () {
  // Una copia por versión (si se actualiza la extensión, la nueva se engancha aunque haya quedado la vieja)
  const VER = (chrome.runtime && chrome.runtime.getManifest && chrome.runtime.getManifest().version) || '?';
  if (window.__peyaPortalLoaded === VER) return;
  window.__peyaPortalLoaded = VER;

  const sleep = ms => new Promise(r => setTimeout(r, ms));
  // Comparación exacta: respeta acentos ("Panaderia" ≠ "Panadería"); solo unifica espacios.
  const clean = s => String(s == null ? '' : s).normalize('NFC').replace(/\s+/g, ' ').trim();
  // Saca contadores tipo "Bebidas (12)" o "Bebidas 12 productos"
  const catLabel = s => clean(s).replace(/\s*\(\d+\)\s*$/, '').replace(/\s+\d+\s+productos?$/i, '').trim();

  // Palabras de botones que nunca se tocan, aunque parezcan una categoría
  const FORBIDDEN = /eliminar|borrar|editar|precio|crear promo|nueva promo|descuento|cerrar|abrir local|pausar local|pedido|guardar|confirmar|cancelar|agregar|crear|nuevo|nueva|duplicar|importar|exportar|salir|cerrar sesi/i;
  // '$ 1.500' o '1500,00 ARS' (así lo muestra el portal)
  const PRICE = /\$\s?\d[\d.]*(,\d+)?|\d[\d.]*(,\d+)?\s*ARS\b/i;
  const STATE_WORDS = /^(disponible|no disponible|agotado|sin stock|activo|inactivo|pausado|visible|oculto)$/i;

  // Un link que lleva a otra página del portal (Promociones, Pedidos, etc.) nunca es una categoría
  function leavesPage(el) {
    const a = el.matches('a[href]') ? el : el.querySelector('a[href]');
    if (!a) return false;
    const href = a.getAttribute('href') || '';
    if (!href || href.startsWith('#') || /^javascript:/i.test(href)) return false;
    try { return new URL(href, location.href).pathname !== location.pathname; } catch (_) { return true; }
  }

  function visible(el) {
    if (!el || !el.isConnected) return false;
    const cs = getComputedStyle(el);
    if (cs.display === 'none' || cs.visibility === 'hidden') return false;
    if (cs.display === 'contents') return true;
    const r = el.getBoundingClientRect();
    return !(r.width === 0 && r.height === 0);
  }

  // querySelectorAll que también entra en los componentes encapsulados (shadow DOM)
  function deepAll(sel, root) {
    root = root || document;
    const out = Array.from(root.querySelectorAll(sel));
    const hosts = Array.from(root.querySelectorAll('*')).filter(e => e.shadowRoot);
    if (root.shadowRoot) hosts.unshift(root);
    for (const h of hosts) out.push(...deepAll(sel, h.shadowRoot));
    return out;
  }
  function deepOne(sel, root) { return deepAll(sel, root)[0] || null; }

  // Textos visibles de un elemento, uno por renglón (sin botones ni íconos)
  // conButtons: para nombres de categoría (en algunos diseños el nombre está dentro de un botón)
  function textLines(el, conButtons) {
    const lines = [];
    const walk = n => {
      if (n.nodeType === 3) { const t = clean(n.textContent); if (t) lines.push(t); return; }
      if (n.nodeType !== 1 && n.nodeType !== 11) return;
      if (n.nodeType === 1 && n.matches(conButtons ? 'input, svg, img, [role=switch], [aria-hidden=true], style, script' : 'input, button, svg, img, [role=switch], [aria-hidden=true], style, script')) return;
      (n.shadowRoot ? [n.shadowRoot] : []).concat(Array.from(n.childNodes)).forEach(walk);
    };
    walk(el);
    return lines;
  }

  // ---------- Productos ----------
  function productItems(root) {
    return deepAll('li', root).filter(li => {
      const boxes = deepAll('input[type=checkbox]', li);
      if (boxes.length !== 1) return false;
      // li "hoja": que no contenga otros li con interruptor (evita listas anidadas)
      return !deepAll('li', li).some(x => deepOne('input[type=checkbox]', x));
    });
  }

  function productInfo(li) {
    const box = deepOne('input[type=checkbox]', li);
    const lines = textLines(li);
    let price = null;
    const priceLine = lines.find(l => PRICE.test(l));
    if (priceLine) {
      const m = priceLine.match(PRICE)[0].replace(/ARS|\$|\s/gi, '').replace(/\./g, '').replace(',', '.');
      price = parseFloat(m) || null;
    }
    // Nombre: el elemento con clase "name"/"title" si existe; si no, la primera línea que no es precio ni estado
    let name = '';
    const named = li.querySelector('[class*="name" i], [class*="title" i], [data-testid*="name" i]');
    if (named && !named.querySelector('input')) name = clean(named.innerText || named.textContent);
    if (!name || PRICE.test(name)) name = lines.find(l => !PRICE.test(l) && !STATE_WORDS.test(l)) || '';
    // Foto: una imagen real (no el ícono de cámara de "sin foto"). Solo se mira la página, no se descarga nada.
    const imgs = deepAll('img', li).filter(im => visible(im) && (im.currentSrc || im.src) && !/placeholder|camera|camara|no-?image|default/i.test(im.currentSrc || im.src));
    const photo = imgs.length > 0;
    const src = photo ? (imgs[0].currentSrc || imgs[0].src) : '';
    const photoUrl = /^https:\/\//.test(src) && src.length < 500 ? src : null;
    // Descripción: la primera línea que no es nombre, precio, estado ni botón
    const description = lines.find(l => l !== name && !PRICE.test(l) && !STATE_WORDS.test(l) && !/^(ver opciones|sin opcionales|precio original|\d+% off)$/i.test(l)) || '';
    // Promoción vigente: la etiqueta '8% OFF' al lado del precio (con promo, PedidosYa no deja cambiar el precio)
    const promoM = (lines.find(l => /\d\s*%\s*off/i.test(l)) || clean(li.innerText || '')).match(/(\d+(?:[.,]\d+)?)\s*%\s*off/i);
    const promoPct = promoM ? parseFloat(promoM[1].replace(',', '.')) || null : null;
    // 'Cambios en revisión': PedidosYa guardó un cambio y lo está revisando (unos minutos); mientras, la lista puede mostrar el precio viejo
    const inReview = /en revisi[oó]n/i.test(clean(li.innerText || li.textContent || ''));
    return { li, box, name, price, active: !!box.checked, photo, photoUrl, description: description.slice(0, 200), promoPct, inReview };
  }

  // ---------- Categorías (dos diseños) ----------
  // Ancha: lista lateral de categorías; angosta: acordeón con encabezados desplegables.
  // Tarjeta de categoría del portal: dos renglones, "Panaderia" y "12 Productos"
  const COUNT = /^(\d+)\s+productos?$/i;
  function catName(el) { return catLabel(textLines(el, true).join(' ')); }
  function catCount(el) { const L = textLines(el, true); const m = L.length && L[L.length - 1].match(COUNT); return m ? parseInt(m[1]) : null; }
  function cardCategories() {
    const cards = deepAll('button, a, [role=button], [role=tab], li, div').filter(el => {
      if (!visible(el)) return false;
      const L = textLines(el, true);
      return L.length === 2 && COUNT.test(L[1]) && L[0].length < 60 && !FORBIDDEN.test(L[0]) && !leavesPage(el);
    });
    return cards.filter(el => !cards.some(o => o !== el && o.contains(el)));
  }

  function categoryCandidates() {
    const cards = cardCategories();
    if (cards.length) {
      const seen = new Set();
      return { layout: 'tarjetas', list: cards.filter(el => { const k = catName(el); if (seen.has(k)) return false; seen.add(k); return true; }) };
    }
    const prodLis = new Set(productItems());
    const insideProduct = el => Array.from(prodLis).some(li => li.contains(el));
    const ok = el => visible(el) && !insideProduct(el) && !el.querySelector('input') && !leavesPage(el) && !el.closest('header, nav') &&
      clean(el.innerText).length > 0 && clean(el.innerText).length < 60 && !FORBIDDEN.test(clean(el.innerText));

    // Acordeón: encabezados con aria-expanded
    const acc = Array.from(document.querySelectorAll('[aria-expanded]')).filter(el =>
      ok(el) && !el.closest('nav[aria-label], header') && !/menu|men[uú] principal|usuario|perfil|notific/i.test(el.getAttribute('aria-label') || ''));
    // Lateral: pestañas o ítems de una lista de categorías
    const side = Array.from(document.querySelectorAll('[role=tab], aside li, aside button, aside a, [class*="categor" i] li, [class*="categor" i] button, [class*="sidebar" i] li'))
      .filter(ok);

    const layout = side.length >= 2 && (!acc.length || window.innerWidth >= 900) ? 'lateral' : acc.length ? 'acordeon' : 'ninguno';
    let list = layout === 'lateral' ? side : layout === 'acordeon' ? acc : [];
    // Quedarse con el elemento más externo de cada nombre y sin repetidos
    const seen = new Set();
    list = list.filter(el => !list.some(o => o !== el && o.contains(el)))
      .filter(el => { const k = catName(el); if (seen.has(k)) return false; seen.add(k); return true; });
    return { layout, list };
  }

  function productsSignature() {
    return productItems().filter(visible).map(li => productInfo(li).name).join('|');
  }

  async function waitChange(before, ms = 8000) {
    const t0 = Date.now();
    while (Date.now() - t0 < ms) {
      await sleep(300);
      const now = productsSignature();
      if (now && now !== before) { await sleep(500); return true; }
    }
    return false;
  }

  // El elemento a cliquear: si el renglón tiene un botón o link adentro, ese (el clic no baja a los hijos)
  function clickTarget(el) {
    const inner = el.matches('button, a, [role=tab], [role=button]') ? null : el.querySelector('button, a, [role=tab], [role=button]');
    return inner && !FORBIDDEN.test(clean(inner.innerText)) ? inner : el;
  }

  function isSelected(el) {
    const t = clickTarget(el);
    if (t !== el && isSelectedOne(t)) return true;
    return isSelectedOne(el);
  }
  function isSelectedOne(el) {
    return el.getAttribute('aria-selected') === 'true' || el.getAttribute('aria-expanded') === 'true' ||
      el.getAttribute('aria-current') === 'true' || /\b(active|selected|is-active|current)\b/i.test(el.className || '');
  }

  // Abre una categoría (clic en su nombre: no es un interruptor). Devuelve los productos visibles que le pertenecen.
  // Título de la categoría abierta en el portal (data-testid=item-list-header)
  function openHeader() { return deepOne('[data-testid=item-list-header] h1, [data-testid=item-list-header] h2, [data-testid=item-list-header] h3, [data-testid=item-list-header] h4, [data-testid=item-list-header] h5, [data-testid=item-list-header] h6'); }

  async function openCategory(cat, layout) {
    const before = productsSignature();
    const hdr0 = openHeader();
    const alreadyOpen = hdr0 ? clean(hdr0.textContent) === cat.name : isSelected(cat.el);
    if (!alreadyOpen) {
      const target = clickTarget(cat.el);
      target.scrollIntoView({ block: 'center' });
      target.click();
      await waitChange(before);
    }
    await sleep(400);
    // Si el portal muestra el título de la categoría abierta, tiene que ser EXACTAMENTE esta
    if (openHeader()) {
      const t0 = Date.now();
      while (clean(openHeader() && openHeader().textContent) !== cat.name && Date.now() - t0 < 8000) await sleep(300);
      if (clean(openHeader() && openHeader().textContent) !== cat.name) return null;
      await sleep(600);
    }
    const area = deepOne('[data-testid=product-page-content]');
    let items = productItems(area || undefined).filter(visible);
    if (layout === 'acordeon') {
      // En el acordeón, solo los productos debajo de este encabezado
      const region = regionOf(cat.el);
      if (region) items = items.filter(li => region.contains(li));
    }
    return items.map(productInfo);
  }

  function regionOf(header) {
    const id = header.getAttribute('aria-controls');
    if (id && document.getElementById(id)) return document.getElementById(id);
    let n = header;
    for (let i = 0; i < 4 && n; i++) {
      if (n.nextElementSibling && productItems(n.nextElementSibling).length) return n.nextElementSibling;
      n = n.parentElement;
    }
    return null;
  }

  function sessionProblem() {
    const pw = Array.from(document.querySelectorAll('input[type=password]')).some(visible);
    if (/login|signin|auth/i.test(location.pathname + location.hash) || pw) return 'La sesión del portal de Menú (portal-app.pedidosya.com) está cerrada en el Chrome de la extensión: entrá ahí con tu usuario (es otra sesión que la de la página de pedidos).';
    if (!/menu-management/.test(location.href)) return 'El portal no está en la página de Menú (menu-management-v2).';
    const dlg = Array.from(document.querySelectorAll('[role=dialog], [role=alertdialog], dialog[open]')).find(visible);
    if (dlg) return 'Hay una ventana abierta en el portal ("' + clean(dlg.innerText).slice(0, 60) + '"): cerrala a mano.';
    return null;
  }

  // ---------- Lectura completa ----------
  async function readAll() {
    await dismissNags();
    const prob = sessionProblem();
    if (prob) return { ok: false, error: prob };
    const { layout, list } = categoryCandidates();
    if (!list.length) return { ok: false, error: 'No encontré la lista de categorías. Usá "Diagnóstico" y mandáselo a Claude.' };
    const cats = list.map(el => ({ el, name: catName(el), count: catCount(el) })).filter(c => c.name);
    const items = [];
    const warnings = [];
    let partial = false;
    progress('Encontré ' + cats.length + ' categorías (diseño ' + layout + '): ' + cats.map(c => c.name).join(', '));
    let n = 0;
    for (const cat of cats) {
      progress('Leyendo "' + cat.name + '" (' + (++n) + ' de ' + cats.length + ')…');
      const p2 = sessionProblem();
      if (p2) return { ok: false, error: p2 };
      if (cat.count === 0) continue; // el portal dice "0 Productos": no hay nada que leer
      const prods = await openCategory(cat, layout);
      if (!prods) { warnings.push('"' + cat.name + '" no se abrió'); partial = true; continue; }
      if (!prods.length) { warnings.push('"' + cat.name + '" sin productos o no se abrió'); partial = true; continue; }
      const names = new Set();
      for (const p of prods) {
        if (!p.name) { warnings.push('Un producto sin nombre en "' + cat.name + '"'); partial = true; continue; }
        if (names.has(p.name)) { warnings.push('"' + p.name + '" aparece dos veces en "' + cat.name + '"'); continue; }
        names.add(p.name);
        items.push({ category: cat.name, name: p.name, price: p.price, active: p.active, photo: p.photo, photoUrl: p.photoUrl, description: p.description, promoPct: p.promoPct || null, inReview: !!p.inReview });
      }
      if (cat.count != null && names.size !== cat.count) warnings.push('"' + cat.name + '": el portal dice ' + cat.count + ' productos y leí ' + names.size);
    }
    return { ok: true, items, warnings, partial, layout };
  }

  // ---------- Buscar un producto exacto (para simular o, en la etapa 4, cambiar) ----------
  async function locate(category, name) {
    await dismissNags();
    const prob = sessionProblem();
    if (prob) return { ok: false, error: prob };
    const { layout, list } = categoryCandidates();
    const matches = list.filter(el => catName(el) === clean(category));
    if (!matches.length) return { ok: false, error: 'No encontré la categoría exacta "' + category + '" en el portal' };
    if (matches.length > 1) return { ok: false, error: 'Hay más de una categoría "' + category + '"' };
    const prods = await openCategory({ el: matches[0], name: clean(category) }, layout);
    if (!prods) return { ok: false, error: 'No se abrió la categoría "' + category + '" en el portal' };
    const found = prods.filter(p => p.name === clean(name));
    if (!found.length) return { ok: false, error: 'No encontré "' + name + '" dentro de "' + category + '"' };
    if (found.length > 1) return { ok: false, error: '"' + name + '" aparece más de una vez en "' + category + '"' };
    return { ok: true, active: found[0].active, price: found[0].price, photo: found[0].photo, photoUrl: found[0].photoUrl, promoPct: found[0].promoPct || null, inReview: !!found[0].inReview, layout, _item: found[0] };
  }

  // ---------- ETAPA 4: cambiar UN producto (solo el interruptor y su ventana) ----------
  // Ventanas y paneles laterales abiertos (en el portal, "Establecer como no disponible" es un panel que entra por la derecha)
  function dialogs() {
    const found = deepAll('[role=dialog], [role=alertdialog], dialog[open], .MuiDrawer-root, .MuiModal-root, [class*="drawer" i], [class*="sheet" i], [class*="modal" i]')
      .filter(el => visible(el) && textLines(el, true).length > 0);
    const panel = unavailablePanel();
    if (panel && !found.some(d => d.contains(panel) || panel.contains(d))) found.unshift(panel);
    return found.filter(el => !found.some(o => o !== el && o.contains(el)));
  }
  // El panel "Establecer como no disponible": el contenedor más chico que tiene ese título y el botón Confirmar
  function unavailablePanel() {
    const titles = deepAll('h1, h2, h3, h4, h5, h6, p, span, div').filter(el => visible(el) && clean(el.textContent) === 'Establecer como no disponible');
    for (const t of titles) {
      let n = t.parentElement;
      while (n && n !== document.body) {
        if (exactIn(n, 'Confirmar', 'button, [role=button]').length && exactIn(n, 'Cancelar', 'button, [role=button]').length) return n;
        n = n.parentElement || (n.getRootNode && n.getRootNode().host) || null;
      }
    }
    return null;
  }
  // El radio que corresponde a una opción: el del contenedor más cercano que tenga uno solo
  function radioOf(el, stop) {
    let n = el;
    while (n && n !== stop) {
      const rs = deepAll('input[type=radio], [role=radio]', n);
      if (rs.length === 1) return rs[0];
      if (rs.length > 1) return null;
      n = n.parentElement;
    }
    return null;
  }
  function exactIn(root, text, sel) {
    return deepAll(sel || 'label, button, [role=radio], [role=option], [role=menuitem], li, p, span, div', root)
      .filter(el => visible(el) && clean(textLines(el, true).join(' ')) === text);
  }
  function innermost(list) { return list.filter(el => !list.some(o => o !== el && el.contains(o))); }
  async function waitFor(fn, ms) { const t0 = Date.now(); while (Date.now() - t0 < ms) { const v = fn(); if (v) return v; await sleep(250); } return fn(); }
  // Carteles de publicidad del portal (ej. "Carga el nuevo menú de tu local físico"): se cierran con
  // "No ahora". Solo botones de rechazo con ese texto exacto, nunca dentro de un producto ni en una
  // ventana con campos o interruptores. No toca nada más.
  const NAG_BTN = /^(no ahora|ahora no|más tarde|mas tarde|en otro momento|omitir)$/i;
  async function dismissNags() {
    let n = 0;
    for (let i = 0; i < 3; i++) {
      const btn = innermost(deepAll('button, [role=button]').filter(b => visible(b) && (NAG_BTN.test(clean(textLines(b, true).join(' '))) || b.getAttribute('data-testid') === 'drawer-not-now-btn')))
        .find(b => {
          if (b.closest('li') && deepOne('input[type=checkbox]', b.closest('li'))) return false;
          const dlg = dialogs().find(d => d.contains(b));
          return !dlg || !deepOne('input[type=checkbox], input[type=radio], input[type=text], input[type=number], textarea', dlg);
        });
      if (!btn) break;
      btn.click(); n++;
      await sleep(1200);
    }
    if (n) try { chrome.runtime.sendMessage({ type: 'progress', text: 'Cerré ' + n + ' cartel(es) de publicidad del portal ("No ahora").' }); } catch (_) {}
    return n;
  }
  async function cancelDialog(dlg) {
    const b = innermost(exactIn(dlg, 'Cancelar', 'button, [role=button]'))[0] || deepOne('button[aria-label*="errar" i], button[aria-label*="lose" i]', dlg);
    if (b) { b.click(); await sleep(800); }
  }

  async function apply(category, name, action) {
    await dismissNags();
    if (dialogs().length) return { ok: false, error: 'Hay una ventana abierta en el portal: cerrala a mano antes.' };
    const r = await locate(category, name);
    if (!r.ok) return r;
    const it = r._item;
    const want = action === 'pause' ? false : true;
    if (it.active === want) return { ok: true, already: true, active: it.active };
    // Revisar otra vez justo antes del clic: mismo producto, mismo nombre, un solo interruptor
    if (!it.li.isConnected || productInfo(it.li).name !== clean(name)) return { ok: false, error: 'El producto cambió en pantalla antes del clic; no toqué nada' };
    it.box.scrollIntoView({ block: 'center' });
    await sleep(300);
    it.box.click();                       // ÚNICO clic sobre el producto: su interruptor
    if (action === 'activate') {
      await sleep(1500);
      const d = dialogs();
      if (d.length) return { ok: false, error: 'Apareció una ventana inesperada al activar: "' + clean(textLines(d[0], true).join(' ')).slice(0, 120) + '". No toqué nada más.' };
      return { ok: true, clicked: true };
    }
    // Pausar: ventana "Establecer como no disponible"
    const dlg = await waitFor(() => unavailablePanel() || deepAll('[role=dialog], [role=alertdialog], dialog[open]').filter(visible)[0], 8000);
    if (!dlg) return { ok: false, error: 'No apareció la ventana "Establecer como no disponible" (revisá el portal: el interruptor pudo haber cambiado)' };
    const txt = clean(textLines(dlg, true).join(' '));
    if (!/no disponible/i.test(txt) || !txt.includes(clean(name))) {
      await cancelDialog(dlg);
      return { ok: false, error: 'La ventana no muestra "' + name + '" (dice: "' + txt.slice(0, 160) + '"). Toqué Cancelar.' };
    }
    const opt = innermost(exactIn(dlg, 'Hasta que lo vuelva a activar'))[0];
    if (!opt) { await cancelDialog(dlg); return { ok: false, error: 'No encontré la opción "Hasta que lo vuelva a activar" (la ventana dice: "' + txt.slice(0, 200) + '"). Toqué Cancelar.' }; }
    const radio = radioOf(opt, dlg);
    const optClick = opt.closest('label, [role=radio], button, li') || (radio && (radio.closest('label') || radio)) || opt;
    optClick.click();
    await sleep(700);
    if (radio && !(radio.checked || radio.getAttribute('aria-checked') === 'true')) { radio.click(); await sleep(500); }
    if (radio && !(radio.checked || radio.getAttribute('aria-checked') === 'true')) {
      await cancelDialog(dlg);
      return { ok: false, error: 'No quedó elegida la opción "Hasta que lo vuelva a activar". Toqué Cancelar.' };
    }
    const conf = innermost(exactIn(dlg, 'Confirmar', 'button, [role=button]'))[0];
    if (!conf || conf.disabled || conf.getAttribute('aria-disabled') === 'true') { await cancelDialog(dlg); return { ok: false, error: 'El botón Confirmar no está disponible. Toqué Cancelar.' }; }
    conf.click();
    const closed = await waitFor(() => !dlg.isConnected || !visible(dlg), 8000);
    if (!closed) return { ok: false, error: 'La ventana no se cerró después de Confirmar: revisá el portal' };
    return { ok: true, clicked: true };
  }

  // ---------- PRECIOS: editar el precio de UN producto ----------
  // Cómo: abre la edición del producto (clic en su nombre o en su precio), busca UN solo campo
  // cuyo valor sea el precio actual, escribe el nuevo y toca UN solo botón "Guardar".
  // Si algo no coincide exacto, cancela sin guardar y avisa (con lo que vio, para ajustarlo).
  const num = v => { const t = String(v == null ? '' : v).replace(/[^\d.,]/g, ''); if (!t) return NaN; if (/,\d{1,2}$/.test(t)) return parseFloat(t.replace(/\./g, '').replace(',', '.')); if (/^\d{1,3}(\.\d{3})+$/.test(t)) return parseFloat(t.replace(/\./g, '')); return parseFloat(t.replace(/,/g, '')); };
  function priceInputs(root, current) {
    return deepAll('input', root).filter(i => visible(i) && !/^(checkbox|radio|hidden|file|button|submit)$/i.test(i.type || '') && !i.disabled && !i.readOnly &&
      Math.abs(num(i.value) - current) < 0.5);
  }
  const SAVE = /^(guardar|guardar cambios|actualizar|confirmar|aplicar)$/i;
  function saveButtons(root) {
    return innermost(deepAll('button, [role=button]', root).filter(b => visible(b) && SAVE.test(clean(textLines(b, true).join(' ')))));
  }
  function setNativeValue(input, value) {
    const proto = Object.getPrototypeOf(input);
    const desc = Object.getOwnPropertyDescriptor(proto, 'value') || Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value');
    input.focus();
    desc.set.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
  }
  // Abre la edición del producto. Devuelve { root, url0 } (root = ventana/panel o la página si cambió la dirección)
  async function openEditorFor(it) {
    const url0 = location.href;
    const named = it.li.querySelector('[class*="name" i], [class*="title" i], [data-testid*="name" i]');
    const priceEl = deepAll('p, span, div', it.li).filter(e => visible(e) && PRICE.test(clean(e.textContent)) && clean(e.textContent).length < 25)[0];
    const editBtn = innermost(deepAll('button, a, [role=button]', it.li).filter(b => visible(b) && /editar|edit/i.test((b.getAttribute('aria-label') || '') + ' ' + clean(b.innerText))))[0];
    const tries = [priceEl, editBtn, named].filter(Boolean);
    for (const t of tries) {
      const before = dialogs().length;
      t.scrollIntoView({ block: 'center' });
      await sleep(200);
      t.click();
      const got = await waitFor(() => (dialogs().length > before ? dialogs()[0] : null) || (location.href !== url0 ? document.body : null) ||
        (priceInputs(it.li, it.price).length ? it.li : null), 6000);
      if (got) {
        if (got === it.li || got === document.body) return { root: got, url0 };
        // Encima de 'Editar producto' suele abrirse el cartel '¡Mejora tus precios!' (subir la carta del local): se saltea con 'No ahora'
        await sleep(700);
        await dismissNags();
        const ds = dialogs();
        const mine = ds.find(d => priceInputs(d, it.price).length) || ds.find(d => clean(textLines(d, true).join(' ')).includes(clean(it.name))) || (got.isConnected ? got : ds[0]);
        return { root: mine || got, url0 };
      }
    }
    return { root: null, url0 };
  }
  async function closeEditor(root, url0) {
    if (root && root !== document.body && root.isConnected && dialogs().includes(root)) await cancelDialog(root);
    if (root && root.isConnected && dialogs().includes(root)) { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); await sleep(600); }
    if (location.href !== url0) { history.back(); await sleep(1500); }
  }
  function shortStructure(root) {
    const out = [];
    let n = 0;
    (function walk(el, d) {
      if (n > 250 || d > 25 || !(el instanceof Element) || /^(SCRIPT|STYLE|SVG|PATH)$/i.test(el.tagName) || !visible(el)) return;
      n++;
      const a = [];
      if (typeof el.className === 'string' && el.className) a.push('.' + el.className.trim().split(/\s+/).slice(0, 2).join('.').slice(0, 40));
      ['role', 'type', 'name', 'data-testid', 'aria-label', 'placeholder'].forEach(k => { if (el.hasAttribute(k)) a.push(k + '=' + String(el.getAttribute(k)).slice(0, 30)); });
      if (el.tagName === 'INPUT') a.push('value=' + String(el.value).slice(0, 20));
      const own = Array.from(el.childNodes).filter(x => x.nodeType === 3).map(x => clean(x.textContent)).join(' ').slice(0, 40);
      out.push('  '.repeat(Math.min(d, 10)) + el.tagName.toLowerCase() + (a.length ? ' ' + a.join(' ') : '') + (own ? ' "' + own + '"' : ''));
      if (el.shadowRoot) Array.from(el.shadowRoot.children).forEach(c => walk(c, d + 1));
      Array.from(el.children).forEach(c => walk(c, d + 1));
    })(root, 0);
    return out.join('\n');
  }

  async function setPrice(category, name, price) {
    await dismissNags();
    if (dialogs().length) return { ok: false, error: 'Hay una ventana abierta en el portal: cerrala a mano antes.' };
    const r = await locate(category, name);
    if (!r.ok) return r;
    const it = r._item;
    if (it.price == null) return { ok: false, error: 'No pude leer el precio actual de "' + name + '" en la lista' };
    if (Math.abs(it.price - price) < 0.5) return { ok: true, already: true };
    if (it.inReview) return { ok: false, inReview: true, error: 'PedidosYa todavía está revisando el último cambio de "' + name + '" (Cambios en revisión): no toco nada hasta que lo publique.' };
    if (it.promoPct) return { ok: false, promoPct: it.promoPct, error: 'PedidosYa no deja cambiar el precio de "' + name + '" porque tiene una promoción vigente (' + it.promoPct + '% OFF). Sacá la promo en el portal o esperá a que termine, y volvé a mandar el precio.' };
    const { root, url0 } = await openEditorFor(it);
    if (!root) return { ok: false, error: 'No se abrió la edición de "' + name + '" (probé con el precio, un botón Editar y el nombre). Usá "Diagnóstico de precio" y mandáselo a Claude.' };
    await sleep(800);
    const fail = async (msg) => { const st = shortStructure(root); await closeEditor(root, url0); return { ok: false, error: msg + ' No guardé nada.', structure: st }; };
    // Si se abrió una página o ventana, tiene que mostrar el nombre del producto
    if (root !== it.li && !clean(textLines(root, true).join(' ')).includes(clean(name)) && !Array.from(deepAll('input', root)).some(i => clean(i.value) === clean(name))) {
      return fail('La edición que se abrió no muestra "' + name + '".');
    }
    // Con una promoción vigente (el '% OFF' de la lista) PedidosYa no deja tocar el precio: lo dice en la ventana
    if (/no es posible editar[^.]*precio[^.]*promoci[oó]n/i.test(clean(textLines(root, true).join(' ')))) {
      return fail('PedidosYa no deja cambiar el precio de "' + name + '" porque tiene una promoción vigente (el "% OFF"). Sacá la promo en el portal o esperá a que termine, y volvé a mandar el precio.');
    }
    const inputs = priceInputs(root, it.price);
    if (inputs.length !== 1) return fail(inputs.length ? 'Hay ' + inputs.length + ' campos con el precio actual ($' + it.price + '): no sé cuál es.' : 'No encontré un campo con el precio actual ($' + it.price + ').');
    const input = inputs[0];
    const usesComma = /,/.test(input.value);
    setNativeValue(input, usesComma ? String(price).replace('.', ',') : String(price));
    await sleep(500);
    if (Math.abs(num(input.value) - price) >= 0.5) return fail('El campo no tomó el precio nuevo (quedó "' + input.value + '").');
    input.dispatchEvent(new Event('blur', { bubbles: true }));
    await sleep(400);
    const saves = saveButtons(root === it.li ? it.li : root);
    if (saves.length !== 1) return fail(saves.length ? 'Hay ' + saves.length + ' botones para guardar: no sé cuál tocar.' : 'No encontré el botón Guardar.');
    const btn = saves[0];
    if (btn.disabled || btn.getAttribute('aria-disabled') === 'true') return fail('El botón Guardar está deshabilitado.');
    btn.click();                                  // ÚNICO clic de guardado
    // Esperar a que la edición se cierre sola (el portal terminó de guardar). No volver atrás antes.
    const closed = await waitFor(() => (!btn.isConnected || !visible(btn)) ? true : null, 12000);
    if (!closed) {
      const txt = clean(textLines(root, true).join(' '));
      const photo = /foto|imagen/i.test(txt);
      await closeEditor(root, url0);
      return { ok: false, error: photo
        ? 'PedidosYa no deja guardar el precio de "' + name + '" (seguramente porque no tiene FOTO: sin foto el portal no publica el precio). Subile una foto a mano en el portal y volvé a probar. No quedó guardado.'
        : 'Toqué Confirmar pero la edición de "' + name + '" no se cerró (¿pide algún dato obligatorio?). Revisalo en el portal. No quedó guardado.' };
    }
    await sleep(1500);
    await dismissNags();
    if (location.href !== url0) { history.back(); await sleep(1500); }
    return { ok: true, clicked: true };
  }

  // ---------- FOTOS: subir la foto de UN producto (pedido a mano desde Kiosco Pro) ----------
  // Cómo (grabado el 29/12): Editar producto → el campo de archivo oculto recibe la foto (sin abrir el
  // explorador) → panel "Editar foto" (recorte) → su Confirmar → "Subiendo ..." → Confirmar de Editar producto.
  // Nunca toca "Eliminar producto" ni otros campos. Si algo no coincide, cancela y avisa.
  function drawerTitled(title) {
    return deepAll('[data-testid=ReusableDrawerHeader-title]').filter(h => visible(h) && clean(h.textContent) === title)
      .map(h => h.closest('.MuiPaper-root') || h.closest('.MuiDrawer-root')).filter(Boolean)[0] || null;
  }
  async function photoFile(dataUrl, filename) {
    const img = await new Promise((res, rej) => { const im = new Image(); im.onload = () => res(im); im.onerror = () => rej(new Error('No pude abrir la foto')); im.src = dataUrl; });
    // Recorte al centro en 4:3 (el formato del portal: 720x540), así el recorte de PedidosYa toma la foto entera
    const iw = img.naturalWidth, ih = img.naturalHeight;
    let sw = iw, sh = Math.round(iw * 3 / 4);
    if (sh > ih) { sh = ih; sw = Math.round(ih * 4 / 3); }
    const sx = Math.round((iw - sw) / 2), sy = Math.round((ih - sh) / 2);
    const w = Math.min(1600, Math.max(720, sw)), h = Math.round(w * 3 / 4);   // al menos 720x540 (si es más chica, se agranda)
    const c = document.createElement('canvas'); c.width = w; c.height = h;
    const g = c.getContext('2d'); g.imageSmoothingQuality = 'high'; g.fillStyle = '#fff'; g.fillRect(0, 0, w, h); g.drawImage(img, sx, sy, sw, sh, 0, 0, w, h);
    const blob = await new Promise(res => c.toBlob(res, 'image/jpeg', 0.92));
    return { file: new File([blob], (filename || 'foto').replace(/[^\w.-]+/g, '_').replace(/\.\w+$/, '') + '.jpg', { type: 'image/jpeg' }), w, h };
  }
  async function setPhoto(category, name, dataUrl, filename) {
    await dismissNags();
    if (dialogs().length) return { ok: false, error: 'Hay una ventana abierta en el portal: cerrala a mano antes.' };
    let pf;
    try { pf = await photoFile(dataUrl, filename); } catch (e) { return { ok: false, error: e.message }; }
    const r = await locate(category, name);
    if (!r.ok) return r;
    const it = r._item;
    const { root, url0 } = await openEditorFor(it);
    if (!root) return { ok: false, error: 'No se abrió la edición de "' + name + '".' };
    await sleep(800);
    const fail = async (msg) => {
      const st = shortStructure(document.body);
      const crop = drawerTitled('Editar foto');
      if (crop) { const c = deepOne('[data-testid=drawer-cancel-btn]', crop); if (c) { c.click(); await sleep(800); } }
      await closeEditor(root, url0);
      return { ok: false, error: msg + ' No guardé nada.', structure: st };
    };
    const edit = drawerTitled('Editar producto');
    if (!edit) return fail('No apareció el panel "Editar producto".');
    if (!Array.from(deepAll('input', edit)).some(i => clean(i.value) === clean(name)) && !clean(textLines(edit, true).join(' ')).includes(clean(name)))
      return fail('El panel que se abrió no es de "' + name + '".');
    if (!exactIn(edit, 'Cargar foto del producto', 'button, [role=button]').length && !deepAll('input[type=file]', edit).length)
      return fail('No encontré "Cargar foto del producto" en el panel.');
    const files = deepAll('input[type=file]').filter(i => edit.contains(i) || !dialogs().some(d => d !== edit && d.contains(i)));
    const inEdit = files.filter(i => edit.contains(i));
    const input = inEdit.length === 1 ? inEdit[0] : (files.length === 1 ? files[0] : null);
    if (!input) return fail(files.length ? 'Hay ' + files.length + ' campos de foto: no sé cuál es.' : 'No encontré el campo de la foto.');
    const dt = new DataTransfer(); dt.items.add(pf.file);
    input.files = dt.files;                         // como si la eligieras en el explorador, sin abrirlo
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
    const crop = await waitFor(() => drawerTitled('Editar foto'), 15000);
    if (!crop) return fail('Puse la foto pero no apareció "Editar foto".');
    await sleep(1500);
    const ok1 = deepAll('[data-testid=drawer-confirm-btn]', crop).filter(visible);
    if (ok1.length !== 1 || ok1[0].disabled) return fail('No encontré el Confirmar de "Editar foto".');
    ok1[0].click();                                 // Confirmar del recorte (sin mover nada)
    const back = await waitFor(() => !drawerTitled('Editar foto') ? true : null, 10000);
    if (!back) return fail('"Editar foto" no se cerró.');
    await sleep(800);
    const up = await waitFor(() => /subiendo/i.test(textLines(edit, true).join(' ')) ? null : true, 90000);
    if (!up) return fail('La foto quedó "Subiendo ..." más de 90 segundos.');
    await sleep(1000);
    if (/error|no se pudo|inv[aá]lid/i.test(textLines(edit, true).join(' ').replace(/Ingresar el nombre[^]*?$/, '')) && !edit.querySelector('img'))
      return fail('PedidosYa mostró un error con la foto.');
    const saves = deepAll('[data-testid=drawer-confirm-btn]', edit).filter(visible);
    if (saves.length !== 1) return fail('No encontré un solo Confirmar en "Editar producto".');
    if (saves[0].disabled || saves[0].getAttribute('aria-disabled') === 'true') return fail('El Confirmar de "Editar producto" está deshabilitado.');
    saves[0].click();                               // Confirmar del producto
    const closed = await waitFor(() => (!edit.isConnected || !visible(edit)) ? true : null, 15000);
    if (!closed) return fail('Toqué Confirmar pero "Editar producto" no se cerró.');
    await sleep(1500);
    if (location.href !== url0) { history.back(); await sleep(1500); }
    return { ok: true, w: pf.w, h: pf.h };
  }

  // ---------- Alta de productos (lo pide la persona tocando "Publicar" en Kiosco Pro) ----------
  // Recorrido grabado: categoría → "Agregar un producto" → foto (Editar foto → Confirmar → Subiendo) →
  // nombre, descripción y precio → Confirmar → aparece "Agregado de producto en revisión".
  // Nunca toca Eliminar, opcionales, etiquetas, promociones ni el estado del local.
  function findCategory(category) {
    const { layout, list } = categoryCandidates();
    return { layout, matches: list.filter(el => catName(el) === clean(category)) };
  }
  async function closeDrawer(d) {
    if (!d || !d.isConnected) return;
    const c = deepOne('[data-testid=drawer-cancel-btn]', d) || deepOne('[data-testid=ReusableDrawerHeader-close-ico]', d);
    if (c) { c.click(); await sleep(1000); }
  }
  async function createCategoryNamed(category) {
    const btns = deepAll('[data-testid=add-category-btn]').filter(visible);
    if (btns.length !== 1) return { ok: false, error: 'No encontré "Agregar una categoría".' };
    btns[0].click();
    const d = await waitFor(() => dialogs().find(x => deepOne('input[name=name]', x)), 10000);
    if (!d) return { ok: false, error: 'No se abrió la ventana para crear la categoría.' };
    setNativeValue(deepOne('input[name=name]', d), category);
    await sleep(600);
    const ok = deepAll('[data-testid=drawer-confirm-btn]', d).filter(visible);
    if (ok.length !== 1 || ok[0].disabled) { await closeDrawer(d); return { ok: false, error: 'No pude confirmar la categoría nueva.' }; }
    ok[0].click();
    const closed = await waitFor(() => (!d.isConnected || !visible(d)) ? true : null, 15000);
    if (!closed) { await closeDrawer(d); return { ok: false, error: 'La ventana de la categoría no se cerró.' }; }
    const found = await waitFor(() => findCategory(category).matches.length === 1 ? true : null, 15000);
    return found ? { ok: true } : { ok: false, error: 'Creé la categoría "' + category + '" pero no aparece en la lista.' };
  }
  async function uploadPhotoInto(drawer, pf) {
    const files = deepAll('input[type=file]').filter(i => drawer.contains(i));
    if (files.length !== 1) return files.length ? 'Hay ' + files.length + ' campos de foto: no sé cuál es.' : 'No encontré el campo de la foto.';
    const dt = new DataTransfer(); dt.items.add(pf.file);
    files[0].files = dt.files;
    files[0].dispatchEvent(new Event('input', { bubbles: true }));
    files[0].dispatchEvent(new Event('change', { bubbles: true }));
    const crop = await waitFor(() => drawerTitled('Editar foto'), 15000);
    if (!crop) return 'Puse la foto pero no apareció "Editar foto".';
    await sleep(1500);
    const ok1 = deepAll('[data-testid=drawer-confirm-btn]', crop).filter(visible);
    if (ok1.length !== 1 || ok1[0].disabled) return 'No encontré el Confirmar de "Editar foto".';
    ok1[0].click();
    if (!(await waitFor(() => !drawerTitled('Editar foto') ? true : null, 10000))) return '"Editar foto" no se cerró.';
    await sleep(800);
    if (!(await waitFor(() => /subiendo/i.test(textLines(drawer, true).join(' ')) ? null : true, 90000))) return 'La foto quedó "Subiendo ..." más de 90 segundos.';
    await sleep(1000);
    return null;
  }
  async function createProduct(d) {
    await dismissNags();
    const prob = sessionProblem();
    if (prob) return { ok: false, error: prob };
    if (dialogs().length) return { ok: false, error: 'Hay una ventana abierta en el portal: cerrala a mano antes.' };
    if (!(d.price > 0) || !clean(d.name) || !clean(d.description)) return { ok: false, error: 'Faltan el nombre, la descripción o el precio.' };
    let pf;
    try { pf = await photoFile(d.dataUrl, d.filename); } catch (e) { return { ok: false, error: 'No pude preparar la foto: ' + e.message }; }
    let { layout, matches } = findCategory(d.category);
    if (!matches.length && d.createCategory) {
      progress('Creando la categoría "' + d.category + '" en PedidosYa…');
      const c = await createCategoryNamed(d.category);
      if (!c.ok) return c;
      ({ layout, matches } = findCategory(d.category));
    }
    if (!matches.length) return { ok: false, error: 'No encontré la categoría exacta "' + d.category + '" en el portal.' };
    if (matches.length > 1) return { ok: false, error: 'Hay más de una categoría "' + d.category + '".' };
    const prods = await openCategory({ el: matches[0], name: clean(d.category) }, layout);
    if (!prods) return { ok: false, error: 'No se abrió la categoría "' + d.category + '".' };
    if (prods.some(x => x.name.toLowerCase() === clean(d.name).toLowerCase())) return { ok: false, exists: true, error: 'Ya hay un "' + d.name + '" en "' + d.category + '": no creo otro.' };
    const adds = deepAll('[data-testid=add-product-btn]').filter(visible);
    if (adds.length !== 1) return { ok: false, error: 'No encontré un solo "Agregar un producto" en la categoría.' };
    adds[0].click();
    const dr = await waitFor(() => drawerTitled('Agregar un producto'), 10000);
    if (!dr) return { ok: false, error: 'No se abrió "Agregar un producto".' };
    await sleep(800);
    const fail = async (msg) => {
      const st = shortStructure(document.body);
      const crop = drawerTitled('Editar foto');
      if (crop) await closeDrawer(crop);
      await closeDrawer(dr);
      return { ok: false, error: msg + ' No guardé nada.', structure: st };
    };
    // La categoría ya viene elegida: tiene que ser esta
    const combo = deepAll('[role=combobox]', dr).find(c => { const fc = c.closest('.MuiFormControl-root'); return fc && /categor/i.test(clean((deepOne('label', fc) || {}).textContent)); });
    if (!combo || clean(combo.textContent).toLowerCase() !== clean(d.category).toLowerCase()) return fail('El formulario no tiene elegida la categoría "' + d.category + '" (dice "' + (combo ? clean(combo.textContent) : '?') + '").');
    const err = await uploadPhotoInto(dr, pf);
    if (err) return fail(err);
    const nameIn = deepOne('input[name=name]', dr), descIn = deepOne('textarea[name=description]', dr), priceIn = deepOne('input[name=unitPrice]', dr);
    if (!nameIn || !descIn || !priceIn) return fail('No encontré los campos de nombre, descripción o precio.');
    setNativeValue(nameIn, clean(d.name)); await sleep(300);
    setNativeValue(descIn, clean(d.description)); await sleep(300);
    setNativeValue(priceIn, String(Math.round(d.price))); await sleep(600);
    if (clean(nameIn.value) !== clean(d.name) || parseFloat(priceIn.value) !== Math.round(d.price)) return fail('Los datos no quedaron cargados en el formulario.');
    const saves = deepAll('[data-testid=drawer-confirm-btn]', dr).filter(visible);
    if (saves.length !== 1) return fail('No encontré un solo Confirmar en "Agregar un producto".');
    if (saves[0].disabled || saves[0].getAttribute('aria-disabled') === 'true') return fail('El Confirmar está deshabilitado (falta algún dato).');
    saves[0].click();
    const closed = await waitFor(() => (!dr.isConnected || !visible(dr)) ? true : null, 20000);
    if (!closed) return fail('Toqué Confirmar pero "Agregar un producto" no se cerró (' + clean(textLines(dr, true).filter(t => /requerid|obligator|inv[aá]lid|error/i.test(t)).join(' · ')).slice(0, 120) + ').');
    await sleep(2500);
    const v = await locate(d.category, clean(d.name));
    if (!v.ok) return { ok: false, created: true, error: 'Confirmé el alta pero todavía no lo veo en la lista: fijate en el portal. (' + v.error + ')' };
    return { ok: true, price: v.price, active: v.active, photo: v.photo, photoUrl: v.photoUrl || null, w: pf.w, h: pf.h };
  }

  // Abre la edición, copia su estructura (sin guardar) y la cierra
  async function priceDiag(category, name) {
    await dismissNags();
    if (dialogs().length) return { ok: false, error: 'Hay una ventana abierta en el portal: cerrala a mano antes.' };
    const r = await locate(category, name);
    if (!r.ok) return r;
    const it = r._item;
    const lines = ['Diagnóstico de precio · "' + name + '" en "' + category + '" · precio en la lista: ' + it.price, '--- Renglón del producto ---', shortStructure(it.li)];
    const { root, url0 } = await openEditorFor(it);
    if (!root) lines.push('--- No se abrió ninguna edición (probé precio, botón Editar y nombre) ---');
    else {
      await sleep(800);
      lines.push('--- Se abrió: ' + (root === document.body ? 'otra página ' + location.pathname : root === it.li ? 'edición en el mismo renglón' : 'una ventana/panel') + ' ---');
      lines.push('Campos con el precio actual: ' + priceInputs(root, it.price).length + ' · botones de guardar: ' + saveButtons(root).length);
      lines.push(shortStructure(root));
      await closeEditor(root, url0);
    }
    return { ok: true, text: lines.join('\n').replace(/[\w.+-]+@[\w-]+\.[\w.]+/g, '[mail]') };
  }

  // ---------- Diagnóstico: estructura de la página, sin datos de clientes ----------
  function diag(compact) {
    const out = [];
    const NOISE = /^(ng-star-inserted|ng-tns-|ng-trigger|cdk-|mat-|css-|sc-|jss)/;
    out.push('URL: ' + location.origin + location.pathname);
    out.push('Ventana: ' + window.innerWidth + 'x' + window.innerHeight);
    const { layout, list } = categoryCandidates();
    out.push('Diseño detectado: ' + layout + ' · categorías: ' + list.map(el => catName(el)).join(' | '));
    const prods = productItems();
    out.push('Productos con interruptor visibles: ' + prods.filter(visible).length + ' (total ' + prods.length + ')');
    prods.slice(0, 8).forEach(li => { const p = productInfo(li); out.push('  · ' + JSON.stringify({ name: p.name, price: p.price, active: p.active })); });
    out.push('Marco: ' + (window.top === window ? 'principal' : 'incrustado') + ' · elementos: ' + document.querySelectorAll('*').length +
      ' · iframes: ' + document.querySelectorAll('iframe').length + ' · componentes encapsulados: ' + deepAll('*').filter(e => e.shadowRoot).length);
    out.push('--- Estructura (resumida) ---');
    let count = 0;
    (function walk(el, depth) {
      if (count > 1500 || depth > 40) return;
      if (!(el instanceof Element) || /^(SCRIPT|STYLE|SVG|PATH|NOSCRIPT|META|LINK)$/i.test(el.tagName)) return;
      if (!visible(el) && el !== document.body) return;
      count++;
      const attrs = [];
      if (el.id) attrs.push('#' + el.id.slice(0, 30));
      if (typeof el.className === 'string' && el.className) { const cl = el.className.trim().split(/\s+/).filter(c => !compact || !NOISE.test(c)); if (cl.length) attrs.push('.' + cl.slice(0, 3).join('.').slice(0, 60)); }
      ['role', 'aria-expanded', 'aria-selected', 'aria-controls', 'aria-label', 'data-testid', 'type', 'name', 'placeholder'].forEach(a => { if (el.hasAttribute(a)) attrs.push(a + '=' + String(el.getAttribute(a)).slice(0, 30)); });
      if (el.matches('input[type=checkbox]')) attrs.push(el.checked ? 'CHECKED' : 'unchecked');
      const own = Array.from(el.childNodes).filter(n => n.nodeType === 3).map(n => clean(n.textContent)).join(' ').slice(0, 40);
      out.push((compact ? ' ' : '  ').repeat(Math.min(depth, compact ? 30 : 12)) + el.tagName.toLowerCase() + (attrs.length ? ' ' + attrs.join(' ') : '') + (own ? ' "' + own + '"' : ''));
      if (el.tagName === 'IFRAME') out.push('  '.repeat(Math.min(depth + 1, 12)) + '[iframe ' + (function () { try { const u = new URL(el.src, location.href); return u.origin + u.pathname; } catch (_) { return el.src; } })() + ']');
      if (el.shadowRoot) { out.push('  '.repeat(Math.min(depth + 1, 12)) + '#shadow'); Array.from(el.shadowRoot.children).forEach(c => walk(c, depth + 2)); }
      Array.from(el.children).forEach(c => walk(c, depth + 1));
    })(document.body, 0);
    // Por las dudas: sacar teléfonos y mails si apareciera alguno
    return out.join('\n').replace(/[\w.+-]+@[\w-]+\.[\w.]+/g, '[mail]').replace(/\+?\d[\d\s-]{8,}\d/g, '[número]');
  }

  // Avisa el progreso: además evita que Chrome duerma la extensión en lecturas largas
  function progress(text) { try { chrome.runtime.sendMessage({ type: 'progress', text }); } catch (_) {} }

  let busy = false;
  // ---------- Grabación: una foto de la estructura cada vez que cambia la pantalla del menú ----------
  let recording = false, lastSig = '';
  function screenSig() {
    const vis = sel => Array.from(document.querySelectorAll(sel)).filter(visible);
    const dialogs = vis('[role=dialog], [role=alertdialog], [class*="drawer" i], [class*="modal" i]');
    const heads = vis('h1, h2, h3, [role=heading]').map(h => clean(h.textContent).slice(0, 30)).slice(0, 6).join('/');
    return [location.pathname, dialogs.length, vis('input, textarea, select').length, vis('button').length, heads].join('|');
  }
  function recordTick() {
    if (!recording) return;
    const s = screenSig();
    if (s === lastSig) return;
    lastSig = s;
    setTimeout(() => { try { chrome.runtime.sendMessage({ type: 'ordersRecord', sig: 'MENÚ ' + s, text: diag(true) }); } catch (_) {} }, 700);
  }
  new MutationObserver(() => { clearTimeout(recordTick.t); recordTick.t = setTimeout(recordTick, 500); })
    .observe(document.documentElement, { subtree: true, childList: true });

  // ---------- Cartel '¡Mejora tus precios!' (subir la carta del local): se saltea SIEMPRE con 'No ahora' ----------
  // Aparece solo (al entrar a Menú o al abrir un producto). Se reconoce por su botón 'No ahora'
  // (data-testid=drawer-not-now-btn) dentro de un panel que habla de la carta / el markup. Nunca toca 'Carga el nuevo menú'.
  function realClick(el) {
    const r = el.getBoundingClientRect();
    const o = { bubbles: true, cancelable: true, view: window, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2, button: 0 };
    try { el.dispatchEvent(new PointerEvent('pointerdown', o)); } catch (_) {}
    el.dispatchEvent(new MouseEvent('mousedown', o));
    try { el.dispatchEvent(new PointerEvent('pointerup', o)); } catch (_) {}
    el.dispatchEvent(new MouseEvent('mouseup', o));
    el.click();
  }
  let cartaSkips = 0, cartaLast = 0;
  function skipCartaNag() {
    const btns = deepAll('button, [role=button]').filter(b => visible(b) &&
      (b.getAttribute('data-testid') === 'drawer-not-now-btn' || /^no ahora$/i.test(clean(b.innerText || b.textContent))));
    for (const b of btns) {
      const panel = b.closest('.MuiDrawer-root, .MuiModal-root, [role=presentation], [role=dialog]') || b.parentElement && b.parentElement.parentElement;
      const t = clean((panel && (panel.innerText || panel.textContent)) || '');
      if (!/mejora tus precios|men[uú] f[ií]sico|markup|mismo precio que en el local/i.test(t)) continue;
      if (/carga el nuevo men[uú]/i.test(clean(b.innerText || ''))) continue;      // por las dudas: ese NUNCA
      if (Date.now() - cartaLast < 1500) return;                                    // no apretar dos veces seguidas
      cartaLast = Date.now();
      realClick(b);
      cartaSkips++;
      try { chrome.runtime.sendMessage({ type: 'progress', text: 'Salteé el cartel "¡Mejora tus precios!" (No ahora).' }); } catch (_) {}
      return;
    }
  }
  new MutationObserver(() => { clearTimeout(skipCartaNag.t); skipCartaNag.t = setTimeout(skipCartaNag, 400); })
    .observe(document.documentElement, { subtree: true, childList: true });
  setInterval(skipCartaNag, 2000);
  skipCartaNag();

  chrome.runtime.onMessage.addListener((msg, _sender, reply) => {
    if (msg.type === 'diag') { reply({ text: diag() }); return; }
    if (msg.type === 'record') { recording = !!msg.on; lastSig = ''; if (recording) recordTick(); reply({ ok: true }); return; }
    if (busy) { reply({ ok: false, error: 'El portal está ocupado con otra tarea' }); return; }
    busy = true;
    const job = msg.type === 'readAll' ? readAll() : msg.type === 'locate' ? locate(msg.category, msg.name).then(x => { delete x._item; return x; })
      : msg.type === 'apply' ? apply(msg.category, msg.name, msg.action)
      : msg.type === 'setPrice' ? setPrice(msg.category, msg.name, msg.price).then(x => { if (x && x.structure) { x.error += ' (Lo que vi: usá "Diagnóstico de precio" en la página puente.)'; delete x.structure; } delete x._item; return x; })
      : msg.type === 'createProduct' ? createProduct(msg).then(x => { if (x && x.structure) { x.error += ' (Guardé cómo se veía la pantalla.)'; } return x; })
      : msg.type === 'setPhoto' ? setPhoto(msg.category, msg.name, msg.dataUrl, msg.filename).then(x => { if (x && x.structure) { x.error += ' (Guardé cómo se veía la pantalla.)'; } delete x._item; return x; })
      : msg.type === 'priceDiag' ? priceDiag(msg.category, msg.name).then(x => { delete x._item; return x; })
      : Promise.resolve({ ok: false, error: 'orden desconocida' });
    job.then(r => reply(r), e => reply({ ok: false, error: 'Error leyendo el portal: ' + (e && e.message) })).finally(() => { busy = false; });
    return true; // respuesta asíncrona
  });

  // Para pruebas locales
  window.__peyaPortal = { readAll, locate, diag, categoryCandidates, apply, setPrice, priceDiag, setPhoto, createProduct };
})();
