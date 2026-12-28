// TikTok a través de Buffer (publicación 100 % automática y pública).
// TikTok no aprueba apps que solo publican en la cuenta propia; Buffer ya tiene su integración aprobada.
// Se activa con el secreto BUFFER_API_KEY (permisos: account, posts y assets, lectura y escritura).
import fs from 'node:fs';
import path from 'node:path';

const API = process.env.BUFFER_API || 'https://api.buffer.com';
const SUBIDAS = process.env.BUFFER_SUBIDAS || 'https://uploads.buffer.com/uploads';
const ESPERA = Number(process.env.BUFFER_ESPERA_MS || 5000); // entre consultas de estado
const clave = () => (process.env.BUFFER_API_KEY || '').trim();
export const bufferActivo = () => !!clave();

const dormir = (ms) => new Promise((s) => setTimeout(s, ms));
const b64 = (x) => Buffer.from(x, 'utf8').toString('base64');
// Todos los errores empiezan con "Buffer:" para que quien llama no reintente (aquí ya se reintenta lo seguro).
const fallo = (m) => new Error('Buffer: ' + m);
const norm = (t) => (t || '').replace(/\s+/g, ' ').trim();
const diaChile = (d) => new Date(d).toLocaleDateString('sv-SE', { timeZone: 'America/Santiago' });

async function gql(query, variables = {}) {
  const r = await fetch(API, {
    method: 'POST',
    headers: { Authorization: `Bearer ${clave()}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ query, variables }),
    signal: AbortSignal.timeout(60000),
  }).catch((e) => { throw fallo('sin respuesta (' + e.message + ')'); });
  const j = await r.json().catch(() => ({}));
  if (r.status === 401) throw fallo('la clave no es válida: crea otra en publish.buffer.com/settings/api y actualiza BUFFER_API_KEY en GitHub');
  if (!r.ok || j.errors?.length) throw fallo(j.errors?.map((e) => e.message).join('; ') || `HTTP ${r.status}`);
  return j.data;
}

/** Busca la organización y el canal de TikTok conectado. */
export async function canalTikTok() {
  const { account } = await gql('query { account { organizations { id name } } }');
  const canales = [];
  for (const o of account.organizations) {
    const { channels } = await gql('query($id: OrganizationId!) { channels(input: { organizationId: $id }) { id name service isQueuePaused } }', { id: o.id });
    canales.push(...channels.filter((c) => c.service === 'tiktok').map((c) => ({ ...c, org: o.id })));
  }
  // La cuenta de Buffer es compartida con La Yapa: sin BUFFER_CANAL_ID se usa el canal que se llama mareausiv.
  const pedido = process.env.BUFFER_CANAL_ID;
  const nombre = (process.env.BUFFER_CANAL_NOMBRE || 'mareausiv').toLowerCase();
  const porNombre = canales.find((c) => (c.name || '').toLowerCase().includes(nombre));
  const elegido = pedido ? canales.find((c) => c.id === pedido) : porNombre || (canales.length === 1 ? canales[0] : null);
  if (!elegido && canales.length > 1) throw fallo('hay varios canales de TikTok; define la variable BUFFER_CANAL_ID con uno de: ' + canales.map((c) => `${c.name}=${c.id}`).join(', '));
  if (!elegido) throw fallo('no hay un canal de TikTok conectado (publish.buffer.com/settings/channels)');
  return elegido;
}

/** Post de hoy con el mismo texto (control de duplicados). Ignora los que fallaron. */
async function yaEnviado(canal, texto) {
  const { posts } = await gql(`query($org: OrganizationId!, $canal: ChannelId!) {
    posts(input: { organizationId: $org, sort: [{ field: createdAt, direction: desc }], filter: { channelIds: [$canal] } }) {
      edges { node { id text status createdAt externalLink } } } }`, { org: canal.org, canal: canal.id });
  const hoy = diaChile(Date.now());
  return posts.edges.map((e) => e.node).find((p) => p.status !== 'error' && p.status !== 'draft' && diaChile(p.createdAt) === hoy && norm(p.text) === norm(texto));
}

async function subirArchivo(archivo, org, log) {
  const buf = fs.readFileSync(archivo);
  if (buf.length > 100 * 1024 * 1024) throw fallo('el video pesa más de 100 MB');
  let ultimo;
  for (let i = 1; i <= 3; i++) {
    try {
      const r = await fetch(SUBIDAS, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${clave()}`, 'Tus-Resumable': '1.0.0', 'Content-Type': 'application/offset+octet-stream',
          'Upload-Length': String(buf.length),
          'Upload-Metadata': `filename ${b64(path.basename(archivo))},organizationId ${b64(org)}`,
        },
        body: buf,
        signal: AbortSignal.timeout(300000),
      });
      const txt = await r.text();
      if (!r.ok) {
        const e = fallo(`rechazó el video (HTTP ${r.status}): ${txt.slice(0, 200)}`);
        e.definitivo = r.status < 500 && r.status !== 429;
        throw e;
      }
      const a = JSON.parse(txt);
      log(`Buffer: video subido (${(buf.length / 1048576).toFixed(1)} MB, ${a.status})`);
      return a;
    } catch (e) {
      ultimo = e;
      if (e.definitivo || i === 3) break;
      log(`Buffer: la subida falló, reintento (${e.message})`);
      await dormir(ESPERA * 2 * i);
    }
  }
  throw /^Buffer:/.test(ultimo.message) ? ultimo : fallo('no se pudo subir el video: ' + ultimo.message);
}

