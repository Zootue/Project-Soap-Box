/*
 * Soap Kitchen — Google Apps Script backend.
 *
 * Lives inside the Google Sheet "Soap Recipe App Data" (Extensions › Apps Script).
 * The web app (GitHub Pages) talks to it with POST requests:
 *   { action: 'login', passcode }        -> { token }
 *   { action: 'load', token }            -> all app data
 *   { action: 'sync', token, ops: [...] } -> saves changed records
 *   { action: 'signOutAll', token }      -> every device must sign in again
 *
 * Sign-in: one passcode, set from the Sheet menu Soap Kitchen › Set passcode.
 * Only a salted hash is kept, in Script Properties (never in this code or the Sheet).
 * A device stays signed in 30 days. 5 wrong tries lock sign-in for 15 minutes.
 *
 * Computed columns (ARRAYFORMULA in row 2) are never written.
 */

var TOKEN_DAYS = 30;
var MAX_TRIES = 5;
var LOCK_MINUTES = 15;
var HASH_ROUNDS = 2000;

/* ---------------- Sheet menu: set the passcode ---------------- */

function onOpen() {
  SpreadsheetApp.getUi().createMenu('Soap Kitchen')
    .addItem('Set passcode…', 'setPasscode')
    .addItem('Sign out all devices', 'menuSignOutAll')
    .addToUi();
}

function setPasscode() {
  var ui = SpreadsheetApp.getUi();
  var a = ui.prompt('Soap Kitchen', 'New passcode (at least 6 characters):', ui.ButtonSet.OK_CANCEL);
  if (a.getSelectedButton() !== ui.Button.OK) return;
  var p1 = a.getResponseText();
  if (p1.length < 6) { ui.alert('The passcode must be at least 6 characters. Nothing was changed.'); return; }
  var b = ui.prompt('Soap Kitchen', 'Type the same passcode again:', ui.ButtonSet.OK_CANCEL);
  if (b.getSelectedButton() !== ui.Button.OK) return;
  if (b.getResponseText() !== p1) { ui.alert('The two passcodes did not match. Nothing was changed.'); return; }
  var props = PropertiesService.getScriptProperties();
  var salt = Utilities.getUuid();
  props.setProperty('PASS_SALT', salt);
  props.setProperty('PASS_HASH', slowHash(salt, p1));
  props.deleteProperty('FAILS');
  props.deleteProperty('LOCK_UNTIL');
  clearTokens();
  ui.alert('Passcode saved. Every device must sign in again with the new passcode.');
}

function menuSignOutAll() {
  clearTokens();
  SpreadsheetApp.getUi().alert('All devices are signed out.');
}

/* ---------------- web entry points ---------------- */

function doGet() {
  return ContentService.createTextOutput('Soap Kitchen backend is running.');
}

function doPost(e) {
  var out;
  try {
    var req = JSON.parse((e && e.postData && e.postData.contents) || '{}');
    if (req.action === 'login') out = login(String(req.passcode || ''));
    else {
      if (!checkToken(req.token)) out = { ok: false, error: 'signin' };
      else if (req.action === 'load') out = { ok: true, data: loadAll() };
      else if (req.action === 'sync') out = sync(req.ops || []);
      else if (req.action === 'signOutAll') { clearTokens(); out = { ok: true }; }
      else out = { ok: false, error: 'Unknown action' };
    }
  } catch (err) {
    out = { ok: false, error: String(err && err.message || err) };
  }
  return ContentService.createTextOutput(JSON.stringify(out)).setMimeType(ContentService.MimeType.JSON);
}

/* ---------------- sign-in ---------------- */

function sha(s) {
  return Utilities.base64EncodeWebSafe(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, s, Utilities.Charset.UTF_8));
}
function slowHash(salt, pass) {
  var h = salt + '|' + pass;
  for (var i = 0; i < HASH_ROUNDS; i++) h = sha(salt + h);
  return h;
}

