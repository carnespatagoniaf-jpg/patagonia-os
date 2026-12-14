/** Venta de balanzas Kretz (14/12): la ofrecemos nosotros y la entregamos conectada al sistema. Sin precio en pantalla:
 *  se consulta por WhatsApp de ventas, el mismo número de la página. */
export const SALES_WHATSAPP = "5491127871634";

/** Link a WhatsApp de ventas con el pedido de la balanza; si sabemos el negocio, va en el mensaje. */
export function kretzOfferLink(businessName?: string | null): string {
  const name = businessName?.trim();
  const text = `Hola! Quiero consultar por una balanza Kretz con etiqueta${name ? ` para ${name}` : ""}.`;
  return `https://wa.me/${SALES_WHATSAPP}?text=${encodeURIComponent(text)}`;
}
