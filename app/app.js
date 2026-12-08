'use strict';
/* Boekingsapp Lokeren — productversie als statische app.
   Geen build-stap, geen externe afhankelijkheden.
   Data wordt bewaard in localStorage (demo: alleen in deze browser). */

var LS_KEY = 'boekingsapp_lokeren_v1';

/* ---------------- hulpfuncties ---------------- */

function uid(prefix) {
  return prefix + '_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
}

function fmtDate(d) {
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
}

function parseDate(s) {
  var p = String(s).split('-');
  return new Date(+p[0], +p[1] - 1, +p[2]);
}

function todayStr() { return fmtDate(new Date()); }

function addDays(dateStr, n) {
  var d = parseDate(dateStr);
  d.setDate(d.getDate() + n);
  return fmtDate(d);
}

function timeToMin(t) {
  var p = String(t).split(':');
  return (+p[0]) * 60 + (+p[1]);
}

function minToTime(m) {
  return String(Math.floor(m / 60)).padStart(2, '0') + ':' + String(m % 60).padStart(2, '0');
}

function dayName(n) {
  return ['Zondag', 'Maandag', 'Dinsdag', 'Woensdag', 'Donderdag', 'Vrijdag', 'Zaterdag'][n];
}

function niceDate(dateStr) {
  var d = parseDate(dateStr);
  return dayName(d.getDay()) + ' ' + d.getDate() + '/' + (d.getMonth() + 1) + '/' + d.getFullYear();
}

function esc(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
    return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
  });
}

function eur(n) {
  n = Number(n) || 0;
  if (n === 0) return 'Gratis';
  var s = n.toFixed(2).replace('.', ',');
  if (s.slice(-3) === ',00') s = s.slice(0, -3);
  return '€' + s;
}

function typeLabel(t) {
  return { kapper: 'Kapper', schoonheidssalon: 'Schoonheidssalon', restaurant: 'Restaurant', andere: 'Andere' }[t] || t;
}

function statusLabel(s) {
  return { pending: 'In afwachting', confirmed: 'Bevestigd', cancelled: 'Geannuleerd' }[s] || s;
}

function digits(s) { return String(s || '').replace(/\D/g, ''); }

/* ---------------- voorbeelddata ---------------- */

function defaultHours() {
  return {
    '0': null,
    '1': { open: '09:00', close: '18:00' },
    '2': { open: '09:00', close: '18:00' },
    '3': { open: '09:00', close: '18:00' },
    '4': { open: '09:00', close: '18:00' },
    '5': { open: '09:00', close: '18:00' },
    '6': { open: '09:00', close: '17:00' }
  };
}

