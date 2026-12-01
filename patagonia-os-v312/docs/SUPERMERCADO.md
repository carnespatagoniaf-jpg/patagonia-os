# Sistema Supermercado

Sexto sistema de Patagonia OS (después de Comercial, Reparto, Frigorífico, Envasado y Fiambrería), pensado para una
**cadena grande**: 10 a 50 sucursales con depósito central, 5 a 15 cajas por sucursal, 30.000 a 60.000 productos con
código de barras, 3.000 a 8.000 tickets por día por sucursal, balanzas con etiqueta, cientos de promociones y
percepciones de IIBB en varias provincias. El primer cliente es un súper real (piloto). Precio propio (a definir,
probablemente por caja).

Se trabaja por etapas y **no se pasa a la siguiente sin el OK del dueño**.

## Arquitectura (resumen)

- **Nube central** (Supabase / Postgres, lo de siempre): productos, precios, stock, compras, reportes, usuarios.
- **Panel de gestión**: la web de Patagonia OS con el menú del sistema Supermercado.
- **Caja**: hoy es Mostrador (web, vende sin internet). Para la cadena grande pasa a ser una aplicación instalada con
  base local propia (etapa 5).
- **Servidor de sucursal** (etapa 5): base local que sincroniza cajas y balanzas; la sucursal sigue andando sin internet.
- **Facturación**: CAE hoy; **CAEA** para facturar sin conexión y en volumen (etapa 6).
- **Motor de promociones** (etapa 3): corre igual en la caja (sin internet) y en la nube (reportes).

## Etapas

| Etapa | Qué | Estado |
|---|---|---|
| 1 | Sistema y menú propio; **varios códigos de barras por producto** (unidad, pack, caja del proveedor con sus unidades); cargarlos escaneando o desde Importar; la caja los lee y acepta "12*código". | **Hecha** (migración 252) |
| 2 | Caja rápida: atajos de teclado, devoluciones parciales con nota de crédito, varias cajas por sucursal con su propio turno, stock visible en el renglón. | **Hecha** (migración 253) |
| 3 | Precios masivos (aumento por rubro o proveedor, lista del proveedor), carteles de góndola en masa y **promociones**: 2x1, N x M, segunda al X %, precio por cantidad, % de descuento, descuento por medio de pago y por día. | **Hecha** (migración 255) |
| 4 | Compras: orden de compra, recepción escaneando contra la orden, diferencias, **pedido sugerido** por stock mínimo y venta promedio; inventario por conteo con lector. Cuentas a pagar ya existían (Proveedores a pagar). | **Hecha** (migración 256) |
| 5 | **5a:** caja que abre y vende sin internet aunque se recargue o se reinicie la PC (app guardada + datos de la caja guardados en la PC). **5b:** servidor de sucursal. | **5a hecha** (sin migración); 5b solo si hace falta |
| 6 | Fiscal de cadena: **CAEA**, percepciones de IIBB por provincia con padrones, retenciones. | **6a hecha** (migración 257: padrones y configuración, sin tocar facturas); 6b espera al contador y a ARCA homologación |
| 7 | Fidelización (tarjeta de puntos), reportes de cadena (rotación, productos sin movimiento, comparación entre sucursales), venta online. | **Puntos y reportes hechos** (migración 258); venta online queda para después |

## Etapa 1 (migración 252)

- `companies.features` `sistema_supermercado`; `isSupermercado`, `SUPERMERCADO_HIDDEN` (frigo, route.sell, freezer,
  planta) en `permissions.ts`; `supermercadoNavGroups` en `nav.ts`.
- `product_barcodes` (empresa, código único, producto, `units`): `set_product_barcode` (avisa si el código es de otro
  producto, `p_move` para pasarlo), `remove_product_barcode`, `import_product_barcodes` (por código interno, nunca pisa).
  Dueño, administrador o encargado. Se lee directo (RLS por empresa), también la cajera.
