// netlify/functions/bridge-intake.js
//
// POST /api/bridge-intake
// Receptor serviço-a-serviço do Prospector Bridge.
// Não cria site nem debita créditos: registra uma demanda para triagem.
// Auth: Authorization: Bearer BRIDGE_INTAKE_TOKEN
// Idempotência: Idempotency-Key (SHA-256 hex) + chave determinística no KV.

const crypto = require('crypto');
const { getStore } = require('./_lib/netlify-blobs-shim');

const MAX_BODY_BYTES = 64 * 1024;
const MAX_TEXT = 4000;

function json(statusCode, payload) {
  return {
    statusCode,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
    body: JSON.stringify(payload),
  };
}

function constantTimeEqual(left, right) {
  const a = Buffer.from(String(left || ''), 'utf8');
  const b = Buffer.from(String(right || ''), 'utf8');
  return a.length === b.length && a.length > 0 && crypto.timingSafeEqual(a, b);
}

function cleanText(value, max = MAX_TEXT) {
  if (value == null) return '';
  if (typeof value !== 'string') return null;
  const clean = value.replace(/[\u0000-\u001f\u007f]/g, ' ').trim();
  return clean.length <= max ? clean : null;
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function validatePayload(payload) {
  if (!isPlainObject(payload) || payload.contract !== 'trem-forge.briefing' || payload.schemaVersion !== '1.0') {
    return 'Contrato ou versão não suportados.';
  }
  if (!isPlainObject(payload.source) || payload.source.system !== 'prospector-bridge') {
    return 'Origem inválida.';
  }
  for (const key of ['organizationId', 'leadId', 'briefingId']) {
    if (typeof payload.source[key] !== 'string' || !payload.source[key].trim() || payload.source[key].length > 128) {
      return 'Identificadores de origem inválidos.';
    }
  }
  if (!Number.isInteger(payload.source.briefingVersion) || payload.source.briefingVersion < 1) {
    return 'Versão do briefing inválida.';
  }
  if (!isPlainObject(payload.project) || !isPlainObject(payload.project.company) || !isPlainObject(payload.project.requirements)) {
    return 'Dados do projeto incompletos.';
  }

  const project = payload.project;
  const company = project.company;
  const requirements = project.requirements;
  const title = cleanText(project.title, 120);
  const summary = cleanText(project.summary, 2000);
  if (title === null || !title) return 'Título do projeto inválido.';
  if (summary === null) return 'Resumo inválido.';

  const companyFields = {
    name: 160, tradeName: 160, cnpj: 24, phone: 40, email: 160,
    website: 300, websiteStatus: 40, segment: 120, cnaeCode: 30,
    cnaeDescription: 240, address: 240, city: 100, state: 80,
  };
  const safeCompany = {};
  for (const [key, max] of Object.entries(companyFields)) {
    const value = cleanText(company[key], max);
    if (value === null) return `Campo da empresa inválido: ${key}.`;
    safeCompany[key] = value;
  }
  if (!safeCompany.name) return 'Nome da empresa obrigatório.';
  if (safeCompany.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(safeCompany.email)) {
    return 'E-mail da empresa inválido.';
  }
  if (safeCompany.website) {
    try {
      const url = new URL(safeCompany.website);
      if (!['http:', 'https:'].includes(url.protocol)) return 'Site da empresa inválido.';
    } catch (_) { return 'Site da empresa inválido.'; }
  }

  const requirementFields = ['objectives', 'audience', 'websiteRequirements', 'desiredFeatures', 'budgetAndDeadline', 'additionalNotes'];
  const safeRequirements = {};
  for (const key of requirementFields) {
    const value = cleanText(requirements[key], 4000);
    if (value === null) return `Requisito inválido: ${key}.`;
    safeRequirements[key] = value;
  }

  const requestedAt = cleanText(payload.requestedAt, 40);
  if (!requestedAt || Number.isNaN(Date.parse(requestedAt))) return 'Data de solicitação inválida.';

  return {
    contract: 'trem-forge.briefing',
    schemaVersion: '1.0',
    source: {
      system: 'prospector-bridge',
      organizationId: payload.source.organizationId,
      leadId: payload.source.leadId,
      briefingId: payload.source.briefingId,
      briefingVersion: payload.source.briefingVersion,
    },
    project: { title, summary, company: safeCompany, requirements: safeRequirements },
    requestedAt,
  };
}

exports.handler = async (event) => {
  if (event.httpMethod !== 'POST') return json(405, { error: 'Method Not Allowed' });

  const expectedToken = process.env.BRIDGE_INTAKE_TOKEN;
  const authorization = event.headers && (event.headers.authorization || event.headers.Authorization);
  if (!expectedToken || !constantTimeEqual(authorization, `Bearer ${expectedToken}`)) {
    return json(401, { error: 'Não autorizado.' });
  }

  const idempotencyKey = String((event.headers && (event.headers['idempotency-key'] || event.headers['Idempotency-Key'])) || '').trim();
  if (!/^[a-f0-9]{64}$/.test(idempotencyKey)) {
    return json(400, { error: 'Idempotency-Key SHA-256 obrigatório.' });
  }

  const rawBody = String(event.body || '');
  if (Buffer.byteLength(rawBody, 'utf8') > MAX_BODY_BYTES) {
    return json(413, { error: 'Payload excede o limite de 64 KB.' });
  }

  let incoming;
  try { incoming = JSON.parse(rawBody || '{}'); } catch (_) {
    return json(400, { error: 'JSON inválido.' });
  }
  const payload = validatePayload(incoming);
  if (typeof payload === 'string') return json(400, { error: payload });

  const payloadHash = crypto.createHash('sha256').update(JSON.stringify(payload)).digest('hex');
  const reference = `tf_intake_${crypto.createHash('sha256').update(idempotencyKey).digest('hex').slice(0, 24)}`;
  const store = getStore({ name: 'bridge_intakes' });

  try {
    const existing = await store.get(idempotencyKey, { type: 'json' });
    if (existing) {
      if (existing.payloadHash !== payloadHash) {
        return json(409, { error: 'Idempotency-Key já utilizada com outro conteúdo.' });
      }
      return json(200, { accepted: true, reference: existing.reference, duplicate: true, status: existing.status });
    }

    const intake = {
      id: reference,
      reference,
      idempotencyKey,
      payloadHash,
      status: 'received',
      source: payload.source,
      project: payload.project,
      receivedAt: new Date().toISOString(),
      requestedAt: payload.requestedAt,
    };
    await store.setJSON(idempotencyKey, intake);

    return json(202, { accepted: true, reference, duplicate: false, status: 'received' });
  } catch (error) {
    console.error('bridge-intake storage error:', error);
    return json(503, { error: 'Não foi possível registrar a demanda. Tente novamente com a mesma chave de idempotência.' });
  }
};
