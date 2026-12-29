/* Guerrinuccio · comportamenti del tema: menu del telefono, barra «Prenota / Chiama», date della ricerca,
   comparsa sobria di titoli e foto. Niente librerie. Con «riduci movimento» o senza JavaScript tutto è visibile. */
(function () {
  'use strict';
  var reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  /* ---------- Menu del telefono ---------- */
  var toggle = document.querySelector('.header-tools .menu-toggle');
  var panel = document.getElementById('gu-menu');
  if (toggle && panel) {
    // Il pannello esce dalla testata: la testata si sposta (si nasconde scendendo) e con una trasformazione
    // diventerebbe il riquadro di riferimento del pannello fisso, alto quanto lei.
    if (panel.parentNode !== document.body) document.body.appendChild(panel);
    var closeBtn = panel.querySelector('.menu-close');
    var focusables = function () { return panel.querySelectorAll('a[href], button'); };
    // Ordine di entrata delle voci: una dopo l'altra, poi lingua e pulsanti in fondo.
    Array.prototype.forEach.call(panel.querySelectorAll('nav li > a, .lang-menu, .menu-foot'), function (el, i) { el.style.setProperty('--i', i); });
    // La pagina corrente o la sua sezione (es. una scheda camera sotto «Camere») si vede anche nel menu.
    var here = location.pathname.replace(/\/+$/, '/');
    panel.querySelectorAll('nav a').forEach(function (a) {
      var p = a.pathname.replace(/\/+$/, '/');
      if (p !== here && p.length > 1 && here.indexOf(p) === 0 && !/\/en\/$/.test(p)) a.classList.add('is-section');
    });
    var open = function () {
      panel.removeAttribute('inert');
      panel.classList.add('is-open');
      toggle.setAttribute('aria-expanded', 'true');
      document.documentElement.classList.add('menu-aperto');
      document.documentElement.style.overflow = 'hidden';
      // Il fuoco va al pulsante «Chiudi», nello stesso punto del «Menu» appena toccato: niente bordo di fuoco
      // in mezzo alle voci mentre salgono (con la tastiera il Tab parte da lì).
      setTimeout(function () { (closeBtn || panel.querySelector('nav a')).focus({ preventScroll: true }); }, 30);
    };
    var close = function (back) {
      panel.classList.remove('is-open');
      panel.setAttribute('inert', '');
      toggle.setAttribute('aria-expanded', 'false');
      document.documentElement.classList.remove('menu-aperto');
      document.documentElement.style.overflow = '';
      if (back !== false) toggle.focus({ preventScroll: true });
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

  /* ---------- Testata sul telefono: si fa da parte scendendo, torna appena si risale ---------- */
  var header = document.querySelector('.site-header');
  if (header) {
    var lastY = window.scrollY, ticking = false;
    var small = window.matchMedia('(max-width: 1079px)');
    var onScroll = function () {
      ticking = false;
      var y = Math.max(0, window.scrollY), dy = y - lastY;
      header.classList.toggle('is-scrolled', y > 8);
      var a = document.activeElement;
      var keyFocus = a && header.contains(a) && a.matches && a.matches(':focus-visible');
      if (reduce || !small.matches || document.documentElement.classList.contains('menu-aperto') || keyFocus) {
        header.classList.remove('is-hidden');
      } else if (y < 90) {
        header.classList.remove('is-hidden');
      } else if (dy > 6) {
        header.classList.add('is-hidden');
      } else if (dy < -6) {
        header.classList.remove('is-hidden');
      }
      if (Math.abs(dy) > 6 || y < 90) lastY = y;
    };
    window.addEventListener('scroll', function () { if (!ticking) { ticking = true; requestAnimationFrame(onScroll); } }, { passive: true });
    header.addEventListener('focusin', function (e) { if (e.target.matches && e.target.matches(':focus-visible')) header.classList.remove('is-hidden'); });
    onScroll();
  }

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

  /* ---------- Comparsa di titoli, testi e foto sotto la prima schermata ----------
     Foto: sipario dal basso. Testi: salgono. Quelli che entrano insieme (righe di una griglia, titolo e testo)
     partono uno dopo l'altro di 80 ms. Solo per ciò che è sotto la prima schermata al caricamento. */
  if (reduce || !('IntersectionObserver' in window)) return;
  var below = function (el) { return !el.closest('.hero') && !el.closest('.menu-panel') && el.getBoundingClientRect().top > window.innerHeight; };
  var imgs = Array.prototype.filter.call(
    document.querySelectorAll('.site-main .section .wp-block-image, .site-main .foto-larga, .site-main .segnaposto.con-foto'),
    function (el) { return below(el) && el.querySelector('img'); }
  );
  var texts = Array.prototype.filter.call(
    document.querySelectorAll('.site-main .section h2, .site-main .section-head > p, .site-main .section .lead, .site-main .camera-row, .site-main .anni > .wp-block-group, .site-main .box-info > .wp-block-group, .site-main .schede-link > .wp-block-group, .site-main .menu-linee > .wp-block-group, .site-main .section .wp-block-buttons'),
    function (el) { return below(el) && !imgs.some(function (i) { return i.contains(el) || el.contains(i); }); }
  );
  if (!imgs.length && !texts.length) return;
  var io = new IntersectionObserver(function (entries) {
    var n = 0;
    entries.forEach(function (en) {
      if (!en.isIntersecting) return;
      en.target.style.setProperty('--d', Math.min(n, 4) * 0.08 + 's');
      n++;
      en.target.classList.add('is-in');
      io.unobserve(en.target);
    });
  }, { rootMargin: '0px 0px -6% 0px', threshold: 0.08 });
  imgs.forEach(function (el) { el.classList.add('gu-reveal-img'); io.observe(el); });
  texts.forEach(function (el) { el.classList.add('gu-reveal'); io.observe(el); });
})();
