// netlify/functions/bridge-intake-list.js
// GET /api/bridge-intake-list — painel interno protegido por ADMIN_PASSWORD.
const { getStore } = require('./_lib/netlify-blobs-shim');

exports.handler = async (event) => {
  if (event.httpMethod !== 'GET') {
    return { statusCode: 405, headers: { Allow: 'GET' }, body: JSON.stringify({ error: 'Method Not Allowed' }) };
  }
  const supplied = event.headers && (event.headers['x-admin-password'] || event.headers['X-Admin-Password']);
  const expected = process.env.ADMIN_PASSWORD;
  if (!expected || !supplied || supplied !== expected) {
    return { statusCode: 401, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }, body: JSON.stringify({ error: 'Não autorizado.' }) };
  }
  try {
    const store = getStore({ name: 'bridge_intakes' });
    const { blobs } = await store.list();
    const records = (await Promise.all(blobs.map((item) => store.get(item.key, { type: 'json' })))).filter(Boolean);
    records.sort((a, b) => String(b.receivedAt).localeCompare(String(a.receivedAt)));
    return {
      statusCode: 200,
      headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
      body: JSON.stringify({ records }),
    };
  } catch (error) {
    console.error('bridge-intake-list error:', error);
    return { statusCode: 500, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ error: 'Não foi possível carregar as demandas.' }) };
  }
};
