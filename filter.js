/*
 * UnFussy Soap App — recipe filter.
 * Every word typed must appear in the recipe's name, key phrase, notes, oil names,
 * additive names or additive instructions.
 * "No scent" keeps only recipes with no Scent-type additive and no fragrance ratio.
 */
(function (root) {
  'use strict';

  // recipe: { name, key_phrase, notes, fragrance_ratio, oils: [{name}], additives: [{name, type, instructions}] }
  function searchText(recipe) {
    return [recipe.name, recipe.key_phrase, recipe.notes]
      .concat((recipe.oils || []).map(function (o) { return o.name; }))
      .concat((recipe.additives || []).map(function (a) { return a.name + ' ' + (a.instructions || ''); }))
      .join(' ').toLowerCase();
  }

  function hasScent(recipe) {
    return Number(recipe.fragrance_ratio || 0) > 0 ||
      (recipe.additives || []).some(function (a) { return String(a.type).toLowerCase() === 'scent'; });
  }

  function matches(recipe, query, noScent) {
    if (noScent && hasScent(recipe)) return false;
    var words = String(query || '').toLowerCase().split(/\s+/).filter(Boolean);
    if (!words.length) return true;
    var text = searchText(recipe);
    return words.every(function (w) { return text.indexOf(w) !== -1; });
  }

  function filter(recipes, query, noScent) {
    return recipes.filter(function (r) { return matches(r, query, noScent); });
  }

  var api = { filter: filter, matches: matches, hasScent: hasScent };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.SoapFilter = api;
})(this);