- Web: `features/products/ProductBarcodes.tsx` (Precios → Códigos de barras: escanear y elegir el producto),
  `barcode-scan.ts` (verificador GTIN, "12*código", búsqueda; probado), `barcodes-service.ts` (guarda la lista en el
  navegador para leer sin internet). Mostrador (`useSaleTicket`, solo Supermercado): un código de barras cargado agrega
  su producto con sus unidades; "N*código" multiplica. Importar → Productos acepta la columna "Código de barras"
  (uno o varios por celda).
- Pruebas: `tests/sql/252_sistema_supermercado.sql` (staging, con rollback), `barcode-scan.test.ts`, `nav.test.ts`,
  `company-system.test.ts`.

## Etapa 2 (migración 253)

- **Varias cajas por sucursal**: `pos_shifts.register_no` (1 por defecto) y el índice único pasa a ser "un turno
  abierto por caja" (`pos_shifts_one_open_per_register`). `open_pos_shift(..., p_register_no default 1)`. Las demás
  empresas siguen en la caja 1 sin cambios. En la web, "Esta PC es la Caja N" (solo Supermercado, guardado en el
  navegador por sucursal: `register-no.ts`); `getOpenPosShift(branch, registerNo)` y `openPosShift(..., registerNo)`.
- **Devoluciones parciales**: `pos_sale_returns` + `pos_sale_return_items`, `pos_sale_return(venta, [{item_id,
  quantity}], motivo, turno, cuenta, PIN, clave)`. Importe proporcional con el descuento/recargo del ticket; stock de
  vuelta (`sale_return`); la plata sale del turno (`treasury_movements` 'devolucion', efectivo de esa caja por defecto),
  que el cierre ya cuenta; nota de crédito parcial (`arca_queue_partial_credit_note`: neto, IVA y desglose en
  proporción) si la venta tenía factura autorizada; PIN de autorización si la empresa tiene. Una venta con devoluciones
  no se anula entera (trigger `pos_sales_block_void_with_returns`). Web: botón "Devolución" en la Caja
  (`ReturnPanel.tsx`, `returns-logic.ts` probado, `returns-service.ts`).
- **Atajos** (solo Supermercado, buscador vacío): "+" y "−" cambian la cantidad del último renglón por unidad, Supr lo
  saca, F12 cancela el ticket; siguen F1–F9 (medio de pago), Enter (cobrar) y "12*código".
- **Stock** de cada producto en el renglón de la Caja.
- **Reportes** (migración 254): las devoluciones restan el día que se hacen en el ranking por producto
  (`sales_by_product`: cantidad, importe y costo), ventas por día y cuenta (`pos_sales_by_day_account`), Resultado del
  período (`period_result_report`: Mostrador neto + `returns_total`/`returns_count` aparte, líneas e importe/costo),
  Inicio del dueño (`owner_today`) y el cierre de Rentabilidad (`close_profitability_period`, inyectado). En la web,
  `sumPosSalesTotalInRange` y `listPosSalesInRange` (Exportar) también restan; Reportes → Resultado muestra
  "devoluciones −$X (ya restadas)".
- **Papel de la devolución**: se imprime siempre (como un retiro), con lo devuelto, el motivo, si lleva nota de crédito y
  firma y aclaración del cliente (`returnReceiptDetail`, comprobante de movimiento de caja).

## Etapa 3 (migración 255)

- **Promociones** (`promotions`; `save_promotion`, `set_promotion_active`; dueño, administrador o encargado; la cajera
  solo las lee): tipos `nxm` (lleva N paga M, mezclando productos del alcance salen gratis los más baratos), `nth_pct`
  (la unidad N al X %), `qty_price` (desde Q a $P cada una), `pct` (% en productos, rubros o todo) y `payment_pct` (% del
  ticket pagando con una cuenta, con tope). Días de la semana, desde/hasta y sucursales. Pantalla Precios →
  Promociones (`features/pricing/Promotions.tsx`).
- **Motor** `features/pricing/promo-engine.ts` (probado): a cada renglón le toca la promo que más le descuenta, sin pasar
  lo que queda después del descuento a mano; la de medio de pago va aparte sobre lo que queda. La Caja (solo
  Supermercado) carga la lista (guardada para usarla sin internet), muestra la promo en el renglón y la manda como
  descuento del renglón / del ticket en `create_pos_sale` (que ya los aceptaba). No se guarda qué promo se usó en cada
  venta (queda en el `audit_log` de la venta los descuentos; un reporte por promoción es para la etapa 7).
