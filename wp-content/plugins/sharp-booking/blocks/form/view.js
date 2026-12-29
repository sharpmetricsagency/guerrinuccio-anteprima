/**
 * Sharp Booking: modulo di prenotazione sul sito (blocco sharp-booking/form e shortcode [sharp_booking]).
 *
 * Niente build e niente librerie. La pagina può stare in cache: nessun nonce; «oggi», modalità e limiti
 * arrivano da GET /requests/ticket insieme al biglietto monouso. Percorso: date → camera → dati →
 * [pagamento] → inviata (o confermata). Testi da data-sb-config (it/en), sempre scritti con textContent.
 *
 * Pagamento online (B3): quando /requests/ticket risponde payment = true (modalità «payment» o «both»),
 * il passo «payment» chiede quanto pagare (caparra o intero, se l'impostazione lo lascia scegliere) e
 * invia la richiesta con `pay`: la prenotazione nasce «in sospeso» e l'ospite va sulla pagina di Stripe
 * (window.location.assign). Torna sulla stessa pagina con ?sb_pay=return|cancel&sb_code&sb_t: il modulo
 * interroga GET payments/status finché il pagamento è confermato, oppure offre «riprova» (payments/resume)
 * e «modifica» (payments/abandon). Codice, gettone e dati del tentativo stanno in sessionStorage (solo questa
 * scheda del browser): servono al ritorno e a sostituire un tentativo lasciato a metà (replace_code).
 */