function seedData() {
  return {
    businesses: [
      {
        id: 'demo-schaar', demo: true, name: 'Kapsalon De Schaar', type: 'kapper',
        contact: 'Jan Peeters', email: 'info@kapsalondeschaar.be', phone: '09 123 45 67',
        address: 'Dorpstraat 12, 9160 Lokeren', hours: defaultHours(),
        services: [
          { id: 'demo-schaar-s1', name: 'Knippen heren', duration: 30, price: 25 },
          { id: 'demo-schaar-s2', name: 'Knippen dames', duration: 60, price: 45 },
          { id: 'demo-schaar-s3', name: 'Kleuren', duration: 90, price: 65 },
          { id: 'demo-schaar-s4', name: 'Baard trimmen', duration: 15, price: 12 }
        ]
      },
      {
        id: 'demo-modern', demo: true, name: 'Kapsalon Modern', type: 'kapper',
        contact: 'Sara De Vos', email: 'hallo@kapsalonmodern.be', phone: '09 234 56 78',
        address: 'Markt 8, 9160 Lokeren', hours: defaultHours(),
        services: [
          { id: 'demo-modern-s1', name: 'Knippen', duration: 45, price: 30 },
          { id: 'demo-modern-s2', name: 'Kinderknip (tot 12 jaar)', duration: 30, price: 18 },
          { id: 'demo-modern-s3', name: 'Brushing', duration: 30, price: 22 }
        ]
      },
      {
        id: 'demo-belle', demo: true, name: 'Salon Belle', type: 'schoonheidssalon',
        contact: 'Eline Martens', email: 'info@salonbelle.be', phone: '09 345 67 89',
        address: 'Stationsstraat 24, 9160 Lokeren', hours: defaultHours(),
        services: [
          { id: 'demo-belle-s1', name: 'Gezichtsbehandeling', duration: 60, price: 55 },
          { id: 'demo-belle-s2', name: 'Manicure', duration: 45, price: 30 },
          { id: 'demo-belle-s3', name: 'Pedicure', duration: 45, price: 35 }
        ]
      },
      {
        id: 'demo-tafel', demo: true, name: 'De Lokerse Tafel', type: 'restaurant',
        contact: 'Tom Vermeulen', email: 'reserveren@lokersetafel.be', phone: '09 456 78 90',
        address: 'Markt 15, 9160 Lokeren',
        hours: {
          '0': { open: '12:00', close: '21:00' },
          '1': null,
          '2': { open: '12:00', close: '22:00' },
          '3': { open: '12:00', close: '22:00' },
          '4': { open: '12:00', close: '22:00' },
          '5': { open: '12:00', close: '22:00' },
          '6': { open: '12:00', close: '22:00' }
        },
        services: [
          { id: 'demo-tafel-s1', name: 'Tafel voor 2 personen', duration: 90, price: 0 },
          { id: 'demo-tafel-s2', name: 'Tafel voor 4 personen', duration: 120, price: 0 }
        ]
      }
    ],
    bookings: []
  };
}

/* ---------------- opslag ---------------- */

function loadData() {
  try {
    var raw = localStorage.getItem(LS_KEY);
    if (raw) {
      var d = JSON.parse(raw);
      if (d && Array.isArray(d.businesses) && Array.isArray(d.bookings)) return d;
    }
  } catch (e) { /* beschadigde data: opnieuw zaaien */ }
  var seed = seedData();
  saveData(seed);
  return seed;
}

function saveData(d) {
  try { localStorage.setItem(LS_KEY, JSON.stringify(d)); } catch (e) { /* opslag vol of geblokkeerd */ }
}

function findBusiness(data, id) {
  for (var i = 0; i < data.businesses.length; i++) {
    if (data.businesses[i].id === id) return data.businesses[i];
  }
  return null;
}

function findService(business, id) {
  if (!business) return null;
  for (var i = 0; i < business.services.length; i++) {
    if (business.services[i].id === id) return business.services[i];
  }
  return null;
}

function findBooking(data, id) {
  for (var i = 0; i < data.bookings.length; i++) {
    if (data.bookings[i].id === id) return data.bookings[i];
  }
  return null;
}

/* ---------------- beschikbaarheid (zuivere functies) ---------------- */

function isSlotFree(bookings, businessId, dateStr, startMin, endMin) {
  return !bookings.some(function (b) {
    return b.businessId === businessId && b.date === dateStr && b.status !== 'cancelled' &&
      timeToMin(b.start) < endMin && startMin < timeToMin(b.end);
  });
}

/* Vrije starttijden voor één dienst op één dag, elke 30 minuten. */
function getSlotsForDay(business, bookings, service, dateStr) {
  if (!business || !service) return [];
  var h = business.hours[String(parseDate(dateStr).getDay())];
  if (!h) return [];
  var open = timeToMin(h.open), close = timeToMin(h.close);
  var slots = [];
  var isToday = dateStr === todayStr();
  var nowMin = 0;
  if (isToday) {
    var now = new Date();
    nowMin = now.getHours() * 60 + now.getMinutes() + 30; /* minstens 30 min vooruit */
  }
  for (var start = open; start + service.duration <= close; start += 30) {
    var end = start + service.duration;
    if (isToday && start < nowMin) continue;
    if (isSlotFree(bookings, business.id, dateStr, start, end)) {
      slots.push({ start: minToTime(start), end: minToTime(end) });
    }
  }
  return slots;
}

