# Formato único de artículos pesados

## Alcance de esta etapa

El lector y el flujo de configuración se prueban con balanzas simuladas. Están conectados a Mis balanzas y Mostrador únicamente en un ensayo demo explícito sin base de datos. No existe un formato físico común confirmado ni un conjunto de adaptadores que garantice su escritura y relectura. No cambia el funcionamiento actual de "Conectar" o "Sincronizar productos". No hay cambios de base de datos.

## Cómo se conecta cuando se verifique

1. Elegir **un solo formato de salida** para todo el parque: prefijo de artículo pesado, PLU, peso en gramos y verificador EAN-13. Candidato para ensayar: `20 | 0050 | 000215 | 1` representa PLU 50, 215 g. No reservar el prefijo 20 sin analizar colisiones con códigos vigentes, de suma y comerciales; no elegir cuatro dígitos si los PLU reales no entran. Validar por separado la codificación de los artículos por unidad si se usan en los tickets de estos locales.
2. En una sucursal de prueba, al conectar desde Mis balanzas, usar el mismo formato objetivo. El adaptador identifica la unidad/modelo/firmware y lee la configuración efectiva de artículo, incluidas reglas por PLU si existen. Validar primero el catálogo entero de la balanza. No truncar PLU. Si ya coincide, no escribir. Si no coincide, escribir solo si ese modelo, firmware y operación están verificados. Releer; una respuesta de aceptación por sí sola no alcanza. Si la relectura falla o cambia la unidad, informar el resultado incierto, no activar Mostrador ni reintentar la escritura a ciegas.
3. Escanear una etiqueta física y comparar PLU y gramos contra valores impresos independientes. Probar peso bajo, otro con varios dígitos, máximo operativo, PLU más largo y un ticket con dos cortes para confirmar que hay un código por artículo (o una etiqueta por corte). El TOTAL sin detalle **no sustituye** los códigos de artículo.
4. Habilitar el lector único recién en una sucursal donde todo equipo activo haya pasado las pruebas y no queden etiquetas anteriores indistinguibles. Mostrador valida prefijo, verificador, PLU único en el catálogo de la sucursal y rango de peso, agrega el corte con sus kilos y sigue usando el precio de Patagonia. No probar formatos alternativos si falla el código estándar. Mantener el flujo actual fuera del piloto. Comprobar también que "Sincronizar productos" no vuelva a escribir el formato anterior.
5. Durante el piloto conservar una copia de la configuración original, en el formato nativo de cada equipo, para soporte. No intentar restaurarla automáticamente tras una escritura incierta; primero confirmar identidad y releer. La configuración normalizada devuelta por el módulo no sustituye este respaldo nativo.

## Qué hay que comprobar por adaptador

| Equipos | Punto de partida | Falta comprobar |
| --- | --- | --- |
| Kretz Report LT USB/Bluetooth y NX/NX2 por red | `engine/adapters/kretz.ts` escribe configuraciones distintas durante la sincronización. En el repo consta una NX2 que dejó de imprimir al ensayar 2-3-7. | Comando para el mismo formato en cada variante, relectura efectiva y etiqueta real. |
| Kretz Aura/Aura Eco | `inventory/kretz/aura-sync.ts` maneja configuración de Aura. En el modo de acumulación observado solo sale el código TOTAL; en Pre-Empaque se imprime por corte. | Formato común en gramos y forma operativa de emitir un código por artículo. |
| Systel Cuora Max, Cuora 2 y Cuora Neo | `engine/adapters/systel.ts` lee formatos generales; Max también usa configuración por PLU, Cuora 2 usa el formato general. Que Neo permita configurar por menú no prueba escritura remota. | Verificar escritura y relectura por firmware y que sincronizar precios no sobrescriba el formato. |

Si algún modelo lo puede imprimir pero no acepta configuración remota verificada, la configuración manual inicial podría preservar la lectura única, pero no cumple la automatización para ese equipo. Si algún modelo ni siquiera puede imprimirlo, elegir otra distribución común antes de implementar una excepción. Referencias: [Kretz Aura Eco](https://www.kretz.com.ar/shop/balanza-aura-eco-332/document/11#page=14) y [Systel Cuora Neo](https://soporte.systel-global.com/downloads/Manuales-de-usuario/Manuales-Usuario-Systel/CUORA-NEO-manual_ESP.pdf#page=135).
## Prueba ejecutable en la app (solo demo)

Desde `patagonia-os-v312`, en PowerShell:

```powershell
$env:VITE_SUPABASE_URL = ''
$env:VITE_SUPABASE_ANON_KEY = ''
$env:VITE_SCALE_BARCODE_BENCH = '1'
npm run dev:demo -w @patagonia/web
```

En **Stock → Balanza → Formato único 2-5-5**, tocá **Conectar balanzas simuladas**. Los dos equipos de laboratorio reciben configuraciones en sintaxis distinta y se releen. Volver a tocar el botón no vuelve a grabar si siguen con el mismo formato. Copiá el código que aparece, abrí un turno ficticio en **Mostrador** y pegalo en el lector. El código representa **Asado de prueba, PLU 50 y 215 g**; en la demo vale **$2.580** al precio ficticio de $12.000/kg. El prefijo **29** es exclusivamente de ensayo, no está aprobado para clientes. El estado solo se recuerda en la pestaña y sucursal de la demo.

Prueba automatizada del recorrido: `node tests/e2e/scale-standard-demo.local.mjs`. El navegador no contacta servicios externos. En la prueba, no se usan los conectores de equipos, no se imprime y no se registra ningún cobro.

### Qué falta para habilitar hardware

- **Report/Aura:** `standard-native-format.ts` puede armar el contenido del 1070 para un 2-5-5 que ya usa esa distribución, sin cambiar el prefijo o la opción de unidades. No se habilita el envío desde la conexión real. El ACK del 1070 no es una lectura del formato efectivo; para versiones sin relectura documentada, conseguir respaldo del valor previo y cotejarlo mediante el menú y una etiqueta recién impresa. Si hace falta migrar de 2-3-7, verificar también las etiquetas unitarias, porque el 1070 cambia ambas distribuciones.
- **Cuora Max:** distinguir configuración general y configuración propia por PLU. La variante nueva de escritura 2-5-5 reutiliza el camino por PLU del proyecto: se probó con una Cuora Max simulada y registros reales de referencia, comparando que no cambien los demás campos y que una reconexión no reescriba. Eso **no** prueba una impresión física, la escritura de E_P ni que todos los artículos hayan migrado. Verificar respaldo, identidad y antes/después en una unidad de laboratorio.
- **Cuora 2:** el código por producto usa el formato general. Conseguir una vía verificada para cambiar E_P y releerlo; habilitar la impresión no equivale a cambiar E_P.
- **Cuora Neo:** probar el campo de peso (no importe), su escala decimal, el prefijo y los 5 dígitos de PLU. Después confirmar el mecanismo de configuración automática. Si no se puede imprimir el formato, no aprobarlo como universal.
- **Caja real:** antes de habilitar, resolver con negocio la transición de etiquetas viejas y si corresponde cobrar el precio del papel o el vigente. Probar dos cortes en un ticket y verificar que escanear el TOTAL no vuelva a cobrar. Si el modo solo da un código TOTAL, pasar a etiquetas por corte o a un modo que incluya códigos por artículo.
