# Caché de lectura en PC compartida

## Base y alcance

Rama `fix/PC-compartida`, creada desde `main` en `01d41e42e3179188bfcd8f4ee5126726a77b236f`. La validación de staging del 15/12/2026 se hizo sobre `dca99a83673584201c3b9b65c911a3f6a8429d2f`. Se conservaron los cambios locales previos en los tres archivos npm y el AGENTS.md sin seguimiento. No se hizo push ni despliegue durante la validación.

## Causa confirmada en main

`withOfflineCache` guardaba y recuperaba sin identidad del lector. Las claves eran `branches`, `categories`, `products:<branch>:active/all`, `accounts:<branch/all>` y `shift:<branch>:<register>`. Guardan respectivamente locales activos, rubros, catálogo con stock/costos/precios, cuentas activas de cobro y turno abierto. El perfil sí tenía clave por usuario. Salir no invalidaba las copias de lectura. RLS sólo protege la consulta al servidor: no interviene cuando se recupera IndexedDB.

Los permisos de página siguen aplicando: manager no tiene pos.sell por defecto y cashier no tiene inventory.view. Para el recorrido visual debe usarse un encargado con acceso efectivo a Mostrador y Stock. En main, Mostrador consulta el turno confirmado, sin usar el wrapper persistido getOpenPosShift.

## Corrección

Las claves read-v2 incluyen empresa, usuario, sucursal asignada, rol, plan, permisos denegados, sucursales adicionales y features. El recurso conserva sus parámetros de sucursal/caja y active/all. AuthProvider configura el contexto antes de publicar el perfil y lo invalida al salir o cambiar cuenta. Sin contexto no se escribe ni recupera caché. Un cambio de contexto invalida respuestas pendientes, incluso al volver a la misma cuenta. Las respuestas tardías del perfil también se descartan.

Las claves antiguas permanecen almacenadas pero no se consultan ni se reasignan. No se borra ninguna base al salir. El perfil por usuario permanece disponible para reinicio offline; una revocación remota durante el corte no puede conocerse hasta reconectar. El panel de disponibilidad consulta la misma clave aislada. Mostrador informa cuando falla la carga del catálogo, conservando los productos ya cargados en su propia sesión.

La cola, migración, contexto de origen e idempotencia no cambian. Este arreglo no aborda el filtrado global de pendientes ni la autorización del sincronizador detectados en la investigación anterior.

## Reproducción y aceptación automatizadas

`node --test tests/e2e/offline-cache-shared-pc.mjs tests/e2e/offline-queue-indexeddb.mjs`

Chrome real, origen local descartable y módulos reales, sin servicios externos. La prueba reproduce el algoritmo anterior de main y demuestra que recuperaba la sucursal ficticia anterior tras un fallo de red. Conserva IndexedDB durante todas las transiciones de contexto.

Con el arreglo verifica: rechazo de copia antigua; rechazo de copias del encargado para el cajero sin refresco previo; recuperación online y offline de copia propia; recuperación de la copia original al regresar; separación por empresa, rol, sucursal, permisos, plan, features y locales adicionales; rechazo de respuesta tardía. Las cinco familias de claves se prueban con fallo de red controlado.

Una venta de $12.347 queda en IndexedDB mientras se cambia el contexto. Se compara su contenido completo antes/después. Al regresar al contexto original se habilita el sincronizador real con backend simulado: una sola entrada, turno original y cola vacía. La prueba existente cubre además dos pestañas, fallos de persistencia, migración y recuperación tras interrupción del envío.

## Validación realizada contra staging — 15/12/2026

Se ejecutó el frontend de la rama en `http://127.0.0.1:5182`, conectado al proyecto de staging `loquhcwsvsbqpinefxcc`. Se usaron dos cuentas reales de prueba: la cuenta informada como admin tiene rol efectivo `owner`, y la segunda tiene rol `cashier`. Ambas pertenecen a la misma empresa y sucursal. Los ingresos y salidas se hicieron desde la interfaz de Chrome, sin simular perfiles ni respuestas de Supabase.

Un servidor temporal de QA añadió controles de fallo de `fetch` y lectura de IndexedDB, sin modificar el código de la aplicación. El corte se limitó al host de staging; al cambiar de cuenta se permitieron autenticación y perfil, manteniendo bloqueadas las consultas de recursos y el RPC de venta. La bandera local de caja offline se activó únicamente en ese origen de prueba: la empresa no tiene la feature Supermercado que muestra su interruptor en Mostrador. No se cambiaron planes ni permisos. No se guardaron credenciales en archivos del proyecto.

