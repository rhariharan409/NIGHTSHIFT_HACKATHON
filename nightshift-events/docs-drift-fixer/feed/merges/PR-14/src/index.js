// mathkit: small number and text helpers.

/** Turn text into a URL slug: lower case, words joined by single hyphens. */
export function toSlug(text) {
  return text.toLowerCase().trim().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
}

/** Round to a number of decimal digits (default 0: a whole number). */
export function round(value, digits = 0) {
  const f = 10 ** digits;
  return Math.round(value * f) / f;
}

/** Add up a list of numbers. An empty list sums to 0. */
export function sum(list) {
  return list.reduce((a, b) => a + b, 0);
}

/** Arithmetic mean of a list. An empty list has a mean of 0. */
export function mean(list) {
  if (list.length === 0) return 0;
  let total = 0;
  for (const x of list) total += x;
  return total / list.length;
}

/** Limit value to the range min..max (inclusive). */
export function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}
