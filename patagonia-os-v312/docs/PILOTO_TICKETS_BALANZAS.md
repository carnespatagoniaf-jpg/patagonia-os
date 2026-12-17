# Lectura de tickets por balanza (piloto de carnicerías)

**Activación para pruebas:** en una base descartable, aplicar las migraciones de la rama, incluida `302_scale_ticket_pilot.sql`. Entrar como dueño o administrador a Stock → Mi balanza, elegir la sucursal y tocar **Activar piloto**. No activa otra sucursal. En la misma pantalla, **Desactivar piloto** vuelve al lector anterior y conserva los perfiles.

Cada balanza debe estar registrada en esa sucursal. En su tarjeta del piloto, tocar **Configurar tickets**. Patagonia propone formatos del equipo si los conoce y opciones de Kretz/Systel en caso contrario. Para cada tipo que el equipo ya imprima (pesable, unitario o TOTAL), escanear una etiqueta real y copiar los valores impresos. Consultar en la balanza el PLU si no está en el papel. Si coinciden varias opciones, agregar otra etiqueta del mismo tipo con valores diferentes. No es necesario cambiar el equipo. Para TOTAL indicar si es informativo o si se cobra como importe sin descontar stock. Para artículos, preparar los vínculos PLU → producto de Patagonia de **esa balanza** y publicar; se guarda la revisión verificada junto con los vínculos.

En Mostrador se escanea igual que antes. Si dos balanzas tienen lecturas con consecuencias distintas, se muestran las candidatas. Confirmar una agrega una sola línea (salvo TOTAL informativo); cancelar no cambia el carrito. Una lectura ya reconocida por el piloto no se reinterpreta con el lector viejo. Mientras queden balanzas registradas sin verificar, los códigos que el piloto no reconoce pueden llegar al circuito anterior. Con una copia guardada, la caja opera offline para esa empresa, sucursal y usuario. Una caja que nunca cargó los perfiles de esa sucursal no adivina cómo leer una etiqueta.

## Verificar en un entorno descartable
- `node --import tsx --test apps/web/src/features/scales/sale/*.test.ts`
- `node tests/e2e/scale-ticket-pilot.local.mjs` (Edge local o Chromium de Playwright, Supabase simulado).
- Correr `tests/sql/302_scale_ticket_pilot.sql` sobre la base local de pruebas que ya tenga la migración aplicada; la prueba revierte sus datos.
- Con equipos físicos: registrar una Aura y una Systel en la misma sucursal, guardar los perfiles de sus etiquetas reales y cotejar artículo, cantidad e importe con lo impreso. Confirmar las dos interpretaciones con el selector en una caja y revisar TOTAL informativo y TOTAL que se cobra aparte. Si el código de un artículo trae solo importe, verificar también que el precio registrado en el catálogo de esa balanza permite reconstruir sus kilos/unidades. Probar otra sucursal y cortar conexión solo en una caja de prueba con perfiles cargados.

