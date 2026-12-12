// Testes do receptor POST /api/bridge-intake (sem dependências externas).
// Rodar: node --test test/
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { __setKV } = require('../netlify/functions/_lib/netlify-blobs-shim.js');

const TOKEN = 'token-de-teste-0123456789abcdef';
process.env.BRIDGE_INTAKE_TOKEN = TOKEN;
const { handler } = require('../netlify/functions/bridge-intake.js');

function memoryKV() {
  const data = new Map();
  return {
    data,
    async get(key, type) {
      if (!data.has(key)) return null;
      const raw = data.get(key);
      return type === 'json' ? JSON.parse(raw) : raw;
    },
    async put(key, value) { data.set(key, value); },
    async delete(key) { data.delete(key); },
    async list({ prefix }) {
      return { keys: [...data.keys()].filter((k) => k.startsWith(prefix)).map((name) => ({ name })), list_complete: true };
    },
  };
}

const idemKey = (suffix = '1') =>
  crypto.createHash('sha256').update(`prospector-bridge:trem-forge:org-1:briefing-${suffix}:v1`).digest('hex');

// Mesma forma que o Prospector monta (campos nulos e "id" extra na empresa).
function payload(overrides = {}) {
  return {
    contract: 'trem-forge.briefing',
    schemaVersion: '1.0',
    source: { system: 'prospector-bridge', organizationId: 'org-1', leadId: 'lead-1', briefingId: 'briefing-1', briefingVersion: 1 },
    project: {
      title: 'Briefing comercial — Padaria Exemplo',
      summary: 'Site institucional com cardápio.',
      company: {
        id: 'lead-1', name: 'Padaria Exemplo', tradeName: null, cnpj: null, phone: '11999999999',
        email: 'contato@exemplo.com', website: null, websiteStatus: 'unknown', segment: 'Padaria',
        cnaeCode: null, cnaeDescription: null, address: null, city: 'São Paulo', state: 'SP',
      },
      requirements: { objectives: 'Mais pedidos', audience: '', websiteRequirements: '', desiredFeatures: '', budgetAndDeadline: '', additionalNotes: '' },
    },
    requestedAt: new Date().toISOString(),
    ...overrides,
  };
}

function call({ method = 'POST', token = TOKEN, key = idemKey(), body = payload(), raw } = {}) {
  const headers = {};
  if (token !== null) headers.authorization = `Bearer ${token}`;
  if (key !== null) headers['idempotency-key'] = key;
  return handler({ httpMethod: method, headers, body: raw !== undefined ? raw : JSON.stringify(body) });
}
const parse = (r) => JSON.parse(r.body);

test.beforeEach(() => __setKV(memoryKV()));

test('rejeita método diferente de POST', async () => {
  assert.equal((await call({ method: 'GET' })).statusCode, 405);
});

test('rejeita token ausente ou errado (401) e não grava nada', async () => {
  const kv = memoryKV(); __setKV(kv);
  assert.equal((await call({ token: null })).statusCode, 401);
  assert.equal((await call({ token: 'errado' })).statusCode, 401);
  assert.equal(kv.data.size, 0);
});

test('rejeita Idempotency-Key inválida (400)', async () => {
  assert.equal((await call({ key: null })).statusCode, 400);
  assert.equal((await call({ key: 'curta' })).statusCode, 400);
});

test('rejeita corpo grande (413) e JSON inválido (400)', async () => {
  assert.equal((await call({ raw: 'x'.repeat(70 * 1024) })).statusCode, 413);
  assert.equal((await call({ raw: '{nao-json' })).statusCode, 400);
});

test('rejeita contrato, versão e origem inesperados (400)', async () => {
  assert.equal((await call({ body: payload({ contract: 'outro' }) })).statusCode, 400);
  assert.equal((await call({ body: payload({ schemaVersion: '2.0' }) })).statusCode, 400);
  const p = payload(); p.source.system = 'desconhecido';
  assert.equal((await call({ body: p })).statusCode, 400);
});

test('rejeita empresa sem nome, e-mail e site inválidos', async () => {
  let p = payload(); p.project.company.name = '';
  assert.equal((await call({ body: p })).statusCode, 400);
  p = payload(); p.project.company.email = 'sem-arroba';
  assert.equal((await call({ body: p })).statusCode, 400);
  p = payload(); p.project.company.website = 'javascript:alert(1)';
  assert.equal((await call({ body: p })).statusCode, 400);
});

test('aceita o payload do Prospector: 202, status received, referência', async () => {
  const res = await call();
  assert.equal(res.statusCode, 202);
  const out = parse(res);
  assert.equal(out.accepted, true);
  assert.equal(out.duplicate, false);
  assert.equal(out.status, 'received');
  assert.match(out.reference, /^tf_intake_[a-f0-9]{24}$/);
});

test('o registro salvo não cria projeto nem guarda campos fora da lista', async () => {
  const kv = memoryKV(); __setKV(kv);
  await call();
  const [stored] = [...kv.data.entries()].filter(([k]) => k.startsWith('bridge_intakes::'));
  const record = JSON.parse(stored[1]);
  assert.equal(record.status, 'received');
  assert.equal(record.project.company.id, undefined);
  assert.equal(record.project.company.name, 'Padaria Exemplo');
  assert.equal(JSON.stringify(record).includes(TOKEN), false);
});

test('reenvio idêntico é idempotente: 200, duplicate=true, mesma referência, 1 registro', async () => {
  const kv = memoryKV(); __setKV(kv);
  const first = parse(await call({ body: payload({ requestedAt: '2026-12-12T12:00:00.000Z' }) }));
  const again = await call({ body: payload({ requestedAt: '2026-12-12T12:00:00.000Z' }) });
  assert.equal(again.statusCode, 200);
  const out = parse(again);
  assert.equal(out.duplicate, true);
  assert.equal(out.reference, first.reference);
  assert.equal([...kv.data.keys()].filter((k) => k.startsWith('bridge_intakes::')).length, 1);
});

test('mesma chave com conteúdo diferente: 409', async () => {
  await call({ body: payload({ requestedAt: '2026-12-12T12:00:00.000Z' }) });
  const other = payload({ requestedAt: '2026-12-12T12:00:00.000Z' });
  other.project.summary = 'Outro resumo';
  assert.equal((await call({ body: other })).statusCode, 409);
});

test('falha de armazenamento devolve 503 (o Bridge pode tentar de novo)', async () => {
  __setKV({ async get() { throw new Error('kv fora do ar'); }, async put() { throw new Error('x'); } });
  assert.equal((await call()).statusCode, 503);
});