function login(pass) {
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    var props = PropertiesService.getScriptProperties();
    var now = Date.now();
    var until = Number(props.getProperty('LOCK_UNTIL') || 0);
    if (until > now) return { ok: false, error: 'locked', minutes: Math.ceil((until - now) / 60000) };
    var salt = props.getProperty('PASS_SALT'), want = props.getProperty('PASS_HASH');
    if (!salt || !want) return { ok: false, error: 'nopasscode' };
    if (slowHash(salt, pass) !== want) {
      var fails = Number(props.getProperty('FAILS') || 0) + 1;
      if (fails >= MAX_TRIES) {
        props.setProperty('LOCK_UNTIL', String(now + LOCK_MINUTES * 60000));
        props.deleteProperty('FAILS');
        return { ok: false, error: 'locked', minutes: LOCK_MINUTES };
      }
      props.setProperty('FAILS', String(fails));
      return { ok: false, error: 'wrong', triesLeft: MAX_TRIES - fails };
    }
    props.deleteProperty('FAILS');
    // drop expired tokens
    var all = props.getProperties();
    Object.keys(all).forEach(function (k) { if (k.indexOf('tok_') === 0 && Number(all[k]) < now) props.deleteProperty(k); });
    var token = Utilities.getUuid() + Utilities.getUuid();
    var expires = now + TOKEN_DAYS * 86400000;
    props.setProperty('tok_' + sha(token), String(expires));
    return { ok: true, token: token, expires: expires };
  } finally {
    lock.releaseLock();
  }
}

function checkToken(token) {
  if (!token) return false;
  var v = PropertiesService.getScriptProperties().getProperty('tok_' + sha(String(token)));
  return !!v && Number(v) > Date.now();
}

function clearTokens() {
  var props = PropertiesService.getScriptProperties();
  var all = props.getProperties();
  Object.keys(all).forEach(function (k) { if (k.indexOf('tok_') === 0) props.deleteProperty(k); });
}

/* ---------------- table helper ---------------- */

// Columns written as plain text, so Sheets doesn't turn them into numbers or dates.
var TEXT_COLS = {
  recipe_id: 1, name: 1, key_phrase: 1, status: 1, lye_type: 1, water_method: 1, weight_unit: 1, notes: 1, created: 1, updated: 1,
  oil_id: 1, additive_id: 1, unit: 1, rate_unit: 1, instructions: 1, type: 1, inci_name: 1, purchase_unit: 1,
  usual_unit: 1, usual_note: 1,
  mold_id: 1, packaging_id: 1, batch_id: 1, batch_name: 1, recipe_snapshot: 1, channel: 1, key: 1, value: 1
};

function ss() { return SpreadsheetApp.getActiveSpreadsheet(); }

