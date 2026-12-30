// Marea · publicaciones especiales de campaña (sin productos ni enlaces de afiliado), en equipo.json con "tipo": "especial".
// Comparten el horario, el reloj y la publicación de "Equipo recomendado"; solo cambia el contenido:
//   formato "reel"     → escenas con voz (y opcionalmente la mejor hora real de varios lugares, leída de marea.usiv.cl)
//   formato "carrusel" → una imagen 4:5 por escena
//   formato "imagen"   → una sola imagen 1080x1080
// El texto del post es "texto" tal cual (aprobado); solo se le suma el crédito de la música en los reels.
import { parsearParte } from './publicar-parte.mjs';

const esc = (s = '') => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
export const esEspecial = (p) => p.tipo === 'especial';
const MAREA = process.env.MAREA_URL || 'https://marea.usiv.cl';

/** Mejor momento de un lugar en el día "dia" (0 = hoy, 1 = mañana, 2 = pasado), leído de la app como el parte diario. */
export async function mejorMomento(browser, spot, dia) {
  const page = await browser.newPage({ viewport: { width: 430, height: 932 }, locale: 'es-CL', timezoneId: 'America/Santiago' });
  try {
    await page.goto(`${MAREA}/?spot=${encodeURIComponent(spot)}#hoy`, { waitUntil: 'networkidle', timeout: 60000 });
    const omitir = page.getByRole('button', { name: /omitir/i });
    if (await omitir.count()) await omitir.first().click().catch(() => {});
    await page.getByText('MEJOR MOMENTO', { exact: false }).first().waitFor({ timeout: 45000 });
    let etiquetaDia = 'Hoy';
    if (dia > 0) {
      const tab = page.getByRole('tablist', { name: /día/i }).getByRole('tab').nth(dia);
      etiquetaDia = (await tab.innerText()).trim();
      await tab.click();
    }
    await page.waitForTimeout(1500);
    const p = parsearParte(await page.evaluate(() => (document.querySelector('main') || document.body).innerText));
    if (!p.horario || !p.indice) throw new Error(`Parte incompleto para ${spot}`);
    return { spot, dia: etiquetaDia, playa: p.playa, horario: p.horario, indice: p.indice, etiqueta: p.etiqueta };
  } finally { await page.close(); }
}

/** Completa las escenas con datos reales; si falta un dato, falla (nunca se publica un dato inventado). */
export async function completarDatos(browser, p, log = console.log) {
  for (const e of p.escenas) {
    if (!e.datos) continue;
    e.filas = [];
    for (const spot of e.datos.lugares) {
      const dias = [];
      for (const [j, d] of e.datos.dias.entries()) {
        const m = await mejorMomento(browser, spot, d);
        dias.push({ ...m, dia: e.datos.etiquetas?.[j] || m.dia });
      }
      e.filas.push({ nombre: e.datos.nombres?.[spot] || dias[0].playa.split('·')[0].trim(), dias });
      log(`Datos ${spot}: ${dias.map((x) => `${x.dia} ${x.horario} (${x.indice})`).join(' · ')}`);
    }
  }
}

/** Escenas del reel: cada una con su texto hablado. */
export function escenasReel(p) {
  return p.escenas.map((e, i) => ({ ...e, tipo: e.datos ? 'datos' : i === p.escenas.length - 1 ? 'cierre' : 'texto', texto: e.voz }));
}

function htmlEscena(p, e, k) {
  const h1 = e.titulo ? `<h1>${esc(e.titulo[0] || '')}${e.titulo[1] ? `<b>${esc(e.titulo[1])}</b>` : ''}</h1>` : '';
  if (e.tipo === 'datos') return `<div class="esc" id="e${k}" data-tipo="datos">
    ${e.chip ? `<div class="chip">${esc(e.chip)}</div>` : ''}
    <h1 class="h1d">${esc(e.titulo?.[0] || '')}${e.titulo?.[1] ? `<b>${esc(e.titulo[1])}</b>` : ''}</h1>
    <div class="filas">${e.filas.map((f) => `<div class="fila"><h3>${esc(f.nombre)}</h3>${f.dias.map((d) => `<div class="dia"><span>${esc(d.dia)}</span><b>${esc(d.horario)}</b><i>${esc(d.indice)}/100</i></div>`).join('')}</div>`).join('')}</div>
    <div class="nota">Mejor momento según Marea, calculado hoy. Puede cambiar con el pronóstico.</div></div>`;
  if (e.tipo === 'cierre') return `<div class="esc" id="e${k}" data-tipo="cierre">
    ${h1}${p.qr ? `<div class="qr"><div class="qrimg">${p.qr}</div><small>Escanea y revisa tu playa</small></div>` : `<div class="icono flota">${esc(p.emoji || '🎣')}</div>`}
    <div class="marca"><b>marea.usiv.cl</b></div><div class="sub">${esc(e.sub || 'Gratis, sin descargar')}</div></div>`;
  return `<div class="esc" id="e${k}" data-tipo="texto">
    ${e.chip ? `<div class="chip">${esc(e.chip)}</div>` : ''}${h1}
    ${e.icono ? `<div class="icono flota">${esc(e.icono)}</div>` : ''}
    ${e.sub ? `<div class="sub">${esc(e.sub)}</div>` : ''}</div>`;
}

