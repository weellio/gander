'use strict';
const test = require('node:test');
const assert = require('node:assert');
const ps = require('../bridge/planshare.js');

const M = 60e3;
const R = 1800000;   // resetsAt, fixed for one window

test('needs two samples five minutes apart', () => {
  const s = ps.create();
  ps.feed(s, { t: 0, pct: 10, resetsAt: R, spend: 100 });
  assert.equal(ps.report(s), null);
  assert.equal(ps.feed(s, { t: 2 * M, pct: 12, resetsAt: R, spend: 101 }), false, 'too soon: not kept');
  assert.equal(ps.report(s), null);
});

test('without a learned rate, a rise with local spend counts as here; one without counts as elsewhere', () => {
  const s = ps.create();
  ps.feed(s, { t: 0, pct: 10, resetsAt: R, spend: 100 });
  ps.feed(s, { t: 5 * M, pct: 14, resetsAt: R, spend: 102 });   // this machine spent: here
  ps.feed(s, { t: 10 * M, pct: 20, resetsAt: R, spend: 102 });  // nothing spent here: elsewhere
  const r = ps.report(s);
  assert.equal(r.pct, 20);
  assert.equal(r.startPct, 10);
  assert.equal(r.herePct, 4);
  assert.equal(r.elsewherePct, 6);
  assert.equal(r.learned, false);
});

test('a learned rate splits a step where both moved', () => {
  const s = ps.create();
  let t = 0, pct = 0, spend = 0;
  ps.feed(s, { t, pct, resetsAt: R, spend });
  for (let i = 0; i < 4; i++) { t += 5 * M; pct += 2; spend += 1; ps.feed(s, { t, pct, resetsAt: R, spend }); }   // $0.50 a point
  assert.equal(ps.rate(s), 0.5);
  t += 5 * M; pct += 6; spend += 1; ps.feed(s, { t, pct, resetsAt: R, spend });   // $1 explains 2 points; 4 came from elsewhere
  const r = ps.report(s);
  assert.equal(r.herePct, 10);
  assert.equal(r.elsewherePct, 4);
  assert.equal(r.learned, true);
  assert.equal(r.usdPerPct, 0.5);
});

test('a new window starts when the reset time moves or the percent drops', () => {
  const s = ps.create();
  ps.feed(s, { t: 0, pct: 80, resetsAt: R, spend: 10 });
  ps.feed(s, { t: 5 * M, pct: 90, resetsAt: R, spend: 11 });
  ps.feed(s, { t: 10 * M, pct: 2, resetsAt: R + 5 * 3600e3, spend: 11 });
  assert.equal(s.samples.length, 1);
  assert.equal(ps.report(s), null);
});

test('junk is ignored', () => {
  const s = ps.create();
  assert.equal(ps.feed(s, { t: 0, pct: null, spend: 1 }), false);
  assert.equal(ps.feed(s, null), false);
});
