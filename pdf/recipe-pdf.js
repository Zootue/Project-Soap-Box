/*
 * Makes the recipe PDF (US Letter): the app's name in its two header fonts, the recipe's
 * name, then the same cards as the recipe page's Normal view.
 * Loaded only when Share is tapped. window.RecipePdf.make({ title, subtitle, cards }) → Promise of a Blob.
 * cards = [{ heading, rows: [{ left, bold, small, subs: [text], cols: [text] }], text, lines }]
 */
(function () {
  'use strict';
  var W = 612, H = 792, MX = 54, TOP = 34, BOTTOM = H - 34, PAD = 12, GAP = 7.5;
  var INK = '#3E4A3D', MUTED = '#6d776b', LINE = '#e6dfd0', SAGE = '#8FA98A', BRAND = '#5f7a5a';
  var base = document.currentScript.src.replace(/[^\/]*$/, '');
  var ready = null;

  function load() {
    if (ready) return ready;
    var lib = new Promise(function (ok, fail) {
      if (window.jspdf) return ok();
      var s = document.createElement('script');
      s.src = base + 'jspdf.umd.min.js'; s.onload = ok; s.onerror = function () { s.remove(); fail(new Error('Could not load the PDF maker.')); };
      document.head.appendChild(s);
    });
    var fonts = ['roboto-regular', 'roboto-bold', 'amatic-sc-bold', 'josefin-sans'].map(function (n) {
      return fetch(base + n + '.ttf').then(function (r) { if (!r.ok) throw new Error('Could not load the PDF fonts.'); return r.arrayBuffer(); })
        .then(function (b) { var u = new Uint8Array(b), s = ''; for (var i = 0; i < u.length; i++) s += String.fromCharCode(u[i]); return [n, btoa(s)]; });
    });
    ready = Promise.all([lib, Promise.all(fonts)]).then(function (x) { return x[1]; });
    ready.catch(function () { ready = null; }); // so the next tap tries again
    return ready;
  }

  function build(recipe, fonts) {
    var doc = new window.jspdf.jsPDF({ unit: 'pt', format: 'letter' });
    fonts.forEach(function (f) { doc.addFileToVFS(f[0] + '.ttf', f[1]); doc.addFont(f[0] + '.ttf', f[0], 'normal'); });
    doc.setProperties({ title: recipe.title + ' - UnFussy Soap Kitchen' });
    doc.setFont('roboto-regular');
    var cmap = doc.getFont().metadata.cmap.unicode.codeMap;

    // The PDF fonts hold Latin letters and common symbols. Spell out or mark anything else.
    var SPELL = { '⅓': '1/3', '⅔': '2/3', '→': '->', '\t': '  ' };
    function clean(t) {
      return Array.from(String(t == null ? '' : t).normalize('NFC')).map(function (ch) {
        if (ch === '\n' || cmap[ch.codePointAt(0)]) return ch;
        if (SPELL[ch]) return SPELL[ch];
        return /[\p{Extended_Pictographic}\p{Mark}\u200d\r]/u.test(ch) ? '' : '?';
      }).join('');
    }
    function font(size, color, bold) { doc.setFont(bold ? 'roboto-bold' : 'roboto-regular'); doc.setFontSize(size); doc.setTextColor(color); }
    function wrap(t, width, size, bold) { font(size, INK, bold); return doc.splitTextToSize(clean(t), width); }

    var y = TOP;
    // App name: "UnFussy" is thickened with an outline, as in the app's header.
    doc.setTextColor(BRAND); doc.setDrawColor(BRAND); doc.setLineWidth(1.05);
    doc.setFont('amatic-sc-bold'); doc.setFontSize(35.25);
    var a = 'UnFussy', aw = doc.getTextWidth(a) + 1.05 * a.length;
    doc.setFont('josefin-sans'); doc.setFontSize(21);
    var b = 'Soap Kitchen', bw = doc.getTextWidth(b), sp = 7, x = (W - aw - sp - bw) / 2;
    y += 31;
    doc.text(b, x + aw + sp, y);
    doc.setFont('amatic-sc-bold'); doc.setFontSize(35.25);
    doc.text(a, x, y, { charSpace: 1.05, renderingMode: 'fillThenStroke' });
    doc.internal.write('0 Tr');
    y += 13; doc.setDrawColor(SAGE); doc.setLineWidth(2.25); doc.line(MX, y, W - MX, y);

    y += 13;
    wrap(recipe.title, W - 2 * MX, 21, true).forEach(function (t) { y += 20; font(21, INK, true); doc.text(t, MX, y); y += 5; });
    if (recipe.subtitle) wrap(recipe.subtitle, W - 2 * MX, 10.5).forEach(function (t) { y += 13; font(10.5, MUTED); doc.text(t, MX, y); });
    y += 13;

    var L = MX + PAD, R = W - MX - PAD, LH = 14.7;
    // Turn a card into drawable pieces, so a card longer than a page can be split between them.
    function pieces(c) {
      var out = [];
      if (c.heading) out.push({ h: 19, draw: function (y) { font(11.25, INK, true); doc.text(clean(c.heading), L, y + 11); } });
      if (c.text) wrap(c.text, R - L, 10.5).forEach(function (t) { out.push({ h: LH, draw: function (y) { font(10.5, INK); doc.text(t, L, y + 11); } }); });
      var cols = Math.max.apply(null, [1].concat((c.rows || []).map(function (r) { return r.cols.length; })));
      (c.rows || []).forEach(function (r, i) {
        var room = R - L - 24 - (cols - 1) * 170;
        font(10.5, INK); if (r.cols.length) room = Math.min(room, R - L - 24 - (cols - 1) * 130 - doc.getTextWidth(clean(r.cols[r.cols.length - 1])));
        var main = wrap(r.left, room, 10.5, r.bold);
        var subs = [].concat.apply([], (r.subs || []).map(function (s) { return wrap(s, room, 9.75); }));
        var pad = c.lines ? 2.5 : 0.8, h = pad * 2 + main.length * LH + subs.length * 13;
        out.push({ h: h, draw: function (y, lastOnPage) {
          var ty = y + pad + 11;
          main.forEach(function (t, k) {
            font(10.5, INK, r.bold); doc.text(t, L, ty + k * LH);
            if (r.small && k === main.length - 1) { var w = doc.getTextWidth(t); font(9, MUTED); doc.text(clean(r.small), L + w + 4, ty + k * LH); }
          });
          subs.forEach(function (t, k) { font(9.75, MUTED); doc.text(t, L, ty + main.length * LH - 0.7 + k * 13); });
          r.cols.forEach(function (t, k) { font(10.5, INK, r.bold); doc.text(clean(t), R - (r.cols.length - 1 - k) * 130, ty, { align: 'right' }); });
          if (c.lines && !lastOnPage && i < c.rows.length - 1) { doc.setDrawColor(LINE); doc.setLineWidth(0.75); doc.line(L, y + h, R, y + h); }
        } });
      });
      return out;
    }
    recipe.cards.forEach(function (c) {
      var ps = pieces(c), full = ps.reduce(function (t, p) { return t + p.h; }, 0) + 15;
      if (y + full > BOTTOM && full <= BOTTOM - TOP) { doc.addPage(); y = TOP; }
      while (ps.length) {
        var n = 0, h = 15;
        while (n < ps.length && y + h + ps[n].h <= BOTTOM) h += ps[n++].h;
        if (n === 1 && ps.length > 1 && c.heading && ps[0].h === 19 && y > TOP) n = 0; // no heading left alone
        if (!n) { if (y > TOP) { doc.addPage(); y = TOP; continue; } n = 1; h += ps[0].h; }
        doc.setDrawColor(LINE); doc.setLineWidth(0.75); doc.roundedRect(MX, y, W - 2 * MX, h, 7.5, 7.5, 'S');
        var py = y + 7.5;
        ps.splice(0, n).forEach(function (p, k) { p.draw(py, k === n - 1); py += p.h; });
        y += h + GAP;
      }
    });
    return doc.output('blob');
  }

  window.RecipePdf = { load: load, make: function (recipe) { return load().then(function (fonts) { return build(recipe, fonts); }); } };
})();