- **Aumento por proveedor**: Stock → Actualizar precios filtra por proveedor (`products_by_supplier`: lo que se le
  compró en Compras), además del rubro.
- **Lista del proveedor por código de barras**: Importar → Productos (Supermercado) cambia cada código de barras
  cargado por el código interno del producto (`mapBarcodesToCodes`), así la lista actualiza esos productos.
- **Carteles de góndola en masa**: Precios → "Imprimir carteles de góndola" imprime la lista filtrada en hojas A4 de
  3 × 7 (70 × 42 mm) con nombre, precio, unidad, código y la promo del día (`shelf-labels.ts`).
- Falta: precio por unidad de medida en el cartel (por litro/kilo, lo pide la ley de góndolas; hace falta cargar el
  contenido de cada producto) — anotado para confirmar.

## Etapa 4 (migración 256)

- **Órdenes de compra** (`purchase_orders`, `purchase_order_items`; `save_purchase_order`, `void_purchase_order`; dueño,
  administrador o encargado de esa sucursal): número por empresa, proveedor, fecha esperada, nota, cantidades y precio
  pactado. Se cambian mientras no llegó nada. "Copiar" arma el texto para WhatsApp o mail. Pantalla Compras → Órdenes de
  compra (`features/purchases/PurchaseOrders.tsx`).
- **Pedido sugerido** (`suggested-order.ts`, probado): venta de los últimos 30 días (`sales_by_product`), stock y mínimo
  de los productos que se le compran al proveedor (`products_by_supplier`); objetivo = máx(mínimo, venta/día × días a
  cubrir), redondeado a la caja del proveedor (el código de barras con unidades) o a medio kilo. Primero lo que se
  queda sin stock antes.
- **Recepción** (`receive_purchase_order`): se escanea lo que llegó (código interno, EAN, caja del proveedor o
  "12*código", `scan-resolve-product.ts`), se ven pedido / ya llegó / llega ahora / falta, y se carga como compra con
  `create_purchase_transaction` (stock y deuda con el proveedor) al precio pactado; lo que no estaba en la orden, al costo.
  Queda parcial o recibida ("dar por recibida aunque falte"); cada recepción queda unida a su compra
  (`purchase_order_receipts`).
- **Inventario con lector** (`adjust_stock_counts`; dueño, administrador, encargado o producción de su sucursal):
  Stock → Inventario con lector (`StockTake.tsx`, `stock-take.ts`): cada escaneo suma, se ven sistema / contado /
  diferencia al costo, y se ajusta todo junto (movimientos 'adjustment', aparecen en Resultado → ajustes). Lo que no se
  escaneó no se toca. El conteo queda guardado en la PC hasta ajustarlo.

## Etapa 5a (sin migración)

Decisión: en vez de un programa instalado más un servidor por sucursal (etapa 5 original), la Caja web queda **instalada
en la PC** y guarda lo que necesita. Es lo que más se usa con menos riesgo: no hay que instalar ni mantener nada en cada
PC, se actualiza sola, y cada caja vende sola sin internet. El servidor de sucursal (5b) queda para cuando haga falta
de verdad (por ejemplo, cambiar precios en la sucursal durante un corte largo y que lo vean todas las cajas).

- Se prende **por PC** y solo en Supermercado: "Esta PC trabaja sin internet" en el encabezado de la Caja
  (`OfflineCajaPanel.tsx`). Apagado (lo normal y siempre en las carnicerías) no cambia nada.
- **App guardada**: `public/sw.js` (service worker, registrado solo en esas PC, `registerOfflineCajaIfEnabled` en
  `main.tsx`): páginas primero de la red y sin red la última copia; `/assets/*` desde lo guardado; nunca guarda pedidos a
  Supabase/ARCA. `/sw.js` va con `Cache-Control: no-store` (`public/_headers`) para que cada versión nueva lo actualice.
