// Corre dentro de la página de pedidos de PedidosYa (web-ar.us.restaurant-partners.com).
// SOLO LECTURA: por ahora únicamente arma un diagnóstico de cómo está hecha la página,
// para después programar la lectura de pedidos. No hace clic en nada (nunca "Aceptar",
// "Rechazar" ni ningún otro botón), no llama a servidores y no lee cookies.
(() => {
  if (window.__peyaPedidos) return;   // ya estaba cargado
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
  const mask = t => t.replace(/[\w.+-]+@[\w-]+\.[\w.]+/g, '[mail]').replace(/\+?\d[\d\s-]{8,}\d/g, '[número]');

  function diag() {
    const out = [];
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
      count++;
      const attrs = [];
      if (el.id) attrs.push('#' + el.id.slice(0, 30));
      if (typeof el.className === 'string' && el.className) attrs.push('.' + el.className.trim().split(/\s+/).slice(0, 3).join('.').slice(0, 60));
      ['role', 'aria-label', 'aria-selected', 'data-testid', 'data-test', 'data-qa', 'type', 'href'].forEach(a => {
        if (el.hasAttribute(a)) attrs.push(a + '=' + String(el.getAttribute(a)).slice(0, 40));
      });
      const own = Array.from(el.childNodes).filter(n => n.nodeType === 3).map(n => clean(n.textContent)).join(' ').slice(0, 60);
      out.push('  '.repeat(Math.min(depth, 14)) + el.tagName.toLowerCase() + (attrs.length ? ' ' + attrs.join(' ') : '') + (own ? ' "' + own + '"' : ''));
      if (el.tagName === 'IFRAME') out.push('  '.repeat(Math.min(depth + 1, 14)) + '[iframe ' + (() => { try { const u = new URL(el.src, location.href); return u.origin + u.pathname; } catch (_) { return el.src; } })() + ']');
      if (el.shadowRoot) { out.push('  '.repeat(Math.min(depth + 1, 14)) + '#shadow'); Array.from(el.shadowRoot.children).forEach(c => walk(c, depth + 2)); }
      Array.from(el.children).forEach(c => walk(c, depth + 1));
    })(document.body, 0);
    return mask(out.join('\n'));
  }

  chrome.runtime.onMessage.addListener((msg, _sender, reply) => {
    if (msg.type === 'ordersDiag') { reply({ ok: true, text: diag() }); return; }
    if (msg.type === 'ordersPing') { reply({ ok: true, url: location.pathname }); return; }
  });
  window.__peyaPedidos = { diag };
})();
