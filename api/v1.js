// Oshy Labs Redact integration API v1.
// Auth: "Authorization: Bearer rk_..." (create keys in the app: Cases > Integrations).
//   POST /api/v1/cases                          {reference, request_type, requester?, received_on?}
//   GET  /api/v1/cases/{reference}
//   POST /api/v1/cases/{reference}/documents    {file_name, content_base64, content_type?}
//   GET  /api/v1/documents/{document_id}/release
// The key is checked inside the database; this function holds no secrets.
const SB_URL = process.env.SUPABASE_URL || 'https://amywbqwjxvclkocdavhj.supabase.co';
const SB_KEY = process.env.SUPABASE_PUBLISHABLE_KEY || 'sb_publishable_pqfhqgyBh7QxVAfda8_G-g_v1PP52zq';

const ERRORS = {
  invalid_api_key: [401, 'Missing or invalid API key'],
  case_not_found: [404, 'No case with that reference'],
  not_released: [404, 'This document has not been released yet'],
  reference_required: [400, 'reference is required'],
  empty_file: [400, 'content_base64 is empty'],
};

async function rpc(fn, args) {
  const r = await fetch(`${SB_URL}/rest/v1/rpc/${fn}`, {
    method: 'POST',
    headers: { apikey: SB_KEY, Authorization: `Bearer ${SB_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(args),
  });
  const text = await r.text();
  let data; try { data = JSON.parse(text); } catch (e) { data = text; }
  if (!r.ok) {
    const msg = (data && data.message) || String(text);
    const known = Object.keys(ERRORS).find(k => msg.includes(k));
    if (known) { const e = new Error(ERRORS[known][1]); e.status = ERRORS[known][0]; e.code = known; throw e; }
    const e = new Error(/must|required|end in/.test(msg) ? msg : 'Request failed'); e.status = /must|required|end in/.test(msg) ? 400 : 502; throw e;
  }
  return data;
}

module.exports = async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  if (req.method === 'OPTIONS') return res.status(204).end();

  const path = String((req.query && req.query.path) || '').replace(/^\/+|\/+$/g, '');
  const parts = path ? path.split('/').map(decodeURIComponent) : [];
  const auth = req.headers.authorization || '';
  const key = auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
  let body = req.body;
  if (typeof body === 'string') { try { body = JSON.parse(body); } catch (e) { body = {}; } }
  body = body || {};

  try {
    if (!parts.length) {
      return res.status(200).json({ name: 'Oshy Labs Redact API', version: 'v1', docs: 'https://oshylabs-redact.vercel.app/api-docs.html' });
    }
    if (!key) return res.status(401).json({ error: 'invalid_api_key', message: ERRORS.invalid_api_key[1] });

    if (parts[0] === 'cases' && parts.length === 1 && req.method === 'POST') {
      const out = await rpc('api_create_case', { p_key: key, p_reference: body.reference || '', p_type: body.request_type || '', p_requester: body.requester || null, p_received: body.received_on || null });
      return res.status(201).json(out);
    }
    if (parts[0] === 'cases' && parts.length === 2 && req.method === 'GET') {
      return res.status(200).json(await rpc('api_get_case', { p_key: key, p_reference: parts[1] }));
    }
    if (parts[0] === 'cases' && parts.length === 3 && parts[2] === 'documents' && req.method === 'POST') {
      if (!body.file_name || !body.content_base64) return res.status(400).json({ error: 'bad_request', message: 'file_name and content_base64 are required' });
      const out = await rpc('api_add_document', { p_key: key, p_reference: parts[1], p_file_name: body.file_name, p_content_b64: body.content_base64, p_content_type: body.content_type || null });
      return res.status(201).json(out);
    }
    if (parts[0] === 'documents' && parts.length === 3 && parts[2] === 'release' && req.method === 'GET') {
      if (!/^[0-9a-f-]{36}$/i.test(parts[1])) return res.status(400).json({ error: 'bad_request', message: 'document_id must be a UUID' });
      return res.status(200).json(await rpc('api_get_release', { p_key: key, p_document: parts[1] }));
    }
    return res.status(404).json({ error: 'not_found', message: 'Unknown endpoint. See /api-docs.html', method: req.method, path: parts.join('/') });
  } catch (e) {
    return res.status(e.status || 500).json({ error: e.code || 'error', message: e.message });
  }
};