function Table(name) {
  var sh = ss().getSheetByName(name);
  if (!sh) throw new Error('Missing tab: ' + name);
  this.sh = sh;
  var lastCol = sh.getLastColumn();
  this.headers = sh.getRange(1, 1, 1, lastCol).getValues()[0].map(function (h) { return String(h).trim(); });
  var lastRow = sh.getLastRow();
  this.oldCount = Math.max(0, lastRow - 1);
  var f2 = sh.getRange(2, 1, 1, lastCol).getFormulas()[0];
  this.computed = {};
  var self = this;
  this.headers.forEach(function (h, i) { if (/ARRAYFORMULA/i.test(f2[i] || '')) self.computed[h] = true; });
  var vals = this.oldCount ? sh.getRange(2, 1, this.oldCount, lastCol).getValues() : [];
  var key = this.headers[0];
  this.rows = vals.map(function (r) {
    var o = {};
    self.headers.forEach(function (h, i) { if (h) o[h] = r[i]; });
    return o;
  }).filter(function (o) { return String(o[key]).trim() !== ''; });
  this.dirty = false;
}
Table.prototype.find = function (col, v) { return this.rows.filter(function (r) { return String(r[col]) === String(v); })[0]; };
Table.prototype.upsert = function (col, v, fields) {
  var r = this.find(col, v);
  if (!r) { r = {}; this.rows.push(r); }
  r[col] = v;
  Object.keys(fields).forEach(function (k) { r[k] = fields[k]; });
  this.dirty = true;
  return r;
};
// Add any of these columns the tab doesn't have yet, after its last column.
Table.prototype.addColumns = function (names) {
  var self = this;
  names.forEach(function (h) {
    if (self.headers.indexOf(h) >= 0) return;
    self.headers.push(h);
    self.sh.getRange(1, self.headers.length).setValue(h);
  });
};
Table.prototype.remove = function (col, v) {
  var n = this.rows.length;
  this.rows = this.rows.filter(function (r) { return String(r[col]) !== String(v); });
  if (this.rows.length !== n) this.dirty = true;
};
// Write back every column that is not computed. Rows past the new end are cleared.
Table.prototype.save = function () {
  if (!this.dirty) return;
  var self = this, n = Math.max(this.rows.length, this.oldCount);
  if (!n) return;
  var groups = [], cur = null;
  this.headers.forEach(function (h, i) {
    var writable = h && !self.computed[h];
    if (writable) { if (cur && cur.end === i - 1) cur.end = i; else { cur = { start: i, end: i }; groups.push(cur); } }
    else cur = null;
  });
  groups.forEach(function (g) {
    var width = g.end - g.start + 1;
    var out = [];
    for (var r = 0; r < n; r++) {
      var row = [];
      for (var c = g.start; c <= g.end; c++) {
        var h = self.headers[c], src = self.rows[r];
        var v = src && src[h] != null ? src[h] : '';
        if (v instanceof Date) v = fmtDate(v);
        row.push(v);
      }
      out.push(row);
    }
    var range = self.sh.getRange(2, g.start + 1, n, width);
    // plain-text format for text columns
    for (var c = g.start; c <= g.end; c++) {
      if (TEXT_COLS[self.headers[c]]) self.sh.getRange(2, c + 1, n, 1).setNumberFormat('@');
    }
    range.setValues(out);
  });
  this.oldCount = this.rows.length;
  this.dirty = false;
};

function fmtDate(d) { return Utilities.formatDate(d, ss().getSpreadsheetTimeZone(), 'yyyy-MM-dd'); }
function n(v) { var x = parseFloat(v); return isFinite(x) ? x : null; }
function s(v) { return v instanceof Date ? fmtDate(v) : (v == null ? '' : String(v)); }
function today() { return fmtDate(new Date()); }

/* ---------------- load ---------------- */

var FATTY = ['lauric', 'myristic', 'palmitic', 'stearic', 'ricinoleic', 'oleic', 'linoleic', 'linolenic'];

