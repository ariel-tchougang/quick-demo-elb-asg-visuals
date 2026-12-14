'use strict';
// Run from coffee-shop/:  node --test tests/
const test = require('node:test');
const assert = require('node:assert/strict');
const AS = require('../js/autoscaler.js');
const elb = require('../js/sim-elb.js');

function scripted(...values) {
  let i = 0;
  return () => values[Math.min(i++, values.length - 1)];
}

// A small seeded generator, for the tests that need realistic randomness yet repeatable runs.
function seeded(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function runFor(sim, ms) {
  for (let t = 0; t < ms; t += 100) elb.step(sim, 100);
}

// No customers unless a test adds them; every barista has 3 stations unless a test says otherwise.
function quietSim(settings, rng) {
  return elb.createSim(Object.assign({ producers: 0, brewMs: 1000, sizes: [3] }, settings), rng || scripted(0.5));
}

function order(sim, oat) {
  const rng = sim.rng;
  sim.rng = scripted(oat ? 0.0 : 0.99, 0.0);
  // newOrder is internal: an order arrives exactly like a register would send it.
  sim.settings.producers = 1;
  sim.producerClock[0] = 0;
  elb.step(sim, 0);
  sim.settings.producers = 0;
  sim.rng = rng;
  return sim.nextOrderId - 1;
}

// ------------------------------------------------------------------ autoscaler

test('autoscaler: scales out at once to what the load needs, within max', () => {
  const sc = AS.createScaler({ min: 1, max: 4, target: 2, evaluateEveryMs: 1000 });
  assert.equal(AS.evaluate(sc, 500, 7), null, 'not time to evaluate yet');
  const d = AS.evaluate(sc, 500, 7);
  assert.deepEqual([d.action, d.from, d.to], ['out', 1, 4]);
  assert.equal(AS.evaluate(sc, 1000, 100), null, 'already at max');
});

test('autoscaler: scales in one at a time, only after the load stayed low', () => {
  const sc = AS.createScaler({ min: 1, max: 5, target: 2, evaluateEveryMs: 1000, scaleInAfterMs: 3000 });
  AS.evaluate(sc, 1000, 10);
  assert.equal(sc.desired, 5);
  assert.equal(AS.evaluate(sc, 1000, 0), null);
  assert.equal(AS.evaluate(sc, 1000, 0), null);
  assert.equal(AS.evaluate(sc, 1000, 0).to, 4);
  AS.evaluate(sc, 1000, 8);              // load is back: the low-load timer restarts
  assert.equal(AS.evaluate(sc, 1000, 0), null);
  assert.equal(sc.desired, 4);
});

test('autoscaler: never below min, and limits apply at once', () => {
  const sc = AS.createScaler({ min: 2, max: 6, target: 2, evaluateEveryMs: 1000, scaleInAfterMs: 1000 });
  for (let i = 0; i < 10; i++) AS.evaluate(sc, 1000, 0);
  assert.equal(sc.desired, 2);
  AS.evaluate(sc, 1000, 12);
  assert.equal(sc.desired, 6);
  AS.configure(sc, 'max', 3);
  assert.equal(sc.desired, 3);
  assert.throws(() => AS.configure(sc, 'colour', 1), /Unknown scaler setting/);
});

// ------------------------------------------------------------------ baristas

test('starts with min baristas, each drawn from the sizes 2, 3 or 4', () => {
  const sim = elb.createSim({ min: 4, producers: 0 }, seeded(7));
  assert.equal(elb.counts(sim).inService, 4);
  assert.ok(sim.baristas.every((b) => [2, 3, 4].includes(b.size)));
});

test('a barista makes as many drinks at once as it has stations, plus one waiting place', () => {
  const sim = quietSim({ autoScaling: false, initialSizes: [3] });
  for (let i = 0; i < 4; i++) order(sim);
  elb.step(sim, 100);
  assert.equal(sim.baristas[0].brewing.length, 3, 'three stations, three drinks at once');
  assert.equal(elb.counts(sim).refused, 0, 'the fourth one waits');
  order(sim);
  assert.equal(elb.counts(sim).refused, 1, 'the counter is full');
  runFor(sim, 1000);
  assert.equal(sim.served, 3, 'the three drinks are ready together');
});

test('capacity counts stations: a team of 2 and 4 stations makes 40 orders a minute', () => {
  const sim = quietSim({ autoScaling: false, initialSizes: [2, 4], brewMs: 9000 });
  assert.equal(elb.counts(sim).capacity, 40);
});

// ------------------------------------------------------------------ the two algorithms

test('round robin: each barista in turn', () => {
  const sim = quietSim({ min: 2 });
  const ids = [order(sim), order(sim), order(sim), order(sim)];
  assert.deepEqual(ids.map((id) => sim.orders[id].barista), [1, 2, 1, 2]);
});

test('round robin is naive: a small barista turns customers away while a big one has room', () => {
  const sim = quietSim({ autoScaling: false, initialSizes: [2, 4] });   // counters of 3 and 5
  for (let i = 0; i < 6; i++) order(sim);
  assert.equal(sim.refused, 0);
  order(sim);                                                          // B1's turn, B1 is full
  assert.equal(sim.refused, 1);
  assert.equal(sim.refusedWithRoom, 1, 'B2 still had room');
});

test('least outstanding requests: no customer turned away while a counter has room', () => {
  const sim = quietSim({ autoScaling: false, initialSizes: [2, 4], algorithm: 'leastOutstanding' });
  for (let i = 0; i < 8; i++) order(sim);
  assert.equal(sim.refused, 0, '3 + 5 places, all used');
  assert.deepEqual(sim.baristas.map((b) => b.counter.length), [3, 5]);
  order(sim);
  assert.equal(sim.refused, 1);
  assert.equal(sim.refusedWithRoom, 0, 'every counter was full');
});

test('mixed fleet at rush hour: round robin turns customers away despite spare capacity, least outstanding does not', () => {
  const run = (algorithm, seed) => {
    const sim = elb.createSim({ algorithm }, seeded(seed));
    runFor(sim, 20000);
    elb.set(sim, 'rushHour', true);
    runFor(sim, 20000);                    // the team has caught up
    const before = sim.refusedWithRoom;
    runFor(sim, 40000);
    return sim.refusedWithRoom - before;
  };
  const seeds = [1, 2, 3, 4, 5];
  const rr = seeds.reduce((n, s) => n + run('roundRobin', s), 0);
  const lor = seeds.reduce((n, s) => n + run('leastOutstanding', s), 0);
  assert.ok(rr > 5, `round robin: ${rr} customers turned away while another barista had room`);
  assert.equal(lor, 0);
});

test('switching algorithm is validated', () => {
  const sim = quietSim();
  assert.equal(elb.set(sim, 'algorithm', 'leastOutstanding'), 'leastOutstanding');
  assert.throws(() => elb.set(sim, 'algorithm', 'random'), /Unknown algorithm/);
});

// ------------------------------------------------------------------ Auto Scaling

test('rush hour opens every register and makes the team grow, after a warm-up', () => {
  const sim = elb.createSim({ min: 2, max: 8, warmupMs: 4000 }, scripted(0.5));
  runFor(sim, 10000);
  assert.equal(elb.counts(sim).desired, 2, 'calm: the minimum is enough');
  elb.set(sim, 'rushHour', true);
  runFor(sim, 6000);
  const sources = new Set(sim.events.filter((e) => e.type === 'ordered' && e.at > 10000).map((e) => e.source));
  assert.deepEqual([...sources].sort(), ['mobileApp', 'register1', 'register2']);
  assert.ok(sim.events.some((e) => e.type === 'scaleOut'), 'the policy scaled out');
  assert.ok(sim.events.some((e) => e.type === 'launching'), 'new baristas are on their way');
  runFor(sim, 20000);
  assert.ok(elb.counts(sim).inService > 2, `team grew to ${elb.counts(sim).inService}`);
});

test('the policy follows the demand, turned-away customers included: one jump to what is needed', () => {
  const sim = elb.createSim({ min: 2, max: 8, target: 15, algorithm: 'leastOutstanding' }, scripted(0.5));
  runFor(sim, 20000);
  elb.set(sim, 'rushHour', true);
  runFor(sim, 8000);
  const outs = sim.events.filter((e) => e.type === 'scaleOut');
  assert.ok(outs.length >= 1 && outs.length <= 3, outs.length + ' scale-out decisions');
  assert.equal(elb.counts(sim).desired, 8, 'demand of ~130 orders/min needs more than 8 baristas at 15/min: max');
  runFor(sim, 30000);
  const before = sim.refused;
  runFor(sim, 30000);
  assert.equal(sim.refused, before, 'once the team is there, nobody is turned away');
  assert.equal(elb.counts(sim).recentRefusedRate, 0);
});

test('a new barista receives nothing during the warm-up', () => {
  const sim = quietSim({ min: 1, max: 3, warmupMs: 5000, autoScaling: false, manual: 1 });
  elb.set(sim, 'manual', 2);
  elb.step(sim, 100);
  assert.equal(elb.counts(sim).launching, 1);
  order(sim); order(sim); order(sim);
  assert.ok(Object.values(sim.orders).every((o) => o.barista === 1), 'only the barista in service');
  runFor(sim, 5000);
  assert.equal(elb.counts(sim).inService, 2);
});

test('rush hour off: the team shrinks one barista at a time, each finishing its counter', () => {
  const sim = elb.createSim({ min: 2, max: 8, warmupMs: 2000, scaleInAfterMs: 6000 }, scripted(0.5));
  elb.set(sim, 'rushHour', true);
  runFor(sim, 30000);
  const peak = elb.counts(sim).desired;
  assert.ok(peak > 2);
  elb.set(sim, 'rushHour', false);
  runFor(sim, 14000);                    // the 6-second demand window empties, then calm
  const ins = sim.events.filter((e) => e.type === 'scaleIn');
  assert.ok(ins.length >= 1, 'the team started to shrink');
  assert.ok(ins.every((e) => e.to === e.from - 1), 'one barista at a time');
  assert.ok(elb.counts(sim).desired < peak);
  assert.equal(sim.board.length, 0, 'draining never sets an order aside');
  runFor(sim, 120000);
  assert.equal(elb.counts(sim).desired, 2, 'back to the minimum, never below');
});

test('Auto Scaling off: the team stays as set, and customers are turned away', () => {
  const sim = elb.createSim({ autoScaling: false, manual: 2 }, scripted(0.5));
  elb.set(sim, 'rushHour', true);
  runFor(sim, 30000);
  assert.equal(elb.counts(sim).inService, 2);
  assert.ok(sim.refused > 5, `${sim.refused} refused`);
});

test('switching Auto Scaling on starts from the current team', () => {
  const sim = quietSim({ autoScaling: false, manual: 4, min: 2, max: 8 });
  elb.set(sim, 'autoScaling', true);
  assert.equal(elb.counts(sim).desired, 4);
});

// ------------------------------------------------------------------ health checks

test('a sick barista keeps receiving orders until the checks fail, then is replaced; its orders wait on the board', () => {
  const sim = quietSim({ min: 2, max: 2, healthCheckEveryMs: 1000, unhealthyThreshold: 2, warmupMs: 3000 });
  assert.equal(elb.sick(sim, 1), 1);
  order(sim); order(sim);                                  // round robin still sends one to B1
  assert.ok(Object.values(sim.orders).some((o) => o.barista === 1));
  runFor(sim, 2100);
  assert.ok(sim.events.some((e) => e.type === 'unhealthy' && e.barista === 1));
  const moved = sim.events.filter((e) => e.type === 'toBoard' && e.reason === 'sick');
  assert.ok(moved.length >= 1, 'what was on its counter goes to the board');
  assert.deepEqual(sim.board, moved.map((e) => e.id), 'nothing is lost');
  assert.ok(!sim.baristas.some((b) => b.id === 1), 'B1 is gone');
  assert.ok(sim.baristas.some((b) => b.id === 3 && b.state === 'launching'), 'B3 replaces it');
  runFor(sim, 3000);
  assert.equal(elb.counts(sim).inService, 2);
  const served = sim.served;
  elb.redrive(sim);
  runFor(sim, 5000);
  assert.equal(sim.board.length, 0, 'the manager re-sends them');
  assert.equal(sim.served, served + moved.length);
});

test('replacement happens with Auto Scaling off too', () => {
  const sim = quietSim({ autoScaling: false, manual: 2, healthCheckEveryMs: 500, unhealthyThreshold: 2 });
  elb.sick(sim);
  runFor(sim, 1200);
  assert.ok(sim.events.some((e) => e.type === 'launching'));
});

// ------------------------------------------------------------------ the board and the registers

test('out of oat milk: to the board after maxAttempts; redrive goes back through the load balancer', () => {
  const sim = quietSim({ autoScaling: false, initialSizes: [3], oatOutOfStock: true, maxAttempts: 2 });
  order(sim, true);
  order(sim, false);
  runFor(sim, 6000);
  assert.equal(sim.board.length, 1);
  assert.equal(sim.served, 1);
  elb.redrive(sim);
  runFor(sim, 4000);
  assert.equal(sim.board.length, 1, 'without the delivery, back on the board');
  elb.delivery(sim);
  elb.redrive(sim);
  runFor(sim, 3000);
  assert.equal(sim.board.length, 0);
  assert.equal(sim.served, 2);
});

test('registers can be opened by hand; rush hour opens them all, then restores', () => {
  const sim = quietSim();
  assert.equal(elb.set(sim, 'producers', 2), 2);
  elb.set(sim, 'rushHour', true);
  assert.equal(sim.settings.producers, 3);
  elb.set(sim, 'rushHour', false);
  assert.equal(sim.settings.producers, 2);
  assert.equal(elb.set(sim, 'producers', 9), 3);
});

test('settings are clamped and validated; history is sampled', () => {
  const sim = quietSim();
  assert.equal(elb.set(sim, 'max', 99), 10);
  assert.equal(elb.set(sim, 'min', 9), 4);
  assert.equal(elb.set(sim, 'target', 0), 6);
  assert.throws(() => elb.set(sim, 'colour', 1), /Unknown setting/);
  runFor(sim, 3000);
  assert.equal(sim.history.length, 3);
  assert.deepEqual(Object.keys(sim.history[0]).sort(), ['arrived', 'capacity', 'demand', 'desired', 'refused', 't']);
});
