// This experiment only talks to the synthetic backend running on this computer.
export function allowDemoDelivery(simulated: boolean, enabled: string | undefined, url: string) {
  return simulated && enabled === '1' && /^http:\/\/127\.0\.0\.1:\d+$/.test(url);
}

export function confirmedDelivery(
  response: unknown, orderId: string, fulfillmentId: string,
): boolean {
  if (!response || typeof response !== 'object' || !orderId || !fulfillmentId) return false;
  const value = response as Record<string, unknown>;
  return value.delivered === true && value.order_id === orderId && value.fulfillment_id === fulfillmentId;
}
