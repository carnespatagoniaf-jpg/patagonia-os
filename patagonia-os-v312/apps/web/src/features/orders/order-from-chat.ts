// "Crear pedido" desde un chat de WhatsApp: el chat deja el nombre y el celular acá y abre Pedidos, que arranca un pedido
// nuevo ya cargado (una sola vez). Si el celular es de un cliente de Clientes, el formulario lo vincula solo.

export interface OrderFromChat {
  name: string;
  phone: string;
}

export const ORDER_FROM_CHAT_KEY = "patagonia-order-from-chat";

export function saveOrderFromChat(data: OrderFromChat, storage: Pick<Storage, "setItem"> = sessionStorage): void {
  storage.setItem(ORDER_FROM_CHAT_KEY, JSON.stringify({ name: data.name.trim().slice(0, 80), phone: data.phone.trim().slice(0, 40) }));
}

/** Lo saca una sola vez. */
export function takeOrderFromChat(storage: Pick<Storage, "getItem" | "removeItem"> = sessionStorage): OrderFromChat | null {
  let raw: string | null = null;
  try {
    raw = storage.getItem(ORDER_FROM_CHAT_KEY);
    if (raw) storage.removeItem(ORDER_FROM_CHAT_KEY);
  } catch {
    return null;
  }
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<OrderFromChat>;
    if (typeof parsed.phone !== "string" || !parsed.phone) return null;
    return { name: typeof parsed.name === "string" ? parsed.name : "", phone: parsed.phone };
  } catch {
    return null;
  }
}
