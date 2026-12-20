// Request router for orderapi. Each handler returns { status, body } and
// throws on unexpected failures; the caller logs those as errors.
import { shippingLabel } from "./shipping.js";
import { averageUnitPrice, orderTotal } from "./pricing.js";
import { charge } from "./payments.js";

export function handle(req) {
  switch (req.route) {
    case "/ship": {
      const label = shippingLabel(req.order);
      return label === null ? { status: 409, body: { error: "address required" } } : { status: 200, body: { label } };
    }
    case "/price": {
      const avg = averageUnitPrice(req.items);
      if (!Number.isFinite(avg)) throw new Error(`average unit price is not a number: ${avg}`);
      return { status: 200, body: { total: orderTotal(req.items), averageUnitPrice: avg } };
    }
    case "/pay":
      return { status: 200, body: charge(req) };
    default:
      return { status: 404, body: { error: "no such route" } };
  }
}
