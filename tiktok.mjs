// TikTok · Content Posting API (oficial).
// Modo "borrador" (por defecto): el video llega a la bandeja de TikTok de @mareausiv y se publica
//   desde la app con un toque (ahí se le puede poner música en tendencia).
// Modo "directo": publica solo. TikTok lo permite en público SOLO después de auditar la app;
//   sin auditoría queda privado ("solo yo").
// Si existe BUFFER_API_KEY, todo va por Buffer (buffer.mjs): publica solo y en público.
import fs from 'node:fs';
import { bufferActivo, publicarEnBuffer } from './buffer.mjs';

const API = 'https://open.tiktokapis.com/v2';
export const REDIRECT_URI = process.env.TIKTOK_REDIRECT_URI || 'https://marea.usiv.cl/tiktok/';
// Los mismos permisos que pide marea.usiv.cl/tiktok/. El modo bandeja usa solo video.upload.
export const SCOPES = process.env.TIKTOK_SCOPES || 'user.info.basic,video.upload,video.publish';

const cfg = () => ({
  key: process.env.TIKTOK_CLIENT_KEY || '',
  secret: process.env.TIKTOK_CLIENT_SECRET || '',
  refresh: process.env.TIKTOK_REFRESH_TOKEN || '',
  modo: (process.env.TIKTOK_MODO || 'borrador').toLowerCase(),
  nuevoRefresh: process.env.TIKTOK_REFRESH_NUEVO_ARCHIVO || '',
});
export const tiktokActivo = () => { const c = cfg(); return bufferActivo() || !!(c.key && c.secret && c.refresh); };

export function urlAutorizacion(clientKey, state = 'marea') {
  const p = new URLSearchParams({ client_key: clientKey, scope: SCOPES, response_type: 'code', redirect_uri: REDIRECT_URI, state });
  return `https://www.tiktok.com/v2/auth/authorize/?${p}`;
}

async function token(params) {
  const c = cfg();
  const r = await fetch(`${API}/oauth/token/`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_key: c.key, client_secret: c.secret, ...params }),
    signal: AbortSignal.timeout(60000),
  });
  const j = await r.json().catch(() => ({}));
  if (!j.access_token) throw new Error('TikTok no entregó token: ' + JSON.stringify(j.error ? { error: j.error, desc: j.error_description } : j));
  return j;
}

/** Primer enlace: cambia el "code" de la página de autorización por un refresh token (dura 1 año). */
export async function canjearCodigo(code) {
  const j = await token({ code: decodeURIComponent(code.trim()), grant_type: 'authorization_code', redirect_uri: REDIRECT_URI });
  guardarRefresh(j.refresh_token);
  return j;
}

function guardarRefresh(rt) {
  const c = cfg();
  if (process.env.GITHUB_ACTIONS && rt) console.log(`::add-mask::${rt}`);
  if (c.nuevoRefresh && rt) fs.writeFileSync(c.nuevoRefresh, rt, { mode: 0o600 });
}

async function accessToken(log) {
  const c = cfg();
  const j = await token({ grant_type: 'refresh_token', refresh_token: c.refresh });
  if (process.env.GITHUB_ACTIONS) console.log(`::add-mask::${j.access_token}`);
  if (j.refresh_token && j.refresh_token !== c.refresh) { guardarRefresh(j.refresh_token); log('TikTok entregó un refresh token nuevo (se guarda en el secreto)'); }
  return j.access_token;
}

async function api(ruta, at, body) {
  const r = await fetch(`${API}${ruta}`, { method: 'POST', headers: { Authorization: `Bearer ${at}`, 'Content-Type': 'application/json; charset=UTF-8' }, body: JSON.stringify(body ?? {}), signal: AbortSignal.timeout(60000) });
  const j = await r.json().catch(() => ({}));
  if (j.error && j.error.code && j.error.code !== 'ok') throw new Error(`${ruta} → ${j.error.code}: ${j.error.message}`);
  return j.data || {};
}

/** Sube un mp4. Devuelve { modo, publish_id }. */
export async function subirVideo(archivo, titulo, log = console.log, opciones = {}) {
  // Mantiene vivo el proceso mientras dura la subida: si una conexión se corta sin respuesta,
  // los límites de tiempo alcanzan a dar un error en vez de que node termine en silencio.
  const vivo = setInterval(() => {}, 1000);
  try { return bufferActivo() ? await publicarEnBuffer(archivo, titulo, log, opciones) : await subirVideoInterno(archivo, titulo, log); } finally { clearInterval(vivo); }
}