function loadAll() {
  var oils = new Table('Oils').rows.map(function (r) {
    var o = { oil_id: s(r.oil_id), name: s(r.name), inci_name: s(r.inci_name), sap_koh: n(r.sap_koh), iodine: n(r.iodine), ins: n(r.ins),
      purchase_price: n(r.purchase_price), purchase_qty: n(r.purchase_qty), purchase_unit: s(r.purchase_unit) || 'oz', source: s(r.source) };
    FATTY.forEach(function (k) { o[k] = n(r[k]) || 0; });
    return o;
  });

  var additives = new Table('Additives').rows.map(function (r) {
    return { id: s(r.additive_id), name: s(r.name), type: s(r.type), price: n(r.purchase_price), qty: n(r.purchase_qty), unit: s(r.purchase_unit) || 'oz',
      useAmt: n(r.usual_amount), useUnit: s(r.usual_unit), useNote: s(r.usual_note) };
  });

  var rOils = new Table('RecipeOils').rows, rAdds = new Table('RecipeAdditives').rows;
  var recipes = new Table('Recipes').rows.map(function (r) {
    var id = s(r.recipe_id);
    var rec = {
      id: id, name: s(r.name), keyPhrase: s(r.key_phrase), lyeType: s(r.lye_type) || 'NaOH', superfat: n(r.superfat_pct),
      waterRatio: null, fragranceRatio: n(r.fragrance_ratio) || 0, oilWeightOz: toOz(n(r.oil_weight), s(r.weight_unit)),
      bars: n(r.bars_per_batch), barWeight: n(r.bar_weight), cureDays: n(r.cure_days), notes: s(r.notes),
      oils: rOils.filter(function (l) { return s(l.recipe_id) === id; }).sort(byLine).map(function (l) { return { oilId: s(l.oil_id), pct: n(l.pct) }; }),
      additives: rAdds.filter(function (l) { return s(l.recipe_id) === id; }).sort(byLine).map(function (l) {
        var a = { addId: s(l.additive_id), rateUnit: s(l.rate_unit) || s(l.unit) || 'oz', instructions: s(l.instructions) };
        if (n(l.rate_per_lb_oils) != null) a.rate = n(l.rate_per_lb_oils); 
        else if (isSetUnit(a.rateUnit)) a.rate = n(l.amount);
        else a.legacyAmount = n(l.amount);
        return a;
      })
    };
    var m = s(r.water_method), v = n(r.water_value);
    if (m === 'waterLyeRatio') rec.waterRatio = v;
    else if (m === 'percentOfOils') rec.legacyWaterPctOfOils = v;
    else if (m === 'lyeConcentration') rec.legacyLyeConcentration = v;
    return rec;
  });

  var molds = new Table('Molds').rows.map(function (r) { return { id: s(r.mold_id), name: s(r.name), bars: n(r.bars) || 0 }; });
  var packaging = new Table('Packaging').rows.map(function (r) { return { id: s(r.packaging_id), name: s(r.name), price: n(r.price_paid), pieces: n(r.pieces) }; });
  var bPack = new Table('BatchPackaging').rows;
  var batches = new Table('Batches').rows.map(function (r) {
    var id = s(r.batch_id), snap = null;
    try { snap = JSON.parse(s(r.recipe_snapshot)); } catch (e) { }
    return {
      id: id, name: s(r.batch_name), recipeId: s(r.recipe_id), recipeName: snap ? snap.name : s(r.recipe_name),
      recipeWaterRatio: n(r.recipe_water_lye_ratio), date: s(r.date_made), oilOz: toOz(n(r.oil_weight), s(r.weight_unit)),
      moldId: s(r.mold_id), bars: n(r.bars) || 0, notes: s(r.notes), cureDays: n(r.cure_days) || 0, status: s(r.status) || 'active',
      curedOz: n(r.cured_weight) ? toOz(n(r.cured_weight), s(r.weight_unit)) : null,
      packaging: bPack.filter(function (l) { return s(l.batch_id) === id; }).sort(byLine).map(function (l) { return { packId: s(l.packaging_id), perBar: n(l.pieces_per_bar) || 0 }; }),
      snapshot: snap,
      calculated: { lye: n(r.lye_weight), water: n(r.water_weight), fragrance: n(r.fragrance_weight) }
    };
  });

  var pricing = new Table('Pricing').rows.map(function (r) {
    var m = n(r.margin_pct);
    return { level: s(r.channel), margin: m == null ? 0 : (m <= 1 ? Math.round(m * 10000) / 100 : m) };
  });

  var kv = {};
  new Table('Settings').rows.forEach(function (r) { kv[s(r.key)] = s(r.value); });
  var settings = {
    weightUnit: kv.display_weight_unit || 'oz',
    costUnit: kv.cost_unit || 'oz',
    lyeType: kv.default_lye_type || 'NaOH',
    superfat: n(kv.default_superfat_pct) != null ? n(kv.default_superfat_pct) : 5,
    waterRatio: kv.default_water_method === 'waterLyeRatio' && n(kv.default_water_value) ? n(kv.default_water_value) : 2,
    cureDays: n(kv.default_cure_days) != null ? n(kv.default_cure_days) : 42
  };
  var pins = (kv.pinned_recipes || '').split(',').map(function (x) { return x.trim(); }).filter(String);

  return { features: { additiveUsual: true }, oils: oils, additives: additives, recipes: recipes, molds: molds, packaging: packaging, batches: batches, pricing: pricing, settings: settings, pins: pins };
}

