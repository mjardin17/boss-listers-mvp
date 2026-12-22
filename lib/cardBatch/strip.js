// The bottom edge of an upright card crop, enlarged, where the collector number is printed.
const sharp = require("sharp");

const STRIP_SHARE = 0.15;
const STRIP_WIDTH = 1600;

async function numberStrip(bytes) {
  const { width, height } = await sharp(bytes).metadata();
  const tall = Math.round(height * STRIP_SHARE);
  return sharp(bytes).extract({ left: 0, top: height - tall, width, height: tall }).resize({ width: STRIP_WIDTH }).jpeg({ quality: 92 }).toBuffer();
}

module.exports = { numberStrip };
