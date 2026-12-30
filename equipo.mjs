#!/usr/bin/env node
// Marea · publicaciones de "equipo recomendado" (enlaces de afiliado de Mercado Libre).
// Los posts están en equipo.json. Solo sale lo que tiene "aprobado": true, desde su fecha y hora de Chile.
// Cada publicación es un carrusel de imágenes (portada, un producto por imagen y cierre con el aviso de afiliado).
// La historia con sticker de enlace se sube a mano: la API de Instagram no permite stickers de enlace.
//
// Uso:
//   node equipo.mjs --pendiente                   id del post que toca ahora (vacío si ninguno)
//   node equipo.mjs --texto <id>                  muestra el texto exacto que se publicaría
//   node equipo.mjs --generar <id> <carpeta>      crea las imágenes y equipo-<id>.json, sin publicar
//   node equipo.mjs --publicar <id> <carpeta>     publica el carrusel ya generado (con control de duplicados)

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const DIR = path.dirname(fileURLToPath(import.meta.url));
const DATOS = JSON.parse(fs.readFileSync(path.join(DIR, 'equipo.json'), 'utf8'));
const TZ = 'America/Santiago';
const VENTANA_HORAS = Number(process.env.EQUIPO_VENTANA_HORAS || 4); // si GitHub llega más tarde que esto, no publica
const log = (...a) => console.log(new Date().toISOString(), ...a);
const esc = (s = '') => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

export const postPorId = (id) => {
  const p = DATOS.posts.find((x) => x.id === id);
  if (!p) throw new Error(`No existe el post "${id}" en equipo.json`);
  return p;
};

// Hora de Chile → instante real (maneja horario de verano e invierno).
function instanteChile(fecha, hora) {
  const [y, m, d] = fecha.split('-').map(Number);
  const [hh, mm] = hora.split(':').map(Number);
  const guess = Date.UTC(y, m - 1, d, hh, mm);
  const enChile = new Date(new Date(guess).toLocaleString('en-US', { timeZone: TZ }));
  const enUtc = new Date(new Date(guess).toLocaleString('en-US', { timeZone: 'UTC' }));
  return new Date(guess + (enUtc - enChile));
}

export function textoPost(p) {
  if (p.tipo === 'especial') return p.texto;
  const enlaces = p.productos.map((x) => `${x.nombre}: ${x.enlace.replace(/^https?:\/\//, '')}`).join('\n');
  return [p.texto, '', DATOS.aviso, enlaces, '', 'Antes de salir, revisa la mejor hora en tu playa: marea.usiv.cl', '', p.hashtags].join('\n');
}

async function yaPublicado(id) {
  const base = (process.env.PUBLIC_URL || '').replace(/\/$/, '');
  if (!base) return false;
  try {
    const r = await fetch(`${base}/resultado-equipo-${id}.json?t=${Date.now()}`);
    return r.ok && (await r.json()).ok === true;
  } catch { return false; }
}

async function pendiente(ahora = new Date()) {
  for (const p of DATOS.posts) {
    if (p.aprobado !== true) continue;
    const t = instanteChile(p.fecha, p.hora);
    const atraso = (ahora - t) / 3600000;
    if (atraso < 0 || atraso > VENTANA_HORAS) continue;
    if (await yaPublicado(p.id)) continue;
    return p.id;
  }
  return '';
}