async function esperarAsset(asset, org) {
  let estado = asset.status;
  for (let i = 0; estado !== 'ready' && i < 36; i++) {
    if (estado === 'failed') throw fallo('no pudo procesar el video');
    await dormir(ESPERA);
    const { assets } = await gql('query($org: OrganizationId!, $ids: [AssetId!]!) { assets(input: { organizationId: $org, ids: $ids }) { edges { node { id status } } } }', { org, ids: [asset.id] });
    estado = assets.edges[0]?.node.status;
  }
  if (estado !== 'ready') throw fallo('el video no terminó de procesarse');
}

async function seguir(id, log) {
  let p = { id, status: 'sending' };
  for (let i = 0; i < 48; i++) {
    p = await gql('query($id: PostId!) { post(input: { id: $id }) { id status externalLink error { message } } }', { id })
      .then((d) => d.post).catch((e) => { log(e.message); return p; });
    if (p.status === 'sent') break;
    if (p.status === 'error') throw fallo('TikTok rechazó el video: ' + (p.error?.message || 'sin detalle'));
    await dormir(ESPERA);
  }
  return { modo: 'buffer', publish_id: id, status: p.status, link: p.externalLink || '' };
}

/**
 * Publica un mp4 en TikTok. opciones: { comercial: true } marca la publicación como contenido promocional
 * (enlaces de afiliado). Devuelve { modo: 'buffer', publish_id, status, link }.
 */
export async function publicarEnBuffer(archivo, titulo, log = console.log, opciones = {}) {
  const texto = titulo.replace(/\(link en la bio\)/g, '(link en mi perfil)').slice(0, 2200);
  const canal = await canalTikTok();
  const previo = await yaEnviado(canal, texto);
  if (previo) { log(`Buffer: ya se había enviado hoy (${previo.id}), no se repite`); return seguir(previo.id, log); }

  const asset = await subirArchivo(archivo, canal.org, log);
  await esperarAsset(asset, canal.org);
  const input = {
    channelId: canal.id, text: texto, schedulingType: 'automatic', mode: 'shareNow',
    assets: [{ video: { id: asset.id, metadata: { thumbnailOffset: 1500 } } }],
    // La voz es sintética: TikTok pide etiquetar el audio realista hecho con IA. TIKTOK_IA=no lo quita.
    metadata: { tiktok: { isAiGenerated: (process.env.TIKTOK_IA || 'si') !== 'no', ...(opciones.comercial ? { isBrandedContent: true } : {}) } },
  };
  let res;
  try {
    res = (await gql(`mutation($input: CreatePostInput!) { createPost(input: $input) {
      ... on PostActionSuccess { post { id } } ... on MutationError { message } } }`, { input })).createPost;
  } catch (e) {
    // Si se cortó la respuesta, el post pudo quedar creado: se busca antes de darlo por fallido.
    await dormir(ESPERA);
    const creado = await yaEnviado(canal, texto).catch(() => null);
    if (!creado) throw e;
    res = { post: creado };
  }
  if (!res.post) throw fallo(res.message || 'no creó la publicación');
  log(`Buffer: publicación creada (${res.post.id})`);
  return seguir(res.post.id, log);
}

// CLI: node buffer.mjs --revisar   (comprueba la clave y el canal, no publica)
if (process.argv[1]?.endsWith('buffer.mjs') && process.argv[2] === '--revisar') {
  canalTikTok()
    .then((c) => console.log(`Buffer conectado ✅ Canal de TikTok: ${c.name} (${c.id})${c.isQueuePaused ? ' · OJO: la cola está en pausa' : ''}`))
    .catch((e) => { console.error('ERROR', e.message); process.exit(1); });
}
