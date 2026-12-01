# Supermercado: prueba piloto

Plan para probar el Sistema Supermercado (`docs/SUPERMERCADO.md`) en el súper que se interesó. Armado el 01/12/2026.
Para entregarle al súper: `Supermercado - Prueba piloto.pdf` (cómo es la prueba y qué necesitamos de ellos).

## Qué está listo y qué no

| Listo para el piloto | Falta / con cuidado |
|---|---|
| Caja con lector, varias cajas por sucursal, atajos, devoluciones parciales con nota de crédito | **Percepciones de IIBB en la factura y CAEA (etapa 6b)**: esperan al contador del súper y a ARCA homologación. Si el súper es agente de percepción, las facturas A a responsables inscriptos todavía no llevan la percepción. |
| Varios códigos de barras por producto, "12*código", carga desde Excel (ahora en tandas: 30.000 productos en menos de un minuto) | Caja sin internet: probada en la PC de desarrollo, falta probarla en su red con un corte real (sesión vencida, cambio de turno durante el corte). Sin internet no hay factura con CAE. |
| Promociones (2x1, N x M, 2.ª al %, precio por cantidad, % por medio de pago o día) y su uso por venta (260: Precios → Promociones → "Cuánto se usaron") | — |
| Órdenes de compra, recepción escaneando, pedido sugerido, inventario con lector | Puntos: no vencen (las devoluciones y anulaciones ya los descuentan y hay ajuste a mano, 260). |
| Precios masivos, carteles de góndola, padrones de IIBB (sin tocar facturas) | Venta online: fuera del piloto. |
| Reportes de cadena y programa de puntos | Rendimiento con su catálogo real: medido en staging con 30.000 productos (ver abajo), falta con sus datos y su internet. |

## Calendario (al 01/12/2026; PDF: `Supermercado - Planificación.pdf`)

| Semana | Qué | Quién |
|---|---|---|
| 1–4 dic | Cerrar pendientes (puntos en devoluciones, ajuste de puntos, promo por venta, remito sin internet); publicar sistemas en orden; precio; reunión con el súper | Claude, dueño |
| 7–11 dic | Migraciones a producción con OK; el súper manda catálogo, proveedores y clientes; el contador contesta | Dueño, súper, contador |
| 14–18 dic | Catálogo real en staging; visita para probar los equipos de la caja | Claude, dueño + súper |
| 21 dic–1 ene | Fiestas: no se arranca nada (salvo la 6b si ya hay respuestas) | — |
| 4–8 ene | Empresa real en producción; capacitación; 6b si el contador contestó | Claude, dueño |
| 11–15 ene | Piloto semana 1: una caja en paralelo | Súper |
| 18–29 ene | Piloto semanas 2 y 3: caja solo con Patagonia; ajustes | Súper, Claude |
| 1–5 feb | Números y decisión | Dueño + súper |

Opción si el súper quiere antes: paralelo del 14 al 18/12, fiestas con su sistema y retomar el 4/1.

## Alcance propuesto

- **Una sucursal, una o dos cajas, cuatro semanas.** Las otras cajas siguen con su sistema.
- **Semana 1, en paralelo:** la caja de prueba cobra con Patagonia y la de al lado con su sistema; al final del día se
  comparan ventas, medios de pago y stock de 20 productos elegidos.
- **Semanas 2 a 4:** la caja de prueba solo con Patagonia. Recepción de mercadería y un inventario parcial con lector.
- Factura: la caja de prueba hace **A y B** (decisión del dueño, 01/12). La percepción de IIBB en la A llega con la 6b;
  hasta entonces es opcional para el súper hacer las A con percepción por su sistema actual. Sin traba en la caja.
- **Remito X** (pedido del dueño, 01/12): en la Caja del súper, al lado de "Factura", la cajera puede tildar "Remito X":
  el papel sale como detalle con cliente y CUIT/DNI (opcionales), "documento no válido como factura" y la referencia de
  la venta (8 caracteres de su id). Con factura tildada no se ofrece (`remito-x.ts`, `RemitoXFields.tsx`).
  **Número propio** (migración 259, pedido del dueño 01/12): correlativo por sucursal (N° 00000001, 2, 3…), uno por
  venta (`issue_remito_x`, un reintento devuelve el mismo; guarda cliente y documento en `pos_remitos`). Sin conexión
  el papel sale "N° pendiente" y el número se saca solo cuando la venta sube (260); la caja avisa cuál le tocó.
  **Caja → Remitos X** (`RemitosX.tsx`, también la cajera): buscar por número ("42" o "00000042"), cliente o CUIT/DNI
  en un período (hasta 500), ver el detalle y reimprimirlo por la térmica o el diálogo de impresión.

## Qué medir

- Tiempo por ticket (de la primera lectura al ticket impreso) y tickets por hora en hora pico.
- Lecturas que fallan (código sin cargar, código de balanza) y cuántas veces hay que buscar a mano.
- Diferencias de caja al cerrar el turno; diferencias de stock en los 20 productos de control.
- Cortes de internet: cuántos, cuánto duraron, si la caja siguió vendiendo y si las ventas subieron solas.
- Errores de ARCA (facturas rechazadas o pendientes).

## Rendimiento medido en staging (01/12, con vuelta atrás)

- Carga desde Excel: 2.000 productos por tanda en 3,3 s (crear) y 2,9 s (actualizar); 2.000 códigos de barras en 0,3 s.
  30.000 productos ≈ 50 s.
- Caja con 30.000 productos y 300.000 movimientos de stock: bajar el catálogo entero son 30 páginas, ~6 s de base (más
  la red). Por eso, desde 3.000 productos la caja **ya no baja el catálogo después de cada venta**: descuenta el stock en
  pantalla y lo baja entero cada 10 minutos (`shouldReloadCatalog` en `sale-stock.ts`). Un cambio de precio llega a la
  caja en hasta 10 minutos o al volver a entrar a la Caja.

## Pasos técnicos (cada uno con el OK del dueño)

1. Mergear en orden: #121 (Reparto) → #124 (Frigorífico) → #126 (Envasado) → #136 (Fiambrería) → #139 (Supermercado).
   Mergear `main` publica la web (Netlify): las pantallas nuevas están detrás de `companies.features`, nadie las ve sin
   el sistema prendido.
2. Migraciones 245–258 en staging (con "aplicala vos") y probar ahí con **una copia de su catálogo**.
3. Las mismas migraciones en producción (otra vez con "aplicala vos").
4. Crear la empresa en el panel con el sistema **Supermercado**, sus sucursales y cajas; ARCA: certificado y punto de
   venta propios del súper (los carga su contador o el dueño del súper; nunca los cargamos nosotros).
5. Importar productos, códigos de barras, proveedores y clientes (con CUIT para los padrones).
6. Configurar cada caja: "Esta PC es la Caja N", impresora, lector, balanza, y "Esta PC trabaja sin internet".
7. Capacitación (una hora con las cajeras, una con el encargado) y arranque en paralelo.

## Decisiones pendientes del dueño

- Precio del Sistema Supermercado (la idea era cobrar por caja) y si el piloto es gratis o con descuento.
- Fecha de arranque y qué sucursal.
