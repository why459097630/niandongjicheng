const { test } = require("node:test");
const assert = require("node:assert/strict");
const { renewalPresentation, summarizeRenewals } = require("../lib/payments/renewalPresentation.ts");

const s="store_000001", paid="2026-12-27T06:00:00Z";
const order=(id,overrides={})=>({id,store_id:s,order_kind:"renew_cloud",status:"processed",renew_id:"30d",paid_at:paid,stripe_payment_intent_id:"capture-"+id,amount_total:4900,currency:"usd",...overrides});
const receipt=(id,overrides={})=>({order_id:id,store_id:s,renew_id:"30d",applied_at:paid,reversed_at:null,...overrides});
test("only final confirmed paid renewal without cloud receipt is a true renewal failure",()=>{
  assert.equal(renewalPresentation(order("a",{status:"manual_review_required",paid_at:null,stripe_payment_intent_id:null}),null,true),"unpaid");
  assert.equal(renewalPresentation(order("a",{status:"failed",compensation_status:"pending_retry"}),null,true),"processing");
  assert.equal(renewalPresentation(order("a",{status:"manual_review_required"}),null,true),"failed");
  assert.equal(renewalPresentation(order("a",{status:"manual_review_required"}),null,false),"unknown");
  assert.equal(renewalPresentation(order("a",{status:"manual_review_required"}),receipt("a"),true),"applied");
  assert.equal(renewalPresentation(order("a",{status:"manual_review_required",renewal_applied_at:paid}),null,true),"unknown");
  assert.equal(renewalPresentation(order("a",{status:"refunded"}),null,true),"refunded");
  assert.equal(renewalPresentation(order("a"),receipt("a",{reversed_at:paid}),true),"refunded");
  assert.equal(renewalPresentation(order("a",{status:"manual_review_required",unpaid_closed_at:paid}),null,true),"failed");
});
test("last renewal and totals use actual active receipts, not latest updated order",()=>{
  const orders=[order("old"),order("new",{renew_id:"90d",amount_total:13900}),order("refund",{status:"refunded"}),order("unpaid",{status:"manual_review_required",paid_at:null,stripe_payment_intent_id:null,updated_at:"2026-12-31T00:00:00Z"}),order("pending",{status:"paid"}),order("foreign",{store_id:"other"})];
  const receipts=[receipt("old"),receipt("new",{renew_id:"90d",applied_at:"2026-12-28T00:00:00Z"}),receipt("refund",{reversed_at:paid}),receipt("foreign")];
  const summary=summarizeRenewals(orders,receipts,true).get(s);
  assert.deepEqual(summary.lastRenewal,{appliedAt:"2026-12-28T00:00:00Z",days:90});
  assert.equal(summary.renewalFailed,false);
  assert.deepEqual(summary.effectiveOrders.map(x=>x.id).sort(),["new","old"]);
  assert.deepEqual(summarizeRenewals([order("a",{status:"manual_review_required"})],[],true).get(s),{lastRenewal:null,renewalFailed:true,effectiveOrders:[]});
});
