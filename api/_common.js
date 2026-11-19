const ALLOWED = ['https://www.oshylabs.eu', 'https://oshylabs.eu', 'https://oshylabs-redact.vercel.app'];
const MODEL = process.env.ANTHROPIC_MODEL || 'claude-haiku-5-5';
// USD per million tokens. Defaults: Claude Haiku 5.5 published price for prompts up to 100k tokens (checked 19 Nov 2026).
const PRICE_IN = Number(process.env.PRICE_IN_PER_MTOK || 0.10);
const PRICE_OUT = Number(process.env.PRICE_OUT_PER_MTOK || 0.50);
function cors(req, res) {
  const o = req.headers.origin;
  if (o && (ALLOWED.includes(o) || /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(o))) {
    res.setHeader('Access-Control-Allow-Origin', o);
    res.setHeader('Vary', 'Origin');
  }
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  res.setHeader('Cache-Control', 'no-store');
  if (req.method === 'OPTIONS') { res.status(204).end(); return true; }
  return false;
}
module.exports = { MODEL, PRICE_IN, PRICE_OUT, cors };