/* Eerste vrije plekken over alle zaken (optioneel gefilterd op type), gesorteerd op datum en tijd. */
function findFirstFree(businesses, bookings, type, days, count) {
  var results = [];
  var startDate = todayStr();
  for (var d = 0; d < days; d++) {
    var dateStr = addDays(startDate, d);
    businesses.forEach(function (b) {
      if (type && type !== 'alle' && b.type !== type) return;
      b.services.forEach(function (s) {
        getSlotsForDay(b, bookings, s, dateStr).forEach(function (slot) {
          results.push({ business: b, service: s, date: dateStr, start: slot.start, end: slot.end });
        });
      });
    });
  }
  results.sort(function (a, b) {
    if (a.date !== b.date) return a.date < b.date ? -1 : 1;
    return timeToMin(a.start) - timeToMin(b.start);
  });
  return results.slice(0, count);
}

/* ---------------- boekingen ---------------- */

function createBooking(data, input) {
  /* input: { businessId, serviceId, date, start, name, phone, email } */
  var business = findBusiness(data, input.businessId);
  var service = findService(business, input.serviceId);
  if (!business || !service) return { error: 'Zaak of dienst niet gevonden.' };
  var startMin = timeToMin(input.start);
  var endMin = startMin + service.duration;
  if (!isSlotFree(data.bookings, business.id, input.date, startMin, endMin)) {
    return { error: 'Dit moment is intussen bezet. Kies een ander moment.' };
  }
  var bk = {
    id: uid('bk'), businessId: business.id, serviceId: service.id,
    date: input.date, start: input.start, end: minToTime(endMin),
    name: input.name, phone: input.phone, email: input.email,
    status: 'pending', createdAt: new Date().toISOString()
  };
  data.bookings.push(bk);
  return { booking: bk };
}

function setBookingStatus(data, id, status) {
  var bk = findBooking(data, id);
  if (!bk) return false;
  bk.status = status;
  return true;
}

function cancelBooking(data, id) { return setBookingStatus(data, id, 'cancelled'); }

/* ---------------- UI-status ---------------- */

var state = {
  tab: 'boeken',
  businessId: null,
  serviceId: null,
  date: todayStr(),
  slot: null,
  dashboardBusinessId: null
};

function el(id) { return document.getElementById(id); }

function showTab(name) {
  state.tab = name;
  document.querySelectorAll('#tabs button').forEach(function (b) {
    b.classList.toggle('active', b.getAttribute('data-tab') === name);
  });
  document.querySelectorAll('.tab-panel').forEach(function (p) {
    p.classList.toggle('active', p.id === 'tab-' + name);
  });
  if (name === 'boeken') renderBusinessList();
  if (name === 'dashboard') renderDashboard();
  window.scrollTo(0, 0);
}

/* ---------------- Boeken ---------------- */

function renderBusinessList() {
  var data = loadData();
  var html = data.businesses.map(function (b) {
    return '<div class="card">' +
      '<h3>' + esc(b.name) +
      '<span class="badge type-' + esc(b.type) + '">' + esc(typeLabel(b.type)) + '</span>' +
      (b.demo ? '<span class="badge demo">Demo</span>' : '<span class="badge confirmed">Nieuw</span>') +
      '</h3>' +
      '<p class="muted">' + esc(b.address || '') + '<br>' +
      b.services.length + ' dienst(en) &middot; ' + esc(b.phone) + '</p>' +
      '<p>' + b.services.map(function (s) { return esc(s.name) + ' · ' + s.duration + ' min · ' + eur(s.price); }).join('<br>') + '</p>' +
      '<button data-action="select-business" data-id="' + esc(b.id) + '">Boek hier</button>' +
      '</div>';
  }).join('');
  el('business-list').innerHTML = html;
  el('booking-flow').innerHTML = '';
  state.businessId = null; state.serviceId = null; state.slot = null;
}

