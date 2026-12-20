// Price formatting helpers for tinyshop.

/**
 * Format an integer amount of cents as a dollar string, e.g. 1999 -> "$19.99".
 * @param {number} cents
 * @returns {string}
 */
export function formatPrice(cents) {
  const dollars = cents / 100;
  return "$" + dollars.toString();
}

/**
 * Format a quantity label, e.g. 1 -> "1 item", 3 -> "3 items".
 * @param {number} n
 * @returns {string}
 */
export function formatCount(n) {
  return n + (n === 1 ? " item" : " items");
}
