// Pricing helpers for orderapi. Money is integer cents.

/** Sum of price x qty over the items, in cents. */
export function orderTotal(items) {
  return items.reduce((sum, i) => sum + i.price * i.qty, 0);
}

/**
 * Average price per unit across the items, rounded to whole cents.
 * An empty item list has an average of 0.
 */
export function averageUnitPrice(items) {
  const units = items.reduce((n, i) => n + i.qty, 0);
  return Math.round(orderTotal(items) / units);
}
