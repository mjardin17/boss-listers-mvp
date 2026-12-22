const crypto = require("node:crypto");
function validSignature(raw, header, secret, now = Math.floor(Date.now() / 1000)) {
  const parts = String(header || "")
    .split(",")
    .map((x) => x.split("="));
  const timestamp = Number(parts.find((x) => x[0] === "t")?.[1]);
  const signatures = parts.filter((x) => x[0] === "v1").map((x) => x[1]);
  if (!timestamp || Math.abs(now - timestamp) > 300) return false;
  const expected = crypto.createHmac("sha256", secret).update(`${timestamp}.${raw}`).digest("hex");
  return signatures.some((sig) => {
    try {
      return crypto.timingSafeEqual(Buffer.from(sig, "hex"), Buffer.from(expected, "hex"));
    } catch {
      return false;
    }
  });
}
module.exports = { validSignature };
