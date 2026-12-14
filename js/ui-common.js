/* Coffee Shop — DOM helpers shared by both scenes. */
(function (root) {
  'use strict';

  function reducedMotion() {
    return Boolean(root.matchMedia && root.matchMedia('(prefers-reduced-motion: reduce)').matches);
  }

  function append(node, children) {
    if (children === undefined || children === null) return;
    (Array.isArray(children) ? children : [children]).forEach((c) => {
      if (c === undefined || c === null || c === false) return;
      node.appendChild(typeof c === 'string' || typeof c === 'number' ? document.createTextNode(String(c)) : c);
    });
  }

  function el(tag, attrs, children) {
    const node = document.createElement(tag);
    Object.entries(attrs || {}).forEach(([key, value]) => {
      if (value === undefined || value === null || value === false) return;
      if (key === 'class') node.className = value;
      else if (key.startsWith('on') && typeof value === 'function') node.addEventListener(key.slice(2), value);
      else node.setAttribute(key, value === true ? '' : value);
    });
    append(node, children);
    return node;
  }

  function setText(node, text) {
    if (node.textContent !== text) node.textContent = text;
  }

  // Puts exactly `list` in `parent`, in that order, moving only what has to move.
  function syncChildren(parent, list) {
    list.forEach((node, i) => {
      if (parent.children[i] !== node) parent.insertBefore(node, parent.children[i] || null);
    });
    while (parent.children.length > list.length) parent.children[list.length].remove();
  }

  function pulse(node) {
    if (!node || reducedMotion()) return;
    node.animate([{ transform: 'scale(1)' }, { transform: 'scale(1.05)' }, { transform: 'scale(1)' }], { duration: 380 });
  }

  /*
    Keyed elements that move between containers (a ticket going from the queue to the board).
    run(place) measures every keyed element, lets `place` change the DOM, then animates each
    element from where it was to where it now is (FLIP). Elements that leave are moved to
    `overlay` at the same spot and faded out there, so their neighbours can close the gap.
  */
  function createFlip(overlay) {
    const nodes = new Map();

    function run(place, originFor) {
      const animate = !reducedMotion();
      const before = new Map();
      if (animate) nodes.forEach((n, k) => { if (n.isConnected) before.set(k, n.getBoundingClientRect()); });
      place();
      if (!animate) return;
      nodes.forEach((n, k) => {
        if (n._flip) { n._flip.cancel(); n._flip = null; }
        if (!n.isConnected) return;
        const last = n.getBoundingClientRect();
        let first = before.get(k);
        if (!first && originFor) {
          const origin = originFor(k);
          if (origin && origin.isConnected) first = origin.getBoundingClientRect();
        }
        if (!first) {
          n._flip = n.animate([{ opacity: 0, transform: 'scale(.6)' }, { opacity: 1, transform: 'none' }], { duration: 280, easing: 'ease-out' });
          return;
        }
        const dx = first.left - last.left;
        const dy = first.top - last.top;
        if (Math.abs(dx) < 1 && Math.abs(dy) < 1) return;
        n._flip = n.animate([{ transform: `translate(${dx}px, ${dy}px)` }, { transform: 'none' }], { duration: 480, easing: 'cubic-bezier(.2,.7,.2,1)' });
      });
    }

    function leave(key, frames) {
      const n = nodes.get(key);
      if (!n) return;
      nodes.delete(key);
      if (!n.isConnected || !overlay || reducedMotion()) { n.remove(); return; }
      const r = n.getBoundingClientRect();
      const o = overlay.getBoundingClientRect();
      if (n._flip) { n._flip.cancel(); n._flip = null; }
      n.style.position = 'absolute';
      n.style.left = (r.left - o.left) + 'px';
      n.style.top = (r.top - o.top) + 'px';
      n.style.width = r.width + 'px';
      n.style.height = r.height + 'px';
      n.style.margin = '0';
      overlay.appendChild(n);
      const a = n.animate(frames || [{ opacity: 1 }, { opacity: 0, transform: 'scale(.6)' }], { duration: 650, easing: 'ease-in', fill: 'forwards' });
      a.onfinish = () => n.remove();
    }

    return {
      run,
      leave,
      add: (key, node) => { nodes.set(key, node); return node; },
      get: (key) => nodes.get(key),
      keys: () => Array.from(nodes.keys()),
      clear: () => nodes.clear(),
    };
  }

  // A floating element travelling from one point to another inside `overlay` (stage coordinates).
  function fly(overlay, node, from, to, options) {
    const o = Object.assign({ duration: 800, delay: 0, fade: false }, options);
    node.classList.add('flyer');
    overlay.appendChild(node);
    const w = node.offsetWidth;
    const h = node.offsetHeight;
    const a = `translate(${from.x - w / 2}px, ${from.y - h / 2}px)`;
    const b = `translate(${to.x - w / 2}px, ${to.y - h / 2}px)`;
    const frames = o.fade
      ? [{ transform: a, opacity: 1 }, { transform: b, opacity: 1, offset: 0.55 }, { transform: b, opacity: 0 }]
      : [{ transform: a }, { transform: b }];
    const anim = node.animate(frames, { duration: o.duration, delay: o.delay, easing: 'cubic-bezier(.45,.05,.3,1)', fill: 'both' });
    return new Promise((resolve) => {
      const end = () => { node.remove(); resolve(); };
      anim.onfinish = end;
      anim.oncancel = end;
    });
  }

  const api = { reducedMotion, el, setText, syncChildren, pulse, createFlip, fly };
  root.CoffeeShop = root.CoffeeShop || {};
  root.CoffeeShop.ui = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