// ---------- imágenes (1080x1350, 4:5) ----------
function lienzo(inner, PEZ, pie) {
  return `<!doctype html><html><head><meta charset="utf-8"><style>
  html,body{margin:0;width:1080px;height:1350px;overflow:hidden}
  body{background:linear-gradient(180deg,#2fb4ff,#1a7ff0 50%,#0a4fb8);font-family:-apple-system,"Segoe UI",Roboto,"Noto Sans",Helvetica,Arial,sans-serif;color:#fff}
  .box{position:relative;width:1080px;height:1350px;box-sizing:border-box;padding:64px 72px}
  .card{background:rgba(255,255,255,.15);border-radius:32px;padding:30px 36px}
  .foot{position:absolute;left:72px;right:72px;bottom:52px;display:flex;justify-content:space-between;font-size:30px;font-weight:700}
  </style></head><body><div class="box">
  <div style="display:flex;align-items:center;gap:14px">${PEZ(76)}<span style="font-size:42px;font-weight:800">Equipo recomendado</span></div>
  ${inner}
  <div class="foot"><span>${esc(pie)}</span><span>marea.usiv.cl</span></div></div></body></html>`;
}
const htmlPortada = (p, PEZ) => lienzo(`
  <div style="font-size:200px;text-align:center;margin-top:110px">${esc(p.emoji)}</div>
  <div style="font-size:88px;font-weight:900;line-height:1.05;text-align:center;margin-top:30px">${esc(p.titulo)}</div>
  <div style="font-size:38px;text-align:center;opacity:.9;margin-top:34px">${esc(p.especie)} · ${p.productos.length} cosas que sirven de verdad</div>
  <div style="font-size:32px;text-align:center;opacity:.85;margin-top:60px">Desliza 👉</div>`, PEZ, 'Enlaces de afiliado · Mercado Libre');
const htmlProducto = (p, x, i, PEZ) => lienzo(`
  <div style="font-size:34px;opacity:.85;margin-top:70px">${esc(p.especie)} · ${i + 1} de ${p.productos.length}</div>
  <div style="font-size:92px;font-weight:900;line-height:1.05;margin-top:20px">${esc(x.nombre)}</div>
  <div class="card" style="font-size:42px;line-height:1.35;margin-top:50px">${esc(x.porque)}</div>
  <div style="font-size:40px;margin-top:50px">Lo vimos en <b style="font-size:64px">${esc(x.precio)}</b></div>
  <div style="font-size:28px;opacity:.85;margin-top:10px">Precio de diciembre de 2026, puede cambiar.</div>`, PEZ, '🔗 Enlace en la historia de hoy');
const htmlCierre = (p, PEZ) => lienzo(`
  <div style="font-size:84px;font-weight:900;line-height:1.08;margin-top:120px">¿Y a qué hora conviene salir?</div>
  <div class="card" style="font-size:42px;line-height:1.35;margin-top:44px">Marea te dice la mejor hora para tu playa, con la marea, el oleaje y el color del agua.</div>
  <div style="font-size:30px;line-height:1.4;opacity:.9;margin-top:60px">Los enlaces de esta publicación son de afiliado: si compras desde ellos, Marea recibe una comisión de Mercado Libre y a ti no te cuesta más.</div>`, PEZ, 'Revisa tu playa 👉');

async function generar(id, outDir) {
  const p = postPorId(id);
  const { chromium } = await import('playwright');
  const { PEZ } = await import('./publicar-parte.mjs');
  fs.mkdirSync(outDir, { recursive: true });
  const esp = p.tipo === 'especial';
  const alto = esp && p.formato === 'imagen' ? 1080 : 1350;
  const htmls = esp
    ? await (async () => { const e = await import('./especial.mjs'); return p.escenas.map((x, i) => e.htmlImagen(p, x, i, p.escenas.length, PEZ, alto)); })()
    : [htmlPortada(p, PEZ), ...p.productos.map((x, i) => htmlProducto(p, x, i, PEZ)), htmlCierre(p, PEZ)];
  const browser = await chromium.launch(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {});
  const archivos = [];
  try {
    for (const [i, html] of htmls.entries()) {
      const archivo = `equipo-${p.id}-${i + 1}.jpg`;
      const page = await browser.newPage({ viewport: { width: 1080, height: alto }, deviceScaleFactor: 1 });
      await page.setContent(html, { waitUntil: 'load' });
      await page.waitForTimeout(300);
      await page.screenshot({ path: path.join(outDir, archivo), type: 'jpeg', quality: 92 });
      await page.close();
      archivos.push(archivo);
    }
  } finally { await browser.close(); }
  const post = { id: p.id, archivos, ig: textoPost(p) };
  fs.writeFileSync(path.join(outDir, `equipo-${p.id}.json`), JSON.stringify(post, null, 1));
  log(`Generado ${p.id}: ${archivos.join(', ')}`);
  return post;
}

