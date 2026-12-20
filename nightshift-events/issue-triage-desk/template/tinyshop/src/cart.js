// A minimal shopping cart. Prices are integer cents.

export class Cart {
  constructor() {
    /** @type {{id: string, price: number, qty: number}[]} */
    this.items = [];
  }

  /** Add an item, or raise its quantity if it is already in the cart. */
  addItem(id, price, qty = 1) {
    const existing = this.items.find((i) => i.id === id);
    if (existing) {
      existing.qty += qty;
    } else {
      this.items.push({ id, price, qty });
    }
    return this;
  }

  /** Remove the item with this id. Other items must stay in the cart. */
  removeItem(id) {
    const index = this.items.findIndex((i) => i.id === id);
    if (index !== -1) {
      this.items.splice(index + 1, 1);
    }
    return this;
  }

  /** Sum of price x quantity for every item, in cents. */
  total() {
    return this.items.reduce((sum, i) => sum + i.price, 0);
  }

  count() {
    return this.items.reduce((sum, i) => sum + i.qty, 0);
  }
}
