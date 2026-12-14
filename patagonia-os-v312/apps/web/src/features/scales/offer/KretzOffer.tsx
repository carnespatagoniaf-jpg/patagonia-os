import { ShoppingCart } from "lucide-react";
import { kretzOfferLink } from "./kretz-offer";

/** Aviso en "Mis balanzas": si el local no tiene balanza con etiqueta, se la vendemos (Kretz) y la dejamos andando.
 *  Destacado cuando todavía no hay ninguna balanza; chico cuando ya hay. */
export function KretzOffer({ prominent }: { prominent: boolean }) {
  return (
    <div className={`kretz-offer${prominent ? " prominent" : ""}`}>
      <div className="kretz-offer-icon"><ShoppingCart size={20} /></div>
      <div className="kretz-offer-text">
        <strong>¿No tenés balanza que imprima etiqueta? Te vendemos una Kretz.</strong>
        <span>Te la entregamos conectada al sistema, con tus productos y precios ya pasados: pesás, pegás la etiqueta y en la caja se escanea.</span>
      </div>
      <a className={prominent ? "my-scale-primary kretz-offer-cta" : "secondary kretz-offer-cta"} href={kretzOfferLink()} target="_blank" rel="noreferrer">
        Consultar precio
      </a>
    </div>
  );
}