function renderBookingFlow() {
  var data = loadData();
  var b = findBusiness(data, state.businessId);
  if (!b) { el('booking-flow').innerHTML = ''; return; }
  var maxDate = addDays(todayStr(), 14);
  var html = '<div class="card"><h3>Boeken bij ' + esc(b.name) + '</h3>' +
    '<p><button class="secondary small" data-action="clear-business">&larr; Andere zaak kiezen</button></p>';

  if (b.services.length === 0) {
    html += '<p class="muted">Deze zaak heeft nog geen diensten. De zaak kan diensten toevoegen via het dashboard.</p></div>';
    el('booking-flow').innerHTML = html;
    return;
  }

  html += '<p><strong>1. Kies een dienst</strong></p>';
  html += b.services.map(function (s) {
    return '<button class="service-btn' + (state.serviceId === s.id ? ' selected' : '') + '" data-action="select-service" data-id="' + esc(s.id) + '">' +
      esc(s.name) + ' · ' + s.duration + ' min<span class="price">' + eur(s.price) + '</span></button>';
  }).join('');

  var service = findService(b, state.serviceId);
  if (service) {
    html += '<p><strong>2. Kies een dag</strong></p>' +
      '<div class="field"><input type="date" id="book-date" min="' + todayStr() + '" max="' + maxDate + '" value="' + esc(state.date) + '"></div>';
    var slots = getSlotsForDay(b, data.bookings, service, state.date);
    html += '<p><strong>3. Kies een tijdstip op ' + esc(niceDate(state.date)) + '</strong></p>';
    if (slots.length === 0) {
      html += '<p class="muted">Geen vrije plekken op deze dag. Kies een andere dag.</p>';
    } else {
      html += '<div class="slots">' + slots.map(function (s) {
        return '<button class="slot' + (state.slot === s.start ? ' selected' : '') + '" data-action="select-slot" data-start="' + esc(s.start) + '">' + esc(s.start) + ' – ' + esc(s.end) + '</button>';
      }).join('') + '</div>';
    }
    if (state.slot) {
      html += '<p style="margin-top:16px"><strong>4. Je gegevens</strong></p>' +
        '<form id="customer-form">' +
        '<div class="field"><label for="cust-name">Naam</label><input id="cust-name" type="text" required placeholder="Je naam"></div>' +
        '<div class="field"><label for="cust-phone">Telefoonnummer</label><input id="cust-phone" type="tel" required placeholder="bv. 0470 12 34 56"></div>' +
        '<div class="field"><label for="cust-email">E-mailadres</label><input id="cust-email" type="email" required placeholder="je@voorbeeld.be"></div>' +
        '<p class="muted">Je boekt: ' + esc(service.name) + ' bij ' + esc(b.name) + ' op ' + esc(niceDate(state.date)) + ' om ' + esc(state.slot) + ' (' + eur(service.price) + '). De zaak bevestigt je boeking.</p>' +
        '<button type="submit">Bevestig boeking</button></form>';
    }
  }
  html += '</div><div id="booking-result"></div>';
  el('booking-flow').innerHTML = html;
}

/* ---------------- Eerst vrij ---------------- */

function renderFirstFree(results) {
  var box = el('firstfree-results');
  if (!results) { box.innerHTML = ''; return; }
  if (results.length === 0) {
    box.innerHTML = '<div class="card"><p>Geen vrije plekken gevonden in de komende 14 dagen voor dit type. Probeer een ander type.</p></div>';
    return;
  }
  box.innerHTML = '<div class="card"><h3>Eerste vrije plekken</h3>' +
    results.map(function (r) {
      return '<div class="booking-row"><div class="info"><strong>' + esc(niceDate(r.date)) + ' om ' + esc(r.start) + ' – ' + esc(r.end) + '</strong><br>' +
        esc(r.service.name) + ' (' + r.service.duration + ' min · ' + eur(r.service.price) + ') bij ' + esc(r.business.name) +
        ' <span class="badge type-' + esc(r.business.type) + '">' + esc(typeLabel(r.business.type)) + '</span></div>' +
        '<div class="actions"><button class="small" data-action="book-firstfree" data-business="' + esc(r.business.id) + '" data-service="' + esc(r.service.id) + '" data-date="' + esc(r.date) + '" data-start="' + esc(r.start) + '">Boek deze plek</button></div></div>';
    }).join('') + '</div>';
}

