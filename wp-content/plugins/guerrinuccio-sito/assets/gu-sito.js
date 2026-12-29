/* Guerrinuccio · moduli del sito (richieste e newsletter) e mappa su richiesta.
   Pagine in cache: il gettone si chiede al primo uso del modulo (POST, mai in cache) e vale una volta sola. */
(function () {
  'use strict';
  var cfg = window.guSito || {};
  var msg = cfg.msg || {};
  var MIN_MS = 3200; // il server vuole almeno 3 secondi tra gettone e invio.

  function post(url, body) {
    return fetch(url, { method: 'POST', body: body, credentials: 'same-origin', headers: { 'Accept': 'application/json' } })
      .then(function (r) { return r.json().catch(function () { return { ok: false }; }); });
  }

  function token(form) {
    if (form._tk) return form._tk;
    var fd = new FormData();
    fd.append('modulo', form.getAttribute('data-gu-form'));
    form._tk = post(cfg.rest + 'gettone', fd).then(function (d) {
      if (!d || !d.gettone) throw new Error('gettone');
      form.querySelector('[name=gettone]').value = d.gettone;
      form._tkAt = Date.now();
      return d.gettone;
    }).catch(function (e) { form._tk = null; throw e; });
    return form._tk;
  }

  function setErr(el, text) {
    var box = document.getElementById(el.id + '-err');
    if (text) { el.setAttribute('aria-invalid', 'true'); } else { el.removeAttribute('aria-invalid'); }
    if (box) box.textContent = text || '';
  }

  function check(el) {
    var v = (el.value || '').trim();
    if (el.type === 'checkbox') return el.required && !el.checked ? msg.consenso : '';
    if (el.required && !v) return msg.compila;
    if (!v) return '';
    if (el.type === 'email' && !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(v)) return msg.email;
    if (el.type === 'tel' && (!/^[0-9 +().\/-]{6,30}$/.test(v) || v.replace(/\D/g, '').length < 6)) return msg.telefono;
    if (el.type === 'date' && el.min && v < el.min) return msg.data;
    if (el.type === 'number') {
      var n = Number(v);
      if (!/^\d+$/.test(v) || (el.min && n < Number(el.min)) || (el.max && n > Number(el.max))) return msg.numero;
    }
    return '';
  }

  function note(form, text, kind) {
    var p = form.querySelector('.form-note');
    if (!p) return;
    p.className = 'form-note' + (kind ? ' ' + kind : '');
    p.textContent = text || '';
    if (text && kind) p.focus({ preventScroll: false });
  }

  // Statistiche: un evento nel livello dati a ogni invio riuscito. Nessun dato personale, solo il tipo di modulo.
  // Niente evento se è scattata la trappola antispam (il server risponde «ricevuto» lo stesso, per non svelarla) e,
  // per la newsletter, se l'indirizzo era già iscritto o si era cancellato (il server lo dice con `nuova`).
  function track(form, d) {
    if (!cfg.dl) return;
    var hp = form.querySelector('[name=sito_web]');
    if (hp && (hp.value || '').trim() !== '') return;
    var nome = form.getAttribute('data-gu-form');
    var ev = null;
    if (nome === 'newsletter') ev = d && d.nuova === true ? { event: 'sign_up', method: 'newsletter' } : null;
    else if (nome === 'info' || nome === 'tavolo' || nome === 'evento') ev = { event: 'generate_lead', form_name: nome, lead_source: 'sito' };
    if (!ev) return;
    window.dataLayer = window.dataLayer || [];
    window.dataLayer.push(ev);
  }

  function wait(ms) { return new Promise(function (res) { setTimeout(res, Math.max(0, ms)); }); }

  function setup(form) {
    var fields = form.querySelectorAll('input:not([type=hidden]):not([name=sito_web]), select, textarea');
    var warm = function () { token(form).catch(function () {}); };
    form.addEventListener('focusin', warm, { once: true });
    form.addEventListener('pointerdown', warm, { once: true });
    fields.forEach(function (el) {
      el.addEventListener('blur', function () { if (el.getAttribute('aria-invalid')) setErr(el, check(el)); });
      el.addEventListener('change', function () { if (el.getAttribute('aria-invalid')) setErr(el, check(el)); });
    });

    form.addEventListener('submit', function (e) {
      e.preventDefault();
      if (form._busy) return;
      var first = null;
      fields.forEach(function (el) {
        var t = check(el);
        setErr(el, t);
        if (t && !first) first = el;
      });
      if (first) { note(form, msg.campi, 'err'); first.focus(); return; }

      var btn = form.querySelector('[type=submit]');
      form._busy = true;
      if (btn) btn.setAttribute('aria-disabled', 'true');
      note(form, msg.invio, '');

      token(form)
        .then(function () { return wait(MIN_MS - (Date.now() - (form._tkAt || 0))); })
        .then(function () { return post(form.action, new FormData(form)); })
        .then(function (d) {
          form._tk = null; // un gettone vale una volta sola.
          if (d && d.ok) {
            track(form, d);
            form.reset();
            fields.forEach(function (el) { setErr(el, ''); });
            note(form, d.messaggio, 'ok');
            return;
          }
          var errs = (d && d.errori) || {};
          var firstBad = null;
          Object.keys(errs).forEach(function (name) {
            var el = form.querySelector('[name="' + name + '"]');
            if (el) { setErr(el, errs[name]); if (!firstBad) firstBad = el; }
          });
          note(form, (d && d.messaggio) || msg.rete, 'err');
          if (firstBad) firstBad.focus();
        })
        .catch(function () { form._tk = null; note(form, msg.rete, 'err'); })
        .then(function () {
          form._busy = false;
          if (btn) btn.removeAttribute('aria-disabled');
        });
    });
  }

  // Pagine in cache: la data minima scritta dal server può essere di giorni fa, la ricalcola il browser.
  var d0 = new Date();
  var oggi = d0.getFullYear() + '-' + String(d0.getMonth() + 1).padStart(2, '0') + '-' + String(d0.getDate()).padStart(2, '0');
  document.querySelectorAll('form[data-gu-form] input[type=date]').forEach(function (el) { el.min = oggi; });

  document.querySelectorAll('form[data-gu-form]').forEach(setup);

  // Mappa di Google solo dopo un clic (prima nessun cookie di Google).
  document.querySelectorAll('[data-gu-mappa]').forEach(function (box) {
    var b = box.querySelector('button');
    if (!b) return;
    b.addEventListener('click', function () {
      var f = document.createElement('iframe');
      f.src = box.getAttribute('data-src');
      f.title = box.getAttribute('data-titolo') || 'Mappa';
      f.loading = 'lazy';
      f.referrerPolicy = 'no-referrer-when-downgrade';
      f.className = 'mappa-frame';
      box.insertBefore(f, box.firstChild);
      b.remove();
      f.focus();
    });
  });
})();
