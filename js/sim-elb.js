/*
  Coffee Shop — ELB + Auto Scaling simulation (pure logic, no DOM).

  Mirrors Elastic Load Balancing in front of an Auto Scaling group:
  - baristas come in different sizes (2, 3 or 4 stations, drawn at random, like a mixed fleet of
    instance types): a barista makes that many drinks at once, plus one order waiting;
  - the load balancer (the floor manager) sends each order straight to a barista; it does not
    queue. Two algorithms, the ones an Application Load Balancer offers:
      round robin — each barista in turn, whether its counter is full or not: equal numbers of
      orders, not equal load, so a small barista can turn customers away while a big one has room;
      least outstanding requests — the barista with the fewest orders in progress;
  - the group keeps "desired" baristas: new ones go through a warm-up before receiving orders;
    removed ones stop receiving orders and finish their counter first (draining);
  - health checks: a sick barista keeps receiving orders until it fails enough checks, then the
    load balancer stops sending and the group replaces it; the orders on its counter are not lost:
    they go to the manager's board, to be re-sent (the customers just wait a little longer);
  - a target-tracking policy (autoscaler.js) sets desired from the demand: orders per minute per
    barista, turned-away customers included, like ALBRequestCountPerTarget; or a manual setting
    does when Auto Scaling is off.
  Customers arriving when their barista's counter is full are turned away (no room at the
  register, a timeout on the app). Orders that fail repeatedly (out of oat milk) or whose barista
  is set aside go to the manager's board: an SQS queue the application writes to.
  Nothing here calls AWS.
*/
(function (root) {
  'use strict';

  const AS = (typeof module !== 'undefined' && module.exports && typeof require === 'function')
    ? require('./autoscaler.js')
    : root.CoffeeShop.autoscaler;

  const DRINKS = [
    { key: 'latte', oat: false }, { key: 'cappuccino', oat: false }, { key: 'espresso', oat: false },
    { key: 'mocha', oat: false }, { key: 'oatLatte', oat: true }, { key: 'oatCappuccino', oat: true },
  ];
  const PRODUCERS = ['register1', 'register2', 'mobileApp'];
  const ALGORITHMS = ['roundRobin', 'leastOutstanding'];
  const LIMITS = { producers: [0, 3], min: [1, 4], max: [2, 10], target: [6, 18], manual: [1, 10], maxAttempts: [1, 5], transientRate: [0, 0.5] };

  const DEFAULTS = {
    autoScaling: true,
    algorithm: 'roundRobin', // the default of an Application Load Balancer
    min: 2,
    max: 8,
    target: 15,              // orders per barista per minute (an average barista makes about 20)
    metricWindowMs: 6000,    // the demand is measured over this window (a minute in real life)
    manual: 2,               // baristas when Auto Scaling is off
    rushHour: false,
    producers: 1,            // registers open; the rush hour opens them all
    normalEveryMs: 2600,     // time between two orders, per open register
    rushEveryMs: 1400,
    brewMs: 9000,            // one drink at one station
    sizes: [2, 3, 4],        // stations per barista, drawn at random for each new barista
    waitingPlaces: 1,        // orders that can wait at a counter on top of the stations
    warmupMs: 6000,          // a new barista arrives and puts on an apron
    healthCheckEveryMs: 2000,
    unhealthyThreshold: 2,   // failed checks before the load balancer gives up on a barista
    evaluateEveryMs: 2000,
    scaleInAfterMs: 10000,
    transientRate: 0,
    oatOutOfStock: false,
    maxAttempts: 2,
    oatShare: 0.25,
    historyEveryMs: 1000,
    historySize: 120,
  };

  function clamp(value, [min, max]) {
    return Math.min(max, Math.max(min, value));
  }

  function emit(sim, type, data) {
    const seq = sim.events.length ? sim.events[sim.events.length - 1].seq + 1 : 1;
    sim.events.push(Object.assign({ type, at: sim.now, seq }, data));
    if (sim.events.length > 300) sim.events.splice(0, sim.events.length - 300);
  }

  function newBarista(sim, state, size) {
    const sizes = sim.settings.sizes;
    const b = {
      id: sim.nextBaristaId++, state, warmLeft: state === 'launching' ? sim.settings.warmupMs : 0,
      size: size || sizes[Math.floor(sim.rng() * sizes.length) % sizes.length],
      sick: false, healthy: true, failedChecks: 0, hcClock: 0,
      counter: [],   // every order at this barista, being made or waiting, in arrival order
      brewing: [],   // { orderId, elapsed, duration }, at most `size`
    };
    sim.baristas.push(b);
    return b;
  }

  function counterLimit(sim, b) {
    return b.size + sim.settings.waitingPlaces;
  }

  // Orders per minute a barista can make.
  function throughput(sim, b) {
    return (b.size * 60000) / sim.settings.brewMs;
  }

  // initialSizes (optional, for tests and set-ups): the sizes of the starting team.
  function createSim(settings, rng) {
    const s = Object.assign({}, DEFAULTS, settings || {});
    const sim = {
      now: 0, nextOrderId: 1, nextBaristaId: 1, orders: {}, baristas: [], board: [],
      served: 0, refused: 0, refusedWithRoom: 0, arrived: 0, recentOrders: [], producersBeforeRush: s.producers,
      events: [], settings: s, rng: rng || Math.random,
      producerClock: PRODUCERS.map((_, i) => 400 + i * 500), rrIndex: 0,
      scaler: AS.createScaler({ min: s.min, max: s.max, target: s.target, evaluateEveryMs: s.evaluateEveryMs, scaleInAfterMs: s.scaleInAfterMs }),
      history: [], historyClock: 0, refusedAtLastSample: 0, arrivedAtLastSample: 0,
    };
    const start = s.initialSizes ? s.initialSizes.length : (s.autoScaling ? s.min : s.manual);
    for (let i = 0; i < start; i++) newBarista(sim, 'inService', s.initialSizes && s.initialSizes[i]);
    if (s.initialSizes) {
      if (s.autoScaling) sim.scaler.desired = clamp(start, [s.min, s.max]);
      else s.manual = start;
    }
    return sim;
  }

  // ------------------------------------------------------------------ the load balancer

  function routable(sim) {
    return sim.baristas.filter((b) => b.state === 'inService' && b.healthy);
  }

  function pick(sim, pool) {
    if (sim.settings.algorithm === 'leastOutstanding') {
      // The fewest orders in progress, among the counters that still have room. (A real load
      // balancer doesn't know a target's capacity; a saturated target, slower, piles up requests
      // in progress and so receives fewer new ones. A full counter stands for that here.)
      const open = pool.filter((b) => b.counter.length < counterLimit(sim, b));
      let best = open[0] || pool[0];
      for (const b of open) if (b.counter.length < best.counter.length) best = b;
      return best;
    }
    // Round robin: the next one in turn, full or not.
    const b = pool[sim.rrIndex % pool.length];
    sim.rrIndex = (sim.rrIndex + 1) % pool.length;
    return b;
  }

  function route(sim, order) {
    const pool = routable(sim);
    const b = pool.length ? pick(sim, pool) : null;
    if (b && b.counter.length < counterLimit(sim, b)) {
      b.counter.push(order.id);
      order.barista = b.id;
      order.status = 'counter';
      emit(sim, 'routed', { id: order.id, barista: b.id, source: order.source });
      return true;
    }
    const room = pool.some((x) => x.counter.length < counterLimit(sim, x));
    delete sim.orders[order.id];
    sim.refused += 1;
    if (room) sim.refusedWithRoom += 1;
    emit(sim, 'refused', { id: order.id, source: order.source, barista: b ? b.id : null, withRoom: room, noTarget: !pool.length });
    return false;
  }

  function newOrder(sim, source) {
    const oat = sim.rng() < sim.settings.oatShare;
    const pool = DRINKS.filter((d) => d.oat === oat);
    const drink = pool[Math.floor(sim.rng() * pool.length) % pool.length];
    const order = { id: sim.nextOrderId++, drink: drink.key, oat, source, attempts: 0, status: 'new', barista: null, reason: null };
    sim.orders[order.id] = order;
    sim.arrived += 1;
    sim.recentOrders.push(sim.now);
    emit(sim, 'ordered', { id: order.id, source });
    route(sim, order);
    return order.id;
  }

  // ------------------------------------------------------------------ baristas

  function removeFromCounter(b, id) {
    const i = b.counter.indexOf(id);
    if (i >= 0) b.counter.splice(i, 1);
  }

  function finish(sim, b, slot) {
    const s = sim.settings;
    const order = sim.orders[slot.orderId];
    b.brewing.splice(b.brewing.indexOf(slot), 1);
    const permanent = order.oat && s.oatOutOfStock;
    const transient = !permanent && sim.rng() < s.transientRate;
    if (!permanent && !transient) {
      removeFromCounter(b, order.id);
      delete sim.orders[order.id];
      sim.served += 1;
      emit(sim, 'served', { id: order.id, barista: b.id });
      return;
    }
    const reason = permanent ? 'outOfStock' : 'spilled';
    if (order.attempts >= s.maxAttempts) {
      // The application gives up and writes the order to the "orders to review" queue.
      removeFromCounter(b, order.id);
      order.status = 'board';
      order.reason = reason;
      order.barista = null;
      sim.board.push(order.id);
      emit(sim, 'toBoard', { id: order.id, barista: b.id, reason, attempts: order.attempts });
    } else {
      order.status = 'counter';   // made again at the next free station
      emit(sim, 'retry', { id: order.id, barista: b.id, reason, attempt: order.attempts });
    }
  }

  function work(sim, b, dt) {
    if (b.sick) return;
    // Fill the free stations with the orders waiting, oldest first.
    for (const id of b.counter) {
      if (b.brewing.length >= b.size) break;
      const order = sim.orders[id];
      if (order.status !== 'counter') continue;
      order.attempts += 1;
      order.status = 'brewing';
      b.brewing.push({ orderId: id, elapsed: 0, duration: sim.settings.brewMs * (0.75 + 0.5 * sim.rng()) });
    }
    for (const slot of b.brewing.slice()) {
      slot.elapsed += dt;
      if (slot.elapsed >= slot.duration) finish(sim, b, slot);
    }
  }

  function terminate(sim, b, why) {
    // The customers are already seated: their orders wait on the board instead of being lost.
    for (const id of b.counter) {
      const order = sim.orders[id];
      if (!order) continue;
      order.status = 'board';
      order.reason = 'sick';
      order.barista = null;
      sim.board.push(id);
      emit(sim, 'toBoard', { id, barista: b.id, reason: 'sick', attempts: order.attempts });
    }
    b.counter = [];
    b.brewing = [];
    b.state = 'terminated';
    emit(sim, 'terminated', { barista: b.id, why });
  }

  function healthCheck(sim, b, dt) {
    b.hcClock += dt;
    if (b.hcClock < sim.settings.healthCheckEveryMs) return;
    b.hcClock = 0;
    if (!b.sick) { b.failedChecks = 0; return; }
    b.failedChecks += 1;
    emit(sim, 'checkFailed', { barista: b.id, count: b.failedChecks });
    if (b.healthy && b.failedChecks >= sim.settings.unhealthyThreshold) {
      b.healthy = false;
      emit(sim, 'unhealthy', { barista: b.id });
    }
  }

  // ------------------------------------------------------------------ the Auto Scaling group

  function active(sim) {
    return sim.baristas.filter((b) => b.state === 'launching' || b.state === 'inService');
  }

  function desired(sim) {
    return sim.settings.autoScaling ? sim.scaler.desired : sim.settings.manual;
  }

  function reconcile(sim) {
    // An unhealthy barista is replaced, whatever the scaling policy says.
    for (const b of sim.baristas) {
      if (b.state !== 'terminated' && !b.healthy) terminate(sim, b, 'unhealthy');
    }
    const want = desired(sim);
    let current = active(sim);
    while (current.length < want) {
      const b = newBarista(sim, 'launching');
      emit(sim, 'launching', { barista: b.id, size: b.size });
      current = active(sim);
    }
    while (current.length > want) {
      // Cancel a launch first; otherwise drain the in-service barista with the least work.
      const launching = current.filter((b) => b.state === 'launching');
      let chosen;
      if (launching.length) {
        chosen = launching[launching.length - 1];
        chosen.state = 'terminated';
        emit(sim, 'terminated', { barista: chosen.id, why: 'cancelled' });
      } else {
        chosen = current.slice().sort((a, b) => a.counter.length - b.counter.length || b.id - a.id)[0];
        chosen.state = 'draining';
        emit(sim, 'draining', { barista: chosen.id });
      }
      current = active(sim);
    }
    sim.baristas = sim.baristas.filter((b) => b.state !== 'terminated');
  }

  // Orders per minute over the metric window: what the customers ask for, served or not.
  function demand(sim) {
    const s = sim.settings;
    while (sim.recentOrders.length && sim.recentOrders[0] <= sim.now - s.metricWindowMs) sim.recentOrders.shift();
    return Math.round((sim.recentOrders.length * 60000) / s.metricWindowMs);
  }

  function inFlight(sim) {
    return sim.baristas.reduce((n, b) => n + (b.state === 'terminated' ? 0 : b.counter.length), 0);
  }

  // ------------------------------------------------------------------ the clock

  function step(sim, dt) {
    const s = sim.settings;
    sim.now += dt;

    const every = s.rushHour ? s.rushEveryMs : s.normalEveryMs;
    for (let i = 0; i < PRODUCERS.length; i++) {
      if (i >= s.producers) continue;
      sim.producerClock[i] -= dt;
      if (sim.producerClock[i] <= 0) {
        newOrder(sim, PRODUCERS[i]);
        sim.producerClock[i] += every * (0.8 + 0.4 * sim.rng());
      }
    }

    for (const b of sim.baristas) {
      if (b.state === 'launching') {
        b.warmLeft -= dt;
        if (b.warmLeft <= 0) {
          b.state = 'inService';
          emit(sim, 'inService', { barista: b.id, size: b.size });
        }
        continue;
      }
      if (b.state === 'inService' || b.state === 'draining') {
        healthCheck(sim, b, dt);
        work(sim, b, dt);
        if (b.state === 'draining' && !b.counter.length) {
          b.state = 'terminated';
          emit(sim, 'terminated', { barista: b.id, why: 'scaleIn' });
        }
      }
    }

    if (s.autoScaling) {
      const decision = AS.evaluate(sim.scaler, dt, demand(sim));
      if (decision) emit(sim, decision.action === 'out' ? 'scaleOut' : 'scaleIn', decision);
    }
    reconcile(sim);

    sim.historyClock += dt;
    if (sim.historyClock >= s.historyEveryMs) {
      sim.historyClock = 0;
      const c = counts(sim);
      sim.history.push({ t: sim.now, demand: c.demand, capacity: c.capacity, desired: c.desired * s.target,
        refused: sim.refused - sim.refusedAtLastSample, arrived: sim.arrived - sim.arrivedAtLastSample });
      sim.refusedAtLastSample = sim.refused;
      sim.arrivedAtLastSample = sim.arrived;
      if (sim.history.length > s.historySize) sim.history.shift();
    }
  }

  // ------------------------------------------------------------------ controls

  function set(sim, key, value) {
    const s = sim.settings;
    if (key in LIMITS) {
      s[key] = clamp(Number(value), LIMITS[key]);
      if (key === 'min' && s.max < s.min) s.max = s.min;
      if (key === 'max' && s.min > s.max) s.min = s.max;
      if (key === 'min' || key === 'max' || key === 'target') {
        AS.configure(sim.scaler, 'min', s.min);
        AS.configure(sim.scaler, 'max', s.max);
        AS.configure(sim.scaler, 'target', s.target);
      }
    } else if (key === 'algorithm') {
      if (!ALGORITHMS.includes(value)) throw new Error('Unknown algorithm: ' + value);
      s.algorithm = value;
      emit(sim, 'algorithm', { algorithm: value });
    } else if (key === 'autoScaling') {
      s.autoScaling = Boolean(value);
      // Switching modes keeps the current team: the new mode starts from what is there.
      const n = active(sim).length;
      if (s.autoScaling) sim.scaler.desired = clamp(n, [s.min, s.max]);
      else s.manual = clamp(n, LIMITS.manual);
      emit(sim, s.autoScaling ? 'autoOn' : 'autoOff', {});
    } else if (key === 'rushHour') {
      const on = Boolean(value);
      if (on === s.rushHour) return on;
      s.rushHour = on;
      // The rush hour opens every register; back to calm restores the registers open before.
      if (on) { sim.producersBeforeRush = s.producers; s.producers = PRODUCERS.length; }
      else s.producers = sim.producersBeforeRush;
      emit(sim, on ? 'rushOn' : 'rushOff', {});
    } else if (key === 'oatOutOfStock') {
      s.oatOutOfStock = Boolean(value);
      emit(sim, s.oatOutOfStock ? 'outOfStock' : 'delivery', {});
    } else {
      throw new Error('Unknown setting: ' + key);
    }
    return s[key];
  }

  function sick(sim, baristaId) {
    const pool = sim.baristas.filter((b) => b.state === 'inService' && !b.sick);
    const b = baristaId !== undefined ? pool.find((x) => x.id === baristaId) : pool[Math.floor(sim.rng() * pool.length)];
    if (!b) return null;
    b.sick = true;
    emit(sim, 'sick', { barista: b.id });
    return b.id;
  }

  function delivery(sim) {
    sim.settings.oatOutOfStock = false;
    emit(sim, 'delivery', {});
  }

  // The manager re-sends the orders through the load balancer.
  function redrive(sim) {
    const ids = sim.board.splice(0);
    let routed = 0;
    for (const id of ids) {
      const order = sim.orders[id];
      order.attempts = 0;
      order.reason = null;
      if (route(sim, order)) routed += 1;
    }
    emit(sim, 'redrive', { count: ids.length, routed, stillOutOfStock: sim.settings.oatOutOfStock });
    return ids.length;
  }

  function counts(sim) {
    let inService = 0, launching = 0, draining = 0, capacity = 0;
    for (const b of sim.baristas) {
      if (b.state === 'inService') { inService++; capacity += throughput(sim, b); }
      else if (b.state === 'launching') launching++;
      else if (b.state === 'draining') draining++;
    }
    // Share of customers turned away over the last 30 seconds of history, and since the start.
    const recent = sim.history.slice(-30);
    const recentArrived = recent.reduce((n, h) => n + h.arrived, 0);
    const recentRefused = recent.reduce((n, h) => n + h.refused, 0);
    return { inFlight: inFlight(sim), inService, launching, draining, desired: desired(sim), demand: demand(sim),
      capacity: Math.round(capacity), served: sim.served, refused: sim.refused, refusedWithRoom: sim.refusedWithRoom,
      arrived: sim.arrived, board: sim.board.length,
      refusedRate: sim.arrived ? sim.refused / sim.arrived : 0,
      recentRefusedRate: recentArrived ? recentRefused / recentArrived : 0 };
  }

  const api = { DRINKS, PRODUCERS, ALGORITHMS, LIMITS, DEFAULTS, createSim, step, set, sick, delivery, redrive, counts, counterLimit, throughput };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.CoffeeShop = root.CoffeeShop || {};
  root.CoffeeShop.elb = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
