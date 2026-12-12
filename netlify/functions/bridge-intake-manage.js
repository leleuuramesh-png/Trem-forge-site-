// netlify/functions/bridge-intake-manage.js
// POST /api/bridge-intake-manage — atualização administrativa de demandas.
const { getStore } = require('./_lib/netlify-blobs-shim');

const STATUSES = new Set(['received', 'in_review', 'awaiting_info', 'approved', 'in_progress', 'completed', 'rejected']);
const PRIORITIES = new Set(['low', 'normal', 'high', 'urgent']);

function json(statusCode, payload) {
  return { statusCode, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }, body: JSON.stringify(payload) };
}

function clean(value, max) {
  if (value == null) return '';
  if (typeof value !== 'string') return null;
  const result = value.replace(/[\u0000-\u001f\u007f]/g, ' ').trim();
  return result.length <= max ? result : null;
}

exports.handler = async (event) => {
  if (event.httpMethod !== 'POST') return json(405, { error: 'Method Not Allowed' });
  const expected = process.env.ADMIN_PASSWORD;
  const supplied = event.headers && (event.headers['x-admin-password'] || event.headers['X-Admin-Password']);
  if (!expected || !supplied || supplied !== expected) return json(401, { error: 'Não autorizado.' });

  if (Buffer.byteLength(String(event.body || ''), 'utf8') > 16 * 1024) return json(413, { error: 'Payload excede o limite de 16 KB.' });
  let body;
  try { body = JSON.parse(event.body || '{}'); } catch (_) { return json(400, { error: 'JSON inválido.' }); }
  if (!body || typeof body !== 'object' || Array.isArray(body)) return json(400, { error: 'Corpo da requisição inválido.' });
  const reference = clean(body.reference, 100);
  const status = clean(body.status, 40);
  const priority = clean(body.priority, 20);
  const assignee = clean(body.assignee, 120);
  const internalNotes = clean(body.internalNotes, 3000);
  if (!reference || !status || !priority || assignee === null || internalNotes === null) {
    return json(400, { error: 'Informe referência, status, prioridade, responsável e observações válidos.' });
  }
  if (!STATUSES.has(status)) return json(400, { error: 'Status inválido.' });
  if (!PRIORITIES.has(priority)) return json(400, { error: 'Prioridade inválida.' });

  try {
    const store = getStore({ name: 'bridge_intakes' });
    const { blobs } = await store.list();
    let record = null;
    let recordKey = null;
    for (const item of blobs) {
      const candidate = await store.get(item.key, { type: 'json' });
      if (candidate && candidate.reference === reference) {
        record = candidate;
        recordKey = item.key;
        break;
      }
    }
    if (!record) return json(404, { error: 'Demanda não encontrada.' });

    const now = new Date().toISOString();
    const changes = {};
    for (const [key, value] of Object.entries({ status, priority, assignee, internalNotes })) {
      if ((record[key] || '') !== value) changes[key] = { from: record[key] || '', to: value };
    }
    if (!Object.keys(changes).length) return json(200, { ok: true, record, unchanged: true });

    record.status = status;
    record.priority = priority;
    record.assignee = assignee;
    record.internalNotes = internalNotes;
    record.updatedAt = now;
    record.history = Array.isArray(record.history) ? record.history : [];
    record.history.unshift({ at: now, actor: 'admin', changes });
    record.history = record.history.slice(0, 50);
    await store.setJSON(recordKey, record);
    return json(200, { ok: true, record });
  } catch (error) {
    console.error('bridge-intake-manage error:', error);
    return json(503, { error: 'Não foi possível atualizar a demanda.' });
  }
};
