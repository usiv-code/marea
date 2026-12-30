#!/usr/bin/env node
// Marea · reel de "equipo recomendado": promoción abierta de productos de Mercado Libre (enlaces de afiliado),
// en tono de consejo de pesca. Fotos reales de cada producto, voz tipo anuncio, música y un QR por producto
// que lleva a su enlace de comisión. El aviso de afiliado va en pantalla y en el texto del post.
//
//   node equipo-reel.mjs <id> [carpeta]   → equipo-<id>.mp4 + equipo-<id>-reel.json (no publica nada)
//
// Datos: equipo.json. Opcional por post: "reel": { "gancho": [linea1, linea2], "voz": { "gancho", "cierre" } }
// y por producto "voz" (lo que dice la narración de ese producto).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { chromium } from 'playwright';
import * as audio from './audio.mjs';
import { postPorId } from './equipo.mjs';
import * as especial from './especial.mjs';

const FPS = 30;
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);
const esc = (s = '') => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const AVISO = 'Enlaces de afiliado: si compras desde aquí, Marea recibe una comisión de Mercado Libre y a ti no te cuesta más.';

const pesos = (s) => Number(String(s).replace(/[^\d]/g, ''));
const precioHablado = (s) => `${String(s).replace('$', '')} pesos`;

/** Total redondeado hacia arriba a la decena de mil: 59.171 → "60 mil". */
function bajoTotal(productos) {
  const t = productos.reduce((s, x) => s + pesos(x.precio), 0);
  return `${Math.ceil(t / 10000) * 10} mil`;
}

/** Foto del producto desde su página de Mercado Libre (og:image). Devuelve data URI o null. */
async function fotoProducto(ctx, enlace) {
  const page = await ctx.newPage();
  try {
    await page.goto(enlace, { waitUntil: 'domcontentloaded', timeout: 45000 });
    await page.waitForTimeout(1500);
    let url = await page.locator('meta[property="og:image"]').first().getAttribute('content', { timeout: 5000 }).catch(() => null);
    if (!url) url = await page.locator('.ui-pdp-gallery__figure img, figure img').first().getAttribute('src', { timeout: 5000 }).catch(() => null);
    if (!url) { log(`Sin foto (no hay og:image): ${enlace} → ${page.url().slice(0, 80)}`); return null; }
    // Mercado Libre entrega una miniatura (-P); la versión -O es la foto grande.
    let r = null;
    const grande = url.replace(/-[A-Z](\.(?:webp|jpe?g|png))$/i, '-O$1');
    if (grande !== url) { r = await page.request.get(grande, { timeout: 30000 }).catch(() => null); if (r && r.ok()) url = grande; else r = null; }
    if (!r) r = await page.request.get(url, { timeout: 30000 });
    if (!r.ok()) { log(`Sin foto (HTTP ${r.status()}): ${url}`); return null; }
    const tipo = r.headers()['content-type'] || 'image/jpeg';
    log(`Foto: ${enlace} → ${url.slice(0, 90)}`);
    return `data:${tipo};base64,${(await r.body()).toString('base64')}`;
  } catch (e) {
    log(`Sin foto (${e.message.slice(0, 80)}): ${enlace}`);
    return null;
  } finally { await page.close(); }
}

/** QR en SVG (segno, en Python). */
function qr(enlace) {
  const py = process.env.QR_PY || 'python3';
  return execFileSync(py, ['-c', "import segno,sys;print(segno.make(sys.argv[1],error='m').svg_inline(scale=10,border=2,omitsize=True,dark='#0a2747',light='#ffffff'))", enlace]).toString().trim();
}

function escenas(p) {
  const r = p.reel || {};
  const g = r.gancho || [`¿Vas por ${p.especie.toLowerCase()}`, 'este verano?'];
  const lista = [{ tipo: 'portada', g, texto: r.voz?.gancho || `¿Vas por ${p.especie.toLowerCase()} este verano? No te olvides de llevar esto. Todo lo encuentras en Mercado Libre.` }];
  p.productos.forEach((x, i) => lista.push({ tipo: 'producto', i, x, texto: x.voz || `${x.nombre}. ${x.porque}. La vimos en ${precioHablado(x.precio)}.` }));
  lista.push({ tipo: 'cierre', texto: r.voz?.cierre || `Todo el equipo, por menos de ${bajoTotal(p.productos)} pesos. Escanea los códigos y cómpralo en Mercado Libre. Los enlaces también están en nuestra historia.` });
  return lista;
}

