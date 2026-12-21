// Fixture application for E02 protection auditing (synthetic; authored by Claude, not Tirion).
// A tiny order service with real business rules so that test protection can be measured.

export const FREE_SHIPPING_THRESHOLD = 500;
export const SHIPPING_FEE = 49;

/** Round half-up to 2 decimals using integer paise, avoiding float drift (1.005 -> 1.01). */
export function roundMoney(value) {
  const paise = Math.round(Number((value * 100).toFixed(6)));
  return paise / 100;
}

export function lineTotal(item) {
  return roundMoney(item.price * item.qty * (1 - (item.discountPct ?? 0) / 100));
}

export function shippingFor(subtotal) {
  return subtotal >= FREE_SHIPPING_THRESHOLD ? 0 : SHIPPING_FEE;
}

export function quote(items) {
  const subtotal = roundMoney(items.reduce((sum, it) => sum + lineTotal(it), 0));
  const shipping = shippingFor(subtotal);
  return { subtotal, shipping, total: roundMoney(subtotal + shipping) };
}

const TRANSITIONS = { pending: ["paid", "cancelled"], paid: ["shipped", "refunded"], shipped: [], cancelled: [], refunded: [] };

export function transition(order, next) {
  if (!(TRANSITIONS[order.status] ?? []).includes(next)) {
    throw new Error(`illegal transition ${order.status} -> ${next}`);
  }
  return { ...order, status: next };
}

export function validateOrder(body) {
  const errors = [];
  if (!body || typeof body.email !== "string" || !body.email.includes("@")) errors.push("email");
  if (!Array.isArray(body?.items) || body.items.length === 0) errors.push("items");
  for (const it of body?.items ?? []) if (!(it.qty > 0)) errors.push("qty");
  return errors;
}

/** HTTP-like handler: returns status, headers and JSON body. */
export function handleCreateOrder(request, clock = () => Date.now()) {
  const headers = { "content-type": "application/json", "x-request-id": request.id };
  const errors = validateOrder(request.body);
  if (errors.length) return { status: 422, headers, body: { errors } };
  const q = quote(request.body.items);
  return { status: 201, headers, body: { ...q, status: "pending", createdAt: clock() } };
}
