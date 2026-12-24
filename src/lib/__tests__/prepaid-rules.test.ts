import { test } from "node:test";
import assert from "node:assert/strict";
import { dairyOrderError, isFullyPaidLink } from "../order-rules.ts";
test("milk/curd alone need ₹999; egg or water allows add-ons", () => {
  assert.ok(dairyOrderError(0,0,99899));
  assert.equal(dairyOrderError(0,0,99900),null);
  assert.equal(dairyOrderError(10,0,4500),null);
  assert.equal(dairyOrderError(0,1,4100),null);
  assert.equal(dairyOrderError(0,1,0),null);
});
test("only fully paid matching INR Razorpay links confirm an order", () => {
  const order={id:"EG-TEST",total_paise:99900};
  const link={reference_id:"EG-TEST",currency:"INR",amount:99900,amount_paid:99900,status:"paid"};
  assert.equal(isFullyPaidLink(link,order),true);
  for(const change of [{status:"created"},{amount_paid:999},{amount:100},{currency:"USD"},{reference_id:"other"}]) assert.equal(isFullyPaidLink({...link,...change},order),false);
});
