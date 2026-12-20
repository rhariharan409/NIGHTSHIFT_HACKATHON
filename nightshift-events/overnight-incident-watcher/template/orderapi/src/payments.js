// Payments go through an external gateway. The simulator marks requests made
// while the gateway is down with gatewayDown: true.

export class GatewayTimeout extends Error {
  constructor(ms) {
    super(`payment gateway timed out after ${ms} ms`);
    this.name = "GatewayTimeout";
  }
}

export function charge(request) {
  if (request.gatewayDown) throw new GatewayTimeout(3000);
  return { chargeId: `ch_${request.orderId}`, amount: request.amount };
}