async function esperarListo(pp, id, intentos = 30, ms = 3000) {
  for (let i = 0; i < intentos; i++) {
    const r = await fetch(`${pp.cfg.igBase}/${pp.cfg.ver}/${id}?fields=status_code&access_token=${encodeURIComponent(pp.cfg.igToken)}`).then((x) => x.json());
    if (r.status_code === 'FINISHED') return;
    if (r.status_code === 'ERROR') throw new Error('Instagram no pudo procesar la imagen: ' + JSON.stringify(r));
    await new Promise((s) => setTimeout(s, ms));
  }
}

async function publicar(id, outDir) {
  const p = postPorId(id);
  if (p.aprobado !== true && !process.argv.includes('--forzar')) throw new Error(`El post "${id}" no está aprobado en equipo.json`);
  const pp = await import('./publicar-parte.mjs');
  const { cfg } = pp;
  const archReel = path.join(outDir, `equipo-${id}-reel.json`);
  const post = JSON.parse(fs.readFileSync(fs.existsSync(archReel) ? archReel : path.join(outDir, `equipo-${id}.json`), 'utf8'));
  const hoy = new Date().toLocaleDateString('sv-SE', { timeZone: TZ });
  const salida = { fecha: hoy, id, ok: false };
  try {
    if (!cfg.igToken || !cfg.publicUrl) throw new Error('Faltan IG_ACCESS_TOKEN o PUBLIC_URL');
    await pp.resolverCuentaFacebook();
    const base = `${cfg.igBase}/${cfg.ver}/${cfg.igUserId}`;
    // Control de duplicados: si el texto ya está entre lo último publicado, no se repite.
    const feed = await fetch(`${base}/media?fields=caption,timestamp,permalink&limit=25&access_token=${encodeURIComponent(cfg.igToken)}`).then((r) => r.json());
    if (feed.error) throw new Error('No pude revisar lo ya publicado: ' + JSON.stringify(feed.error));
    const previo = (feed.data || []).find((m) => pp.huella(m.caption || '') === pp.huella(post.ig));
    if (previo && !process.argv.includes('--forzar')) {
      Object.assign(salida, { ok: true, estado: 'ya estaba', link: previo.permalink });
      log('Ya estaba publicado, lo salto:', previo.permalink);
    } else if (post.reel) {
      // Reel: video con voz, fotos y QR (Facebook lo comparte solo desde Instagram)
      const { id: cont } = await pp.graph(`${base}/media`, { media_type: 'REELS', video_url: `${cfg.publicUrl}/${post.archivo}`, caption: post.ig, share_to_feed: 'true', thumb_offset: process.env.PORTADA_MS || '1500', access_token: cfg.igToken });
      await esperarListo(pp, cont, 60, 5000);
      const pub = await pp.graph(`${base}/media_publish`, { creation_id: cont, access_token: cfg.igToken });
      const hora = new Date().toLocaleTimeString('es-CL', { timeZone: TZ, hour: '2-digit', minute: '2-digit', hour12: false });
      Object.assign(salida, { ok: true, estado: 'publicado', formato: 'reel', igId: pub.id, hora, link: await pp.enlace(pub.id) });
      log('Reel publicado:', pub.id);
    } else if (post.archivos.length === 1) {
      const { id: cont } = await pp.graph(`${base}/media`, { image_url: `${cfg.publicUrl}/${post.archivos[0]}`, caption: post.ig, access_token: cfg.igToken });
      await esperarListo(pp, cont);
      const pub = await pp.graph(`${base}/media_publish`, { creation_id: cont, access_token: cfg.igToken });
      const hora = new Date().toLocaleTimeString('es-CL', { timeZone: TZ, hour: '2-digit', minute: '2-digit', hour12: false });
      Object.assign(salida, { ok: true, estado: 'publicado', formato: 'imagen', igId: pub.id, hora, link: await pp.enlace(pub.id) });
      log('Imagen publicada:', pub.id);
    } else {
      const hijos = [];
      for (const a of post.archivos) {
        const { id: hijo } = await pp.graph(`${base}/media`, { image_url: `${cfg.publicUrl}/${a}`, is_carousel_item: 'true', access_token: cfg.igToken });
        await esperarListo(pp, hijo);
        hijos.push(hijo);
      }
      const { id: carrusel } = await pp.graph(`${base}/media`, { media_type: 'CAROUSEL', children: hijos.join(','), caption: post.ig, access_token: cfg.igToken });
      await esperarListo(pp, carrusel, 40, 3000);
      const pub = await pp.graph(`${base}/media_publish`, { creation_id: carrusel, access_token: cfg.igToken });
      const hora = new Date().toLocaleTimeString('es-CL', { timeZone: TZ, hour: '2-digit', minute: '2-digit', hour12: false });
      Object.assign(salida, { ok: true, estado: 'publicado', igId: pub.id, hora, link: await pp.enlace(pub.id) });
      log('Carrusel publicado:', pub.id);
    }
  } catch (e) {
    Object.assign(salida, { ok: false, estado: 'error', error: e.message });
    log('ERROR:', e.message); process.exitCode = 1;
  }
  // TikTok: el reel va a la bandeja de TikTok de Marea; Cristian solo pega el texto y toca Publicar.
  // Solo con una publicación nueva en Instagram: si Instagram falla, el flujo reintenta y no se duplica en la bandeja.
  let tiktok = null;
  const conTikTok = post.reel && salida.estado === 'publicado';
  if (conTikTok) {
    const tt = await import('./tiktok.mjs');
    if (!tt.tiktokActivo()) tiktok = { ok: false, error: 'TikTok no está conectado' };
    else {
      const archivo = path.join(outDir, post.archivo);
      for (let intento = 1; intento <= 2 && !tiktok?.ok; intento++) {
        try {
          const r = await tt.subirVideo(archivo, p.textoTikTok || post.ig, log, { comercial: p.tipo !== 'especial' });
          const hora = new Date().toLocaleTimeString('es-CL', { timeZone: TZ, hour: '2-digit', minute: '2-digit', hour12: false });
          tiktok = { ok: true, ...r, hora };
          log('TikTok:', JSON.stringify(r));
        } catch (e) {
          tiktok = { ok: false, error: e.message };
          log('ERROR TikTok:', e.message);
          if (/^Buffer:|spam_risk|scope|access_token_invalid|invalid_grant|unaudited/i.test(e.message)) break;
          if (intento === 1) await new Promise((s) => setTimeout(s, 60000));
        }
      }
      if (tiktok && !tiktok.ok) {
        if (/spam_risk/i.test(tiktok.error)) tiktok.error = 'Tu bandeja de TikTok ya tiene 5 videos sin publicar: publica o descarta alguno.';
        else if (/access_token_invalid|invalid_grant/i.test(tiktok.error)) tiktok.error = 'La conexión con TikTok venció: vuelve a conectarla (README → TikTok, pasos 6 y 7).';
      }
    }
    salida.tiktok = tiktok;
  }
  const lineasTikTok = !conTikTok ? [] : tiktok?.ok && tiktok.modo === 'buffer'
    ? ['', `📱 TikTok ✅ ${tiktok.link || 'publicado'}`]
    : tiktok?.ok
    ? ['', '———', `📱 TIKTOK: el video ya está en tu bandeja de TikTok (llegó a las ${tiktok.hora}). Ábrelo en la app (Bandeja de entrada → Notificaciones del sistema), pega el "Texto publicado" de abajo y toca Publicar.`]
    : ['', '———', `📱 TIKTOK: el video no se publicó en TikTok${tiktok?.error ? ': ' + tiktok.error : '.'}`];
  if (p.tipo === 'especial') {
    const e = await import('./especial.mjs');
    salida.correo = e.correoEspecial(p, salida, post, cfg.publicUrl, lineasTikTok);
    fs.writeFileSync(path.join(outDir, `resultado-equipo-${id}.json`), JSON.stringify(salida, null, 1));
    return;
  }
  const historias = p.productos.map((x, i) => `${i + 1}. ${x.nombre}: ${x.enlace}`).join('\n');
  salida.correo = {
    asunto: (salida.ok ? `Marea · equipo ${p.especie} publicado${salida.hora ? ' a las ' + salida.hora : ''}: falta la historia con enlace` : `Marea · no se pudo publicar el equipo de ${p.especie} ⚠️`) + (tiktok?.ok && tiktok.modo === 'borrador' ? ' · TikTok en tu bandeja' : ''),
    texto: [
      salida.ok ? `✅ ${post.reel ? 'Reel' : 'Carrusel'} "${p.titulo}" en Instagram ${salida.link || ''}` : `❌ ${salida.error}`,
      salida.ok ? '📘 Facebook lo comparte solo desde Instagram.' : '',
      '', '———', '📱 HISTORIA CON ENLACE (a mano, la API no permite stickers de enlace):',
      '1. Instagram → + → Historia → elige la imagen de un producto (abajo) o comparte el carrusel.',
      '2. Sticker → Enlace → pega el enlace → texto del sticker: "Ver en Mercado Libre".',
      '3. Escribe en la historia: "Enlace de afiliado".',
      '4. Publica y agrégala a la destacada "Equipo".',
      '', 'Enlaces:', historias,
      ...lineasTikTok,
      '', post.reel ? 'Video:' : 'Imágenes:', ...(post.reel ? [`${cfg.publicUrl}/${post.archivo}`] : post.archivos.map((a) => `${cfg.publicUrl}/${a}`)),
      '', '———', 'Texto publicado:', '', post.ig,
    ].join('\n'),
  };
  fs.writeFileSync(path.join(outDir, `resultado-equipo-${id}.json`), JSON.stringify(salida, null, 1));
}