function byRecipeLine(a, b) { return s(a.recipe_id) < s(b.recipe_id) ? -1 : s(a.recipe_id) > s(b.recipe_id) ? 1 : byLine(a, b); }
function byBatchLine(a, b) { return s(a.batch_id) < s(b.batch_id) ? -1 : s(a.batch_id) > s(b.batch_id) ? 1 : byLine(a, b); }
function byLine(a, b) { return (n(a.line) || 0) - (n(b.line) || 0); }
// 'set oz' is a set amount for the whole recipe; plain 'oz' is an amount per lb of oils.
function isSetUnit(u) { return /^set /.test(u || ''); }
function toOz(v, unit) {
  if (v == null) return null;
  if (unit === 'g') return v / 28.349523125;
  if (unit === 'lb') return v * 16;
  return v;
}

/* ---------------- sync ---------------- */
// ops: [{ t: collection, id, v: record }] or [{ t, id, del: true }]

function sync(ops) {
  var lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    var T = {};
    function tab(name) { return T[name] || (T[name] = new Table(name)); }
    ops.forEach(function (op) {
      var f = HANDLERS[op.t];
      if (!f) throw new Error('Unknown collection: ' + op.t);
      f(tab, op);
    });
    Object.keys(T).forEach(function (k) { T[k].save(); });
    SpreadsheetApp.flush();
    return { ok: true, saved: ops.length };
  } finally {
    lock.releaseLock();
  }
}

function setting(tab, key, value) { tab('Settings').upsert('key', key, { value: value == null ? '' : String(value) }); }

