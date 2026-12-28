import test from 'node:test';
import assert from 'node:assert/strict';
import {plan, repInsights, learnings, activityCounts, topicsOf, TARGETS} from '../crm/insights.mjs';

const store = (id, o) => ({id, name: id, kind: 'store', tier: 'partner', route: 'R1', storeClass: '3 - A', r90: 0, rp90: 0, last: '', status: 'current', trend: 'steady', cadence: 2, ...o});

test('topics come from keywords in notes', () => {
  assert.deepEqual(topicsOf('Low on Drops, buyer out sick'), ['stock', 'reach']);
  assert.ok(topicsOf('Staff love Full Spec, selling well').includes('sellthrough'));
});

test('planner fills meetings, visits and calls from the book', () => {
  const stores = [
    store('REC', {status: 'recover', last: '2026-11-01', rp90: 9000, r90: 2000}),
    store('WIN', {status: 'resuscitate', last: '2026-07-01', storeClass: '1 - AAA'}),
    store('UP', {trend: 'increasing', r90: 20000, rp90: 12000, last: '2026-12-20'}),
    store('DOWN', {trend: 'declining', r90: 5000, rp90: 15000, last: '2026-12-10'}),
    ...Array.from({length: 30}, (_, i) => store('S' + i, {r90: 1000 + i, rp90: 1000, last: '2026-12-01', route: i % 2 ? 'R1' : 'R2'})),
  ];
  const p = plan({stores, weekStart: '2026-12-28', weekType: 'field', asOf: '2026-12-28'});
  assert.equal(p.targets.visit, TARGETS.visitField);
  assert.deepEqual(p.meetings.map(x => x.orgId), ['DOWN', 'UP']);
  assert.ok(p.visits.some(x => x.orgId === 'REC'));
  assert.ok(p.calls.length <= 60 && p.calls.length > 20);
  const ids = [...p.meetings, ...p.visits, ...p.calls].map(x => x.orgId);
  assert.equal(new Set(ids).size, ids.length, 'a store is suggested once');
  assert.equal(plan({stores, weekStart: '2026-12-28', weekType: 'followup', asOf: '2026-12-28'}).targets.visit, 5);
});

test('done activities this week are counted and marked', () => {
  const stores = [store('REC', {status: 'recover', last: '2026-11-01', rp90: 9000})];
  const p = plan({stores, weekStart: '2026-12-28', asOf: '2026-12-29', weekActs: [{type: 'call', done: true, orgId: 'REC', due: '2026-12-28'}]});
  assert.equal(p.done.call, 1);
  assert.equal([...p.visits, ...p.calls].find(x => x.orgId === 'REC').doneThisWeek, true);
});

test('store learnings and 30/90 counts', () => {
  const acts = [
    {type: 'visit', done: true, due: '2026-12-20', note: 'Low on Drops. Buyer loves Full Spec.'},
    {type: 'call', done: true, due: '2026-12-21', note: 'No answer, left voicemail'},
    {type: 'call', done: true, due: '2026-10-15', note: ''},
    {type: 'sample', done: false, due: '2026-12-22'},
  ];
  const c = activityCounts(acts, '2026-12-28');
  assert.deepEqual(c.call, [1, 2]); assert.deepEqual(c.visit, [1, 1]); assert.deepEqual(c.sample, [0, 0]);
  const l = learnings(acts, 5);
  assert.ok(l.learnings.find(x => x.topic === 'stock').quote.includes('Low on Drops'));
  assert.equal(l.products[0].product, 'Drops');
});

test('rep insights flag low phone reach and cold samples', () => {
  const acts = [
    ...Array.from({length: 12}, (_, i) => ({type: 'call', done: true, due: '2026-12-1' + (i % 9), outcome: 'No answer', orgId: 'A'})),
    {type: 'sample', done: true, due: '2026-12-10', orgId: 'B', orgName: 'Bee'}, {type: 'sample', done: true, due: '2026-12-11', orgId: 'C', orgName: 'Sea'},
  ];
  const r = repInsights({acts, orders: [], weekStart: '2026-12-14', asOf: '2026-12-20', team: {}});
  assert.ok(r.coaching.some(x => /not reaching enough buyers/.test(x)));
  assert.ok(r.followUps.some(x => /sample drop/.test(x.text)));
});