export function htmlReel(p, es) {
  const tl = es.map((e) => ({ ini: e.ini, dur: e.dur, tipo: e.tipo }));
  return `<!doctype html><html><head><meta charset="utf-8"><style>
  html,body{margin:0;width:1080px;height:1920px;overflow:hidden;font-family:"Arial Black","Segoe UI",Roboto,Helvetica,Arial,sans-serif;color:#fff}
  body{background:linear-gradient(180deg,#0d3a63 0%,#0a2747 45%,#061425 100%)}
  .rayo{position:absolute;top:-200px;width:160px;height:1500px;background:linear-gradient(180deg,rgba(150,210,255,.18),rgba(150,210,255,0));transform-origin:top center}
  .burbuja{position:absolute;border-radius:50%;background:rgba(190,225,255,.25)}
  .esc{position:absolute;inset:0;opacity:0}
  .chip{position:absolute;top:80px;left:50%;transform:translateX(-50%);border-radius:999px;padding:16px 38px;font-size:34px;letter-spacing:1px;white-space:nowrap;background:#2f7de1;box-shadow:0 8px 30px rgba(0,0,0,.35)}
  h1{position:absolute;top:300px;left:40px;right:40px;margin:0;text-align:center;font-size:104px;line-height:1.04;letter-spacing:-1px;text-shadow:0 6px 24px rgba(0,0,0,.5)}
  h1 b{display:block;color:#ffcc33}
  .h1d{top:200px;font-size:84px}
  .icono{position:absolute;left:0;right:0;top:820px;text-align:center;font-size:300px;filter:drop-shadow(0 20px 40px rgba(0,0,0,.5))}
  .sub{position:absolute;left:80px;right:80px;top:1340px;text-align:center;font-family:"Segoe UI",Roboto,Helvetica,Arial,sans-serif;font-weight:700;font-size:56px;line-height:1.25;text-shadow:0 6px 24px rgba(0,0,0,.5)}
  .filas{position:absolute;top:520px;left:70px;right:70px;display:flex;flex-direction:column;gap:34px}
  .fila{background:rgba(255,255,255,.12);border-radius:36px;padding:30px 40px;opacity:0}
  .fila h3{margin:0 0 14px;font-size:56px}
  .dia{display:flex;align-items:baseline;gap:24px;font-family:"Segoe UI",Roboto,Helvetica,Arial,sans-serif;font-weight:700;font-size:44px;margin-top:6px}
  .dia span{width:150px;color:#bfe0ff}
  .dia b{font-family:"Arial Black",sans-serif;font-size:56px;color:#ffcc33}
  .dia i{font-style:normal;margin-left:auto;color:#d8e8ff}
  .nota{position:absolute;left:80px;right:80px;top:1660px;text-align:center;font-family:"Segoe UI",Roboto,Helvetica,Arial,sans-serif;font-size:32px;opacity:.85}
  .marca{position:absolute;left:0;right:0;top:1420px;text-align:center}
  .marca b{background:#fff;color:#0a5fd6;border-radius:999px;padding:22px 50px;font-size:64px}
  .qr{position:absolute;left:50%;top:700px;width:520px;transform:translateX(-50%);text-align:center}
  .qrimg{background:#fff;border-radius:30px;padding:20px;line-height:0}
  .qrimg svg{width:100%;height:auto}
  .qr small{display:block;margin-top:20px;font-size:40px;color:#ffcc33}
  [data-tipo="cierre"] .sub{top:1580px;font-size:48px}
  .barra{position:absolute;left:60px;right:60px;bottom:60px;height:8px;border-radius:4px;background:rgba(255,255,255,.2)}
  .barra i{display:block;height:100%;width:0;background:#ffcc33;border-radius:4px}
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
        const h = el.querySelector('h1'); if (h) h.style.transform = 'scale(' + (0.85 + 0.15 * ease(lt / 0.6)) + ')';
        const s = el.querySelector('.sub'); if (s) s.style.opacity = ease((lt - 0.6) / 0.5);
        el.querySelectorAll('.fila').forEach((f, k) => { const a = ease((lt - 0.4 - k * 0.35) / 0.45); f.style.opacity = a; f.style.transform = 'translateY(' + (1 - a) * 60 + 'px)'; });
      });
    };
  </script></body></html>`;
}

