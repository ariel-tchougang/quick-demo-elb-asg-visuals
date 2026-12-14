/* Coffee Shop — ELB + Auto Scaling scene: registers, the floor manager, the team that scales. */
(function (root) {
  'use strict';

  const C = root.CoffeeShop;
  const E = C.elb;
  const U = C.ui;
  const el = U.el;
  const setText = U.setText;
  const t = (key, vars) => C.i18n.t(key, vars);

  const TICK_MS = 100;
  const LOG_LINES = 5;
  const SPEEDS = [0.5, 1, 2, 3];
  const MAX_FLYERS = 24;
  const PRODUCER_ICONS = { register1: '🧾', register2: '🧾', mobileApp: '📱' };
  const BARISTA_ICONS = ['👩‍🍳', '👨‍🍳'];

  // Attract mode (?auto=1): calm, rush hour, back to calm, a sick barista, then again.
  // Round robin until 40 s, then least outstanding requests; a new team starts in round robin.
  const AUTO = [
    { at: 12000, run: (sim) => E.set(sim, 'rushHour', true) },
    { at: 40000, run: (sim) => E.set(sim, 'algorithm', 'leastOutstanding') },
    { at: 60000, run: (sim) => E.set(sim, 'rushHour', false) },
    { at: 95000, run: (sim) => E.sick(sim) },
    { at: 140000, run: () => 'restart' },
  ];

  const state = { sim: null, speed: 1, paused: false, lastSeq: 0, log: [], auto: false, autoStep: 0 };
  let dom = null;
  let flip = null;
  let timer = null;
  let host = null;
  let flyers = 0;

  function fresh() {
    state.sim = E.createSim();
    state.lastSeq = 0;
    state.log = [];
    state.autoStep = 0;
  }

  // ------------------------------------------------------------------ building

  function heading(textKey, tagKey) {
    return el('h3', { class: 'col-title' }, [t(textKey), ' ', el('span', { class: 'aws-tag' }, t(tagKey))]);
  }

  function buildRegisters() {
    dom.producers = {};
    dom.producerState = {};
    const cards = E.PRODUCERS.map((id) => {
      dom.producerState[id] = el('span', { class: 'open-state' });
      dom.producers[id] = el('div', { class: 'card producer' }, [
        el('span', { class: 'big-icon', 'aria-hidden': 'true' }, PRODUCER_ICONS[id]),
        el('span', { class: 'name' }, [t(id), el('br'), dom.producerState[id]]),
      ]);
      return dom.producers[id];
    });
    dom.refusedRate = el('strong');
    dom.refusedTotal = el('small');
    dom.refusedBox = el('div', { class: 'refused-box' }, [
      el('div', { class: 'refused-head' }, [el('span', { 'aria-hidden': 'true' }, '😞⌛ '), t('refusedTitle')]),
      el('small', {}, t('refusedHint')),
      dom.refusedRate,
      el('small', {}, t('refusedRecent')),
      dom.refusedTotal,
      dom.refusedWithRoom = el('small', { class: 'with-room' }),
    ]);
    return el('div', { class: 'col producers' }, [heading('colProducers', 'tagTraffic')].concat(cards, [dom.refusedBox]));
  }

  function buildElb() {
    dom.healthy = el('div');
    dom.demand = el('div', { class: 'elb-demand' });
    dom.elbNode = el('div', { class: 'elb-node' }, [
      el('span', { class: 'elb-icon', 'aria-hidden': 'true' }, '🤵'),
      el('strong', {}, t('colElb')),
      el('span', { class: 'aws-tag' }, t('tagElb')),
      dom.healthy,
      dom.demand,
      dom.algoNote = el('div', { class: 'elb-note algo-note' }),
      el('div', { class: 'elb-note' }, t('elbNoQueue')),
    ]);
    return el('div', { class: 'col elb-col' }, [dom.elbNode]);
  }

  function buildGroup() {
    dom.groupLine = el('div', { class: 'group-line' });
    dom.grid = el('div', { class: 'barista-grid' });
    dom.cards = new Map();
    return el('div', { class: 'col group-col' }, [heading('colGroup', 'tagGroup'), dom.groupLine, dom.grid]);
  }

  function buildChart() {
    dom.canvas = el('canvas', { class: 'chart', height: '130', 'aria-label': t('chartTitle'), role: 'img' });
    const key = (cls, text) => el('span', { class: 'key ' + cls }, text);
    return el('div', { class: 'card chart-card' }, [
      el('h3', { class: 'col-title' }, t('chartTitle')),
      dom.canvas,
      el('div', { class: 'chart-keys' }, [key('k-load', t('chartLoad')), key('k-capacity', t('chartCapacity')),
        key('k-desired', t('chartDesired')), key('k-refused', t('chartRefused'))]),
    ]);
  }

  function buildBoard() {
    dom.pins = el('div', { class: 'pins' });
    dom.boardEmpty = el('div', { class: 'board-empty' }, t('boardEmpty'));
    dom.stock = el('div', { class: 'stock' });
    dom.delivery = el('button', { class: 'btn', type: 'button', onclick: () => { E.delivery(state.sim); render(); } }, t('delivery'));
    dom.redrive = el('button', { class: 'btn primary', type: 'button', onclick: () => { E.redrive(state.sim); render(); } }, t('redriveElb'));
    return el('div', { class: 'board' }, [
      el('h3', { class: 'col-title' }, ['📌 ', t('boardTitle'), ' ', el('span', { class: 'aws-tag' }, t('boardTagElb'))]),
      el('div', { class: 'cork' }, [dom.pins, dom.boardEmpty]),
      el('div', { class: 'manager' }, [el('span', { class: 'who' }, ['👩‍💼 ', t('manager')]), dom.stock, dom.delivery, dom.redrive]),
    ]);
  }

  function stepper(labelKey, key) {
    const [min, max] = E.LIMITS[key];
    const value = el('output', { class: 'val' });
    const change = (d) => { E.set(state.sim, key, state.sim.settings[key] + d); render(); };
    const minus = el('button', { class: 'btn sq', type: 'button', 'aria-label': t(labelKey) + ' −', onclick: () => change(-1) }, '−');
    const plus = el('button', { class: 'btn sq', type: 'button', 'aria-label': t(labelKey) + ' +', onclick: () => change(1) }, '+');
    const box = el('div', { class: 'ctl' }, [el('span', { class: 'lbl' }, t(labelKey)), el('div', { class: 'stepper' }, [minus, value, plus])]);
    dom.refresh.push(() => {
      const v = state.sim.settings[key];
      setText(value, String(v));
      minus.disabled = v <= min;
      plus.disabled = v >= max;
    });
    return box;
  }

  function buildControls() {
    const s = () => state.sim.settings;
    const rush = el('button', { class: 'btn rush', type: 'button', onclick: () => { E.set(state.sim, 'rushHour', !s().rushHour); render(); } });
    const auto = el('button', { class: 'btn toggle', type: 'button', onclick: () => { E.set(state.sim, 'autoScaling', !s().autoScaling); render(); } });
    const autoBox = el('div', { class: 'ctl-group' }, [stepper('ctlMin', 'min'), stepper('ctlMax', 'max'), stepper('ctlTarget', 'target')]);
    const manualBox = stepper('ctlTeam', 'manual');
    const sick = el('button', { class: 'btn', type: 'button', onclick: () => { E.sick(state.sim); render(); } }, t('ctlSick'));

    const spillLabel = el('span', { class: 'lbl' });
    const spill = el('input', { type: 'range', min: '0', max: '50', step: '5', 'aria-label': t('ctlSpills') });
    spill.addEventListener('input', () => { E.set(state.sim, 'transientRate', Number(spill.value) / 100); render(); });
    const oat = el('button', { class: 'btn toggle', type: 'button', onclick: () => { E.set(state.sim, 'oatOutOfStock', !s().oatOutOfStock); render(); } }, t('ctlOat'));

    const algos = E.ALGORITHMS.map((a) => el('button', { class: 'btn seg', type: 'button', onclick: () => { E.set(state.sim, 'algorithm', a); render(); } },
      t(a === 'roundRobin' ? 'algoRR' : 'algoLOR')));
    const speeds = SPEEDS.map((v) => el('button', { class: 'btn seg', type: 'button', onclick: () => { state.speed = v; render(); } }, (v === 0.5 ? '½' : v) + '×'));
    const pause = el('button', { class: 'btn toggle', type: 'button', onclick: () => { state.paused = !state.paused; render(); } });

    dom.refresh.push(() => {
      setText(rush, t(s().rushHour ? 'ctlRushOff' : 'ctlRushOn'));
      rush.classList.toggle('primary', !s().rushHour);
      setText(auto, t(s().autoScaling ? 'autoOnLabel' : 'autoOffLabel'));
      auto.setAttribute('aria-pressed', String(s().autoScaling));
      autoBox.hidden = !s().autoScaling;
      manualBox.hidden = s().autoScaling;
      sick.disabled = !state.sim.baristas.some((b) => b.state === 'inService' && !b.sick);
      const pct = Math.round(s().transientRate * 100);
      setText(spillLabel, t('ctlSpills') + ' · ' + pct + ' %');
      if (document.activeElement !== spill) spill.value = String(pct);
      oat.setAttribute('aria-pressed', String(s().oatOutOfStock));
      speeds.forEach((b, i) => b.setAttribute('aria-pressed', String(SPEEDS[i] === state.speed)));
      algos.forEach((b, i) => b.setAttribute('aria-pressed', String(E.ALGORITHMS[i] === s().algorithm)));
      setText(pause, t(state.paused ? 'ctlResume' : 'ctlPause'));
      pause.setAttribute('aria-pressed', String(state.paused));
    });

    return el('div', { class: 'controls' }, [
      stepper('ctlProducers', 'producers'), rush,
      el('div', { class: 'ctl' }, [el('span', { class: 'lbl' }, t('ctlAlgo')), el('div', { class: 'segmented' }, algos)]),
      auto, autoBox, manualBox, sick,
      el('div', { class: 'ctl ctl-range' }, [spillLabel, spill]),
      oat, stepper('ctlAttempts', 'maxAttempts'),
      el('div', { class: 'ctl' }, [el('span', { class: 'lbl' }, t('ctlSpeed')), el('div', { class: 'segmented' }, speeds)]),
      pause,
      el('button', { class: 'btn ghost', type: 'button', onclick: reset }, t('ctlReset')),
    ]);
  }

  function buildCounters() {
    dom.counters = {};
    const items = [['served', 'cServed'], ['refused', 'cRefused'], ['refusedWithRoom', 'cRefusedWithRoom'], ['inFlight', 'cInFlight'],
      ['inService', 'cTeam'], ['board', 'cBoard']].map(([key, label]) => {
      dom.counters[key] = el('strong');
      return el('div', { class: 'counter c-' + key }, [dom.counters[key], el('span', {}, t(label))]);
    });
    return el('div', { class: 'counters' }, items);
  }

  function build(container) {
    dom = { refresh: [] };
    dom.overlay = el('div', { class: 'overlay', 'aria-hidden': 'true' });
    flip = U.createFlip(dom.overlay);
    dom.log = el('ol', { class: 'log', 'aria-live': 'polite' });
    dom.stage = el('div', { class: 'stage elb-stage' }, [buildRegisters(), buildElb(), buildGroup(), dom.overlay]);
    container.replaceChildren(el('section', { class: 'scene elb' }, [
      el('h2', {}, t('elbTitle')),
      dom.stage,
      el('div', { class: 'elb-bottom' }, [buildChart(), buildBoard()]),
      buildControls(),
      el('div', { class: 'footer-row' }, [buildCounters(), dom.log]),
      el('p', { class: 'lesson' }, t('lessonElb')),
    ]));
  }

  // ------------------------------------------------------------------ barista cards

  function baristaCard(b) {
    let card = dom.cards.get(b.id);
    if (!card) {
      card = {
        icon: el('span', { class: 'big-icon', 'aria-hidden': 'true' }),
        name: el('strong'),
        status: el('div', { class: 'status' }),
        fill: el('span'),
        size: el('span', { class: 'size' }),
        slots: [],
        slotBox: el('div', { class: 'slots' }),
      };
      card.root = flip.add('b' + b.id, el('div', { class: 'card bcard' }, [
        el('div', { class: 'who' }, [card.icon, card.name, card.size]),
        card.status,
        card.slotBox,
        el('div', { class: 'bar' }, card.fill),
      ]));
      dom.cards.set(b.id, card);
    }
    const s = state.sim.settings;
    card.root.className = 'card bcard st-' + b.state + (b.sick ? ' sick' : '');
    setText(card.icon, b.state === 'launching' ? '🚶' : b.sick ? '🤒' : b.state === 'draining' ? '👋' : BARISTA_ICONS[b.id % 2]);
    setText(card.name, 'B' + b.id);
    setText(card.size, t('stations', { n: b.size }));
    const places = E.counterLimit(state.sim, b);
    while (card.slots.length < places) { const slot = el('span', { class: 'slot' }); card.slots.push(slot); card.slotBox.appendChild(slot); }
    let status;
    let progress = 0;
    if (b.state === 'launching') {
      status = t('stLaunching');
      progress = 1 - b.warmLeft / s.warmupMs;
    } else if (b.sick) {
      status = t('stSick', { n: b.failedChecks, max: s.unhealthyThreshold });
    } else if (b.state === 'draining') {
      status = t('stDraining');
    } else if (b.brewing.length) {
      status = t('makingN', { n: b.brewing.length, w: b.counter.length - b.brewing.length });
    } else {
      status = t('idle');
    }
    // The bar: warm-up while arriving, then how busy the stations are.
    if (b.state !== 'launching') progress = b.brewing.length / b.size;
    setText(card.status, status);
    card.fill.style.width = Math.min(100, Math.max(0, progress * 100)) + '%';
    const brewingById = new Map(b.brewing.map((x) => [x.orderId, x]));
    card.slots.forEach((slot, i) => {
      const id = b.counter[i];
      const order = id !== undefined ? state.sim.orders[id] : null;
      const brew = order ? brewingById.get(id) : null;
      slot.className = 'slot' + (order ? ' full' : '') + (brew ? ' brewing' : '') + (order && order.oat ? ' oat' : '') + (i >= b.size ? ' waiting-place' : '');
      slot.style.setProperty('--p', brew ? Math.round(Math.min(1, brew.elapsed / brew.duration) * 100) + '%' : '0%');
      setText(slot, order ? (brew ? '☕' : '🧾') : '');
      slot.title = order ? '#' + order.id + ' ' + t('drinks.' + order.drink) : '';
    });
    return card.root;
  }

  function ticketNode(id) {
    const order = state.sim.orders[id];
    let n = flip.get('o' + id);
    if (!n) n = flip.add('o' + id, el('div', { class: 'ticket pinned' }, [el('span', { class: 'tid' }), el('span', { class: 'drink' }), el('span', { class: 'meta' })]));
    n.classList.toggle('oat', order.oat);
    setText(n.children[0], '#' + order.id);
    setText(n.children[1], t('drinks.' + order.drink));
    const why = { outOfStock: '🚫 ' + t('reasonOutOfStock'), sick: '🤒 ' + t('reasonSick'), spilled: '💧 ' + t('reasonSpilled') }[order.reason];
    setText(n.children[2], order.reason === 'sick' ? why : why + ' · ×' + order.attempts);
    return n;
  }

  // ------------------------------------------------------------------ chart

  function css(name) {
    return getComputedStyle(document.documentElement).getPropertyValue(name).trim() || '#888';
  }

  function drawChart() {
    const canvas = dom.canvas;
    const sim = state.sim;
    const ratio = root.devicePixelRatio || 1;
    const w = canvas.clientWidth || 300;
    const h = 130;
    if (canvas.width !== Math.round(w * ratio)) { canvas.width = Math.round(w * ratio); canvas.height = Math.round(h * ratio); }
    const g = canvas.getContext('2d');
    g.setTransform(ratio, 0, 0, ratio, 0, 0);
    g.clearRect(0, 0, w, h);
    const data = sim.history;
    const n = sim.settings.historySize;
    const top = Math.max(30, ...data.map((d) => Math.max(d.demand, d.capacity, d.desired))) * 1.15;
    const x = (i) => (i + n - data.length) * (w / (n - 1));
    const y = (v) => h - 14 - (v / top) * (h - 22);

    g.strokeStyle = css('--line');
    g.lineWidth = 1;
    g.beginPath(); g.moveTo(0, h - 14); g.lineTo(w, h - 14); g.stroke();
    if (data.length < 2) return;

    // Capacity: a filled step area.
    g.fillStyle = css('--ok') + '33';
    g.beginPath(); g.moveTo(x(0), y(0));
    data.forEach((d, i) => { g.lineTo(x(i), y(d.capacity)); if (i + 1 < data.length) g.lineTo(x(i + 1), y(d.capacity)); });
    g.lineTo(x(data.length - 1), y(0)); g.closePath(); g.fill();

    // Desired capacity: dashed.
    g.setLineDash([5, 4]);
    g.strokeStyle = css('--ok');
    g.lineWidth = 1.5;
    g.beginPath();
    data.forEach((d, i) => (i ? g.lineTo(x(i), y(d.desired)) : g.moveTo(x(i), y(d.desired))));
    g.stroke();
    g.setLineDash([]);

    // Load.
    g.strokeStyle = css('--accent');
    g.lineWidth = 2.5;
    g.beginPath();
    data.forEach((d, i) => (i ? g.lineTo(x(i), y(d.demand)) : g.moveTo(x(i), y(d.demand))));
    g.stroke();

    // Customers turned away: red bars along the bottom.
    g.fillStyle = css('--bad');
    data.forEach((d, i) => { if (d.refused) g.fillRect(x(i) - 2, h - 12, 4, Math.min(12, 3 + d.refused * 3)); });
  }

  // ------------------------------------------------------------------ events and flights

  function addLog(text) {
    state.log.unshift(text);
    if (state.log.length > LOG_LINES) state.log.length = LOG_LINES;
  }

  function edge(node, side) {
    const r = node.getBoundingClientRect();
    const f = dom.overlay.getBoundingClientRect();
    const x = side === 'left' ? r.left : side === 'right' ? r.right : r.left + r.width / 2;
    return { x: x - f.left, y: r.top - f.top + r.height / 2 };
  }

  function chip(text, cls) {
    return el('div', { class: 'order-chip ' + (cls || '') }, text);
  }

  function flyOrder(e, refused) {
    if (U.reducedMotion() || flyers >= MAX_FLYERS || state.speed > 2) return;
    const from = dom.producers[e.source];
    if (!from) return;
    const stage = dom;
    flyers++;
    U.fly(dom.overlay, chip('🧾'), edge(from, 'right'), edge(dom.elbNode, 'left'), { duration: 380 }).then(() => {
      if (dom !== stage) { flyers--; return null; }
      if (refused) {
        const face = e.source === 'mobileApp' ? '⌛' : '😞';
        return U.fly(dom.overlay, chip(face, 'sad'), edge(dom.elbNode, 'left'), edge(dom.refusedBox, 'right'), { duration: 700, fade: true });
      }
      const card = dom.cards.get(e.barista);
      if (!card || !card.root.isConnected) return null;
      return U.fly(dom.overlay, chip('🧾'), edge(dom.elbNode, 'right'), edge(card.root, 'left'), { duration: 420 });
    }).then(() => { if (dom === stage) flyers--; });
  }

  function onEvent(e, refusedBatch) {
    const s = state.sim.settings;
    switch (e.type) {
      case 'ordered': U.pulse(dom.producers[e.source]); break;
      case 'routed': flyOrder(e, false); break;
      case 'refused': flyOrder(e, true); break;
      case 'toBoard':
        if (e.reason === 'sick') addLog(t('logToBoardSick', { id: e.id, b: e.barista }));
        else addLog(t('logToBoard', { id: e.id, n: e.attempts, reason: t(e.reason === 'outOfStock' ? 'reasonOutOfStock' : 'reasonSpilled') }));
        break;
      case 'scaleOut': addLog(t('logScaleOut', { from: e.from, to: e.to, load: e.load, target: s.target })); break;
      case 'scaleIn': addLog(t('logScaleIn', { from: e.from, to: e.to })); break;
      case 'launching': addLog(t('logLaunching', { b: e.barista, n: e.size })); break;
      case 'algorithm': addLog(t('logAlgo', { a: t(e.algorithm === 'roundRobin' ? 'algoRR' : 'algoLOR') })); break;
      case 'inService': addLog(t('logInService', { b: e.barista })); break;
      case 'draining': addLog(t('logDraining', { b: e.barista })); break;
      case 'terminated': if (e.why !== 'unhealthy') addLog(t('logLeft', { b: e.barista })); break;
      case 'sick': addLog(t('logSick', { b: e.barista })); break;
      case 'checkFailed': addLog(t('logCheckFailed', { b: e.barista, n: e.count, max: s.unhealthyThreshold })); break;
      case 'unhealthy': addLog(t('logUnhealthy', { b: e.barista })); break;
      case 'rushOn': addLog(t('logRushOn')); break;
      case 'rushOff': addLog(t('logRushOff')); break;
      case 'autoOn': addLog(t('logAutoOn')); break;
      case 'autoOff': addLog(t('logAutoOff')); break;
      case 'delivery': addLog(t('logDelivery')); break;
      case 'outOfStock': addLog(t('logOutOfStock')); break;
      case 'redrive': addLog(t('logRedriveElb', { n: e.count }) + (e.stillOutOfStock ? ' — ' + t('logOutOfStock') : '')); break;
      default: break;
    }
    if (refusedBatch && e.type === 'refused' && e === refusedBatch.last) addLog(t('logRefused', { n: refusedBatch.count }));
  }

  function drain() {
    const news = state.sim.events.filter((e) => e.seq > state.lastSeq);
    if (!news.length) return;
    state.lastSeq = news[news.length - 1].seq;
    const refused = news.filter((e) => e.type === 'refused');
    const batch = refused.length ? { count: refused.length, last: refused[refused.length - 1] } : null;
    news.forEach((e) => onEvent(e, batch));
  }

  // ------------------------------------------------------------------ rendering

  function render() {
    if (!dom) return;
    const sim = state.sim;
    const s = sim.settings;
    drain();

    flip.run(() => {
      // Baristas who left, and orders no longer on the board.
      for (const [id, card] of dom.cards) {
        if (!sim.baristas.some((b) => b.id === id)) {
          flip.leave('b' + id, [{ opacity: 1, transform: 'none' }, { opacity: 0, transform: 'translateX(40px) scale(.85)' }]);
          dom.cards.delete(id);
          card.root.dataset.gone = '1';
        }
      }
      flip.keys().filter((k) => k[0] === 'o').forEach((k) => {
        if (!sim.board.includes(Number(k.slice(1)))) flip.leave(k);
      });
      U.syncChildren(dom.grid, sim.baristas.map(baristaCard));
      U.syncChildren(dom.pins, sim.board.slice(0, 8).map(ticketNode));
    });

    const c = E.counts(sim);
    E.PRODUCERS.forEach((id, i) => {
      dom.producers[id].classList.toggle('off', i >= s.producers);
      setText(dom.producerState[id], t(i < s.producers ? 'registerOpen' : 'registerClosed'));
    });
    setText(dom.refusedRate, Math.round(c.recentRefusedRate * 100) + ' %');
    dom.refusedBox.classList.toggle('calm', c.recentRefusedRate === 0);
    setText(dom.refusedTotal, t('refusedTotal', { n: c.refused, m: c.arrived, p: Math.round(c.refusedRate * 100) }));
    setText(dom.demand, t('elbDemand', { n: c.demand }));
    setText(dom.algoNote, t(s.algorithm === 'roundRobin' ? 'elbAlgoRR' : 'elbAlgoLOR'));
    setText(dom.refusedWithRoom, c.refusedWithRoom ? t('refusedWithRoom', { n: c.refusedWithRoom }) : '');
    setText(dom.healthy, t('elbHealthy', { n: sim.baristas.filter((b) => b.state === 'inService' && b.healthy).length }));
    setText(dom.groupLine, s.autoScaling
      ? t('groupAuto', { s: c.inService, l: c.launching, d: c.desired, min: s.min, max: s.max })
      : t('groupManual', { d: c.desired }));

    dom.boardEmpty.hidden = c.board > 0;
    setText(dom.stock, t('oatStock', { state: t(s.oatOutOfStock ? 'stockOut' : 'stockIn') }));
    dom.stock.classList.toggle('out', s.oatOutOfStock);
    dom.delivery.disabled = !s.oatOutOfStock;
    dom.redrive.disabled = c.board === 0;

    Object.keys(dom.counters).forEach((key) => setText(dom.counters[key], String(c[key])));
    dom.refresh.forEach((fn) => fn());
    U.syncChildren(dom.log, state.log.map((line, i) => {
      const li = dom.log.children[i] || el('li');
      setText(li, line);
      return li;
    }));
    drawChart();
  }

  // ------------------------------------------------------------------ loop

  function tick() {
    if (state.paused) return;
    const sim = state.sim;
    if (state.auto) {
      while (state.autoStep < AUTO.length && sim.now >= AUTO[state.autoStep].at) {
        if (AUTO[state.autoStep++].run(sim) === 'restart') { reset(); return; }
      }
    }
    let left = TICK_MS * state.speed;
    while (left > 0) {
      const dt = Math.min(TICK_MS, left);
      E.step(sim, dt);
      left -= dt;
    }
    render();
  }

  function reset() {
    fresh();
    if (host) { build(host); render(); }
  }

  function mount(container, options) {
    host = container;
    const opts = options || {};
    state.auto = Boolean(opts.auto);
    state.paused = false;
    if (!state.sim || opts.auto) fresh();
    if (opts.auto) state.speed = 2;
    build(container);
    render();
    timer = setInterval(tick, TICK_MS);
  }

  function unmount() {
    clearInterval(timer);
    timer = null;
    dom = null;
    host = null;
    flyers = 0;
    if (flip) flip.clear();
  }

  // Called by app.js when the theme changes: the chart reads its colours from the CSS.
  function themeChanged() { if (dom && dom.canvas) drawChart(); }

  C.elbView = { mount, unmount, themeChanged };
})(typeof globalThis !== 'undefined' ? globalThis : this);
