// netlify/functions/site-view.js
//
// GET /s/<id>  (reescrito por _redirects para /api/site-view/<id>)
//
// Serve o site gerado. É código gerado por IA a partir de texto de usuários,
// então vai com CSP "sandbox" (origem opaca, sem acesso a cookies nem à API
// do Trem Forge), sem JavaScript e sem envio de formulários.

const { sitesStore } = require('./_lib/sites');

const CSP = [
  'sandbox allow-popups allow-popups-to-escape-sandbox',
  "default-src 'none'",
  "style-src 'unsafe-inline' https://fonts.googleapis.com",
  'font-src https://fonts.gstatic.com data:',
  'img-src data: https:',
  "script-src 'none'",
  "form-action 'none'",
  "base-uri 'none'",
  "frame-ancestors 'self'",
].join('; ');

function notFound() {
  return {
    statusCode: 404,
    headers: { 'Content-Type': 'text/html; charset=utf-8', 'Content-Security-Policy': CSP },
    body: '<!doctype html><meta charset="utf-8"><title>Não encontrado</title><p style="font-family:sans-serif;padding:2rem">Site não encontrado.</p>',
  };
}

exports.handler = async (event) => {
  if (event.httpMethod !== 'GET') return { statusCode: 405, body: 'Method Not Allowed' };

  const parts = String(event.path || '').split('/').filter(Boolean);
  const id = parts[parts.length - 1] || '';
  if (!/^[a-f0-9]{16}$/.test(id)) return notFound();

  const site = await sitesStore().get(id, { type: 'json' });
  if (!site || !site.html) return notFound();

  return {
    statusCode: 200,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Content-Security-Policy': CSP,
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      'X-Robots-Tag': 'noindex',
      'Cache-Control': 'no-store',
    },
    body: String(site.html).replace(/\{\{ANO\}\}/g, String(new Date().getFullYear())),
  };
};