// ---------- imágenes (carrusel 4:5 e imagen 1:1) ----------
export function htmlImagen(p, e, i, n, PEZ, alto) {
  const pie = e.pie || (i === n - 1 ? 'Revisa tu playa 👉' : n > 1 ? 'Desliza 👉' : '');
  return `<!doctype html><html><head><meta charset="utf-8"><style>
  html,body{margin:0;width:1080px;height:${alto}px;overflow:hidden}
  body{background:linear-gradient(180deg,#2fb4ff,#1a7ff0 50%,#0a4fb8);font-family:-apple-system,"Segoe UI",Roboto,"Noto Sans",Helvetica,Arial,sans-serif;color:#fff}
  .box{position:relative;width:1080px;height:${alto}px;box-sizing:border-box;padding:64px 72px}
  .card{background:rgba(255,255,255,.15);border-radius:32px;padding:30px 36px}
  .foot{position:absolute;left:72px;right:72px;bottom:52px;display:flex;justify-content:space-between;font-size:30px;font-weight:700}
  </style></head><body><div class="box">
  <div style="display:flex;align-items:center;gap:14px">${PEZ(76)}<span style="font-size:42px;font-weight:800">Marea</span>${n > 1 ? `<span style="margin-left:auto;font-size:30px;opacity:.85">${i + 1}/${n}</span>` : ''}</div>
  ${e.icono ? `<div style="font-size:${alto > 1100 ? 180 : 140}px;text-align:center;margin-top:${alto > 1100 ? 90 : 40}px">${esc(e.icono)}</div>` : ''}
  <div style="font-size:${e.titulo?.join('').length > 40 ? 76 : 88}px;font-weight:900;line-height:1.05;text-align:center;margin-top:${e.icono ? 30 : 160}px">${esc(e.titulo?.[0] || '')}${e.titulo?.[1] ? `<br><span style="color:#ffe27a">${esc(e.titulo[1])}</span>` : ''}</div>
  ${e.sub ? `<div class="card" style="font-size:42px;line-height:1.35;margin-top:50px;text-align:center">${esc(e.sub)}</div>` : ''}
  <div class="foot"><span>${esc(pie)}</span><span>marea.usiv.cl</span></div></div></body></html>`;
}

/** Texto del post: el aprobado, tal cual, más el crédito de la música si es reel. */
export function textoEspecial(p, creditoMusica) {
  return [p.texto, ...(creditoMusica ? ['', creditoMusica] : [])].join('\n');
}

/** Correo al publicar una pieza especial. */
export function correoEspecial(p, salida, post, publicUrl, lineasTikTok) {
  return {
    asunto: salida.ok ? `Marea · "${p.titulo}" publicado${salida.hora ? ' a las ' + salida.hora : ''}` : `Marea · no se pudo publicar "${p.titulo}" ⚠️`,
    texto: [
      salida.ok ? `✅ ${post.reel ? 'Reel' : post.archivos?.length > 1 ? 'Carrusel' : 'Imagen'} "${p.titulo}" en Instagram ${salida.link || ''}` : `❌ ${salida.error}`,
      salida.ok ? '📘 Facebook lo comparte solo desde Instagram.' : '',
      ...(p.amano ? ['', '———', '📱 A MANO:', p.amano] : []),
      ...lineasTikTok,
      ...(p.textoTikTok && post.reel ? ['', 'Texto para TikTok:', p.textoTikTok] : []),
      '', post.reel ? 'Video:' : 'Imágenes:', ...(post.reel ? [`${publicUrl}/${post.archivo}`] : post.archivos.map((a) => `${publicUrl}/${a}`)),
      '', '———', 'Texto publicado:', '', post.ig,
    ].join('\n'),
  };
}