async function main() {
  const a = process.argv.slice(2);
  const arg = (k) => a[a.indexOf(k) + 1];
  if (a.includes('--pendiente')) {
    const id = await pendiente();
    console.log(id ? `Toca publicar: ${id}` : 'Nada que publicar ahora');
    if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, `id=${id}\n`);
    return;
  }
  if (a.includes('--formato')) {
    // Formato del post: el suyo si lo tiene (especiales); si no, el elegido al disparar el flujo (reel por defecto).
    const f = postPorId(arg('--formato')).formato || process.env.FORMATO || 'reel';
    const formato = f === 'imagen' ? 'carrusel' : f;
    console.log(`Formato: ${formato}`);
    if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, `formato=${formato}\n`);
    return;
  }
  if (a.includes('--texto')) return console.log(textoPost(postPorId(arg('--texto'))));
  if (a.includes('--generar')) return void (await generar(arg('--generar'), a[a.indexOf('--generar') + 2] || path.join(DIR, 'salida')));
  if (a.includes('--publicar')) return publicar(arg('--publicar'), a[a.indexOf('--publicar') + 2] || path.join(DIR, 'salida'));
  console.log('Uso: node equipo.mjs --pendiente | --texto <id> | --generar <id> [carpeta] | --publicar <id> [carpeta]');
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main().catch((e) => { log('ERROR:', e.message); process.exit(1); });