function htmlEscena(p, e, k) {
  const n = p.productos.length;
  if (e.tipo === 'portada') return `<div class="esc" id="e${k}" data-tipo="portada">
    <div class="chip ml">EQUIPO RECOMENDADO · MERCADO LIBRE</div>
    <h1>${esc(e.g[0])}<b>${esc(e.g[1])}</b></h1>
    <div class="icono flota">${p.emoji || '🎣'}</div>
    <div class="pista">No te olvides de llevar esto 👇</div></div>`;
  if (e.tipo === 'producto') {
    const x = e.x;
    return `<div class="esc" id="e${k}" data-tipo="producto">
    <div class="chip">${esc(p.especie.toUpperCase())} · ${e.i + 1} DE ${n}</div>
    <div class="tarjeta"><div class="foto">${x.foto ? `<img src="${x.foto}">` : `<span>${p.emoji || '🎣'}</span>`}</div>
      <div class="precio">${esc(x.precio)}</div></div>
    <div class="info"><h2>${esc(x.nombre)}</h2><p>${esc(x.porque)}</p></div>
    <div class="qr"><div class="qrimg">${x.qr}</div><small>Escanea y cómpralo</small></div>
    <div class="ml-pie">🛒 Disponible en Mercado Libre</div></div>`;
  }
  return `<div class="esc" id="e${k}" data-tipo="cierre">
    <div class="chip ml">CÓMPRALO EN MERCADO LIBRE</div>
    <h1 class="h1c">${p.reel?.cierreTitulo ? `${esc(p.reel.cierreTitulo[0])}<b>${esc(p.reel.cierreTitulo[1])}</b>` : `Todo por menos de<b>$${esc(bajoTotal(p.productos))}</b>`}</h1>
    <div class="qrs">${p.productos.map((x) => `<div class="mini">${x.foto ? `<img src="${x.foto}">` : `<span>${p.emoji || '🎣'}</span>`}<div class="qrimg">${x.qr}</div><b>${esc(x.precio)}</b></div>`).join('')}</div>
    <div class="aviso">${esc(AVISO)}</div>
    <div class="marca"><b>marea.usiv.cl</b></div></div>`;
}

