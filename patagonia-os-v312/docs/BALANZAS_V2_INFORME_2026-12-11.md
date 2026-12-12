# Balanzas v2 — informe de avance (11/12/2026)

Rama: `proyecto/balanzas-v2-automatico` (sale de `integracion/balanzas-etapa1`, PR #114, puesta al día con `main`).
**Nada de esto está en producción.** Producción no se modificó en este trabajo (solo consultas de lectura).

Objetivo: CARGAR PRODUCTOS → AGREGAR BALANZA → PASAR PRODUCTOS → PESAR → IMPRIMIR → ESCANEAR → COBRAR, sin que el
cliente configure formatos.

## 1. Punto de partida

El PR #114 (abierto desde el 28/11, aplicado en staging, no en producción) ya trae la mayor parte de la arquitectura
pedida, detrás del interruptor por empresa `balanzas_v2`:

| Pedido | Ya estaba en #114 |
|---|---|
| Perfil de etiqueta por balanza | `scale_profiles.label_spec` + historial 7 días (222), `scales/label-spec.ts` |
| Inicio propio por balanza (21, 22…29) | `scale_label_prefixes`, `allocate_scale_prefix` (222) |
| Varias balanzas y marcas por sucursal | `scale-profile-scan.ts`, `multi-decode.ts`, regla "dos lecturas distintas → no se cobra" |
| Carga de perfiles de clientes actuales | 223 (aditiva, con vuelta atrás) + prueba de equivalencia con 81 etiquetas reales |
| Trabajos de envío con detalle por producto | `scale_jobs` / `scale_job_items` (220), registro de envíos |
| Registros repetidos de la misma balanza | 225 (unir sin borrar) |
| Envío desde una PC con servicio (Scale Connect) | 226–231 |
| No informar éxito sin releer | relectura campo por campo en Kretz y Systel (comprobado con balanzas reales) |

No se reescribió nada de eso. Este trabajo: (1) la puso al día con `main`, (2) cerró los huecos que dejaron pasar el
caso Don Roque y (3) dejó el diagnóstico de los clientes actuales.

## 2. Problemas encontrados

1. **Cobro silencioso con el formato de fábrica.** Sin formato guardado, la caja leía con Kretz 1-5-5. Real Don
   Roque 09/12: `2000050331503` (Systel, 20 + producto 4 + importe 6 = CUADRIL $33.150) se cobraba 3,315 kg =
   $84.532,50. La "duda E15" de #114 solo comparaba contra el formato Systel **por peso**; con una sola lectura
   razonable cobraba igual.
2. **La prueba de etiqueta de "Mi balanza" daba por buena esa misma lectura.** Decía "Etiqueta leída bien" con el
   formato de fábrica.
3. **El formato Systel "producto + importe" no se entiende** (`configFromSystelTemplate` devuelve null).
   `20PPPPIIIIII` es el formato general más común de los clientes Systel. **Se dejó como está a propósito:** ese
   lector lo usa la caja de clientes que hoy cobran bien (piloto Systel, perfiles leídos), y cambiarlo cambiaba la
   lectura de una etiqueta real de El Dorado. Regla del dueño (12/12): lo que anda no se toca. Don Roque y cualquier
   sucursal sin formato quedan cubiertos por la pregunta de la primera etiqueta.
4. **Desalineación con `main`.** 128 cambios atrás y 14 conflictos. `main` movió las listas por cliente a
   `companies.features` (276) y borró `engine/weight-barcode.ts`; la 223 seguía con UUID fijos.
5. **Diagnóstico de producción** (`scripts/diagnostico-balanzas.sql`, solo lectura, 11/12):
   - 12 sucursales leen con el perfil de su Systel. El formato guardado de la sucursal es solo un respaldo.
   - 26 sucursales usan el formato guardado de la sucursal.
   - 3 sucursales tienen balanza registrada y **ningún formato**: Carnicería los González (Kretz), Sol y Luna
     (4 Kretz) y La cosa es con carne (Systel nunca leída). Estaban expuestas al caso Don Roque.
   - **El Dorado:** formato local con peso sin dividir (1,300 kg → 1.300 kg). Está "dormido": su Systel lee sola.
   - **Los gringos:** formato local de 4 cifras de peso y balanzas que imprimen 6. También dormido (perfil Systel +
     piloto), y además tienen 1 Systel registrada sin leer.
   - **FRICAR:** Kretz 2-3-7 y Systel en la misma sucursal; las dos imprimen "20…". Hoy, si las dos lecturas tienen
     sentido y difieren, la caja pregunta. Con `balanzas_v2` la Kretz recibe su propio inicio.
   - **Mercado de la Cruz, Giuseppe, Expo Carnes, GRANJAVIER y Quesar:** sin formato local, pero sus Systel están
     leídas, así que la caja las lee con su perfil. No es un problema activo.
   - **Don Roque:** su Systel se registró, pero la lectura falló ("No se pudo leer toda la balanza", 09/12). No pasó
     productos. El formato 2-4-6 con importe se guardó a mano el 11/12, con OK del dueño.
6. **Lo que ya hace hoy "Pasar productos" en una Systel** (en main desde octubre): le escribe a cada producto su
   código propio `20PPPPCCCCCC` / `21PPPPCCCCCC`. Después de pasar productos, las etiquetas de esos productos salen
   con peso, aunque el formato general de la balanza sea con importe. La caja las lee bien por el perfil. Es un cambio
   físico que ya existía; no es nuevo.

## 3. Soluciones implementadas

| Cambio | Archivos |
|---|---|
| Merge con `main`: permisos (`scales.send` + `whatsapp.use`), funciones sin sesión, Mostrador (props de main + perfiles v2), Kretz y Mi balanza con `scale-flags.ts`, se acepta el borrado de `weight-barcode.ts` | `Sale.tsx`, `useSaleTicket.ts`, `SaleTicketPanel.tsx`, `scan-resolve.ts`, `kretz.ts`, `MyScale.tsx`, `LabelTestBox.tsx`, `permissions.ts`, `admin-service.ts`, `AdminCreateClient.tsx`, `ProductsLookup.tsx`, `help-chat/index.ts`, `publicar.yml` |
| **Sin formato, ninguna etiqueta se cobra sola.** Se prueban 8 formatos de clientes reales (`UNKNOWN_FORMAT_CANDIDATES`), se muestran las lecturas con sentido (aunque sea una) y la elegida queda guardada para la sucursal. La siguiente entra sola. | `sale/scale-label-resolver.ts`, `sale/scale-label-choice.ts`, `sale/useSaleTicket.ts`, `sale/Sale.tsx` |
| **Prueba de etiqueta que confirma contra el papel.** Sin formato: "Elegí lo que dice el papel" y se guarda. Con formato: "Sí, es lo mismo" / "No coincide", y si no coincide ofrece las otras lecturas. Lo que lee un perfil Systel sigue como antes. | `scales/label-test.ts`, `scales/LabelTestBox.tsx` |
| Prueba de fallas de envío Kretz: se cortaba a los 240 s también en CI, porque main agregó reintentos con pausa al abrir el cable (RPX de Darío). En la vida real la pausa sigue igual; en la prueba es de 2 ms | `inventory/scale-serial.ts`, `scales/engine/envios-fallas.test.ts` |
| La 222 agrega `balanzas_v2` al lado de `freezer` (en una base nueva fallaba la migración) | `supabase/migrations/222_scale_label_spec.sql` |
| La 223 toma los ajustes por cliente de `companies.features` | `supabase/migrations/223_scale_label_spec_data.sql`, `tests/sql/223_scale_label_spec_data.sql` |
| Diagnóstico de solo lectura | `scripts/diagnostico-balanzas.sql` |
| La excepción de UUID para el archivo borrado se saca | `scales/no-client-ids.test.ts` |

## 4. Migraciones

En este trabajo no se agregó ninguna migración. Se modificó la **223** (todavía no aplicada en producción): mismo
resultado, otra fuente de datos. Las 219–231 siguen siendo exclusivas de este proyecto (main las dejó libres) y
**ninguna está en producción**. En staging están aplicadas desde noviembre.

## 5. Pruebas

| Qué | Resultado |
|---|---|
| Tipos (web + api) después del merge y de cada cambio | sin errores |
| Caja, Systel, balanzas, prueba de etiqueta, comparativa de escenarios reales (E1–E3x), banco de 81 etiquetas reales y equivalencia 223 | todas bien |
| Nuevas: `sale/scale-label-unknown-format.test.ts` (Don Roque, TripleS E15, lecturas repetidas, código mal leído, código propio, sucursal calibrada) y casos nuevos en `label-test.test.ts` | todas bien |
| Banco de 81 etiquetas reales: **ninguna cambia su lectura** respecto de hoy | bien |
| Prueba de fallas de envío Kretz | 14 de 14 (antes se cortaba a los 240 s) |
| Migraciones desde cero + pruebas SQL | CI de la rama |

**Pruebas físicas: ninguna nueva.** Nada de esto se probó con una balanza real.

## 6. Marcas y modelos

| Modelo | Leer | Pasar productos | Código por producto | Caja |
|---|---|---|---|---|
| Kretz Report LT / NX / NX2 | real | real (1070 comprobados: 2002005, 2112005, 2002001, 2112001) | no | real |
| Kretz RPX (DB9) | parcial | real con un cliente (escucha) | no | real |
| Kretz Aura / Aura Eco | real | real | no (solo Pre-Empaque) | real (TOTAL y Pre-Empaque) |
| Systel Cuora Max 6.x / 7.0 | real | real | real | real (producto + importe: solo con la pregunta de la primera etiqueta) |
| Systel Cuora 2 | lectura | no | no | por formato |
| Systel Cuora Neo | no (CSV por FTP) | no | no | por formato |
| Sin conexión que imprime código | — | — | — | con la confirmación de la primera etiqueta |

## 7. Limitaciones pendientes

- **Formato ampliado de la Aura** (total arriba de $999,99): sin cambios. Se escribe solo lo comprobado.
- **Etapa 2 (pase de productos):** se usa lo de #114 (trabajos, relectura, pendientes, "Enviar de nuevo"). No se
  agregó "reintentar solo los pendientes" como botón aparte.
- **Estados visibles** ("Lista para vender", "Pendiente de verificación"…): siguen siendo los 5 pasos de
  instalación de Mi balanza; no se renombraron.
- **Detectar cambio de formato entre sincronizaciones:** el historial de 7 días de 222 cubre el cambio de perfil. No
  hay aviso al dueño si alguien cambia el formato desde el menú de la Systel.
- **Formatos con campos extra** (`II`, `B`, `S` al final): se ignoran. No se interpreta nada no comprobado.
- **La confirmación de la primera etiqueta** la ve cualquier cajero de una sucursal sin formato. Si elige mal, ese
  formato queda guardado (se corrige con "Calibrar" o "Volver a calibrar" en el engranaje de Mostrador).

## 8. Riesgos

1. **Sucursales sin formato que hoy venden con el de fábrica** (ej. una Kretz sin calibrar): la primera etiqueta
   después de publicar pregunta una vez. Es intencional, pero es un cambio que se nota.
2. **Merge grande** (37.000 líneas de #114 + 128 cambios de main): CI completo y una pasada por staging antes de
   pensar en producción.
3. **223 en producción:** cambia datos (carga perfiles). Es aditiva y tiene vuelta atrás, pero la tiene que revisar el
   dueño antes de aplicarla.
4. **Matrices de fallas de Kretz lentas en Windows:** si también fallan en CI, hay una regresión real del merge.

## 9. Recuperación

- **Página:** Actions → "Volver atrás" (vuelve a la versión anterior de Netlify en segundos).
- **Formato aprendido mal en una sucursal:** Mostrador → engranaje → "Volver a calibrar", o borrar la fila de
  `branch_scale_configs` de esa sucursal (queda en `audit_log`, 221).
- **Migraciones 219–231:** cada una tiene su `.rollback.sql`.
- **Don Roque (11/12):** el formato guardado a mano se borra con
  `delete from branch_scale_configs where company_id = 'f9c70273-9685-4900-a3c7-621375617556'`.

## 10. Qué falta para publicar en producción

1. CI verde de esta rama (incluidas las migraciones desde cero y las pruebas SQL de la 223).
2. Probar en staging: Mostrador en una sucursal sin formato (debe preguntar), "Probá una etiqueta" con y sin formato,
   y una Systel con importe.
3. **Prueba física** con al menos una Kretz Report, una Aura y una Systel Cuora Max (pasar productos → etiqueta →
   caja), como pide el plan de #114.
4. Decidir si se publica **solo la etapa 1** (sin formato → pregunta; Systel con importe; prueba de etiqueta) antes
   que el resto de `balanzas_v2`. Es lo más chico y lo que corta el cobro mal.
5. OK expreso del dueño ("publicá") y orden: staging → producción.
