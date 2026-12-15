# Caché de lectura en PC compartida

## Base y alcance

Rama `fix/PC-compartida`, creada desde `main` en `01d41e42e3179188bfcd8f4ee5126726a77b236f`. Se conservaron los cambios previos en los tres archivos npm y el AGENTS.md sin seguimiento. Sin commits, push, worktrees ni copias del proyecto.

## Causa confirmada en main

`withOfflineCache` guardaba y recuperaba sin identidad del lector. Las claves eran `branches`, `categories`, `products:<branch>:active/all`, `accounts:<branch/all>` y `shift:<branch>:<register>`. Guardan respectivamente locales activos, rubros, catálogo con stock/costos/precios, cuentas activas de cobro y turno abierto. El perfil sí tenía clave por usuario. Salir no invalidaba las copias de lectura. RLS sólo protege la consulta al servidor: no interviene cuando se recupera IndexedDB.

Los permisos de página siguen aplicando: manager no tiene pos.sell por defecto y cashier no tiene inventory.view. Para el recorrido visual debe usarse un encargado con acceso efectivo a Mostrador y Stock. En main, Mostrador consulta el turno confirmado, sin usar el wrapper persistido getOpenPosShift.

## Corrección

Las claves read-v2 incluyen empresa, usuario, sucursal asignada, rol, plan, permisos denegados, sucursales adicionales y features. El recurso conserva sus parámetros de sucursal/caja y active/all. AuthProvider configura el contexto antes de publicar el perfil y lo invalida al salir o cambiar cuenta. Sin contexto no se escribe ni recupera caché. Un cambio de contexto invalida respuestas pendientes, incluso al volver a la misma cuenta. Las respuestas tardías del perfil también se descartan.

Las claves antiguas permanecen almacenadas pero no se consultan ni se reasignan. No se borra ninguna base al salir. El perfil por usuario permanece disponible para reinicio offline; una revocación remota durante el corte no puede conocerse hasta reconectar. El panel de disponibilidad consulta la misma clave aislada. Mostrador informa cuando falla la carga del catálogo, conservando los productos ya cargados en su propia sesión.

La cola, migración, contexto de origen e idempotencia no cambian. Este arreglo no aborda el filtrado global de pendientes ni la autorización del sincronizador detectados en la investigación anterior.

## Reproducción y aceptación automatizadas

`node --test tests/e2e/offline-cache-shared-pc.mjs tests/e2e/offline-queue-indexeddb.mjs`

Chrome real, origen local descartable y módulos reales, sin servicios externos. La prueba carga el módulo de main y demuestra que recupera la sucursal ficticia anterior tras un fallo de red. Conserva IndexedDB durante todas las transiciones de contexto.

Con el arreglo verifica: rechazo de copia antigua; rechazo de copias del encargado para el cajero sin refresco previo; recuperación online y offline de copia propia; recuperación de la copia original al regresar; separación por empresa, rol, sucursal, permisos, plan, features y locales adicionales; rechazo de respuesta tardía. Las cinco familias de claves se prueban con fallo de red controlado.

Una venta de $12.347 queda en IndexedDB mientras se cambia el contexto. Se compara su contenido completo antes/después. Al regresar al contexto original se habilita el sincronizador real con backend simulado: una sola entrada, turno original y cola vacía. La prueba existente cubre además dos pestañas, fallos de persistencia, migración y recuperación tras interrupción del envío.

## Verificación pendiente en staging

No hay .env.test ni conexión autenticada de staging disponible. Las transiciones de cuenta del test son contextos simulados: no se ejecutó el recorrido visual de login/logout en Mostrador y Stock ni se confirmó una venta en Supabase real.

Faltan URL de staging y dos cuentas ficticias con permisos efectivos y sucursales A/B. Allí comparar datos online/offline en el mismo perfil, retener sólo el RPC de envío durante la reconexión y login B, comprobar la pendiente inmediatamente después y liberar el envío al regresar a A. Confirmar una sola venta en su historial real. Agregar el cambio de empresa si hay una segunda empresa ficticia.

## Resultados locales

- 16/16 pruebas unitarias relevantes aprobadas (offline-caja, offline-queue y pos-session).
- Prueba nueva de PC compartida y prueba existente de IndexedDB aprobadas en Chrome.
- npm run typecheck aprobado para web y API.
- git diff --check sin errores.
