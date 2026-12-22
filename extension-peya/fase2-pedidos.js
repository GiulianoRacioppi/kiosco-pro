// FASE 2 (todavía no programada): leer los pedidos entrantes del portal de
// PedidosYa y mandarlos a Kiosco Pro como "Pedidos por confirmar".
//
// Plan acordado:
//  - Solo lectura de la página de pedidos del portal (número, nombre del
//    cliente, productos con su categoría si aparece, cantidades, estado).
//  - Kiosco Pro los muestra en "Cargar pedido → Pedidos por confirmar";
//    al confirmar se descuenta el stock igual que con la carga a mano.
//  - Si un nombre de producto es ambiguo (ej. "3 medialunas" en Promos y en
//    Panadería), Kiosco Pro pregunta cuál es en vez de adivinar.
//  - Si un pedido aparece cancelado, avisa para anularlo.
//  - No duplica: usa el número de pedido.
//
// Falta: una captura de la página de pedidos del portal para conocer su estructura.
// Este archivo no está cargado en manifest.json.