function html(p, es) {
  const tl = es.map((e) => ({ ini: e.ini, dur: e.dur, tipo: e.tipo }));
  return `<!doctype html><html><head><meta charset="utf-8"><style>
  html,body{margin:0;width:1080px;height:1920px;overflow:hidden;font-family:"Arial Black","Segoe UI",Roboto,Helvetica,Arial,sans-serif;color:#fff}
  body{background:linear-gradient(180deg,#0d3a63 0%,#0a2747 45%,#061425 100%)}
  .rayo{position:absolute;top:-200px;width:160px;height:1500px;background:linear-gradient(180deg,rgba(150,210,255,.18),rgba(150,210,255,0));transform-origin:top center}
  .burbuja{position:absolute;border-radius:50%;background:rgba(190,225,255,.25)}
  .esc{position:absolute;inset:0;opacity:0}
  .chip{position:absolute;top:80px;left:50%;transform:translateX(-50%);border-radius:999px;padding:16px 38px;font-size:34px;letter-spacing:1px;white-space:nowrap;background:#2f7de1;box-shadow:0 8px 30px rgba(0,0,0,.35)}
  .chip.ml{background:#ffe600;color:#2d3277}
  h1{position:absolute;top:300px;left:40px;right:40px;margin:0;text-align:center;font-size:110px;line-height:1.02;letter-spacing:-1px;text-shadow:0 6px 24px rgba(0,0,0,.5)}
  h1 b{display:block;color:#ffcc33}
  .icono{position:absolute;left:0;right:0;top:780px;text-align:center;font-size:320px;filter:drop-shadow(0 20px 40px rgba(0,0,0,.5))}
  .pista{position:absolute;left:0;right:0;top:1300px;text-align:center;font-size:64px;color:#fff;text-shadow:0 6px 24px rgba(0,0,0,.5)}
  .tarjeta{position:absolute;top:200px;left:80px;right:80px;height:900px;background:#fff;border-radius:48px;box-shadow:0 30px 70px rgba(0,0,0,.5)}
  .foto{position:absolute;inset:50px;display:flex;align-items:center;justify-content:center;overflow:hidden}
  .foto img{width:100%;height:100%;object-fit:contain}
  .foto span{font-size:360px}
  .precio{position:absolute;right:-30px;bottom:-50px;background:#ffe600;color:#2d3277;border-radius:30px;padding:22px 40px;font-size:92px;transform:rotate(-5deg);box-shadow:0 18px 40px rgba(0,0,0,.45);opacity:0}
  .info{position:absolute;left:70px;width:620px;top:1190px}
  .info h2{margin:0 0 22px;font-size:66px;line-height:1.05;text-shadow:0 6px 24px rgba(0,0,0,.5)}
  .info p{margin:0;font-family:"Segoe UI",Roboto,Helvetica,Arial,sans-serif;font-weight:700;font-size:44px;line-height:1.25;color:#d8e8ff}
  .qr{position:absolute;right:70px;top:1190px;width:280px;text-align:center;opacity:0}
  .qrimg{background:#fff;border-radius:22px;padding:14px;line-height:0}
  .qrimg svg{width:100%;height:auto}
  .qr small{display:block;margin-top:16px;font-size:30px;color:#ffe600}
  .ml-pie{position:absolute;left:50%;top:1640px;transform:translateX(-50%);background:#ffe600;color:#2d3277;border-radius:999px;padding:18px 44px;font-size:40px;white-space:nowrap;box-shadow:0 10px 30px rgba(0,0,0,.4)}
  .h1c{top:200px;font-size:92px}
  .qrs{position:absolute;top:560px;left:40px;right:40px;display:flex;justify-content:center;gap:30px}
  .mini{width:310px;background:rgba(10,18,32,.82);border:3px solid #ffe600;border-radius:30px;padding:22px;text-align:center;opacity:0}
  .mini img,.mini span{display:block;width:100%;height:200px;object-fit:contain;background:#fff;border-radius:18px;margin-bottom:18px;font-size:140px;line-height:200px}
  .mini b{display:block;margin-top:16px;font-size:46px;color:#ffe600}
  .aviso{position:absolute;left:80px;right:80px;top:1340px;text-align:center;font-family:"Segoe UI",Roboto,Helvetica,Arial,sans-serif;font-weight:700;font-size:36px;line-height:1.3;opacity:.92}
  .marca{position:absolute;left:0;right:0;top:1580px;text-align:center}
  .marca b{background:#fff;color:#0a5fd6;border-radius:999px;padding:22px 50px;font-size:56px}
  .barra{position:absolute;left:60px;right:60px;bottom:60px;height:8px;border-radius:4px;background:rgba(255,255,255,.2)}
  .barra i{display:block;height:100%;width:0;background:#ffe600;border-radius:4px}
  </style></head><body>
  ${[...Array(6)].map((_, i) => `<div class="rayo" id="r${i}" style="left:${80 + i * 170}px"></div>`).join('')}
  ${[...Array(28)].map((_, i) => `<div class="burbuja" id="b${i}"></div>`).join('')}
  ${es.map((e, k) => htmlEscena(p, e, k)).join('')}
  <div class="barra"><i id="bar"></i></div>
  <script>
    const E = ${JSON.stringify(tl)};
    const B = [...Array(28)].map((_, i) => ({ x: (i * 397) % 1080, s: 8 + (i * 7) % 22, v: 40 + (i * 13) % 60, f: i * 0.37 }));
    const ease = (x) => 1 - Math.pow(1 - Math.min(1, Math.max(0, x)), 3);
    window.render = (t) => {
      for (let i = 0; i < 6; i++) { const r = document.getElementById('r' + i); r.style.transform = 'rotate(' + (Math.sin(t * 0.4 + i) * 6 + (i - 2.5) * 4) + 'deg)'; r.style.opacity = 0.5 + 0.5 * Math.sin(t * 0.7 + i * 1.3); }
      B.forEach((b, i) => { const el = document.getElementById('b' + i); const y = 1920 - ((t * b.v + b.f * 400) % 2100); el.style.cssText = 'left:' + (b.x + Math.sin(t + b.f) * 20) + 'px;top:' + y + 'px;width:' + b.s + 'px;height:' + b.s + 'px'; });
      const total = E[E.length - 1].ini + E[E.length - 1].dur;
      document.getElementById('bar').style.width = (100 * Math.min(1, t / total)) + '%';
      E.forEach((e, i) => {
        const lt = t - e.ini, F = 0.3;
        let o = 0;
        if (lt >= -F && lt <= e.dur + F) o = Math.min(1, (lt + F) / F, (e.dur + F - lt) / F);
        const el = document.getElementById('e' + i);
        el.style.opacity = Math.max(0, o);
        if (o <= 0) return;
        el.querySelectorAll('.flota').forEach((f) => { f.style.transform = 'translateY(' + Math.sin(t * 1.6) * 18 + 'px) rotate(' + Math.sin(t * 1.1) * 4 + 'deg)'; });
        if (e.tipo === 'portada') { const a = ease(lt / 0.6); el.querySelector('h1').style.transform = 'scale(' + (0.85 + 0.15 * a) + ')'; el.querySelector('.pista').style.opacity = ease((lt - 0.8) / 0.5); }
        if (e.tipo === 'producto') {
          const a = ease((lt + 0.2) / 0.6);
          const tj = el.querySelector('.tarjeta'); tj.style.transform = 'translateY(' + (1 - a) * 80 + 'px)';
          const img = el.querySelector('.foto img, .foto span'); if (img) img.style.transform = 'scale(' + (1 + 0.06 * Math.max(0, lt) / e.dur) + ')';
          const pr = el.querySelector('.precio'); const b = Math.min(1, Math.max(0, (lt - 0.7) / 0.35)); pr.style.opacity = b; pr.style.transform = 'rotate(-5deg) scale(' + (b < 1 ? 0.4 + 0.8 * b : 1 + 0.03 * Math.sin(t * 4)) + ')';
          const q = el.querySelector('.qr'); const c = ease((lt - 1.1) / 0.5); q.style.opacity = c; q.style.transform = 'translateY(' + (1 - c) * 40 + 'px)';
          const inf = el.querySelector('.info'); const d = ease((lt - 0.3) / 0.5); inf.style.opacity = d; inf.style.transform = 'translateX(' + (1 - d) * -40 + 'px)';
        }
        if (e.tipo === 'cierre') {
          el.querySelector('h1').style.transform = 'scale(' + (0.85 + 0.15 * ease(lt / 0.5)) + ')';
          el.querySelectorAll('.mini').forEach((m, k) => { const a = ease((lt - 0.5 - k * 0.35) / 0.45); m.style.opacity = a; m.style.transform = 'translateY(' + (1 - a) * 60 + 'px)'; });
        }
      });
    };
  </script></body></html>`;
}

