// Pruebas de la lógica de PedidosYa (sección PEYA-CORE de index.html).
// Uso: node tests/peya-core.test.js
const fs = require('fs');
const path = require('path');
const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
const m = html.match(/\/\/ PEYA-CORE-START[\s\S]*?\/\/ PEYA-CORE-END/);
if (!m) { console.error('No se encontró PEYA-CORE en index.html'); process.exit(1); }
const core = new Function(m[0] + '\nreturn { peyaListingId, peyaEvaluate, peyaPlan, peyaStatus, peyaOrderNeeds, peyaShortfalls, peyaCommissionPct, peyaAllocate, peyaExpandRecipe, peyaLineRecipe, peyaCanMake, peyaSuggestPrice, peyaNet, peyaPromoOff, peyaPromoActive };')();

let fails = 0;
function check(name, cond, extra) {
  console.log((cond ? '✔' : '✘') + ' ' + name + (cond ? '' : '  ' + JSON.stringify(extra)));
  if (!cond) fails++;
}

// --- Escenario medialunas (reserva 3) ---
const MED = 'P-MED', CAFE = 'P-CAFE';
function makeConfig() {
  const L = (cat, name, recipe) => ({ id: core.peyaListingId(cat, name), category: cat, name, linked: true, auto: true, recipe,
    confirmed: 'active', pausedBy: null, pending: null, error: null, missing: false, price: 1000 });
  const ls = [
    L('Panadería', 'Docena de medialunas', [{ productId: MED, qty: 12 }]),
    L('Panadería', '1/2 docena de medialunas', [{ productId: MED, qty: 6 }]),
    L('Panadería', '3 medialunas', [{ productId: MED, qty: 3 }]),
    L('Promos', '3 medialunas', [{ productId: MED, qty: 3 }]),
    L('Desayunos', 'Café + 2 medialunas', [{ productId: MED, qty: 2 }, { productId: CAFE, qty: 1 }]),
    L('Panadería', 'Medialuna', [{ productId: MED, qty: 1 }])
  ];
  const listings = {};
  ls.forEach(l => { listings[l.id] = l; });
  return { listings, reserves: { [MED]: 3, [CAFE]: 0 }, settings: { auto: true } };
}
const id = (cat, name) => core.peyaListingId(cat, name);
const DOC = id('Panadería', 'Docena de medialunas'), MEDIA = id('Panadería', '1/2 docena de medialunas'),
  TRES = id('Panadería', '3 medialunas'), TRESP = id('Promos', '3 medialunas'), CAFE2 = id('Desayunos', 'Café + 2 medialunas'), UNA = id('Panadería', 'Medialuna');

// Aplica el plan como si la extensión lo confirmara en el portal
function applyPlan(cfg, stock) {
  const plan = core.peyaPlan(cfg, p => stock[p] || 0);
  for (const p of plan) {
    const l = cfg.listings[p.listingId];
    l.confirmed = p.action === 'pause' ? 'paused' : 'active';
    l.pausedBy = p.action === 'pause' ? p.by : null;
    l.pending = null;
  }
  return plan;
}
const actions = plan => plan.map(p => p.action + ':' + p.listingId).sort();

// IDs distintos con y sin acento, y por categoría
check('"Panaderia" y "Panadería" son distintas', id('Panaderia', 'Medialuna') !== id('Panadería', 'Medialuna'));
check('"3 medialunas" en Promos y en Panadería son distintas', TRES !== TRESP);

