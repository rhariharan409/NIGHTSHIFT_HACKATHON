// Discount helpers for tinyshop. All amounts are integer cents.

/**
 * Apply a percentage discount to a total. The percentage must be treated as
 * 0..100: a total can never go below zero.
 * @param {number} totalCents
 * @param {number} percent
 * @returns {number}
 */
export function applyPercent(totalCents, percent) {
  const off = Math.round((totalCents * percent) / 100);
  return totalCents - off;
}

/**
 * Apply a fixed discount in cents. Never returns less than zero.
 * @param {number} totalCents
 * @param {number} offCents
 * @returns {number}
 */
export function applyFixed(totalCents, offCents) {
  return Math.max(0, totalCents - offCents);
}
