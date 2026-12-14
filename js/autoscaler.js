/*
  Coffee Shop — a simplified target-tracking scaling policy (pure logic, no DOM).

  Shared by the SQS scene (load = tickets waiting) and the ELB scene (load = orders on the
  counters). Like an Auto Scaling target-tracking policy, it keeps "load per barista" near a
  target value:
  - scale out quickly: as soon as the load needs more baristas, desired capacity jumps to what is
    needed (within max);
  - scale in cautiously: only after the load has stayed low for a while, and one barista at a time;
  - never below min nor above max.
  Real policies use CloudWatch metrics aggregated over minutes; the delays here are shortened.
*/
(function (root) {
  'use strict';

  const DEFAULTS = {
    min: 1,
    max: 3,
    target: 3,               // load per barista to aim for
    evaluateEveryMs: 2000,   // how often the policy looks at the metric
    scaleInAfterMs: 10000,   // how long the load must stay low before removing a barista
  };

  function createScaler(settings) {
    const s = Object.assign({}, DEFAULTS, settings || {});
    return { settings: s, desired: s.min, clock: 0, lowFor: 0, needed: s.min };
  }

  function clamp(value, min, max) {
    return Math.min(max, Math.max(min, value));
  }

  function needed(scaler, load) {
    const s = scaler.settings;
    return clamp(Math.ceil(load / s.target), s.min, s.max);
  }

  // Advances the policy clock; returns a decision when desired capacity changes, null otherwise.
  function evaluate(scaler, dt, load) {
    scaler.clock += dt;
    if (scaler.clock < scaler.settings.evaluateEveryMs) return null;
    scaler.clock = 0;
    const want = needed(scaler, load);
    scaler.needed = want;
    const from = scaler.desired;
    if (want > from) {
      scaler.desired = want;
      scaler.lowFor = 0;
      return { action: 'out', from, to: want, load };
    }
    if (want < from) {
      scaler.lowFor += scaler.settings.evaluateEveryMs;
      if (scaler.lowFor >= scaler.settings.scaleInAfterMs) {
        scaler.desired = from - 1;
        scaler.lowFor = 0;
        return { action: 'in', from, to: from - 1, load };
      }
      return null;
    }
    scaler.lowFor = 0;
    return null;
  }

  // Changing min, max or target applies at once, like editing the group or the policy.
  function configure(scaler, key, value) {
    const s = scaler.settings;
    if (!(key in DEFAULTS)) throw new Error('Unknown scaler setting: ' + key);
    s[key] = value;
    if (s.max < s.min) s.max = s.min;
    scaler.desired = clamp(scaler.desired, s.min, s.max);
    return s[key];
  }

  const api = { DEFAULTS, createScaler, evaluate, configure, needed };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.CoffeeShop = root.CoffeeShop || {};
  root.CoffeeShop.autoscaler = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
