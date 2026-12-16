# Recuperación de facturas de Mostrador en carnicerías

La migración `301_pos_fiscal_tasks.sql` agrega una tarea fiscal por venta. `create_pos_sale_with_fiscal` registra la venta y la tarea en **una transacción**, tanto en la venta normal como en la venta con papeles de balanza. La clave de idempotencia conserva la venta, sus movimientos de stock y sus pagos ante respuestas perdidas. Si falla la validación o ARCA rechaza datos fiscales, la venta cobrada sigue registrada y la tarea queda rechazada; un dueño o administrador corrige los datos desde Facturas para reabrirla. No se reintenta un rechazo sin esa corrección.

El trabajador usa `claim_pos_fiscal_tasks` con bloqueo de filas y un lease de cinco minutos. Primero busca una factura activa para la venta, luego una rechazada de la revisión actual y solo entonces invoca `request_invoice`. La autorización continúa con las protecciones de `arca-invoice`: `claimed_at`, `pending_number` y `FECompConsultar` para una respuesta perdida. Una tarea `factura_pendiente` se reintenta después de dos minutos; una `rechazada` se detiene. En Facturas, **Solicitar ahora** retoma manualmente una tarea que aún no tiene documento.

## Activación posterior

Estos cambios son locales. Para activar en cada proyecto, después de revisión y homologación:

1. Aplicar la migración 301 por el proceso de despliegue del repositorio. No ejecutarla desde una estación de trabajo contra producción.
2. Desplegar la versión nueva de `arca-invoice` con verificación JWT de la plataforma desactivada para permitir el llamado interno de `pg_net`. La función valida el encabezado `x-pos-fiscal-worker-token` contra el token privado de `pos_fiscal_schedule`; las acciones de usuario siguen usando `caller` y su JWT. No publicar el token.
3. Configurar solo con una sesión administrativa de base de datos la URL de la función en ese proyecto: `update public.pos_fiscal_schedule set url = 'https://<project-ref>.supabase.co/functions/v1/arca-invoice' where id = 1;`. Verificar que `pg_cron` y `pg_net` estén disponibles y que el cron `pos-fiscal-cada-dos-minutos` esté activo. Si no están instalados, habilitarlos y programar `select public.pos_fiscal_tick()` cada dos minutos.
4. Consultar `pos_fiscal_schedule.last_run_at` y `last_result`, y las tareas `pos_fiscal_tasks` en homologación. Hasta que la URL esté configurada, el cron no llama a la función.

No usar comprobantes reales para probar fallas. La Edge Function debe apuntar a ARCA homologación o a un servicio simulado.

## Prueba manual

Usar una empresa `comercial` de carnicería, plan con factura habilitada, caja abierta y datos de prueba. Antes de cada escenario, comprobar la venta, la tarea y la factura en la base de homologación; nunca aplicar la migración a una base remota como parte de esta prueba local.

1. **Offline.** Con Mostrador cargado, marcar Factura y completar condición, documento y nombre. Cortar internet, cobrar, comprobar “Venta pendiente de subir” y reconectar. Antes, la venta subía sin datos fiscales. Después, se observa una venta, una tarea con los datos originales y una sola factura tras el cron. Si falla IndexedDB, el carrito y el cobro deben seguir visibles.
2. **Solicitud bloqueada.** En DevTools bloquear `/rest/v1/rpc/request_invoice` después de permitir `/rest/v1/rpc/create_pos_sale_with_fiscal`. Antes se indicaba que había que volver a cargar la factura. Después, la venta y la tarea quedan guardadas; el trabajador solicita la factura y el panel Facturas muestra el estado. Repetir con respuesta HTTP perdida: la misma factura debe recuperarse.
3. **Autorización bloqueada.** Bloquear `/functions/v1/arca-invoice` solo para la pestaña, cobrar con factura y consultar Facturas. La solicitud ya guardada debe verse pendiente, con opción de reintento. Al quitar el bloqueo, el trabajador continúa sin crear otro documento.
4. **Interrupción después de la venta.** Poner un breakpoint después de la respuesta de `create_pos_sale_with_fiscal` y cerrar o recargar la pestaña antes de `request_invoice`. La tarea debe persistir y pasar a factura pendiente/autorizada por el cron sin volver a abrir la pestaña.
5. **Respuesta de ARCA perdida.** En pruebas controladas, simular `FECAESolicitar` autorizado sin respuesta HTTP y luego `FECompConsultar` con el mismo importe, documento y CAE. Verificar que se adopta el `pending_number` ya guardado y que no sale un segundo número. Esta prueba requiere mocks o ARCA homologación, nunca producción.
6. **Impresión fallida.** Bloquear la lectura de `/rest/v1/invoices` o desconectar la impresora después de la autorización. El mensaje debe decir “autorizada” con CAE y explicar que falta recuperar o imprimir. Volver a Facturas e imprimir la misma factura; no pedir otra.
7. **Rechazo.** Simular rechazo definitivo del servicio de homologación. La venta permanece cobrada; la tarea muestra el motivo y no se reintenta. Corregir los datos en Facturas y comprobar una sola nueva solicitud activa.
8. **Compatibilidad.** Repetir venta sin Factura en carnicería y venta con Factura en supermercado: siguen usando las RPC anteriores y no crean tareas. Un registro viejo de IndexedDB sin `fiscalIntent` también sigue usando el camino anterior.

La lista de ventas sin factura para carnicerías busca por importe y pagina desde el servidor sin límite de siete días. Supermercado conserva su lista actual.