( function () {
	'use strict';

	/*
	 * Il guscio PHP contiene già i contatti (telefono, email): se il modulo non può partire (browser troppo
	 * vecchio, configurazione illeggibile, errore all'avvio) il guscio resta com'è e i contatti si vedono.
	 * Il «Caricamento…» lo aggiunge questo file solo quando parte davvero.
	 */
	const compatible = () =>
		typeof window.fetch === 'function' &&
		typeof window.Promise === 'function' &&
		typeof window.URL === 'function' &&
		typeof window.Intl === 'object' &&
		typeof Object.entries === 'function' &&
		typeof Element.prototype.closest === 'function' &&
		typeof Element.prototype.replaceChildren === 'function' &&
		typeof window.URLSearchParams === 'function';

	if ( compatible() ) {
		document.querySelectorAll( '[data-sb-config]' ).forEach( ( root, i ) => {
			let loading = null;
			try {
				const config = JSON.parse( root.getAttribute( 'data-sb-config' ) );
				const app = root.querySelector( '.sb-bk__app' );
				if ( app ) {
					loading = document.createElement( 'p' );
					loading.className = 'sb-bk__loading';
					loading.textContent = ( config.texts && config.texts.loading ) || '';
					app.insertBefore( loading, app.firstChild );
				}
				booking( root, config, 0 === i );
			} catch ( e ) {
				if ( loading ) {
					loading.remove(); // Il guscio con i contatti resta.
				}
			}
		} );
	}

	function booking( root, C, main ) {
		const T = C.texts || {};
		const app = root.querySelector( '.sb-bk__app' );
		if ( ! app ) {
			return;
		}
		const uid = 'sbk-' + Math.random().toString( 36 ).slice( 2, 8 );
		let nid = 0;
		const id = ( p ) => uid + '-' + p + '-' + ++nid;
		const reduced = window.matchMedia && window.matchMedia( '(prefers-reduced-motion: reduce)' ).matches;

		// ---- Strumenti ---------------------------------------------------------------------

		function el( tag, props, ...kids ) {
			const n = document.createElement( tag );
			for ( const [ k, v ] of Object.entries( props || {} ) ) {
				if ( v === null || v === undefined || v === false ) {
					continue;
				}
				if ( k === 'class' ) {
					n.className = v;
				} else if ( k === 'text' ) {
					n.textContent = v;
				} else if ( k.startsWith( 'on' ) && typeof v === 'function' ) {
					n.addEventListener( k.slice( 2 ), v );
				} else if ( k in n && ! k.includes( '-' ) ) {
					try {
						n[ k ] = v;
					} catch ( e ) {
						n.setAttribute( k, v );
					}
				} else {
					n.setAttribute( k, v === true ? '' : v );
				}
			}
			for ( const c of kids.flat( Infinity ) ) {
				if ( c !== null && c !== undefined && c !== false && c !== '' ) {
					n.append( c instanceof Node ? c : String( c ) );
				}
			}
			return n;
		}

		/** Come append, ma salta i valori assenti (append li scriverebbe come «null»). */
		function put( parent, ...kids ) {
			for ( const c of kids.flat( Infinity ) ) {
				if ( c !== null && c !== undefined && c !== false && c !== '' ) {
					parent.append( c instanceof Node ? c : String( c ) );
				}
			}
			return parent;
		}

		/** Testo con segnaposto {nome}. */
		const t = ( key, vars ) => String( T[ key ] || '' ).replace( /\{(\w+)\}/g, ( m, k ) => ( vars && vars[ k ] !== undefined ? vars[ k ] : m ) );
		const plural = ( base, n ) => t( base + ( n === 1 ? '_one' : '_many' ), { n } );

		/** Testo con {link}…{/link}: il collegamento solo se c'è un indirizzo. */
		function linked( key, url, vars ) {
			const parts = t( key, vars ).split( /\{link\}|\{\/link\}/ );
			if ( parts.length < 3 || ! url ) {
				return parts.join( '' );
			}
			return [ parts[ 0 ], el( 'a', { href: url, target: '_blank', rel: 'noopener', text: parts[ 1 ] } ), parts.slice( 2 ).join( '' ) ];
		}

		const isDate = ( d ) => typeof d === 'string' && /^\d{4}-\d{2}-\d{2}$/.test( d );
		const parseDay = ( d ) => {
			const [ y, m, dd ] = d.split( '-' ).map( Number );
			return new Date( Date.UTC( y, m - 1, dd, 12 ) );
		};
		const iso = ( dt ) => dt.toISOString().slice( 0, 10 );
		const addDays = ( d, n ) => {
			const x = parseDay( d );
			x.setUTCDate( x.getUTCDate() + n );
			return iso( x );
		};
		const addMonths = ( d, n ) => {
			const x = parseDay( d.slice( 0, 8 ) + '01' );
			x.setUTCMonth( x.getUTCMonth() + n );
			return iso( x );
		};
		const diffDays = ( a, b ) => Math.round( ( parseDay( b ) - parseDay( a ) ) / 864e5 );
		const fmtCache = new Map();
		const fmt = ( d, o ) => {
			const k = JSON.stringify( o );
			if ( ! fmtCache.has( k ) ) {
				fmtCache.set( k, new Intl.DateTimeFormat( C.locale || C.lang, Object.assign( { timeZone: 'UTC' }, o ) ) );
			}
			return isDate( d ) ? fmtCache.get( k ).format( parseDay( d ) ) : '';
		};
		const D_LONG = { weekday: 'short', day: 'numeric', month: 'long', year: 'numeric' };
		const D_MED = { day: 'numeric', month: 'short', year: 'numeric' };
		const eurFmt = new Intl.NumberFormat( C.locale || C.lang, { style: 'currency', currency: 'EUR' } );
		const eur = ( c ) => eurFmt.format( c / 100 );

		// ---- Eventi per le statistiche: window.dataLayer con i nomi consigliati da GA4 ----------------
		// Li legge Tag Manager, se il sito lo ha (il consenso lo gestiscono il banner e Tag Manager, non il modulo).
		// Niente dati personali: solo date, ospiti, tipologia, importi e codice della prenotazione. Il sito li spegne
		// con il filtro PHP `sharp_booking_datalayer` (C.track = false).
		const euro = ( c ) => Math.round( +c ) / 100;
		function track( event, data ) {
			if ( false === C.track ) {
				return;
			}
			try {
				const dl = ( window.dataLayer = window.dataLayer || [] );
				if ( data && data.ecommerce ) {
					dl.push( { ecommerce: null } ); // Svuota l'oggetto dell'evento precedente (raccomandazione di GA4).
				}
				dl.push( Object.assign( { event }, data || {} ) );
			} catch ( e ) {}
		}
		/** Una tipologia come «item» di GA4 (prezzo in euro, se c'è). */
		function gaItem( x, cents, index ) {
			const it = { item_id: String( x.slug || x.id || '' ), item_name: String( x.name || '' ), item_category: 'Camera', quantity: 1 };
			if ( null !== cents && undefined !== cents ) {
				it.price = euro( cents );
			}
			if ( undefined !== index ) {
				it.index = index;
			}
			return it;
		}
		const LIST = { item_list_id: 'camere', item_list_name: 'Camere disponibili' };
		/** Prenotazioni già contate in questa scheda: lo stesso pagamento non diventa due «purchase» (Indietro da Stripe). */
		const TKEY = 'sharpBooking.tracked';
		function trackedOnce( code ) {
			let list = [];
			try {
				list = JSON.parse( window.sessionStorage.getItem( TKEY ) || '[]' );
			} catch ( e ) {}
			if ( ! Array.isArray( list ) ) {
				list = [];
			}
			if ( list.includes( code ) || S.tracked.includes( code ) ) {
				return false;
			}
			S.tracked.push( code );
			try {
				window.sessionStorage.setItem( TKEY, JSON.stringify( list.concat( [ code ] ).slice( -20 ) ) );
			} catch ( e ) {}
			return true;
		}
		/**
		 * Consenso alle statistiche, per gli identificativi da mandare al server (Measurement Protocol). Il sito può
		 * dirlo con window.sharpBookingAnalyticsConsent(); altrimenti si legge l'ultimo comando «consent» di Google nel
		 * livello dati (lo scrivono il banner o il sito con gtag): concesso solo se analytics_storage è «granted».
		 */
		function analyticsConsent() {
			try {
				if ( typeof window.sharpBookingAnalyticsConsent === 'function' ) {
					return true === window.sharpBookingAnalyticsConsent();
				}
				const dl = window.dataLayer || [];
				let state = '';
				for ( let i = 0; i < dl.length; i++ ) {
					const x = dl[ i ];
					if ( x && x[ 0 ] === 'consent' && ( x[ 1 ] === 'default' || x[ 1 ] === 'update' ) && x[ 2 ] && x[ 2 ].analytics_storage ) {
						state = x[ 2 ].analytics_storage;
					}
				}
				return state === 'granted';
			} catch ( e ) {
				return false;
			}
		}
		/** client_id dal cookie _ga e numero di sessione da _ga_<flusso>, solo se il sito li manda al server e c'è il consenso. */
		function gaIds() {
			const stream = S.meta && S.meta.ga4 ? String( S.meta.ga4 ).replace( /^G-/, '' ) : '';
			if ( ! stream || ! analyticsConsent() ) {
				return null;
			}
			const read = ( name ) => {
				const m = document.cookie.match( new RegExp( '(?:^|;\\s*)' + name.replace( /[^\w-]/g, '' ) + '=([^;]*)' ) );
				return m ? decodeURIComponent( m[ 1 ] ) : '';
			};
			const ga = /^GA\d\.\d\.(\d+\.\d+)$/.exec( read( '_ga' ) );
			if ( ! ga ) {
				return null;
			}
			const raw = read( '_ga_' + stream );
			const sid = /^GS1\.\d\.(\d+)\./.exec( raw ) || /^GS2\.\d\.s(\d+)/.exec( raw );
			return { ga_client: ga[ 1 ], ga_session: sid ? sid[ 1 ] : '' };
		}
		const telHref = ( p ) => 'tel:' + String( p ).replace( /[^\d+]/g, '' );

		// ---- REST (senza cookie: le risposte pubbliche non dipendono dall'utente) -----------

		async function call( path, opt = {} ) {
			const url = new URL( C.rest + path, window.location.href );
			for ( const [ k, v ] of Object.entries( opt.query || {} ) ) {
				if ( v !== '' && v !== null && v !== undefined ) {
					url.searchParams.set( k, v );
				}
			}
			const init = { method: opt.body ? 'POST' : 'GET', credentials: 'omit', cache: 'no-store', headers: { Accept: 'application/json' } };
			if ( opt.body ) {
				init.headers[ 'Content-Type' ] = 'application/json';
				init.body = JSON.stringify( opt.body );
			}
			let res;
			try {
				res = await fetch( url, init );
			} catch ( e ) {
				const err = new Error( t( 'err_network' ) );
				err.code = 'network';
				throw err;
			}
			const data = await res.json().catch( () => null );
			if ( ! res.ok ) {
				const err = new Error( ( data && data.message ) || t( 'err_generic' ) );
				err.code = ( data && data.code ) || 'http_' + res.status;
				err.status = res.status;
				// Errore di un campo: il server lo dichiara (data.field) o lo fa la validazione REST (data.params).
				const info = ( data && data.data ) || {};
				err.field = info.field || Object.keys( info.params || {} )[ 0 ] || '';
				throw err;
			}
			return data;
		}

		// ---- Stato -------------------------------------------------------------------------

		const S = {
			meta: null, // Da /requests/ticket: today, mode, payment, open_checkout, max_nights, max_advance, hold_hours.
			ticket: '',
			ticketAt: 0,
			catalog: null, // { kind: 'type' | 'unit', items: [ { id, slug, name, max_guests } ] }
			search: null, // { in, out, adults, children, open }
			results: null,
			choice: null,
			details: {},
			sent: null,
			cal: { g: null, full: new Set(), loaded: new Set(), at: 0 }, // Notti piene già lette (per numero di ospiti), tra un passo e l'altro.
			step: 'dates',
			notice: '',
			pay: null, // Tentativo di pagamento in corso: { code, t, session, kind, amount, name, email }.
			paid: null, // Esito da GET payments/status quando la camera è confermata.
			fieldErr: '', // Errore di un campo arrivato al passo del pagamento: si mostra nel passo dei dati.
			tracked: [], // Codici già mandati come «purchase» (anche senza sessionStorage).
		};
		const Q = new URLSearchParams( window.location.search );

		async function newTicket() {
			const m = await call( 'requests/ticket' );
			S.meta = m;
			S.ticket = m.ticket;
			S.ticketAt = Date.now();
			return m;
		}

		/** Nome della tipologia nella lingua della pagina (typeNames dal server, se il sito li traduce). */
		const typeName = ( x ) => ( C.typeNames && typeof C.typeNames === 'object' && Object.prototype.hasOwnProperty.call( C.typeNames, x.slug ) ? C.typeNames[ x.slug ] : x.name );

		async function loadCatalog() {
			const types = ( await call( 'types' ) ).types || [];
			if ( types.length ) {
				S.catalog = { kind: 'type', items: types.map( ( x ) => ( { id: x.id, slug: x.slug, name: typeName( x ), max_guests: x.max_guests } ) ) };
				return;
			}
			const units = ( await call( 'units' ) ).units || [];
			S.catalog = { kind: 'unit', items: units.map( ( x ) => ( { id: x.id, slug: x.slug, name: x.name, max_guests: x.max_guests } ) ) };
		}

		/** Pagamento online attivo su questo sito (modalità «payment» o «both» con un account Stripe). */
		const payOn = () => !! ( S.meta && S.meta.payment && ( S.meta.mode === 'payment' || S.meta.mode === 'both' ) );
		/** Con la sola modalità «payment» non si inviano richieste: si paga per forza. */
		const payOnly = () => payOn() && S.meta.mode === 'payment';
		const hasPrice = ( x ) => !! x && x.total !== null && x.total !== undefined;

		/** Passi del percorso: «payment» entra con il pagamento attivo, un prezzo e la scelta «paga» (in «both»). */
		function flow() {
			const pay = !! ( S.pay || S.paid ) || ( payOn() && ! ( S.search && S.search.open ) && ( ! S.choice || hasPrice( S.choice ) ) && S.details.choice !== 'request' );
			return [ 'dates', 'room', 'details' ].concat( pay ? [ 'payment' ] : [], [ 'done' ] );
		}
		const STEP_LABEL = { dates: 'step_dates', room: 'step_room', details: 'step_details', payment: 'step_payment', done: 'step_done' };

		// ---- Tentativo di pagamento in questa scheda (sessionStorage: può mancare o essere bloccato) ----

		const PKEY = 'sharpBooking.pay';
		function savePending( p ) {
			try {
				window.sessionStorage.setItem( PKEY, JSON.stringify( p ) );
			} catch ( e ) {}
		}
		function loadPending() {
			try {
				const v = window.sessionStorage.getItem( PKEY );
				return v ? JSON.parse( v ) : null;
			} catch ( e ) {
				return null;
			}
		}
		function clearPending() {
			try {
				window.sessionStorage.removeItem( PKEY );
			} catch ( e ) {}
		}
		/** Ritorno da Stripe in corso: si tiene qui (non nell'indirizzo) per riprendere il controllo dopo un aggiornamento. */
		const RKEY = 'sharpBooking.ret';
		function saveRet( r ) {
			try {
				window.sessionStorage.setItem( RKEY, JSON.stringify( Object.assign( { at: Date.now() }, r ) ) );
			} catch ( e ) {}
		}
		function loadRet() {
			try {
				const r = JSON.parse( window.sessionStorage.getItem( RKEY ) || 'null' );
				return r && Date.now() - r.at < 2 * 3600 * 1000 ? r : null;
			} catch ( e ) {
				return null;
			}
		}
		function clearRet() {
			try {
				window.sessionStorage.removeItem( RKEY );
			} catch ( e ) {}
		}
		/** Indirizzo della pagina senza i parametri del ritorno da Stripe: è lì che l'ospite torna. */
		function cleanUrl() {
			const u = new URL( window.location.href );
			[ 'sb_pay', 'sb_code', 'sb_t', 'session_id' ].forEach( ( k ) => u.searchParams.delete( k ) );
			u.hash = '';
			return u.toString();
		}
		const isPayUrl = ( u ) => typeof u === 'string' && /^https?:\/\//.test( u );

		// ---- Struttura comune --------------------------------------------------------------

		const live = el( 'p', { class: 'sb-bk__sr', 'aria-live': 'polite' } );
		root.append( live );
		const say = ( s ) => {
			live.textContent = '';
			window.setTimeout( () => {
				live.textContent = s;
			}, 50 );
		};

		function stepper( step ) {
			const steps = flow();
			const n = steps.indexOf( step === 'checking' || step === 'cancelled' ? 'payment' : step );
			return el(
				'nav',
				{ class: 'sb-bk__steps', 'aria-label': t( 'steps' ) },
				el(
					'ol',
					{},
					steps.map( ( s, i ) =>
						el( 'li', { class: i < n ? 'is-done' : i === n ? 'is-current' : '', 'aria-current': i === n ? 'step' : null }, el( 'span', { class: 'sb-bk__sr', text: t( 'step_of', { n: i + 1, total: steps.length } ) + ': ' } ), t( 'done' === s && steps.includes( 'payment' ) ? 'step_done_paid' : STEP_LABEL[ s ] ) )
					)
				)
			);
		}

		function heading( key, vars ) {
			return el( 'h2', { class: 'sb-bk__h', tabindex: '-1', text: t( key, vars ) } );
		}

		function notice( text, kind ) {
			return el( 'p', { class: 'sb-bk__notice' + ( kind ? ' is-' + kind : '' ), role: kind === 'error' ? 'alert' : 'status', text } );
		}

		function contacts() {
			const out = [];
			if ( C.phone ) {
				out.push( el( 'a', { class: 'sb-bk__link', href: telHref( C.phone ), text: t( 'call', { phone: C.phone } ) } ) );
			}
			if ( C.email ) {
				out.push( el( 'a', { class: 'sb-bk__link', href: 'mailto:' + C.email, text: t( 'write' ) } ) );
			}
			return out;
		}

		function go( step, opts = {} ) {
			S.step = step;
			const section = el( 'section', { class: 'sb-bk__step sb-bk__step--' + step } );
			app.replaceChildren( stepper( step ), section );
			const draw = { dates: drawDates, room: drawRoom, details: drawDetails, payment: drawPayment, checking: drawChecking, cancelled: drawCancelled, done: drawDone }[ step ];
			draw( section );
			if ( main && opts.push !== false ) {
				const state = { sbk: step };
				if ( opts.replace ) {
					window.history.replaceState( state, '' );
				} else {
					window.history.pushState( state, '' );
				}
			}
			if ( opts.focus !== false ) {
				const h = section.querySelector( '.sb-bk__h' );
				if ( h ) {
					h.focus( { preventScroll: true } );
				}
				if ( root.getBoundingClientRect().top < 0 ) {
					root.scrollIntoView( { block: 'start', behavior: reduced ? 'auto' : 'smooth' } );
				}
			}
		}

		if ( main ) {
			window.addEventListener( 'popstate', ( e ) => {
				let step = e.state && e.state.sbk;
				if ( ! step ) {
					return; // Non è un passo del modulo (per esempio un'ancora della pagina): non si tocca nulla.
				}
				if ( S.sent ) {
					// A richiesta inviata i passi non servono più: Indietro li salta e lascia la pagina.
					window.history.back();
					return;
				}
				if ( S.pay && ( step === 'payment' || step === 'checking' || step === 'cancelled' ) ) {
					return; // Pagamento avviato: i passi si guidano dai bottoni (riprova, modifica).
				}
				if ( step === 'done' || step === 'payment' || step === 'checking' || step === 'cancelled' ) {
					step = 'details';
				}
				if ( step === 'details' && ! S.choice ) {
					step = S.search ? 'room' : 'dates';
				}
				if ( step === 'room' && ! S.search ) {
					step = 'dates';
				}
				go( step, { push: false } );
			} );
		}

		// ---- Errori dei campi ---------------------------------------------------------------

		function fieldError( input, msg ) {
			const box = input.closest( '.sb-bk__field' ) || input.parentNode;
			let p = box.querySelector( '.sb-bk__err' );
			if ( ! msg ) {
				input.removeAttribute( 'aria-invalid' );
				if ( p ) {
					p.remove();
				}
				return;
			}
			if ( ! p ) {
				p = el( 'p', { class: 'sb-bk__err', id: id( 'err' ) } );
				box.append( p );
			}
			p.textContent = msg;
			input.setAttribute( 'aria-invalid', 'true' );
			const desc = ( input.getAttribute( 'aria-describedby' ) || '' ).split( ' ' ).filter( ( x ) => x && x !== p.id );
			input.setAttribute( 'aria-describedby', desc.concat( p.id ).join( ' ' ) );
		}

		function field( label, control, help, optional ) {
			control.id = control.id || id( 'f' );
			const kids = [ el( 'label', { for: control.id }, label, optional ? el( 'span', { class: 'sb-bk__opt', text: ' ' + t( 'optional' ) } ) : null ), control ];
			if ( help ) {
				const h = el( 'p', { class: 'sb-bk__help', id: id( 'h' ), text: help } );
				control.setAttribute( 'aria-describedby', h.id );
				kids.push( h );
			}
			return el( 'div', { class: 'sb-bk__field' }, kids );
		}

		function check( box, label, help ) {
			box.id = box.id || id( 'c' );
			return el(
				'div',
				{ class: 'sb-bk__field sb-bk__check' },
				box,
				el( 'label', { for: box.id }, label ),
				help ? el( 'p', { class: 'sb-bk__help', text: help } ) : null
			);
		}

		const button = ( text, onclick, cls ) => el( 'button', { type: 'button', class: cls || 'sb-bk__link', text, onclick } );
		const primary = ( text, type ) => el( 'button', { type: type || 'submit', class: 'wp-element-button sb-bk__btn', text } );

		// ---- Passo 1: date e ospiti ---------------------------------------------------------

		function maxGuests() {
			const m = S.catalog && S.catalog.items.length ? Math.max( ...S.catalog.items.map( ( x ) => x.max_guests ) ) : 6;
			return Math.max( 1, Math.min( 20, m ) );
		}

		function drawDates( section ) {
			const today = S.meta.today;
			const last = addDays( today, S.meta.max_advance );
			const s = S.search || {
				in: isDate( Q.get( 'arrivo' ) || Q.get( 'check_in' ) ) ? Q.get( 'arrivo' ) || Q.get( 'check_in' ) : '',
				out: isDate( Q.get( 'partenza' ) || Q.get( 'check_out' ) ) ? Q.get( 'partenza' ) || Q.get( 'check_out' ) : '',
				adults: Math.max( 1, +( Q.get( 'adulti' ) || Q.get( 'adults' ) ) || 2 ),
				children: Math.max( 0, +( Q.get( 'bambini' ) || Q.get( 'children' ) ) || 0 ),
				open: false,
			};
			const max = maxGuests();
			const inD = el( 'input', { type: 'date', class: 'sb-bk__input', required: true, min: today, max: last, value: s.in >= today ? s.in : '' } );
			const outD = el( 'input', { type: 'date', class: 'sb-bk__input', min: addDays( today, 1 ), max: addDays( last, S.meta.max_nights ), value: s.out } );
			const adults = el( 'select', { class: 'sb-bk__input' } );
			for ( let n = 1; n <= max; n++ ) {
				adults.append( el( 'option', { value: String( n ), text: String( n ) } ) );
			}
			adults.value = String( Math.min( max, s.adults ) );
			const children = el( 'select', { class: 'sb-bk__input' } );
			for ( let n = 0; n < max; n++ ) {
				children.append( el( 'option', { value: String( n ), text: String( n ) } ) );
			}
			children.value = String( Math.min( max - 1, s.children ) );
			const open = el( 'input', { type: 'checkbox', checked: !! ( s.open && S.meta.open_checkout ) } );
			const outField = field( t( 'check_out' ), outD );
			const cal = calendar( inD, outD, () => +adults.value + +children.value );
			const syncOpen = () => {
				outField.hidden = open.checked;
				cal.node.hidden = open.checked;
				submit.textContent = open.checked ? t( 'continue_open' ) : t( 'search' );
			};
			const msg = el( 'div' );
			const submit = primary( t( 'search' ) );
			const form = el(
				'form',
				{ class: 'sb-bk__form', novalidate: true },
				el( 'div', { class: 'sb-bk__grid' }, field( t( 'check_in' ), inD ), outField ),
				S.meta.open_checkout ? check( open, t( 'open_checkout' ), t( 'open_checkout_help' ) ) : null,
				C.checkinNote ? el( 'p', { class: 'sb-bk__help', text: C.checkinNote } ) : null,
				el( 'div', { class: 'sb-bk__grid' }, field( t( 'adults' ), adults ), field( t( 'children' ), children ) ),
				cal.node,
				msg,
				el( 'div', { class: 'sb-bk__actions' }, submit )
			);
			form.addEventListener( 'focusin', cal.start, { once: true } );
			form.addEventListener( 'pointerdown', cal.start, { once: true } );
			open.addEventListener( 'change', syncOpen );
			adults.addEventListener( 'change', cal.reload );
			children.addEventListener( 'change', cal.reload );
			syncOpen();
			put( section, heading( 'dates_title' ), S.notice ? notice( S.notice, 'error' ) : null, S.notice && S.noticeContacts ? el( 'p', { class: 'sb-bk__actions' }, contacts() ) : null, form );
			S.notice = '';
			S.noticeContacts = false;

			form.addEventListener( 'submit', ( e ) => {
				e.preventDefault();
				msg.replaceChildren();
				[ inD, outD, adults ].forEach( ( x ) => fieldError( x, '' ) );
				let bad = null;
				const fail = ( input, text ) => {
					fieldError( input, text );
					bad = bad || input;
				};
				const a = inD.value;
				const b = outD.value;
				if ( ! isDate( a ) ) {
					fail( inD, t( 'err_required' ) );
				} else if ( a < today ) {
					fail( inD, t( 'err_past' ) );
				} else if ( a > last ) {
					fail( inD, t( 'err_too_far' ) );
				}
				if ( ! open.checked ) {
					if ( ! isDate( b ) ) {
						fail( outD, t( 'err_required' ) );
					} else if ( isDate( a ) && b <= a ) {
						fail( outD, t( 'err_order' ) );
					} else if ( isDate( a ) && diffDays( a, b ) > S.meta.max_nights ) {
						fail( outD, t( 'err_too_long', { n: S.meta.max_nights } ) );
					}
				}
				if ( +adults.value < 1 ) {
					fail( adults, t( 'err_guests' ) );
				}
				if ( bad ) {
					bad.focus();
					return;
				}
				search( { in: a, out: open.checked ? '' : b, adults: +adults.value, children: +children.value, open: open.checked }, submit, msg );
			} );
		}

		/**
		 * Cerca le camere libere (o, con la partenza da definire, mostra il catalogo) e passa al passo 2.
		 * La ricerca nuova diventa quella corrente solo se riesce: un errore non mescola date e risultati.
		 * `auto`: ricerca partita da sola con le date dell'indirizzo (nessun fuoco spostato, nessun passo in più nella cronologia).
		 */
		async function search( s, btn, box, auto ) {
			if ( s.open ) {
				S.search = s;
				S.choice = null;
				S.results = S.catalog.items.map( ( x ) => ( { ...x, available: s.adults + s.children <= x.max_guests, reason: s.adults + s.children <= x.max_guests ? null : 'ospiti', priceless: true } ) );
				if ( btn || auto ) {
					// check_out e nights a undefined: in Tag Manager non restano quelli di una ricerca precedente.
					track( 'search', { search_term: s.in + '/', check_in: s.in, check_out: undefined, nights: undefined, adults: s.adults, children: s.children, results: S.results.filter( ( x ) => x.available ).length } );
				}
				go( 'room' );
				return;
			}
			if ( btn ) {
				btn.disabled = true;
				btn.textContent = t( 'searching' );
			}
			say( t( 'searching' ) );
			try {
				const r = await call( 'availability', { query: { check_in: s.in, check_out: s.out, guests: s.adults + s.children, by: S.catalog.kind } } );
				const list = S.catalog.kind === 'type' ? r.types : r.units;
				S.results = ( list || [] ).map( ( x ) => ( {
					id: S.catalog.kind === 'type' ? x.type_id : x.unit_id,
					slug: x.slug,
					name: S.catalog.kind === 'type' ? typeName( x ) : x.name,
					max_guests: x.max_guests,
					available: !! x.available,
					reason: x.reason,
					rooms_free: S.catalog.kind === 'type' ? x.rooms_free : null,
					rooms_total: S.catalog.kind === 'type' ? x.rooms_total : null,
					total: x.quote && x.quote.complete ? x.quote.total : null,
					min_nights: x.quote ? x.quote.min_nights : null,
				} ) );
				S.search = s;
				S.choice = null;
				if ( btn || auto ) {
					// Solo le ricerche dell'ospite (bottone o date arrivate da un'altra pagina), non quelle ripetute dal modulo.
					const priced = S.results.filter( ( x ) => x.available && hasPrice( x ) );
					track( 'search', { search_term: s.in + '/' + s.out, check_in: s.in, check_out: s.out, nights: diffDays( s.in, s.out ), adults: s.adults, children: s.children, results: S.results.filter( ( x ) => x.available ).length } );
					if ( priced.length ) {
						track( 'view_item_list', { ecommerce: Object.assign( {}, LIST, { items: priced.map( ( x, i ) => gaItem( x, x.total, i ) ) } ) } );
					}
				}
				go( 'room', auto ? { focus: false } : {} );
			} catch ( e ) {
				if ( btn ) {
					btn.disabled = false;
					btn.textContent = t( 'search' );
					btn.focus(); // Il bottone si era disattivato con il fuoco sopra: senza questo la tastiera ripartirebbe dall'inizio della pagina.
				}
				const text = e.code === 'network' ? t( 'err_network' ) : 'it' === C.lang && e.status === 400 && e.message ? e.message : t( 'err_generic' );
				if ( box ) {
					box.replaceChildren( notice( text, 'error' ) );
				} else {
					S.notice = text; // Ricerca ripetuta da un altro passo: si torna alle date con il messaggio.
					go( 'dates', auto ? { replace: true, focus: false } : {} );
				}
			}
		}

		/**
		 * Calendario delle disponibilità: aiuta a scegliere le date (i campi restano il modo principale).
		 * Una notte è «tutto pieno» se nessuna tipologia (o alloggio) ha posto. Tastiera: frecce, Pagina su/giù,
		 * Inizio/Fine; un solo giorno alla volta è raggiungibile con Tab.
		 */
		function calendar( inD, outD, guests ) {
			const today = S.meta.today;
			const lastIn = addDays( today, S.meta.max_advance ); // Ultimo arrivo possibile.
			const lastDay = addDays( lastIn, S.meta.max_nights ); // Ultima partenza possibile.
			// Legenda solo quando le notti piene sono state davvero lette (oltre 12 alloggi o con un errore non ci sono).
			const legend = el( 'p', { class: 'sb-bk__legend', hidden: true }, el( 'span', { class: 'sb-bk__swatch', 'aria-hidden': 'true' } ), t( 'cal_full' ) );
			let view = ( isDate( inD.value ) ? inD.value : today ).slice( 0, 8 ) + '01';
			let focus = isDate( inD.value ) ? inD.value : today;
			const STALE = 5 * 60 * 1000;
			let started = false; // Il calendario legge le notti piene alla prima interazione o quando entra nello schermo.
			let inflight = '';
			// Insieme cumulativo delle notti piene già lette, per numero di ospiti. Con l'età non si cancella: dopo 5 minuti resta
			// valido e loadFull() ne chiede un aggiornamento in background (ridisegna quando arriva).
			const store = () => {
				const g = guests();
				if ( S.cal.g !== g ) {
					S.cal = { g, full: new Set(), loaded: new Set(), at: Date.now() };
				}
				return S.cal;
			};
			const msg = el( 'p', { class: 'sb-bk__help', 'aria-live': 'polite' } );
			const months = el( 'div', { class: 'sb-bk__months' } );
			const prev = el( 'button', { type: 'button', class: 'sb-bk__nav', 'aria-label': t( 'cal_prev' ), text: '‹' } );
			const next = el( 'button', { type: 'button', class: 'sb-bk__nav', 'aria-label': t( 'cal_next' ), text: '›' } );
			const node = el(
				'div',
				{ class: 'sb-bk__cal', role: 'group', 'aria-label': t( 'calendar' ) },
				el( 'div', { class: 'sb-bk__calhead' }, el( 'p', { class: 'sb-bk__caltitle', text: t( 'calendar' ) } ), el( 'div', {}, prev, next ) ),
				el( 'p', { class: 'sb-bk__help', text: t( 'cal_hint' ) } ),
				months,
				legend,
				msg
			);
			const weekdays = [];
			for ( let i = 0; i < 7; i++ ) {
				weekdays.push( fmt( addDays( '2024-01-01', i ), { weekday: 'short' } ) ); // 1/1/2024 era lunedì.
			}
			const visible = () => ( months.children[ 1 ] && months.children[ 1 ].offsetParent !== null ? 2 : 1 );
			const off = ( d ) => d < today || d > lastDay;

			function draw( keepFocus ) {
				const a = inD.value;
				const b = outD.value;
				const full = store().full;
				months.replaceChildren();
				for ( let m = 0; m < 2; m++ ) {
					const first = addMonths( view, m );
					const lead = ( parseDay( first ).getUTCDay() + 6 ) % 7;
					const days = diffDays( first, addMonths( first, 1 ) );
					const rows = [];
					let cells = [];
					for ( let i = 0; i < lead; i++ ) {
						cells.push( el( 'td' ) );
					}
					for ( let i = 0; i < days; i++ ) {
						const d = addDays( first, i );
						const states = [];
						if ( off( d ) ) {
							states.push( t( 'cal_is_off' ) );
						} else if ( full.has( d ) ) {
							states.push( t( 'cal_is_full' ) );
						}
						if ( d === a ) {
							states.push( t( 'cal_is_in' ) );
						}
						if ( d === b ) {
							states.push( t( 'cal_is_out' ) );
						}
						const cls = [ 'sb-bk__day' ];
						if ( off( d ) ) {
							cls.push( 'is-off' );
						} else if ( full.has( d ) ) {
							cls.push( 'is-full' );
						}
						if ( d === a || d === b ) {
							cls.push( 'is-sel' );
						} else if ( isDate( a ) && isDate( b ) && d > a && d < b ) {
							cls.push( 'is-range' );
						}
						if ( d === today ) {
							cls.push( 'is-today' );
						}
						cells.push(
							el(
								'td',
								{},
								el( 'button', {
									type: 'button',
									class: cls.join( ' ' ),
									'data-d': d,
									tabindex: d === focus ? '0' : '-1',
									'aria-disabled': off( d ) ? 'true' : null,
									'aria-pressed': d === a || d === b ? 'true' : 'false',
									'aria-label': [ fmt( d, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' } ) ].concat( states ).join( ', ' ),
									text: String( +d.slice( 8 ) ),
								} )
							)
						);
						if ( cells.length === 7 ) {
							rows.push( el( 'tr', {}, cells ) );
							cells = [];
						}
					}
					if ( cells.length ) {
						rows.push( el( 'tr', {}, cells ) );
					}
					months.append(
						el(
							'table',
							{ class: 'sb-bk__month' },
							el( 'caption', { text: fmt( first, { month: 'long', year: 'numeric' } ) } ),
							el( 'thead', {}, el( 'tr', {}, weekdays.map( ( w ) => el( 'th', { scope: 'col', text: w } ) ) ) ),
							el( 'tbody', {}, rows )
						)
					);
				}
				const hadFocus = document.activeElement;
				prev.disabled = view <= today.slice( 0, 8 ) + '01';
				next.disabled = view >= lastDay.slice( 0, 8 ) + '01';
				// Un bottone che si disattiva mentre ha il fuoco lo perderebbe: passa all'altro, o al giorno attivo.
				if ( ( hadFocus === prev && prev.disabled ) || ( hadFocus === next && next.disabled ) ) {
					const other = hadFocus === prev ? next : prev;
					const target = other.disabled ? months.querySelector( '[tabindex="0"]' ) : other;
					if ( target ) {
						target.focus();
					}
				}
				if ( keepFocus ) {
					const f = months.querySelector( '[data-d="' + focus + '"]' );
					if ( f ) {
						f.focus();
					}
				}
				// Notti piene più vecchie di 5 minuti: restano mostrate e si chiede un aggiornamento in background.
				if ( started && Date.now() - S.cal.at > STALE ) {
					loadFull();
				}
			}

			async function loadFull() {
				const items = S.catalog.items;
				const from = view < today ? today : view;
				const to = addMonths( view, 2 );
				if ( ! started || ! items.length || items.length > 12 || to <= from ) {
					return;
				}
				const st = store();
				if ( Date.now() - st.at > STALE ) {
					st.loaded.clear(); // Le notti già lette restano; si rileggono (a partire dalla finestra visibile).
					st.at = Date.now();
				}
				const key = from + '|' + to;
				legend.hidden = ! st.loaded.size;
				const token = st.g + '|' + key;
				if ( st.loaded.has( key ) || inflight === token ) {
					return;
				}
				inflight = token;
				try {
					const lists = await Promise.all(
						items.map( ( x ) => call( ( S.catalog.kind === 'type' ? 'types/' : 'units/' ) + x.id + '/busy', { query: { from, to, guests: S.catalog.kind === 'type' ? st.g : '' } } ).then( ( r ) => r.busy || [] ) )
					);
					if ( S.cal !== st ) {
						return; // Nel frattempo sono cambiati gli ospiti: questi dati non valgono più.
					}
					const count = new Map();
					lists.forEach( ( l ) => l.forEach( ( d ) => count.set( d, ( count.get( d ) || 0 ) + 1 ) ) );
					// Le notti dell'intervallo letto si riscrivono; quelle dei mesi già lasciati restano (un periodo può attraversarle).
					for ( let x = from; x < to; x = addDays( x, 1 ) ) {
						st.full.delete( x );
					}
					[ ...count ].filter( ( [ , n ] ) => n === items.length ).forEach( ( [ d ] ) => st.full.add( d ) );
					st.loaded.add( key );
					legend.hidden = false;
					draw( months.contains( document.activeElement ) );
				} catch ( e ) {
					// Senza i dati il calendario resta utile per scegliere le date.
				} finally {
					if ( inflight === token ) {
						inflight = '';
					}
				}
			}

			/** Prima interazione o ingresso nello schermo: da qui in poi il calendario legge le notti piene. */
			function start() {
				started = true;
				loadFull();
			}

			function show( d, keepFocus ) {
				focus = d;
				const first = view;
				const lastShown = addMonths( view, visible() );
				if ( d < first ) {
					view = d.slice( 0, 8 ) + '01';
				} else if ( d >= lastShown ) {
					view = addMonths( d.slice( 0, 8 ) + '01', 1 - visible() );
				}
				draw( keepFocus );
				start();
			}

			function pick( d ) {
				msg.textContent = '';
				if ( off( d ) ) {
					return;
				}
				const a = inD.value;
				if ( ! isDate( a ) || isDate( outD.value ) || d <= a ) {
					if ( d > lastIn ) {
						msg.textContent = t( 'err_too_far' );
						return;
					}
					if ( store().full.has( d ) ) {
						msg.textContent = t( 'cal_gap' );
						return;
					}
					inD.value = d;
					outD.value = '';
				} else {
					for ( let x = a; x < d; x = addDays( x, 1 ) ) {
						if ( store().full.has( x ) ) {
							msg.textContent = t( 'cal_gap' );
							return;
						}
					}
					if ( diffDays( a, d ) > S.meta.max_nights ) {
						msg.textContent = t( 'err_too_long', { n: S.meta.max_nights } );
						return;
					}
					outD.value = d;
				}
				focus = d;
				draw( true );
			}

			months.addEventListener( 'click', ( e ) => {
				const b = e.target.closest( '[data-d]' );
				if ( b ) {
					pick( b.getAttribute( 'data-d' ) );
				}
			} );
			months.addEventListener( 'keydown', ( e ) => {
				const b = e.target.closest( '[data-d]' );
				if ( ! b ) {
					return;
				}
				const d = b.getAttribute( 'data-d' );
				const wd = ( parseDay( d ).getUTCDay() + 6 ) % 7;
				const moves = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7, Home: -wd, End: 6 - wd };
				let n = null;
				if ( e.key in moves ) {
					n = addDays( d, moves[ e.key ] );
				} else if ( e.key === 'PageUp' || e.key === 'PageDown' ) {
					n = addMonths( d, e.key === 'PageUp' ? -1 : 1 ).slice( 0, 8 ) + String( Math.min( +d.slice( 8 ), 28 ) ).padStart( 2, '0' );
				}
				if ( n ) {
					e.preventDefault();
					show( n, true );
				}
			} );
			prev.addEventListener( 'click', () => {
				view = addMonths( view, -1 );
				focus = view < today ? today : view;
				draw( false );
				start();
			} );
			next.addEventListener( 'click', () => {
				view = addMonths( view, 1 );
				focus = view;
				draw( false );
				start();
			} );
			[ inD, outD ].forEach( ( x ) =>
				x.addEventListener( 'change', () => {
					msg.textContent = '';
					if ( x === inD && isDate( inD.value ) && isDate( outD.value ) && outD.value <= inD.value ) {
						outD.value = '';
					}
					// Mentre si scrive l'anno a mano il campo passa per date come 0002-01-25: il calendario le ignora.
					if ( isDate( x.value ) && ! off( x.value ) ) {
						show( x.value, false );
					} else {
						draw( false );
					}
				} )
			);
			draw( false );
			if ( 'IntersectionObserver' in window ) {
				const io = new window.IntersectionObserver(
					( entries ) => {
						if ( entries.some( ( x ) => x.isIntersecting ) ) {
							io.disconnect();
							start();
						}
					},
					{ rootMargin: '200px' }
				);
				io.observe( node );
			} else {
				start();
			}
			return {
				node,
				start,
				reload() {
					draw( false ); // Con un altro numero di ospiti le notti piene lette prima non valgono più.
					start();
				},
			};
		}

		// ---- Passo 2: camere ---------------------------------------------------------------

		function drawRoom( section ) {
			const s = S.search;
			const guests = s.adults + s.children;
			const pref = Q.get( 'tipo' ) || Q.get( 'camera' ) || Q.get( 'type' ) || '';
			const list = S.results.slice().sort( ( a, b ) => ( b.available - a.available ) || ( ( b.slug === pref ) - ( a.slug === pref ) ) );
			const free = list.filter( ( x ) => x.available );
			const range = s.open ? fmt( s.in, D_MED ) : fmt( s.in, { day: 'numeric', month: 'short' } ) + ' – ' + fmt( s.out, D_MED );
			const nights = s.open ? 0 : diffDays( s.in, s.out );
			let title = 'open_title';
			if ( ! s.open ) {
				title = free.length ? plural( S.catalog.kind === 'type' ? 'results_types' : 'results_units', free.length ) : t( 'results_none' );
			}
			put( section,
				el( 'h2', { class: 'sb-bk__h', tabindex: '-1', text: s.open ? t( 'open_title' ) : title } ),
				el( 'p', { class: 'sb-bk__sub' }, [ range, nights ? plural( 'night', nights ) : '', plural( 'guest', guests ) ].filter( Boolean ).join( ' · ' ), ' ', button( t( 'change_dates' ), () => go( 'dates' ) ) ),
				S.notice ? notice( S.notice, 'error' ) : null,
				s.open ? el( 'p', { class: 'sb-bk__help', text: t( 'open_note' ) } ) : null
			);
			S.notice = '';
			if ( ! free.length ) {
				const tooBig = list.length && list.every( ( x ) => x.reason === 'ospiti' );
				put( section,
					el(
						'div',
						{ class: 'sb-bk__empty' },
						el( 'p', { text: tooBig ? t( 'empty_guests', { n: guests } ) : t( 'empty' ) } ),
						el( 'p', { class: 'sb-bk__actions' }, button( t( 'change_dates' ), () => go( 'dates' ), 'wp-element-button sb-bk__btn' ), contacts() )
					)
				);
			}
			put( section, el( 'ul', { class: 'sb-bk__cards' }, list.map( ( x ) => card( x, pref, guests, nights ) ) ) );
			say( s.open ? t( 'open_title' ) : title );
		}

		function card( x, pref, guests, nights ) {
			let reason = '';
			if ( ! x.available ) {
				reason = {
					ospiti: t( 'reason_guests', { n: guests } ),
					soggiorno_minimo: t( 'reason_min', { n: x.min_nights } ),
					senza_tariffa: t( 'reason_rate' ),
				}[ x.reason ] || t( 'reason_busy' );
			}
			let link = null;
			// Scheda della tipologia: indirizzo proprio (roomUrls, per le pagine tradotte), altrimenti dalla pagina delle camere.
			const own = x.slug && C.roomUrls && typeof C.roomUrls === 'object' && Object.prototype.hasOwnProperty.call( C.roomUrls, x.slug ) ? C.roomUrls[ x.slug ] : '';
			if ( own || ( C.roomsUrl && x.slug ) ) {
				const href = own || ( C.roomsUrl.includes( '{slug}' ) ? C.roomsUrl.replace( '{slug}', encodeURIComponent( x.slug ) ) : C.roomsUrl + '#' + encodeURIComponent( x.slug ) );
				link = el( 'a', { class: 'sb-bk__link', href, text: t( 'see_room' ) } );
			}
			const price = [];
			// Con la sola modalità «pagamento» una camera senza prezzo non si prenota online: si contatta la struttura.
			const callOnly = x.available && ! x.priceless && ! hasPrice( x ) && payOnly();
			if ( x.available && ! x.priceless ) {
				if ( hasPrice( x ) ) {
					price.push( el( 'p', { class: 'sb-bk__total', text: t( 'price_total', { total: eur( x.total ) } ) } ), el( 'p', { class: 'sb-bk__help', text: t( 'price_night', { price: eur( Math.round( x.total / nights ) ) } ) } ) );
				} else {
					price.push( el( 'p', { class: 'sb-bk__help', text: t( callOnly ? 'pay_price_call' : 'price_on_request' ) } ) );
				}
			}
			return el(
				'li',
				{ class: 'sb-bk__card' + ( x.available ? '' : ' is-off' ) + ( pref && x.slug === pref ? ' is-pref' : '' ) },
				el(
					'div',
					{ class: 'sb-bk__cardtext' },
					pref && x.slug === pref ? el( 'p', { class: 'sb-bk__pref', text: t( 'preferred' ) } ) : null,
					el( 'h3', { class: 'sb-bk__name', text: x.name } ),
					el( 'p', { class: 'sb-bk__help', text: t( 'up_to', { n: x.max_guests } ) } ),
					x.available && x.rooms_total > 1 && x.rooms_free >= 1 && x.rooms_free <= 2 && x.rooms_free < x.rooms_total ? el( 'p', { class: 'sb-bk__last', text: t( x.rooms_free === 1 ? 'last_one' : 'last_two' ) } ) : null,
					reason ? el( 'p', { class: 'sb-bk__reason', text: reason } ) : null,
					link
				),
				x.available
					? el(
						'div',
						{ class: 'sb-bk__cardprice' },
						price,
						callOnly
							? contacts()
							: el( 'button', {
								type: 'button',
								class: 'wp-element-button sb-bk__btn',
								text: t( 'choose' ),
								'aria-label': t( 'choose_label', { name: x.name } ),
								onclick: () => {
									S.choice = x;
									track( 'select_item', { ecommerce: Object.assign( {}, LIST, { items: [ gaItem( x, hasPrice( x ) ? x.total : null ) ] } ) } );
									go( 'details' );
								},
							} )
					)
					: null
			);
		}

		// ---- Passo 3: dati e consensi -------------------------------------------------------

		function summary() {
			const s = S.search;
			const x = S.choice;
			const rows = [
				[ t( 'room' ), x.name ],
				[ t( 'check_in' ), fmt( s.in, D_LONG ) ],
				[ t( 'check_out' ), s.open ? t( 'to_be_agreed' ) : fmt( s.out, D_LONG ) ],
			];
			if ( ! s.open ) {
				rows.push( [ t( 'nights' ), String( diffDays( s.in, s.out ) ) ] );
			}
			rows.push( [ t( 'guests' ), plural( 'guest', s.adults + s.children ) ] );
			if ( ! s.open ) {
				rows.push( [ t( 'total' ), x.total !== null && x.total !== undefined ? eur( x.total ) : t( 'to_be_confirmed' ) ] );
			}
			return el(
				'aside',
				{ class: 'sb-bk__summary', 'aria-label': t( 'summary' ) },
				el( 'p', { class: 'sb-bk__sumtitle', text: t( 'summary' ) } ),
				el( 'dl', {}, rows.map( ( [ k, v ] ) => el( 'div', {}, el( 'dt', { text: k } ), el( 'dd', { text: v } ) ) ) ),
				'payment' === S.step ? null : el( 'p', { class: 'sb-bk__help', text: s.open ? t( 'open_hold_note' ) : flow().includes( 'payment' ) ? t( 'pay_hold_note' ) : t( 'hold_note', { hours: S.meta.hold_hours } ) } ),
				button( t( 'edit' ), () => go( 'room' ) )
			);
		}

		function drawDetails( section ) {
			const d = S.details;
			const first = el( 'input', { type: 'text', class: 'sb-bk__input', autocomplete: 'given-name', maxlength: 100, required: true, value: d.first_name || '' } );
			const last = el( 'input', { type: 'text', class: 'sb-bk__input', autocomplete: 'family-name', maxlength: 100, required: true, value: d.last_name || '' } );
			const email = el( 'input', { type: 'email', class: 'sb-bk__input', autocomplete: 'email', maxlength: 190, required: !! C.requireEmail, value: d.email || '' } );
			const phone = el( 'input', { type: 'tel', class: 'sb-bk__input', autocomplete: 'tel', maxlength: 40, required: true, value: d.phone || '' } );
			let arrival = null;
			if ( C.arrivalTimes && C.arrivalTimes.length ) {
				arrival = el( 'select', { class: 'sb-bk__input' }, el( 'option', { value: '', text: t( 'arrival_none' ) } ), C.arrivalTimes.map( ( x ) => el( 'option', { value: x, text: x } ) ) );
				arrival.value = d.arrival || '';
			}
			const notes = el( 'textarea', { class: 'sb-bk__input', rows: 3, maxlength: 1800, value: d.notes || '' } );
			// Pagina delle condizioni: quella del blocco, altrimenti quella delle impostazioni letta dal biglietto (fresca anche con la pagina in cache).
			const termsLink = C.termsOwn || ( S.meta && S.meta.terms_url ) || C.termsUrl || '';
			const termsOn = !! ( termsLink || S.meta.terms_required ); // Condizioni: se c'è la pagina o se il server le impone.
			const terms = termsOn ? el( 'input', { type: 'checkbox', checked: !! d.terms } ) : null;
			const privacy = el( 'input', { type: 'checkbox', checked: !! d.privacy } );
			const news = C.newsletter ? el( 'input', { type: 'checkbox', checked: !! d.news } ) : null;
			// Campo trappola: nascosto fuori schermo, nome che i browser non compilano da soli.
			const trap = el( 'input', { type: 'text', name: 'sb_note_hp', tabindex: '-1', autocomplete: 'off', 'aria-hidden': 'true', value: '' } );
			// Con il pagamento attivo e la modalità «both», l'ospite sceglie qui come procedere (senza prezzo: solo richiesta).
			let choice = null;
			const both = payOn() && S.meta.mode === 'both' && ! S.search.open && hasPrice( S.choice );
			if ( both ) {
				const name = id( 'choice' );
				choice = el(
					'fieldset',
					{ class: 'sb-bk__fs' },
					el( 'legend', { text: t( 'choice' ) } ),
					[ [ 'pay', 'choice_pay' ], [ 'request', 'choice_request' ] ].map( ( [ v, k ] ) => check( el( 'input', { type: 'radio', name, value: v, checked: ( d.choice || 'pay' ) === v } ), t( k ) ) )
				);
			}
			const msg = el( 'div' );
			const willPay = () => flow().includes( 'payment' );
			const submit = primary( willPay() ? t( 'continue' ) : t( 'submit' ) );
			const form = el(
				'form',
				{ class: 'sb-bk__form', novalidate: true, autocomplete: 'off' },
				el(
					'div',
					{ class: 'sb-bk__grid' },
					field( t( 'first_name' ), first ),
					field( t( 'last_name' ), last ),
					field( t( 'email' ), email, t( 'email_help' ), ! C.requireEmail ),
					field( t( 'phone' ), phone, t( 'phone_help' ) )
				),
				arrival ? field( t( 'arrival' ), arrival, C.checkinNote || '', true ) : null,
				field( t( 'notes' ), notes, t( 'notes_help' ), true ),
				el(
					'fieldset',
					{ class: 'sb-bk__fs' },
					el( 'legend', { text: t( 'consents' ) } ),
					terms ? check( terms, linked( 'consent_terms', termsLink ) ) : null,
					check( privacy, linked( 'consent_privacy', C.privacyUrl ) ),
					news ? check( news, t( 'consent_newsletter', { site: C.site } ), t( 'newsletter_help' ) ) : null
				),
				el( 'div', { class: 'sb-bk__trap', 'aria-hidden': 'true' }, el( 'label', { for: trap.id = id( 'hp' ), text: 'Note' } ), trap ),
				choice,
				msg,
				el( 'div', { class: 'sb-bk__actions' }, submit, button( t( 'back' ), () => ( main ? window.history.back() : go( 'room' ) ) ) )
			);
			if ( choice ) {
				choice.addEventListener( 'change', () => {
					S.details.choice = choice.querySelector( 'input:checked' ).value;
					submit.textContent = willPay() ? t( 'continue' ) : t( 'submit' );
					section.querySelectorAll( '.sb-bk__summary .sb-bk__help' ).forEach( ( n ) => {
						n.textContent = willPay() ? t( 'pay_hold_note' ) : t( 'hold_note', { hours: S.meta.hold_hours } );
					} );
				} );
			}
			const keep = () => {
				Object.assign( S.details, {
					first_name: first.value,
					last_name: last.value,
					email: email.value,
					phone: phone.value,
					arrival: arrival ? arrival.value : '',
					notes: notes.value,
					terms: terms ? terms.checked : false,
					privacy: privacy.checked,
					news: news ? news.checked : false,
				} );
			};
			form.addEventListener( 'input', keep );
			form.addEventListener( 'change', keep );
			// Riepilogo prima del modulo anche nel DOM (lettori di schermo e tastiera); a lato su schermi larghi.
			put( section, heading( 'details_title' ), S.notice ? notice( S.notice, 'error' ) : null, el( 'div', { class: 'sb-bk__cols' }, summary(), form ) );
			S.notice = '';
			// Un errore di un campo arrivato al passo del pagamento: si mostra qui, accanto al campo.
			const inputs = { first_name: first, last_name: last, email, phone, consent_privacy: privacy, consent_terms: terms };
			if ( S.fieldErr ) {
				const k = S.fieldErr;
				S.fieldErr = '';
				if ( inputs[ k ] ) {
					fieldError( inputs[ k ], t( FIELD_TEXT[ k ] ) );
					msg.replaceChildren( notice( t( 'err_summary' ), 'error' ) );
					window.setTimeout( () => inputs[ k ].focus(), 0 ); // Dopo go(), che porta il fuoco sul titolo.
				}
			}

			form.addEventListener( 'submit', async ( e ) => {
				e.preventDefault();
				keep();
				msg.replaceChildren();
				let bad = null;
				const fail = ( input, text ) => {
					fieldError( input, text );
					bad = bad || input;
				};
				[ first, last, email, phone, privacy ].concat( terms ? [ terms ] : [] ).forEach( ( x ) => fieldError( x, '' ) );
				if ( ! first.value.trim() ) {
					fail( first, t( 'err_required' ) );
				}
				if ( ! last.value.trim() ) {
					fail( last, t( 'err_required' ) );
				}
				const mail = email.value.trim();
				if ( mail && ! /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test( mail ) ) {
					fail( email, t( 'err_email' ) );
				} else if ( ! mail && C.requireEmail ) {
					fail( email, t( 'err_required' ) );
				}
				if ( ! phone.value.trim() ) {
					fail( phone, t( 'err_required' ) );
				} else if ( phone.value.replace( /\D/g, '' ).length < 8 ) {
					fail( phone, t( 'err_phone' ) );
				}
				// Un messaggio per casella: quella già spuntata non si nomina (il testo unico solo se mancano tutte e due).
				const both = terms && ! terms.checked && ! privacy.checked;
				if ( terms && ! terms.checked ) {
					fail( terms, both ? t( 'err_consents' ) : t( 'err_terms' ) );
				}
				if ( ! privacy.checked ) {
					fail( privacy, both ? t( 'err_consents' ) : t( 'err_privacy' ) );
				}
				if ( bad ) {
					msg.replaceChildren( notice( t( 'err_summary' ), 'error' ) );
					bad.focus();
					return;
				}
				if ( willPay() ) {
					// La richiesta parte dal passo del pagamento, quando l'ospite sceglie quanto pagare.
					S.details.trap = trap.value;
					track( 'begin_checkout', { ecommerce: { currency: 'EUR', value: euro( S.choice.total ), items: [ gaItem( S.choice, S.choice.total ) ] } } );
					go( 'payment' );
					return;
				}
				await send( submit, msg, trap.value, { first_name: first, last_name: last, email, phone, consent_privacy: privacy, consent_terms: terms } );
			} );
		}

		/** Testi degli errori dei campi che il server segnala (data.field), in italiano e in inglese. */
		const FIELD_TEXT = {
			first_name: 'err_required',
			last_name: 'err_required',
			email: 'err_email',
			phone: 'err_phone',
			consent_privacy: 'err_privacy',
			consent_terms: 'err_terms',
		};

		/**
		 * Invia la richiesta. Dopo ogni invio che arriva alla creazione si chiede un biglietto nuovo.
		 * Con `pay` (deposit | full) la richiesta nasce in sospeso e l'ospite va alla pagina di pagamento.
		 */
		async function send( btn, msg, trap, fields, retried, pay ) {
			const s = S.search;
			const d = S.details;
			const label = btn.textContent;
			btn.disabled = true;
			btn.textContent = t( 'sending' );
			const restore = () => {
				btn.disabled = false;
				btn.textContent = label;
			};
			try {
				if ( Date.now() - S.ticketAt > 110 * 60 * 1000 ) {
					await newTicket(); // Biglietto vicino alla scadenza (2 ore): uno nuovo, poi il tempo minimo.
					await new Promise( ( r ) => window.setTimeout( r, 3200 ) );
				}
				const notes = [ d.arrival ? t( 'arrival_note', { time: d.arrival } ) : '', d.notes.trim() ].filter( Boolean ).join( '\n' );
				const body = {
					check_in: s.in,
					check_out: s.open ? '' : s.out,
					adults: s.adults,
					children: s.children,
					first_name: d.first_name.trim(),
					last_name: d.last_name.trim(),
					phone: d.phone.trim(),
					email: d.email.trim(),
					lang: C.lang,
					notes,
					consent_privacy: true,
					consent_terms: !! d.terms,
					consent_marketing: !! d.news,
					text_version: C.textVersion || '',
					origin: 'modulo',
					ticket: S.ticket,
					sb_note_hp: trap,
				};
				body[ S.catalog.kind === 'type' ? 'type' : 'unit' ] = S.choice.id;
				if ( pay ) {
					body.pay = pay;
					body.return_url = cleanUrl();
					const ids = gaIds();
					if ( ids ) {
						Object.assign( body, ids );
					}
					// Un tentativo precedente lasciato a metà in questa scheda: il server lo fa scadere (il gettone lo prova).
					const prev = loadPending();
					if ( prev && prev.code && prev.t ) {
						body.replace_code = prev.code;
						body.replace_t = prev.t;
					}
				}
				const r = await call( 'requests', { body } );
				// Invio riuscito: niente biglietto nuovo (la pagina non ne ha più bisogno); uno solo se si torna indietro.
				S.ticket = '';
				// Trappola antispam compilata: il server risponde «ricevuto» come sempre, ma per le statistiche non è un contatto.
				const human = '' === String( trap || '' ).trim();
				// Iscrizione alla newsletter: «sign_up» solo se è nuova (non per chi era già iscritto o aveva revocato).
				if ( human && r && true === r.newsletter ) {
					track( 'sign_up', { method: 'newsletter', form_name: 'prenotazione' } );
				}
				if ( pay ) {
					if ( ! r.pay || ! isPayUrl( r.pay.url ) ) {
						const err = new Error( t( 'pay_error' ) );
						err.code = 'sharp_booking_payment';
						throw err;
					}
					S.pay = { code: r.code, t: r.pay.t, kind: r.pay.kind, amount: r.pay.amount, name: d.first_name.trim(), email: body.email };
					const details = Object.assign( {}, d );
					delete details.trap;
					savePending( Object.assign( {}, S.pay, { search: S.search, details, choice: { id: S.choice.id, slug: S.choice.slug, name: S.choice.name, max_guests: S.choice.max_guests, total: S.choice.total } } ) );
					msg.replaceChildren( notice( t( 'pay_redirect' ) ) );
					btn.textContent = t( 'pay_redirect' );
					track( 'add_payment_info', { ecommerce: { currency: 'EUR', value: euro( r.pay.amount ), payment_type: r.pay.kind === 'full' ? 'full' : 'deposit', items: [ gaItem( S.choice, S.choice.total ) ] } } );
					window.location.assign( r.pay.url ); // Il bottone resta fermo: la pagina sta cambiando.
					return;
				}
				S.sent = Object.assign( { name: d.first_name.trim(), email: body.email }, r );
				// currency e value sempre presenti (undefined senza prezzo): in Tag Manager non restano quelli di un evento precedente.
				const priced = hasPrice( S.choice ) && ! s.open;
				if ( human ) {
					track( 'generate_lead', { form_name: 'prenotazione', lead_source: 'sito', currency: priced ? 'EUR' : undefined, value: priced ? euro( S.choice.total ) : undefined } );
				}
				go( 'done' );
			} catch ( e ) {
				// «Troppo in fretta» o calendario occupato un istante: un nuovo tentativo, con il bottone ancora fermo.
				if ( ( e.code === 'sharp_booking_too_fast' || e.code === 'sharp_booking_retry' ) && ! retried ) {
					if ( e.code === 'sharp_booking_retry' ) {
						// Il 503 arriva dopo che il biglietto è stato usato: ne serve uno nuovo, poi il tempo minimo.
						try {
							await newTicket();
						} catch ( x ) {}
						await new Promise( ( r ) => window.setTimeout( r, 3200 ) );
					} else {
						await new Promise( ( r ) => window.setTimeout( r, 3500 ) ); // Biglietto non ancora usato: si riprova con lo stesso.
					}
					btn.textContent = label;
					return send( btn, msg, trap, fields, true, pay );
				}
				restore();
				// Un errore di compilazione (e.field) arriva prima dell'uso del biglietto: lo stesso vale ancora. Gli altri lo hanno consumato.
				if ( e.code !== 'network' && ! e.field ) {
					newTicket().catch( () => {} );
				}
				// Camera presa nel frattempo, o tipologia/alloggio non più prenotabili: di nuovo alle alternative.
				if ( [ 'sharp_booking_unavailable', 'sharp_booking_type', 'sharp_booking_unit' ].includes( e.code ) ) {
					S.notice = pay ? t( 'pay_unavailable' ) : t( 'err_unavailable' );
					search( S.search, null, null );
					return;
				}
				// Errore di un campo: accanto al campo, con il testo del modulo (in italiano e in inglese), e il fuoco lì.
				const fieldText = FIELD_TEXT[ e.field ];
				const input = fields && fields[ e.field ];
				if ( fieldText && input ) {
					fieldError( input, t( fieldText ) );
					msg.replaceChildren( notice( t( 'err_summary' ), 'error' ) );
					input.focus();
					return;
				}
				if ( fieldText && pay ) {
					S.fieldErr = e.field; // Dal passo del pagamento: il campo sta nel passo dei dati.
					go( 'details' );
					return;
				}
				const known = {
					network: 'err_network',
					sharp_booking_open_requests: 'err_open_requests',
					sharp_booking_open_holds: 'err_open_holds',
					sharp_booking_rate_limit: 'err_rate',
					sharp_booking_ticket: 'err_ticket',
					sharp_booking_payment: 'pay_error',
					sharp_booking_payment_off: 'pay_error',
					sharp_booking_price: 'err_price',
				}[ e.code ];
				let text = known ? t( known ) : t( 'err_generic' );
				if ( ! known && e.status === 400 ) {
					// Dati non accettati: in italiano il messaggio del server è già chiaro, in inglese ce n'è uno nostro.
					text = 'it' === C.lang && e.message ? e.message : t( 'err_check' );
				}
				const n = notice( text, 'error' );
				n.setAttribute( 'tabindex', '-1' );
				msg.replaceChildren( n, el( 'p', { class: 'sb-bk__actions' }, contacts() ) );
				n.focus();
			}
		}

		// ---- Passo del pagamento, ritorno da Stripe e conferma -------------------------------

		/**
		 * Quanto pagare (caparra o intero, se l'impostazione lo lascia scegliere) e «Paga»: la richiesta parte
		 * da qui con `pay`, nasce in sospeso e l'ospite va alla pagina di pagamento di Stripe.
		 */
		function drawPayment( section ) {
			const x = S.choice;
			if ( ! x || ! hasPrice( x ) ) {
				go( 'details', { replace: true } );
				return;
			}
			const pct = S.meta.deposit_percent;
			const deposit = Math.floor( ( x.total * pct + 50 ) / 100 ); // Come Payments::deposit sul server.
			const mode = S.meta.pay_amount;
			let kind = 'choice' === mode ? S.details.kind || 'deposit' : 'full' === mode ? 'full' : 'deposit';
			const vars = { percent: pct, deposit: eur( deposit ), total: eur( x.total ) };
			const explain = el( 'p', { class: 'sb-bk__lead' } );
			const msg = el( 'div' );
			const btn = primary( '' );
			const sync = () => {
				explain.textContent = t( 'full' === kind ? 'pay_explain_full' : 'pay_explain_deposit', vars );
				btn.textContent = t( 'pay_button', { amount: eur( 'full' === kind ? x.total : deposit ) } );
			};
			let choiceBox = null;
			if ( 'choice' === mode ) {
				const name = id( 'kind' );
				choiceBox = el(
					'fieldset',
					{ class: 'sb-bk__fs' },
					el( 'legend', { class: 'sb-bk__sr', text: t( 'pay_title_choice' ) } ),
					[ [ 'deposit', 'pay_opt_deposit' ], [ 'full', 'pay_opt_full' ] ].map( ( [ v, k ] ) => check( el( 'input', { type: 'radio', name, value: v, checked: kind === v } ), t( k, vars ) ) )
				);
				choiceBox.addEventListener( 'change', () => {
					kind = choiceBox.querySelector( 'input:checked' ).value;
					S.details.kind = kind;
					sync();
				} );
			}
			sync();
			const form = el(
				'form',
				{ class: 'sb-bk__form', novalidate: true },
				choiceBox,
				explain,
				el( 'p', { class: 'sb-bk__help', text: t( 'pay_hold', { minutes: S.meta.pay_minutes } ) } ),
				el( 'p', { class: 'sb-bk__help', text: t( 'pay_secure' ) } ),
				msg,
				el( 'div', { class: 'sb-bk__actions' }, btn, button( t( 'back' ), () => ( main ? window.history.back() : go( 'details' ) ) ) )
			);
			const title = 'choice' === mode ? 'pay_title_choice' : 'full' === kind ? 'pay_title_full' : 'pay_title_deposit';
			put( section, heading( title ), S.notice ? notice( S.notice, 'error' ) : null, el( 'div', { class: 'sb-bk__cols' }, summary(), form ) );
			S.notice = '';
			form.addEventListener( 'submit', ( e ) => {
				e.preventDefault();
				if ( ! btn.disabled ) {
					send( btn, msg, S.details.trap || '', null, false, kind );
				}
			} );
		}

		/** Torna alla ricerca con le date e i dati di prima (il tentativo di pagamento è chiuso). */
		function restart() {
			S.pay = null;
			S.paid = null;
			S.sent = null;
			clearPending();
			clearRet();
			if ( S.search && ! S.search.open && S.catalog ) {
				search( S.search, null, null );
			} else {
				go( 'dates' );
			}
		}

		/** Fine del tentativo (scaduto, camera presa dopo il pagamento): messaggio e, se serve, «Ricomincia». */
		function payEnd( section, key, again ) {
			clearRet();
			const n = notice( t( key ), again ? 'error' : '' );
			n.setAttribute( 'tabindex', '-1' );
			section.replaceChildren( heading( 'step_payment' ), n, el( 'p', { class: 'sb-bk__actions' }, again ? button( t( 'pay_restart' ), restart, 'wp-element-button sb-bk__btn' ) : null, contacts() ) );
			n.focus();
			say( t( key ) );
		}

		/** Ritorno da Stripe dopo il pagamento: si interroga lo stato finché arriva la conferma (webhook o controllo). */
		function drawChecking( section ) {
			const box = el( 'div', { role: 'status' }, el( 'p', { class: 'sb-bk__lead', text: t( 'pay_checking' ) } ) );
			put( section, heading( 'step_payment' ), box );
			const started = Date.now();
			let slow = false;
			const tick = async () => {
				if ( ! section.isConnected ) {
					return;
				}
				let r = null;
				try {
					r = await call( 'payments/status', { query: { code: S.pay.code, t: S.pay.t, session_id: S.pay.session || '' } } );
				} catch ( e ) {
					if ( e.status === 404 ) {
						payEnd( section, 'pay_expired', true );
						return;
					}
				}
				if ( ! section.isConnected ) {
					return;
				}
				const st = r ? r.status : '';
				if ( 'paid' === st || 'confirmed' === st ) {
					// ga_sent: il server l'ha già mandato a GA4 (l'ospite torna tardi): qui non si ripete.
					if ( r.code && r.paid > 0 && ! r.ga_sent && trackedOnce( r.code ) ) {
						const slug = r.type || ( S.choice && S.choice.slug ) || '';
						track( 'purchase', { ecommerce: {
							transaction_id: r.code,
							value: euro( r.paid ),
							currency: 'EUR',
							payment_type: r.kind === 'full' ? 'full' : 'deposit',
							booking_total: euro( r.total ),
							items: [ { item_id: slug, item_name: String( r.room || '' ), item_category: 'Camera', price: euro( r.paid ), quantity: 1 } ],
						} } );
					}
					S.paid = r;
					S.sent = { code: r.code };
					clearPending();
					clearRet();
					go( 'done', { replace: true } );
					return;
				}
				if ( 'processing' === st ) {
					S.sent = { code: r.code };
					clearPending();
					clearRet();
					box.replaceChildren( el( 'p', { class: 'sb-bk__lead', text: t( 'pay_processing' ) } ), el( 'p', { class: 'sb-bk__actions' }, contacts() ) );
					say( t( 'pay_processing' ) );
					return;
				}
				if ( 'expired' === st || 'failed' === st ) {
					payEnd( section, 'failed' === st ? 'pay_failed' : 'pay_expired', true );
					return;
				}
				if ( 'late' === st ) {
					clearPending();
					clearRet();
					payEnd( section, 'pay_late', false );
					return;
				}
				const age = Date.now() - started;
				if ( age > 45000 && ! slow ) {
					slow = true;
					box.append( el( 'p', { text: t( 'pay_slow' ) } ), el( 'p', { class: 'sb-bk__actions' }, contacts() ) );
				}
				if ( age < 10 * 60000 ) {
					window.setTimeout( tick, age < 30000 ? 2000 : 6000 );
				}
			};
			tick();
		}

		/** Ritorno da Stripe senza pagare: «riprova» (stessa pagina di pagamento) o «modifica» (il tentativo scade). */
		function drawCancelled( section ) {
			const msg = el( 'div', { 'aria-live': 'polite' } );
			const g = { code: S.pay.code, t: S.pay.t };
			const retry = primary( t( 'pay_retry' ), 'button' );
			const change = button( t( 'pay_change' ) );
			const busy = ( on ) => {
				retry.disabled = on;
				change.disabled = on;
			};
			retry.addEventListener( 'click', async () => {
				busy( true );
				msg.replaceChildren();
				try {
					const r = await call( 'payments/resume', { body: g } );
					if ( r.url && isPayUrl( r.url ) ) {
						msg.replaceChildren( notice( t( 'pay_redirect' ) ) );
						window.location.assign( r.url );
						return;
					}
					go( 'checking', { replace: true } ); // Già pagata (in un'altra scheda) o in corso: si legge lo stato.
				} catch ( e ) {
					busy( false );
					if ( e.status === 410 || e.status === 404 ) {
						payEnd( section, 'pay_expired', true );
						return;
					}
					msg.replaceChildren( notice( t( e.code === 'network' ? 'err_network' : 'pay_error' ), 'error' ) );
				}
			} );
			change.addEventListener( 'click', async () => {
				busy( true );
				try {
					const r = await call( 'payments/abandon', { body: g } );
					if ( r && [ 'paid', 'confirmed', 'processing' ].includes( r.status ) ) {
						go( 'checking', { replace: true } );
						return;
					}
				} catch ( e ) {
					if ( e.code === 'network' ) {
						busy( false );
						msg.replaceChildren( notice( t( 'err_network' ), 'error' ) );
						return;
					}
				}
				restart();
			} );
			put( section, heading( 'step_payment' ), notice( t( 'pay_cancelled' ) ), msg, el( 'p', { class: 'sb-bk__actions' }, retry, change, contacts() ) );
			say( t( 'pay_cancelled' ) );
		}

		function drawDone( section ) {
			if ( S.paid ) {
				drawPaid( section );
				return;
			}
			const r = S.sent;
			put( section,
				heading( 'done_title' ),
				r.code ? el( 'p', { class: 'sb-bk__lead', text: t( 'done_body', { name: r.name, code: r.code } ) } ) : null,
				r.email ? el( 'p', { text: t( 'done_email', { email: r.email } ) } ) : null,
				el( 'p', { text: t( 'done_next' ) } ),
				r.email && C.email ? el( 'p', { class: 'sb-bk__help', text: t( 'done_spam', { email: C.email } ) } ) : null,
				el( 'p', { class: 'sb-bk__actions' }, el( 'a', { class: 'wp-element-button sb-bk__btn', href: C.home || '/', text: t( 'back_home' ) } ), contacts() )
			);
			say( t( 'done_title' ) );
		}

		/** Camera confermata dal pagamento: codice, date, quanto è stato pagato e quanto resta (08, sezione 7). */
		function drawPaid( section ) {
			const r = S.paid;
			const name = S.pay && S.pay.name;
			const email = S.pay && S.pay.email;
			const stayText = isDate( r.check_in ) && isDate( r.check_out ) ? [ r.room, fmt( r.check_in, D_LONG ) + ' – ' + fmt( r.check_out, D_LONG ) ].filter( Boolean ).join( ' · ' ) : '';
			put( section,
				heading( 'paid_title' ),
				el( 'p', { class: 'sb-bk__lead', text: name ? t( 'paid_body', { name, code: r.code } ) : t( 'paid_body_anon', { code: r.code } ) } ),
				stayText ? el( 'p', { text: stayText } ) : null,
				r.paid > 0 ? el( 'p', { text: t( 'paid_summary', { paid: eur( r.paid ), due: r.due > 0 ? eur( r.due ) : t( 'paid_nothing' ) } ) } ) : null,
				C.checkinNote ? el( 'p', { class: 'sb-bk__help', text: C.checkinNote } ) : null,
				email ? el( 'p', { text: t( 'done_email', { email } ) } ) : null,
				email && C.email ? el( 'p', { class: 'sb-bk__help', text: t( 'done_spam', { email: C.email } ) } ) : null,
				el( 'p', { class: 'sb-bk__actions' }, el( 'a', { class: 'wp-element-button sb-bk__btn', href: C.home || '/', text: t( 'back_home' ) } ), contacts() )
			);
			say( t( 'paid_title' ) );
		}

		/**
		 * Ritorno da Stripe (?sb_pay=return|cancel&sb_code&sb_t[&session_id]): solo il primo modulo della pagina.
		 * I dati del tentativo (nome, email, date, camera) arrivano da sessionStorage se è la stessa scheda.
		 */
		function fromStripe( r ) {
			// Codice e gettone escono dall'indirizzo (cronologia, statistiche). Solo il controllo in corso resta in questa
			// scheda (per riprenderlo se la pagina si aggiorna); un pagamento interrotto no: si torna al modulo vuoto.
			if ( 'cancel' === r.what ) {
				clearRet();
			} else {
				saveRet( r );
			}
			try {
				window.history.replaceState( window.history.state, '', cleanUrl() );
			} catch ( e ) {}
			const p = loadPending();
			const mine = p && p.code === r.code ? p : null;
			S.pay = { code: r.code, t: r.t, session: r.session, kind: mine ? mine.kind : '', amount: mine ? mine.amount : 0, name: mine ? mine.name : '', email: mine ? mine.email : '' };
			if ( mine ) {
				S.search = mine.search || null;
				S.details = Object.assign( {}, mine.details || {} );
				S.choice = mine.choice || null;
			}
			go( 'cancel' === r.what ? 'cancelled' : 'checking', { replace: true } );
		}

		// La pagina tornata dalla cache del browser (Indietro dalla pagina di Stripe) era ferma su «ti stiamo portando…».
		if ( main ) {
			window.addEventListener( 'pageshow', ( e ) => {
				// Anche dal riquadro «riprova»: i bottoni erano rimasti fermi su «ti stiamo portando…».
				if ( e.persisted && S.pay && ( 'payment' === S.step || 'cancelled' === S.step ) ) {
					go( 'cancelled', { replace: true } );
				}
			} );
		}

		// ---- Avvio -------------------------------------------------------------------------

		let ret = null;
		if ( main && Q.get( 'sb_pay' ) && Q.get( 'sb_code' ) && Q.get( 'sb_t' ) ) {
			ret = { what: Q.get( 'sb_pay' ), code: Q.get( 'sb_code' ), t: Q.get( 'sb_t' ), session: Q.get( 'session_id' ) || '' };
		} else if ( main ) {
			ret = loadRet(); // Pagina aggiornata mentre si controllava il pagamento (l'indirizzo è già pulito).
		}
		/**
		 * Ricerca già fatta su un'altra pagina (?arrivo=…&partenza=…&adulti=…&bambini=…, anche check_in, check_out,
		 * adults, children): se le date sono valide per questo sito si mostrano subito le camere, e Indietro torna
		 * alle date già compilate. Altrimenti le date dell'indirizzo restano solo nei campi del passo 1. Più ospiti
		 * di quanti ne accoglie la camera più grande: nessuna ricerca (non si riduce il gruppo in silenzio), avviso
		 * al passo 1 con i contatti.
		 */
		const URL_KEYS = [ 'arrivo', 'partenza', 'adulti', 'bambini', 'check_in', 'check_out', 'adults', 'children' ];
		function urlSearch() {
			const a = Q.get( 'arrivo' ) || Q.get( 'check_in' ) || '';
			const b = Q.get( 'partenza' ) || Q.get( 'check_out' ) || '';
			const today = S.meta.today;
			if ( ! isDate( a ) || ! isDate( b ) || a < today || a > addDays( today, S.meta.max_advance ) || b <= a || diffDays( a, b ) > S.meta.max_nights ) {
				return null;
			}
			const max = maxGuests();
			const adults = Math.max( 1, Math.floor( +( Q.get( 'adulti' ) || Q.get( 'adults' ) ) ) || 2 );
			const children = Math.max( 0, Math.floor( +( Q.get( 'bambini' ) || Q.get( 'children' ) ) ) || 0 );
			if ( adults + children > max ) {
				S.notice = t( 'err_group', { max, n: adults + children } );
				S.noticeContacts = true;
				return null;
			}
			return { in: a, out: b, adults: adults, children: children, open: false };
		}

		function start() {
			const s = urlSearch();
			if ( ! s ) {
				go( 'dates', { replace: true, focus: false } );
				return;
			}
			if ( main ) {
				// Indietro dalle camere torna alle date. La ricerca esce dall'indirizzo: ricaricando (anche dopo il
				// pagamento, che torna qui) il modulo riparte vuoto e non dalla ricerca di prima.
				const u = new URL( window.location.href );
				URL_KEYS.forEach( ( k ) => u.searchParams.delete( k ) );
				window.history.replaceState( { sbk: 'dates' }, '', u.toString() );
			}
			search( s, null, null, true ); // Intanto resta il «Caricamento…».
		}

		Promise.all( [ newTicket(), loadCatalog() ] )
			.then( () => ( ret ? fromStripe( ret ) : start() ) )
			.catch( ( e ) => {
				app.replaceChildren( notice( e.code === 'network' ? t( 'err_network' ) : t( 'err_generic' ), 'error' ), el( 'p', { class: 'sb-bk__actions' }, contacts() ) );
			} );
	}
} )();