var HANDLERS = {
  settings: function (tab, op) {
    var v = op.v || {};
    setting(tab, 'display_weight_unit', v.weightUnit);
    setting(tab, 'cost_unit', v.costUnit);
    setting(tab, 'default_lye_type', v.lyeType);
    setting(tab, 'default_superfat_pct', v.superfat);
    setting(tab, 'default_water_method', 'waterLyeRatio');
    setting(tab, 'default_water_value', v.waterRatio);
    setting(tab, 'default_cure_days', v.cureDays);
  },
  pins: function (tab, op) { setting(tab, 'pinned_recipes', (op.v || []).join(',')); },

  recipes: function (tab, op) {
    var id = op.id, R = tab('Recipes'), RO = tab('RecipeOils'), RA = tab('RecipeAdditives');
    var oldNotes = {};
    RA.rows.forEach(function (l) { if (s(l.recipe_id) === id && l.notes) oldNotes[s(l.additive_id)] = l.notes; });
    RO.remove('recipe_id', id);
    RA.remove('recipe_id', id);
    if (op.del) { R.remove('recipe_id', id); return; }
    var r = op.v, old = R.find('recipe_id', id);
    R.upsert('recipe_id', id, {
      name: r.name, key_phrase: r.keyPhrase || '', status: old && old.status ? old.status : 'Active', lye_type: r.lyeType,
      superfat_pct: r.superfat, water_method: 'waterLyeRatio', water_value: r.waterRatio, fragrance_ratio: r.fragranceRatio || 0,
      oil_weight: r.oilWeightOz, weight_unit: 'oz', bars_per_batch: r.bars == null ? '' : r.bars, bar_weight: r.barWeight == null ? '' : r.barWeight,
      cure_days: r.cureDays, notes: r.notes || '', created: old && old.created ? s(old.created) : today(), updated: today()
    });
    (r.oils || []).forEach(function (l, i) {
      RO.rows.push({ recipe_id: id, line: i + 1, oil_id: l.oilId, pct: l.pct }); RO.dirty = true;
    });
    (r.additives || []).forEach(function (a, i) {
      var fixed = isSetUnit(a.rateUnit);
      RA.rows.push({
        recipe_id: id, line: i + 1, additive_id: a.addId,
        amount: a.rate == null ? '' : fixed ? a.rate : r.oilWeightOz ? Math.round(a.rate * r.oilWeightOz / 16 * 10000) / 10000 : '',
        unit: String(a.rateUnit || '').replace(/^set /, ''), notes: oldNotes[a.addId] || '',
        rate_per_lb_oils: fixed ? '' : a.rate, rate_unit: a.rateUnit, instructions: a.instructions || ''
      });
      RA.dirty = true;
    });
    RO.rows.sort(byRecipeLine); RA.rows.sort(byRecipeLine);
  },

  additives: function (tab, op) {
    var A = tab('Additives');
    if (op.del) { A.remove('additive_id', op.id); return; }
    var a = op.v, f = { name: a.name || '', type: a.type || '', purchase_price: a.price == null ? '' : a.price, purchase_qty: a.qty == null ? '' : a.qty, purchase_unit: a.unit || 'oz' };
    if (a.useUnit !== undefined) {
      A.addColumns(['usual_amount', 'usual_unit', 'usual_note']);
      f.usual_amount = a.useAmt == null ? '' : a.useAmt; f.usual_unit = a.useUnit || ''; f.usual_note = a.useNote || '';
    }
    A.upsert('additive_id', op.id, f);
  },

  oilPrices: function (tab, op) {
    var O = tab('Oils');
    if (!O.find('oil_id', op.id)) return; // never add oils: only the SoapCalc list
    var p = op.del ? {} : (op.v || {});
    O.upsert('oil_id', op.id, { purchase_price: p.price == null ? '' : p.price, purchase_qty: p.qty == null ? '' : p.qty, purchase_unit: p.unit || '' });
  },

  molds: function (tab, op) {
    var M = tab('Molds');
    if (op.del) { M.remove('mold_id', op.id); return; }
    M.upsert('mold_id', op.id, { name: op.v.name || '', bars: op.v.bars || 0 });
  },

  packaging: function (tab, op) {
    var P = tab('Packaging');
    if (op.del) { P.remove('packaging_id', op.id); return; }
    var k = op.v;
    P.upsert('packaging_id', op.id, { name: k.name || '', price_paid: k.price == null ? '' : k.price, pieces: k.pieces == null ? '' : k.pieces });
  },

  batches: function (tab, op) {
    var B = tab('Batches'), BP = tab('BatchPackaging'), id = op.id;
    BP.remove('batch_id', id);
    if (op.del) { B.remove('batch_id', id); return; }
    var b = op.v, c = b.calculated || {}, old = B.find('batch_id', id);
    B.upsert('batch_id', id, {
      batch_number: old && old.batch_number ? old.batch_number : (parseInt(String(id).replace(/\D/g, ''), 10) || ''),
      batch_name: b.name || '', recipe_id: b.recipeId, date_made: b.date, mold_id: b.moldId || '',
      oil_weight: b.oilOz, lye_weight: c.lye == null ? '' : c.lye, water_weight: c.water == null ? '' : c.water, fragrance_weight: c.fragrance == null ? '' : c.fragrance,
      water_lye_ratio: b.snapshot ? b.snapshot.waterRatio : '', recipe_water_lye_ratio: b.recipeWaterRatio == null ? '' : b.recipeWaterRatio,
      bars: b.bars || '', cure_days: b.cureDays, notes: b.notes || '', weight_unit: 'oz', status: b.status || 'active',
      cured_weight: b.curedOz == null ? '' : b.curedOz, recipe_snapshot: JSON.stringify(b.snapshot || null)
    });
    (b.packaging || []).filter(function (x) { return x.packId; }).forEach(function (x, i) {
      BP.rows.push({ batch_id: id, line: i + 1, packaging_id: x.packId, pieces_per_bar: x.perBar }); BP.dirty = true;
    });
    BP.rows.sort(byBatchLine);
  },

  pricing: function (tab, op) {
    var P = tab('Pricing');
    if (op.del) return;
    P.upsert('channel', op.id, { margin_pct: (Number(op.v.margin) || 0) / 100 });
  }
};
