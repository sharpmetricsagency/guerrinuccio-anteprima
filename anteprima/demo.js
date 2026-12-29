/* Anteprima statica di Guerrinuccio: il server non c'è, quindi questo file risponde al posto suo.
   Intercetta le chiamate del motore di prenotazione (sharp-booking/v1) e dei moduli del sito (guerrinuccio/v1)
   e restituisce risposte con la stessa forma di quelle vere, registrate dal sito locale il 29/12/2026.
   Tariffe, disponibilità e pagamento sono di prova: nessun dato esce dal browser. Va caricato prima di ogni altro script. */
(function () {
  'use strict';
  var BASE = (document.currentScript && document.currentScript.getAttribute('data-base')) || '';
  var EN = /^en/i.test(document.documentElement.lang || '');
  var realFetch = window.fetch.bind(window);

  var TYPES = [
    { id: 1, slug: 'quadrupla', name: 'Quadrupla', max_guests: 4, active: true, sort_order: 1, units_count: 1 },
    { id: 2, slug: 'matrimoniale', name: 'Matrimoniale', max_guests: 3, active: true, sort_order: 2, units_count: 5 },
    { id: 3, slug: 'suite', name: 'Suite', max_guests: 3, active: true, sort_order: 3, units_count: 3 }
  ];
  // Centesimi a notte per 2 ospiti; supplemento per ogni ospite oltre il secondo. Agosto: alta stagione, minimo 2 notti.
  var RATE = { quadrupla: 15000, matrimoniale: 9500, suite: 14000 };
  var RATE_AUG = { quadrupla: 18000, matrimoniale: 12000, suite: 17000 };
  var EXTRA = { quadrupla: 2500, matrimoniale: 2500, suite: 3000 };

  function iso(d) { return d.toISOString().slice(0, 10); }
  function parse(s) { var p = String(s).split('-'); return new Date(Date.UTC(+p[0], +p[1] - 1, +p[2])); }
  function today() { var n = new Date(); return iso(new Date(Date.UTC(n.getFullYear(), n.getMonth(), n.getDate()))); }
  function rnd() { return Math.random().toString(16).slice(2, 10) + Math.random().toString(16).slice(2, 10); }
  function store(k, v) { try { if (v === undefined) return JSON.parse(sessionStorage.getItem('gu_anteprima_' + k) || 'null'); sessionStorage.setItem('gu_anteprima_' + k, JSON.stringify(v)); } catch (e) { return null; } }

  function quote(type, cin, cout, guests) {
    var a = parse(cin), b = parse(cout), nights = Math.round((b - a) / 864e5), per = [], total = 0, extraTot = 0, aug = false;
    for (var i = 0; i < nights; i++) {
      var d = new Date(a.getTime() + i * 864e5), isAug = d.getUTCMonth() === 7;
      aug = aug || isAug;
      var base = (isAug ? RATE_AUG : RATE)[type.slug], extra = Math.max(0, guests - 2) * EXTRA[type.slug];
      per.push({ night: iso(d), price: base + extra, base: base, extra: extra, rate_id: type.id });
      total += base + extra; extraTot += extra;
    }
    var min = aug ? 2 : 1;
    return { unit_id: type.id, site_key: 'principale', check_in: cin, check_out: cout, guests: guests, nights: nights, per_night: per, complete: true, missing: [], total: total, extra_total: extraTot, currency: 'EUR', min_nights: min, min_nights_ok: nights >= min };
  }

  function booking(body) {
    var n = (store('n') || 1013) + 1; store('n', n);
    var code = 'GU-' + n, type = TYPES.filter(function (x) { return x.id === +body.type; })[0] || TYPES[1];
    var q = quote(type, body.check_in, body.check_out, (+body.adults || 2) + (+body.children || 0));
    var kind = body.pay === 'full' ? 'full' : 'deposit';
    var amount = kind === 'full' ? q.total : Math.round(q.total * 0.3);
    var t = rnd(), b = { code: code, t: t, kind: kind, amount: amount, total: q.total, check_in: body.check_in, check_out: body.check_out, room: type.name, type: type.slug, ret: body.return_url || location.href, paid: false };
    store('b_' + code, b);
    var res = { ok: true, code: code, status: 'in_sospeso', newsletter: !!body.consent_marketing };
    if (body.pay) {
      var u = new URL(BASE + '/anteprima/pagamento/');
      u.searchParams.set('code', code); u.searchParams.set('t', t); if (EN) u.searchParams.set('lang', 'en');
      res.pay = { url: u.href, kind: kind, amount: amount, t: t, expires_at: Math.floor(Date.now() / 1000) + 1860 };
    }
    return res;
  }

  function payStatus(q) {
    var b = store('b_' + q.get('code'));
    if (!b || b.t !== q.get('t')) return [404, { code: 'sharp_booking_not_found', message: EN ? 'Booking not found.' : 'Prenotazione non trovata.', data: { status: 404 } }];
    if (!b.paid) return [200, { code: b.code, status: 'pending' }];
    return [200, { code: b.code, status: 'paid', ga_sent: true, kind: b.kind, amount: b.amount, total: b.total, paid: b.amount, due: b.total - b.amount, check_in: b.check_in, check_out: b.check_out, room: b.room, type: b.type }];
  }

  var FORM_OK = {
    info: ['Messaggio ricevuto. Ti rispondiamo appena possibile.', 'Message received. We will reply as soon as we can.'],
    tavolo: ['Richiesta ricevuta. Ti scriviamo per confermare il tavolo.', 'Request received. We will write to you to confirm your table.'],
    evento: ['Richiesta ricevuta. Ti chiamiamo o ti scriviamo per fissare un appuntamento.', 'Request received. We will call or write to arrange a meeting.'],
    newsletter: ['Iscrizione registrata. Grazie!', 'You are subscribed. Thank you!']
  };

  function route(path, q, body, method) {
    var m;
    if (path === 'sharp-booking/v1/requests/ticket') {
      return [200, { ticket: Math.floor(Date.now() / 1000) + '.' + rnd(), today: today(), mode: 'payment', payment: true, pay_amount: 'choice', deposit_percent: 30, pay_minutes: 30, open_checkout: false, terms_required: true, terms_url: BASE + (EN ? '/en/booking-terms/' : '/condizioni-di-prenotazione/'), max_nights: 30, max_advance: 548, hold_hours: 72, ga4: '' }];
    }
    if (path === 'sharp-booking/v1/types') return [200, { types: TYPES }];
    if (path === 'sharp-booking/v1/units') return [200, { units: [] }];
    if ((m = /^sharp-booking\/v1\/types\/(\d+)\/busy$/.exec(path))) return [200, { type_id: +m[1], from: q.get('from'), to: q.get('to'), busy: [] }];
    if (path === 'sharp-booking/v1/availability') {
      var g = +q.get('guests') || 2, cin = q.get('check_in'), cout = q.get('check_out');
      return [200, { check_in: cin, check_out: cout, guests: g, mode: 'payment', types: TYPES.map(function (x) {
        if (g > x.max_guests) return { type_id: x.id, slug: x.slug, name: x.name, max_guests: x.max_guests, available: false, reason: 'ospiti', rooms_free: 0, rooms_total: x.units_count, price_on_request: false, quote: null };
        var qq = quote(x, cin, cout, g);
        return { type_id: x.id, slug: x.slug, name: x.name, max_guests: x.max_guests, available: qq.min_nights_ok, reason: qq.min_nights_ok ? null : 'soggiorno_minimo', rooms_free: x.units_count, rooms_total: x.units_count, price_on_request: false, quote: qq };
      }) }];
    }
    if (path === 'sharp-booking/v1/requests' && method === 'POST') return [200, booking(body || {})];
    if (path === 'sharp-booking/v1/payments/status') return payStatus(q);
    if (path === 'sharp-booking/v1/payments/resume') {
      var b = store('b_' + (body && body.code));
      if (!b) return [404, { code: 'sharp_booking_not_found', message: '', data: { status: 404 } }];
      var u = new URL(BASE + '/anteprima/pagamento/'); u.searchParams.set('code', b.code); u.searchParams.set('t', b.t); if (EN) u.searchParams.set('lang', 'en');
      return [200, { ok: true, url: u.href }];
    }
    if (path === 'sharp-booking/v1/payments/abandon') return [200, { ok: true }];
    if (path === 'guerrinuccio/v1/gettone') return [200, { ok: true, gettone: 'anteprima.' + rnd() }];
    if (path === 'guerrinuccio/v1/modulo' || path === 'guerrinuccio/v1/newsletter') {
      var kind = path.slice(-10) === 'newsletter' ? 'newsletter' : ((body && body.get && body.get('modulo')) || 'info');
      var txt = FORM_OK[kind] || FORM_OK.info;
      return [200, { ok: true, messaggio: txt[EN ? 1 : 0], errori: {}, nuova: kind === 'newsletter' }];
    }
    return null;
  }

  window.fetch = function (input, init) {
    var url;
    try { url = new URL(typeof input === 'string' || input instanceof URL ? String(input) : input.url, location.href); } catch (e) { return realFetch(input, init); }
    var i = url.pathname.indexOf('/wp-json/');
    if (i < 0) return realFetch(input, init);
    var path = url.pathname.slice(i + 9).replace(/\/+$/, '');
    var method = ((init && init.method) || 'GET').toUpperCase(), body = init && init.body;
    if (typeof body === 'string') { try { body = JSON.parse(body); } catch (e) { body = null; } }
    var r = route(path, url.searchParams, body, method);
    if (!r) return Promise.resolve(new Response(JSON.stringify({ code: 'rest_no_route', message: 'Anteprima statica.' }), { status: 404, headers: { 'Content-Type': 'application/json' } }));
    var wait = /availability|requests$|status/.test(path) ? 450 + Math.random() * 350 : 120;
    return new Promise(function (ok) {
      setTimeout(function () { ok(new Response(JSON.stringify(r[1]), { status: r[0], headers: { 'Content-Type': 'application/json' } })); }, wait);
    });
  };
})();
