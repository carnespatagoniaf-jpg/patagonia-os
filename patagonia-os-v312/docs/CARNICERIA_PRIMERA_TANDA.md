# Primera tanda de mejoras de carnicerías

Rama: `codex/carniceria-remito-precios-freezer`.
Base: `origin/main`, actualizado mediante `git fetch origin`, commit `cc1bef8a20f821a6fca9abc069b950981e05901d`.
Se trabajó en un worktree separado y vinculado al chat. Los cambios locales del checkout original se preservaron. No hubo despliegues ni cambios en producción.

## Cambios para revisar

- **Dirección del remito interno de Clientes**, confirmado por el usuario. La ficha tiene Dirección opcional; la venta la trae y permite corregirla o dejarla vacía. La copia queda en `customer_charges.delivery_address` y se usa para consulta e impresión/reimpresión, sin consultar el domicilio actual del cliente. Los comprobantes históricos conservan `NULL`. Remito R, REC y Remito X conservan sus flujos.
- **Precio minorista en Stock**: edición en la celda, Enter/salida del campo para guardar, Escape para cancelar, validación monetaria local, cero permitido, estado de guardado y error con reintento. Lo usan dueño, administrador y encargado con `inventory.adjust`, siguiendo los roles del servicio actual de actualización de precios. La RPC verifica empresa, sistema, rol, permisos y sucursal. Reutiliza `bulk_update_product_prices`, enviando solo el minorista: conserva costo y ficha, historial y auditoría, reglas de listas, zonas y presentaciones. La interfaz indica «Precio general». Se mantiene la sincronización habitual de balanzas.
- **Freezer existente**: ya estaba en Stock → Freezer y en Plataforma → Pantallas a pedido. Se conserva esa habilitación por empresa, sin agregar otro módulo ni activarlo globalmente. Se refuerzan permisos de lectura/escritura, empresas activas, clasificación de carnicería, sucursales a cargo y productos propios del local. Guardar, sacar y devolver manualmente no mueven stock general; la venta y su anulación mantienen sus integraciones existentes.

Las funciones compartidas de clientes y ventas conservan sus firmas. Las variantes nuevas de dirección y precio verifican la clasificación vigente (`comercial`, sin `sin_carniceria` ni marcas de otros sistemas), sin nombres de empresas. La guía del chat de ayuda se actualizó en el código; su publicación queda para el despliegue posterior.

## Base de datos y activación

Aplicar **302_carniceria_remito_precio_freezer.sql** después de las migraciones existentes, primero en un entorno de pruebas. Agrega dos columnas opcionales, funciones y controles de acceso; no completa direcciones históricas ni modifica habilitaciones de empresas. No se crearon tablas nuevas.

Para activar Freezer realmente falta indicar **el identificador de la empresa y el entorno autorizado**. La administración existente lo permite desde Plataforma → empresa → Pantallas a pedido → Freezer (`set_company_feature(company_id, 'freezer', true)`). Verificar también el permiso `freezer.manage` del usuario y sus sucursales a cargo. No requiere cambiar el plan ni conceder acceso a otros sistemas.

La activación y desactivación por esa RPC se probaron sobre empresas descartables dentro de una transacción con rollback. No se seleccionó ninguna empresa real.

## Validación

- Dependencias instaladas con `npm ci --offline --no-audit --no-fund`, sin cambios de lockfile.
- Dominio: **16 pruebas aprobadas**.
- Web: **1.633 pruebas aprobadas**, sin fallos, con `node --import tsx --test --test-concurrency=1 "src/**/*.test.ts"` desde `apps/web`. Se ejecutaron además **20 pruebas** de permisos y formato monetario sobre la versión final, todas aprobadas.
- `npm run typecheck`: aprobado en web y API.
- `npm run build`: aprobado en dominio, web y API; conserva el aviso de tamaño de chunks de Vite.
- PostgreSQL 16 local descartable: **282 migraciones desde cero y 103 archivos de regresión SQL aprobados**, incluida la 302. Se normalizaron finales CRLF a LF únicamente en la copia del contenedor, como en CI. El script utilizado fue `scripts/ci/check-migrations.sh`.
- Regresión SQL 302: dirección vacía, ficha y corrección, dirección larga, reimpresión tras cambiar ficha, comprobantes sin dirección; precio cero y negativo/NaN, auditoría/historial, listas y zona manual; Freezer con etiqueta/manual, retiro/devolución, venta real y anulación sin doble descuento; roles, permisos recortados, otras empresas, otras sucursales y activación desde plataforma.
- Interfaz del precio, con Edge/Playwright local: guardado único por Enter y blur, cancelación, formato local, inválidos, cero, fallo y reintento. `tests/e2e/carniceria-precio.mjs` usa una página aislada y un servicio controlado; la persistencia real se verifica con SQL.
- Interfaz completa de Clientes en demo local sin Supabase: creación de ficha, autocompletado, corrección y dirección larga en impresión sin desborde. `tests/e2e/carniceria-remito-demo.mjs`.
- `npm run test:e2e`: omitió el smoke con cuenta real por falta de `E2E_OWNER_EMAIL` y `E2E_OWNER_PASSWORD`.
- `npm run lint`: **90 errores y 50 advertencias preexistentes**. Comparación de los diez archivos web modificados/nuevos contra `origin/main`: **cero diagnósticos nuevos**. No se corrigieron problemas ajenos a esta tanda.
- `git diff --check`: aprobado.

Node/tsx y esbuild necesitaron ejecución fuera del aislamiento de Windows: dentro del aislamiento aparecieron `uv_os_get_passwd`/`ENOMEM` y acceso denegado a directorios. Las ejecuciones posteriores aprobadas usaron los mismos archivos y dependencias.

## Repetir las pruebas de interfaz

Editor aislado: iniciar `node node_modules/vite/bin/vite.js --config tests/e2e/carniceria.vite.mjs`, luego `node tests/e2e/carniceria-precio.mjs`.

Remito: iniciar Vite con raíz `apps/web`, modo demo, puerto 5198 y sin configuración Supabase; luego `node tests/e2e/carniceria-remito-demo.mjs`. El script exige ver «Demo · Dueño» antes de cargar datos. En Windows puede usarse `PLAYWRIGHT_CHANNEL=msedge`; de lo contrario requiere el Chromium de Playwright. `CARNICERIA_SCREENSHOT` y `CARNICERIA_PDF` permiten guardar evidencia del remito.

La impresión se verificó mediante el formato de impresión del navegador; no se probó una impresora física ni una balanza física.
