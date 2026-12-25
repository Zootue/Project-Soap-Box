/*
 * UnFussy Soap App — calculation engine.
 * Method follows SoapCalc (soapcalc.net):
 *   - Oil SAP values are SoapCalc's KOH SAP; NaOH SAP = KOH SAP x 40/56.1
 *   - Lye = sum(oil weight x SAP) x (1 - superfat%)
 *   - 90% KOH: KOH amount / 0.9
 *   - Water by one of: % of oils, lye concentration, water:lye ratio
 *   - Qualities from the weighted fatty acid profile
 *   - Iodine and INS as the oil-weighted average
 * Pure functions: no storage, no page code. Works in the browser and in Node.
 */
(function (root) {
  'use strict';

  var NAOH_PER_KOH = 40 / 56.1;
  var FATTY = ['lauric', 'myristic', 'palmitic', 'stearic', 'ricinoleic', 'oleic', 'linoleic', 'linolenic'];

  // SoapCalc's suggested ranges (soapcalc.net/soapqualities)
  var RANGES = {
    hardness: [29, 54], cleansing: [12, 22], conditioning: [44, 69],
    bubbly: [14, 46], creamy: [16, 48], iodine: [41, 70], ins: [136, 165]
  };

  function round(n, d) { var f = Math.pow(10, d); return Math.round(n * f) / f; }

  /*
   * recipe = {
   *   oilWeight: number (total oil weight, in any unit),
   *   lines: [{ pct: number (0-100), oil: {sap, iodine, ins, lauric, ... linolenic} }],
   *   lyeType: 'NaOH' | 'KOH' | 'KOH90',
   *   superfat: number (%),
   *   waterMethod: 'percentOfOils' | 'lyeConcentration' | 'waterLyeRatio',
   *   waterValue: number (38 = 38% of oils; 33 = 33% lye concentration; 2 = 2:1 ratio)
   * }
   * All weights come back in the same unit as oilWeight.
   */
  function calculate(recipe) {
    var errors = [];
    var lines = (recipe.lines || []).filter(function (l) { return l && l.oil && Number(l.pct) > 0; });
    var pctTotal = lines.reduce(function (a, l) { return a + Number(l.pct); }, 0);
    if (!lines.length) errors.push('Add at least one oil.');
    if (Math.abs(pctTotal - 100) > 0.001) errors.push('Oil percentages add up to ' + round(pctTotal, 2) + '%, not 100%.');
    var W = Number(recipe.oilWeight);
    if (!(W > 0)) errors.push('Total oil weight must be more than 0.');
    var sf = Number(recipe.superfat);
    if (!isFinite(sf) || sf < -10 || sf > 50) errors.push('Superfat must be between -10% and 50%.'); // SoapCalc's limits

    // Weighted SAP (KOH) per unit of oil
    var sapKOH = 0, iodine = 0, ins = 0, fa = {};
    FATTY.forEach(function (k) { fa[k] = 0; });
    lines.forEach(function (l) {
      var f = Number(l.pct) / 100, o = l.oil;
      // SoapCalc's data calls it "sap"; the database column is "sap_koh". Same value.
      sapKOH += f * Number(o.sap_koh != null ? o.sap_koh : o.sap || 0);
      iodine += f * Number(o.iodine || 0);
      ins += f * Number(o.ins != null ? o.ins : o.INS || 0);
      FATTY.forEach(function (k) { fa[k] += f * Number(o[k] || 0); });
    });

    var type = recipe.lyeType || 'NaOH';
    var lyePerOil = type === 'NaOH' ? sapKOH * NAOH_PER_KOH : sapKOH;
    var lye = W * lyePerOil * (1 - sf / 100);
    if (type === 'KOH90') lye = lye / 0.9;

    var m = recipe.waterMethod || 'percentOfOils', v = Number(recipe.waterValue);
    var water;
    if (m === 'percentOfOils') water = W * v / 100;
    else if (m === 'lyeConcentration') water = (v > 0 && v < 100) ? lye * (100 - v) / v : NaN;
    else if (m === 'waterLyeRatio') water = lye * v;
    if (!(water >= 0)) errors.push('Check the water setting.');

    var q = {
      hardness: fa.lauric + fa.myristic + fa.palmitic + fa.stearic,
      cleansing: fa.lauric + fa.myristic,
      conditioning: fa.oleic + fa.linoleic + fa.linolenic + fa.ricinoleic,
      bubbly: fa.lauric + fa.myristic + fa.ricinoleic,
      creamy: fa.palmitic + fa.stearic + fa.ricinoleic,
      iodine: iodine,
      ins: ins
    };
    var sat = fa.lauric + fa.myristic + fa.palmitic + fa.stearic;
    var unsat = fa.ricinoleic + fa.oleic + fa.linoleic + fa.linolenic;

    // SoapCalc's fragrance ratio is ounces of fragrance per pound of oil (weight ratio = value / 16)
    var fragrance = W * Number(recipe.fragranceRatio || 0) / 16;

    return {
      ok: errors.length === 0,
      fragrance: fragrance,
      errors: errors,
      lyeType: type,
      lye: lye,
      water: water,
      oilWeight: W,
      batchWeight: W + lye + water + fragrance,
      lyeConcentration: (lye + water) > 0 ? 100 * lye / (lye + water) : 0,
      waterLyeRatio: lye > 0 ? water / lye : 0,
      waterPercentOfOils: W > 0 ? 100 * water / W : 0,
      oilWeights: lines.map(function (l) { return { name: l.oil.name, pct: Number(l.pct), weight: W * Number(l.pct) / 100 }; }),
      fattyAcids: fa,
      // SoapCalc shows this as a ratio that adds to 100
      satUnsat: (sat + unsat) > 0 ? [100 * sat / (sat + unsat), 100 * unsat / (sat + unsat)] : [0, 0],
      qualities: q,
      ranges: RANGES
    };
  }

  /*
   * How much oil to weigh so that adding fragrance doesn't make the soap bigger than an unscented
   * batch of the desired oil weight: oils + lye + fragrance stays the same as oils + lye without it.
   * Water is left out because it dries off. recipe is the same as for calculate(); its oilWeight is
   * not used. Pass the result to calculate() as oilWeight, so the lye is worked out from the oils
   * that are really weighed and the superfat stays as set.
   */
  function fitOilWeight(recipe, desired) {
    var one = {}; Object.keys(recipe).forEach(function (k) { one[k] = recipe[k]; });
    one.oilWeight = 1;
    var c = calculate(one);
    if (!(c.fragrance > 0) || !(c.lye >= 0)) return desired;
    return desired * (1 + c.lye) / (1 + c.lye + c.fragrance);
  }

  // Weight units. 1 oz = 28.349523125 g and 1 lb = 16 oz, both exact by definition.
  var GRAMS_PER = { g: 1, oz: 28.349523125, lb: 453.59237 };
  function convert(value, from, to) {
    if (!GRAMS_PER[from] || !GRAMS_PER[to]) throw new Error('Unknown unit: ' + from + ' or ' + to);
    return Number(value) * GRAMS_PER[from] / GRAMS_PER[to];
  }
  // Decimal places SoapCalc shows: lb 3, oz 2, g 2
  var DECIMALS = { lb: 3, oz: 2, g: 2 };

  var api = { calculate: calculate, fitOilWeight: fitOilWeight, convert: convert, UNITS: ['oz', 'lb', 'g'], DECIMALS: DECIMALS, round: round, RANGES: RANGES, FATTY: FATTY, NAOH_PER_KOH: NAOH_PER_KOH };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.SoapCalcEngine = api;
})(this);