- **Datos guardados** (`src/lib/offline-caja.ts`, IndexedDB): `withOfflineCache` en perfil (AuthProvider), sucursales,
  productos, rubros, cuentas y turno abierto: cada lectura buena se guarda; sin red se usa lo guardado (un error del
  servidor nunca usa lo guardado). Códigos de barras y promociones ya se guardaban. Las ventas esperan en la cola de
  siempre (`offline-queue.ts`) y suben solas sin duplicarse.
- Verificado: versión de producción servida, service worker activo, servidor apagado → la app y la Caja abren igual.
- **A probar en el piloto**: un corte largo (más de una hora) con la sesión vencida; el turno abierto/cerrado desde otra
  caja durante el corte; la factura electrónica sin internet (necesita CAEA, etapa 6: hoy la factura queda pendiente y
  se pide al volver la conexión).

## Etapa 6a (migración 257)

- **Configuración de agente** por provincia (`iibb_agent_settings`, `save_iibb_agent_setting`; dueño o administrador):
  percepción o retención, si es agente, base (neto o total), mínimo y alícuota por defecto.
- **Padrones** (`iibb_padron`, `import_iibb_padron`): Contable → Ingresos Brutos. Se sube el archivo entero de la
  provincia y la web guarda solo los CUIT de los clientes (`iibb-padron.ts`: lee cualquier formato separado por ";", "|",
  tabulación o coma buscando CUIT, fechas y alícuota; vista previa antes de cargar). Volver a cargar el mismo período
  reemplaza.
- **Alícuota de cada cliente** hoy (`customer_iibb_rates`), y el cálculo `perceptionFor` (base × alícuota si llega al
  mínimo; probado).
- **No cambia ninguna factura todavía.**

## Etapa 6b (pendiente: contador + ARCA homologación)

**Percepciones en la factura.** Con las respuestas del contador: sumar la percepción al total de la factura A (o B,
según la provincia) del cliente que está en el padrón, mandarla a ARCA en el bloque de tributos de FECAESolicitar
(el código de tributo se toma de `FEParamGetTiposTributos`, no se escribe a mano) e imprimirla en el comprobante;
en la Caja, cobrarla junto con el ticket. Probar primero en homologación de ARCA.

**CAEA** (facturar sin internet y en volumen). Diseño, a probar en homologación:
1. Para cada punto de venta habilitado para CAEA, pedir el código por quincena con anticipación (`FECAEASolicitar`,
   período y orden 1 o 2) y guardarlo con su vigencia y la fecha tope para informar (vienen en la respuesta).
2. La Caja factura con el CAEA vigente sin esperar a ARCA: numera sola por punto de venta y tipo, e imprime el código.
3. Al volver la conexión (y antes de la fecha tope), informar cada comprobante (`FECAEARegInformativo`); si un punto de
   venta no usó el CAEA, informarlo sin movimiento (`FECAEASinMovimientoInformar`).
4. Las notas de crédito de devoluciones siguen el mismo camino.
Requiere: punto de venta dado de alta para CAEA en ARCA, la autorización de la empresa para usarlo, y probarlo en
homologación antes de producción.

### Preguntas para llevarle al contador del súper

1. **CAEA**: ¿la empresa puede/quiere usarlo? ¿Hay un punto de venta dado de alta para CAEA (uno por caja o por
   sucursal)? ¿Quién lo pide cada quincena y quién controla que se informe a tiempo?
2. **IIBB, ¿agente de percepción en qué provincias?** Para cada una: número de agente, régimen (general, grandes
   contribuyentes, etc.), padrón que corresponde y cada cuánto se publica.
3. **¿A quién se le percibe?** ¿Solo a clientes con CUIT inscriptos (factura A)? ¿También a monotributistas o a
   consumidor final? ¿Clientes de otras provincias?
4. **Base y mínimo**: ¿sobre el neto o el total? ¿Hay un monto mínimo por operación o por mes? ¿Qué alícuota se usa si
   el cliente no está en el padrón?
5. **Retenciones**: ¿la empresa es agente de retención al pagarle a proveedores (IIBB, Ganancias, IVA)? ¿Con qué
   escalas y certificados?
