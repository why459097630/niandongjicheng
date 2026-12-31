const { test } = require("node:test");
const assert = require("node:assert/strict");
const { isFinalPaidReview } = require("../lib/payments/renewalPresentation.ts");
const base={id:"a",store_id:"store",order_kind:"renew_cloud",status:"manual_review_required",paid_at:"2026-12-31T00:00:00Z",stripe_payment_intent_id:"capture"};
test("only final confirmed paid failures permit admin intervention",()=>{
  assert.equal(isFinalPaidReview(base),true);
  for (const o of [{paid_at:null},{stripe_payment_intent_id:null},{status:"processed"},{status:"processing"},{status:"failed",compensation_status:"pending_retry"},{refund_started_at:"now"},{provider_refund_id:"refund"},{status:"refunded"},{payment_reversed_at:"now"}]) assert.equal(isFinalPaidReview({...base,...o}),false);
});