Resultados comprobados:

- La cuenta dueña cargó 50 productos online. Con las consultas bloqueadas, Stock recuperó su copia propia: el producto `PRUEBA001` mantuvo costo $4.000 y precio $6.000. Tras recargar con el corte activo, también se recuperó el perfil guardado.
- Se abrió un turno identificado como `QA PC compartida`, con fondo inicial cero. Una venta de 0,123 kg de `PRUEBA001`, total $738 en efectivo, quedó pendiente en IndexedDB durante el corte.
- Se cerró sesión y entró el cajero sin haber cargado su propio catálogo en ese origen. Mostrador mostró el aviso de que necesitaba conectarse para obtener una copia propia; no recuperó la copia de la cuenta dueña. El menú del cajero no ofreció Stock.
- Tras reconectar, el cajero cargó su propio catálogo. Un nuevo corte y la navegación de regreso a Mostrador permitieron consultar el mismo producto a $6.000 desde su copia propia.
- Al volver a la cuenta dueña con las consultas de recursos todavía bloqueadas, Stock recuperó la copia original. La venta pendiente permaneció idéntica durante ambos logout/login, la sesión del cajero y el regreso. Se comparó el JSON completo en cinco registros: SHA-256 `62ad046ce14c243367e36dafc9ec8a42450b8b159750d98591bc591a69ff2e30`.
- Antes de liberar el envío, una consulta autenticada a staging confirmó cero ventas con su clave de idempotencia. Después de liberarlo en la cuenta original, la cola quedó vacía y el historial del turno mostró un único ticket de $738.
- Supabase confirmó una sola fila para esa clave, creada por la cuenta original y en el turno original. Había un solo renglón de 0,123 kg; el stock pasó de -2,106 a -2,229 kg, exactamente una vez.

Trazabilidad de la prueba: clave de idempotencia `531cbd2b-0a31-4ecf-99f7-6785c110ddc9`; venta `5aa611fb-8c0b-49cd-be25-6191d5a22142`; turno `93e35dcc-e2d7-4534-b4a5-e2a61d2fbaf7`.

Limpieza: se anuló únicamente esa venta mediante el RPC autorizado, con motivo de QA; el stock volvió a -2,106 kg. Se cerró el turno de prueba con total cero y diferencia cero. Se verificaron la marca de anulación, una sola fila histórica y el turno cerrado. Se cerraron la ventana descartable y los servidores locales de QA. Producción no se utilizó.

### Límites de esta validación

- No se probó el cambio real de empresa ni de sucursal: las dos cuentas disponibles comparten ambas. Esa separación continúa cubierta por la prueba automatizada de contextos.
- Se verificaron fallos controlados de consultas y envíos contra staging; no se acredita instalación del service worker ni arranque del HTML con la conexión física cortada.
- Al recargar durante el corte se recuperó el perfil, pero Mostrador mostró `No se pudo verificar el turno` hasta reconectar. La lectura confirmada del turno no usa el wrapper persistido, como ya se describe en la causa y alcance. Esta rama no resuelve ese arranque completo de caja sin red.
- Se usaron las dependencias instaladas en el workspace: Supabase JS/Auth 2.120.0 y Vite 6.4.6. El lockfile de los commits tiene Supabase 2.110.7 y Vite 6.4.3; los cambios locales de npm preexistentes siguen sin incluirse en la rama. Esta ejecución no sustituye el CI con `npm ci` del lockfile versionado.
- No se modificó ni se acredita la autorización general del sincronizador: el RPC de envío permaneció retenido mientras estaba conectado el cajero.

Conclusión: el aislamiento de caché, las transiciones reales entre las dos cuentas y la conservación y sincronización única de la venta aprobaron en staging con el alcance anterior. La rama puede subirse para revisión; la integración y publicación deben considerar los límites indicados.

## Resultados locales

- 16/16 pruebas unitarias relevantes aprobadas (offline-caja, offline-queue y pos-session).
- Prueba nueva de PC compartida y prueba existente de IndexedDB aprobadas en Chrome.
- npm run typecheck aprobado para web y API.
- git diff --check sin errores.
