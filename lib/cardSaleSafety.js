function isProhibitedForSale(fields = {}, cardId = null) {
  const set = String(fields.set || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  const number = String(fields.cardNumber || '').toLowerCase().replace(/\s/g, '').replace(/^0+/, '');
  const id = String(cardId || '').toLowerCase();
  const base2 = set === 'base set 2' || set === 'base2' || /(^|\b)base2(\b|-)/.test(id);
  return base2 && (number === '4' || number === '4/130');
}
module.exports = { isProhibitedForSale };
