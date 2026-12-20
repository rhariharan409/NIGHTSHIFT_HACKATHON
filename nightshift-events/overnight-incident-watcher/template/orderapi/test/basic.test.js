import { test } from "node:test";
import assert from "node:assert/strict";
import { handle } from "../src/server.js";

const order = { id: "o1", customer: { name: "Ana", address: { street: "1 Main St", city: "Chennai", zip: "600001" } } };

test("ship builds a label", () => {
  const r = handle({ route: "/ship", order });
  assert.equal(r.status, 200);
  assert.match(r.body.label, /1 Main St/);
});

test("price totals and averages", () => {
  const r = handle({ route: "/price", items: [{ price: 100, qty: 2 }, { price: 400, qty: 1 }] });
  assert.deepEqual(r.body, { total: 600, averageUnitPrice: 200 });
});

test("pay charges when the gateway is up", () => {
  assert.equal(handle({ route: "/pay", orderId: "o1", amount: 600 }).body.chargeId, "ch_o1");
});
