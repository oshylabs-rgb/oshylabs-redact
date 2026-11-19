const { MODEL, PRICE_IN, PRICE_OUT, cors } = require('./_common');
module.exports = (req, res) => {
  if (cors(req, res)) return;
  res.status(200).json({ ai: !!process.env.ANTHROPIC_API_KEY, model: MODEL, priceInPerMTok: PRICE_IN, priceOutPerMTok: PRICE_OUT, currency: 'USD' });
};