async function subirVideoInterno(archivo, titulo, log) {
  const c = cfg();
  const at = await accessToken(log);
  const size = fs.statSync(archivo).size;
  const MAX = 64 * 1024 * 1024;
  const chunk = size <= MAX ? size : 10 * 1024 * 1024;
  const total = size <= MAX ? 1 : Math.floor(size / chunk);
  const source_info = { source: 'FILE_UPLOAD', video_size: size, chunk_size: chunk, total_chunk_count: total };

  let data;
  let modo = c.modo;
  if (modo === 'directo') {
    const info = await api('/post/publish/creator_info/query/', at);
    const niveles = info.privacy_level_options || [];
    const privacy_level = niveles.includes('PUBLIC_TO_EVERYONE') ? 'PUBLIC_TO_EVERYONE' : niveles[0] || 'SELF_ONLY';
    if (privacy_level !== 'PUBLIC_TO_EVERYONE') log(`AVISO TikTok: la app aún no está auditada, el video queda como ${privacy_level}`);
    data = await api('/post/publish/video/init/', at, {
      post_info: { title: titulo.slice(0, 2200), privacy_level, disable_comment: false, disable_duet: false, disable_stitch: false, video_cover_timestamp_ms: 1500 },
      source_info,
    });
  } else {
    modo = 'borrador';
    data = await api('/post/publish/inbox/video/init/', at, { source_info });
  }
  if (!data.upload_url || !data.publish_id) throw new Error('TikTok no entregó dónde subir el video: ' + JSON.stringify(data));
  log(`TikTok: subida iniciada (${modo}, ${(size / 1048576).toFixed(1)} MB, publish_id ${data.publish_id})`);

  const buf = fs.readFileSync(archivo);
  for (let i = 0; i < total; i++) {
    const ini = i * chunk;
    const fin = i === total - 1 ? size - 1 : ini + chunk - 1;
    const r = await fetch(data.upload_url, {
      method: 'PUT',
      headers: { 'Content-Type': 'video/mp4', 'Content-Length': String(fin - ini + 1), 'Content-Range': `bytes ${ini}-${fin}/${size}` },
      body: buf.subarray(ini, fin + 1),
      signal: AbortSignal.timeout(300000),
    }).catch((e) => { throw new Error(`La subida del video a TikTok se cortó: ${e.message}${e.cause ? ' (' + e.cause.message + ')' : ''}`); });
    const txt = await r.text().catch(() => '');
    if (!r.ok && r.status !== 201 && r.status !== 206) throw new Error(`TikTok rechazó la subida (HTTP ${r.status}): ${txt.slice(0, 200)}`);
    log(`TikTok: parte ${i + 1}/${total} subida (HTTP ${r.status})`);
  }
  // Estado final (procesamiento asíncrono): se consulta unos segundos.
  for (let i = 0; i < 24; i++) {
    const st = await api('/post/publish/status/fetch/', at, { publish_id: data.publish_id }).catch((e) => ({ status: 'sin respuesta: ' + e.message }));
    if (i === 0 || st.status !== 'PROCESSING_UPLOAD') log(`TikTok: estado ${st.status || '?'}${st.fail_reason ? ' (' + st.fail_reason + ')' : ''}`);
    if (st.status === 'FAILED') throw new Error('TikTok no pudo procesar el video: ' + (st.fail_reason || ''));
    if (['SEND_TO_USER_INBOX', 'PUBLISH_COMPLETE'].includes(st.status)) return { modo, publish_id: data.publish_id, status: st.status };
    await new Promise((s) => setTimeout(s, 5000));
  }
  return { modo, publish_id: data.publish_id, status: 'PROCESSING' };
}

// CLI: node tiktok.mjs --canjear CODE   |   node tiktok.mjs --url CLIENT_KEY
if (process.argv[1] && process.argv[1].endsWith('tiktok.mjs')) {
  const [, , cmd, arg] = process.argv;
  if (cmd === '--url') console.log(urlAutorizacion(arg || cfg().key));
  else if (cmd === '--canjear') {
    canjearCodigo(arg || process.env.TIKTOK_CODE || '')
      .then((j) => console.log(`TikTok conectado (open_id ${j.open_id}, scopes: ${j.scope}). Refresh token válido ${Math.round((j.refresh_expires_in || 0) / 86400)} días.`))
      .catch((e) => { console.error('ERROR:', e.message); process.exit(1); });
  } else console.log('Uso: node tiktok.mjs --url CLIENT_KEY | --canjear CODE');
}
