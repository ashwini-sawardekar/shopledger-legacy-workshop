const test = require('node:test');
const assert = require('node:assert/strict');
const invoice = require('../lib/invoice');
const pricing = require('../lib/pricing');
const reports = require('../lib/reports');

function billedOrder(id, items, coupon = '') {
  const { subtotal, discount, tax, total } = pricing.computeTotals(items, coupon);
  return { id, status: 'completed', items, coupon, subtotal, discount, tax, total };
}

function totals({ subtotal, discount, tax, cgst, sgst, total }) {
  return { subtotal, discount, tax, cgst, sgst, total };
}

test('invoice agrees with checkout on an undiscounted 18% item', () => {
  const items = [{ hsn: '0902', price: 100, qty: 2 }];
  const expected = { subtotal: 200, discount: 0, tax: 36, cgst: 18, sgst: 18, total: 236 };

  assert.deepEqual(totals(pricing.computeTotals(items)), expected);
  assert.deepEqual(totals(invoice.computeInvoiceFigures(billedOrder(1, items))), expected);
});

test('invoice matches checkout for mixed HSN rates and a capped percentage coupon', () => {
  const items = [
    { name: 'Rice', hsn: '1006', price: 1000, qty: 2 },
    { name: 'Ghee', hsn: '0405', price: 1000, qty: 1 }
  ];
  const order = billedOrder(2, items, 'SAVE10');
  const checkout = pricing.computeTotals(items, order.coupon);
  const printed = invoice.computeInvoiceFigures(order);

  assert.deepEqual(totals(checkout), {
    subtotal: 3000, discount: 150, tax: 209, cgst: 104.5, sgst: 104.5, total: 3059
  });
  assert.deepEqual(checkout.lines.map(({ gstPercent, tax }) => [gstPercent, tax]), [[5, 95], [12, 114]]);
  assert.deepEqual(totals(printed), {
    subtotal: 3000, discount: 150, tax: 209, cgst: 104.5, sgst: 104.5, total: 3059
  });
  assert.deepEqual(printed.rows.map(({ gstPercent, lineTax }) => [gstPercent, lineTax]), [[5, 95], [12, 114]]);

  const html = invoice.render(order);
  assert.match(html, /Invoice Total<\/td><td class="r">₹3059\.00/);
  assert.doesNotMatch(html, /Accountant Reconciliation Notice/);

  const result = reports.getGstReconciliation({ orders: [order] });
  assert.equal(result.mismatchCount, 0);
  assert.equal(result.totalDelta, 0);
  assert.equal(result.rows[0].matched, true);
  assert.equal(result.rows[0].delta, 0);
});

test('invoice computes GST after a flat coupon discount', () => {
  const items = [{ gstRate: 5, price: 400, qty: 1 }];
  const order = billedOrder(3, items, 'FLAT50');

  assert.deepEqual([order.discount, order.tax, order.total], [50, 17.5, 367.5]);
  assert.deepEqual(totals(invoice.computeInvoiceFigures(order)), {
    subtotal: 400, discount: 50, tax: 17.5, cgst: 8.75, sgst: 8.75, total: 367.5
  });
});

test('invoice GST sums the rounded line taxes used by checkout', () => {
  const items = [
    { gstRate: 5, price: 0.10, qty: 1 },
    { gstRate: 5, price: 0.10, qty: 1 }
  ];
  const order = billedOrder(4, items);
  const printed = invoice.computeInvoiceFigures(order);

  assert.deepEqual([order.tax, order.total], [0.02, 0.22]);
  assert.deepEqual(printed.rows.map(({ lineTax }) => lineTax), [0.01, 0.01]);
  assert.deepEqual([printed.tax, printed.cgst, printed.sgst, printed.total], [0.02, 0.01, 0.01, 0.22]);
});

test('historical invoices show recorded GST and total without guessing line taxes', () => {
  const order = {
    id: 5, status: 'completed', coupon: '',
    items: [{ name: 'Rice', hsn: '1006', price: 100, qty: 1 }],
    subtotal: 100, discount: 0, tax: 18, total: 118
  };

  const printed = invoice.computeInvoiceFigures(order);
  assert.deepEqual(totals(printed), { subtotal: 100, discount: 0, tax: 18, cgst: 9, sgst: 9, total: 118 });
  assert.deepEqual([printed.rows[0].gstPercent, printed.rows[0].lineTax], [null, null]);
  const html = invoice.render(order);
  assert.match(html, /Invoice Total<\/td><td class="r">₹118\.00/);
  assert.match(html, /\(Total GST\)<\/td><td class="r">₹18\.00/);
  assert.match(html, /Item-level GST is unavailable for this order/);

  const result = reports.getGstReconciliation({ orders: [order] });
  assert.equal(result.mismatchCount, 0);
  assert.equal(result.totalDelta, 0);
  assert.equal(result.rows[0].delta, 0);
});

test('invoice preserves recorded GST and discount even when the recalculated total matches', () => {
  const order = {
    id: 6, status: 'completed', coupon: '',
    items: [{ name: 'Rice', hsn: '1006', price: 100, qty: 1 }],
    subtotal: 100, discount: 13, tax: 18, total: 105
  };

  const printed = invoice.computeInvoiceFigures(order);
  assert.deepEqual([printed.discount, printed.tax, printed.total], [13, 18, 105]);
  const html = invoice.render(order);
  assert.match(html, /Item-level GST is unavailable for this order/);
  assert.match(html, /<td>Discount<\/td>.*-₹13\.00/);
  const result = reports.getGstReconciliation({ orders: [order] });
  assert.equal(result.mismatchCount, 0);
  assert.equal(result.totalDelta, 0);
  assert.equal(result.rows[0].matched, true);
  assert.equal(result.rows[0].ledgerTax, 18);
  assert.equal(result.rows[0].invoiceTax, 18);
});