// 1) Stock 15 -> 14: se pausa solo la docena
{
  const cfg = makeConfig();
  let plan = applyPlan(cfg, { [MED]: 15, [CAFE]: 50 });
  check('1a) con 15 no se pausa nada', plan.length === 0, plan);
  plan = applyPlan(cfg, { [MED]: 14, [CAFE]: 50 });
  check('1b) con 14 se pausa la docena y nada más', JSON.stringify(actions(plan)) === JSON.stringify(['pause:' + DOC]), actions(plan));
}
// 2) Stock 10: docena pausada; 6, 3, café+2 y 1 activas
{
  const cfg = makeConfig();
  applyPlan(cfg, { [MED]: 10, [CAFE]: 50 });
  const st = k => cfg.listings[k].confirmed;
  check('2) con 10: docena pausada, el resto activas',
    st(DOC) === 'paused' && st(MEDIA) === 'active' && st(TRES) === 'active' && st(TRESP) === 'active' && st(CAFE2) === 'active' && st(UNA) === 'active',
    Object.values(cfg.listings).map(l => l.name + '=' + l.confirmed));
}
// 3) Stock 10 y pedido de 6 + 3: queda 1 y se pausan todas
{
  const cfg = makeConfig();
  const stock = { [MED]: 10, [CAFE]: 50 };
  applyPlan(cfg, stock);
  const needs = core.peyaOrderNeeds([{ listingId: MEDIA, qty: 1 }, { listingId: TRES, qty: 1 }], cfg.listings);
  check('3a) el pedido usa 9 medialunas', needs[MED] === 9, needs);
  check('3b) sin faltantes', core.peyaShortfalls(needs, p => stock[p] || 0).length === 0);
  stock[MED] -= needs[MED];
  applyPlan(cfg, stock);
  check('3c) queda 1 y se pausan todas', stock[MED] === 1 && Object.values(cfg.listings).every(l => l.confirmed === 'paused'),
    Object.values(cfg.listings).map(l => l.name + '=' + l.confirmed));
}
// 4) Stock 10 y dos pedidos de 6: avisa que faltan 2
{
  const cfg = makeConfig();
  const needs = core.peyaOrderNeeds([{ listingId: MEDIA, qty: 2 }], cfg.listings);
  const sh = core.peyaShortfalls(needs, p => ({ [MED]: 10 })[p] || 0);
  check('4) dos medias docenas con 10: faltan 2', sh.length === 1 && sh[0].missing === 2, sh);
}
// 5) Reposición a 30: se reactivan las que pausó la extensión
// 6) Lo pausado a mano sigue pausado al reponer
{
  const cfg = makeConfig();
  cfg.listings[UNA].confirmed = 'paused'; cfg.listings[UNA].pausedBy = 'manual';
  applyPlan(cfg, { [MED]: 1, [CAFE]: 50 });
  check('5a) con 1 todas pausadas automáticamente (menos la manual)',
    Object.values(cfg.listings).filter(l => l.id !== UNA).every(l => l.confirmed === 'paused' && l.pausedBy === 'auto'));
  const plan = applyPlan(cfg, { [MED]: 30, [CAFE]: 50 });
  check('5b) al reponer a 30 se reactivan las que pausó la automática',
    Object.values(cfg.listings).filter(l => l.id !== UNA).every(l => l.confirmed === 'active'), actions(plan));
  check('6) la pausada a mano sigue pausada', cfg.listings[UNA].confirmed === 'paused' && cfg.listings[UNA].pausedBy === 'manual');
}
// Pausada desde el portal (por fuera): no se reactiva sola
{
  const cfg = makeConfig();
  cfg.listings[UNA].confirmed = 'paused'; cfg.listings[UNA].pausedBy = null;
  const plan = core.peyaPlan(cfg, p => ({ [MED]: 30, [CAFE]: 50 })[p] || 0);
  check('extra) algo pausado desde el portal no se reactiva solo', !plan.some(p => p.listingId === UNA), plan);
}
// 7) Pauso desde el Catálogo: queda "Cambiando..." hasta que el portal confirma
{
  const cfg = makeConfig();
  const l = cfg.listings[UNA];
  l.pending = { action: 'pause', by: 'manual', at: 1 };
  check('7a) mientras no confirma el portal: Cambiando...', core.peyaStatus(l).label === 'Cambiando...');
  const plan = core.peyaPlan(cfg, p => ({ [MED]: 30 })[p] || 0);
  check('7b) lo manual va primero en la cola', plan[0] && plan[0].listingId === UNA && plan[0].by === 'manual', plan);
  l.pending = null; l.confirmed = 'paused'; l.pausedBy = 'manual';
  check('7c) confirmado: Pausada a mano', core.peyaStatus(l).label === 'Pausada a mano');
}
// 8) Portal cerrado: la orden queda pendiente o en Error, nunca como hecha
{
  const cfg = makeConfig();
  const l = cfg.listings[DOC];
  l.pending = { action: 'pause', by: 'auto', at: 1 };
  check('8a) sin confirmación sigue pendiente', core.peyaStatus(l).key === 'pending' && l.confirmed === 'active');
  l.error = 'Portal cerrado';
  check('8b) con error se muestra Error', core.peyaStatus(l).label === 'Error');
}
// 9) Comisión por fecha
{
  check('9a) pedido del 07/01/2027 usa 10%', core.peyaCommissionPct('2027-01-07') === 10);
  check('9b) pedido del 08/01/2027 usa 23%', core.peyaCommissionPct('2027-01-08') === 23);
}
// Orden de la cola: pausas antes que activaciones
{
  const cfg = makeConfig();
  cfg.listings[UNA].confirmed = 'paused'; cfg.listings[UNA].pausedBy = 'auto';
  const plan = core.peyaPlan(cfg, p => ({ [MED]: 14, [CAFE]: 50 })[p] || 0);
  check('extra) pausas antes que activaciones', plan.length === 2 && plan[0].action === 'pause' && plan[1].action === 'activate', plan);
}
// Sin enlazar / automático apagado: no se toca
{
  const cfg = makeConfig();
  cfg.listings[DOC].linked = false;
  cfg.listings[MEDIA].auto = false;
  const plan = core.peyaPlan(cfg, p => ({ [MED]: 0, [CAFE]: 0 })[p] || 0);
  check('extra) sin enlazar o sin control automático no se tocan', !plan.some(p => p.listingId === DOC || p.listingId === MEDIA), plan);
  cfg.settings.auto = false;
  check('extra) con el automático apagado no hay cambios', core.peyaPlan(cfg, () => 0).length === 0);
}
// Pancho doble: se pausa si falta cualquiera
{
  const P = { id: 'X', linked: true, recipe: [{ productId: 'SALCH', qty: 2 }, { productId: 'PAN2', qty: 1 }] };
  check('extra) pancho doble OK con todo', core.peyaEvaluate(P, p => ({ SALCH: 2, PAN2: 1 })[p], {}).ok === true);
  check('extra) pancho doble sin pan: pausa', core.peyaEvaluate(P, p => ({ SALCH: 10, PAN2: 0 })[p], {}).ok === false);
}
// 10) Anular: se prueba dentro de la app (devuelve stock y sale de métricas)