/* ---------------- Mijn boekingen ---------------- */

function renderMyBookings(query) {
  var box = el('mybookings-results');
  var data = loadData();
  var q = String(query || '').trim().toLowerCase();
  if (!q) { box.innerHTML = ''; return; }
  var qDigits = digits(q);
  var found = data.bookings.filter(function (bk) {
    return (bk.email && bk.email.toLowerCase() === q) ||
      (qDigits && digits(bk.phone) === qDigits) ||
      (bk.phone && bk.phone.toLowerCase() === q);
  }).sort(function (a, b) {
    if (a.date !== b.date) return a.date < b.date ? -1 : 1;
    return timeToMin(a.start) - timeToMin(b.start);
  });
  if (found.length === 0) {
    box.innerHTML = '<div class="card"><p>Geen boekingen gevonden voor “' + esc(query) + '”. Controleer het telefoonnummer of e-mailadres waarmee je geboekt hebt.</p></div>';
    return;
  }
  box.innerHTML = '<div class="card"><h3>Je boekingen</h3>' + found.map(function (bk) {
    var b = findBusiness(data, bk.businessId);
    var s = findService(b, bk.serviceId);
    var canCancel = bk.status !== 'cancelled';
    return '<div class="booking-row"><div class="info"><strong>' + esc(niceDate(bk.date)) + ' om ' + esc(bk.start) + ' – ' + esc(bk.end) + '</strong> ' +
      '<span class="badge ' + esc(bk.status) + '">' + esc(statusLabel(bk.status)) + '</span><br>' +
      esc(s ? s.name : '') + ' bij ' + esc(b ? b.name : '') + '<br>' +
      '<span class="muted">Boeking: ' + esc(bk.id) + ' &middot; ' + esc(bk.name) + '</span></div>' +
      (canCancel ? '<div class="actions"><button class="small danger" data-action="cancel-booking" data-id="' + esc(bk.id) + '">Annuleren</button></div>' : '') +
      '</div>';
  }).join('') + '</div>';
}

/* ---------------- Dashboard ---------------- */

