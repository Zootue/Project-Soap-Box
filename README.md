# UnFussy Soap Kitchen

A personal soap recipe app: build recipes with live lye, water and bar-quality numbers
(SoapCalc's method and oil values), search and view recipes, log batches, and price bars.

- **Screens:** `index.html`, `app.js`, `app.css`, `calc.js` (calculation engine), `filter.js` (recipe search).
- **Share PDF:** `pdf/recipe-pdf.js` draws the recipe page's Normal view as a PDF on the device, with jsPDF
  and the app's fonts (also in `pdf/`). Loaded only when Share PDF is tapped.
- **Data:** the Google Sheet "Soap Recipe App Data". The app reads and writes it through the
  Apps Script in `apps-script/Code.gs`. Nothing is stored in this repository.
- **Settings for the screens:** `config.js` holds the Apps Script web app address.

## Setting up the backend (one time)

1. Open the Sheet "Soap Recipe App Data" › **Extensions › Apps Script**.
2. Replace everything in `Code.gs` with the contents of `apps-script/Code.gs`, then **Save**.
3. Reload the Sheet. A **Soap Kitchen** menu appears. Choose **Soap Kitchen › Set passcode…**
   and allow access when Google asks. The passcode is stored only as a salted hash in the
   script's properties.
4. In Apps Script: **Deploy › New deployment** › type **Web app**,
   *Execute as:* **Me**, *Who has access:* **Anyone** › **Deploy**. Copy the Web app URL.
5. Put that URL in `config.js`.

When `Code.gs` changes later: **Deploy › Manage deployments** › edit (pencil) ›
*Version:* **New version** › **Deploy**. The URL stays the same.

## Sign-in

One passcode. A device stays signed in for 30 days. Five wrong tries lock sign-in for
15 minutes. Settings › **Sign out all devices** (or the Sheet menu) signs every device out.

## Batches

- **Lot number:** year and month made, then a count that starts over each month, such as `2026-12-L002`.
  Set when a batch is logged and kept from then on; it changes only if the batch's date moves to another
  month. It is stored as `lot` inside the batch's `recipe_snapshot`, so the Apps Script needs no change.
- **Days to cure** starts from the recipe and can be changed on each batch without changing the recipe.

## Sheet rules

Computed columns (an `ARRAYFORMULA` in row 2) are never written by the app.
Oil values come only from SoapCalc's oil chart; the app edits only oil prices.
