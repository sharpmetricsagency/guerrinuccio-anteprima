/* Guerrinuccio · comportamenti del tema: menu del telefono, barra «Prenota / Chiama», date della ricerca,
   comparsa sobria di titoli e foto. Niente librerie. Con «riduci movimento» o senza JavaScript tutto è visibile. */
(function () {
  'use strict';
  var reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  /* ---------- Menu del telefono ---------- */
  var toggle = document.querySelector('.header-tools .menu-toggle');
  var panel = document.getElementById('gu-menu');
  if (toggle && panel) {
    var closeBtn = panel.querySelector('.menu-close');
    var focusables = function () { return panel.querySelectorAll('a[href], button'); };
    var open = function () {
      panel.removeAttribute('inert');
      panel.classList.add('is-open');
      toggle.setAttribute('aria-expanded', 'true');
      document.documentElement.style.overflow = 'hidden';
      var first = panel.querySelector('nav a') || closeBtn;
      setTimeout(function () { first.focus(); }, 30);
    };
    var close = function (back) {
      panel.classList.remove('is-open');
      panel.setAttribute('inert', '');
      toggle.setAttribute('aria-expanded', 'false');
      document.documentElement.style.overflow = '';
      if (back !== false) toggle.focus();
    };
    toggle.addEventListener('click', open);
    if (closeBtn) closeBtn.addEventListener('click', function () { close(); });
    panel.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') { close(); return; }
      if (e.key !== 'Tab') return;
      var f = focusables();
      if (!f.length) return;
      var a = f[0], z = f[f.length - 1];
      if (e.shiftKey && document.activeElement === a) { e.preventDefault(); z.focus(); }
      else if (!e.shiftKey && document.activeElement === z) { e.preventDefault(); a.focus(); }
    });
    panel.querySelectorAll('nav a').forEach(function (a) {
      a.addEventListener('click', function () { if (a.hash && a.pathname === location.pathname) close(false); });
    });
    window.addEventListener('resize', function () { if (window.innerWidth >= 1080 && panel.classList.contains('is-open')) close(false); });
  }

  /* ---------- «Gestisci preferenze cookie» nel piede: riapre il banner di CookieYes; senza CookieYes resta il link alla cookie policy ---------- */
  document.querySelectorAll('[data-gu-cookie-preferenze]').forEach(function (link) {
    link.addEventListener('click', function (ev) {
      if (typeof window.revisitCkyConsent === 'function') {
        ev.preventDefault();
        window.revisitCkyConsent();
        return;
      }
      var revisit = document.querySelector('.cky-btn-revisit');
      if (revisit) {
        ev.preventDefault();
        revisit.click();
      }
    });
  });

  /* ---------- Barra «Prenota / Chiama» sul telefono: dopo la prima schermata, non in fondo alla pagina ---------- */
  var sticky = document.querySelector('.sticky-book');
  if (sticky) {
    document.body.classList.add('has-sticky');
    var start = document.querySelector('.searchbar') || document.querySelector('.hero') || document.querySelector('.page-head');
    var tick = false;
    var update = function () {
      tick = false;
      var y = window.scrollY;
      var limit = start ? start.getBoundingClientRect().bottom + y : 320;
      var nearEnd = window.innerHeight + y > document.documentElement.scrollHeight - 160;
      sticky.classList.toggle('is-visible', y > Math.max(120, limit - window.innerHeight * 0.25) && !nearEnd);
    };
    window.addEventListener('scroll', function () { if (!tick) { tick = true; requestAnimationFrame(update); } }, { passive: true });
    window.addEventListener('resize', update);
    update();
  }

  /* ---------- Ricerca delle date: partenza sempre dopo l'arrivo ---------- */
  function iso(d) { return String(d.getFullYear()).padStart(4, '0') + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); }
  document.querySelectorAll('form[data-gu-cerca]').forEach(function (f) {
    var a = f.querySelector('[name=arrivo]');
    var p = f.querySelector('[name=partenza]');
    if (!a || !p) return;
    var today = new Date(); today.setHours(0, 0, 0, 0);
    a.min = iso(today);
    var sync = function () {
      // Mentre si scrive l'anno a mano il campo vale per un attimo «0002-…»: si aspetta una data vera, da oggi in poi.
      if (!/^\d{4}-\d{2}-\d{2}$/.test(a.value) || a.value < a.min) return;
      var next = new Date(a.value + 'T00:00'); next.setDate(next.getDate() + 1);
      p.min = iso(next);
      if (!p.value || p.value <= a.value) p.value = iso(next);
    };
    a.addEventListener('change', sync);
    sync();
  });

  /* ---------- Comparsa di titoli e foto sotto la prima schermata ---------- */
  if (reduce || !('IntersectionObserver' in window)) return;
  var items = Array.prototype.filter.call(
    document.querySelectorAll('.site-main .section h2, .site-main .section .wp-block-image, .site-main .foto-larga'),
    function (el) { return !el.closest('.hero') && el.getBoundingClientRect().top > window.innerHeight; }
  );
  if (!items.length) return;
  var io = new IntersectionObserver(function (entries) {
    entries.forEach(function (en) {
      if (en.isIntersecting) { en.target.classList.add('is-in'); io.unobserve(en.target); }
    });
  }, { rootMargin: '0px 0px -8% 0px' });
  items.forEach(function (el) { el.classList.add('gu-reveal'); io.observe(el); });
})();
