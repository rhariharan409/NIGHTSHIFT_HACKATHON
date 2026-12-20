import { test } from "node:test";
import assert from "node:assert/strict";
import { formatPrice, formatCount } from "../src/format.js";
import { applyFixed } from "../src/discount.js";
import { Cart } from "../src/cart.js";
import { Inventory } from "../src/inventory.js";

test("formatPrice formats whole cents", () => {
  assert.equal(formatPrice(1999), "$19.99");
});

test("formatCount pluralises", () => {
  assert.equal(formatCount(1), "1 item");
  assert.equal(formatCount(2), "2 items");
});

test("applyFixed never goes negative", () => {
  assert.equal(applyFixed(500, 800), 0);
});

test("cart adds and counts", () => {
  const c = new Cart().addItem("a", 100).addItem("a", 100, 2);
  assert.equal(c.count(), 3);
});

test("inventory reserves numeric quantities", () => {
  const inv = new Inventory({ x: 5 });
  assert.equal(inv.reserve("x", 2), true);
  assert.equal(inv.available("x"), 3);
});
