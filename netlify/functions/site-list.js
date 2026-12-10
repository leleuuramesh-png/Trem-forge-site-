// netlify/functions/site-list.js
//
// GET /.netlify/functions/site-list          -> lista os sites do usuário
// GET /.netlify/functions/site-list?id=XYZ   -> um site (com o HTML, para baixar)
// POST { "delete": "XYZ" }                   -> apaga um site

const { usersStore, getRawSessionUser, ensureEngagementFields, json } = require('./_lib/auth');
const { sitesStore } = require('./_lib/sites');

exports.handler = async (event) => {
  const raw = await getRawSessionUser(event);
  if (!raw) return json(401, { error: 'Não autenticado.' });
  const user = ensureEngagementFields(raw.user);
  const ids = Array.isArray(user.siteIds) ? user.siteIds : [];

  if (event.httpMethod === 'POST') {
    let data;
    try { data = JSON.parse(event.body || '{}'); } catch (e) { return json(400, { error: 'JSON inválido.' }); }
    const id = String(data.delete || '');
    if (!ids.includes(id)) return json(404, { error: 'Site não encontrado.' });
    await sitesStore().delete(id);
    user.siteIds = ids.filter((x) => x !== id);
    await usersStore().setJSON(user.email, user);
    return json(200, { ok: true });
  }

  if (event.httpMethod !== 'GET') return json(405, { error: 'Method Not Allowed' });

  const id = event.queryStringParameters && event.queryStringParameters.id;
  if (id) {
    if (!ids.includes(String(id))) return json(404, { error: 'Site não encontrado.' });
    const site = await sitesStore().get(String(id), { type: 'json' });
    if (!site || site.email !== user.email) return json(404, { error: 'Site não encontrado.' });
    return json(200, { site: Object.assign({}, site, { html: String(site.html || '').replace(/\{\{ANO\}\}/g, String(new Date().getFullYear())) }) });
  }

  const sites = [];
  for (const sid of ids) {
    const s = await sitesStore().get(sid, { type: 'json' });
    if (s && s.email === user.email) {
      sites.push({ id: s.id, title: s.title, updatedAt: s.updatedAt, previewUrl: `/s/${s.id}` });
    }
  }
  return json(200, { sites, coinsBalance: user.coinsBalance });
};
