/* Coffee Shop — routing (one scene, #elb), language and page chrome. */
(function (root) {
  'use strict';

  const C = root.CoffeeShop;
  const I = C.i18n;
  const STORAGE_KEY = 'coffeeShop.lang';

  // Options can sit in the query string or after the hash: index.html#elb?auto=1
  function params() {
    const p = new URLSearchParams(root.location.search);
    const hash = root.location.hash;
    const q = hash.indexOf('?');
    if (q >= 0) new URLSearchParams(hash.slice(q + 1)).forEach((v, k) => p.set(k, v));
    return p;
  }

  function loadLang() {
    const fromUrl = params().get('lang');
    if (fromUrl) return fromUrl;
    try {
      const saved = root.localStorage.getItem(STORAGE_KEY);
      if (saved) return saved;
    } catch (e) { /* storage unavailable: fall back to the browser language */ }
    return (root.navigator.language || 'en').toLowerCase().startsWith('fr') ? 'fr' : 'en';
  }

  function saveLang(lang) {
    try { root.localStorage.setItem(STORAGE_KEY, lang); } catch (e) { /* not persisted, that is fine */ }
  }

  const VIEWS = { elb: C.elbView };
  let current = null;

  function viewName() {
    const name = root.location.hash.replace(/^#/, '').split('?')[0];
    return VIEWS[name] ? name : 'elb';
  }

  function applyChrome(name) {
    document.documentElement.lang = I.getLang();
    document.querySelectorAll('[data-i18n]').forEach((node) => { node.textContent = I.t(node.dataset.i18n); });
    document.querySelectorAll('nav [data-view]').forEach((a) => {
      if (a.dataset.view === name) a.setAttribute('aria-current', 'page');
      else a.removeAttribute('aria-current');
    });
    document.getElementById('lang').textContent = I.t('language');
    const titles = { elb: I.t('elbTitle') };
    document.title = titles[name] + ' · ' + I.t('appTitle');
  }

  function show() {
    const name = viewName();
    if (current) current.unmount();
    current = VIEWS[name];
    applyChrome(name);
    const p = params();
    current.mount(document.getElementById('view'), { auto: p.get('auto') === '1', mode: p.get('mode') });
    document.body.dataset.view = name;
  }

  function start() {
    I.setLang(loadLang());
    document.getElementById('lang').addEventListener('click', () => {
      saveLang(I.setLang(I.getLang() === 'fr' ? 'en' : 'fr'));
      show();
    });
    root.addEventListener('hashchange', show);
    show();
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
  else start();
})(typeof globalThis !== 'undefined' ? globalThis : this);