6. **Convenio Multilateral**: ¿cómo distribuye la base entre provincias con varias sucursales?
7. **Declaraciones juradas**: ¿qué archivo pide cada provincia para informar percepciones (formato de ARBA, AGIP, etc.)?
   Así lo armamos directo desde el sistema.
8. **Promociones bancarias**: si el banco reintegra parte, ¿cómo se registra (descuento del comercio o cobro al banco)?
9. **Cartel de góndola**: ¿hay que mostrar el precio por unidad de medida (por litro o kilo)?
10. **Programa de puntos**: qué datos se pueden guardar y con qué consentimiento (Ley 25.326).

## Etapa 7 (migración 258)

- **Reportes de la cadena** (Reportes → Cadena; dueño y administrador): `chain_report(desde, hasta)` devuelve por
  sucursal ventas (menos devoluciones), tickets, ticket promedio, devoluciones y margen (costo al momento de la venta,
  `pos_sale_items.unit_cost`, o el de hoy si no estaba); por producto lo vendido, el stock de todas las sucursales y los
  **días de stock** al ritmo de venta del período (los que se acaban en menos de 7 días, aparte); y la **mercadería sin
  movimiento** (con stock y sin ventas en el período) ordenada por la plata parada al costo. Hasta un año por consulta,
  300 productos por lista. Web: `features/reports/chain-report.ts` (puro), `chain-report-service.ts`, `ChainReport.tsx`.
- **Puntos** (Clientes → Puntos): `loyalty_settings` (cada cuántos pesos 1 punto, cuánto vale el punto, desde cuántos se
  canjea, prendido o no) y `loyalty_moves` (libro de puntos: sumó / canjeó / ajuste, uno de cada por venta).
  En la Caja del súper, con el programa prendido, aparece "Puntos: tarjeta, DNI o teléfono": el número de cliente hace
  de tarjeta; también encuentra por DNI (aunque esté cargado el CUIT) o teléfono. Muestra los puntos y "Canjear N"
  (lo más que alcanza sin pasarse del ticket); el canje va como **descuento del ticket**. Al cobrar, `loyalty_apply`
  descuenta lo canjeado y suma `floor(total / pesos por punto)` con el total real de la venta; un reintento no duplica.
  La base rechaza un canje si la venta no tiene ese descuento.
- Sin conexión: la venta se guarda como siempre, pero los puntos **no** se suman y un canje no se descuenta (la caja lo
  avisa). Cargarlos después a mano queda para la prueba piloto (ajuste en `loyalty_moves`, todavía sin pantalla).
- Todavía no: vencimiento de puntos, ajustes a mano desde pantalla, puntos en la venta a cuenta, devoluciones que
  resten puntos (hoy una devolución no los descuenta), qué promoción se aplicó en cada venta.
- **Venta online**: queda para después. Patagonia OS ya tiene `pedidos_tienda` (tienda de Mates and Chill); para un
  súper hace falta catálogo con stock por sucursal, retiro/envío y cobro online: es un proyecto aparte.
- Para confirmar: **Ley 25.326** (datos personales): el cliente tiene que dar su consentimiento para que se guarden sus
  datos y compras; conviene tener las bases y condiciones del programa escritas (vencimiento, baja, qué pasa con los
  puntos si se va). Y con el contador: si el canje es un descuento comercial en la factura (así lo hace el sistema).

## Para confirmar con el contador o un especialista

1. CAEA en vez de CAE por ticket, y cómo se informa cada quincena.
2. Percepciones de IIBB: provincias, padrones (ARBA, AGIP, SIRCREB) y frecuencia de actualización.
3. Ticket o factura B a consumidor final (incluida la leyenda de Defensa del Consumidor).
4. Notas de crédito de devoluciones sobre ventas hechas con CAEA.
5. Datos personales del programa de puntos (Ley 25.326): qué se guarda y con qué consentimiento.
6. Etiquetas de balanza con precio (metrología, INTI): normalmente lo resuelve el fabricante.
7. Carteles de góndola: si hay que mostrar el precio por unidad de medida (litro/kilo) según la normativa de góndolas vigente.
8. Promociones bancarias: cómo se registran los reintegros del banco (si el descuento lo absorbe el banco o el comercio).
