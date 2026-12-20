// Stock tracking for tinyshop.

export class Inventory {
  constructor(stock = {}) {
    /** @type {Record<string, number>} */
    this.stock = { ...stock };
  }

  available(sku) {
    return this.stock[sku] ?? 0;
  }

  /**
   * Reserve qty units of sku. Returns true and lowers stock when enough units
   * are available, otherwise returns false and leaves stock unchanged.
   * qty may arrive as a string from form input, e.g. "3".
   */
  reserve(sku, qty) {
    const have = this.available(sku);
    if (qty > have) return false;
    this.stock[sku] = have - qty;
    return true;
  }
}