function renderDashboard() {
  var data = loadData();
  var select = el('dash-select');
  var current = state.dashboardBusinessId || (data.businesses[0] && data.businesses[0].id);
  select.innerHTML = data.businesses.map(function (b) {
    return '<option value="' + esc(b.id) + '"' + (b.id === current ? ' selected' : '') + '>' + esc(b.name) + ' (' + esc(typeLabel(b.type)) + ')' + (b.demo ? ' — demo' : '') + '</option>';
  }).join('');
  state.dashboardBusinessId = current;
  var b = findBusiness(data, current);
  var box = el('dashboard-content');
  if (!b) { box.innerHTML = '<div class="card"><p>Geen zaak gevonden. Meld eerst een zaak aan via “Voor zaken”.</p></div>'; return; }

  var upcoming = data.bookings.filter(function (bk) {
    return bk.businessId === b.id && bk.status !== 'cancelled' && bk.date >= todayStr();
  }).sort(function (a, c) {
    if (a.date !== c.date) return a.date < c.date ? -1 : 1;
    return timeToMin(a.start) - timeToMin(c.start);
  });
  var cancelled = data.bookings.filter(function (bk) {
    return bk.businessId === b.id && bk.status === 'cancelled';
  }).length;

  var html = '<div class="card"><h3>Komende boekingen (' + upcoming.length + ')</h3>';
  if (upcoming.length === 0) {
    html += '<p class="muted">Nog geen komende boekingen voor ' + esc(b.name) + '.' + (cancelled ? ' (' + cancelled + ' geannuleerd)' : '') + '</p>';
  } else {
    html += upcoming.map(function (bk) {
      var s = findService(b, bk.serviceId);
      return '<div class="booking-row"><div class="info"><strong>' + esc(niceDate(bk.date)) + ' om ' + esc(bk.start) + ' – ' + esc(bk.end) + '</strong> ' +
        '<span class="badge ' + esc(bk.status) + '">' + esc(statusLabel(bk.status)) + '</span><br>' +
        esc(s ? s.name : '') + ' — ' + esc(bk.name) + ' &middot; ' + esc(bk.phone) + ' &middot; ' + esc(bk.email) + '</div>' +
        '<div class="actions">' +
        (bk.status === 'pending' ? '<button class="small" data-action="confirm-booking" data-id="' + esc(bk.id) + '">Bevestigen</button>' : '') +
        '<button class="small danger" data-action="cancel-booking" data-id="' + esc(bk.id) + '">Annuleren</button>' +
        '</div></div>';
    }).join('');
    if (cancelled) html += '<p class="muted">' + cancelled + ' boeking(en) geannuleerd.</p>';
  }
  html += '</div>';

  /* Diensten */
  html += '<div class="card"><h3>Diensten</h3>';
  if (b.services.length === 0) {
    html += '<p class="muted">Nog geen diensten. Voeg hieronder je eerste dienst toe.</p>';
  } else {
    html += b.services.map(function (s) {
      var hasFuture = data.bookings.some(function (bk) {
        return bk.serviceId === s.id && bk.status !== 'cancelled' && bk.date >= todayStr();
      });
      return '<div class="booking-row"><div class="info"><strong>' + esc(s.name) + '</strong> &middot; ' + s.duration + ' min &middot; ' + eur(s.price) + '</div>' +
        '<div class="actions"><button class="small danger" data-action="delete-service" data-id="' + esc(s.id) + '"' + (hasFuture ? ' disabled title="Er zijn nog toekomstige boekingen voor deze dienst"' : '') + '>Verwijderen</button></div></div>';
    }).join('');
  }
  html += '<form id="service-form" style="margin-top:14px"><div class="field"><label for="svc-name">Naam van de dienst</label><input id="svc-name" type="text" required placeholder="bv. Knippen heren"></div>' +
    '<div class="field"><label for="svc-duration">Duur (minuten)</label><input id="svc-duration" type="number" min="5" max="480" step="5" required value="30"></div>' +
    '<div class="field"><label for="svc-price">Prijs (€)</label><input id="svc-price" type="number" min="0" step="0.5" required value="25"></div>' +
    '<button type="submit">Dienst toevoegen</button></form></div>';

  /* Openingsuren */
  html += '<div class="card"><h3>Openingsuren</h3><form id="hours-form">';
  for (var d = 1; d <= 7; d++) {
    var wd = d % 7; /* 1..6, 0 (zondag als 7) */
    var h = b.hours[String(wd)];
    html += '<div class="hours-row"><span class="day">' + dayName(wd) + '</span>' +
      '<label><input type="checkbox" data-day="' + wd + '" class="hours-open"' + (h ? ' checked' : '') + '> Open</label>' +
      '<input type="time" data-day="' + wd + '" class="hours-from" value="' + esc(h ? h.open : '09:00') + '"' + (h ? '' : ' disabled') + '>' +
      '<span>tot</span>' +
      '<input type="time" data-day="' + wd + '" class="hours-to" value="' + esc(h ? h.close : '18:00') + '"' + (h ? '' : ' disabled') + '>' +
      '</div>';
  }
  html += '<p style="margin-top:14px"><button type="submit">Openingsuren opslaan</button></p></form></div>';
  box.innerHTML = html;
}

/* ---------------- gebeurtenissen ---------------- */

