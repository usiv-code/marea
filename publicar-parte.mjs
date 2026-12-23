#!/usr/bin/env node
// Marea · publicador automático del parte de pesca diario
// Lee el parte real de marea.usiv.cl, genera la imagen y publica en Instagram (y Facebook si hay token).
//
// Uso:
//   node publicar-parte.mjs --prueba         genera imágenes y textos en ./salida sin publicar
//   node publicar-parte.mjs                  publica el parte del día (una sola vez por día)
//   node publicar-parte.mjs --forzar         publica aunque ya se haya publicado hoy
//   node publicar-parte.mjs --renovar-token  renueva el token de Instagram (60 días) y actualiza .env

import { chromium } from 'playwright';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as esp from './especies.mjs';
import * as tut from './tutoriales.mjs';
import * as audio from './audio.mjs';
import * as vinst from './video-instalar.mjs';
import * as tiktok from './tiktok.mjs';
import { bufferActivo } from './buffer.mjs';

const DIR = path.dirname(fileURLToPath(import.meta.url));
const args = new Set(process.argv.slice(2));
const PRUEBA = args.has('--prueba');

// ---------- configuración ----------
function cargarEnv() {
  const f = path.join(DIR, '.env');
  if (!fs.existsSync(f)) return;
  for (const linea of fs.readFileSync(f, 'utf8').split(/\r?\n/)) {
    const m = linea.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m && !(m[1] in process.env)) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
}
cargarEnv();
export const cfg = {
  // tolera espacios, saltos de línea, comillas o el prefijo IG_ACCESS_TOKEN= al pegar el secreto
  igToken: (process.env.IG_ACCESS_TOKEN || '').trim().replace(/^IG_ACCESS_TOKEN=/, '').replace(/^["']|["']$/g, '').replace(/\s+/g, ''),
  igUserId: process.env.IG_USER_ID || '',
  igBase: (process.env.IG_API_BASE || 'https://graph.instagram.com').replace(/\/$/, ''),
  ver: process.env.GRAPH_VERSION || 'v21.0',
  fbPageId: process.env.FB_PAGE_ID || '',
  fbToken: process.env.FB_PAGE_TOKEN || '',
  publicDir: process.env.PUBLIC_DIR || path.join(DIR, 'salida'),
  publicUrl: (process.env.PUBLIC_URL || '').replace(/\/$/, ''),
  mareaUrl: process.env.MAREA_URL || 'https://marea.usiv.cl/#hoy',
  tipDays: (process.env.TIP_DAYS || '2,4,6').split(',').map(Number),
  formato: (process.env.FORMATO || 'reel').toLowerCase(), // reel | imagen | ambos
  especieDays: (process.env.ESPECIE_DIAS || '1').split(',').map(Number),     // ficha "Especie de la semana" (lunes)
  normativaDays: (process.env.NORMATIVA_DIAS || '3').split(',').map(Number), // "Pesca responsable" (miércoles)
  tutorialDays: (process.env.TUTORIAL_DIAS || '5,0').split(',').map(Number),   // "Cómo usar Marea" (viernes y domingo)
  historias: (process.env.HISTORIAS || 'si').toLowerCase() !== 'no', // publica también el reel como historia
};
const log = (...a) => console.log(new Date().toISOString(), ...a);

// Publicación extra (botón "Run workflow" → extra): sale SOLO ese contenido, sin repetir el parte del día.
//   tip | especie | normativa | tutorial | desafio | pesca | instalar   (vacío o "no" = publicación normal)
const EXTRA = (process.env.EXTRA || '').trim().toLowerCase().replace(/^no$/, '');
const EXTRAS_TUTORIAL = { desafio: 'desafio', pesca: 'pesca-al-vuelo', instalar: 'instalar' }; // extra → tutorial fijo
if (EXTRA && !['tip', 'especie', 'normativa', 'tutorial', ...Object.keys(EXTRAS_TUTORIAL)].includes(EXTRA)) throw new Error(`EXTRA desconocido: ${EXTRA} (usa tip, especie, normativa, tutorial, desafio, pesca o instalar)`);
if (EXTRAS_TUTORIAL[EXTRA] && !process.env.TUTORIAL) process.env.TUTORIAL = EXTRAS_TUTORIAL[EXTRA];
// Lanzamientos: ese día el robot publica además ese reel, junto al parte (cuenta como el extra del día).
const LANZAMIENTOS = { '2026-12-02': 'desafio', '2026-12-08': 'pesca-al-vuelo', '2026-12-10': 'instalar' };
if (EXTRA) cfg.historias = false; // la historia del día ya salió con el parte

// ---------- resultado del día (para el aviso por correo / WhatsApp) ----------
const resultados = []; // { tipo, archivo, estado: 'publicado'|'ya estaba'|'error', id?, link?, error?, hora }
const horaChile = () => new Date().toLocaleTimeString('es-CL', { timeZone: 'America/Santiago', hour: '2-digit', minute: '2-digit', hour12: false });
{ const push = resultados.push.bind(resultados); resultados.push = (...r) => push(...r.map((x) => (x.estado === 'ya estaba' ? x : { hora: horaChile(), ...x }))); }
let resultadoPrevio = null; // resultado ya publicado hoy por una corrida anterior (para conservar horas y enlaces)
export async function enlace(id) {
  try {
    const r = await fetch(`${cfg.igBase}/${cfg.ver}/${id}?fields=permalink&access_token=${encodeURIComponent(cfg.igToken)}`).then((x) => x.json());
    return r.permalink || '';
  } catch { return ''; }
}
function guardarResultado(hoy, outDir, errorGeneral, posts = []) {
  if (PRUEBA || !outDir) return;
  const ok = !errorGeneral && resultados.length > 0 && resultados.every((r) => r.estado !== 'error');
  // Instagram/Facebook sin errores (un fallo de TikTok no convierte el día en "publicar a mano";
  // "ok" sí lo incluye para que los cron de respaldo reintenten TikTok).
  const okRedes = !errorGeneral && resultados.length > 0 && resultados.filter((r) => !/^TikTok/.test(r.tipo)).every((r) => r.estado !== 'error');
  const iconos = { publicado: '✅', 'ya estaba': '☑️', error: '❌' };
  // "ya estaba": se recupera la hora y el enlace de la corrida que sí publicó.
  for (const r of resultados) {
    if (r.estado !== 'ya estaba') continue;
    const prev = (resultadoPrevio?.resultados || []).find((x) => x.tipo === r.tipo && x.estado === 'publicado');
    if (prev) Object.assign(r, { estado: 'publicado', hora: prev.hora || r.hora, link: prev.link || r.link });
    else if (r.hora && !/^TikTok/.test(r.tipo)) r.estado = 'publicado'; // Instagram confirma que ya estaba publicado y a qué hora
  }
  const lineas = resultados.map((r) => `${iconos[r.estado]} ${r.tipo}: ${r.estado}${r.estado === 'publicado' && r.hora ? ` a las ${r.hora}` : ''}${r.link ? `\n${r.link}` : ''}${r.error ? ` (${r.error.slice(0, 140)})` : ''}`);
  // Texto para WhatsApp: siempre el parte del día (sin hashtags), listo para compartir.
  const principal = posts.find((x) => x.reel) || posts[0];
  const parte = principal ? principal.ig.split('\n').filter((l) => !/^#/.test(l.trim()) && !/link en la bio/i.test(l) && !/^🎵/.test(l.trim())).join('\n').trim() : '';
  const wsp = [
    EXTRA ? `🎣 *Marea · publicación extra (${EXTRA})*` : `🎣 *Parte de pesca de hoy · Marea*`,
    '',
    parte,
    '',
    '¿Quién va? 👇',
    'Revisa tu playa, la marea y el color del agua en 👉 marea.usiv.cl',
    '📲 Síguenos en IG y TikTok @mareausiv',
  ].join('\n').replace(/\n{3,}/g, '\n\n');
  // Estado de la publicación (para el correo, aparte del texto de WhatsApp).
  const estado = [
    ok ? '✅ Todo publicado en redes.' : '⚠️ Hubo problemas con la publicación de hoy.',
    ...lineas,
    ...(errorGeneral ? [`❌ ${errorGeneral.slice(0, 300)}`] : []),
    ...(ok ? ['📘 Facebook: la página Marea lo comparte automáticamente desde Instagram, a la misma hora.'] : []),
    ...(principal ? [`Reel/imagen de hoy: ${cfg.publicUrl}/${principal.archivo}`] : []),
  ].join('\n');
  // TikTok: el reel va a la bandeja de TikTok; el correo solo avisa (o dice por qué no llegó).
  const reel = posts.find((x) => x.reel);
  const textoTikTok = reel ? reel.ig.replace(/\(link en la bio\)/g, '(link en mi perfil)') : '';
  const tiktokOk = resultados.find((r) => /^TikTok/.test(r.tipo) && r.estado === 'publicado');
  const tiktokError = resultados.find((r) => /^TikTok/.test(r.tipo) && r.estado === 'error');
  // Video ya enviado a la bandeja de TikTok: solo falta abrirlo, pegar el texto y publicar.
  const tiktokBandeja = reel && tiktokOk && tiktokOk.modo === 'borrador' ? { texto: textoTikTok, hora: tiktokOk.hora || '' } : null;
  const tiktokManual = reel && !tiktokOk
    ? { video: `${cfg.publicUrl}/${reel.archivo}`, texto: textoTikTok, motivo: tiktokError ? tiktokError.error : '' }
    : null;
  const publicados = resultados.filter((r) => r.estado === 'publicado' && r.hora).sort((a, b) => a.hora.localeCompare(b.hora));
  const correo = {
    asunto: okRedes ? `Marea · publicado ${hoy} a las ${publicados[0]?.hora ?? ''} ✅${tiktokBandeja ? ' · TikTok en tu bandeja' : ''}` : `Marea · publicación del ${hoy} ⚠️ (publicar a mano)`,
    texto: [
      '📅 Publicado hoy:',
      ...resultados.map((r) => `${r.estado === 'publicado' ? (r.hora ?? '') + ' · ' : ''}Instagram ${r.tipo} ${r.estado === 'publicado' ? '✅' : r.estado === 'error' ? '❌ ' + (r.error || '').slice(0, 160) : '☑️'}${r.link ? ' ' + r.link : ''}`.replace('Instagram TikTok', 'TikTok')),
      ...(errorGeneral ? [`❌ ${errorGeneral.slice(0, 300)}`] : []),
      ...(okRedes ? ['📘 Facebook: la página Marea lo comparte automáticamente desde Instagram, a la misma hora.'] : []),
      ...(!okRedes ? ['', 'Qué hacer: si dice 190, el token de Meta venció (generar uno nuevo y actualizar IG_ACCESS_TOKEN en GitHub). Si dice "API access blocked", revisar alertas en developers.facebook.com → Marea USIV. Para publicar a mano usa el reel y el texto de abajo.'] : []),
      '', '———', 'Copia y pega en WhatsApp:', '', wsp,
      ...(tiktokBandeja ? ['', '———', `📱 TIKTOK: el video de hoy ya está en tu bandeja de TikTok (llegó ${tiktokBandeja.hora ? 'a las ' + tiktokBandeja.hora : 'hoy'}).`,
        'Ábrelo en la app (Bandeja de entrada → Notificaciones del sistema), pega este texto y toca Publicar:', '', tiktokBandeja.texto] : []),
      ...(tiktokManual ? ['', '———', `📱 TIKTOK: hoy el video no se publicó en TikTok${tiktokManual.motivo ? ': ' + tiktokManual.motivo.slice(0, 200) : '.'}`,
        `Video: ${tiktokManual.video}`] : []),
      ...(!okRedes && principal ? ['', '———', 'Texto del reel para publicar a mano:', '', principal.ig] : []),
    ].join('\n'),
  };
  const data = { fecha: hoy, ok, okRedes, error: errorGeneral || null, resultados, wsp, estado, caption: principal?.ig || '', tiktokManual, tiktokBandeja, correo };
  try { fs.mkdirSync(outDir, { recursive: true }); fs.writeFileSync(path.join(outDir, `resultado-${hoy}.json`), JSON.stringify(data, null, 1)); log(`Resultado guardado: resultado-${hoy}.json (${ok ? 'ok' : 'con errores'})`); }
  catch (e) { log('No pude guardar el resultado:', e.message); }
}
// Los tokens de Facebook (EAA…) solo funcionan en graph.facebook.com; los de Instagram (IG…) en graph.instagram.com.
if (cfg.igToken.startsWith('EAA')) cfg.igBase = 'https://graph.facebook.com';
else if (cfg.igToken.startsWith('IG')) cfg.igBase = 'https://graph.instagram.com';
if (cfg.igToken) log(`Token: tipo ${cfg.igToken.startsWith('EAA') ? 'Facebook (EAA)' : cfg.igToken.startsWith('IG') ? 'Instagram (IG)' : 'desconocido'}, ${cfg.igToken.length} caracteres, API ${cfg.igBase}`);

// ---------- 1. leer el parte desde marea.usiv.cl ----------
// ---------- playa del día ----------
// El parte rota por las playas de Marea (las del sitemap de marea.usiv.cl), saltando por la costa para que
// dos días seguidos no salga la misma zona. PLAYA=<id> fija una; PLAYA=no deja la playa por defecto de la app.
const SLUG_A_ID = { renaca: 'reñaca' }; // ids antiguos con ñ (la página usa el slug sin ñ)
const mcd = (a, b) => (b ? mcd(b, a % b) : a);
export function playaDelDia(ids, hoy) {
  if (!ids.length) return null;
  const n = ids.length;
  let paso = 7;
  while (mcd(paso, n) !== 1) paso++;
  const dia = Math.floor(Date.parse(hoy) / 864e5);
  return ids[(((dia * paso) % n) + n) % n];
}
async function urlDelParte(hoy) {
  const fija = (process.env.PLAYA || '').trim();
  if (fija.toLowerCase() === 'no') return cfg.mareaUrl;
  let id = fija;
  if (!id) {
    try {
      const xml = await fetch(new URL('/sitemap.xml', cfg.mareaUrl)).then((r) => (r.ok ? r.text() : ''));
      const ids = [...xml.matchAll(/\/lugares\/([a-z0-9-]+)</g)].map((m) => SLUG_A_ID[m[1]] ?? m[1]);
      id = playaDelDia(ids, hoy);
    } catch (e) { log('AVISO: no pude leer la lista de playas, uso la de siempre:', e.message); }
  }
  if (!id) return cfg.mareaUrl;
  const u = new URL(cfg.mareaUrl);
  u.searchParams.set('spot', id);
  log('Playa del día:', id);
  return u.toString();
}

async function leerParte(browser, hoy) {
  const page = await browser.newPage({ viewport: { width: 430, height: 932 }, locale: 'es-CL', timezoneId: 'America/Santiago' });
  await page.goto(await urlDelParte(hoy), { waitUntil: 'networkidle', timeout: 60000 });
  const omitir = page.getByRole('button', { name: /omitir/i });
  if (await omitir.count()) await omitir.first().click().catch(() => {});
  await page.getByText('MEJOR MOMENTO', { exact: false }).first().waitFor({ timeout: 45000 });
  await page.waitForTimeout(1500);
  const texto = await page.evaluate(() => (document.querySelector('main') || document.body).innerText);
  await page.close();
  return parsearParte(texto);
}

const soloEmoji = (s) => s.length <= 4 && !/[\p{L}\p{N}]/u.test(s);

export function parsearParte(texto) {
  const L = texto.split('\n').map((s) => s.trim()).filter(Boolean);
  const idx = (re, desde = 0) => L.findIndex((s, i) => i >= desde && re.test(s));
  const p = { fecha: '', playa: '', indice: '', etiqueta: '', horario: '', chips: [], aviso: null, oleaje: null, agua: null, luna: null, viento: null, tips: [], colores: [] };

  const iF = idx(/^(lunes|martes|miércoles|miercoles|jueves|viernes|sábado|sabado|domingo),/i);
  if (iF >= 0) p.fecha = L[iF].replace(',', '').toLowerCase().replace(/^./, (c) => c.toUpperCase());
  const iP = idx(/·/);
  if (iP >= 0) p.playa = L[iP].replace(/[›>]/g, '').replace(/^[^\p{L}]+/u, '').trim();

  const iMM = idx(/^MEJOR MOMENTO$/i);
  if (iMM < 0) throw new Error('No encontré "MEJOR MOMENTO" en la página: ¿cambió el diseño de marea.usiv.cl?');
  p.indice = (L[iMM - 2] || '').match(/^\d{1,3}$/) ? L[iMM - 2] : '';
  p.etiqueta = L[iMM - 1] || '';
  p.horario = L[iMM + 1] || '';
  for (let i = iMM + 2; i < L.length && i < iMM + 8; i++) {
    if (/armar|personas|👥/i.test(L[i])) break;
    p.chips.push(L[i]);
  }
  const iAv = idx(/^precauci[oó]n|^alerta|^atenci[oó]n/i);
  if (iAv >= 0 && iAv < iMM) p.aviso = { titulo: L[iAv], detalle: L[iAv + 1] || '' };

  // Los datos se buscan en la tarjeta "Condiciones" (el desglose del índice también tiene una fila "Viento").
  const iCond = idx(/^condiciones/i, iMM);
  const dato = (nombre) => {
    const i = idx(new RegExp('^' + nombre + '$', 'i'), iCond >= 0 ? iCond : iMM);
    return i >= 0 ? { valor: L[i + 1] || '', sub: L[i + 2] || '' } : null;
  };
  p.oleaje = dato('Oleaje');
  p.agua = dato('Agua');
  p.luna = dato('Luna');
  p.viento = dato('Viento');

  // Consejos de "Color del agua y señuelos"
  const iC = idx(/COLOR DEL AGUA/i);
  const iS = idx(/COLORES DE SEÑUELO/i);
  if (iC >= 0) {
    const fin = iS > iC ? iS : Math.min(L.length, iC + 30);
    for (let i = iC + 1; i < fin - 1; i++) {
      if (soloEmoji(L[i]) && !soloEmoji(L[i + 1]) && L[i + 2] && L[i + 2].length > 40) {
        p.tips.push({ emoji: L[i], titulo: L[i + 1], texto: L[i + 2] });
      }
    }
  }
  if (iS >= 0) {
    for (let i = iS + 1; i < L.length && p.colores.length < 6; i++) {
      if (/por qu[eé]|gu[ií]a|^✅/i.test(L[i])) break;
      p.colores.push(L[i]);
    }
  }
  return p;
}

// ---------- 2. generar imágenes ----------
export const PEZ = (s) => `<svg width="${s}" height="${s}" viewBox="0 0 100 100"><path d="M30 38 Q45 22 66 38 Q45 54 30 38Z" fill="#fff"/><path d="M30 38 L18 29 L18 47Z" fill="#fff"/><circle cx="58" cy="35" r="2.6" fill="#0b5fd6"/><path d="M14 62 Q27 52 40 60 T66 60 T88 56" stroke="#bfe6ff" stroke-width="6" fill="none" stroke-linecap="round"/></svg>`;
const esc = (s = '') => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

function lienzo(inner) {
  return `<!doctype html><html><head><meta charset="utf-8"><style>
  html,body{margin:0;width:1080px;height:1080px;overflow:hidden}
  body{background:linear-gradient(180deg,#2fb4ff,#1a7ff0 50%,#0a4fb8);font-family:-apple-system,"Segoe UI",Roboto,"Noto Sans",Helvetica,Arial,sans-serif;color:#fff}
  .box{position:relative;width:1080px;height:1080px;box-sizing:border-box;padding:64px 72px}
  .card{background:rgba(255,255,255,.15);border-radius:32px}
  .chip{display:inline-block;background:rgba(255,255,255,.2);border-radius:99px;padding:10px 24px;font-size:30px;font-weight:600;margin:0 10px 10px 0}
  .foot{position:absolute;left:72px;right:72px;bottom:48px;display:flex;justify-content:space-between;font-size:32px;font-weight:700}
  </style></head><body><div class="box">${inner}</div></body></html>`;
}

export function htmlParte(p) {
  const stat = (e, t, d) => d ? `<div class="card" style="padding:22px 26px"><div style="font-size:26px;opacity:.9">${e} ${t}</div><div style="font-size:44px;font-weight:800">${esc(d.valor)}</div><div style="font-size:24px;opacity:.85">${esc(d.sub)}</div></div>` : '';
  return lienzo(`
  <div style="display:flex;justify-content:space-between;align-items:center"><div style="display:flex;align-items:center;gap:14px">${PEZ(80)}<span style="font-size:44px;font-weight:800">Parte de pesca</span></div><span style="font-size:32px;font-weight:600;opacity:.9">${esc(p.fecha)}</span></div>
  <div style="font-size:56px;font-weight:800;margin-top:14px">🏖️ ${esc(p.playa)}</div>
  <div class="card" style="display:flex;align-items:center;gap:40px;margin-top:26px;padding:30px 36px">
    <div style="width:220px;height:220px;flex:none;border-radius:50%;border:16px solid #fff;box-sizing:border-box;display:flex;flex-direction:column;align-items:center;justify-content:center"><div style="font-size:80px;font-weight:800;line-height:1">${esc(p.indice)}</div><div style="font-size:26px">${esc(p.etiqueta)}</div></div>
    <div><div style="font-size:28px;opacity:.9;letter-spacing:2px">MEJOR MOMENTO</div><div style="font-size:76px;font-weight:800">${esc(p.horario)}</div><div style="margin-top:10px">${p.chips.slice(0, 2).map((c) => `<span class="chip">${esc(c)}</span>`).join('')}</div></div>
  </div>
  <div style="display:grid;grid-template-columns:1fr 1fr 1fr;gap:18px;margin-top:22px">${stat('🌊', 'Oleaje', p.oleaje)}${stat('🌡️', 'Agua', p.agua)}${p.viento ? stat('💨', 'Viento', p.viento) : stat('🌙', 'Luna', p.luna)}</div>
  ${p.aviso ? `<div style="margin-top:22px;background:#ffd76a;color:#5a3d00;border-radius:24px;padding:18px 26px;font-size:30px;font-weight:700">⚠️ ${esc(p.aviso.titulo)}. ${esc(p.aviso.detalle)}</div>` : ''}
  <div class="foot"><span>Parte completo y otras playas 👉</span><span>marea.usiv.cl</span></div>`);
}

const COLORES_CSS = { negro: '#111', 'azul marino': '#14215e', 'morado oscuro': '#3d1a5e', blanco: '#fff', plateado: 'linear-gradient(135deg,#ddd,#888)', verde: '#2e7d32', rosado: '#ff6fae', natural: '#c9a46b', transparente: 'rgba(255,255,255,.35)' };
function cssColor(nombre) {
  const n = nombre.toLowerCase();
  for (const [k, v] of Object.entries(COLORES_CSS)) if (n.includes(k)) return v;
  if (/rojo|naranja/.test(n)) return 'linear-gradient(135deg,#e53935,#ff9800)';
  if (/amarillo|chartreuse/.test(n)) return '#c6ff00';
  return 'rgba(255,255,255,.5)';
}

export function htmlTip(p, tip) {
  const muestras = p.colores.slice(0, 5).map((c) => `<div style="display:flex;flex-direction:column;align-items:center;gap:10px;width:170px"><div style="width:96px;height:96px;border-radius:50%;background:${cssColor(c)};border:6px solid #fff"></div><div style="font-size:24px;text-align:center;line-height:1.15">${esc(c)}</div></div>`).join('');
  return lienzo(`
  <div style="display:flex;align-items:center;gap:14px">${PEZ(80)}<span style="font-size:44px;font-weight:800">Tip de pescador</span></div>
  <div style="font-size:66px;font-weight:800;line-height:1.08;margin-top:22px">${esc(tip.emoji)} ${esc(tip.titulo)}</div>
  <div class="card" style="font-size:36px;line-height:1.35;margin-top:28px;padding:28px 32px">${esc(tip.texto)}</div>
  ${muestras ? `<div style="font-size:34px;font-weight:800;margin-top:34px">🎣 Colores de señuelo sugeridos hoy</div><div style="display:flex;justify-content:space-between;margin-top:18px">${muestras}</div>` : ''}
  <div class="foot"><span>Consejo de pescador local</span><span>marea.usiv.cl</span></div>`);
}

async function renderizar(browser, html, archivo, alto = 1080) {
  const page = await browser.newPage({ viewport: { width: 1080, height: alto }, deviceScaleFactor: 1 });
  await page.setContent(html, { waitUntil: 'load' });
  await page.waitForTimeout(300);
  await page.screenshot({ path: archivo, type: 'jpeg', quality: 92 });
  await page.close();
}

// ---------- 2b. reel vertical animado (1080x1920, 12 s, 30 fps) ----------
// Todo se dibuja en HTML y se graba cuadro a cuadro: gratis, sin marcas de agua y 100% automático.
const REEL_SEG = 12, REEL_FPS = 30;

export function htmlReel(p) {
  const datos = JSON.stringify({
    playa: p.playa, fecha: p.fecha, indice: Number(p.indice) || 0, etiqueta: p.etiqueta, horario: p.horario,
    chips: p.chips.slice(0, 3), aviso: p.aviso, oleaje: p.oleaje, agua: p.agua, luna: p.luna, viento: p.viento,
  });
  return `<!doctype html><html><head><meta charset="utf-8"><style>
  html,body{margin:0;width:1080px;height:1920px;overflow:hidden;background:#0a4fb8}
  body{font-family:-apple-system,"Segoe UI",Roboto,"Noto Sans",Helvetica,Arial,sans-serif;color:#fff}
  #bg{position:absolute;inset:0;background:linear-gradient(180deg,#2fb4ff,#1a7ff0 45%,#0a3f9a)}
  svg.olas{position:absolute;left:0;width:2160px}
  .esc{position:absolute;left:80px;right:80px;top:300px;opacity:0}
  .card{background:rgba(255,255,255,.15);border-radius:40px;padding:34px 40px}
  .chip{display:inline-block;background:rgba(255,255,255,.22);border-radius:99px;padding:14px 30px;font-size:40px;font-weight:700;margin:0 14px 16px 0}
  #marca{position:absolute;top:150px;left:80px;right:80px;display:flex;align-items:center;gap:16px;font-size:44px;font-weight:800}
  #cta{position:absolute;left:80px;right:80px;bottom:330px;text-align:center;opacity:0}
  </style></head><body>
  <div id="bg"></div>
  <svg class="olas" id="o1" style="top:1450px;opacity:.25" height="200" viewBox="0 0 2160 200"><path d="${olaPath()}" stroke="#fff" stroke-width="12" fill="none"/></svg>
  <svg class="olas" id="o2" style="top:1560px;opacity:.15" height="200" viewBox="0 0 2160 200"><path d="${olaPath()}" stroke="#fff" stroke-width="10" fill="none"/></svg>
  <div id="marca">${PEZ(90)}<span>Marea</span><span id="fecha" style="margin-left:auto;font-size:34px;font-weight:600;opacity:.9"></span></div>

  <div class="esc" id="e1" style="top:560px;text-align:center">
    <div style="font-size:120px;font-weight:900;line-height:1.02">¿Sale pesca hoy? 🎣</div>
    <div id="playa1" style="font-size:58px;font-weight:700;margin-top:40px;opacity:.95"></div>
  </div>

  <div class="esc" id="e2" style="top:470px;text-align:center">
    <div style="font-size:46px;letter-spacing:3px;opacity:.9">ÍNDICE DE PESCA</div>
    <svg width="560" height="560" viewBox="0 0 200 200" style="margin-top:30px">
      <circle cx="100" cy="100" r="84" stroke="rgba(255,255,255,.25)" stroke-width="16" fill="none"/>
      <circle id="aro" cx="100" cy="100" r="84" stroke="#fff" stroke-width="16" fill="none" stroke-linecap="round" transform="rotate(-90 100 100)" stroke-dasharray="527.8" stroke-dashoffset="527.8"/>
      <text id="num" x="100" y="112" text-anchor="middle" font-size="64" font-weight="800" fill="#fff">0</text>
    </svg>
    <div id="etq" style="font-size:72px;font-weight:800;margin-top:20px"></div>
  </div>

  <div class="esc" id="e3" style="top:520px">
    <div style="font-size:46px;letter-spacing:3px;opacity:.9">MEJOR MOMENTO</div>
    <div id="hor" style="font-size:128px;white-space:nowrap;font-weight:900;line-height:1.05;margin:16px 0 34px"></div>
    <div id="chips"></div>
  </div>

  <div class="esc" id="e4" style="top:420px">
    <div id="stats" style="display:grid;gap:26px"></div>
    <div id="aviso" style="margin-top:30px;background:#ffd76a;color:#5a3d00;border-radius:32px;padding:28px 36px;font-size:40px;font-weight:800;display:none"></div>
  </div>

  <div id="cta"><div style="font-size:52px;font-weight:700">Revisa tu playa en</div><div style="font-size:84px;font-weight:900;margin-top:8px">marea.usiv.cl</div></div>

  <script>
  const D = ${datos};
  const $ = (id) => document.getElementById(id);
  const ease = (x) => 1 - Math.pow(1 - Math.min(Math.max(x, 0), 1), 3);
  const esc = (s) => String(s ?? '').replace(/[&<>]/g, (c) => ({'&':'&amp;','<':'&lt;','>':'&gt;'}[c]));
  $('fecha').textContent = D.fecha;
  $('playa1').textContent = '📍 ' + D.playa;
  $('etq').textContent = D.etiqueta;
  $('hor').textContent = D.horario;
  $('chips').innerHTML = D.chips.map((c, i) => '<span class="chip" id="c' + i + '">' + esc(c) + '</span>').join('');
  const st = [['🌊','Oleaje',D.oleaje],['🌡️','Agua',D.agua],D.viento ? ['💨','Viento',D.viento] : ['🌙','Luna',D.luna]].filter((x) => x[2]);
  $('stats').innerHTML = st.map((s, i) => '<div class="card" id="s' + i + '" style="display:flex;align-items:center;gap:30px"><div style="font-size:70px">' + s[0] + '</div><div><div style="font-size:36px;opacity:.9">' + s[1] + '</div><div style="font-size:64px;font-weight:800">' + esc(s[2].valor) + '</div><div style="font-size:32px;opacity:.85">' + esc(s[2].sub) + '</div></div></div>').join('');
  if (D.aviso) { $('aviso').style.display = 'block'; $('aviso').textContent = '⚠️ ' + D.aviso.titulo + '. ' + D.aviso.detalle; }

  // ventana [ini, fin] con entrada/salida suaves
  function escena(el, t, ini, fin) {
    const a = ease((t - ini) / 0.5), b = t > fin - 0.4 ? ease((t - (fin - 0.4)) / 0.4) : 0;
    const v = t < ini || t > fin ? 0 : a * (1 - b);
    el.style.opacity = v; el.style.transform = 'translateY(' + ((1 - a) * 80 - b * 60) + 'px)';
    return v;
  }
  window.render = (t) => {
    $('o1').style.transform = 'translateX(' + (-(t * 90) % 1080) + 'px)';
    $('o2').style.transform = 'translateX(' + (-(t * 55 + 300) % 1080) + 'px)';
    escena($('e1'), t, 0, 2.6);
    escena($('e2'), t, 2.6, 6.0);
    const k = ease((t - 2.9) / 1.6);
    $('num').textContent = Math.round(D.indice * k);
    $('aro').setAttribute('stroke-dashoffset', 527.8 * (1 - (D.indice / 100) * k));
    escena($('e3'), t, 6.0, 9.0);
    D.chips.forEach((_, i) => { const c = $('c' + i); const q = ease((t - 6.6 - i * 0.25) / 0.35); c.style.opacity = q; c.style.display = 'inline-block'; c.style.transform = 'scale(' + (0.6 + 0.4 * q) + ')'; });
    escena($('e4'), t, 9.0, 12.1);
    st.forEach((_, i) => { const c = $('s' + i); const q = ease((t - 9.2 - i * 0.25) / 0.4); c.style.opacity = q; c.style.transform = 'translateX(' + (1 - q) * 120 + 'px)'; });
    const cta = ease((t - 9.6) / 0.6); $('cta').style.opacity = cta; $('cta').style.transform = 'scale(' + (0.9 + 0.1 * cta) + ')';
  };
  window.render(0);
  </script></body></html>`;
}
function olaPath() {
  let d = 'M0 100';
  for (let x = 0; x <= 2160; x += 180) d += ` Q${x + 90} ${x / 180 % 2 ? 160 : 40} ${x + 180} 100`;
  return d;
}

export async function crearReel(browser, p, archivo, segundos = REEL_SEG) {
  const { execFileSync } = await import('node:child_process');
  const tmp = fs.mkdtempSync(path.join(DIR, '.frames-'));
  const page = await browser.newPage({ viewport: { width: 1080, height: 1920 }, deviceScaleFactor: 1 });
  try {
    await page.setContent(htmlReel(p), { waitUntil: 'load' });
    await page.waitForTimeout(300);
    // La animación está diseñada para REEL_SEG; si la narración dura más, se estira entera.
    const total = Math.round(segundos * REEL_FPS);
    const escala = REEL_SEG / segundos;
    for (let i = 0; i < total; i++) {
      await page.evaluate((t) => window.render(t), (i / REEL_FPS) * escala);
      await page.screenshot({ path: path.join(tmp, `f${String(i).padStart(4, '0')}.jpg`), type: 'jpeg', quality: 88 });
    }
    // H.264 + pista de audio silenciosa (Instagram/TikTok aceptan mejor videos con audio)
    execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-framerate', String(REEL_FPS), '-i', path.join(tmp, 'f%04d.jpg'),
      '-f', 'lavfi', '-i', 'anullsrc=channel_layout=stereo:sample_rate=44100',
      '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-pix_fmt', 'yuv420p', '-r', String(REEL_FPS),
      '-c:a', 'aac', '-b:a', '128k', '-shortest', '-movflags', '+faststart', archivo]);
  } finally {
    await page.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

// ---------- 3. textos ----------
function emojiIndice(n) { n = Number(n); return n >= 80 ? '🔥' : n >= 60 ? '👍' : n >= 40 ? '🙂' : '😐'; }
export function textoParte(p, conLink) {
  const lugar = p.playa.split('·')[0].trim();
  const chips = p.chips.length ? `, con ${p.chips.slice(0, 2).join(' y ').toLowerCase()}` : '';
  const aviso = p.aviso ? ` ⚠️ ${p.aviso.titulo}: ${p.aviso.detalle}` : '';
  const link = conLink ? 'https://marea.usiv.cl' : 'marea.usiv.cl (link en la bio)';
  const tagLugar = lugar.toLowerCase().normalize('NFD').replace(/[^a-z]/g, '');
  return `🏖️ Parte de hoy en ${lugar}: ${p.indice}/100 ${emojiIndice(p.indice)} (${p.etiqueta.toLowerCase()}). La mejor ventana es de ${p.horario.replace('–', ' a ')}${chips}.${aviso}\n\n¿Quién va? 👇 Revisa tu playa en ${link}\n\n#pesca #pescachile #${tagLugar} #partedepesca #pescadeorilla`;
}
export function textoTip(tip, conLink) {
  const link = conLink ? 'https://marea.usiv.cl' : 'marea.usiv.cl (link en la bio)';
  return `${tip.emoji} ${tip.titulo}\n\n${tip.texto}\n\nGuárdalo para tu próxima salida 🎣 Más consejos según el mar de hoy en ${link}\n\n#tipsdepesca #pescachile #pesca #señuelos #surfcasting`;
}

// ---------- 4. publicar ----------
export async function graph(url, params) {
  const res = await fetch(url, { method: 'POST', body: new URLSearchParams(params) });
  const json = await res.json().catch(() => ({}));
  if (!res.ok || json.error) throw new Error(`${url.replace(/access_token=[^&]+/, '')} → ${JSON.stringify(json.error || json)}`);
  return json;
}
async function publicarInstagram(imagenUrl, caption) {
  const base = `${cfg.igBase}/${cfg.ver}/${cfg.igUserId}`;
  const { id } = await graph(`${base}/media`, { image_url: imagenUrl, caption, access_token: cfg.igToken });
  for (let i = 0; i < 20; i++) {
    const r = await fetch(`${cfg.igBase}/${cfg.ver}/${id}?fields=status_code&access_token=${encodeURIComponent(cfg.igToken)}`).then((r) => r.json());
    if (r.status_code === 'FINISHED') break;
    if (r.status_code === 'ERROR') throw new Error('Instagram no pudo procesar la imagen: ' + JSON.stringify(r));
    await new Promise((s) => setTimeout(s, 3000));
  }
  const pub = await graph(`${base}/media_publish`, { creation_id: id, access_token: cfg.igToken });
  return pub.id;
}
async function publicarReelInstagram(videoUrl, caption) {
  const base = `${cfg.igBase}/${cfg.ver}/${cfg.igUserId}`;
  const { id } = await graph(`${base}/media`, { media_type: 'REELS', video_url: videoUrl, caption, share_to_feed: 'true', thumb_offset: process.env.PORTADA_MS || '4500', access_token: cfg.igToken });
  for (let i = 0; i < 60; i++) { // los videos tardan más en procesarse (hasta ~5 min)
    const r = await fetch(`${cfg.igBase}/${cfg.ver}/${id}?fields=status_code&access_token=${encodeURIComponent(cfg.igToken)}`).then((r) => r.json());
    if (r.status_code === 'FINISHED') break;
    if (r.status_code === 'ERROR') throw new Error('Instagram no pudo procesar el reel: ' + JSON.stringify(r));
    await new Promise((s) => setTimeout(s, 5000));
  }
  const pub = await graph(`${base}/media_publish`, { creation_id: id, access_token: cfg.igToken });
  return pub.id;
}
async function publicarHistoriaInstagram(url) {
  const base = `${cfg.igBase}/${cfg.ver}/${cfg.igUserId}`;
  const esVideo = /\.(mp4|mov)(\?|$)/i.test(url);
  const { id } = await graph(`${base}/media`, { media_type: 'STORIES', [esVideo ? 'video_url' : 'image_url']: url, access_token: cfg.igToken });
  for (let i = 0; i < 60; i++) {
    const r = await fetch(`${cfg.igBase}/${cfg.ver}/${id}?fields=status_code&access_token=${encodeURIComponent(cfg.igToken)}`).then((r) => r.json());
    if (r.status_code === 'FINISHED') break;
    if (r.status_code === 'ERROR') throw new Error('Instagram no pudo procesar la historia: ' + JSON.stringify(r));
    await new Promise((s) => setTimeout(s, 5000));
  }
  return (await graph(`${base}/media_publish`, { creation_id: id, access_token: cfg.igToken })).id;
}
async function publicarVideoFacebook(videoUrl, mensaje) {
  const r = await graph(`https://graph-video.facebook.com/${cfg.ver}/${cfg.fbPageId}/videos`, { file_url: videoUrl, description: mensaje, access_token: cfg.fbToken });
  return r.id;
}
async function publicarFacebook(imagenUrl, mensaje) {
  const r = await graph(`https://graph.facebook.com/${cfg.ver}/${cfg.fbPageId}/photos`, { url: imagenUrl, message: mensaje, access_token: cfg.fbToken });
  return r.post_id || r.id;
}

// Vencimiento del token (se registra en cada corrida para avisar a tiempo).
async function venceToken() {
  if (!cfg.igToken.startsWith('EAA')) return null;
  const t = encodeURIComponent(cfg.igToken);
  const j = await fetch(`https://graph.facebook.com/${cfg.ver}/debug_token?input_token=${t}&access_token=${t}`).then((r) => r.json()).catch(() => ({}));
  const d = j.data || {};
  if (!('expires_at' in d)) return null;
  const dias = d.expires_at === 0 ? Infinity : Math.floor((d.expires_at * 1000 - Date.now()) / 86400000);
  log(`Token: ${dias === Infinity ? 'no caduca' : `vence en ${dias} días`}${d.is_valid === false ? ' (NO VÁLIDO)' : ''}`);
  return dias;
}

// Renueva el token por otro de 60 días.
// - Token de Instagram (IG…): refresh_access_token.
// - Token de Facebook (EAA…): fb_exchange_token, necesita APP_SECRET (y APP_ID).
// En GitHub Actions el token nuevo se deja en $TOKEN_NUEVO_ARCHIVO para que el flujo actualice el secreto; si no, en .env.
async function renovarToken() {
  if (!cfg.igToken) throw new Error('Falta IG_ACCESS_TOKEN');
  let r;
  if (cfg.igToken.startsWith('EAA')) {
    await venceToken();
    const appId = process.env.APP_ID || '2860680451017932';
    const secret = process.env.APP_SECRET;
    if (!secret) throw new Error('Falta APP_SECRET para renovar un token de Facebook');
    r = await fetch(`https://graph.facebook.com/${cfg.ver}/oauth/access_token?grant_type=fb_exchange_token&client_id=${appId}&client_secret=${encodeURIComponent(secret)}&fb_exchange_token=${encodeURIComponent(cfg.igToken)}`).then((x) => x.json());
  } else {
    r = await fetch(`https://graph.instagram.com/refresh_access_token?grant_type=ig_refresh_token&access_token=${encodeURIComponent(cfg.igToken)}`).then((x) => x.json());
  }
  if (!r.access_token) throw new Error('No se pudo renovar el token: ' + JSON.stringify(r.error || r));
  if (process.env.GITHUB_ACTIONS) console.log(`::add-mask::${r.access_token}`);
  if (process.env.TOKEN_NUEVO_ARCHIVO) {
    fs.writeFileSync(process.env.TOKEN_NUEVO_ARCHIVO, r.access_token, { mode: 0o600 });
  } else {
    const f = path.join(DIR, '.env');
    const env = fs.readFileSync(f, 'utf8').replace(/^IG_ACCESS_TOKEN=.*$/m, `IG_ACCESS_TOKEN=${r.access_token}`);
    fs.writeFileSync(f, env, { mode: 0o600 });
  }
  log(`Token renovado.${r.expires_in ? ` Vence en ${Math.round(r.expires_in / 86400)} días.` : ''}`);
}

// ---------- control de duplicados ----------
// Antes de publicar se pregunta a Instagram qué hay publicado hoy. Así, aunque el programa esté
// instalado en varios lugares (servidor + GitHub Actions), cada contenido sale UNA sola vez.
const horaDe = (iso) => new Date(iso).toLocaleTimeString('es-CL', { timeZone: 'America/Santiago', hour: '2-digit', minute: '2-digit', hour12: false });
const fechaChile = (iso) => new Date(iso).toLocaleDateString('sv-SE', { timeZone: 'America/Santiago' });
// Huella del tipo de contenido, no del dato del día: "🏖️ Parte de hoy en Playa Ritoque" (sin el índice ni las condiciones,
// que cambian si se vuelve a leer el parte). Así un relanzamiento el mismo día no duplica el reel.
// Los tutoriales comparten el inicio "📲 Cómo usar Marea:", así que en ellos la huella incluye el título.
export const huella = (txt = '') => {
  const t = txt.replace(/\s+/g, ' ').trim();
  const base = /^📲 Cómo usar Marea:/.test(t) ? txt.split('\n')[0].trim() : t.split(':')[0];
  return base.replace(/[0-9]/g, '').slice(0, 45);
};
async function publicadoHoyEnInstagram(hoy) {
  const base = `${cfg.igBase}/${cfg.ver}/${cfg.igUserId}`;
  const tok = encodeURIComponent(cfg.igToken);
  const feed = await fetch(`${base}/media?fields=caption,timestamp,permalink&limit=25&access_token=${tok}`).then((r) => r.json());
  if (feed.error) throw new Error('No pude revisar lo ya publicado en Instagram: ' + JSON.stringify(feed.error));
  const deHoy = (feed.data || []).filter((m) => fechaChile(m.timestamp) === hoy);
  const captions = deHoy.map((m) => huella(m.caption));
  // Hora real y enlace de lo ya publicado (para el correo, aunque lo haya publicado otra corrida).
  const info = new Map(deHoy.map((m) => [huella(m.caption), { hora: horaDe(m.timestamp), link: m.permalink }]));
  let historiaHoy = false;
  let horaHistoria = null;
  const st = await fetch(`${base}/stories?fields=timestamp&access_token=${tok}`).then((r) => r.json()).catch(() => ({}));
  if (st && st.data) {
    const h = st.data.filter((m) => fechaChile(m.timestamp) === hoy);
    historiaHoy = h.length > 0;
    if (historiaHoy) horaHistoria = horaDe(h[h.length - 1].timestamp);
  }
  return { captions, historiaHoy, info, horaHistoria };
}

// ---------- principal ----------
// Fases: --generar (solo crea los archivos), --publicar (solo publica lo generado). Sin fase: hace ambas.
async function generar(hoy, dia, outDir) {
  const browser = await chromium.launch(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {});
  try {
    const p = await leerParte(browser, hoy);
    log('Parte leído:', JSON.stringify(p));
    if (!p.indice || !p.horario) throw new Error('El parte vino incompleto; no publico para no mostrar datos erróneos.');
    const posts = [];
    if (EXTRA) {
      log(`Publicación extra: ${EXTRA} (no repite el parte del día)`);
      cfg.tipDays = EXTRA === 'tip' ? [dia] : [];
      cfg.especieDays = EXTRA === 'especie' ? [dia] : [];
      cfg.normativaDays = EXTRA === 'normativa' ? [dia] : [];
      cfg.tutorialDays = EXTRA === 'tutorial' || EXTRAS_TUTORIAL[EXTRA] ? [dia] : [];
    }
    if (!EXTRA && LANZAMIENTOS[hoy] && !process.env.TUTORIAL) {
      log(`Lanzamiento de hoy: va también el reel "${LANZAMIENTOS[hoy]}"`);
      process.env.TUTORIAL = LANZAMIENTOS[hoy];
      cfg.tutorialDays = [dia];
    }
    if (!EXTRA && (cfg.formato === 'imagen' || cfg.formato === 'ambos')) {
      const f = `parte-${hoy}.jpg`;
      await renderizar(browser, htmlParte(p), path.join(outDir, f));
      posts.push({ archivo: f, ig: textoParte(p, false), fb: textoParte(p, true) });
    }
    if (!EXTRA && (cfg.formato === 'reel' || cfg.formato === 'ambos')) {
      const f = `reel-${hoy}.mp4`;
      log('Generando reel…');
      const guion = audio.guionParte(p);
      const voz = await audio.prepararVoz(guion, log).catch(() => null);
      await crearReel(browser, p, path.join(outDir, f), Math.max(REEL_SEG, voz?.duracion ?? 0));
      const tema = await audio.ponerAudio(path.join(outDir, f), guion, hoy, log, voz).catch((e) => { log('AVISO: reel sin audio:', e.message); return null; });
      posts.push({ archivo: f, reel: true, ig: audio.conCredito(textoParte(p, false), tema), fb: audio.conCredito(textoParte(p, true), tema) });
    }
    if (cfg.tipDays.includes(dia) && !p.tips.length) {
      // La página solo muestra tips con alertas del agua: si hoy no hay, se usan los tips validados de la app.
      try {
        const lista = await fetch(new URL('/tips.json', cfg.mareaUrl)).then((r) => (r.ok ? r.json() : []));
        const dia0 = Math.floor(Date.parse(hoy) / 864e5);
        if (lista.length) p.tips = [lista[dia0 % lista.length]];
      } catch (e) { log('AVISO: no pude leer tips.json:', e.message); }
    }
    if (cfg.tipDays.includes(dia) && p.tips.length) {
      const tip = p.tips.length === 1 ? p.tips[0] : p.tips[Number(hoy.slice(-2)) % p.tips.length];
      const f = `tip-${hoy}.jpg`;
      await renderizar(browser, htmlTip(p, tip), path.join(outDir, f));
      const post = await comoReel({ archivo: f, ig: textoTip(tip, false), fb: textoTip(tip, true) }, outDir, hoy,
        [{ t: 0.3, texto: `Tip de pescador: ${tip.titulo}.` }, { t: 3.2, texto: tip.texto }, { t: 11, texto: 'Más tips en marea punto usiv punto ce ele.' }]);
      posts.push(post);
    }
    try { posts.push(...await contenidoEspecies(browser, hoy, dia, outDir)); }
    catch (e) { log('AVISO: no pude generar contenido de especies (el parte sí sale):', e.message); }
    if (cfg.tutorialDays.includes(dia) || args.has('--tutorial')) {
      try { posts.push(...await contenidoTutorial(browser, hoy, dia, outDir)); }
      catch (e) { log('AVISO: no pude generar el tutorial (el parte sí sale):', e.message); }
    }

    // Cuidado de la cuenta: Instagram restringe cuentas nuevas con mucha actividad automática.
    // Por día: el parte (reel + historia) y como máximo MAX_EXTRAS publicaciones más, por prioridad.
    if (!EXTRA) {
      const max = Number(process.env.MAX_EXTRAS ?? 1);
      const prioridad = ['aviso-', 'tutorial-', 'tip-', 'especie-', 'normativa-'];
      const rango = (x) => { const i = prioridad.findIndex((pre) => x.archivo.startsWith(pre)); return i < 0 ? 99 : i; };
      const [principal, ...resto] = posts;
      const elegidos = resto.sort((a, b) => rango(a) - rango(b)).slice(0, max);
      if (resto.length > elegidos.length) log(`Límite diario: publico ${elegidos.length} extra(s); quedan para otro día: ${resto.filter((x) => !elegidos.includes(x)).map((x) => x.archivo).join(', ')}`);
      posts.splice(0, posts.length, ...(principal ? [principal] : []), ...elegidos);
    }
    if (EXTRA && !posts.length) throw new Error(`No hubo contenido "${EXTRA}" para hoy (por ejemplo, ninguna especie en temporada o sin normativa). Prueba con otro.`);
    for (const post of posts) {
      fs.writeFileSync(path.join(outDir, post.archivo.replace(/\.(jpg|mp4)$/, '.txt')), `INSTAGRAM / TIKTOK:\n${post.ig}\n\nFACEBOOK:\n${post.fb}\n`);
      log(`Generado ${post.archivo} en ${outDir}`);
    }
    fs.writeFileSync(path.join(outDir, `posts-${hoy}.json`), JSON.stringify(posts, null, 1));
    return posts;
  } finally {
    await browser.close();
  }
}

// Especie de la semana, pesca responsable y avisos de apertura de temporada (datos reales de marea.usiv.cl)
// "Cómo usar Marea": captura real de la app en un celular; el del mapa sale como reel grabado.
// Imagen → reel con voz y música (FORMATO_POSTS=imagen para volver a fotos). Si algo falla, queda la imagen.
async function comoReel(post, outDir, hoy, guion) {
  if ((process.env.FORMATO_POSTS || 'reel') !== 'reel') return post;
  try {
    const mp4 = post.archivo.replace(/\.jpg$/, '.mp4');
    const voz = await audio.prepararVoz(guion, log).catch(() => null);
    const segundos = Math.max(10, Math.min(60, voz?.duracion ?? (guion.at(-1)?.t ?? 10) + 4));
    audio.imagenAReel(path.join(outDir, post.archivo), path.join(outDir, mp4), segundos);
    const tema = await audio.ponerAudio(path.join(outDir, mp4), guion, hoy, log, voz);
    return { archivo: mp4, reel: true, ig: audio.conCredito(post.ig, tema), fb: audio.conCredito(post.fb, tema) };
  } catch (e) {
    log('AVISO: no pude convertir a reel, queda la imagen:', e.message);
    return post;
  }
}

async function contenidoTutorial(browser, hoy, dia, outDir) {
  let t = process.env.TUTORIAL ? tut.TUTORIALES.find((x) => x.id === process.env.TUTORIAL) : tut.elegirTutorial(hoy, dia);
  if (EXTRA === 'tutorial' && !process.env.TUTORIAL) {
    // el siguiente al que tocaba hoy, para no repetir el que ya salió
    t = tut.TUTORIALES[(tut.TUTORIALES.indexOf(t) + 1) % tut.TUTORIALES.length];
  }
  log('Tutorial de hoy:', t.id);
  if (t.id === 'instalar') {
    // Reel con la grabación real de un iPhone instalando Marea (video-instalar.mjs). Si falla, queda la imagen.
    const arch = `tutorial-instalar-${hoy}.mp4`;
    try {
      const r = await vinst.reelInstalar(path.join(outDir, arch), hoy, log);
      return [{ archivo: arch, reel: true, ig: audio.conCredito(vinst.textoInstalar(false), r.musica), fb: audio.conCredito(vinst.textoInstalar(true), r.musica) }];
    } catch (e) { log('AVISO: no pude hacer el reel de instalación, hago la imagen:', e.message); }
  }
  if (t.mapa) {
    const arch = `tutorial-${t.id}-${hoy}.mp4`;
    try {
      const top = await tut.reelMapa(chromium, cfg.mareaUrl, t, path.join(outDir, arch), PEZ, log);
      const tema = await audio.ponerAudio(path.join(outDir, arch), audio.guionMapa(top), hoy, log).catch((e) => { log('AVISO: reel del mapa sin audio:', e.message); return null; });
      return [{ archivo: arch, reel: true, ig: audio.conCredito(tut.textoTutorial(t, false), tema), fb: audio.conCredito(tut.textoTutorial(t, true), tema) }];
    } catch (e) { log('AVISO: no pude grabar el reel del mapa, hago la imagen:', e.message); }
  }
  const png = path.join(outDir, `.captura-${t.id}.png`);
  await tut.capturar(browser, cfg.mareaUrl, t, png);
  const dataUrl = 'data:image/png;base64,' + fs.readFileSync(png).toString('base64');
  fs.rmSync(png, { force: true });
  const arch = `tutorial-${t.id}-${hoy}.jpg`;
  await renderizar(browser, tut.htmlTutorial(t, dataUrl, PEZ), path.join(outDir, arch), 1350);
  return [await comoReel({ archivo: arch, ig: tut.textoTutorial(t, false), fb: tut.textoTutorial(t, true) }, outDir, hoy, audio.guionTexto(t.titulo, t.pasos))];
}

async function contenidoEspecies(browser, hoy, dia, outDir) {
  const out = [];
  const lista = await esp.leerEspecies(browser, cfg.mareaUrl);
  log('Especies:', lista.map((e) => `${e.nombre}${e.estado ? ' (' + e.estado + ')' : ''}`).join(', '));
  // 1) avisos: veda que empieza mañana, temporada que abre mañana u hoy.
  // Se revisan TODAS las especies: el día que abre la temporada la especie ya no aparece "En veda",
  // y el día antes de una veda todavía no lo está.
  for (const e of lista) {
    let f;
    try { f = await esp.leerFicha(browser, cfg.mareaUrl, e.nombre); }
    catch (err) { log(`AVISO: no pude leer la ficha de ${e.nombre}:`, err.message); continue; }
    const a = esp.avisoTemporada(f, hoy);
    if (a) {
      const arch = `aviso-${f.nombre.toLowerCase().normalize('NFD').replace(/[^a-z]/g, '')}-${hoy}.jpg`;
      await renderizar(browser, esp.htmlAviso(a, f, PEZ), path.join(outDir, arch), 1350);
      out.push({ archivo: arch, ig: esp.textoAviso(a, f, false), fb: esp.textoAviso(a, f, true) });
    }
  }
  // 2) especie de la semana (rota entre las que están en temporada)
  const enTemp = lista.filter((x) => /temporada/i.test(x.estado));
  const semana = Math.floor((Date.parse(hoy) - Date.parse('2026-01-05')) / (7 * 864e5));
  const elegida = enTemp.length ? enTemp[((semana % enTemp.length) + enTemp.length) % enTemp.length] : null;
  if (elegida && (cfg.especieDays.includes(dia) || cfg.normativaDays.includes(dia))) {
    const f = await esp.leerFicha(browser, cfg.mareaUrl, elegida.nombre);
    const base = f.nombre.toLowerCase().normalize('NFD').replace(/[^a-z]/g, '');
    if (cfg.especieDays.includes(dia)) {
      const arch = `especie-${base}-${hoy}.jpg`;
      await renderizar(browser, esp.htmlFicha(f, elegida, PEZ), path.join(outDir, arch), 1350);
      out.push({ archivo: arch, ig: esp.textoFicha(f, false), fb: esp.textoFicha(f, true) });
    }
    if (cfg.normativaDays.includes(dia) && f.normativa.length) {
      const arch = `normativa-${base}-${hoy}.jpg`;
      await renderizar(browser, esp.htmlNormativa(f, PEZ), path.join(outDir, arch), 1350);
      out.push({ archivo: arch, ig: esp.textoNormativa(f, false), fb: esp.textoNormativa(f, true) });
    }
  }
  return out;
}

const tipoPost = (post) => (/^tutorial-/.test(post.archivo) ? (post.reel ? 'Reel tutorial' : 'Tutorial') : /^tip-/.test(post.archivo) ? 'Tip' : post.reel ? 'Reel' : /^tip-/.test(post.archivo) ? 'Tip' : /^especie-/.test(post.archivo) ? 'Especie de la semana' : /^normativa-/.test(post.archivo) ? 'Pesca responsable' : /^aviso-/.test(post.archivo) ? 'Aviso de temporada' : /^tutorial-/.test(post.archivo) ? (post.reel ? 'Reel tutorial' : 'Tutorial') : 'Post');
export async function publicar(hoy, outDir, posts) {
  // Lo enviado hoy a TikTok (TikTok no deja consultarlo): se lee del resultado ya publicado.
  const enviadosTikTok = new Set();
  try {
    resultadoPrevio = await fetch(`${cfg.publicUrl}/resultado-${hoy}.json?t=${Date.now()}`).then((r) => (r.ok ? r.json() : null));
    for (const r of resultadoPrevio?.resultados || []) if (/^TikTok/.test(r.tipo) && r.estado !== 'error') enviadosTikTok.add(r.archivo);
  } catch { /* primera corrida del día */ }
  if (!cfg.igToken || !cfg.igUserId || !cfg.publicUrl) throw new Error('Faltan IG_ACCESS_TOKEN, IG_USER_ID o PUBLIC_URL');
  const espera = Number(process.env.ESPERA_MAX_SEG || 0);
  if (espera > 0) { const s = Math.floor(Math.random() * espera); log(`Espera aleatoria de ${s} s (evita choques entre instalaciones)`); await new Promise((r) => setTimeout(r, s * 1000)); }
  const pausa = Number(process.env.ESPERA_ENTRE_POSTS ?? 180); // segundos entre publicaciones (ritmo humano)
  let publicoAlgo = false;
  let restringida = false;
  for (const post of posts) {
    if (restringida) { resultados.push({ tipo: tipoPost(post), archivo: post.archivo, estado: 'error', error: 'No se intentó: Instagram tiene la cuenta restringida.' }); continue; }
    if (publicoAlgo && pausa > 0) { log(`Pausa de ${pausa} s antes de la siguiente publicación`); await new Promise((r) => setTimeout(r, pausa * 1000)); }
    const ya = await publicadoHoyEnInstagram(hoy); // se revisa justo antes de cada publicación
    const url = `${cfg.publicUrl}/${post.archivo}`;
    if (ya.captions.includes(huella(post.ig)) && !args.has('--forzar')) {
      log(`Ya estaba publicado hoy en Instagram, lo salto: ${post.archivo}`);
      const ig = ya.info.get(huella(post.ig));
      resultados.push({ tipo: tipoPost(post), archivo: post.archivo, estado: 'ya estaba', ...(ig ? { hora: ig.hora, link: ig.link } : {}) });
    } else {
      try {
        const id = await (post.reel ? publicarReelInstagram(url, post.ig) : publicarInstagram(url, post.ig));
        log('Instagram publicado:', id);
        publicoAlgo = true;
        resultados.push({ tipo: tipoPost(post), archivo: post.archivo, estado: 'publicado', id, link: await enlace(id) });
      } catch (e) {
        log('ERROR Instagram:', e.message); process.exitCode = 1;
        // Cuenta restringida (código 25 / 2207050): no insistir hoy, para no agravarlo.
        if (/"code":25\b|2207050|restringid|restricted/i.test(e.message)) {
          restringida = true;
          resultados.push({ tipo: tipoPost(post), archivo: post.archivo, estado: 'error', error: 'Instagram restringió la cuenta. Abre Instagram en el celular (cuenta mareausiv), completa la verificación que pida y revisa Perfil → ☰ → Estado de la cuenta. El robot no insiste hoy.' });
        } else resultados.push({ tipo: tipoPost(post), archivo: post.archivo, estado: 'error', error: e.message });
        continue;
      }
      if (cfg.fbToken && cfg.fbPageId) {
        try { log('Facebook publicado:', await (post.reel ? publicarVideoFacebook(url, post.fb) : publicarFacebook(url, post.fb))); }
        catch (e) { log('ERROR Facebook:', e.message); process.exitCode = 1; }
      }
    }
    if (post.reel && cfg.historias) {
      const ya2 = await publicadoHoyEnInstagram(hoy);
      if (ya2.historiaHoy && !args.has('--forzar')) {
        log('Ya hay historia de hoy, la salto.');
        resultados.push({ tipo: 'Historia', archivo: post.archivo, estado: 'ya estaba', ...(ya2.horaHistoria ? { hora: ya2.horaHistoria } : {}) });
      } else {
        try {
          const id = await publicarHistoriaInstagram(url);
          log('Historia de Instagram publicada:', id);
          resultados.push({ tipo: 'Historia', archivo: post.archivo, estado: 'publicado', id });
        } catch (e) {
          log('ERROR historia Instagram:', e.message);
          resultados.push({ tipo: 'Historia', archivo: post.archivo, estado: 'error', error: e.message });
        }
      }
    }
    if (post.reel && tiktok.tiktokActivo()) {
      if (enviadosTikTok.has(post.archivo) && !args.has('--forzar')) {
        log(`TikTok: ya se había enviado hoy ${post.archivo}`);
        resultados.push({ tipo: `TikTok · ${tipoPost(post)}`, archivo: post.archivo, estado: 'ya estaba' });
      } else {
        try {
          let r;
          try { r = await tiktok.subirVideo(path.join(outDir, post.archivo), post.ig, log); }
          catch (e1) {
            // Reintento único tras 60 s, salvo bloqueos que no se arreglan reintentando.
            if (/^Buffer:|spam_risk|scope|access_token_invalid|invalid_grant|unaudited/i.test(e1.message)) throw e1;
            log('TikTok falló, reintento en 60 s:', e1.message);
            await new Promise((s) => setTimeout(s, 60000));
            r = await tiktok.subirVideo(path.join(outDir, post.archivo), post.ig, log);
          }
          log(`TikTok ${r.modo}: ${r.status} (${r.publish_id})`);
          resultados.push({ tipo: `TikTok · ${tipoPost(post)}`, archivo: post.archivo, estado: 'publicado', modo: r.modo, link: r.modo === 'borrador' ? 'En tu bandeja de TikTok: ábrelo y toca Publicar' : r.link || '' });
        } catch (e) {
          log('ERROR TikTok:', e.message);
          const error = /spam_risk_too_many_pending_share/.test(e.message)
            ? 'Tu bandeja de TikTok ya tiene 5 videos sin publicar (límite de TikTok). Publica o borra los pendientes y mañana vuelve a llegar solo.'
            : /invalid_grant|refresh_token|access_token_invalid/i.test(e.message)
              ? 'La conexión con TikTok venció: vuelve a conectarla (README → TikTok, pasos 6 y 7). ' + e.message
              : e.message;
          resultados.push({ tipo: `TikTok · ${tipoPost(post)}`, archivo: post.archivo, estado: 'error', error });
        }
      }
    }
  }
}

async function main() {
  if (args.has('--renovar-token')) return renovarToken();
  if (args.has('--publicar-uno')) {
    // Publica UN reel ya generado (p. ej. Marea Educa de la noche), sin historia, con control de duplicados.
    const f = process.argv[process.argv.indexOf('--publicar-uno') + 1];
    const post = JSON.parse(fs.readFileSync(f, 'utf8'));
    const hoy = new Date().toLocaleDateString('sv-SE', { timeZone: 'America/Santiago' });
    await resolverCuentaFacebook();
    const ya = await publicadoHoyEnInstagram(hoy);
    const salida = { fecha: hoy, tipo: 'educativo', tema: post.tema, archivo: post.archivo };
    if (ya.captions.includes(huella(post.ig)) && !args.has('--forzar')) {
      const ig = ya.info.get(huella(post.ig));
      Object.assign(salida, { ok: true, estado: 'ya estaba', hora: ig?.hora, link: ig?.link });
      log('Ya estaba publicado hoy, lo salto:', post.archivo);
    } else {
      try {
        const id = await publicarReelInstagram(`${cfg.publicUrl}/${post.archivo}`, post.ig);
        Object.assign(salida, { ok: true, estado: 'publicado', id, hora: horaChile(), link: await enlace(id) });
        log('Instagram publicado:', id);
      } catch (e) {
        const restringida = /"code":25\b|2207050|restringid|restricted/i.test(e.message);
        Object.assign(salida, { ok: false, estado: 'error', error: restringida ? 'Instagram restringió la cuenta. Abre Instagram en el celular (mareausiv) y revisa Perfil → ☰ → Estado de la cuenta.' : e.message });
        log('ERROR Instagram:', e.message); process.exitCode = 1;
      }
    }
    // TikTok: solo con una publicación nueva y solo por Buffer (publica sin pasos a mano).
    if (salida.estado === 'publicado' && bufferActivo()) {
      try { salida.tiktok = { ok: true, ...(await tiktok.subirVideo(path.join(path.dirname(f), post.archivo), post.ig, log)) }; }
      catch (e) { salida.tiktok = { ok: false, error: e.message }; log('ERROR TikTok:', e.message); }
    }
    salida.correo = {
      asunto: salida.ok ? `Marea Educa · publicado ${hoy}${salida.hora ? ' a las ' + salida.hora : ''} ✅` : `Marea Educa · no se pudo publicar (${hoy}) ⚠️`,
      texto: [salida.ok ? `🌙 Reel educativo de la noche: ${salida.hora ?? ''} · Instagram ✅ ${salida.link ?? ''}` : `❌ ${salida.error}`,
        salida.ok ? '📘 Facebook lo comparte automáticamente desde Instagram.' : '',
        ...(salida.tiktok ? [salida.tiktok.ok ? `📱 TikTok ✅ ${salida.tiktok.link}` : `📱 TikTok ❌ ${salida.tiktok.error}`] : []),
        '', '———', 'Texto del reel (sirve también para TikTok):', '', post.ig, '', `Video: ${cfg.publicUrl}/${post.archivo}`].join('\n'),
    };
    fs.writeFileSync(path.join(path.dirname(f), `resultado-educativo-${hoy}.json`), JSON.stringify(salida, null, 1));
    return;
  }
  if (args.has('--historias-destacadas')) {
    // Publica, en orden, las historias de las destacadas (una URL pública por línea en el archivo indicado).
    const lista = fs.readFileSync(process.argv[process.argv.indexOf('--historias-destacadas') + 1], 'utf8').split('\n').map((x) => x.trim()).filter(Boolean);
    await resolverCuentaFacebook();
    for (const url of lista) {
      try { log('Historia publicada:', await publicarHistoriaInstagram(url), url); }
      catch (e) { log('ERROR historia:', url, e.message); process.exitCode = 1; }
      await new Promise((r) => setTimeout(r, 4000)); // en orden y sin saturar la API
    }
    return;
  }
  const hoy = new Date().toLocaleDateString('sv-SE', { timeZone: 'America/Santiago' }); // AAAA-MM-DD
  const dia = new Date(new Date().toLocaleString('en-US', { timeZone: 'America/Santiago' })).getDay();
  const outDir = PRUEBA ? path.join(DIR, 'salida') : cfg.publicDir;
  fs.mkdirSync(outDir, { recursive: true });
  const soloGenerar = PRUEBA || args.has('--generar');
  const soloPublicar = args.has('--publicar');

  let posts;
  if (soloPublicar) {
    const f = path.join(outDir, `posts-${hoy}.json`);
    if (!fs.existsSync(f)) throw new Error(`No hay contenido generado para hoy (${f}). Ejecuta primero con --generar.`);
    posts = JSON.parse(fs.readFileSync(f, 'utf8'));
  } else {
    posts = await generar(hoy, dia, outDir);
  }
  if (!soloGenerar) {
    try {
      await resolverCuentaFacebook();
      await venceToken().catch(() => null);
      await publicar(hoy, outDir, posts);
      guardarResultado(hoy, outDir, null, posts);
    } catch (e) {
      guardarResultado(hoy, outDir, e.message, posts);
      throw e;
    }
  }
}

// Con un token de Facebook (EAA…) el ID de Instagram es el de la "cuenta comercial" vinculada a la página,
// distinto del que muestra la configuración con inicio de sesión de Instagram. Lo buscamos solos.
export async function resolverCuentaFacebook() {
  if (!cfg.igToken.startsWith('EAA')) return;
  const get = async (ruta) => {
    const r = await fetch(`https://graph.facebook.com/${cfg.ver}/${ruta}${ruta.includes('?') ? '&' : '?'}access_token=${encodeURIComponent(cfg.igToken)}`);
    const j = await r.json().catch(() => ({}));
    if (j.error) throw new Error(`${ruta} → ${JSON.stringify(j.error)}`);
    return j;
  };
  const yo = await get('me?fields=id,name,instagram_business_account').catch(() => null);
  if (yo?.instagram_business_account?.id) {
    cfg.igUserId = yo.instagram_business_account.id;
    log(`Token de página "${yo.name}" → Instagram ${cfg.igUserId}`);
    return;
  }
  const perms = await get('me/permissions').then((j) => j.data.filter((x) => x.status === 'granted').map((x) => x.permission)).catch(() => []);
  log(`Permisos del token: ${perms.join(', ') || '(ninguno visible)'}`);
  const paginas = await get('me/accounts?fields=id,name,instagram_business_account{id,username}').then((j) => j.data || []);
  log(`Páginas visibles: ${paginas.map((x) => `${x.name} (${x.id})${x.instagram_business_account ? ' → IG @' + x.instagram_business_account.username : ' sin Instagram vinculado'}`).join('; ') || 'ninguna'}`);
  const pag = paginas.find((x) => x.instagram_business_account);
  if (!pag) {
    // Token del caso de uso "API de Instagram (inicio de sesión unificado)": no ve páginas, pero sí la cuenta de Instagram directo.
    for (const id of [...new Set([cfg.igUserId, '17841475167456968'].filter(Boolean))]) {
      const ig = await get(`${id}?fields=id,username`).catch((e) => { log(`Instagram ${id} no accesible: ${e.message}`); return null; });
      if (ig?.username) {
        cfg.igUserId = ig.id;
        log(`Sin página visible; uso Instagram @${ig.username} (${ig.id}) directo con el token`);
        return;
      }
    }
    throw new Error('El token de Facebook no ve ninguna página con Instagram vinculado. Revisa permisos (instagram_basic, instagram_content_publish, pages_show_list, pages_read_engagement) y que @mareausiv esté vinculada a la página Marea.');
  }
  cfg.igUserId = pag.instagram_business_account.id;
  log(`Usando Instagram @${pag.instagram_business_account.username} (${cfg.igUserId}) de la página ${pag.name}`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((e) => { log('ERROR:', e.message); process.exit(1); });
}
