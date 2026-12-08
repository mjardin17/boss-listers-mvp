// lib/research/sas/scanLogic.js
// Phone camera scanning: decide when a barcode read from the live video is trustworthy. Pure and offline (the camera itself is in
// components/BarcodeScanner.js). A single video frame can mis-read a barcode, so a code is accepted only when its check digit is
// right AND the same number is read on consecutive frames.
const { gtinValid } = require("./input");

// Barcode types the camera reader looks for (the names the browser BarcodeDetector uses). Products carry UPC / EAN; Code 128 and
// ITF-14 show up on cartons.
const SCAN_FORMATS = ["ean_13", "upc_a", "ean_8", "upc_e", "itf", "code_128"];

// UPC-E is a squeezed 8-digit UPC-A; expand it so the check digit can be tested and Amazon is asked with the full number.
function upcEtoA(e) {
  const d = String(e || "");
  if (!/^[01]\d{7}$/.test(d)) return null;
  const ns = d[0], body = d.slice(1, 7), chk = d[7], last = body[5];
  let mfr, prod;
  if ("012".includes(last)) { mfr = body.slice(0, 2) + last + "00"; prod = "00" + body.slice(2, 5); }
  else if (last === "3") { mfr = body.slice(0, 3) + "00"; prod = "000" + body.slice(3, 5); }
  else if (last === "4") { mfr = body.slice(0, 4) + "0"; prod = "0000" + body[4]; }
  else { mfr = body.slice(0, 5); prod = "0000" + last; }
  return ns + mfr + prod + chk;
}

// Returns the digits to look up, or null when this is not a usable product barcode.
function usableCode(raw) {
  const d = String(raw || "").replace(/\s+/g, "");
  if (!/^\d+$/.test(d)) return null;
  if (d.length === 8) { const a = upcEtoA(d); if (a && gtinValid(a)) return a; return gtinValid(d) ? d : null; }
  return gtinValid(d) ? d : null;
}

// feed(raw) once per camera frame that found something. Returns the code once it has been read `need` times in a row.
function createStableReader({ need = 2 } = {}) {
  let last = null, count = 0;
  return {
    feed(raw) {
      const code = usableCode(raw);
      if (!code) return null;
      count = code === last ? count + 1 : 1;
      last = code;
      return count >= need ? code : null;
    },
    reset() { last = null; count = 0; },
  };
}

module.exports = { SCAN_FORMATS, usableCode, upcEtoA, createStableReader };
