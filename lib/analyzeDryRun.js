// Capture /api/analyze writes a listing and an inventory row when it generates.
// dryRun=true|1|yes skips that persistence. Anything else keeps the old behavior.

function isAnalyzeDryRun(value) {
  const flag = String(value || "").trim().toLowerCase();
  return flag === "1" || flag === "true" || flag === "yes";
}

module.exports = { isAnalyzeDryRun };
