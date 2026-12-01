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
| 2 | Caja rápida: atajos de teclado para todo, cobro con un solo Enter, devoluciones con nota de crédito, varias cajas por sucursal con su propio turno, precio y stock visibles al escanear. | Pendiente |
| 3 | Precios masivos (aumento por rubro o proveedor, lista del proveedor), carteles de góndola en masa y **promociones**: 2x1, N x M, segunda al X %, precio por cantidad, combos, descuento por medio de pago y por día. | Pendiente |
| 4 | Compras: orden de compra, recepción escaneando contra la orden, diferencias, cuentas a pagar, **pedido sugerido** por stock mínimo y venta promedio; inventario por conteo con lector. | Pendiente |
| 5 | Caja instalable con base local + servidor de sucursal (sin internet para toda la sucursal), sincronización con la nube sin duplicados. | Pendiente |
| 6 | Fiscal de cadena: **CAEA**, percepciones de IIBB por provincia con padrones, retenciones. | Pendiente (con contador) |
| 7 | Fidelización (tarjeta de puntos), reportes de cadena (rotación, productos sin movimiento, comparación entre sucursales), venta online. | Pendiente |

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

## Para confirmar con el contador o un especialista

1. CAEA en vez de CAE por ticket, y cómo se informa cada quincena.
2. Percepciones de IIBB: provincias, padrones (ARBA, AGIP, SIRCREB) y frecuencia de actualización.
3. Ticket o factura B a consumidor final (incluida la leyenda de Defensa del Consumidor).
4. Notas de crédito de devoluciones sobre ventas hechas con CAEA.
5. Datos personales del programa de puntos (Ley 25.326): qué se guarda y con qué consentimiento.
6. Etiquetas de balanza con precio (metrología, INTI): normalmente lo resuelve el fabricante.