// --- Preparaciones, opciones, promos y precio (dic 2026) ---
{
  const prods = {
    PAN: { id: 'PAN' }, SALCH: { id: 'SALCH' }, QUESO: { id: 'QUESO' },
    PANCHO: { id: 'PANCHO', isComposite: true, components: [{ productId: 'PAN', quantity: 1 }, { productId: 'SALCH', quantity: 1 }] },
    DOBLE: { id: 'DOBLE', isComposite: true, components: [{ productId: 'PAN', quantity: 1 }, { productId: 'SALCH', quantity: 2 }] }
  };
  const get = id => prods[id] || null;
  const exp = r => core.peyaExpandRecipe(r, get);
  const e1 = exp([{ productId: 'DOBLE', qty: 2 }, { productId: 'PANCHO', qty: 1 }]);
  const q = Object.fromEntries(e1.map(r => [r.productId, r.qty]));
  check('preparaciones se abren en ingredientes', q.PAN === 3 && q.SALCH === 5, e1);
  const stock = { PAN: 10, SALCH: 9, QUESO: 2 };
  const so = id => stock[id] || 0;
  check('se pueden hacer: limita la salchicha con reserva', core.peyaCanMake(exp([{ productId: 'DOBLE', qty: 1 }]), so, { SALCH: 1 }) === 4);
  const L = { linked: true, recipe: [{ productId: 'DOBLE', qty: 1 }], options: [{ id: 'O1', name: 'Con queso', extra: 500, recipe: [{ productId: 'QUESO', qty: 1 }] }] };
  const lr = Object.fromEntries(core.peyaLineRecipe(L, ['O1'], exp).map(r => [r.productId, r.qty]));
  check('opción suma su receta', lr.QUESO === 1 && lr.SALCH === 2 && lr.PAN === 1, lr);
  const needs = core.peyaOrderNeeds([{ listingId: 'X', qty: 3, options: ['O1'] }], { X: L }, exp);
  check('pedido con opción: 3 quesos y 6 salchichas', needs.QUESO === 3 && needs.SALCH === 6, needs);
  check('evaluar con preparación pausa si falta salchicha', core.peyaEvaluate(L, id => (id === 'SALCH' ? 1 : 10), {}, exp).ok === false);
  // 23% + IVA 21% = 27,83%: 3000 / 0,7217 = 4156,85 -> 4200
  check('precio sugerido con comisión e IVA, redondeado a 100', core.peyaSuggestPrice(3000, 23, 21, 0, 100) === 4200, core.peyaSuggestPrice(3000, 23, 21, 0, 100));
  check('sin IVA y con 10% extra', core.peyaSuggestPrice(1000, 10, 0, 10, 1) === 1223, core.peyaSuggestPrice(1000, 10, 0, 10, 1));
  const n = core.peyaNet(4200, 23, 21, null, 1000);
  check('te queda con el sugerido >= precio del local', n.net >= 3000 && n.net < 3100, n);
  const n2 = core.peyaNet(1000, 10, 0, { type: '2x1', share: 50 }, 0);
  check('2x1 con la mitad a tu cargo', n2.off === 500 && n2.myPromo === 250 && n2.commission === 50 && n2.net === 700, n2);
  check('promo con fechas', core.peyaPromoActive({ type: 'pct', value: 10, from: '2026-12-01', to: '2026-12-31' }, '2026-12-22') && !core.peyaPromoActive({ type: 'pct', value: 10, to: '2026-12-01' }, '2026-12-22'));
}

console.log(fails ? '\n' + fails + ' prueba(s) FALLARON' : '\nTodas las pruebas OK');
process.exit(fails ? 1 : 0);
