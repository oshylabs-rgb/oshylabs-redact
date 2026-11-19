const { MODEL, PRICE_IN, PRICE_OUT, cors } = require('./_common');
const MAX_CHARS = 20000;
const SYSTEM = `You review one page of a UK council document before it is released under FOI, a subject access request or legal disclosure.
Find information a redaction officer would consider removing that simple pattern rules can miss:
names of private individuals (not council officers acting in a public role unless junior), health or care details, opinions or allegations about a person,
children's details, ethnicity, religion, sexual life, criminal allegations, details that identify a third party indirectly, and commercially sensitive figures or terms.
Return ONLY a JSON array. Each item: {"text": exact substring copied from the page, "category": one of "Personal data","Special category data","Commercially sensitive","Legal privilege","Law enforcement","Confidential", "reason": under 12 words}.
Copy text exactly as it appears. Do not include items you are unsure about. If nothing, return [].`;
module.exports = async (req, res) => {
  if (cors(req, res)) return;
  if (req.method !== 'POST') return res.status(405).json({ error: 'method_not_allowed' });
  const key = process.env.ANTHROPIC_API_KEY;
  if (!key) return res.status(503).json({ error: 'not_configured' });
  let body = req.body;
  if (typeof body === 'string') { try { body = JSON.parse(body); } catch (e) { body = {}; } }
  const text = String((body && body.text) || '').slice(0, MAX_CHARS);
  const reqType = String((body && body.reqType) || 'FOI').slice(0, 40);
  if (!text.trim()) return res.status(200).json({ items: [], usage: { input_tokens: 0, output_tokens: 0 }, costUsd: 0 });
  try {
    const r = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: { 'x-api-key': key, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
      body: JSON.stringify({ model: MODEL, max_tokens: 2000, system: SYSTEM,
        messages: [{ role: 'user', content: `Request type: ${reqType}\n\nPage text:\n"""\n${text}\n"""` }] })
    });
    const j = await r.json();
    if (!r.ok) return res.status(502).json({ error: 'ai_error', detail: (j && j.error && j.error.type) || r.status });
    const out = (j.content || []).filter(c => c.type === 'text').map(c => c.text).join('');
    let items = [];
    const a = out.indexOf('['), b = out.lastIndexOf(']');
    if (a >= 0 && b > a) { try { items = JSON.parse(out.slice(a, b + 1)); } catch (e) { items = []; } }
    items = (Array.isArray(items) ? items : []).filter(i => i && typeof i.text === 'string' && i.text.trim() && text.includes(i.text)).slice(0, 100)
      .map(i => ({ text: i.text, category: String(i.category || 'Personal data'), reason: String(i.reason || '').slice(0, 120) }));
    const u = j.usage || { input_tokens: 0, output_tokens: 0 };
    const costUsd = (u.input_tokens * PRICE_IN + u.output_tokens * PRICE_OUT) / 1e6;
    res.status(200).json({ items, usage: u, costUsd, model: MODEL });
  } catch (e) {
    res.status(502).json({ error: 'ai_unreachable' });
  }
};
