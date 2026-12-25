/** Vercel Node.js serverless proxy. Secrets stay on the server, never in PWA code. */
const ALLOWED_ACTIONS = new Set(['login', 'getState', 'createTransaction', 'createSavingsGoal', 'createSavingsMovement', 'changePin', 'getReceipt']);
const MAX_BODY_BYTES = 3_900_000;

function send(res, status, payload) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store, max-age=0');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.end(JSON.stringify(payload));
}

async function readBody(req) {
  if (req.body !== undefined && req.body !== null) {
    if (typeof req.body === 'string') return req.body;
    return JSON.stringify(req.body);
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) throw new Error('Ukuran request terlalu besar.');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

module.exports = async function handler(req, res) {
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return send(res, 405, { ok: false, message: 'Method tidak diizinkan.' });
  }

  const gasUrl = process.env.FAMILY_WALLET_GAS_URL;
  const proxySecret = process.env.FAMILY_WALLET_PROXY_SECRET;
  if (!gasUrl || !proxySecret) {
    return send(res, 503, { ok: false, message: 'Konfigurasi server belum lengkap.' });
  }

  let body;
  try {
    const raw = await readBody(req);
    if (Buffer.byteLength(raw, 'utf8') > MAX_BODY_BYTES) {
      return send(res, 413, { ok: false, message: 'Request terlalu besar. Kompres foto nota terlebih dahulu.' });
    }
    body = JSON.parse(raw || '{}');
  } catch (error) {
    return send(res, 400, { ok: false, message: error.message === 'Ukuran request terlalu besar.' ? error.message : 'Format request tidak valid.' });
  }

  const action = String(body.action || '');
  if (!ALLOWED_ACTIONS.has(action)) return send(res, 400, { ok: false, message: 'Aksi tidak diizinkan.' });

  const forwarded = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
  const userAgent = String(req.headers['user-agent'] || '').slice(0, 120);
  const payload = {
    proxySecret,
    action,
    data: body.data && typeof body.data === 'object' ? body.data : {},
    token: String(body.token || ''),
    meta: { ip: forwarded, device: userAgent }
  };

  try {
    const response = await fetch(gasUrl, {
      method: 'POST',
      redirect: 'follow',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    const text = await response.text();
    let result;
    try { result = JSON.parse(text); }
    catch (_) { return send(res, 502, { ok: false, message: 'Backend Google tidak mengirim respons JSON yang valid.' }); }
    if (!response.ok) return send(res, 502, { ok: false, message: 'Backend Google tidak dapat memproses permintaan.' });
    return send(res, result && result.ok === false ? 400 : 200, result);
  } catch (error) {
    return send(res, 502, { ok: false, message: 'Tidak dapat terhubung ke backend Google. Periksa deployment Apps Script.' });
  }
};