/** Texto del post del reel (el aviso de afiliado y los enlaces, como en el carrusel). */
export function textoReel(p, tema_musica, aviso) {
  const r = p.reel || {};
  const lineas = r.texto || [
    `¿Vas por ${p.especie.toLowerCase()} este verano? ${p.emoji || '🎣'} No te olvides de esto, todo en Mercado Libre:`,
    '',
    ...p.productos.map((x) => `• ${x.nombre} (${x.precio})`),
    '',
    `Todo por menos de $${bajoTotal(p.productos)}. También sirve de regalo de Navidad 🎄`,
  ].join('\n');
  return [
    lineas, '',
    aviso,
    ...p.productos.map((x) => `${x.nombre}: ${x.enlace.replace(/^https:\/\//, '')}`),
    '',
    'Antes de salir, revisa la mejor hora en tu playa: marea.usiv.cl',
    ...(tema_musica ? ['', audio.creditoMusica(tema_musica)] : []),
    '',
    p.hashtags,
  ].join('\n');
}

export async function generarReel(id, dir) {
  const p = structuredClone(postPorId(id));
  const datos = JSON.parse(fs.readFileSync(new URL('./equipo.json', import.meta.url), 'utf8'));
  // Muestras de voces masculinas en español (MUESTRAS_VOZ="voz1,voz2"), para elegir narrador
  for (const v of (process.env.MUESTRAS_VOZ || '').split(',').map((x) => x.trim()).filter(Boolean)) {
    try {
      execFileSync(process.env.EDGE_TTS_BIN || 'edge-tts', ['--voice', v, '--rate=+14%', '--pitch=+4Hz', '--text', p.reel.voz.gancho, '--write-media', path.join(dir, `muestra-${v}.mp3`)], { stdio: 'ignore', timeout: 90_000 });
      log(`muestra de voz: ${v}`);
    } catch (e) { log(`muestra de voz ${v} falló: ${e.message}`); }
  }
  process.env.VOZ_NEURAL = process.env.VOZ_EQUIPO || 'es-CL-CatalinaNeural';
  process.env.VOZ_RITMO = process.env.VOZ_RITMO_EQUIPO || '+12%';
  process.env.VOZ_TONO = process.env.VOZ_TONO_EQUIPO || '';
  const browser = await chromium.launch();
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'marea-equipo-'));
  try {
    const ctx = await browser.newContext({ locale: 'es-CL', userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36' });
    const esp = especial.esEspecial(p);
    if (esp) { await especial.completarDatos(browser, p, log); if (p.qr) p.qr = qr(p.qr); }
    else for (const x of p.productos) { x.foto = await fotoProducto(ctx, x.enlace); x.qr = qr(x.enlace); }
    await ctx.close();
    const es = esp ? especial.escenasReel(p) : escenas(p);
    let t = 0.3;
    const voces = [];
    for (const e of es) {
      const v = e.texto ? await audio.prepararVoz([{ t: 0, texto: e.texto }], log) : null;
      const dur = Math.max(e.minimo || 0, e.tipo === 'cierre' ? 4.5 : e.tipo === 'datos' ? 6 : 2.8, (v ? v.duracion - 0.5 : e.texto ? 4 : 0));
      if (v) for (const x of v.voces) voces.push({ ...x, t: t + 0.15 });
      Object.assign(e, { ini: t, dur });
      t += dur + 0.05;
    }
    const total = t + 0.8;
    const frames = path.join(tmp, 'f');
    fs.mkdirSync(frames);
    const page = await browser.newPage({ viewport: { width: 1080, height: 1920 } });
    await page.setContent(esp ? especial.htmlReel(p, es) : html(p, es), { waitUntil: 'load' });
    await page.waitForTimeout(400);
    const N = Math.round(total * FPS);
    for (let i = 0; i < N; i++) {
      await page.evaluate((x) => window.render(x), i / FPS);
      await page.screenshot({ path: path.join(frames, `f${String(i).padStart(5, '0')}.jpg`), type: 'jpeg', quality: 86 });
    }
    // Cuadros sueltos para revisar sin ver el video.
    for (const [k, e] of es.entries()) {
      await page.evaluate((x) => window.render(x), e.ini + Math.min(e.dur - 0.4, 2.2));
      await page.screenshot({ path: path.join(dir, `equipo-${id}-reel-${k + 1}.jpg`), type: 'jpeg', quality: 85 });
    }
    const mudo = path.join(tmp, 'mudo.mp4');
    execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-framerate', String(FPS), '-i', path.join(frames, 'f%05d.jpg'), '-c:v', 'libx264', '-preset', 'medium', '-crf', '21', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', mudo]);
    const archivo = `equipo-${id}-reel.mp4`;
    const musica = await audio.musicaDelDia(p.fecha, log);
    audio.mezclar(mudo, path.join(dir, archivo), voces, musica, log);
    const fotos = esp ? 0 : p.productos.filter((x) => x.foto).length;
    log(`Reel listo: ${archivo} (${total.toFixed(1)} s${esp ? '' : ` · fotos ${fotos}/${p.productos.length}`})`);
    const ig = esp ? especial.textoEspecial(p, musica?.tema && audio.creditoMusica(musica.tema)) : textoReel(p, musica?.tema, datos.avisoReel || datos.aviso);
    const post = { id, archivo, reel: true, fotos, guion: es.map((e) => e.texto), ig, ...(esp && { datos: es.filter((e) => e.filas).map((e) => e.filas) }) };
    fs.writeFileSync(path.join(dir, `equipo-${id}-reel.json`), JSON.stringify(post, null, 1));
    return post;
  } finally {
    await browser.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

if (process.argv[1] && process.argv[1].endsWith('equipo-reel.mjs')) {
  const id = process.argv[2];
  if (!id) { console.log('Uso: node equipo-reel.mjs <id> [carpeta]'); process.exit(1); }
  const dir = path.resolve(process.argv[3] || 'salida');
  fs.mkdirSync(dir, { recursive: true });
  generarReel(id, dir).catch((e) => { console.error('ERROR:', e); process.exit(1); });
}
