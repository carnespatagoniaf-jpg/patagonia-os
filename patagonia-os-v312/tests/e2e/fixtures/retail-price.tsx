import { useState } from "react";
import { createRoot } from "react-dom/client";
import { RetailPriceCell } from "../../../apps/web/src/features/inventory/RetailPriceCell";

// Servicio controlado solo para verificar interacciones del editor; la RPC real se prueba en SQL 302.
function Fixture() {
  const [price, setPrice] = useState(100);
  const [calls, setCalls] = useState(0);
  const [fail, setFail] = useState(false);
  return <>
    <RetailPriceCell price={price} name="Asado" save={async (value) => {
      setCalls((n) => n + 1);
      await new Promise((resolve) => setTimeout(resolve, 150));
      if (fail) throw new Error("Error simulado de conexión");
      setPrice(value);
    }} />
    <label><input type="checkbox" checked={fail} onChange={(e) => setFail(e.target.checked)} />Simular fallo</label>
    <output data-testid="price">{price}</output><output data-testid="calls">{calls}</output>
    <button>Fuera de la celda</button>
  </>;
}
createRoot(document.getElementById("root")!).render(<Fixture />);
