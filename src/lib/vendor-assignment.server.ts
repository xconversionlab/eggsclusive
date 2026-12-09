import type { Sql } from "./db";
import { evaluateDeliveryEligibility, type RequestedQuantities } from "./delivery-eligibility.server";

export async function assignOrderAutomatically(
  sql: Sql,
  params: {
    latitude: number;
    longitude: number;
    quantities: Partial<RequestedQuantities>;
    now?: Date;
  },
) {
  return evaluateDeliveryEligibility(sql, {
    latitude: params.latitude,
    longitude: params.longitude,
    quantities: params.quantities,
    requireInventory: true,
    now: params.now,
  });
}
