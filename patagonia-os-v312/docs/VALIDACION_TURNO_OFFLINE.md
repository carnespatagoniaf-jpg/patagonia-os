# Continuidad de Mostrador durante la navegación

Rama de integración: `fix/integracion-ventas-turno-offline`, desde `main`. Incluye continuidad del turno y propagación del fallo de guardado local. La memoria del turno dura mientras la aplicación siga abierta; no agrega persistencia del turno entre recargas. La cola conserva su formato y ahora rechaza el alta si falla su escritura.

## Pruebas automatizadas

Desde `patagonia-os-v312`:

```sh
node --import tsx --test apps/web/src/features/sale/pos-session.test.ts apps/web/src/features/sale/offline-queue.test.ts apps/web/src/features/sale/sale-stock.test.ts apps/web/src/features/sale/supervisor.test.ts apps/web/src/features/sale/sale-tickets.test.ts
npm run build -w @patagonia/domain
npm run typecheck
```

La regresión usa datos ficticios y dependencias simuladas para comprobar turno conocido/desconocido, confirmación de cierre, aislamiento, respuestas atrasadas, conservación de datos, dos ventas sin duplicados, sincronización simultánea y caja de origen.

## Validación en navegador pendiente

La integración está en la carpeta original `patagonia-os`. Las dos implementaciones fueron verificadas por el usuario por separado. Las pruebas automatizadas conjuntas no sustituyen estos pasos con Supabase en staging para la integración:

- [ ] Como dueño, abrir caja y cortar la red inmediatamente después de la confirmación; no esperar una segunda consulta del turno.
- [ ] Cobrar una venta ficticia en efectivo. Navegar por Tesorería, Inventario e Inicio; volver y comprobar el mismo ID de turno, catálogo y medios de pago. Cobrar una segunda venta.
- [ ] Reconectar desde otra sección. Verificar ambas ventas una sola vez, con sus claves originales y en el mismo turno; confirmar que se vació la cola.
- [ ] Repetir la reconexión sin ventas pendientes: debe verificar el estado igualmente.
- [ ] Cerrar el turno desde otra computadora y reconectar desde Inicio. Al volver, debe mostrar el cierre confirmado.
- [ ] Sin turno previamente conocido y sin red: mostrar que no se pudo verificar, sin habilitar un turno ficticio.
- [ ] Cambiar sucursal y caja: nunca mostrar un turno de otra combinación. Si el turno original de una venta ya cerró, esperar un turno nuevo de esa misma caja, aunque la pantalla esté en otra.
- [ ] Probar un rechazo de negocio: debe quedar como error en la cola, conservando el comportamiento anterior.
- [ ] Simular `QuotaExceededError` en `patagonia-pos-offline-queue`: comprobar en la página que conserva carrito, datos de cobro y turno, sin emitir ticket ni descontar stock. Restaurar escritura, reintentar con la misma clave y reconectar desde otra sección. Esta combinación está cubierta también por una regresión automatizada con almacenamiento simulado.

Apertura y cierre siguen requiriendo respuesta exitosa del servidor. No publicar para realizar estas comprobaciones.
