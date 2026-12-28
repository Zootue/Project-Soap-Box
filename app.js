/*
 * UnFussy Soap Kitchen v1.
 * Screens for building, finding and viewing soap recipes, logging batches and pricing.
 * Data lives in the Google Sheet "Soap Recipe App Data", reached through the Apps Script
 * backend in apps-script/Code.gs. This device keeps only its sign-in and the last recipe opened.
 */
(function () {
  'use strict';
  var E = window.SoapCalcEngine, F = window.SoapFilter;
  var $ = function (s, r) { return (r || document).querySelector(s); };
  var $$ = function (s, r) { return Array.prototype.slice.call((r || document).querySelectorAll(s)); };
  var main = $('#main');

  /* ---------- helpers ---------- */
  function esc(v) { return String(v == null ? '' : v).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function num(v) { var n = parseFloat(v); return isFinite(n) ? n : 0; }
  function trim(n, d) { return String(E.round(n, d == null ? 2 : d)); }
  function money(n) { return n == null ? '—' : '$' + n.toFixed(2); }
  function todayStr() { var d = new Date(); return d.getFullYear() + '-' + ('0' + (d.getMonth() + 1)).slice(-2) + '-' + ('0' + d.getDate()).slice(-2); }
  function addDays(s, n) { var p = s.split('-'); var d = new Date(+p[0], p[1] - 1, +p[2] + n); return d.getFullYear() + '-' + ('0' + (d.getMonth() + 1)).slice(-2) + '-' + ('0' + d.getDate()).slice(-2); }
  function niceDate(s) { if (!s) return ''; var p = s.split('-'); return new Date(+p[0], p[1] - 1, +p[2]).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' }); }
  var LYE_NAMES = { NaOH: 'NaOH', KOH: 'KOH', KOH90: '90% KOH' };

  /* ---------- store ---------- */
  // Data comes from the Google Sheet through the Apps Script backend (config.js has its URL).
  // Changes are saved by comparing each record with what the Sheet last had and sending
  // only the records that changed.
  var API = window.SOAP_API_URL;
  var TOKEN_KEY = 'soapKitchen.token', LAST_KEY = 'soapKitchen.lastOpened';
  var OILS = [], OIL = {}, OIL_ITEMS = [];
  var canSaveUsual = false; // false until the Sheet's script is the version that stores usual amounts
  var S = null, synced = {}, saveTimer = null, saving = false, saveFailed = false;
  function setOils(list) {
    OILS = list; OIL = {};
    OILS.forEach(function (o) { OIL[o.oil_id] = o; });
    OIL_ITEMS = OILS.map(function (o) { return { id: o.oil_id, name: o.name }; });
  }
  function token() { try { var t = JSON.parse(localStorage.getItem(TOKEN_KEY) || 'null'); return t && t.expires > Date.now() ? t.token : null; } catch (e) { return null; } }
  function setToken(t) { try { if (t) localStorage.setItem(TOKEN_KEY, JSON.stringify(t)); else localStorage.removeItem(TOKEN_KEY); } catch (e) { } }
  function api(body) {
    if (!API) return Promise.reject(new Error('The app is not linked to the Sheet yet (config.js has no backend URL).'));
    body.token = body.token || token();
    return fetch(API, { method: 'POST', body: JSON.stringify(body), redirect: 'follow' })
      .then(function (r) { if (!r.ok) throw new Error('The server answered ' + r.status + '.'); return r.json(); })
      .then(function (res) {
        if (res && res.error === 'signin') { setToken(null); S = null; go('signin'); throw new Error('Please sign in again.'); }
        return res;
      });
  }
  // The Sheet's recipe uses "38% of oils" and batch amounts for additives. Turn them into
  // the new ratio and per-lb rates that give exactly the same amounts.
  function normalizeLegacy(r) {
    if (r.waterRatio == null && r.legacyWaterPctOfOils != null) {
      var probe = E.calculate(engineInput(r, r.oilWeightOz, 1));
      r.waterRatio = (r.oilWeightOz * r.legacyWaterPctOfOils / 100) / probe.lye;
    }
    if (r.waterRatio == null && r.legacyLyeConcentration > 0) r.waterRatio = (100 - r.legacyLyeConcentration) / r.legacyLyeConcentration;
    delete r.legacyWaterPctOfOils; delete r.legacyLyeConcentration;
    (r.additives || []).forEach(function (a) {
      if (a.rate == null && a.legacyAmount != null) { a.rate = a.legacyAmount / (r.oilWeightOz / 16); }
      delete a.legacyAmount;
      // No amount entered: an empty set amount, so the recipe shows only the note.
      if (!(num(a.rate) > 0)) { a.rate = null; a.rateUnit = setUnit(unitOf(a)); }
    });
  }
  // Every record that is saved to the Sheet, keyed "collection|id".
  function records() {
    var out = {};
    function add(t, list, key) { (list || []).forEach(function (x) { var c = JSON.parse(JSON.stringify(x)); delete c.isNew; out[t + '|' + x[key]] = c; }); }
    add('recipes', S.recipes, 'id'); add('additives', S.additives, 'id'); add('molds', S.molds, 'id');
    add('packaging', S.packaging, 'id'); add('batches', S.batches, 'id'); add('pricing', S.pricing, 'level');
    Object.keys(S.oilPrices).forEach(function (id) { out['oilPrices|' + id] = S.oilPrices[id]; });
    out['settings|settings'] = S.settings; out['pins|pins'] = S.pins;
    var flat = {}; Object.keys(out).forEach(function (k) { flat[k] = JSON.stringify(out[k]); });
    return flat;
  }
  function loadData() {
    return api({ action: 'load' }).then(function (res) {
      if (!res.ok) throw new Error(res.error || 'Could not load your data.');
      var d = res.data;
      setOils(d.oils);
      d.recipes.forEach(normalizeLegacy);
      S = { settings: d.settings, recipes: d.recipes, additives: d.additives, pricing: d.pricing, packaging: d.packaging, molds: d.molds, batches: d.batches, pins: d.pins, oilPrices: {} };
      canSaveUsual = !!(d.features && d.features.additiveUsual);
      try { S.lastOpened = localStorage.getItem(LAST_KEY); } catch (e) { S.lastOpened = null; }
      synced = records();
      if (assignLots()) save();
    });
  }
  function save() {
    if (!S) return;
    try { localStorage.setItem(LAST_KEY, S.lastOpened || ''); } catch (e) { }
    clearTimeout(saveTimer);
    if (!pendingOps().length) return;
    status('Saving…');
    saveTimer = setTimeout(flush, 700);
  }
  function pendingOps() {
    var now = records(), ops = [];
    Object.keys(now).forEach(function (k) { if (now[k] !== synced[k]) { var p = k.split('|'); ops.push({ t: p[0], id: p.slice(1).join('|'), v: JSON.parse(now[k]), _k: k, _s: now[k] }); } });
    Object.keys(synced).forEach(function (k) { if (!(k in now)) { var p = k.split('|'); ops.push({ t: p[0], id: p.slice(1).join('|'), del: true, _k: k }); } });
    return ops;
  }
  function flush() {
    if (saving) { saveTimer = setTimeout(flush, 500); return; }
    var ops = pendingOps();
    if (!ops.length) { status(''); return; }
    saving = true;
    api({ action: 'sync', ops: ops.map(function (o) { return { t: o.t, id: o.id, v: o.v, del: o.del }; }) }).then(function (res) {
      saving = false;
      if (!res.ok) throw new Error(res.error || 'Not saved');
      ops.forEach(function (o) { if (o.del) delete synced[o._k]; else synced[o._k] = o._s; });
      saveFailed = false;
      status(pendingOps().length ? 'Saving…' : 'Saved');
      if (pendingOps().length) saveTimer = setTimeout(flush, 300);
    }).catch(function (e) {
      saving = false; saveFailed = true;
      status('Not saved: ' + e.message + ' Retrying…', true);
      saveTimer = setTimeout(flush, 8000);
    });
  }
  var statusTimer = null;
  function status(t, bad) {
    var el = $('#status'); if (!el) return;
    clearTimeout(statusTimer);
    el.textContent = t; el.classList.toggle('bad', !!bad); el.classList.toggle('show', !!t);
    if (t === 'Saved') statusTimer = setTimeout(function () { el.classList.remove('show'); }, 1500);
  }
  window.addEventListener('beforeunload', function (e) { if (S && pendingOps().length) { flush(); e.preventDefault(); e.returnValue = ''; } });
  // Coming back to the app: pick up changes made on another device.
  document.addEventListener('visibilitychange', function () {
    if (document.visibilityState !== 'visible' || !S || saving || pendingOps().length) return;
    if (/^(edit-|copy-|build|log-|editbatch-)/.test(location.hash.slice(1))) return;
    loadData().then(route).catch(function () { });
  });

  function recipe(id) { return S.recipes.filter(function (r) { return r.id === id; })[0]; }
  function additive(id) { return S.additives.filter(function (a) { return a.id === id; })[0]; }
  // The additive behind a recipe or batch line. A batch keeps the name of one deleted since.
  function addInfo(a) { return additive(a.addId) || { name: a.name || '?' }; }
  function mold(id) { return S.molds.filter(function (m) { return m.id === id; })[0]; }
  function batch(id) { return S.batches.filter(function (b) { return b.id === id; })[0]; }
  // Lot numbers: year-month made, then L and a count that starts over each month (2026-12-L002).
  // Kept inside the batch's recipe snapshot, which the Sheet's script stores as it is, and never
  // recounted, so a number written on soap stays with its batch.
  function lotOf(b) { return (b.snapshot && b.snapshot.lot) || ''; }
  function nextLot(date) {
    var pre = date.slice(0, 7) + '-L', n = 0;
    S.batches.forEach(function (b) { if (lotOf(b).indexOf(pre) === 0) n = Math.max(n, parseInt(lotOf(b).slice(pre.length), 10) || 0); });
    return pre + String(n + 1).padStart(3, '0');
  }
  // A batch keeps its lot number unless its date moves to another month.
  function lotFor(date, old) { return old && lotOf(old).indexOf(date.slice(0, 7) + '-L') === 0 ? lotOf(old) : nextLot(date); }
  // Numbers batches logged before lot numbers existed, oldest first. True if any were numbered.
  function assignLots() {
    var list = S.batches.filter(function (b) { return b.snapshot && b.date && !lotOf(b); })
      .sort(function (a, b) { return a.date.localeCompare(b.date) || a.id.localeCompare(b.id); });
    list.forEach(function (b) { b.snapshot.lot = nextLot(b.date); });
    return list.length > 0;
  }
  // Whole days, 0 or more; null for anything else.
  function cureDaysOf(v) { return /^\d{1,4}$/.test(String(v).trim()) ? parseInt(v, 10) : null; }
  // Next id in a list, padded like the ids already there (R0001, AD016, …).
  function nextId(prefix, list) {
    var width = 4, n = 0;
    list.forEach(function (x) { var d = String(x.id).slice(prefix.length); if (/^\d+$/.test(d)) { width = d.length; n = Math.max(n, parseInt(d, 10)); } });
    return prefix + ('0000000' + (n + 1)).slice(-width);
  }


  /* ---------- units and calc ---------- */
  function U() { return S.settings.weightUnit; }
  function toU(oz) { return E.convert(oz, 'oz', U()); }
  function fromU(v) { return E.convert(v, U(), 'oz'); }
  function fmtW(oz) { return trim(toU(oz), E.DECIMALS[U()]) + ' ' + U(); }

  function engineInput(r, oilOz, ratioOverride) {
    return {
      oilWeight: oilOz,
      lines: (r.oils || []).filter(function (l) { return OIL[l.oilId]; }).map(function (l) { return { pct: l.pct, oil: OIL[l.oilId] }; }),
      lyeType: r.lyeType, superfat: r.superfat,
      waterMethod: 'waterLyeRatio', waterValue: ratioOverride != null ? ratioOverride : r.waterRatio,
      fragranceRatio: r.fragranceRatio || 0
    };
  }
  // The oils to weigh for a desired total, lowered to make room for the recipe's fragrance.
  function fitOils(r, desiredOz) { return E.fitOilWeight(engineInput(r, desiredOz), desiredOz); }
  // oilOz is the oils really weighed (fitOils), never the desired total: lye worked out from the
  // desired total would be too much for the oils.
  function calc(r, oilOz) { return E.calculate(engineInput(r, oilOz == null ? fitOils(r, r.oilWeightOz) : oilOz)); }

  // Additive amounts. rateUnit 'oz' means rate is per lb of oils; 'set oz' means rate is a set
  // amount for the whole recipe, shown as typed and never scaled.
  function isSet(a) { return /^set /.test(a.rateUnit || ''); }
  function unitOf(a) { return String(a.rateUnit || '').replace(/^set /, '') || 'oz'; }
  function setUnit(u) { return 'set ' + u; }
  function addAmount(a, oilOz) {
    if (!(num(a.rate) > 0)) return { oz: null, text: '' };
    var u = unitOf(a), v = isSet(a) ? num(a.rate) : num(a.rate) * oilOz / 16;
    var oz = u === 'oz' ? v : u === 'g' ? E.convert(v, 'g', 'oz') : null;
    if (isSet(a)) return { oz: oz, text: trim(v, 4) + ' ' + u };
    return { oz: oz, text: oz != null ? fmtW(oz) : trim(v, 2) + ' ' + u };
  }
  // An additive can be part of the recipe's water, such as carrot juice. Its rate is then parts per
  // 1 part lye, taken out of the water : lye ratio. rateUnit starts with "set " so the Sheet's
  // script stores the number as typed.
  var PART_UNIT = 'set lye parts';
  // Lye needs at least its own weight in plain water to dissolve, so plain water never goes below 1 : 1.
  var MIN_WATER_RATIO = 1;
  // Juices, milks and anything typed as a Liquid can stand in for water, so the editor asks about them.
  function mayBeWater(x) {
    if (!x || /^(distilled\s+)?water$/i.test(x.name.trim()) || /powder/i.test(x.name)) return false;
    return /^liquid$/i.test(x.type || '') || /juice|milk/i.test(x.name);
  }
  var LOW_RATIO = 'The water : lye ratio can\'t go below 1 : 1.';
  function isPart(a) { return a.rateUnit === PART_UNIT; }
  // Splits the recipe's water into plain water and the other liquids. c is calc()'s result. If the ratio
  // leaves too little room (a batch made with less water), the other liquids shrink, never the plain water.
  function splitWater(r, c) {
    var list = (r.additives || []).filter(function (a) { return isPart(a) && num(a.rate) > 0; });
    var asked = list.reduce(function (t, a) { return t + num(a.rate); }, 0);
    var room = Math.max(0, c.waterLyeRatio - MIN_WATER_RATIO);
    var k = asked > room + 1e-9 ? room / asked : 1;
    var parts = list.map(function (a) { return { a: a, name: addInfo(a).name, oz: c.lye * num(a.rate) * k, reduced: k < 1 }; });
    return { water: c.water - parts.reduce(function (t, x) { return t + x.oz; }, 0), parts: parts };
  }
  // Table rows for water, any liquid that is part of it, and lye, kept together.
  function waterLyeRows(r, c) {
    var sp = splitWater(r, c);
    return '<tr><td>Water</td><td class="n">' + fmtW(sp.water) + '</td></tr>' +
      sp.parts.map(function (x) {
        return '<tr><td>' + esc(x.name) + (x.reduced ? '<div class="lbl">Reduced to keep plain water at 1 : 1 with the lye</div>' : '') +
          (x.a.instructions ? '<div class="muted" style="font-size:13px">' + esc(x.a.instructions) + '</div>' : '') + '</td><td class="n">' + fmtW(x.oz) + '</td></tr>';
      }).join('') +
      '<tr><td>' + lyeLabel(r) + '</td><td class="n">' + fmtW(c.lye) + '</td></tr>';
  }
  function filterShape(r) {
    return {
      name: r.name, key_phrase: r.keyPhrase, notes: r.notes, fragrance_ratio: r.fragranceRatio,
      oils: r.oils.map(function (l) { return { name: (OIL[l.oilId] || {}).name || '' }; }),
      additives: r.additives.map(function (a) { var d = addInfo(a); return { name: d.name || '', type: d.type || '', instructions: a.instructions }; })
    };
  }

  /* ---------- cost ---------- */
  // cost per oz from a purchase; null if it can't be known by weight (fl oz) or no price
  function costPerOz(price, qty, unit) {
    price = num(price); qty = num(qty);
    if (!(price > 0) || !(qty > 0)) return null;
    if (unit === 'oz' || unit === 'lb' || unit === 'g') return price / E.convert(qty, unit, 'oz');
    return null;
  }
  function oilPrice(id) { var p = S.oilPrices[id]; var o = OIL[id]; return p || { price: o.purchase_price, qty: o.purchase_qty, unit: o.purchase_unit || 'oz' }; }
  function oilCostOz(id) { var p = oilPrice(id); return costPerOz(p.price, p.qty, p.unit); }
  function addCostOz(a) { return a ? costPerOz(a.price, a.qty, a.unit) : null; }
  function perCostUnit(cOz) { return cOz == null ? null : cOz * E.convert(1, S.settings.costUnit, 'oz'); }
  function costText(cOz, unit) {
    if (cOz != null) return money(perCostUnit(cOz)) + ' per ' + S.settings.costUnit;
    if (unit === 'fl oz') return 'Bought by fl oz, so cost by weight is not known';
    return 'No price yet';
  }

  /* ---------- router ---------- */
  var MENU = [['home', 'Home'], ['recipes', 'Recipes'], ['oils', 'Oils'], ['additives', 'Additives'], ['packaging', 'Packaging'], ['molds', 'Molds'], ['batches', 'Batches'], ['pricing', 'Pricing'], ['settings', 'Settings']];
  var view = { mode: 'normal' };
  var draft = null;

  function go(h) { if (location.hash.slice(1) === h) route(); else location.hash = h; }
  function route() {
    var h = location.hash.slice(1) || 'home';
    if (!S) { closeMenu(); renderSignin(); return; }
    if (h === 'signin') h = 'home';
    closeMenu();
    var m, top = h === 'build' ? 'recipes' : h;
    if ((m = h.match(/^recipe-(\w+)$/))) { top = 'recipes'; renderRecipe(m[1]); }
    else if ((m = h.match(/^edit-(\w+)$/))) { top = 'recipes'; renderEditor(m[1]); }
    else if ((m = h.match(/^copy-(\w+)$/))) { top = 'recipes'; renderEditor(null, m[1]); }
    else if ((m = h.match(/^log-(\w+)$/))) { top = 'batches'; renderLog(m[1]); }
    else if ((m = h.match(/^editbatch-(\w+)$/))) { top = 'batches'; renderEditBatch(m[1]); }
    else if ((m = h.match(/^batch-(\w+)$/))) { top = 'batches'; renderBatch(m[1]); }
    else if ((m = h.match(/^oil-(\w+)$/))) { top = 'oils'; renderOil(m[1]); }
    else if ((m = h.match(/^additive-(\w+)$/))) { top = 'additives'; renderAdditive(m[1]); }
    else if ((m = h.match(/^pack-(\w+)$/))) { top = 'packaging'; renderPack(m[1]); }
    else ({ home: renderHome, recipes: renderRecipes, build: function () { renderEditor(null); }, oils: renderOils, additives: renderAdditives, packaging: renderPackaging, molds: renderMolds, batches: renderBatches, pricing: renderPricing, settings: renderSettings, signin: renderSignin }[h] || renderHome)();
    $$('#menu a').forEach(function (a) { a.classList.toggle('on', a.getAttribute('href') === '#' + top); });
    if (!/^(edit-|copy-|build)/.test(h)) draft = null;
    window.scrollTo(0, 0);
  }
  function openMenu() { $('#menu').classList.add('open'); $('#scrim').classList.add('open'); }
  function closeMenu() { $('#menu').classList.remove('open'); $('#scrim').classList.remove('open'); }

  /* ---------- sign-in ---------- */
  function renderSignin() {
    main.innerHTML = '<div class="signin card"><h1>Sign in</h1>' +
      '<form id="sf"><div class="f"><label for="pc">Passcode</label><input id="pc" type="password" autocomplete="current-password" required></div>' +
      '<button class="btn p" id="si" style="width:100%">Sign in</button></form>' +
      '<p class="muted" id="smsg" style="font-size:14px;min-height:1.5em" role="status"></p>' +
      '<p class="muted" style="font-size:13px">This device stays signed in for 30 days.</p></div>';
    $('#pc').focus();
    $('#sf').onsubmit = function (e) {
      e.preventDefault();
      var btn = $('#si'); if (btn.disabled) return;
      btn.disabled = true; $('#smsg').textContent = 'Checking…'; $('#smsg').className = 'muted';
      api({ action: 'login', passcode: $('#pc').value, token: 'none' }).then(function (res) {
        if (!res.ok) {
          var m = res.error === 'wrong' ? 'Wrong passcode. ' + res.triesLeft + ' tr' + (res.triesLeft === 1 ? 'y' : 'ies') + ' left before a 15-minute lock.' :
            res.error === 'locked' ? 'Too many wrong tries. Sign-in is locked for ' + res.minutes + ' more minute' + (res.minutes === 1 ? '' : 's') + '.' :
            res.error === 'nopasscode' ? 'No passcode is set yet. In the Sheet, use the Soap Kitchen menu › Set passcode.' : (res.error || 'Sign-in failed.');
          throw new Error(m);
        }
        setToken({ token: res.token, expires: res.expires });
        $('#smsg').textContent = 'Loading your recipes…';
        return loadData().then(function () { var h = location.hash.slice(1); if (!h || h === 'signin') go('home'); else route(); });
      }).catch(function (err) { btn.disabled = false; $('#smsg').textContent = err.message; $('#smsg').className = 'bad'; $('#pc').select(); });
    };
  }

  /* ---------- home ---------- */
  function renderHome() {
    var pins = S.pins.filter(recipe);
    if (pins.length) {
      main.innerHTML = '<h1>Pinned recipes</h1><div class="list" id="pins">' + pins.map(function (id) {
        return '<div class="row" data-id="' + esc(id) + '"><span class="handle" aria-label="Drag to reorder">⠿</span><a class="main" href="#recipe-' + esc(id) + '" style="padding:0;border:0;min-height:0">' + esc(recipe(id).name) + '</a></div>';
      }).join('') + '</div><p class="muted" style="font-size:13px">Drag ⠿ to change the order. Pin or unpin with 📌 on a recipe\'s page.</p>';
      dragReorder($('#pins'));
      return;
    }
    var r = S.lastOpened && recipe(S.lastOpened);
    if (r) { main.innerHTML = '<p class="lbl" style="margin:4px 0 0">Last opened</p>'; renderRecipe(r.id, true); return; }
    main.innerHTML = '<h1>Home</h1><div class="empty">Nothing pinned yet. Open a recipe and tap 📌 to pin it here.</div>';
  }
  function dragReorder(box) {
    var dragEl = null;
    box.addEventListener('pointerdown', function (e) {
      var h = e.target.closest('.handle'); if (!h) return;
      dragEl = h.parentNode; dragEl.classList.add('dragging'); h.setPointerCapture(e.pointerId); e.preventDefault();
    });
    box.addEventListener('pointermove', function (e) {
      if (!dragEl) return;
      var rows = $$('.row', box).filter(function (r) { return r !== dragEl; });
      var after = rows.filter(function (r) { var b = r.getBoundingClientRect(); return e.clientY > b.top + b.height / 2; }).pop();
      if (after) after.after(dragEl); else box.prepend(dragEl);
    });
    function end() {
      if (!dragEl) return; dragEl.classList.remove('dragging'); dragEl = null;
      S.pins = $$('.row', box).map(function (r) { return r.dataset.id; }); save();
    }
    box.addEventListener('pointerup', end); box.addEventListener('pointercancel', end);
  }

  /* ---------- recipes list ---------- */
  var rq = { q: '', noScent: false };
  function renderRecipes() {
    main.innerHTML = '<h1>Recipes</h1><div class="topright"><a class="btn p" href="#build">Add recipe</a></div>' +
      '<div class="search"><input id="q" type="search" placeholder="Search recipes" aria-label="Search recipes" value="' + esc(rq.q) + '">' +
      '<label class="switch" for="ns"><input id="ns" type="checkbox"' + (rq.noScent ? ' checked' : '') + '> No scent</label></div><div id="rl"></div>';
    function draw() {
      var list = S.recipes.filter(function (r) { return F.matches(filterShape(r), rq.q, rq.noScent); })
        .sort(function (a, b) { return a.name.localeCompare(b.name); });
      $('#rl').innerHTML = list.length ? '<div class="list">' + list.map(function (r) {
        return '<a href="#recipe-' + esc(r.id) + '"><div class="main"><div>' + esc(r.name) + '</div><div class="sub">' + (r.keyPhrase ? esc(r.keyPhrase) : '<i>No key phrase yet</i>') + '</div></div><span class="muted">›</span></a>';
      }).join('') + '</div>' : '<div class="empty">No recipes match.</div>';
    }
    $('#q').oninput = function () { rq.q = this.value; draw(); };
    $('#ns').onchange = function () { rq.noScent = this.checked; draw(); };
    draw();
  }

  /* ---------- recipe page (and batch page) ---------- */
  function renderRecipe(id, embedded) {
    var r = recipe(id); if (!r) { main.innerHTML = '<div class="empty">Recipe not found.</div>'; return; }
    if (!embedded) { S.lastOpened = id; save(); view.mode = view.forId === id ? view.mode : 'normal'; view.forId = id; }
    else view.mode = 'normal';
    var pinned = S.pins.indexOf(id) >= 0;
    var html = '<div class="titlerow"><h1>' + esc(r.name) + '</h1><button class="pin' + (pinned ? ' on' : '') + '" id="pin" aria-pressed="' + pinned + '" aria-label="Pin to Home" title="Pin to Home">📌</button></div>' +
      '<div class="tabs4"><button class="btn' + (view.mode === 'normal' ? ' on' : '') + '" data-m="normal">Normal</button><button class="btn' + (view.mode === 'details' ? ' on' : '') + '" data-m="details">Details</button>' +
      '<a class="btn" href="#edit-' + esc(id) + '">Edit</a><a class="btn" href="#log-' + esc(id) + '">Log batch</a></div>' +
      (r.keyPhrase ? '<p class="muted" style="margin:-4px 0 10px">' + esc(r.keyPhrase) + '</p>' : '') +
      (r.waterNote ? '<div class="note">' + esc(r.waterNote) + '</div>' : '') +
      '<div class="topright"><button class="btn sm" id="share">Share PDF</button><a class="btn sm" href="#copy-' + esc(id) + '">Duplicate recipe</a></div>' +
      '<div id="rv"></div>';
    if (embedded) main.insertAdjacentHTML('beforeend', html); else main.innerHTML = html;
    function draw() {
      $('#rv').innerHTML = view.mode === 'normal' ? normalView(r, r.oilWeightOz) : detailsView(r, r.oilWeightOz);
      $$('.tabs4 [data-m]').forEach(function (b) { b.classList.toggle('on', b.dataset.m === view.mode); });
    }
    $$('.tabs4 [data-m]').forEach(function (b) { b.onclick = function () { view.mode = b.dataset.m; draw(); }; });
    $('#share').onclick = function () { shareRecipe(r, this); };
    $('#pin').onclick = function () {
      var i = S.pins.indexOf(id); if (i >= 0) S.pins.splice(i, 1); else S.pins.push(id); save();
      this.classList.toggle('on', i < 0); this.setAttribute('aria-pressed', String(i < 0));
    };
    draw();
  }

  /* ---------- share as PDF ---------- */
  // Reads the Normal view's cards, so the PDF always says the same as the recipe page.
  function pdfCards(r) {
    var box = document.createElement('div');
    box.innerHTML = normalView(r, r.oilWeightOz);
    // A cell's own words, its small print, and the lines under it.
    function cell(el) {
      var o = { left: '', bold: false, small: '', subs: [], cols: [] };
      Array.prototype.forEach.call(el.childNodes, function (n) {
        var t = n.textContent;
        if (n.nodeName === 'DIV') o.subs.push(t.trim());
        else if (n.nodeName === 'SPAN') o.small += t;
        else { if (n.nodeName === 'B') o.bold = true; o.left += t; }
      });
      o.left = o.left.trim();
      return o;
    }
    return $$('.card', box).map(function (c) {
      var h = $('h2', c), kv = $('.kv', c), trs = $$('tr', c), out = { heading: h ? h.textContent : '', rows: [], lines: trs.length > 0 };
      if (kv) for (var i = 0; i < kv.children.length; i += 2) { var k = cell(kv.children[i]); k.cols = [kv.children[i + 1].textContent]; out.rows.push(k); }
      trs.forEach(function (tr) { var k = cell(tr.children[0]); k.cols = Array.prototype.slice.call(tr.children, 1).map(function (td) { return td.textContent; }); out.rows.push(k); });
      if (!kv && !trs.length) out.text = Array.prototype.filter.call(c.children, function (x) { return x !== h; }).map(function (x) { return x.textContent; }).join('\n').trim();
      return out;
    });
  }
  function loadPdfMaker() {
    if (window.RecipePdf) return Promise.resolve();
    return new Promise(function (ok, fail) {
      var s = document.createElement('script');
      s.src = 'pdf/recipe-pdf.js'; s.onload = ok; s.onerror = function () { s.remove(); fail(new Error('Could not load the PDF maker.')); };
      document.head.appendChild(s);
    });
  }
  // Opens the phone's share sheet with the PDF, or downloads it where files can't be shared.
  function shareRecipe(r, btn) {
    if (!calc(r).ok) { status('Fix the recipe before sharing it.', true); setTimeout(function () { status(''); }, 5000); return; }
    var label = btn.textContent;
    btn.disabled = true; btn.textContent = 'Making PDF…';
    loadPdfMaker().then(function () { return window.RecipePdf.make({ title: r.name, subtitle: r.keyPhrase, cards: pdfCards(r) }); }).then(function (blob) {
      var name = (r.name.replace(/[\\\/:*?"<>|#%\x00-\x1f]+/g, ' ').replace(/\s+/g, ' ').trim() || 'Recipe') + ' - UnFussy Soap Kitchen.pdf';
      var file = new File([blob], name, { type: 'application/pdf' });
      btn.disabled = false; btn.textContent = label;
      if (!(navigator.canShare && navigator.canShare({ files: [file] }))) { download(blob, name); return; }
      return navigator.share({ files: [file], title: r.name }).catch(function (e) {
        if (e.name === 'AbortError') return; // closed the share sheet
        // The phone wants a fresh tap when making the PDF took too long.
        if (e.name === 'NotAllowedError' && document.contains(btn)) {
          btn.textContent = 'PDF ready, tap to share';
          btn.onclick = function () {
            btn.textContent = label; btn.onclick = function () { shareRecipe(r, btn); };
            navigator.share({ files: [file], title: r.name }).catch(function (e2) { if (e2.name !== 'AbortError') download(blob, name); });
          };
          return;
        }
        download(blob, name);
      });
    }).catch(function (e) { btn.disabled = false; btn.textContent = label; status(e instanceof TypeError || /load/.test(e.message) ? 'PDF not made. Check your connection and try again.' : 'PDF not made: ' + e.message, true); setTimeout(function () { status(''); }, 5000); });
  }
  function download(blob, name) {
    var a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(function () { URL.revokeObjectURL(a.href); }, 60000);
    status('PDF downloaded.'); setTimeout(function () { status(''); }, 3000);
  }

  function cureOf(r) { return r.cureDays != null && r.cureDays >= 0 ? r.cureDays : (S.settings.cureDays || 42); }
  function lyeLabel(r) { return 'Lye (' + LYE_NAMES[r.lyeType] + ')'; }
  // Total oil weight, and the desired total it was lowered from when there is fragrance.
  function oilTotalRows(desiredOz, oilOz) {
    var less = desiredOz - oilOz > 1e-9;
    return (less ? '<div>Desired total oils</div><div>' + fmtW(desiredOz) + '</div>' : '') +
      '<div>Total oil weight' + (less ? '<div class="lbl">Lowered by ' + fmtW(desiredOz - oilOz) + ' to make room for the fragrance</div>' : '') + '</div><div>' + fmtW(oilOz) + '</div>';
  }
  // The two totals behind a recipe or batch page. sizeOz is the desired total, unless made is true:
  // then it is the oils a batch was really made with, and is never lowered again.
  function oilTotals(r, sizeOz, made) {
    return made ? { desired: r.desiredOilOz != null ? r.desiredOilOz : sizeOz, oils: sizeOz } : { desired: sizeOz, oils: fitOils(r, sizeOz) };
  }
  function normalView(r, sizeOz, made) {
    var w = oilTotals(r, sizeOz, made), oilOz = w.oils;
    var c = calc(r, oilOz);
    if (!c.ok) return '<div class="card bad">' + c.errors.map(esc).join('<br>') + '</div>';
    return notesCard(r.notes) + '<div class="card"><div class="kv">' +
      oilTotalRows(w.desired, oilOz) +
      '<div>Water as % of oils</div><div>' + trim(c.waterPercentOfOils, 1) + '%</div>' +
      '<div>Superfat</div><div>' + trim(r.superfat, 1) + '%</div>' +
      '<div>Lye concentration</div><div>' + trim(c.lyeConcentration, 1) + '%</div>' +
      '<div>Water : lye ratio</div><div>' + trim(c.waterLyeRatio, 2) + ' : 1</div></div></div>' +
      '<div class="card"><h2>Oils</h2><table><tbody>' + c.oilWeights.map(function (o) {
        return '<tr><td>' + esc(o.name) + '</td><td class="n">' + trim(o.pct, 2) + '%</td><td class="n">' + fmtW(o.weight) + '</td></tr>';
      }).join('') + '</tbody></table></div>' +
      '<div class="card"><table><tbody>' + waterLyeRows(r, c) +
      '<tr><td>Fragrance</td><td class="n">' + fmtW(c.fragrance) + '</td></tr>' +
      '<tr><td><b>Soap weight</b> <span class="lbl">before CP cure / HP cook</span></td><td class="n"><b>' + fmtW(c.batchWeight) + '</b></td></tr></tbody></table></div>' +
      additivesCard(r, oilOz, w.desired);
  }
  function additivesCard(r, oilOz, desiredOz) {
    var list = (r.additives || []).filter(function (a) { return !isPart(a); });
    if (!list.length) return '';
    return '<div class="card"><h2>Additives</h2><table><tbody>' + list.map(function (a) {
      var fixed = isSet(a) && num(a.rate) > 0 && Math.abs(desiredOz - r.oilWeightOz) > 0.001;
      return '<tr><td>' + esc(addInfo(a).name) + (fixed ? '<div class="lbl">Set amount, not adjusted for this batch size</div>' : '') + (a.instructions ? '<div class="sub muted" style="font-size:13px">' + esc(a.instructions) + '</div>' : '') + '</td><td class="n">' + esc(addAmount(a, oilOz).text) + '</td></tr>';
    }).join('') + '</tbody></table></div>';
  }
  // Shown above the amounts, because a note can change how the amounts are used.
  function notesCard(t) { return t ? '<div class="card"><h2>Notes</h2><div style="white-space:pre-wrap">' + esc(t) + '</div></div>' : ''; }

  var QUAL = [['hardness', 'Hardness'], ['cleansing', 'Cleansing'], ['conditioning', 'Conditioning'], ['bubbly', 'Bubbly'], ['creamy', 'Creamy'], ['iodine', 'Iodine'], ['ins', 'INS']];
  var FA = [['lauric', 'Lauric'], ['myristic', 'Myristic'], ['palmitic', 'Palmitic'], ['stearic', 'Stearic'], ['ricinoleic', 'Ricinoleic'], ['oleic', 'Oleic'], ['linoleic', 'Linoleic'], ['linolenic', 'Linolenic']];
  function qualitiesBlock(c) {
    return '<div class="qgrid"><div class="lbl">Quality</div><div class="lbl r">Range</div><div class="lbl r">Value</div>' + QUAL.map(function (q) {
      var v = c.qualities[q[0]], rg = c.ranges[q[0]], out = Math.round(v) < rg[0] || Math.round(v) > rg[1];
      return '<div>' + q[1] + '</div><div class="r muted">' + rg[0] + '–' + rg[1] + '</div><div class="r' + (out ? ' bad' : '') + '">' + Math.round(v) + '</div>';
    }).join('') + '</div>';
  }
  function detailsView(r, sizeOz, made) {
    var w = oilTotals(r, sizeOz, made), oilOz = w.oils;
    var c = calc(r, oilOz);
    if (!c.ok) return '<div class="card bad">' + c.errors.map(esc).join('<br>') + '</div>';
    return notesCard(r.notes) + '<div class="card"><h2>Summary</h2><div class="kv">' +
      '<div>Lye type</div><div>' + LYE_NAMES[r.lyeType] + '</div>' +
      oilTotalRows(w.desired, oilOz) +
      '<div>Water as % of oils</div><div>' + trim(c.waterPercentOfOils, 2) + '%</div>' +
      '<div>Superfat</div><div>' + trim(r.superfat, 2) + '%</div>' +
      '<div>Lye concentration</div><div>' + trim(c.lyeConcentration, 2) + '%</div>' +
      '<div>Water : lye ratio</div><div>' + trim(c.waterLyeRatio, 4) + ' : 1</div>' +
      '<div>Fragrance ratio</div><div>' + trim(r.fragranceRatio || 0, 2) + ' oz per lb</div></div></div>' +
      '<div class="card"><table><tbody>' +
      waterLyeRows(r, c) +
      '<tr><td>Oils</td><td class="n">' + fmtW(oilOz) + '</td></tr>' +
      '<tr><td>Fragrance</td><td class="n">' + fmtW(c.fragrance) + '</td></tr>' +
      '<tr><td><b>Soap weight</b> <span class="lbl">before CP cure / HP cook</span></td><td class="n"><b>' + fmtW(c.batchWeight) + '</b></td></tr></tbody></table></div>' +
      '<div class="card"><table><thead><tr><th>#</th><th>Oil</th><th class="n">%</th><th class="n">' + U() + '</th></tr></thead><tbody>' + c.oilWeights.map(function (o, i) {
        return '<tr><td>' + (i + 1) + '</td><td>' + esc(o.name) + '</td><td class="n">' + trim(o.pct, 2) + '</td><td class="n">' + trim(toU(o.weight), E.DECIMALS[U()]) + '</td></tr>';
      }).join('') + '<tr><td></td><td><b>Totals</b></td><td class="n"><b>' + trim(c.oilWeights.reduce(function (a, o) { return a + o.pct; }, 0), 2) + '</b></td><td class="n"><b>' + trim(toU(oilOz), E.DECIMALS[U()]) + '</b></td></tr></tbody></table></div>' +
      '<div class="grid2"><div class="card"><h2>Soap bar quality</h2>' + qualitiesBlock(c) + '</div>' +
      '<div class="card"><h2>Fatty acid profile</h2><div class="kv">' + FA.map(function (f) { return '<div>' + f[1] + '</div><div>' + Math.round(c.fattyAcids[f[0]]) + '</div>'; }).join('') +
      '<div>Saturated : Unsaturated</div><div>' + Math.round(c.satUnsat[0]) + ' : ' + Math.round(c.satUnsat[1]) + '</div></div></div></div>' +
      '<div style="height:12px"></div>' + additivesCard(r, oilOz, w.desired);
  }

  /* ---------- editor ---------- */
  function newDraft() {
    var st = S.settings;
    return { id: null, name: '', keyPhrase: '', lyeType: st.lyeType, superfat: st.superfat, waterRatio: st.waterRatio, fragranceRatio: 0, oilWeightOz: 0, bars: null, barWeight: null, cureDays: st.cureDays || 42, notes: '', oils: [{ oilId: null, pct: '' }], additives: [] };
  }
  // copyFrom: start a new recipe from a copy of this one. Nothing is saved until Save.
  function renderEditor(id, copyFrom) {
    copyFrom = copyFrom || null;
    if (!draft || draft.id !== id || (draft.copyFrom || null) !== copyFrom) {
      if ((id || copyFrom) && !recipe(id || copyFrom)) { main.innerHTML = '<div class="empty">Recipe not found.</div>'; return; }
      draft = id || copyFrom ? JSON.parse(JSON.stringify(recipe(id || copyFrom))) : newDraft();
      if (copyFrom) { draft.id = null; draft.copyFrom = copyFrom; draft.name += ' copy'; }
    }
    var d = draft;
    main.innerHTML = '<h1>' + (id ? 'Edit recipe' : copyFrom ? 'Duplicate recipe' : 'Build a Recipe') + '</h1>' +
      (copyFrom ? '<p class="muted" style="margin:-6px 0 12px">A copy of ' + esc(recipe(copyFrom).name) + '. Give it a name and change what you like. The original stays as it is.</p>' : '') +
      '<div class="card"><div class="f"><label for="e-name">Recipe name</label><input id="e-name" value="' + esc(d.name) + '"></div>' +
      '<div class="f" style="margin:0"><label for="e-key">Key phrase <span class="muted">(shows in the Recipes list)</span></label><input id="e-key" value="' + esc(d.keyPhrase) + '" placeholder="e.g. gentle, unscented, for gifts"></div></div>' +
      '<div class="card"><div class="f2"><div><label for="e-w">Desired total oils (' + U() + ')</label><input id="e-w" type="number" inputmode="decimal" min="0" step="any" value="' + (d.oilWeightOz ? trim(toU(d.oilWeightOz), E.DECIMALS[U()]) : '') + '"></div>' +
      '<div><label for="e-cure">Cure days</label><input id="e-cure" type="number" inputmode="numeric" min="0" step="1" value="' + esc(d.cureDays) + '"></div></div><div class="amt" id="e-fit"></div></div>' +
      '<div class="card"><h2>Oils</h2><div id="e-oils"></div><button class="btn sm" id="e-addoil">+ Add oil</button><div class="total" id="e-tot"></div></div>' +
      '<div class="card"><div class="f2 f"><div><label for="e-lye">Lye type</label><select id="e-lye">' + ['NaOH', 'KOH', 'KOH90'].map(function (t) { return '<option value="' + t + '"' + (d.lyeType === t ? ' selected' : '') + '>' + LYE_NAMES[t] + '</option>'; }).join('') + '</select></div>' +
      '<div><label for="e-sf">Superfat %</label><input id="e-sf" type="number" inputmode="decimal" step="any" value="' + esc(d.superfat) + '"></div></div>' +
      '<div id="e-kohnote"></div>' +
      '<div class="f" style="margin:0"><label for="e-ratio">Water : lye ratio</label><div style="display:flex;flex-wrap:wrap;gap:6px;align-items:center"><input id="e-ratio" type="number" inputmode="decimal" step="any" min="0" value="' + trim(d.waterRatio, 4) + '" style="max-width:90px"><span>: 1</span><button class="btn sm" style="white-space:nowrap" data-ratio="2">2 : 1</button><button class="btn sm" style="white-space:nowrap" data-ratio="1.75">1.75 : 1</button><button class="btn sm" style="white-space:nowrap" data-ratio="1.5">1.5 : 1</button></div></div>' +
      '<div class="kv" id="e-lw" style="margin-top:10px;font-size:14px"></div></div>' +
      '<div class="card"><h2>Fragrance and additives</h2><div class="f"><label for="e-fr">Fragrance ratio (oz per lb of oils)</label><input id="e-fr" type="number" inputmode="decimal" step="any" min="0" value="' + esc(d.fragranceRatio) + '"><div class="amt" id="e-frw"></div></div>' +
      '<div id="e-adds"></div><button class="btn sm" id="e-addadd">+ Add additive</button></div>' +
      '<div class="card"><label for="e-notes">Notes</label><textarea id="e-notes">' + esc(d.notes) + '</textarea></div>' +
      '<div class="card"><h2>Soap bar quality</h2><div id="e-q"></div></div>' +
      (id ? '<div id="e-delbox"></div>' : '') +
      '<div class="savebar"><span class="msg" id="e-msg"></span><button class="btn" id="e-cancel">Cancel</button><button class="btn p" id="e-save">Save</button></div>';

    $('#e-name').oninput = function () { d.name = this.value; live(); };
    $('#e-key').oninput = function () { d.keyPhrase = this.value; };
    $('#e-w').oninput = function () { d.oilWeightOz = fromU(num(this.value)); live(); };
    $('#e-cure').oninput = function () { d.cureDays = parseInt(this.value, 10); live(); };
    $('#e-lye').onchange = function () { d.lyeType = this.value; live(); };
    $('#e-sf').oninput = function () { d.superfat = num(this.value); live(); };
    $('#e-ratio').oninput = function () { d.waterRatio = num(this.value); d.waterNote = null; live(); };
    $$('[data-ratio]').forEach(function (b) { b.onclick = function () { d.waterRatio = +b.dataset.ratio; d.waterNote = null; $('#e-ratio').value = b.dataset.ratio; live(); }; });
    $('#e-fr').oninput = function () { d.fragranceRatio = num(this.value); live(); };
    $('#e-notes').oninput = function () { d.notes = this.value; };
    $('#e-addoil').onclick = function () { d.oils.push({ oilId: null, pct: '' }); drawOils(); live(); $$('#e-oils .oilrow input')[(d.oils.length - 1) * 2].focus(); };
    $('#e-addadd').onclick = function () { d.additives.push({ addId: null, rate: '', rateUnit: setUnit('oz'), instructions: '' }); drawAdds(); live(); };
    $('#e-cancel').onclick = function () { draft = null; go(id || copyFrom ? 'recipe-' + (id || copyFrom) : 'recipes'); };
    $('#e-save').onclick = function () {
      if (this.disabled) return;
      var rec = JSON.parse(JSON.stringify(d));
      rec.oils = rec.oils.map(function (l) { return { oilId: l.oilId, pct: num(l.pct) }; });
      rec.additives = rec.additives.filter(function (a) { return a.addId; }).map(function (a) { return { addId: a.addId, rate: num(a.rate) > 0 ? num(a.rate) : null, rateUnit: a.rateUnit, instructions: a.instructions || '' }; });
      delete rec.copyFrom;
      if (!rec.id) { rec.id = nextRecipeId(); S.recipes.push(rec); }
      else S.recipes[S.recipes.indexOf(recipe(rec.id))] = rec;
      save(); draft = null; go('recipe-' + rec.id);
    };
    if (id) drawDelete(id);
    drawOils(); drawAdds(); live();
    if (copyFrom) { $('#e-name').focus(); $('#e-name').select(); }
  }
  // A deleted recipe's id stays taken while batches still point to it, so a new recipe never inherits them.
  function nextRecipeId() {
    return nextId('R', S.recipes.concat(S.batches.map(function (b) { return { id: b.recipeId }; })));
  }
  function deleteRecipe(id) {
    S.recipes = S.recipes.filter(function (r) { return r.id !== id; });
    S.pins = S.pins.filter(function (p) { return p !== id; });
    if (S.lastOpened === id) S.lastOpened = null;
    if (ps.pick === 'r:' + id) ps.pick = '';
    save();
  }
  // Delete button at the bottom of the Edit page. It asks before deleting.
  function drawDelete(id) {
    var box = $('#e-delbox');
    box.innerHTML = '<button class="btn del" id="e-del">Delete recipe</button>';
    $('#e-del').onclick = function () {
      var n = S.batches.filter(function (b) { return b.recipeId === id; }).length;
      askDelete(box, recipe(id).name, n ? 'Its ' + (n === 1 ? 'logged batch' : n + ' logged batches') + ' will stay on the Batches page.' : '', 'Keep recipe',
        function () { drawDelete(id); $('#e-del').focus(); },
        function () { deleteRecipe(id); draft = null; go('recipes'); });
    };
  }
  // The "Delete X?" question, drawn in box.
  function askDelete(box, name, detail, keepText, onKeep, onDelete) {
    box.innerHTML = '<div class="card" role="group" aria-labelledby="delq"><p id="delq" style="margin:0 0 10px"><b>Delete ' + esc(name) + '?</b> This can\'t be undone in the app.' + (detail ? ' ' + esc(detail) : '') + '</p>' +
      '<div style="display:flex;gap:10px;flex-wrap:wrap"><button class="btn" data-keep>' + esc(keepText) + '</button><button class="btn del" data-yes>Yes, delete</button></div></div>';
    $('[data-keep]', box).onclick = onKeep;
    $('[data-yes]', box).onclick = onDelete;
    $('[data-keep]', box).focus();
    box.scrollIntoView({ block: 'center' });
  }

  function typeahead(input, items, onPick) {
    var box = null;
    function close() { if (box) { box.remove(); box = null; } }
    input.addEventListener('input', function () {
      close();
      var words = this.value.toLowerCase().split(/\s+/).filter(Boolean);
      if (!words.length) return;
      var hits = items.filter(function (it) { var n = it.name.toLowerCase(); return words.every(function (w) { return n.indexOf(w) >= 0; }); }).slice(0, 8);
      if (!hits.length) return;
      box = document.createElement('div'); box.className = 'ta';
      box.innerHTML = hits.map(function (it) { return '<button type="button" data-id="' + esc(it.id) + '">' + esc(it.name) + '</button>'; }).join('');
      box.addEventListener('mousedown', function (e) { e.preventDefault(); });
      box.addEventListener('click', function (e) { var b = e.target.closest('button'); if (!b) return; var it = hits.filter(function (h) { return h.id === b.dataset.id; })[0]; input.value = it.name; close(); onPick(it); });
      input.parentNode.appendChild(box);
    });
    input.addEventListener('blur', function () { setTimeout(close, 150); });
  }

  function drawOils() {
    var d = draft;
    $('#e-oils').innerHTML = d.oils.map(function (l, i) {
      return '<div class="oilrow" data-i="' + i + '"><div style="position:relative"><input aria-label="Oil" placeholder="Type to find an oil" value="' + esc(l.oilId ? OIL[l.oilId].name : (l.text || '')) + '"><div class="amt" data-w></div></div>' +
        '<input aria-label="Percent" type="number" inputmode="decimal" step="any" min="0" placeholder="%" value="' + esc(l.pct) + '"><button class="x" aria-label="Remove oil">×</button></div>';
    }).join('');
    $$('#e-oils .oilrow').forEach(function (row) {
      var i = +row.dataset.i, ins = $$('input', row);
      typeahead(ins[0], OIL_ITEMS, function (it) { d.oils[i].oilId = it.id; d.oils[i].text = it.name; live(); });
      ins[0].addEventListener('input', function () { d.oils[i].oilId = null; d.oils[i].text = this.value; live(); });
      ins[1].oninput = function () { d.oils[i].pct = this.value; live(); };
      $('.x', row).onclick = function () { d.oils.splice(i, 1); drawOils(); live(); };
    });
  }
  var ADD_UNITS = ['oz', 'g', 'tsp', 'Tbsp', 'cup', 'fl oz'];
  function unitOptions(cur) { return ADD_UNITS.map(function (u) { return '<option' + (cur === u ? ' selected' : '') + '>' + u + '</option>'; }).join(''); }
  // Starting amount (per lb of oils) and note filled in when one of these is picked, matched by name,
  // unless the additive has its own usual amount and note, set on its page.
  // Sodium lactate: brambleberry.com and nurturehandmade.com, for the 60% liquid.
  // Colloidal oatmeal: common 1 Tbsp per lb, elsieorganics.com and lovinsoap.com.
  // Kaolin: 1 tsp per lb, wholesalesuppliesplus.com; water per tsp of clay, brambleberry.com.
  var ADD_DEFAULTS = [
    { match: /sodium\s+lactate/i, rate: 1, rateUnit: 'tsp', instructions: 'Add to cooled lye water (about 130°F).' },
    { match: /colloidal\s+oat/i, rate: 1, rateUnit: 'Tbsp', instructions: 'Mix in oils before Lye.' },
    { match: /kaolin/i, rate: 1, rateUnit: 'tsp', instructions: 'Mix with 1 Tbsp distilled water per 1 tsp clay. Add at light trace.' }
  ];
  function usualUse(x) {
    if (x.useUnit) return { rate: x.useAmt == null ? '' : x.useAmt, rateUnit: x.useUnit === 'none' ? '' : x.useUnit, instructions: x.useNote || '' };
    return ADD_DEFAULTS.filter(function (y) { return y.match.test(x.name); })[0] || null;
  }
  // Fills only what the person hasn't typed. a.auto remembers what was filled in, so picking
  // a different additive swaps it out but never replaces the person's own amount or note.
  function fillAddDefaults(a) {
    var def = usualUse(additive(a.addId)), was = a.auto || {};
    var ownRate = a.rate !== '' && !(a.rate === was.rate && a.rateUnit === was.rateUnit);
    var ownNote = a.instructions !== '' && a.instructions !== was.instructions;
    if (!ownRate && (def || a.auto)) { a.rate = def ? def.rate : ''; a.rateUnit = (def && def.rateUnit) || setUnit('oz'); }
    if (!ownNote) a.instructions = def ? def.instructions : '';
    a.auto = def ? { rate: def.rate, rateUnit: a.rateUnit, instructions: def.instructions } : null;
  }
  // Makes an additive part of the water. It starts with all the water above 1 : 1, less what other
  // liquids already take.
  function makePart(a) {
    var taken = draft.additives.reduce(function (t, x) { return t + (x !== a && isPart(x) ? num(x.rate) : 0); }, 0);
    a.rate = +trim(Math.max(0, draft.waterRatio - MIN_WATER_RATIO - taken), 4) || '';
    a.rateUnit = PART_UNIT; a.water = null;
  }
  // Asked when a juice or milk is picked, and again when a saved recipe that has one is edited.
  // Only a newly picked one holds up Save.
  function waterQuestion(a) {
    if (!a.addId || isPart(a) || a.water === 'no' || !mayBeWater(additive(a.addId))) return '';
    return '<div class="note" role="group" aria-label="Is this part of the water?" style="margin:8px 0 0"><b>Is this part of the water?</b><br>Yes takes it out of the water. No adds it on top of the full amount of water.' +
      '<div class="seg" style="margin-top:8px"><button type="button" class="btn sm" data-water="yes">Yes, part of the water</button><button type="button" class="btn sm" data-water="no">No, add it on top</button></div></div>';
  }
  function drawAdds() {
    var d = draft;
    $('#e-adds').innerHTML = d.additives.map(function (a, i) {
      var nm = a.addId ? (additive(a.addId) || {}).name : (a.text || '');
      return '<div class="addblock" data-i="' + i + '"><div class="addrow"><div style="position:relative"><input aria-label="Additive" placeholder="Type to find an additive" value="' + esc(nm) + '"></div>' +
        '<input aria-label="Amount" type="number" inputmode="decimal" step="any" min="0" value="' + esc(num(a.rate) > 0 ? trim(num(a.rate), 4) : '') + '">' +
        (isPart(a) ? '<span class="partlbl">part' + (num(a.rate) === 1 ? '' : 's') + '</span>' : '<select aria-label="Unit">' + unitOptions(unitOf(a)) + '</select>') +
        '<button class="x" aria-label="Remove additive">×</button></div>' +
        waterQuestion(a) +
        '<select aria-label="How the amount is measured" data-how style="margin-top:6px"><option value="set"' + (isSet(a) ? ' selected' : '') + '>Set amount for this recipe</option><option value="lb"' + (isSet(a) ? '' : ' selected') + '>Amount per lb of oils</option><option value="part"' + (isPart(a) ? ' selected' : '') + '>Part of the water (for each 1 part lye)</option></select><div class="amt" data-a></div>' +
        '<textarea aria-label="Instructions" rows="2" placeholder="Instructions (e.g. add at trace)" style="margin-top:6px;min-height:0">' + esc(a.instructions) + '</textarea></div>';
    }).join('') + (d.additives.length ? '<p class="lbl" style="margin:-4px 0 8px">A set amount shows on the recipe as you type it. An amount per lb of oils changes with the batch size. Part of the water is for a liquid that replaces some of the water, such as carrot juice. Leave the amount empty to show only the note.</p>' : '');
    $$('#e-adds .addblock').forEach(function (blk) {
      var i = +blk.dataset.i, ins = $$('input', blk);
      typeahead(ins[0], S.additives.map(function (a) { return { id: a.id, name: a.name }; }), function (it) {
        var a = d.additives[i], liquid = mayBeWater(additive(it.id));
        a.addId = it.id;
        if (isPart(a) && !liquid) { a.rate = ''; a.rateUnit = setUnit('oz'); }
        fillAddDefaults(a);
        a.water = liquid && !isPart(a) ? 'ask' : null; // must be answered before Save
        drawAdds(); live();
        var yes = $('#e-adds [data-i="' + i + '"] [data-water="yes"]'); if (yes) yes.focus();
      });
      ins[0].addEventListener('input', function () { d.additives[i].addId = null; d.additives[i].text = this.value; live(); });
      ins[1].oninput = function () { d.additives[i].rate = this.value; live(); };
      $$('[data-water]', blk).forEach(function (b) {
        b.onclick = function () {
          var a = d.additives[i];
          if (b.dataset.water === 'yes') makePart(a); else a.water = 'no';
          drawAdds(); live();
        };
      });
      var us = $('select[aria-label="Unit"]', blk), how = $('[data-how]', blk);
      if (us) us.onchange = function () { d.additives[i].rateUnit = how.value === 'set' ? setUnit(us.value) : us.value; live(); };
      how.onchange = function () {
        var a = d.additives[i], was = isPart(a);
        if (how.value === 'part') {
          makePart(a);
        } else {
          var u = us ? us.value : 'oz';
          if (was) { a.rate = ''; a.water = 'no'; }
          a.rateUnit = how.value === 'set' ? setUnit(u) : u;
        }
        if (was || isPart(a)) drawAdds();
        live();
      };
      $('textarea', blk).oninput = function () { d.additives[i].instructions = this.value; };
      $('.x', blk).onclick = function () { d.additives.splice(i, 1); drawAdds(); live(); };
    });
  }
  function live() {
    var d = draft;
    var rr = { oils: d.oils.map(function (l) { return { oilId: l.oilId, pct: num(l.pct) }; }), lyeType: d.lyeType, superfat: d.superfat, waterRatio: d.waterRatio, fragranceRatio: d.fragranceRatio };
    var W = fitOils(rr, d.oilWeightOz);
    $('#e-fit').textContent = d.oilWeightOz - W > 1e-9 ? 'Oils to weigh: ' + fmtW(W) + '. Every oil is lowered by the same share to make room for the fragrance.' : '';
    var total = d.oils.reduce(function (a, l) { return a + num(l.pct); }, 0);
    var t = $('#e-tot'); t.innerHTML = '<span>Total</span><span>' + trim(total, 2) + '%</span>';
    t.classList.toggle('bad', Math.abs(total - 100) > 0.001);
    $$('#e-oils .oilrow').forEach(function (row, i) {
      var l = d.oils[i], w = $('[data-w]', row);
      w.textContent = l.oilId ? (W > 0 && num(l.pct) > 0 ? fmtW(W * num(l.pct) / 100) : '') : (l.text ? 'Pick an oil from the list' : '');
      w.classList.toggle('bad', !l.oilId && !!l.text);
    });
    var c = calc(rr, W);
    var ready = c.lye > 0 && W > 0;
    var partTotal = d.additives.reduce(function (t, a) { return t + (a.addId && isPart(a) ? num(a.rate) : 0); }, 0);
    var tooMuch = d.waterRatio >= MIN_WATER_RATIO && partTotal > d.waterRatio - MIN_WATER_RATIO + 1e-9;
    $$('#e-adds .addblock').forEach(function (blk, i) {
      var a = d.additives[i];
      if (isPart(a)) {
        var el = $('[data-a]', blk);
        el.classList.toggle('bad', tooMuch);
        $('.partlbl', blk).textContent = num(a.rate) === 1 ? 'part' : 'parts';
        el.textContent = tooMuch ? 'Too much. At ' + trim(d.waterRatio, 2) + ' : 1, only ' + trim(d.waterRatio - MIN_WATER_RATIO, 2) + ' of the water can be another liquid.' : ready && num(a.rate) > 0 ? 'This batch: ' + fmtW(c.lye * num(a.rate)) + ', taken out of the water' : '';
        return;
      }
      $('[data-a]', blk).textContent = a.addId && num(a.rate) > 0 ? (isSet(a) ? 'Shows on the recipe as ' + addAmount(a, W).text : W > 0 ? 'This batch: ' + addAmount(a, W).text : 'Enter the total oil weight to see the amount.') : '';
    });
    $('#e-kohnote').innerHTML = d.lyeType !== 'NaOH' ? '<div class="note">' + LYE_NAMES[d.lyeType] + ' amounts are not yet checked against a SoapCalc printout.</div>' : '';
    var sp = ready ? splitWater({ additives: d.additives.filter(function (a) { return a.addId; }) }, c) : null;
    $('#e-lw').innerHTML = ready ? '<div>Water</div><div>' + fmtW(sp.water) + '</div>' + sp.parts.map(function (x) { return '<div>' + esc(x.name) + '</div><div>' + fmtW(x.oz) + '</div>'; }).join('') + '<div>' + lyeLabel(d) + '</div><div>' + fmtW(c.lye) + '</div><div>Water as % of oils</div><div>' + trim(c.waterPercentOfOils, 1) + '%</div><div>Lye concentration</div><div>' + trim(c.lyeConcentration, 1) + '%</div>' : '<div class="muted">Lye and water show here once oils and weight are in.</div><div></div>';
    $('#e-frw').textContent = W > 0 && d.fragranceRatio > 0 ? 'Fragrance: ' + fmtW(c.fragrance) + ' (' + trim(d.fragranceRatio / 16 * 100, 2) + '% of the oils)' : '';
    $('#e-q').innerHTML = c.oilWeights.length ? qualitiesBlock(c) : '<span class="muted">Qualities show here as you add oils.</span>';
    var msgs = [];
    if (!d.name.trim()) msgs.push('Add a name.');
    else if (d.copyFrom && recipe(d.copyFrom) && d.name.trim() === recipe(d.copyFrom).name.trim()) msgs.push('Give the copy its own name.');
    if (Math.abs(total - 100) > 0.001) msgs.push('Oils must add up to 100%.');
    if (d.oils.some(function (l) { return !l.oilId; })) msgs.push('Pick each oil from the list.');
    if (!(W > 0)) msgs.push('Enter the oil weight.');
    if (!(d.waterRatio > 0)) msgs.push('Enter a water : lye ratio.');
    else if (d.waterRatio < MIN_WATER_RATIO) msgs.push(LOW_RATIO);
    else if (d.additives.some(function (a) { return a.addId && a.water === 'ask'; })) msgs.push('Answer "Is this part of the water?"');
    else if (d.additives.some(function (a) { return a.addId && isPart(a) && !(num(a.rate) > 0); })) msgs.push(d.waterRatio > MIN_WATER_RATIO ? 'Enter how many parts of the water the other liquid is.' : 'Raise the water : lye ratio above 1 : 1 to split the water.');
    else if (tooMuch) msgs.push('Plain water can\'t go below 1 : 1 with the lye.');
    if (!(d.cureDays >= 0)) msgs.push('Enter cure days.');
    if (!(d.superfat >= -10 && d.superfat <= 50)) msgs.push('Superfat must be −10% to 50%.');
    $('#e-msg').textContent = msgs[0] || '';
    $('#e-save').disabled = msgs.length > 0;
  }

  /* ---------- log batch, edit batch ---------- */
  function renderLog(rid) {
    var r = recipe(rid); if (!r) { main.innerHTML = '<div class="empty">Recipe not found.</div>'; return; }
    batchForm(r, null);
  }
  function renderEditBatch(id) {
    var b = batch(id); if (!b || !b.snapshot) { main.innerHTML = '<div class="empty">Batch not found.</div>'; return; }
    batchForm(b.snapshot, b);
  }
  // One form for a new batch (old = null) and for correcting a logged one. When editing, r is the
  // recipe as it was saved with the batch, so later recipe changes don't leak into it.
  function batchForm(r, old) {
    var recipeRatio = old ? (old.recipeWaterRatio != null ? old.recipeWaterRatio : r.waterRatio) : r.waterRatio;
    var cure = old ? old.cureDays : cureOf(r);
    // Batches logged before oils made room for fragrance have no desired total. They keep the oils
    // they were made with.
    var made = !!old && r.desiredOilOz == null;
    var b = old ? { name: old.name || old.recipeName, date: old.date, sizeOz: made ? old.oilOz : r.desiredOilOz, ratio: r.waterRatio, moldId: old.moldId, bars: old.bars || '', notes: old.notes || '', packaging: JSON.parse(JSON.stringify(old.packaging || [])) }
      : { name: r.name, date: todayStr(), sizeOz: r.oilWeightOz, ratio: r.waterRatio, moldId: '', bars: '', notes: '', packaging: [] };
    main.innerHTML = '<h1>' + (old ? 'Edit batch' : 'Log batch') + '</h1><p class="muted" style="margin:-6px 0 12px">' + esc(r.name) + '</p>' +
      '<div class="card"><div class="f"><label for="b-name">Batch name <span class="muted">(add "test" for a test batch)</span></label><input id="b-name" value="' + esc(b.name) + '"></div>' +
      '<div class="f2 f"><div><label for="b-date">Date made</label><input id="b-date" type="date" value="' + b.date + '"></div>' +
      '<div><label for="b-w">Batch size (' + (made ? 'oil weight' : 'desired total oils') + ', ' + U() + ')</label><input id="b-w" type="number" inputmode="decimal" step="any" min="0" value="' + trim(toU(b.sizeOz), E.DECIMALS[U()]) + '"></div></div>' +
      '<div class="f"><label for="b-ratio">Water : lye ratio <span class="muted">(this batch only)</span></label><div style="display:flex;gap:6px;align-items:center"><input id="b-ratio" type="number" inputmode="decimal" step="any" min="0" value="' + trim(b.ratio, 4) + '" style="max-width:110px"><span>: 1</span></div><div class="amt" id="b-rnote"></div></div>' +
      '<div class="f2 f"><div><label for="b-mold">Mold</label><select id="b-mold"><option value="">' + (S.molds.length ? 'Pick a mold' : 'No molds yet') + '</option>' + S.molds.map(function (m) { return '<option value="' + esc(m.id) + '"' + (m.id === b.moldId ? ' selected' : '') + '>' + esc(m.name) + '</option>'; }).join('') + '</select></div>' +
      '<div><label for="b-bars">Number of bars <span class="muted">(or enter after cutting)</span></label><input id="b-bars" type="number" inputmode="numeric" min="0" step="1" value="' + esc(b.bars) + '"></div></div>' +
      (S.molds.length ? '' : '<p class="lbl" style="margin:-4px 0 10px">Add molds on the <a href="#molds">Molds</a> page.</p>') +
      '<div class="f" style="margin:0"><label for="b-notes">Notes</label><textarea id="b-notes">' + esc(b.notes) + '</textarea></div></div>' +
      '<div class="card"><h2>Packaging</h2><div id="b-pack"></div></div>' +
      '<div class="card"><div class="f"><label for="b-cure">Days to cure <span class="muted">(this batch only)</span></label><input id="b-cure" type="number" inputmode="numeric" min="0" step="1" value="' + esc(cure) + '" style="max-width:110px"><div class="amt" id="b-cnote"></div></div>' +
      '<div class="kv"><div>Cure-ready date</div><div id="b-ready"></div><div>Lot number</div><div id="b-lot"></div></div><div class="amt" id="b-lnote"></div></div>' +
      '<p class="lbl">Amounts for this batch</p><div id="b-amts"></div>' +
      '<div class="savebar"><button class="btn" id="b-cancel">Cancel</button><button class="btn p" id="b-save">' + (old ? 'Save changes' : 'Save batch') + '</button></div>';
    function draw() {
      $('#b-ready').textContent = b.date && cure != null ? niceDate(addDays(b.date, cure)) : '—';
      $('#b-cnote').classList.toggle('bad', cure == null);
      $('#b-cnote').textContent = cure == null ? 'Enter a whole number of days.' : cure !== cureOf(r) ? 'Recipe uses ' + cureOf(r) + ' days. The saved recipe will not change.' : '';
      var lot = b.date ? lotFor(b.date, old) : '';
      $('#b-lot').textContent = lot || '—';
      $('#b-lnote').textContent = old && lot && lotOf(old) && lot !== lotOf(old) ? 'Changes from ' + lotOf(old) + ' because the date is now in another month. Update any soap already labeled.' : '';
      var rr = JSON.parse(JSON.stringify(r)); rr.waterRatio = b.ratio;
      var changed = Math.abs(b.ratio - recipeRatio) > 1e-9, low = b.ratio > 0 && b.ratio < MIN_WATER_RATIO;
      $('#b-rnote').classList.toggle('bad', low);
      $('#b-rnote').textContent = low ? LOW_RATIO : changed ? 'Recipe uses ' + trim(recipeRatio, 2) + ' : 1. The saved recipe will not change.' : '';
      $('#b-amts').innerHTML = b.sizeOz > 0 && b.ratio >= MIN_WATER_RATIO ? normalView(rr, b.sizeOz, made) : '<div class="empty">Enter a batch size and a water : lye ratio of 1 : 1 or more.</div>';
      $('#b-save').disabled = !(b.date && cure != null && b.sizeOz > 0 && b.ratio >= MIN_WATER_RATIO);
    }
    $('#b-date').oninput = function () { b.date = this.value; draw(); };
    $('#b-cure').oninput = function () { cure = cureDaysOf(this.value); draw(); };
    $('#b-w').oninput = function () { b.sizeOz = fromU(num(this.value)); draw(); };
    $('#b-name').oninput = function () { b.name = this.value; };
    $('#b-ratio').oninput = function () { b.ratio = num(this.value); draw(); };
    $('#b-mold').onchange = function () {
      // The mold fills in the bar count, but never over a count the person entered on a logged batch.
      var was = mold(b.moldId), counted = old && num(b.bars) > 0 && !(was && num(b.bars) === was.bars);
      b.moldId = this.value; var m = mold(b.moldId); if (m && !counted) { b.bars = m.bars; $('#b-bars').value = m.bars; }
    };
    $('#b-bars').oninput = function () { b.bars = this.value; };
    $('#b-notes').oninput = function () { b.notes = this.value; };
    bindPackRows($('#b-pack'), b.packaging, function () { });
    $('#b-cancel').onclick = function () { go(old ? 'batch-' + old.id : 'recipe-' + r.id); };
    $('#b-save').onclick = function () {
      if (!b.date || cure == null || !(b.sizeOz > 0) || !(b.ratio >= MIN_WATER_RATIO)) return;
      var snap = JSON.parse(JSON.stringify(r)); snap.waterRatio = b.ratio;
      if (!made) snap.desiredOilOz = b.sizeOz;
      snap.lot = lotFor(b.date, old);
      var oilOz = made ? b.sizeOz : fitOils(snap, b.sizeOz);
      var c = calc(snap, oilOz), sp = splitWater(snap, c);
      var v = {
        name: b.name.trim() || (old ? old.recipeName : r.name), date: b.date, cureDays: cure, oilOz: oilOz, moldId: b.moldId, bars: parseInt(b.bars, 10) || 0, notes: b.notes,
        packaging: b.packaging.filter(function (x) { return x.packId; }),
        snapshot: snap, calculated: { lye: c.lye, water: sp.water, fragrance: c.fragrance }
      };
      if (old) { Object.assign(old, v); save(); go('batch-' + old.id); return; }
      S.batches.push(Object.assign({ id: nextId('B', S.batches), recipeId: r.id, recipeName: r.name, recipeWaterRatio: r.waterRatio, status: 'active' }, v));
      save(); go('batches');
    };
    draw();
  }

  /* ---------- batches ---------- */
  var showDone = false;
  var find = { y: '', m: '' }; // year and month made, for finding done batches
  var MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  function readyDate(b) { return addDays(b.date, b.cureDays); }
  function renderBatches() {
    main.innerHTML = '<h1>Batches</h1><div class="card"><h2>Find done batches</h2><div class="f2"><div><label for="fy">Year made</label><select id="fy"></select></div>' +
      '<div><label for="fm">Month made</label><select id="fm"><option value="">Any month</option>' + MONTHS.map(function (n, i) { var v = ('0' + (i + 1)).slice(-2); return '<option value="' + v + '">' + n + '</option>'; }).join('') + '</select></div></div>' +
      '<div id="ff" style="display:flex;align-items:center;gap:10px;margin-top:10px"><div id="fr" role="status" style="flex:1"></div><button class="btn sm" id="fc">Clear</button></div></div>' +
      '<label class="switch" for="sd" id="sdl"><input id="sd" type="checkbox"' + (showDone ? ' checked' : '') + '> Show done batches</label><div id="bl"></div>';
    function draw() {
      var t = todayStr(), finding = !!(find.y || find.m);
      var years = S.batches.filter(function (b) { return b.status === 'done' && b.date; }).map(function (b) { return b.date.slice(0, 4); }).concat(find.y || [])
        .filter(function (y, i, all) { return all.indexOf(y) === i; }).sort().reverse();
      $('#fy').innerHTML = '<option value="">Any year</option>' + years.map(function (y) { return '<option>' + esc(y) + '</option>'; }).join('');
      $('#fy').value = find.y; $('#fm').value = find.m;
      // While finding, only done batches from that time show, so the switch has nothing to do.
      $('#sdl').style.display = finding ? 'none' : ''; $('#ff').style.display = finding ? 'flex' : 'none';
      var list = S.batches.filter(function (b) {
        return finding ? b.status === 'done' && (!find.y || b.date.slice(0, 4) === find.y) && (!find.m || b.date.slice(5, 7) === find.m) : showDone || b.status !== 'done';
      }).sort(finding ? function (a, b) { return b.date.localeCompare(a.date) || lotOf(b).localeCompare(lotOf(a)); }
        : function (a, b) { return readyDate(a).localeCompare(readyDate(b)); });
      var when = [find.m && MONTHS[+find.m - 1], find.y].filter(Boolean).join(' ');
      $('#fr').textContent = finding ? (list.length || 'No') + ' done batch' + (list.length === 1 ? '' : 'es') + ' made in ' + when + (list.length ? '. Tap ' + (list.length === 1 ? 'it' : 'one') + ' to read it.' : '.') : '';
      if (finding && !list.length) { $('#bl').innerHTML = ''; return; }
      $('#bl').innerHTML = list.length ? '<div class="list">' + list.map(function (b) {
        var done = b.status === 'done', ready = readyDate(b) <= t;
        return '<div class="row' + (done && !finding ? ' done' : '') + '"><a class="main" href="#batch-' + esc(b.id) + '" style="padding:0;border:0;min-height:0;display:block"><div>' + esc(b.name || b.recipeName) + ' ' + (ready && !done ? '<span class="badge">Ready</span>' : '') + '</div>' +
          '<div class="sub">' + (lotOf(b) ? 'Lot ' + esc(lotOf(b)) + '<br>' : '') + 'Made ' + niceDate(b.date) + ' · Ready ' + niceDate(readyDate(b)) + ' · ' + (b.bars ? b.bars + ' bars' : 'bars not entered') + '</div></a>' +
          '<button class="btn sm" data-done="' + esc(b.id) + '">' + (done ? 'Undo done' : 'Done') + '</button><button class="x" data-del="' + esc(b.id) + '" aria-label="Delete ' + esc(b.name || b.recipeName) + ', made ' + niceDate(b.date) + '" title="Delete">×</button></div><div data-ask="' + esc(b.id) + '"></div>';
      }).join('') + '</div>' : '<div class="empty">No batches yet. Open a recipe and tap Log batch.</div>';
      $$('[data-done]').forEach(function (btn) { btn.onclick = function () { var b = batch(btn.dataset.done); b.status = b.status === 'done' ? 'active' : 'done'; save(); draw(); }; });
      $$('[data-del]').forEach(function (x) {
        var box = $('[data-ask="' + x.dataset.del + '"]');
        x.onclick = function () {
          $$('[data-ask]').forEach(function (b) { b.innerHTML = ''; });
          askDeleteBatch(box, x.dataset.del, function () { box.innerHTML = ''; x.focus(); });
        };
      });
    }
    $('#sd').onchange = function () { showDone = this.checked; draw(); };
    $('#fy').onchange = function () { find.y = this.value; draw(); };
    $('#fm').onchange = function () { find.m = this.value; draw(); };
    $('#fc').onclick = function () { find.y = find.m = ''; draw(); $('#fy').focus(); };
    draw();
  }
  function askDeleteBatch(box, id, onKeep) {
    var b = batch(id);
    askDelete(box, b.name || b.recipeName, 'Made ' + niceDate(b.date) + '. Its bar count, weights, notes and packaging go with it.' + (recipe(b.recipeId) ? ' The recipe stays.' : '') +
      (lotOf(b) ? ' If soap is already labeled ' + lotOf(b) + ', keep the batch and mark it Done instead, because a new batch could get the same lot number.' : ''), 'Keep batch', onKeep, function () {
      S.batches = S.batches.filter(function (x) { return x.id !== id; });
      if (ps.pick === 'b:' + id) ps.pick = '';
      save(); go('batches');
    });
  }
  function renderBatch(id) {
    var b = batch(id); if (!b) { main.innerHTML = '<div class="empty">Batch not found.</div>'; return; }
    var r = b.snapshot, m = mold(b.moldId), mode = 'normal';
    main.innerHTML = '<h1>' + esc(b.name || b.recipeName) + '</h1>' + (b.name && b.name !== b.recipeName ? '<p class="muted" style="margin:-6px 0 12px">Recipe: ' + esc(b.recipeName) + '</p>' : '') +
      '<div class="tabs4" style="grid-template-columns:repeat(3,minmax(0,1fr))"><button class="btn on" data-m="normal">Normal</button><button class="btn" data-m="details">Details</button><a class="btn" href="#editbatch-' + esc(b.id) + '">Edit</a></div>' +
      '<div class="card"><div class="kv">' + (lotOf(b) ? '<div>Lot number</div><div><b>' + esc(lotOf(b)) + '</b></div>' : '') + '<div>Date made</div><div>' + niceDate(b.date) + '</div><div>Cure-ready</div><div id="bcr">' + niceDate(readyDate(b)) + '</div>' +
      '<div>Mold</div><div>' + (m ? esc(m.name) : '—') + '</div>' + (b.recipeWaterRatio != null && Math.abs(b.snapshot.waterRatio - b.recipeWaterRatio) > 1e-9 ? '<div>Water : lye <span class="lbl">changed for this batch</span></div><div>' + trim(b.snapshot.waterRatio, 2) + ' : 1 <span class="lbl">(recipe ' + trim(b.recipeWaterRatio, 2) + ')</span></div>' : '') + '</div><div class="f2" style="margin-top:10px"><div><label for="bb">Number of bars</label><input id="bb" type="number" inputmode="numeric" min="0" step="1" value="' + (b.bars || '') + '" placeholder="Enter after cutting"></div>' +
      '<div><label for="bcw">Cured weight (' + U() + ')</label><input id="bcw" type="number" inputmode="decimal" min="0" step="any" value="' + (b.curedOz ? trim(toU(b.curedOz), E.DECIMALS[U()]) : '') + '" placeholder="Weigh after cure"></div>' +
      '<div><label for="bcd">Days to cure</label><input id="bcd" type="number" inputmode="numeric" min="0" step="1" value="' + esc(b.cureDays) + '"></div></div>' +
      (b.notes ? '<p style="margin:8px 0 0;white-space:pre-wrap">' + esc(b.notes) + '</p>' : '') + '</div>' +
      '<div class="card"><h2>Packaging</h2><div id="bpk"></div></div><div id="rv"></div><div id="b-delbox"></div><button class="btn del" id="b-del">Delete batch</button>';
    $('#b-del').onclick = function () { var x = this; x.hidden = true; askDeleteBatch($('#b-delbox'), id, function () { $('#b-delbox').innerHTML = ''; x.hidden = false; x.focus(); }); };
    b.packaging = b.packaging || [];
    bindPackRows($('#bpk'), b.packaging, save);
    $('#bb').oninput = function () { b.bars = parseInt(this.value, 10) || 0; save(); };
    $('#bcd').oninput = function () { var v = cureDaysOf(this.value); if (v == null) return; b.cureDays = v; $('#bcr').textContent = niceDate(readyDate(b)); save(); };
    $('#bcd').onblur = function () { this.value = b.cureDays; };
    $('#bcw').oninput = function () { var v = num(this.value); b.curedOz = v > 0 ? fromU(v) : null; save(); };
    function draw() { $('#rv').innerHTML = mode === 'normal' ? normalView(r, b.oilOz, true) : detailsView(r, b.oilOz, true); $$('[data-m]').forEach(function (x) { x.classList.toggle('on', x.dataset.m === mode); }); }
    $$('[data-m]').forEach(function (x) { x.onclick = function () { mode = x.dataset.m; draw(); }; });
    draw();
  }

  /* ---------- oils ---------- */
  var OCOLS = [['sap_naoh', 'SAP NaOH'], ['sap_koh', 'SAP KOH'], ['iodine', 'Iodine'], ['ins', 'INS']].concat(FA).concat([['cost', 'Cost']]);
  var os = { col: 'sap_naoh', dir: -1, q: '' };
  function oilVal(o, k) {
    if (k === 'sap_naoh') return o.sap_koh * E.NAOH_PER_KOH;
    if (k === 'cost') return perCostUnit(oilCostOz(o.oil_id));
    return o[k];
  }
  function fmtOil(o, k) {
    var v = oilVal(o, k);
    if (v == null) return '—';
    if (k === 'cost') return money(v);
    if (k === 'sap_naoh') return v.toFixed(4);
    if (k === 'sap_koh') return String(v);
    return String(v);
  }
  function renderOils() {
    main.innerHTML = '<h1>Oils</h1><div class="search"><input id="oq" type="search" placeholder="Find an oil" aria-label="Find an oil" value="' + esc(os.q) + '"></div>' +
      '<div class="narrow"><div class="f"><label for="oc">Show and sort by</label><select id="oc">' + OCOLS.map(function (c) { return '<option value="' + c[0] + '"' + (os.col === c[0] ? ' selected' : '') + '>' + c[1] + (c[0] === 'cost' ? ' per ' + S.settings.costUnit : '') + '</option>'; }).join('') + '</select></div><div id="ol"></div></div>' +
      '<div class="wide"><p class="lbl">Tap a column name to sort. Tap an oil to open it.</p><div class="chart"><table id="ot"></table></div></div>';
    function sorted() {
      var words = os.q.toLowerCase().split(/\s+/).filter(Boolean);
      return OILS.filter(function (o) { var n = o.name.toLowerCase(); return words.every(function (w) { return n.indexOf(w) >= 0; }); })
        .sort(function (a, b) {
          if (os.col === 'name') return os.dir * a.name.localeCompare(b.name);
          var x = oilVal(a, os.col), y = oilVal(b, os.col);
          if (x == null && y == null) return a.name.localeCompare(b.name);
          if (x == null) return 1; if (y == null) return -1;
          return os.dir * (x - y) || a.name.localeCompare(b.name);
        });
    }
    function draw() {
      var list = sorted(), lab = OCOLS.filter(function (c) { return c[0] === os.col; })[0];
      $('#ol').innerHTML = '<div class="list">' + list.map(function (o) {
        return '<a href="#oil-' + o.oil_id + '"><div class="main">' + esc(o.name) + '</div><div class="val">' + fmtOil(o, os.col) + '</div></a>';
      }).join('') + '</div>';
      var cols = [['name', 'Oil']].concat(OCOLS);
      $('#ot').innerHTML = '<thead><tr>' + cols.map(function (c) { return '<th data-k="' + c[0] + '"' + (c[0] !== 'name' ? ' class="n"' : '') + '>' + c[1] + (os.col === c[0] ? (os.dir > 0 ? ' ▲' : ' ▼') : '') + '</th>'; }).join('') + '</tr></thead><tbody>' +
        list.map(function (o) { return '<tr data-id="' + o.oil_id + '">' + cols.map(function (c) { return c[0] === 'name' ? '<td>' + esc(o.name) + '</td>' : '<td class="n">' + fmtOil(o, c[0]) + '</td>'; }).join('') + '</tr>'; }).join('') + '</tbody>';
      $$('#ot th').forEach(function (th) { th.onclick = function () { var k = th.dataset.k; if (os.col === k) os.dir = -os.dir; else { os.col = k; os.dir = k === 'name' ? 1 : -1; } draw(); var sel = $('#oc'); if (k !== 'name') sel.value = k; }; });
      $$('#ot tbody tr').forEach(function (tr) { tr.onclick = function () { go('oil-' + tr.dataset.id); }; });
    }
    $('#oq').oninput = function () { os.q = this.value; draw(); };
    $('#oc').onchange = function () { os.col = this.value; os.dir = -1; draw(); };
    draw();
  }
  var PUNITS = ['oz', 'lb', 'g', 'fl oz'];
  function priceEditor(p, onChange) {
    return '<div class="f2 f"><div><label for="p-price">Purchase price ($)</label><input id="p-price" type="number" inputmode="decimal" step="any" min="0" value="' + esc(p.price == null ? '' : p.price) + '"></div>' +
      '<div><label for="p-qty">Container size</label><div style="display:flex;gap:6px"><input id="p-qty" type="number" inputmode="decimal" step="any" min="0" value="' + esc(p.qty == null ? '' : p.qty) + '"><select id="p-unit" style="max-width:90px">' + PUNITS.map(function (u) { return '<option' + (p.unit === u ? ' selected' : '') + '>' + u + '</option>'; }).join('') + '</select></div></div></div>' +
      '<div class="kv"><div><b>Cost</b></div><div id="p-cost"></div></div>';
  }
  function bindPrice(p, after) {
    function upd() { $('#p-cost').textContent = costText(costPerOz(p.price, p.qty, p.unit), p.unit); }
    $('#p-price').oninput = function () { p.price = this.value === '' ? null : num(this.value); upd(); after(); };
    $('#p-qty').oninput = function () { p.qty = this.value === '' ? null : num(this.value); upd(); after(); };
    $('#p-unit').onchange = function () { p.unit = this.value; upd(); after(); };
    upd();
  }
  function renderOil(id) {
    var o = OIL[id]; if (!o) { main.innerHTML = '<div class="empty">Oil not found.</div>'; return; }
    var p = JSON.parse(JSON.stringify(oilPrice(id)));
    main.innerHTML = '<h1>' + esc(o.name) + '</h1>' + (o.inci_name ? '<p class="muted" style="margin:-6px 0 12px">' + esc(o.inci_name) + '</p>' : '') +
      '<div class="grid2"><div class="card"><h2>Values</h2><div class="kv"><div>SAP NaOH</div><div>' + (o.sap_koh * E.NAOH_PER_KOH).toFixed(4) + '</div><div>SAP KOH</div><div>' + o.sap_koh + '</div><div>Iodine</div><div>' + o.iodine + '</div><div>INS</div><div>' + o.ins + '</div></div></div>' +
      '<div class="card"><h2>Fatty acids</h2><div class="kv">' + FA.map(function (f) { return '<div>' + f[1] + '</div><div>' + o[f[0]] + '</div>'; }).join('') + '</div></div></div>' +
      '<p class="lbl" style="margin:8px 0 12px">Source: SoapCalc oil chart (soapcalc.net/oil-list), pulled 2026-12-18.</p>' +
      '<div class="card"><h2>Price</h2>' + priceEditor(p) + '</div>';
    bindPrice(p, function () { S.oilPrices[id] = p; save(); });
  }

  /* ---------- additives ---------- */
  function renderAdditives() {
    var list = S.additives.slice().sort(function (a, b) { return a.name.localeCompare(b.name); });
    main.innerHTML = '<h1>Additives</h1><div class="topright"><button class="btn p" id="a-new">Add additive</button></div>' + (list.length ? '<div class="list">' + list.map(function (a) {
      return '<div class="row" data-id="' + esc(a.id) + '"><a class="main" href="#additive-' + esc(a.id) + '" style="padding:0;border:0;min-height:0"><div class="main"><div>' + esc(a.name || 'No name') + '</div><div class="sub">' + esc(a.type) + '</div></div><div class="val" style="font-size:14px;text-align:right">' + esc(addCostOz(a) != null ? money(perCostUnit(addCostOz(a))) + ' / ' + S.settings.costUnit : (a.unit === 'fl oz' ? 'by fl oz' : '—')) + '</div></a>' +
        '<button class="x" aria-label="Delete ' + esc(a.name || 'additive') + '" title="Delete">×</button></div><div data-ask="' + esc(a.id) + '"></div>';
    }).join('') + '</div>' : '<div class="empty">No additives yet.</div>');
    $('#a-new').onclick = function () { var a = { id: nextAdditiveId(), name: '', type: '', price: null, qty: null, unit: 'oz', isNew: true }; S.additives.push(a); save(); go('additive-' + a.id); };
    $$('.list .row').forEach(function (row) {
      var id = row.dataset.id, x = $('.x', row), box = $('[data-ask="' + id + '"]');
      x.onclick = function () {
        $$('[data-ask]').forEach(function (b) { b.innerHTML = ''; });
        askDeleteAdditive(box, id, function () { box.innerHTML = ''; x.focus(); });
      };
    });
  }
  // A deleted additive's id stays taken while a recipe or batch still points to it.
  function nextAdditiveId() {
    var used = S.additives.slice();
    S.recipes.concat(S.batches.map(function (b) { return b.snapshot || {}; })).forEach(function (r) { (r.additives || []).forEach(function (a) { used.push({ id: a.addId }); }); });
    return nextId('AD', used);
  }
  function usesAdditive(r, id) { return (r.additives || []).some(function (a) { return a.addId === id; }); }
  // Pricing reads these three prices by id.
  var PRICED = { AD001: 'lye', AD002: 'water', AD004: 'fragrance' };
  function askDeleteAdditive(box, id, onKeep) {
    var a = additive(id), rs = S.recipes.filter(function (r) { return usesAdditive(r, id); });
    var detail = (rs.length ? 'It will also be taken out of ' + (rs.length === 1 ? 'this recipe: ' : 'these ' + rs.length + ' recipes: ') + rs.map(function (r) { return r.name; }).join(', ') + '. ' : '') +
      (S.batches.some(function (b) { return b.snapshot && usesAdditive(b.snapshot, id); }) ? 'Logged batches keep it. ' : '') +
      (PRICED[id] ? 'Pricing uses its price for ' + PRICED[id] + ', so that cost will be missing. ' : '');
    askDelete(box, a.name || 'this additive', detail.trim(), 'Keep additive', onKeep, function () { deleteAdditive(id); go('additives'); });
  }
  function deleteAdditive(id) {
    var name = additive(id).name;
    S.batches.forEach(function (b) { ((b.snapshot && b.snapshot.additives) || []).forEach(function (l) { if (l.addId === id) l.name = name; }); });
    S.recipes.forEach(function (r) { if (usesAdditive(r, id)) r.additives = r.additives.filter(function (l) { return l.addId !== id; }); });
    S.additives = S.additives.filter(function (a) { return a.id !== id; });
    save();
  }
  function renderAdditive(id) {
    var a = additive(id); if (!a) { main.innerHTML = '<div class="empty">Additive not found.</div>'; return; }
    main.innerHTML = '<h1>' + (a.name ? esc(a.name) : 'New additive') + '</h1>' +
      '<div class="card"><div class="f"><label for="a-name">Name</label><input id="a-name" value="' + esc(a.name) + '"></div>' +
      '<div class="f" style="margin:0"><label for="a-type">Type <span class="muted">("Scent" counts for the No scent filter)</span></label><input id="a-type" list="a-types" value="' + esc(a.type) + '"><datalist id="a-types">' + ['Scent', 'Colorant', 'Clay', 'Liquid', 'Additive', 'Lye'].map(function (t) { return '<option value="' + t + '">'; }).join('') + '</datalist></div></div>' +
      '<div class="card"><h2>Use in recipes</h2><div id="a-use"></div></div>' +
      '<div class="card"><h2>Price</h2>' + priceEditor(a) + '</div>' +
      '<div id="a-delbox"></div><button class="btn" id="a-back">Back to Additives</button> <button class="btn del" id="a-del">Delete additive</button>';
    drawUsual(a);
    $('#a-del').onclick = function () { var b = this; b.hidden = true; askDeleteAdditive($('#a-delbox'), id, function () { $('#a-delbox').innerHTML = ''; b.hidden = false; b.focus(); }); };
    $('#a-name').oninput = function () { a.name = this.value; save(); };
    $('#a-type').oninput = function () { a.type = this.value; save(); };
    bindPrice(a, save);
    $('#a-back').onclick = function () { if (a.isNew && !a.name.trim()) S.additives.splice(S.additives.indexOf(a), 1); delete a.isNew; save(); go('additives'); };
  }

  // Optional usual amount and note, filled in when the additive is picked in a recipe.
  function drawUsual(a) {
    if (!canSaveUsual) { $('#a-use').innerHTML = '<p class="muted" style="margin:0;font-size:14px">A usual amount and note can be saved here once the Sheet\'s script is updated. You can already type a set amount or note on each recipe.</p>'; return; }
    var u = usualUse(a) || { rate: '', rateUnit: '', instructions: '' }, how = !u.rateUnit ? 'none' : isSet(u) ? 'set' : 'lb';
    $('#a-use').innerHTML = '<div class="f"><label for="u-how">Usual amount <span class="muted">(optional)</span></label><select id="u-how">' +
      [['none', 'None, I enter it on each recipe'], ['set', 'Set amount'], ['lb', 'Amount per lb of oils']].map(function (o) { return '<option value="' + o[0] + '"' + (how === o[0] ? ' selected' : '') + '>' + o[1] + '</option>'; }).join('') + '</select></div>' +
      '<div class="f2 f" id="u-row"><div><label for="u-amt">Amount</label><input id="u-amt" type="number" inputmode="decimal" step="any" min="0" value="' + esc(num(u.rate) > 0 ? trim(num(u.rate), 4) : '') + '"></div>' +
      '<div><label for="u-unit">Unit</label><select id="u-unit">' + unitOptions(unitOf(u)) + '</select></div></div>' +
      '<div class="f"><label for="u-note">Note <span class="muted">(optional)</span></label><textarea id="u-note" rows="2" style="min-height:0" placeholder="e.g. Add at trace">' + esc(u.instructions) + '</textarea></div>' +
      '<p class="lbl" style="margin:0">Filled in when you add this to a recipe, where you can change it. Saved recipes stay as they are.</p>';
    function show() { $('#u-row').style.display = $('#u-how').value === 'none' ? 'none' : ''; }
    function store() {
      var h = $('#u-how').value, unit = $('#u-unit').value, v = num($('#u-amt').value);
      a.useUnit = h === 'none' ? 'none' : h === 'set' ? setUnit(unit) : unit;
      a.useAmt = h !== 'none' && v > 0 ? v : null;
      a.useNote = $('#u-note').value;
      show(); save();
    }
    $('#u-how').onchange = $('#u-unit').onchange = $('#u-amt').oninput = $('#u-note').oninput = store;
    show();
  }

  /* ---------- packaging ---------- */
  // Each item: name, price paid, how many pieces that buys. Cost per piece = price / pieces.
  function packCost(k) { return num(k.price) > 0 && num(k.pieces) > 0 ? num(k.price) / num(k.pieces) : null; }
  function renderPackaging() {
    S.packaging = S.packaging || [];
    var list = S.packaging.slice().sort(function (a, b) { return a.name.localeCompare(b.name); });
    main.innerHTML = '<h1>Packaging</h1><div class="topright"><button class="btn p" id="k-new">Add packaging</button></div>' +
      (list.length ? '<div class="list">' + list.map(function (k) {
        return '<a href="#pack-' + esc(k.id) + '"><div class="main">' + esc(k.name) + '</div><div class="val" style="font-size:14px">' + (packCost(k) != null ? money(packCost(k)) + ' each' : 'No price yet') + '</div></a>';
      }).join('') + '</div>' : '<div class="empty">No packaging yet. Add items like labels, wraps or boxes.</div>');
    $('#k-new').onclick = function () { var k = { id: nextId('PK', S.packaging), name: '', price: null, pieces: null, isNew: true }; S.packaging.push(k); save(); go('pack-' + k.id); };
  }
  function renderPack(id) {
    S.packaging = S.packaging || [];
    var k = S.packaging.filter(function (x) { return x.id === id; })[0];
    if (!k) { main.innerHTML = '<div class="empty">Packaging item not found.</div>'; return; }
    main.innerHTML = '<h1>' + (k.name ? esc(k.name) : 'New packaging') + '</h1>' +
      '<div class="card"><div class="f"><label for="k-name">Name</label><input id="k-name" value="' + esc(k.name) + '" placeholder="e.g. Label, Shrink wrap, Box"></div>' +
      '<div class="f2 f"><div><label for="k-price">Price paid ($)</label><input id="k-price" type="number" inputmode="decimal" min="0" step="any" value="' + esc(k.price == null ? '' : k.price) + '"></div>' +
      '<div><label for="k-pcs">Pieces it buys</label><input id="k-pcs" type="number" inputmode="numeric" min="0" step="1" value="' + esc(k.pieces == null ? '' : k.pieces) + '"></div></div>' +
      '<div class="kv"><div><b>Cost per piece</b></div><div id="k-cost"></div></div></div>' +
      '<button class="btn" id="k-back">Back to Packaging</button> <button class="btn" id="k-del">Delete</button>';
    function upd() { var c = packCost(k); $('#k-cost').textContent = c != null ? money(c) : 'No price yet'; }
    $('#k-name').oninput = function () { k.name = this.value; save(); };
    $('#k-price').oninput = function () { k.price = this.value === '' ? null : num(this.value); save(); upd(); };
    $('#k-pcs').oninput = function () { k.pieces = this.value === '' ? null : num(this.value); save(); upd(); };
    $('#k-back').onclick = function () { if (k.isNew && !k.name.trim()) S.packaging.splice(S.packaging.indexOf(k), 1); delete k.isNew; save(); go('packaging'); };
    $('#k-del').onclick = function () {
      var b = this; if (!b.dataset.sure) { b.dataset.sure = '1'; b.textContent = 'Tap again to delete'; return; }
      S.packaging.splice(S.packaging.indexOf(k), 1); save(); go('packaging');
    };
    upd();
  }

  // Packaging rows on a batch: [{packId, perBar}]
  function packRowsHtml(rows) {
    var items = (S.packaging || []).slice().sort(function (a, b) { return a.name.localeCompare(b.name); });
    if (!items.length) return '<p class="muted" style="margin:0;font-size:14px">No packaging items yet. Add them on the <a href="#packaging">Packaging</a> page.</p>';
    return rows.map(function (r, i) {
      return '<div class="oilrow" data-i="' + i + '"><select aria-label="Packaging item"><option value="">Pick an item</option>' + items.map(function (k) { return '<option value="' + esc(k.id) + '"' + (r.packId === k.id ? ' selected' : '') + '>' + esc(k.name) + '</option>'; }).join('') + '</select>' +
        '<input aria-label="Pieces per bar" type="number" inputmode="decimal" min="0" step="any" value="' + esc(r.perBar) + '"><button class="x" aria-label="Remove">×</button></div>';
    }).join('') + '<p class="lbl" style="margin:-2px 0 8px">Number = pieces per bar.</p><button class="btn sm" data-addpack>+ Add packaging</button>';
  }
  function bindPackRows(box, rows, onChange) {
    function draw() {
      box.innerHTML = packRowsHtml(rows);
      $$('.oilrow', box).forEach(function (row) {
        var i = +row.dataset.i;
        $('select', row).onchange = function () { rows[i].packId = this.value; onChange(); };
        $('input', row).oninput = function () { rows[i].perBar = num(this.value); onChange(); };
        $('.x', row).onclick = function () { rows.splice(i, 1); onChange(); draw(); };
      });
      var add = $('[data-addpack]', box); if (add) add.onclick = function () { rows.push({ packId: '', perBar: 1 }); onChange(); draw(); };
    }
    draw();
  }

  /* ---------- molds ---------- */
  function renderMolds() {
    main.innerHTML = '<h1>Molds</h1><div id="ml"></div>' +
      '<div class="card" style="margin-top:12px"><h2>Add a mold</h2><div class="f2 f"><div><label for="m-name">Name</label><input id="m-name"></div><div><label for="m-bars">Bars</label><input id="m-bars" type="number" inputmode="numeric" min="1" step="1"></div></div><button class="btn p" id="m-add">Add mold</button></div>';
    function draw() {
      $('#ml').innerHTML = S.molds.length ? '<div class="list">' + S.molds.map(function (m) {
        return '<div class="row" data-id="' + esc(m.id) + '"><input aria-label="Mold name" value="' + esc(m.name) + '" style="flex:1"><input aria-label="Bars" type="number" inputmode="numeric" min="1" step="1" value="' + esc(m.bars) + '" style="width:80px"><span class="lbl">bars</span><button class="x" aria-label="Delete mold">×</button></div>';
      }).join('') + '</div>' : '<div class="empty">No molds yet.</div>';
      $$('#ml .row').forEach(function (row) {
        var m = mold(row.dataset.id), ins = $$('input', row);
        ins[0].oninput = function () { m.name = this.value; save(); };
        ins[1].oninput = function () { m.bars = parseInt(this.value, 10) || 0; save(); };
        $('.x', row).onclick = function () { S.molds.splice(S.molds.indexOf(m), 1); save(); draw(); };
      });
    }
    $('#m-add').onclick = function () {
      var n = $('#m-name').value.trim(), b = parseInt($('#m-bars').value, 10);
      if (!n || !(b > 0)) return;
      S.molds.push({ id: nextId('M', S.molds), name: n, bars: b }); save(); $('#m-name').value = ''; $('#m-bars').value = ''; draw();
    };
    draw();
  }

  /* ---------- pricing ---------- */
  var ps = { pick: '', level: 'Retail', bars: '' };
  function renderPricing() {
    if (!ps.pick && S.recipes[0]) ps.pick = 'r:' + S.recipes[0].id;
    var lv = S.pricing.filter(function (p) { return p.level === ps.level; })[0];
    main.innerHTML = '<h1>Pricing</h1><div class="card"><div class="f"><label for="pp">Recipe or batch</label><select id="pp"><optgroup label="Recipes">' +
      S.recipes.map(function (r) { return '<option value="r:' + esc(r.id) + '"' + (ps.pick === 'r:' + r.id ? ' selected' : '') + '>' + esc(r.name) + '</option>'; }).join('') + '</optgroup>' +
      (S.batches.length ? '<optgroup label="Batches">' + S.batches.map(function (b) { return '<option value="b:' + esc(b.id) + '"' + (ps.pick === 'b:' + b.id ? ' selected' : '') + '>' + esc(b.name || b.recipeName) + ', ' + niceDate(b.date) + '</option>'; }).join('') + '</optgroup>' : '') +
      '</select></div><div class="seg" id="lv">' + S.pricing.map(function (p) { return '<button class="btn' + (p.level === ps.level ? ' on' : '') + '" data-l="' + esc(p.level) + '">' + esc(p.level) + '</button>'; }).join('') + '</div></div>' +
      '<div id="pc"></div>' +
      '<div class="card"><div class="f2"><div><label for="pm">' + esc(ps.level) + ' profit margin goal (%)</label><input id="pm" type="number" inputmode="decimal" step="any" min="0" max="99" value="' + esc(lv.margin) + '"></div><div></div></div><p class="lbl" style="margin:8px 0 0">Margin is the share of the price you keep as profit. A change here is saved as the new ' + esc(ps.level) + ' goal.</p></div>';
    $('#pp').onchange = function () { ps.pick = this.value; ps.bars = ''; renderPricing(); };
    $$('#lv [data-l]').forEach(function (b) { b.onclick = function () { ps.level = b.dataset.l; renderPricing(); }; });
    $('#pm').oninput = function () { lv.margin = num(this.value); save(); drawCost(); };
    function drawCost() {
      var r, oilOz, bars;
      var pack = null;
      if (ps.pick.charAt(0) === 'b') { var b = batch(ps.pick.slice(2)); r = b.snapshot; oilOz = b.oilOz; bars = b.bars; pack = b.packaging || []; }
      else { r = recipe(ps.pick.slice(2)); oilOz = r && fitOils(r, r.oilWeightOz); bars = r && r.bars; }
      if (!r) { $('#pc').innerHTML = '<div class="empty">Add a recipe first.</div>'; return; }
      if (ps.bars !== '') bars = num(ps.bars);
      var c = calc(r, oilOz), rows = [], total = 0, missing = 0;
      function line(name, amtText, cOz, oz, why) {
        var cost = cOz != null && oz != null ? cOz * oz : null;
        if (cost != null) total += cost; else missing++;
        rows.push('<tr><td>' + esc(name) + '</td><td class="n">' + esc(amtText) + '</td><td class="n">' + (cost != null ? money(cost) : '<span class="muted" style="font-size:13px">' + esc(why) + '</span>') + '</td></tr>');
      }
      c.oilWeights.forEach(function (o, i) { var id = r.oils.filter(function (l) { return OIL[l.oilId]; })[i].oilId; var p = oilPrice(id); line(o.name, fmtW(o.weight), oilCostOz(id), o.weight, p.unit === 'fl oz' ? 'by fl oz' : 'no price'); });
      var lyeItem = r.lyeType === 'NaOH' ? additive('AD001') : null;
      line(lyeLabel(r), fmtW(c.lye), addCostOz(lyeItem), c.lye, 'no price');
      var sp = splitWater(r, c);
      line('Water (distilled)', fmtW(sp.water), addCostOz(additive('AD002')), sp.water, 'no price');
      sp.parts.forEach(function (x) { var d = addInfo(x.a); line(d.name, fmtW(x.oz), addCostOz(d), x.oz, d.unit === 'fl oz' ? 'bought by fl oz' : 'no price'); });
      if (c.fragrance > 0) line('Fragrance oil', fmtW(c.fragrance), addCostOz(additive('AD004')), c.fragrance, 'no price');
      (r.additives || []).filter(function (a) { return !isPart(a); }).forEach(function (a) {
        var d = addInfo(a), amt = addAmount(a, oilOz);
        line(d.name, amt.text, addCostOz(d), amt.oz, !amt.text ? 'no amount' : amt.oz == null ? 'not costed (measured by volume)' : (d.unit === 'fl oz' ? 'bought by fl oz' : 'no price'));
      });
      var packRows = [], packPer = 0, packMissing = 0;
      (pack || []).filter(function (x) { return x.packId; }).forEach(function (x) {
        var k = (S.packaging || []).filter(function (y) { return y.id === x.packId; })[0] || { name: '?' }, each = packCost(k);
        var c1 = each != null ? each * num(x.perBar) : null;
        if (c1 != null) packPer += c1; else packMissing++;
        packRows.push('<tr><td>' + esc(k.name) + '</td><td class="n">' + trim(num(x.perBar), 2) + ' per bar</td><td class="n">' + (c1 != null ? money(c1) : '<span class="muted" style="font-size:13px">no price</span>') + '</td></tr>');
      });
      var soapPer = bars > 0 ? total / bars : null;
      var per = soapPer != null ? soapPer + packPer : null;
      var m = lv.margin / 100;
      $('#pc').innerHTML = '<div class="card"><h2>Cost to make</h2><table><tbody>' + rows.join('') + '<tr><td><b>Batch cost</b></td><td></td><td class="n"><b>' + money(total) + '</b></td></tr></tbody></table>' +
        (missing ? '<p class="note" style="margin:8px 0 0">' + missing + ' item' + (missing > 1 ? 's are' : ' is') + ' not in the total, so the real cost is higher.</p>' : '') + '</div>' +
        '<div class="card"><h2>Packaging</h2>' + (pack == null ? '<p class="muted" style="margin:0;font-size:14px">Packaging is picked on each batch. Pick a batch to include it.</p>' :
          (packRows.length ? '<table><tbody>' + packRows.join('') + '<tr><td><b>Per bar</b></td><td></td><td class="n"><b>' + money(packPer) + '</b></td></tr></tbody></table>' +
            (packMissing ? '<p class="note" style="margin:8px 0 0">' + packMissing + ' packaging item' + (packMissing > 1 ? 's have' : ' has') + ' no price yet, so the real cost is higher.</p>' : '')
            : '<p class="muted" style="margin:0;font-size:14px">No packaging on this batch yet. Add it on the batch\'s page.</p>')) + '</div>' +
        '<div class="card"><div class="f2 f"><div><label for="pb">Bars</label><input id="pb" type="number" inputmode="numeric" min="1" step="1" value="' + esc(bars || '') + '"></div><div></div></div>' +
        (ps.pick.charAt(0) === 'r' ? '<p class="lbl" style="margin:-4px 0 10px">For a recipe, type how many bars you expect. Pick a batch to use its real bar count.</p>' : '') +
        '<div class="kv">' + (pack && packRows.length ? '<div>Soap <span class="lbl">per bar</span></div><div>' + money(soapPer) + '</div><div>Packaging <span class="lbl">per bar</span></div><div>' + money(packPer) + '</div>' : '') +
        '<div><b>Cost to make</b> <span class="lbl">per bar' + (pack && packRows.length ? ', with packaging' : '') + '</span></div><div><b>' + money(per) + '</b></div>' +
        '<div>Cost to make <span class="lbl">per ' + S.settings.costUnit + ' of soap, weight before cure</span></div><div>' + (c.batchWeight > 0 ? money(perCostUnit(total / c.batchWeight)) : '—') + '</div>' +
        '<div><b>' + esc(ps.level) + ' price</b> <span class="lbl">per bar, at ' + trim(lv.margin, 1) + '% margin</span></div><div><b>' + (per != null && m < 1 ? money(per / (1 - m)) : '—') + '</b></div>' +
        '<div>Profit</div><div>' + (per != null && m < 1 ? money(per / (1 - m) - per) + ' per bar' : '—') + '</div>' +
        '<div>Profit for the batch</div><div>' + (per != null && m < 1 ? money((per / (1 - m) - per) * bars) : '—') + '</div></div></div>';
      $('#pb').oninput = function () { ps.bars = this.value; drawCost(); var el = $('#pb'); el.focus(); el.setSelectionRange && el.type === 'text' && el.setSelectionRange(99, 99); };
    }
    drawCost();
  }

  /* ---------- settings ---------- */
  function renderSettings() {
    var st = S.settings;
    function seg(id, opts, cur) { return '<div class="seg" id="' + id + '">' + opts.map(function (o) { return '<button class="btn' + (String(cur) === String(o[0]) ? ' on' : '') + '" data-v="' + o[0] + '">' + o[1] + '</button>'; }).join('') + '</div>'; }
    main.innerHTML = '<h1>Settings</h1>' +
      '<div class="card"><div class="f"><label>Recipe weight unit</label>' + seg('s-w', [['oz', 'oz'], ['lb', 'lb'], ['g', 'g']], st.weightUnit) + '</div>' +
      '<div class="f" style="margin:0"><label>Cost unit (cost per …)</label>' + seg('s-c', [['oz', 'oz'], ['lb', 'lb'], ['g', 'g']], st.costUnit) + '</div></div>' +
      '<div class="card"><h2>New recipe defaults</h2><div class="f"><label>Lye type</label>' + seg('s-l', [['NaOH', 'NaOH'], ['KOH', 'KOH'], ['KOH90', '90% KOH']], st.lyeType) + '</div>' +
      '<div class="f2"><div><label for="s-sf">Superfat %</label><input id="s-sf" type="number" inputmode="decimal" step="any" value="' + esc(st.superfat) + '"></div>' +
      '<div><label for="s-r">Water : lye ratio (: 1)</label><input id="s-r" type="number" inputmode="decimal" step="any" min="0" value="' + esc(st.waterRatio) + '"><div class="amt bad" id="s-rmsg"></div></div></div>' +
      '<div class="f2" style="margin-top:12px"><div><label for="s-cd">Cure days</label><input id="s-cd" type="number" inputmode="numeric" min="0" step="1" value="' + esc(st.cureDays) + '"></div><div></div></div></div>' +
      '<div class="card"><button class="btn" id="s-out">Sign out all devices</button><p class="lbl" id="s-outmsg" style="margin:8px 0 0">Every device, this one too, will need the passcode again.</p></div>';
    [['s-w', 'weightUnit'], ['s-c', 'costUnit'], ['s-l', 'lyeType']].forEach(function (p) {
      $$('#' + p[0] + ' [data-v]').forEach(function (b) { b.onclick = function () { st[p[1]] = b.dataset.v; save(); renderSettings(); }; });
    });
    $('#s-sf').oninput = function () { st.superfat = num(this.value); save(); };
    $('#s-r').oninput = function () { var v = num(this.value), low = v < MIN_WATER_RATIO; $('#s-rmsg').textContent = low ? LOW_RATIO + ' Not saved.' : ''; if (!low) { st.waterRatio = v; save(); } };
    $('#s-cd').oninput = function () { st.cureDays = parseInt(this.value, 10) || 0; save(); };
    $('#s-out').onclick = function () {
      var b = this;
      if (!b.dataset.sure) { b.dataset.sure = '1'; b.textContent = 'Tap again to sign out all devices'; return; }
      b.disabled = true;
      api({ action: 'signOutAll' }).then(function (res) {
        if (!res.ok) throw new Error(res.error || 'Could not sign out.');
        setToken(null); S = null; go('signin');
      }).catch(function (e) { b.disabled = false; $('#s-outmsg').textContent = e.message; });
    };
  }

  /* ---------- boot ---------- */
  function start() {
    $('#menu').innerHTML = '<div class="mh">UnFussy Soap Kitchen</div>' + MENU.map(function (m) { return '<a href="#' + m[0] + '">' + m[1] + '</a>'; }).join('');
    $('#menuBtn').onclick = openMenu; $('#scrim').onclick = closeMenu;
    document.addEventListener('keydown', function (e) { if (e.key === 'Escape') closeMenu(); });
    window.addEventListener('hashchange', route);
    if (!token()) { route(); return; }
    main.innerHTML = '<p class="muted">Loading your recipes…</p>';
    loadData().then(route).catch(function (e) {
      if (!S && token()) main.innerHTML = '<div class="card"><p class="bad" style="margin-top:0">Could not load your data.</p><p>' + esc(e.message) + '</p><button class="btn p" id="retry">Try again</button></div>';
      var r = $('#retry'); if (r) r.onclick = function () { location.reload(); };
    });
  }
  start();
})();
