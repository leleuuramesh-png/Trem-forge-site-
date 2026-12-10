// functions/s/[id].js
//
// Serve /s/<id> (site gerado) direto, sem depender de reescrita em _redirects.
// Reaproveita o adaptador de functions/api/[[route]].js (mesma ligação com KV,
// process.env e handler site-view).
import { onRequest as apiOnRequest } from '../api/[[route]].js';

export async function onRequest(context) {
  const id = Array.isArray(context.params.id) ? context.params.id[0] : context.params.id;
  return apiOnRequest({ ...context, params: { route: ['site-view', String(id || '')] } });
}