function init() {
  loadData();
  renderBusinessList();

  document.querySelectorAll('#tabs button').forEach(function (btn) {
    btn.addEventListener('click', function () { showTab(btn.getAttribute('data-tab')); });
  });

  document.addEventListener('click', function (e) {
    var t = e.target.closest('[data-action]');
    if (!t) return;
    var action = t.getAttribute('data-action');
    var data = loadData();

    if (action === 'goto-tab') { showTab(t.getAttribute('data-tab')); }
    else if (action === 'select-business') {
      state.businessId = t.getAttribute('data-id');
      state.serviceId = null; state.slot = null; state.date = todayStr();
      renderBookingFlow();
      el('booking-flow').scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
    else if (action === 'clear-business') { renderBusinessList(); }
    else if (action === 'select-service') {
      state.serviceId = t.getAttribute('data-id');
      state.slot = null;
      renderBookingFlow();
    }
    else if (action === 'select-slot') {
      state.slot = t.getAttribute('data-start');
      renderBookingFlow();
    }
    else if (action === 'book-firstfree') {
      state.businessId = t.getAttribute('data-business');
      state.serviceId = t.getAttribute('data-service');
      state.date = t.getAttribute('data-date');
      state.slot = t.getAttribute('data-start');
      showTab('boeken');
      renderBookingFlow();
      setTimeout(function () { el('booking-flow').scrollIntoView({ behavior: 'smooth', block: 'start' }); }, 50);
    }
    else if (action === 'cancel-booking') {
      if (cancelBooking(data, t.getAttribute('data-id'))) {
        saveData(data);
        if (state.tab === 'dashboard') renderDashboard();
        else renderMyBookings(el('my-query').value);
      }
    }
    else if (action === 'confirm-booking') {
      if (setBookingStatus(data, t.getAttribute('data-id'), 'confirmed')) {
        saveData(data);
        renderDashboard();
      }
    }
    else if (action === 'delete-service') {
      var b = findBusiness(data, state.dashboardBusinessId);
      if (b) {
        b.services = b.services.filter(function (s) { return s.id !== t.getAttribute('data-id'); });
        saveData(data);
        renderDashboard();
      }
    }
    else if (action === 'reset-demo') {
      if (window.confirm('Voorbeelddata herstellen? Je eigen aangemelde zaken en boekingen worden gewist.')) {
        try { localStorage.removeItem(LS_KEY); } catch (err) {}
        state.businessId = null; state.serviceId = null; state.slot = null; state.dashboardBusinessId = null;
        loadData();
        renderBusinessList();
        renderFirstFree(null);
        el('mybookings-results').innerHTML = '';
        showTab('boeken');
      }
    }
  });

  document.addEventListener('change', function (e) {
    if (e.target.id === 'book-date') {
      state.date = e.target.value || todayStr();
      state.slot = null;
      renderBookingFlow();
    }
    if (e.target.id === 'dash-select') {
      state.dashboardBusinessId = e.target.value;
      renderDashboard();
    }
    if (e.target.classList && e.target.classList.contains('hours-open')) {
      var day = e.target.getAttribute('data-day');
      document.querySelectorAll('.hours-from[data-day="' + day + '"], .hours-to[data-day="' + day + '"]').forEach(function (inp) {
        inp.disabled = !e.target.checked;
      });
    }
  });

  document.addEventListener('submit', function (e) {
    e.preventDefault();
    var data = loadData();

    if (e.target.id === 'customer-form') {
      var result = createBooking(data, {
        businessId: state.businessId,
        serviceId: state.serviceId,
        date: state.date,
        start: state.slot,
        name: el('cust-name').value.trim(),
        phone: el('cust-phone').value.trim(),
        email: el('cust-email').value.trim()
      });
      var box = el('booking-result');
      if (result.error) {
        renderBookingFlow();
        el('booking-result').innerHTML = '<div class="error">' + esc(result.error) + '</div>';
        return;
      }
      saveData(data);
      var bk = result.booking;
      var b = findBusiness(data, bk.businessId);
      var s = findService(b, bk.serviceId);
      state.slot = null;
      renderBookingFlow();
      el('booking-result').innerHTML = '<div class="success"><strong>Je boeking is aangevraagd.</strong><br>' +
        esc(s.name) + ' bij ' + esc(b.name) + ' op ' + esc(niceDate(bk.date)) + ' om ' + esc(bk.start) + ' – ' + esc(bk.end) + '.<br>' +
        'Boekingsnummer: <strong>' + esc(bk.id) + '</strong><br>' +
        'Status: in afwachting — de zaak bevestigt je boeking. Je kan je boeking opvolgen via “Mijn boekingen”.<br><br>' +
        '<button class="secondary" data-action="goto-tab" data-tab="mijn">Bekijk mijn boekingen</button> ' +
        '<button class="secondary" data-action="clear-business">Nieuwe boeking</button></div>';
      el('booking-result').scrollIntoView({ behavior: 'smooth', block: 'start' });
    }

    else if (e.target.id === 'firstfree-form') {
      var type = el('ff-type').value;
      renderFirstFree(findFirstFree(data.businesses, data.bookings, type, 14, 5));
    }

    else if (e.target.id === 'mybookings-form') {
      renderMyBookings(el('my-query').value);
    }

    else if (e.target.id === 'register-form') {
      var nb = {
        id: uid('b'), demo: false,
        name: el('reg-name').value.trim(),
        type: el('reg-type').value,
        contact: el('reg-contact').value.trim(),
        email: el('reg-email').value.trim(),
        phone: el('reg-phone').value.trim(),
        address: el('reg-address').value.trim(),
        hours: defaultHours(), services: []
      };
      data.businesses.push(nb);
      saveData(data);
      state.dashboardBusinessId = nb.id;
      el('register-result').innerHTML = '<div class="success"><strong>Je zaak is aangemeld: ' + esc(nb.name) + '.</strong><br>' +
        'Voeg nu je diensten en openingsuren toe in het dashboard. Je eerste 30 dagen zijn gratis, daarna €30 per maand (excl. btw), maandelijks opzegbaar.<br><br>' +
        '<button data-action="goto-tab" data-tab="dashboard">Ga naar het dashboard</button></div>';
      e.target.reset();
      renderBusinessList();
    }

    else if (e.target.id === 'service-form') {
      var b2 = findBusiness(data, state.dashboardBusinessId);
      if (b2) {
        b2.services.push({
          id: uid('s'),
          name: el('svc-name').value.trim(),
          duration: parseInt(el('svc-duration').value, 10),
          price: parseFloat(el('svc-price').value)
        });
        saveData(data);
        renderDashboard();
      }
    }

    else if (e.target.id === 'hours-form') {
      var b3 = findBusiness(data, state.dashboardBusinessId);
      if (b3) {
        var hours = {};
        for (var d = 0; d <= 6; d++) {
          var openBox = document.querySelector('.hours-open[data-day="' + d + '"]');
          if (openBox && openBox.checked) {
            var from = document.querySelector('.hours-from[data-day="' + d + '"]').value || '09:00';
            var to = document.querySelector('.hours-to[data-day="' + d + '"]').value || '18:00';
            if (timeToMin(to) > timeToMin(from)) hours[String(d)] = { open: from, close: to };
            else hours[String(d)] = null;
          } else {
            hours[String(d)] = null;
          }
        }
        b3.hours = hours;
        saveData(data);
        renderDashboard();
      }
    }
  });
}

if (typeof document !== 'undefined') {
  document.addEventListener('DOMContentLoaded', init);
}

/* Export voor tests in Node (geen effect in de browser). */
if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    timeToMin: timeToMin, minToTime: minToTime, fmtDate: fmtDate, parseDate: parseDate,
    addDays: addDays, todayStr: todayStr, niceDate: niceDate, eur: eur,
    defaultHours: defaultHours, seedData: seedData,
    isSlotFree: isSlotFree, getSlotsForDay: getSlotsForDay, findFirstFree: findFirstFree,
    createBooking: createBooking, setBookingStatus: setBookingStatus, cancelBooking: cancelBooking,
    findBusiness: findBusiness, findService: findService, findBooking: findBooking
  };
}
