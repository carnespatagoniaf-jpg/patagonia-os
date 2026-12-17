import type { Product } from "@patagonia/domain";
import { demoProducts } from "../../lib/demo-data";
import { isSupabaseConfigured } from "../../lib/supabase";
import { benchPermitted } from "./engine/standard-barcode-bench";

const benchProducts: Product[] = [
  { id: "demo-balanza-50", code: "50", name: "Asado de prueba", unit: "kg", cost: 8000, priceRetail: 12000, stock: 10, minStock: 0 },
  { id: "demo-balanza-12345", code: "12345", name: "Vacío de prueba", unit: "kg", cost: 9000, priceRetail: 16000, stock: 10, minStock: 0 },
];

export const demoScaleBenchEnabled = benchPermitted(import.meta.env.DEV, import.meta.env.MODE, import.meta.env.VITE_SCALE_BARCODE_BENCH, isSupabaseConfigured);
export const demoCatalog = demoScaleBenchEnabled ? [...benchProducts, ...demoProducts] : demoProducts;