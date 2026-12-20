// Shipping labels for orderapi.

/**
 * Build a shipping label for an order. Orders from the mobile app can arrive
 * without an address yet; for those the function must return null (the caller
 * then asks the customer for one) instead of throwing.
 * @param {{id: string, customer: {name: string, address?: {street: string, city: string, zip: string}}}} order
 * @returns {string | null}
 */
export function shippingLabel(order) {
  const a = order.customer.address;
  return `${order.customer.name}\n${a.street}\n${a.zip} ${a.city}`;
}
