# Facturas offline: borrador y emisión manual

## Alcance

En carnicerías, si el cajero marcó **Factura** y la venta quedó en la cola por una falla de red, se guardan localmente condición fiscal, documento y nombre con la venta. Al reconectar se guardan la venta y el borrador en una transacción, sin crear una factura. El mismo reintento no duplica el pago, el stock ni el borrador.

En **Facturas → Ventas sin factura → Facturar**, el formulario existente precarga el borrador. El usuario puede cambiarlo y recién **Pedir factura** inicia la solicitud y la autorización por el flujo habitual. No cambia el cobro con internet, la búsqueda o los reintentos de facturas ya solicitadas. Sin borrador se usa el formulario de siempre. No se modifica `arca-invoice` ni se agrega un cron.

## Preparación y pruebas

- La migración de esta rama es **301_pos_offline_invoice_drafts**. No depende de la 301 experimental (`301_pos_fiscal_tasks`) ni de la 302 del piloto de balanzas. No incluir las dos migraciones con número 301 en una misma rama.
- Primero probar con esta 301 en una base local descartable. Antes del despliegue, verificar `301_pos_offline_invoice_drafts` en la base de destino. Si la base de pruebas ya registró `301_pos_fiscal_tasks` o `303_pos_offline_invoice_drafts`, no reaplicar ni editar su registro a mano: seleccionar una base de prueba limpia o acordar la conciliación antes de usar el despliegue automático. No aplicar migraciones ni desplegar para la prueba local.
- SQL: `tests/sql/301_pos_offline_invoice_drafts.sql` comprueba cobro, reintento, borrador por empresa y rol, y ausencia de factura hasta que se usa la operación manual. No llama a ARCA.
- Navegador local: `node tests/e2e/pos-offline-invoice-manual.local.mjs` usa IndexedDB y la pantalla de Facturas con Supabase y ARCA simulados.
- Prueba manual en entorno ficticio: Mostrador ya abierto, cargar producto y marcar Factura; desconectar, cobrar una sola vez, reconectar y esperar el guardado. Confirmar que no hay factura. Ir a **Ventas sin factura**, tocar **Facturar** y verificar el formulario precargado. Cancelar no debe crear factura. Volver a abrir, ajustar un dato y verificar que **Pedir factura** usa el dato corregido. Además, comprobar una venta online y una offline sin Factura, sin usar comprobantes reales.
