// Sistema Fiambrería (migración 250): en una fiambrería se pide "200 de jamón", así que el precio por kilo también se
// muestra por 100 g. Y una lista de productos de ejemplo para Importar. Lógica pura, para probarla.

/** Precio de 100 g a partir del precio por kilo, en pesos enteros (como cobra Mostrador). */
export function pricePer100g(pricePerKg: number): number {
  return Math.round(pricePerKg / 10);
}

/** Lo que vale una cantidad en gramos al precio por kilo (pesos enteros). "200 de jamón" a $24.000 el kilo = $4.800. */
export function priceForGrams(pricePerKg: number, grams: number): number {
  return Math.round((pricePerKg * grams) / 1000);
}

/** Plantilla de Importar → Productos para una fiambrería (mismas columnas que la plantilla de siempre). */
export const FIAMBRERIA_PRODUCTS_TEMPLATE: (string | number)[][] = [
  [101, "Jamón cocido", "kg", 14000, 22000, 4.5, 1, "Fiambres", "21"],
  [102, "Jamón crudo", "kg", 26000, 42000, 3.2, 1, "Fiambres", "21"],
  [103, "Paleta", "kg", 9000, 15000, 4, 1, "Fiambres", "21"],
  [104, "Salame milán", "kg", 18000, 29000, 2.5, 1, "Fiambres", "21"],
  [105, "Bondiola", "kg", 22000, 36000, 2, 0.5, "Fiambres", "21"],
  [106, "Mortadela", "kg", 8000, 13500, 3, 1, "Fiambres", "21"],
  [201, "Queso de máquina", "kg", 12000, 19500, 6, 2, "Quesos", "21"],
  [202, "Queso cremoso", "kg", 9500, 15500, 5, 2, "Quesos", "21"],
  [203, "Queso pategrás", "kg", 15000, 24500, 4, 1, "Quesos", "21"],
  [204, "Queso reggianito", "kg", 19000, 31000, 3, 1, "Quesos", "21"],
  [205, "Queso azul", "kg", 17000, 27500, 2, 0.5, "Quesos", "21"],
  [301, "Aceitunas verdes", "kg", 7000, 12000, 5, 1, "Almacén", "21"],
  [302, "Pan de campo", "unidad", 1500, 2800, 15, 5, "Almacén", "10,5"],
  [303, "Vino tinto Malbec 750 ml", "unidad", 4500, 7900, 24, 6, "Bebidas", "21"]
];
