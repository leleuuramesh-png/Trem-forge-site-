// netlify/functions/_lib/sites.js
//
// Apoio do gerador de sites: armazenamento, custos em créditos, limites e
// limpeza do HTML gerado pela IA.

const crypto = require('crypto');
const { getStore } = require('./netlify-blobs-shim');

// Custos em créditos (user.coinsBalance). 100 créditos = R$ 19 no pacote
// Starter, então uma geração (20) sai por ~R$ 3,80 e um ajuste (10) por ~R$ 1,90.
const COST_GENERATE = 20;
const COST_EDIT = 10;

const MAX_SITES_PER_USER = 20;
const MAX_ACTIONS_PER_DAY = 10; // gerações + ajustes por usuário/dia (protege a conta da Anthropic)
const MAX_HTML_BYTES = 200 * 1024;

function sitesStore() {
  return getStore({ name: 'sites' });
}

function generateSiteId() {
  return crypto.randomBytes(8).toString('hex'); // 16 caracteres, não adivinhável
}

function todayKey() {
  return new Date().toISOString().slice(0, 10);
}

// Retorna true se o usuário ainda pode fazer uma ação hoje e já a contabiliza.
function consumeDailyAction(user) {
  const today = todayKey();
  if (!user.siteDaily || user.siteDaily.day !== today) user.siteDaily = { day: today, count: 0 };
  if (user.siteDaily.count >= MAX_ACTIONS_PER_DAY) return false;
  user.siteDaily.count += 1;
  return true;
}

function refundDailyAction(user) {
  if (user.siteDaily && user.siteDaily.count > 0) user.siteDaily.count -= 1;
}

// Extrai o documento HTML da resposta do modelo (às vezes vem dentro de ```).
function extractHtml(text) {
  let t = String(text || '').trim();
  const fence = t.match(/```(?:html)?\s*([\s\S]*?)```/i);
  if (fence) t = fence[1].trim();
  const start = t.search(/<!doctype html|<html/i);
  if (start > 0) t = t.slice(start);
  return t;
}

// Limpeza defensiva: o site gerado é só HTML + CSS. Remove scripts, handlers
// inline, iframes/objetos, formulários que enviam dados para fora e campos de
// senha. A visualização ainda é servida com CSP restritiva (site-view.js).
function sanitizeHtml(html) {
  let h = String(html || '');
  h = h.replace(/<script\b[\s\S]*?<\/script\s*>/gi, '');
  h = h.replace(/<script\b[^>]*>/gi, '');
  h = h.replace(/<(iframe|object|embed|frame|frameset|applet|base|meta\s+http-equiv)\b[\s\S]*?(<\/\1\s*>|>)/gi, '');
  h = h.replace(/\son[a-z]+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, '');
  h = h.replace(/(href|src|action|formaction|xlink:href)\s*=\s*("|')\s*(javascript|data\s*:\s*text\/html|vbscript)[^"']*\2/gi, '$1=$2#$2');
  h = h.replace(/<form\b[^>]*>/gi, '<form action="#">');
  h = h.replace(/<input\b[^>]*type\s*=\s*["']?password["']?[^>]*>/gi, '');
  return h;
}

function validateHtml(html) {
  if (!html || html.length < 200) return 'A IA não devolveu um site válido.';
  if (!/<html[\s>]/i.test(html) || !/<\/html>/i.test(html)) return 'O site gerado veio incompleto.';
  if (Buffer.byteLength(html, 'utf8') > MAX_HTML_BYTES) return 'O site gerado ficou grande demais.';
  return null;
}

function clean(value, max) {
  return String(value == null ? '' : value).replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, max);
}

// Garante que os contatos do site sejam SÓ os do briefing: a IA às vezes
// troca/inventa telefone ou e-mail. Corrige links wa.me, tel: e mailto:.
function enforceContacts(html, briefing) {
  const b = briefing || {};
  const digits = String(b.whatsapp || '').replace(/\D/g, '');
  const wa = digits ? (digits.startsWith('55') && digits.length >= 12 ? digits : '55' + digits) : '';
  const email = String(b.email || '').trim();
  let out = String(html || '');
  out = out.replace(/https?:\/\/(?:api\.)?wa\.me\/(\d+)(\?[^"'\s]*)?/gi, (m, num, q) => {
    if (!wa) return '#';
    return num === wa || num === digits ? m : 'https://wa.me/' + wa + (q || '');
  });
  out = out.replace(/(["'])tel:([^"']*)\1/gi, (m, q, num) => {
    const d = num.replace(/\D/g, '');
    if (!digits) return q + '#' + q;
    return d === digits || d === wa ? m : q + 'tel:+' + wa + q;
  });
  out = out.replace(/mailto:([^"'?\s<>]*)/gi, (m, addr) => {
    if (!email) return '#';
    return addr.toLowerCase() === email.toLowerCase() ? m : 'mailto:' + email;
  });
  return out;
}

module.exports = {
  COST_GENERATE,
  COST_EDIT,
  enforceContacts,
  MAX_SITES_PER_USER,
  MAX_ACTIONS_PER_DAY,
  sitesStore,
  generateSiteId,
  consumeDailyAction,
  refundDailyAction,
  extractHtml,
  sanitizeHtml,
  validateHtml,
  clean,
};
