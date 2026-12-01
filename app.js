import { FFmpeg } from './vendor/ffmpeg/index.js';

// =====================================================================
// Constantes
// =====================================================================
const W = 720, H = 1280, FPS = 30, SR = 44100;
const INTRO_FRAMES = 6;          // 0,2 s por flash, como en el tutorial
const CPS = 16;                  // letras por segundo (máquina de escribir)

const LOOKS = {
  natural: 'eq=contrast=1.03:saturation=1.04',
  warm: 'colorbalance=rs=0.06:bs=-0.06:rm=0.04:bm=-0.04,eq=saturation=1.05:contrast=1.02',
  film: 'eq=contrast=0.9:brightness=0.03:saturation=0.82,colorbalance=rs=0.04:bs=-0.03',
  bw: 'hue=s=0,eq=contrast=1.08',
};

const FONTS = {
  helvetica: { label: 'Minimal', family: '"Helvetica Neue", Helvetica, Arial, sans-serif', weight: 500 },
  archivo: { label: 'Gruesa', family: '"Archivo Black", "Arial Black", sans-serif', weight: 400 },
  bebas: { label: 'Alta', family: '"Bebas Neue", Impact, sans-serif', weight: 400 },
  poppins: { label: 'Moderna', family: 'Poppins, "Helvetica Neue", sans-serif', weight: 500 },
  playfair: { label: 'Elegante', family: '"Playfair Display", Georgia, serif', weight: 400, style: 'italic' },
  dmserif: { label: 'Revista', family: '"DM Serif Display", Georgia, serif', weight: 400 },
  dancing: { label: 'Manuscrita', family: '"Dancing Script", cursive', weight: 600 },
  typewriter: { label: 'Máquina', family: '"Special Elite", "Courier New", monospace', weight: 400 },
};
const fontCss = (f, size) => `${f.style || 'normal'} ${f.weight} ${Math.round(size)}px ${f.family}`;
// El lienzo no descarga las letras por sí solo: hay que pedirlas antes de dibujar.
const fontsLoaded = Promise.all(Object.values(FONTS).map((f) => document.fonts.load(fontCss(f, 40)).catch(() => {})));

const COLORS = ['#ffffff', '#111111', '#fbf3a6', '#f7e7ce', '#f6c1cc', '#c9d8b6', '#a8c6e8', '#e8a87c'];

const ANIMS = { none: 'Sin animación', typewriter: 'Máquina de escribir', drag: 'Arrastrar + clic', pop: 'Pop', fade: 'Aparecer suave', slide: 'Subir' };
const SOUNDS = { auto: 'Automático', none: 'Ninguno', key: 'Teclas', mouse: 'Clic de ratón', click: 'Click', pop: 'Pop', whoosh: 'Whoosh', shimmer: 'Brillo', shutter: 'Cámara de fotos', ding: 'Ding', clink: 'Clinc (vaso)', bell: 'Campanita', bubble: 'Burbuja', door: 'Puerta' };
// Sonidos para cada clip (sin necesidad de texto)
const CLIP_SOUNDS = { none: 'Sin sonido', door: '🚪 Puerta', typing: '⌨️ Teclear (todo el trozo)', clink: '🥂 Clinc (vaso)', ding: '🔔 Ding', bell: '✨ Campanita', pop: '🫧 Pop', bubble: '💧 Burbuja', click: '👆 Click', mouse: '🖱 Clic de ratón', whoosh: '💨 Whoosh', shimmer: '🌟 Brillo', shutter: '📸 Cámara de fotos', pour: '🫗 Verter (todo el trozo)' };
const CLIP_SOUND_WHEN = { start: 'Al empezar', middle: 'A la mitad', end: 'Al terminar' };
const AUTO_SOUND = { typewriter: 'key', drag: 'mouse', pop: 'pop', fade: 'shimmer', slide: 'whoosh', none: 'click' };
const ANIM_LEN = { pop: 0.28, fade: 0.35, slide: 0.35, drag: 0.85 };

// =====================================================================
// Estado
// =====================================================================
const DEFAULTS = {
  shotLen: '0.4', shotsPerClip: 'auto', zoomAlt: '0', slow: '0', look: 'natural', quality: 'hd', fit: 'cover',
  intro: '1', introCount: 'auto', whoosh: '0', origAudio: 'off',
};
const settings = { ...DEFAULTS };
let layers = [];
let nextLayerId = 1;

function defaultLayers() {
  return [
    { type: 'text', text: 'un día conmigo', font: 'archivo', color: '#fbf3a6', size: 64, upper: true, x: 0.5, y: 0.37, anim: 'drag', sound: 'auto', startClip: 'start', offset: 0, dur: 3.2 },
    { type: 'text', text: 'pilates | desayuno | grwm', font: 'playfair', color: '#ffffff', size: 30, upper: false, x: 0.5, y: 0.46, anim: 'typewriter', sound: 'auto', startClip: 'start', offset: 0.9, dur: 2.3 },
    { type: 'clock', font: 'helvetica', color: '#ffffff', size: 30, upper: false, x: 0.5, y: 0.5, anim: 'pop', sound: 'click', soundPolicy: 'first3' },
  ].map((l) => ({ id: nextLayerId++, ...l }));
}

try {
  const v3 = localStorage.getItem('vloglab-settings-v3');
  if (v3) Object.assign(settings, JSON.parse(v3));
  else Object.assign(settings, JSON.parse(localStorage.getItem('vloglab-settings-v2') || '{}'), { zoomAlt: '0' });
  const saved = JSON.parse(localStorage.getItem('vloglab-layers-v2') || 'null');
  if (Array.isArray(saved)) layers = saved.map((l) => ({ ...l, id: nextLayerId++, startClip: 'start' }));
  else layers = defaultLayers();
} catch { layers = defaultLayers(); }

function save() {
  try {
    localStorage.setItem('vloglab-settings-v3', JSON.stringify(settings));
    const keep = layers.filter((l) => l.type !== 'photo').map(({ id, img, startClip, ...rest }) => rest);
    localStorage.setItem('vloglab-layers-v2', JSON.stringify(keep));
  } catch {}
}

let clips = [];
let nextClipId = 1;
let ffmpeg = null;
let engineReady = null;
let busy = false;
let resultFile = null;
let selectedLayerId = layers[0]?.id ?? null;
const logLines = [];
const $ = (id) => document.getElementById(id);

// =====================================================================
// Motor de edición (ffmpeg.wasm)
// =====================================================================
function startEngine() {
  if (engineReady) return engineReady;
  ffmpeg = new FFmpeg();
  ffmpeg.on('log', ({ message }) => { logLines.push(message); if (logLines.length > 400) logLines.shift(); });
  const base = new URL('./vendor/core/', location.href).href;
  engineReady = ffmpeg.load({ coreURL: base + 'ffmpeg-core.js', wasmURL: base + 'ffmpeg-core.wasm' }).then(() => {
    $('engineDot').className = 'dot ok';
    $('engineText').textContent = 'Editor listo';
    updateRenderBtn();
  }).catch((e) => {
    $('engineDot').className = 'dot err';
    $('engineText').textContent = 'No se pudo cargar el editor. Recarga la página.';
    engineReady = null;
    throw e;
  });
  return engineReady;
}

async function run(args) { logLines.length = 0; return ffmpeg.exec(args); }
async function runOrThrow(args, what) {
  const code = await run(args);
  if (code !== 0) { const err = new Error(`Falló: ${what}`); err.log = logLines.slice(-40).join('\n'); throw err; }
}
async function safeDelete(path) { try { await ffmpeg.deleteFile(path); } catch {} }

async function ensureInput(clip) {
  if (clip.inPath) return clip.inPath;
  const dir = `/in${clip.id}`;
  try {
    await ffmpeg.createDir(dir);
    await ffmpeg.mount('WORKERFS', { files: [clip.file] }, dir);
    clip.inPath = `${dir}/${clip.file.name}`;
  } catch {
    const ext = (clip.file.name.split('.').pop() || 'mp4').toLowerCase();
    clip.inPath = `in${clip.id}.${ext}`;
    await ffmpeg.writeFile(clip.inPath, new Uint8Array(await clip.file.arrayBuffer()));
  }
  return clip.inPath;
}

let metaQueue = Promise.resolve();
function readRecordedTime(clip) {
  const p = metaQueue.then(() => readRecordedTimeNow(clip));
  metaQueue = p.catch(() => {});
  return p;
}
async function readRecordedTimeNow(clip) {
  try {
    await engineReady;
    const path = await ensureInput(clip);
    await run(['-hide_banner', '-i', path]);
    const text = logLines.join('\n');
    clip.hdr = /arib-std-b67|smpte2084/i.test(text);
    const apple = text.match(/creationdate\s*:\s*(\d{4})-(\d\d)-(\d\d)T(\d\d):(\d\d)/i);
    if (apple) return { h: +apple[4], m: +apple[5], sortKey: Date.UTC(+apple[1], +apple[2] - 1, +apple[3], +apple[4], +apple[5]) };
    const ct = text.match(/creation_time\s*:\s*(\S+)/);
    if (ct) {
      const d = new Date(ct[1]);
      if (!isNaN(d) && d.getFullYear() > 2000) return { h: d.getHours(), m: d.getMinutes(), sortKey: d.getTime() };
    }
  } catch {}
  const d = new Date(clip.file.lastModified || Date.now());
  return { h: d.getHours(), m: d.getMinutes(), sortKey: d.getTime(), guess: true };
}

function formatTime({ h, m }) {
  let mm = Math.round(m / 5) * 5, hh = h;
  if (mm === 60) { mm = 0; hh = (hh + 1) % 24; }
  const h12 = hh % 12 === 0 ? 12 : hh % 12;
  return `${h12}:${String(mm).padStart(2, '0')}${hh < 12 ? 'am' : 'pm'}`;
}

// =====================================================================
// Análisis de movimiento (lo hace Safari: rápido)
// =====================================================================
function waitEvent(el, ev) {
  return new Promise((res, rej) => {
    const ok = () => { cleanup(); res(); };
    const bad = () => { cleanup(); rej(new Error('video error')); };
    const cleanup = () => { el.removeEventListener(ev, ok); el.removeEventListener('error', bad); };
    el.addEventListener(ev, ok, { once: true }); el.addEventListener('error', bad, { once: true });
  });
}
async function seek(video, t) {
  if (Math.abs(video.currentTime - t) < 0.001 && video.readyState >= 2) return;
  const p = waitEvent(video, 'seeked');
  video.currentTime = t;
  await Promise.race([p, new Promise((r) => setTimeout(r, 1500))]);
}

async function analyzeClip(clip) {
  const v = document.createElement('video');
  v.muted = true; v.playsInline = true; v.preload = 'auto';
  v.src = clip.url;
  await waitEvent(v, 'loadedmetadata');
  clip.duration = v.duration;
  clip.vw = v.videoWidth; clip.vh = v.videoHeight;
  try { await v.play(); v.pause(); } catch {}
  const sw = 36, sh = 64;
  const c = document.createElement('canvas'); c.width = sw; c.height = sh;
  const ctx = c.getContext('2d', { willReadFrequently: true });
  const step = Math.max(0.15, clip.duration / 60);
  const samples = [];
  let prev = null;
  for (let t = 0; t <= clip.duration - 0.05; t += step) {
    await seek(v, t);
    ctx.drawImage(v, 0, 0, sw, sh);
    const d = ctx.getImageData(0, 0, sw, sh).data;
    const g = new Float32Array(sw * sh);
    for (let i = 0; i < g.length; i++) g[i] = d[i * 4] * 0.3 + d[i * 4 + 1] * 0.59 + d[i * 4 + 2] * 0.11;
    let mean = 0, changed = 0;
    if (prev) {
      for (let i = 0; i < g.length; i++) { const df = Math.abs(g[i] - prev[i]); mean += df; if (df > 22) changed++; }
      mean /= g.length; changed /= g.length;
    }
    samples.push({ t, mean, changed });
    prev = g;
  }
  clip.samples = samples;
  clip.activity = samples.length > 1 ? samples.slice(1).reduce((a, s) => a + s.mean, 0) / (samples.length - 1) : 0;
  clip.video = v;
}

const speed = () => (settings.slow === '1' ? 0.8 : 1);
const srcLen = () => parseFloat(settings.shotLen) * speed();

function shotCount(clip) {
  if (clip.count && clip.count !== 'auto') return parseInt(clip.count, 10);
  if (clip.count !== 'auto' && settings.shotsPerClip !== 'auto') return parseInt(settings.shotsPerClip, 10);
  const usable = clip.duration - 0.6;
  if (clip.activity < 1.2 || usable < srcLen() * 2.2) return 1;   // plano quieto o muy corto
  return usable < srcLen() * 6 ? 2 : 3;
}

// Puntuación de "acción" de una ventana: mucho movimiento local, poco barrido de cámara.
function windowScore(clip, s, len) {
  let sum = 0;
  for (const p of clip.samples) if (p.t >= s && p.t <= s + len) sum += p.mean * (p.changed > 0.65 ? 0.25 : 1);
  return sum;
}

function pickWindows(clip, len, k, avoid = []) {
  const dur = clip.duration;
  const m0 = Math.min(0.35, dur * 0.1), m1 = Math.min(0.25, dur * 0.08);
  const maxStart = dur - m1 - len;
  if (maxStart <= m0) return [Math.max(0, (dur - len) / 2)];
  const cands = [];
  for (let s = m0; s <= maxStart; s += 0.05) cands.push({ s, v: windowScore(clip, s, len) + 0.001 * (1 - Math.abs((s + len / 2) / dur - 0.5)) });
  cands.sort((a, b) => b.v - a.v);
  const picked = [];
  const gap = Math.max(len * 1.1, 0.3);
  for (const c of cands) {
    if (picked.length >= k) break;
    if (picked.every((p) => Math.abs(p - c.s) >= gap) && avoid.every((p) => Math.abs(p - c.s) >= len)) picked.push(c.s);
  }
  for (const c of cands) { if (picked.length >= k) break; if (!picked.includes(c.s) && picked.every((p) => Math.abs(p - c.s) >= len * 0.5)) picked.push(c.s); }
  return picked.sort((a, b) => a - b).map((s) => Math.round(s * 20) / 20);
}

function chooseStarts(clip) { return pickWindows(clip, srcLen(), shotCount(clip)); }

// =====================================================================
// Línea de tiempo: intro + planos
// =====================================================================
function buildTimeline() {
  const L = parseFloat(settings.shotLen), sp = speed();
  const ready = clips.filter((c) => c.ready);
  const intro = [], body = [];
  ready.forEach((clip) => {
    clip.starts.forEach((s, k) => {
      const len = Math.max(0.15, Math.min(L, (clip.duration - s) / sp));
      body.push({ kind: 'body', clip, start: s, frames: Math.max(2, Math.round(len * FPS)), speed: sp, zoom: settings.zoomAlt === '1' && k % 2 === 1 ? 1.12 : 1 });
    });
  });
  if (settings.intro === '1' && ready.length) {
    const n = settings.introCount === 'auto' ? Math.min(12, Math.max(6, ready.length)) : parseInt(settings.introCount, 10);
    const perClip = new Map();
    for (let i = 0; i < n; i++) { const c = ready[Math.floor((i * ready.length) / n)]; perClip.set(c, (perClip.get(c) || 0) + 1); }
    for (const clip of ready) {
      const k = perClip.get(clip) || 0;
      if (!k) continue;
      const times = pickWindows(clip, INTRO_FRAMES / FPS, k, clip.starts);
      times.forEach((s) => intro.push({ kind: 'intro', clip, start: s, frames: INTRO_FRAMES, speed: 1, zoom: 1 }));
    }
  }
  const shots = [...intro, ...body];
  let f = 0;
  for (const sh of shots) { sh.f0 = f; sh.t0 = f / FPS; f += sh.frames; }
  return { shots, intro, body, totalFrames: f, total: f / FPS, introDur: intro.reduce((a, s) => a + s.frames, 0) / FPS };
}

// Momentos en que aparece cada capa
function layerInstances(tl) {
  const out = [];
  const firstShotOf = (clipId) => tl.body.find((s) => s.clip.id === clipId);
  for (const l of layers) {
    if (l.type === 'clock') {
      const seen = new Set();
      for (const sh of tl.body) {
        if (seen.has(sh.clip.id)) continue;
        seen.add(sh.clip.id);
        const txt = (sh.clip.text || '').trim();
        if (!txt) continue;
        const last = [...tl.body].reverse().find((s) => s.clip.id === sh.clip.id);
        out.push({ layer: l, t0: sh.t0, t1: last.t0 + last.frames / FPS, text: txt, key: `${l.id}-${sh.clip.id}` });
      }
    } else {
      const anchor = l.startClip === 'start' ? null : firstShotOf(l.startClip);
      const t0 = Math.min(tl.total, (anchor ? anchor.t0 : 0) + (l.offset || 0));
      const t1 = Math.min(tl.total, t0 + (l.dur || 3));
      if (t1 - t0 < 0.05) continue;
      if (l.type === 'text' && !(l.text || '').trim()) continue;
      if (l.type === 'photo' && !l.img) continue;
      out.push({ layer: l, t0, t1, text: l.text, key: String(l.id) });
    }
  }
  return out;
}

// =====================================================================
// Animaciones
// =====================================================================
const easeOut = (p) => 1 - Math.pow(1 - p, 3);
const easeOutBack = (p) => { const c1 = 1.70158, c3 = c1 + 1; return 1 + c3 * Math.pow(p - 1, 3) + c1 * Math.pow(p - 1, 2); };

function animState(inst, t) {
  const l = inst.layer, dt = t - inst.t0;
  const f = Math.floor(dt * FPS + 1e-6);
  switch (l.anim) {
    case 'typewriter': {
      if (l.type !== 'text' && l.type !== 'clock') return { key: 'f' };
      const total = Array.from(displayText(l, inst.text)).length;
      const n = Math.min(total, Math.floor(dt * CPS) + 1);
      return { chars: n, key: n >= total ? 'f' : 'c' + n };
    }
    case 'pop': {
      const n = ANIM_LEN.pop * FPS;
      if (f >= n) return { key: 'f' };
      const p = f / n;
      return { scale: Math.max(0.05, easeOutBack(p)), alpha: Math.min(1, p * 2.5), key: 'p' + f };
    }
    case 'fade': {
      const n = ANIM_LEN.fade * FPS;
      if (f >= n) return { key: 'f' };
      return { alpha: easeOut(f / n), key: 'a' + f };
    }
    case 'slide': {
      const n = ANIM_LEN.slide * FPS;
      if (f >= n) return { key: 'f' };
      const p = easeOut(f / n);
      return { dy: (1 - p) * 70, alpha: p, key: 's' + f };
    }
    case 'drag': {
      const n = ANIM_LEN.drag * FPS;
      if (f >= n) return { key: 'f' };
      const tt = f / FPS;
      // 0–0,45 s: la flecha arrastra el texto desde la derecha · 0,45–0,55 s: clic · 0,55–0,85 s: la flecha se va
      if (tt < 0.45) { const p = easeOut(tt / 0.45); return { dx: (1 - p) * W * 0.55, cursor: { dx: 0, dy: 0, s: 1, a: 1 }, key: 'd' + f }; }
      if (tt < 0.55) return { cursor: { dx: 0, dy: 0, s: 0.82, a: 1 }, key: 'd' + f };
      const p = easeOut((tt - 0.55) / 0.3);
      return { cursor: { dx: p * 160, dy: p * 220, s: 1, a: 1 - p }, key: 'd' + f };
    }
    default: return { key: 'f' };
  }
}

function soundEvents(instances) {
  const ev = [];
  let clockCount = 0, prevClock = null;
  for (const inst of instances) {
    const l = inst.layer;
    let kind = l.sound === 'auto' ? AUTO_SOUND[l.anim] || 'click' : l.sound;
    if (kind === 'none') continue;
    if (l.type === 'clock') {
      if (inst.text === prevClock) continue;
      prevClock = inst.text;
      clockCount++;
      if (l.soundPolicy === 'none' || (l.soundPolicy === 'first3' && clockCount > 3)) continue;
    }
    const isText = l.type !== 'photo';
    if (l.anim === 'typewriter' && isText && (kind === 'key' || kind === 'click')) {
      const n = Array.from(displayText(l, inst.text)).length;
      const chars = Array.from(displayText(l, inst.text));
      for (let i = 0; i < n; i++) if (chars[i] !== ' ') ev.push({ t: inst.t0 + i / CPS, kind });
    } else {
      ev.push({ t: inst.t0 + (l.anim === 'drag' ? 0.45 : 0.02), kind });
    }
  }
  return ev;
}

// =====================================================================
// Dibujo de capas (texto, horas, fotos)
// =====================================================================
function displayText(l, text) { const s = (text || '').trim(); return l.upper ? s.toUpperCase() : s; }

function wrapLines(ctx, text, maxW) {
  const words = text.split(/\s+/);
  const lines = [];
  let cur = '';
  for (const w of words) {
    const test = cur ? cur + ' ' + w : w;
    if (ctx.measureText(test).width > maxW && cur) { lines.push(cur); cur = w; } else cur = test;
  }
  if (cur) lines.push(cur);
  return lines;
}

function drawCursor(ctx, x, y, s, a) {
  ctx.save();
  ctx.globalAlpha = a;
  ctx.translate(x, y);
  ctx.scale(s * 1.6, s * 1.6);
  ctx.beginPath();
  ctx.moveTo(0, 0); ctx.lineTo(0, 26); ctx.lineTo(6.5, 20); ctx.lineTo(11, 30); ctx.lineTo(15, 28); ctx.lineTo(10.5, 18.5); ctx.lineTo(19, 18.5); ctx.closePath();
  ctx.fillStyle = '#111'; ctx.strokeStyle = '#fff'; ctx.lineWidth = 2; ctx.lineJoin = 'round';
  ctx.shadowColor = 'rgba(0,0,0,0.3)'; ctx.shadowBlur = 6;
  ctx.fill(); ctx.shadowBlur = 0; ctx.stroke();
  ctx.restore();
}

function isLight(hex) {
  const n = parseInt(hex.slice(1), 16);
  return ((n >> 16) & 255) * 0.3 + ((n >> 8) & 255) * 0.59 + (n & 255) * 0.11 > 140;
}

function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y); ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r); ctx.closePath();
}

// Dibuja una capa en un lienzo de W×H. Devuelve su caja (para poder tocarla y moverla).
function drawLayer(ctx, l, text, st = {}) {
  const cx = l.x * W + (st.dx || 0), cy = l.y * H + (st.dy || 0);
  ctx.save();
  ctx.globalAlpha = st.alpha ?? 1;
  ctx.translate(cx, cy);
  if (st.scale) ctx.scale(st.scale, st.scale);
  let box;
  if (l.type === 'photo') {
    const img = l.img;
    const w = l.scale * W, h = (w * img.height) / img.width;
    const tilt = l.frame === 'tilt' ? -0.07 : 0;
    ctx.rotate(tilt);
    ctx.shadowColor = 'rgba(0,0,0,0.28)'; ctx.shadowBlur = 18; ctx.shadowOffsetY = 6;
    if (l.frame === 'polaroid' || l.frame === 'tilt') {
      const pad = w * 0.05;
      ctx.fillStyle = '#fff';
      ctx.fillRect(-w / 2 - pad, -h / 2 - pad, w + pad * 2, h + pad * 3.5);
      ctx.shadowColor = 'transparent';
      ctx.drawImage(img, -w / 2, -h / 2, w, h);
      box = { w: w + pad * 2, h: h + pad * 4.5 };
    } else if (l.frame === 'border') {
      const pad = 8;
      ctx.fillStyle = '#fff';
      roundRect(ctx, -w / 2 - pad, -h / 2 - pad, w + pad * 2, h + pad * 2, 14); ctx.fill();
      ctx.shadowColor = 'transparent';
      ctx.save(); roundRect(ctx, -w / 2, -h / 2, w, h, 8); ctx.clip(); ctx.drawImage(img, -w / 2, -h / 2, w, h); ctx.restore();
      box = { w: w + 16, h: h + 16 };
    } else {
      ctx.save(); roundRect(ctx, -w / 2, -h / 2, w, h, 18); ctx.fill(); ctx.clip(); ctx.shadowColor = 'transparent'; ctx.drawImage(img, -w / 2, -h / 2, w, h); ctx.restore();
      box = { w, h };
    }
  } else {
    const f = FONTS[l.font] || FONTS.helvetica;
    const txt = displayText(l, text);
    ctx.font = fontCss(f, l.size);
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'left';
    ctx.fillStyle = l.color;
    if (isLight(l.color)) { ctx.shadowColor = 'rgba(0,0,0,0.3)'; ctx.shadowBlur = 8; ctx.shadowOffsetY = 1; }
    const lines = wrapLines(ctx, txt, W * 0.84);
    const lh = l.size * 1.08;
    let remaining = st.chars ?? Infinity;
    let maxW = 0;
    lines.forEach((line, i) => {
      const lw = ctx.measureText(line).width;
      maxW = Math.max(maxW, lw);
      const chars = Array.from(line);
      const vis = chars.slice(0, Math.max(0, remaining)).join('');
      remaining -= chars.length + 1;
      if (vis) ctx.fillText(vis, -lw / 2, (i - (lines.length - 1) / 2) * lh);
    });
    box = { w: maxW, h: lh * lines.length };
  }
  ctx.restore();
  if (st.cursor) drawCursor(ctx, cx + box.w * 0.25 + st.cursor.dx, cy + box.h * 0.1 + st.cursor.dy, st.cursor.s, st.cursor.a);
  return { x: l.x * W - box.w / 2, y: l.y * H - box.h / 2, w: box.w, h: box.h };
}

function renderOverlayState(active, t, out) {
  const c = document.createElement('canvas');
  c.width = out.w; c.height = out.h;
  const ctx = c.getContext('2d');
  ctx.scale(out.w / W, out.h / H);
  for (const inst of active) drawLayer(ctx, inst.layer, inst.text, animState(inst, t));
  return new Promise((res) => c.toBlob(async (b) => res(new Uint8Array(await b.arrayBuffer())), 'image/png'));
}

// =====================================================================
// Sonidos (creados por la app: sin derechos de autor)
// =====================================================================
function noiseBuf(ctx, seconds) {
  const b = ctx.createBuffer(1, Math.max(1, Math.ceil(ctx.sampleRate * seconds)), ctx.sampleRate);
  const d = b.getChannelData(0);
  for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
  return b;
}
function burst(ctx, t, dur, type, freq, q, gain) {
  const n = ctx.createBufferSource(); n.buffer = noiseBuf(ctx, dur);
  const f = ctx.createBiquadFilter(); f.type = type; f.frequency.value = freq; f.Q.value = q;
  const g = ctx.createGain();
  g.gain.setValueAtTime(gain, t); g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  n.connect(f).connect(g).connect(ctx.destination);
  n.start(t); n.stop(t + dur);
}
function tone(ctx, t, freq, dur, gain, type = 'sine', endFreq) {
  const o = ctx.createOscillator(), g = ctx.createGain();
  o.type = type; o.frequency.setValueAtTime(freq, t);
  if (endFreq) o.frequency.exponentialRampToValueAtTime(endFreq, t + dur * 0.8);
  g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(gain, t + 0.005); g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  o.connect(g).connect(ctx.destination); o.start(t); o.stop(t + dur + 0.02);
}

function sfx(ctx, kind, t) {
  switch (kind) {
    case 'pop': tone(ctx, t, 950, 0.12, 0.7, 'sine', 260); break;
    case 'click': burst(ctx, t, 0.03, 'bandpass', 3200, 2, 0.9); break;
    case 'mouse': burst(ctx, t, 0.012, 'bandpass', 2400, 3, 1); burst(ctx, t + 0.075, 0.01, 'bandpass', 2800, 3, 0.6); break;
    case 'key': {
      const r = Math.random();
      burst(ctx, t, 0.018, 'highpass', 1400 + r * 900, 0.8, 0.45 + r * 0.2);
      tone(ctx, t, 160 + r * 40, 0.03, 0.25);
      break;
    }
    case 'whoosh': {
      const dur = 0.45, s = Math.max(0, t - dur * 0.6);
      const n = ctx.createBufferSource(); n.buffer = noiseBuf(ctx, dur);
      const bp = ctx.createBiquadFilter(); bp.type = 'bandpass'; bp.Q.value = 1.2;
      bp.frequency.setValueAtTime(400, s); bp.frequency.exponentialRampToValueAtTime(2800, s + dur * 0.6); bp.frequency.exponentialRampToValueAtTime(900, s + dur);
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.0001, s); g.gain.exponentialRampToValueAtTime(0.35, s + dur * 0.6); g.gain.exponentialRampToValueAtTime(0.0001, s + dur);
      n.connect(bp).connect(g).connect(ctx.destination); n.start(s); n.stop(s + dur);
      break;
    }
    case 'shimmer': [1318.5, 1760, 2637, 3520].forEach((fq, i) => tone(ctx, t + i * 0.035, fq, 0.6, 0.12)); break;
    case 'shutter': burst(ctx, t, 0.04, 'bandpass', 1800, 1, 0.9); burst(ctx, t + 0.09, 0.05, 'bandpass', 1300, 1, 0.7); break;
    case 'ding': tone(ctx, t, 1568, 0.9, 0.3); tone(ctx, t, 3136, 0.5, 0.08); break;
    case 'clink': [2630, 4110, 5890].forEach((fq, i) => tone(ctx, t, fq, 0.55 - i * 0.12, 0.16)); [2630, 4110].forEach((fq) => tone(ctx, t + 0.09, fq * 1.01, 0.35, 0.06)); break;
    case 'bell': tone(ctx, t, 2637, 1.1, 0.18); tone(ctx, t, 5274, 0.6, 0.05); tone(ctx, t + 0.12, 3136, 0.9, 0.12); break;
    case 'bubble': tone(ctx, t, 320, 0.09, 0.5, 'sine', 950); break;
    case 'door': burst(ctx, Math.max(0, t - 0.14), 0.02, 'bandpass', 2600, 4, 0.5); tone(ctx, t, 85, 0.3, 0.9, 'sine', 48); burst(ctx, t, 0.22, 'lowpass', 450, 0.7, 0.8); break;
    case 'pour': {
      const dur = 1.2;
      const n = ctx.createBufferSource(); n.buffer = noiseBuf(ctx, dur);
      const bp = ctx.createBiquadFilter(); bp.type = 'bandpass'; bp.Q.value = 6;
      bp.frequency.setValueAtTime(500, t); bp.frequency.linearRampToValueAtTime(1500, t + dur);
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(0.5, t + 0.1); g.gain.setValueAtTime(0.5, t + dur - 0.2); g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
      n.connect(bp).connect(g).connect(ctx.destination); n.start(t); n.stop(t + dur);
      break;
    }
  }
}

// Sonido elegido para cada clip: suena en su primer trozo (al empezar, a la mitad o al terminar)
function clipSoundEvents(tl) {
  const ev = [];
  for (const clip of clips) {
    if (!clip.sfx || clip.sfx === 'none') continue;
    const shotsOf = tl.body.filter((s) => s.clip === clip);
    if (!shotsOf.length) continue;
    const t0 = shotsOf[0].t0, last = shotsOf[shotsOf.length - 1], t1 = last.t0 + last.frames / FPS;
    if (clip.sfx === 'typing') {
      for (let t = t0 + 0.03; t < t1 - 0.05; t += 0.07 + Math.random() * 0.06) ev.push({ t, kind: 'key' });
    } else if (clip.sfx === 'pour') {
      ev.push({ t: t0, kind: 'pour' });
    } else {
      const when = clip.sfxWhen || 'start';
      const t = when === 'start' ? t0 + 0.02 : when === 'middle' ? (t0 + t1) / 2 : Math.max(t0, t1 - 0.12);
      ev.push({ t, kind: clip.sfx });
    }
  }
  return ev;
}

function previewClipSound(clip) {
  const ctx = audioCtx();
  const t = ctx.currentTime + 0.05;
  if (clip.sfx === 'typing') for (let i = 0; i < 10; i++) sfx(ctx, 'key', t + i * 0.09);
  else if (clip.sfx && clip.sfx !== 'none') sfx(ctx, clip.sfx, t);
}

async function renderFx(total, events) {
  const ctx = new OfflineAudioContext(2, Math.ceil(SR * (total + 0.5)), SR);
  for (const e of events) if (e.t < total) sfx(ctx, e.kind, Math.max(0, e.t));
  return encodeWav(await ctx.startRendering());
}

function encodeWav(buf) {
  const ch = buf.numberOfChannels, len = buf.length;
  const out = new DataView(new ArrayBuffer(44 + len * ch * 2));
  const ws = (o, s) => { for (let i = 0; i < s.length; i++) out.setUint8(o + i, s.charCodeAt(i)); };
  ws(0, 'RIFF'); out.setUint32(4, 36 + len * ch * 2, true); ws(8, 'WAVE'); ws(12, 'fmt ');
  out.setUint32(16, 16, true); out.setUint16(20, 1, true); out.setUint16(22, ch, true);
  out.setUint32(24, buf.sampleRate, true); out.setUint32(28, buf.sampleRate * ch * 2, true);
  out.setUint16(32, ch * 2, true); out.setUint16(34, 16, true); ws(36, 'data'); out.setUint32(40, len * ch * 2, true);
  const chans = [...Array(ch)].map((_, i) => buf.getChannelData(i));
  let o = 44;
  for (let i = 0; i < len; i++) for (let c = 0; c < ch; c++) {
    const s = Math.max(-1, Math.min(1, chans[c][i]));
    out.setInt16(o, s < 0 ? s * 0x8000 : s * 0x7fff, true); o += 2;
  }
  return new Uint8Array(out.buffer);
}

let liveAudio = null;
function audioCtx() { liveAudio = liveAudio || new (window.AudioContext || window.webkitAudioContext)(); return liveAudio; }

// =====================================================================
// Lista de clips
// =====================================================================
async function addFiles(files) {
  const list = [...files].filter((f) => f.type.startsWith('video/') || /\.(mov|mp4|m4v)$/i.test(f.name));
  for (const file of list) {
    const clip = { id: nextClipId++, file, url: URL.createObjectURL(file), text: '', starts: [], ready: false };
    clips.push(clip);
    renderClipList();
    try {
      await analyzeClip(clip);
      clip.starts = chooseStarts(clip);
      clip.ready = true;
    } catch { clip.error = 'No se pudo leer este vídeo'; }
    renderClipList();
    renderLayerUI();
    readRecordedTime(clip).then((t) => {
      clip.time = t;
      if (!clip.textEdited) clip.text = formatTime(t);
      renderClipList();
      drawStage();
    });
  }
}

function hasClock() { return layers.some((l) => l.type === 'clock'); }

function renderClipList() {
  const ul = $('clipList');
  ul.innerHTML = '';
  $('listTools').hidden = clips.length < 2;
  clips.forEach((clip, idx) => {
    const li = document.createElement('li');
    li.className = 'clip';
    const canvas = document.createElement('canvas');
    li.appendChild(canvas);
    const meta = document.createElement('div');
    meta.className = 'meta';
    const name = document.createElement('div');
    name.className = 'name';
    name.textContent = clip.error ? `⚠︎ ${clip.error}` : clip.ready ? `Clip ${idx + 1} · ${clip.duration.toFixed(1)} s · ${clip.starts.length} ${clip.starts.length === 1 ? 'trozo' : 'trozos'} · ${qualityName(clip)}` : `Clip ${idx + 1} · analizando…`;
    meta.appendChild(name);
    if (clip.ready && Math.min(clip.vw, clip.vh) < 1000) meta.appendChild(el('div', { className: 'name', style: 'color:var(--danger);white-space:normal', textContent: 'Este clip llegó en baja calidad. Mira el consejo de abajo del todo.' }));
    if (clip.hdr) meta.appendChild(el('div', { className: 'name', style: 'white-space:normal', textContent: 'Vídeo HDR: los colores pueden verse algo más apagados.' }));
    if (hasClock()) {
      const inp = document.createElement('input');
      inp.type = 'text'; inp.value = clip.text; inp.maxLength = 40; inp.placeholder = 'Hora o texto de este clip';
      inp.addEventListener('input', () => { clip.text = inp.value; clip.textEdited = true; drawStage(); });
      meta.appendChild(inp);
    }
    if (clip.ready) {
      const opts = el('div', { className: 'clip-opts' });
      const cnt = el('div', { className: 'mini-seg' });
      const cur = clip.count || 'global';
      [['global', 'Auto'], ['1', '1'], ['2', '2'], ['3', '3'], ['4', '4']].forEach(([v, t]) => {
        const b = el('button', { textContent: t });
        b.setAttribute('aria-pressed', String(cur === v));
        b.onclick = () => { clip.count = v === 'global' ? undefined : v; clip.starts = chooseStarts(clip); renderClipList(); drawStage(); };
        cnt.appendChild(b);
      });
      opts.append(el('span', { className: 'mini-label', textContent: 'Trozos' }), cnt);
      const snd = el('select', { className: 'mini-select' });
      for (const [v, t] of Object.entries(CLIP_SOUNDS)) { const o = el('option', { value: v, textContent: t }); if ((clip.sfx || 'none') === v) o.selected = true; snd.appendChild(o); }
      const when = el('select', { className: 'mini-select' });
      for (const [v, t] of Object.entries(CLIP_SOUND_WHEN)) { const o = el('option', { value: v, textContent: t }); if ((clip.sfxWhen || 'start') === v) o.selected = true; when.appendChild(o); }
      const play = el('button', { className: 'icon-btn', textContent: '▶︎', ariaLabel: 'Escuchar sonido' });
      const syncWhen = () => { when.hidden = !clip.sfx || clip.sfx === 'none' || clip.sfx === 'typing' || clip.sfx === 'pour'; play.hidden = !clip.sfx || clip.sfx === 'none'; };
      snd.onchange = () => { clip.sfx = snd.value; syncWhen(); previewClipSound(clip); };
      when.onchange = () => { clip.sfxWhen = when.value; };
      play.onclick = () => previewClipSound(clip);
      syncWhen();
      opts.append(el('span', { className: 'mini-label', textContent: 'Sonido' }), el('div', { className: 'snd-row' }, [snd, when, play]));
      meta.appendChild(opts);
      const det = document.createElement('details');
      const sum = document.createElement('summary');
      sum.textContent = 'Ajustar trozos';
      det.appendChild(sum);
      const len = srcLen();
      clip.starts.forEach((s, si) => {
        const lab = document.createElement('label');
        lab.className = 'small';
        const span = document.createElement('span');
        const lbl = () => `Trozo ${si + 1}: desde ${clip.starts[si].toFixed(2)} s`;
        span.textContent = lbl();
        const r = document.createElement('input');
        r.type = 'range'; r.min = 0; r.max = Math.max(0, clip.duration - len).toFixed(2); r.step = 0.05; r.value = s;
        r.addEventListener('input', () => { clip.starts[si] = parseFloat(r.value); span.textContent = lbl(); drawThumb(clip, canvas, clip.starts[si] + len / 2); });
        lab.append(span, r);
        det.appendChild(lab);
      });
      meta.appendChild(det);
      drawThumb(clip, canvas, (clip.starts[0] || 0) + len / 2);
    }
    li.appendChild(meta);
    const tools = document.createElement('div');
    tools.className = 'tools';
    const mk = (txt, cls, fn, label) => { const b = document.createElement('button'); b.className = 'icon-btn ' + cls; b.textContent = txt; b.setAttribute('aria-label', label); b.onclick = fn; return b; };
    tools.append(
      mk('↑', '', () => { if (idx > 0) { [clips[idx - 1], clips[idx]] = [clips[idx], clips[idx - 1]]; renderClipList(); renderLayerUI(); } }, 'Subir'),
      mk('↓', '', () => { if (idx < clips.length - 1) { [clips[idx + 1], clips[idx]] = [clips[idx], clips[idx + 1]]; renderClipList(); renderLayerUI(); } }, 'Bajar'),
      mk('✕', 'del', () => removeClip(clip), 'Quitar'),
    );
    li.appendChild(tools);
    ul.appendChild(li);
  });
  updateRenderBtn();
}

async function drawThumb(clip, canvas, t) {
  const v = clip.video;
  if (!v) return;
  await seek(v, Math.min(t, clip.duration - 0.05));
  canvas.width = 128; canvas.height = 228;
  drawCover(canvas.getContext('2d'), v, canvas.width, canvas.height, 1);
}

function qualityName(clip) {
  const s = Math.min(clip.vw, clip.vh);
  return s >= 2000 ? '4K' : s >= 1000 ? '1080p' : s >= 700 ? '720p' : `${s}p`;
}

function drawCover(ctx, v, cw, ch, zoom) {
  if (settings.fit === 'contain') { ctx.fillStyle = '#000'; ctx.fillRect(0, 0, cw, ch); }
  const r = (settings.fit === 'contain' ? Math.min(cw / v.videoWidth, ch / v.videoHeight) : Math.max(cw / v.videoWidth, ch / v.videoHeight) * zoom);
  const dw = v.videoWidth * r, dh = v.videoHeight * r;
  ctx.drawImage(v, (cw - dw) / 2, (ch - dh) / 2, dw, dh);
}

async function removeClip(clip) {
  clips = clips.filter((c) => c !== clip);
  URL.revokeObjectURL(clip.url);
  layers.forEach((l) => { if (l.startClip === clip.id) l.startClip = 'start'; });
  if (clip.inPath && ffmpeg) {
    if (clip.inPath.startsWith('/in')) { try { await ffmpeg.unmount(`/in${clip.id}`); await ffmpeg.deleteDir(`/in${clip.id}`); } catch {} }
    else await safeDelete(clip.inPath);
  }
  renderClipList();
  renderLayerUI();
}

function updateRenderBtn() {
  $('renderBtn').disabled = !(clips.some((c) => c.ready) && !busy && ffmpeg && engineReady);
}

function setupSegments() {
  document.querySelectorAll('.seg[data-key]').forEach((seg) => {
    const key = seg.dataset.key;
    const sync = () => seg.querySelectorAll('button').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.v === settings[key])));
    seg.addEventListener('click', (e) => {
      const b = e.target.closest('button');
      if (!b) return;
      settings[key] = b.dataset.v;
      save(); sync();
      if (['shotLen', 'shotsPerClip', 'slow'].includes(key)) {
        clips.forEach((c) => { if (c.ready) c.starts = chooseStarts(c); });
        renderClipList();
      }
      drawStage();
    });
    sync();
  });
}

// =====================================================================
// Editor de textos y fotos
// =====================================================================
const stage = $('stage');
const stageCtx = stage.getContext('2d');
let stageBg = null;        // fotograma de fondo
let stageBgKey = '';
let stageBoxes = [];
let stageAnim = null;

function selectedLayer() { return layers.find((l) => l.id === selectedLayerId) || null; }

function layerLabel(l) {
  if (l.type === 'photo') return '🖼 Foto';
  if (l.type === 'clock') return '🕒 Horas';
  return '𝐓 ' + (l.text || 'Texto');
}

function renderLayerUI() {
  const chips = $('layerChips');
  chips.innerHTML = '';
  for (const l of layers) {
    const b = document.createElement('button');
    b.className = 'chip';
    b.textContent = layerLabel(l);
    b.setAttribute('aria-pressed', String(l.id === selectedLayerId));
    b.onclick = () => { selectedLayerId = l.id; renderLayerUI(); };
    chips.appendChild(b);
  }
  $('addClock').hidden = hasClock();
  renderEditor();
  drawStage();
}

function el(tag, props = {}, children = []) {
  const e = document.createElement(tag);
  Object.assign(e, props);
  for (const c of [].concat(children)) if (c) e.append(c);
  return e;
}
function label(text) { return el('span', { className: 'opt-label', textContent: text }); }

function segControl(options, value, onChange) {
  const seg = el('div', { className: 'seg' });
  for (const [v, txt] of Object.entries(options)) {
    const b = el('button', { textContent: txt });
    b.setAttribute('aria-pressed', String(String(value) === String(v)));
    b.onclick = () => { onChange(v); seg.querySelectorAll('button').forEach((x) => x.setAttribute('aria-pressed', String(x === b))); };
    seg.appendChild(b);
  }
  return seg;
}

function selectControl(options, value, onChange) {
  const s = el('select');
  for (const [v, txt] of Object.entries(options)) {
    const o = el('option', { value: v, textContent: txt });
    if (String(v) === String(value)) o.selected = true;
    s.appendChild(o);
  }
  s.onchange = () => onChange(s.value);
  return s;
}

function rangeControl(min, max, step, value, fmt, onInput) {
  const wrap = el('div');
  const out = el('span', { className: 'hint', textContent: fmt(value) });
  const r = el('input', { type: 'range', min, max, step, value });
  r.oninput = () => { const v = parseFloat(r.value); out.textContent = fmt(v); onInput(v); };
  wrap.append(r, out);
  return wrap;
}

function changed() { save(); drawStage(); }

function renderEditor() {
  const box = $('editor');
  const l = selectedLayer();
  box.innerHTML = '';
  if (!l) { box.hidden = true; return; }
  box.hidden = false;

  if (l.type === 'text') {
    const inp = el('input', { className: 'text-input', type: 'text', value: l.text, maxLength: 80, placeholder: 'Escribe tu texto' });
    inp.oninput = () => { l.text = inp.value; changed(); const chip = $('layerChips').children[layers.indexOf(l)]; if (chip) chip.textContent = layerLabel(l); };
    box.append(el('span', { className: 'opt-label first', textContent: 'Texto' }), inp);
  }
  if (l.type === 'clock') {
    box.append(el('p', { className: 'hint', style: 'margin-top:0', textContent: 'Las horas salen solas de cuándo grabaste cada clip. Puedes cambiarlas en la lista de clips.' }));
  }

  if (l.type === 'photo') {
    box.append(label('Tamaño'), rangeControl(0.2, 0.95, 0.01, l.scale, (v) => `${Math.round(v * 100)} %`, (v) => { l.scale = v; changed(); }));
    box.append(label('Marco'), segControl({ round: 'Redondeada', border: 'Borde', polaroid: 'Polaroid', tilt: 'Inclinada' }, l.frame, (v) => { l.frame = v; changed(); }));
  } else {
    const grid = el('div', { className: 'font-grid' });
    for (const [k, f] of Object.entries(FONTS)) {
      const b = el('button', { textContent: f.label });
      b.style.fontFamily = f.family; b.style.fontStyle = f.style || 'normal'; b.style.fontWeight = f.weight;
      b.setAttribute('aria-pressed', String(l.font === k));
      b.onclick = () => { l.font = k; grid.querySelectorAll('button').forEach((x) => x.setAttribute('aria-pressed', String(x === b))); changed(); };
      grid.appendChild(b);
    }
    box.append(label('Letra'), grid);

    const sw = el('div', { className: 'swatches' });
    const syncSw = () => sw.querySelectorAll('.swatch').forEach((x) => x.setAttribute('aria-pressed', String(x.dataset.c === l.color)));
    for (const c of COLORS) {
      const b = el('button', { className: 'swatch' });
      b.dataset.c = c; b.style.background = c; b.setAttribute('aria-label', c);
      b.onclick = () => { l.color = c; picker.value = c; syncSw(); changed(); };
      sw.appendChild(b);
    }
    const picker = el('input', { type: 'color', value: l.color });
    picker.oninput = () => { l.color = picker.value; syncSw(); changed(); };
    sw.appendChild(picker);
    syncSw();
    box.append(label('Color'), sw);

    box.append(label('Tamaño'), rangeControl(18, 110, 1, l.size, (v) => `${v}`, (v) => { l.size = v; changed(); }));
    box.append(label('Mayúsculas'), segControl({ 1: 'SÍ', 0: 'no' }, l.upper ? 1 : 0, (v) => { l.upper = v === '1'; changed(); }));
  }

  box.append(label('Animación'), selectControl(ANIMS, l.anim, (v) => { l.anim = v; changed(); }));
  box.append(label('Sonido al aparecer'), selectControl(SOUNDS, l.sound, (v) => { l.sound = v; changed(); }));
  if (l.type === 'clock') {
    box.append(label('¿En qué horas suena?'), segControl({ first3: 'Solo las 3 primeras', all: 'Todas', none: 'Ninguna' }, l.soundPolicy, (v) => { l.soundPolicy = v; changed(); }));
  } else {
    const opts = { start: 'Al principio (intro)' };
    clips.filter((c) => c.ready).forEach((c) => { opts[c.id] = `En el clip ${clips.indexOf(c) + 1}`; });
    box.append(label('¿Cuándo aparece?'), selectControl(opts, l.startClip, (v) => { l.startClip = v === 'start' ? 'start' : parseInt(v, 10); changed(); }));
    const two = el('div', { className: 'two' });
    two.append(
      el('div', {}, [label('Retraso'), rangeControl(0, 4, 0.1, l.offset || 0, (v) => `${v.toFixed(1)} s`, (v) => { l.offset = v; changed(); })]),
      el('div', {}, [label('Duración'), rangeControl(0.5, 10, 0.1, l.dur || 3, (v) => `${v.toFixed(1)} s`, (v) => { l.dur = v; changed(); })]),
    );
    box.append(two);
  }

  const actions = el('div', { className: 'row', style: 'margin-top:14px' });
  const play = el('button', { className: 'ghost', textContent: '▶︎ Ver animación' });
  play.onclick = () => playLayerPreview(l);
  const del = el('button', { className: 'ghost danger', textContent: 'Eliminar' });
  del.onclick = () => { layers = layers.filter((x) => x !== l); selectedLayerId = layers[0]?.id ?? null; save(); renderLayerUI(); renderClipList(); };
  actions.append(play, del);
  if (l.type === 'text') {
    const reset = el('button', { className: 'ghost', textContent: 'Restaurar plantilla' });
    reset.onclick = () => { if (confirm('¿Volver a los textos de ejemplo?')) { layers = [...layers.filter((x) => x.type === 'photo'), ...defaultLayers()]; selectedLayerId = layers[0]?.id; save(); renderLayerUI(); renderClipList(); } };
    actions.append(reset);
  }
  box.append(actions);
}

// Momento de la vista previa: cuando aparece la capa elegida
function previewInfo() {
  let tl = buildTimeline();
  if (!tl.shots.length) tl = { ...tl, total: 10 };   // sin clips: vista previa de 10 s
  const inst = layerInstances(tl);
  const l = selectedLayer();
  let t = 0.5;
  const mine = l && inst.find((i) => i.layer === l);
  if (mine) t = Math.min(mine.t1 - 0.01, mine.t0 + 0.9);
  else if (!l || l.type === 'clock') t = tl.body[0]?.t0 + 0.1 || 0.5;
  return { tl, inst, t, mine };
}

async function drawStage(state) {
  const { tl, inst, t, mine } = previewInfo();
  const scale = stage.width / W;
  // Fondo: el fotograma del vlog en ese momento
  const sh = tl.shots.find((s) => t >= s.t0 && t < s.t0 + s.frames / FPS);
  const key = sh ? `${sh.clip.id}:${sh.start}:${sh.zoom}` : 'none';
  if (key !== stageBgKey) {
    stageBgKey = key;
    stageBg = document.createElement('canvas');
    stageBg.width = stage.width; stageBg.height = stage.height;
    const bctx = stageBg.getContext('2d');
    if (sh && sh.clip.video) {
      await seek(sh.clip.video, Math.min(sh.start + 0.05, sh.clip.duration - 0.05));
      drawCover(bctx, sh.clip.video, stageBg.width, stageBg.height, sh.zoom);
    } else {
      const g = bctx.createLinearGradient(0, 0, 0, stageBg.height);
      g.addColorStop(0, '#7d6b5e'); g.addColorStop(1, '#3a312b');
      bctx.fillStyle = g; bctx.fillRect(0, 0, stageBg.width, stageBg.height);
    }
  }
  stageCtx.setTransform(1, 0, 0, 1, 0, 0);
  stageCtx.clearRect(0, 0, stage.width, stage.height);
  stageCtx.drawImage(stageBg, 0, 0);
  stageCtx.setTransform(scale, 0, 0, scale, 0, 0);
  stageBoxes = [];
  const active = inst.filter((i) => t >= i.t0 && t < i.t1);
  // si la capa elegida no está activa (p. ej. sin clips), se dibuja igualmente
  const l = selectedLayer();
  if (l && !active.some((i) => i.layer === l)) {
    const demo = l.type === 'clock' ? '6:30am' : l.text;
    if (l.type !== 'photo' || l.img) active.push({ layer: l, t0: t, t1: t + 1, text: demo });
  }
  for (const i of active) {
    const st = state && state.layer === i.layer ? state.st : {};
    const b = drawLayer(stageCtx, i.layer, i.text, st);
    stageBoxes.push({ layer: i.layer, ...b });
  }
  const sel = stageBoxes.find((b) => b.layer === l);
  if (sel && !state) {
    stageCtx.strokeStyle = 'rgba(255,255,255,0.9)'; stageCtx.setLineDash([10, 8]); stageCtx.lineWidth = 3;
    stageCtx.strokeRect(sel.x - 10, sel.y - 8, sel.w + 20, sel.h + 16);
    stageCtx.setLineDash([]);
  }
}

function playLayerPreview(l) {
  if (stageAnim) cancelAnimationFrame(stageAnim);
  const { inst } = previewInfo();
  const mine = inst.find((i) => i.layer === l) || { layer: l, t0: 0, t1: 3, text: l.type === 'clock' ? '6:30am' : l.text };
  const fake = { ...mine, t0: 0 };
  const ctx = audioCtx();
  const t0Audio = ctx.currentTime + 0.05;
  for (const e of soundEvents([fake])) sfx(ctx, e.kind, t0Audio + e.t);
  const start = performance.now();
  const dur = Math.min(2.5, Math.max(1, (mine.t1 - mine.t0)));
  const step = () => {
    const t = (performance.now() - start) / 1000;
    drawStage({ layer: l, st: animState(fake, t) });
    if (t < dur) stageAnim = requestAnimationFrame(step); else { stageAnim = null; drawStage(); }
  };
  step();
}

// Arrastrar capas con el dedo
let drag = null;
function stagePoint(e) {
  const r = stage.getBoundingClientRect();
  return { x: ((e.clientX - r.left) / r.width) * W, y: ((e.clientY - r.top) / r.height) * H };
}
stage.addEventListener('pointerdown', (e) => {
  const p = stagePoint(e);
  const hit = [...stageBoxes].reverse().find((b) => p.x >= b.x - 20 && p.x <= b.x + b.w + 20 && p.y >= b.y - 20 && p.y <= b.y + b.h + 20);
  const target = hit ? hit.layer : selectedLayer();
  if (!target) return;
  if (hit && hit.layer.id !== selectedLayerId) { selectedLayerId = hit.layer.id; renderLayerUI(); }
  drag = { layer: target, ox: target.x * W - p.x, oy: target.y * H - p.y, raf: 0 };
  if (!hit) { target.x = p.x / W; target.y = p.y / H; drag.ox = 0; drag.oy = 0; drawStage(); }
  stage.setPointerCapture(e.pointerId);
});
stage.addEventListener('pointermove', (e) => {
  if (!drag) return;
  const p = stagePoint(e);
  drag.layer.x = Math.min(0.95, Math.max(0.05, (p.x + drag.ox) / W));
  drag.layer.y = Math.min(0.95, Math.max(0.05, (p.y + drag.oy) / H));
  if (!drag.raf) drag.raf = requestAnimationFrame(() => { if (drag) drag.raf = 0; drawStage(); });
});
const endDrag = () => { if (drag) { drag = null; save(); drawStage(); } };
stage.addEventListener('pointerup', endDrag);
stage.addEventListener('pointercancel', endDrag);

async function addPhotos(files) {
  for (const file of files) {
    try {
      const img = await createImageBitmap(file);
      const n = layers.filter((l) => l.type === 'photo').length;
      const l = { id: nextLayerId++, type: 'photo', img, scale: 0.42, frame: 'border', x: n % 2 ? 0.66 : 0.34, y: n % 2 ? 0.3 : 0.68, anim: 'pop', sound: 'auto', startClip: clips.find((c) => c.ready)?.id ?? 'start', offset: 0, dur: 1.6 };
      layers.push(l);
      selectedLayerId = l.id;
    } catch { alert('No se pudo abrir esa foto'); }
  }
  renderLayerUI();
}

// =====================================================================
// Creación del vídeo
// =====================================================================
function setProgress(frac, text) {
  $('progress').style.display = 'block';
  $('progressText').style.display = 'block';
  $('progress').firstElementChild.style.width = `${Math.round(frac * 100)}%`;
  $('progressText').textContent = text;
}

// Misma resolución que tus clips (hasta 1080×1920). «Rápida» = 720p.
function outputSize() {
  if (settings.quality === 'fast') return { w: 720, h: 1280, crf: '20', preset: 'ultrafast' };
  const ready = clips.filter((c) => c.ready && c.vw);
  const short = ready.length ? Math.max(...ready.map((c) => Math.min(c.vw, c.vh))) : 1080;
  const w = Math.max(720, Math.min(1080, Math.round(short / 2) * 2));
  return { w, h: Math.round((w * 16) / 9 / 2) * 2, crf: '16', preset: 'superfast' };
}

async function renderOnce() {
  const temp = [];
  try {
    setProgress(0, 'Preparando…');
    await engineReady;
    await fontsLoaded;
    const tl = buildTimeline();
    if (!tl.shots.length) throw new Error('Añade al menos un clip.');
    const { shots, total } = tl;
    const out = outputSize();
    const look = LOOKS[settings.look] || '';
    const wantOrig = settings.origAudio !== 'off';
    const vol = settings.origAudio === 'low' ? 0.3 : 0.9;
    const steps = shots.length + 2;
    const instances = layerInstances(tl);
    const pngCache = new Map();

    // Textos y fotos de un plano → lista de imágenes con su duración
    async function overlayFor(sh, i) {
      const runs = [];
      let prevKey = null;
      for (let f = sh.f0; f < sh.f0 + sh.frames; f++) {
        const t = f / FPS;
        const active = instances.filter((x) => t >= x.t0 - 1e-6 && t < x.t1 - 1e-6);
        const key = active.map((x) => `${x.key}:${animState(x, t).key}`).join('|');
        if (key === prevKey) runs[runs.length - 1].frames++;
        else { runs.push({ key, t, active, frames: 1 }); prevKey = key; }
      }
      if (runs.length === 1 && runs[0].key === '') return null;
      const lines = ['ffconcat version 1.0'];
      for (const r of runs) {
        if (!pngCache.has(r.key)) {
          const name = `o${pngCache.size}.png`;
          await ffmpeg.writeFile(name, await renderOverlayState(r.active, r.t, out));
          temp.push(name);
          pngCache.set(r.key, name);
        }
        lines.push(`file '${pngCache.get(r.key)}'`, `duration ${(r.frames / FPS).toFixed(6)}`);
      }
      lines.push(`file '${pngCache.get(runs[runs.length - 1].key)}'`);
      const name = `ovl${i}.txt`;
      await ffmpeg.writeFile(name, lines.join('\n'));
      temp.push(name);
      return name;
    }

    // 1) Cada plano se comprime UNA sola vez, ya con sus textos y fotos
    for (let i = 0; i < shots.length; i++) {
      const sh = shots[i];
      const label = sh.kind === 'intro' ? `Intro: flash ${i + 1}` : `Plano ${i + 1} de ${shots.length}`;
      setProgress(i / steps, `${label}…`);
      const onProg = ({ progress }) => { if (progress >= 0 && progress <= 1) setProgress((i + progress) / steps, `${label}…`); };
      const input = await ensureInput(sh.clip);
      const srcDur = ((sh.frames / FPS) * sh.speed + 0.15).toFixed(3);
      const even = (x) => Math.round(x / 2) * 2;
      const fill = settings.fit === 'contain'
        ? `scale=${out.w}:${out.h}:force_original_aspect_ratio=decrease:flags=bicubic,pad=${out.w}:${out.h}:(ow-iw)/2:(oh-ih)/2:color=black`
        : `scale=${even(out.w * sh.zoom)}:${even(out.h * sh.zoom)}:force_original_aspect_ratio=increase:flags=bicubic,crop=${out.w}:${out.h}`;
      let fc = `[0:v]${fill},setsar=1,${look ? look + ',' : ''}setpts=(PTS-STARTPTS)/${sh.speed},fps=${FPS}`;
      const args = ['-hide_banner', '-ss', sh.start.toFixed(3), '-t', srcDur, '-i', input];
      const ovl = await overlayFor(sh, i);
      if (ovl) {
        args.push('-f', 'concat', '-safe', '0', '-i', ovl);
        fc += `[v];[1:v]fps=${FPS},format=rgba[ov];[v][ov]overlay=0:0:eof_action=pass:format=auto,format=yuv420p[o]`;
      } else fc += ',format=yuv420p[o]';
      args.push('-filter_complex', fc, '-map', '[o]', '-frames:v', String(sh.frames), '-an',
        '-c:v', 'libx264', '-preset', out.preset, '-crf', out.crf, '-r', String(FPS), '-video_track_timescale', '15360', `shot${i}.mp4`);
      ffmpeg.on('progress', onProg);
      try { await runOrThrow(args, label); } finally { ffmpeg.off('progress', onProg); }
      temp.push(`shot${i}.mp4`);
      if (wantOrig) {
        const a = `a${i}.wav`, dur = (sh.frames / FPS).toFixed(3);
        const af = `${sh.speed !== 1 ? `atempo=${sh.speed},` : ''}volume=${vol},apad`;
        const code = await run(['-hide_banner', '-ss', sh.start.toFixed(3), '-t', srcDur, '-i', input, '-vn', '-af', af, '-t', dur, '-ar', String(SR), '-ac', '2', a]);
        if (code !== 0) await runOrThrow(['-hide_banner', '-f', 'lavfi', '-i', `anullsrc=r=${SR}:cl=stereo`, '-t', dur, a], 'silencio');
        temp.push(a);
      }
    }

    // 2) Unir planos (sin volver a comprimir)
    setProgress(shots.length / steps, 'Uniendo los planos…');
    await ffmpeg.writeFile('list.txt', shots.map((_, i) => `file 'shot${i}.mp4'`).join('\n'));
    temp.push('list.txt');
    await runOrThrow(['-hide_banner', '-f', 'concat', '-safe', '0', '-i', 'list.txt', '-c', 'copy', 'video.mp4'], 'unir planos');
    temp.push('video.mp4');

    // 3) Sonidos
    setProgress((shots.length + 1) / steps, 'Añadiendo sonidos…');
    const events = [...soundEvents(instances), ...clipSoundEvents(tl)];
    if (settings.whoosh === '1') tl.body.forEach((s) => { if (s.t0 > 0) events.push({ t: s.t0, kind: 'whoosh' }); });
    await ffmpeg.writeFile('fx.wav', await renderFx(total, events));
    temp.push('fx.wav');
    const args = ['-hide_banner', '-i', 'video.mp4', '-i', 'fx.wav'];
    if (wantOrig) {
      await ffmpeg.writeFile('alist.txt', shots.map((_, i) => `file 'a${i}.wav'`).join('\n'));
      temp.push('alist.txt');
      await runOrThrow(['-hide_banner', '-f', 'concat', '-safe', '0', '-i', 'alist.txt', '-c', 'copy', 'orig.wav'], 'unir audio');
      temp.push('orig.wav');
      args.push('-i', 'orig.wav', '-filter_complex', '[1:a][2:a]amix=inputs=2:duration=first:normalize=0[a]', '-map', '0:v', '-map', '[a]');
    } else args.push('-map', '0:v', '-map', '1:a');
    // El vídeo se copia tal cual: no se vuelve a comprimir
    args.push('-c:v', 'copy', '-c:a', 'aac', '-b:a', '192k', '-t', total.toFixed(3), '-movflags', '+faststart', 'out.mp4');
    await runOrThrow(args, 'montaje final');
    temp.push('out.mp4');

    const data = await ffmpeg.readFile('out.mp4');
    const stamp = new Date().toISOString().slice(0, 16).replace(/[-:T]/g, '');
    resultFile = new File([data], `vlog-${stamp}.mp4`, { type: 'video/mp4' });
    const v = $('resultVideo');
    if (v.src) URL.revokeObjectURL(v.src);
    v.src = URL.createObjectURL(resultFile);
    $('resultCard').hidden = false;
    setProgress(1, `¡Listo! ${out.w}×${out.h} · ${total.toFixed(1)} s · ${tl.intro.length} flashes + ${tl.body.length} planos`);
    $('resultCard').scrollIntoView({ behavior: 'smooth' });
  } finally {
    for (const f of temp) await safeDelete(f);
  }
}

// ---------- Reinicio del editor (memoria limpia) ----------
let engineDirty = false;
async function restartEngine() {
  try { ffmpeg?.terminate(); } catch {}
  ffmpeg = null; engineReady = null;
  clips.forEach((c) => { c.inPath = null; });
  $('engineDot').className = 'dot';
  $('engineText').textContent = 'Reiniciando el editor…';
  updateRenderBtn();
  await startEngine();
}
const errText = (e) => (typeof e === 'string' ? e : e?.message || String(e));
// Un «crash» es cuando el propio editor se rompe (normalmente por falta de memoria), no un error normal de ffmpeg.
const isCrash = (e) => typeof e === 'string' || /memory|abort|oom|terminate|runtimeerror|unreachable|not loaded/i.test(errText(e));

async function render() {
  if (busy) return;
  busy = true; updateRenderBtn();
  $('errorCard').hidden = true;
  let wakeLock = null;
  try { wakeLock = await navigator.wakeLock?.request('screen'); } catch {}
  try {
    if (engineDirty) { setProgress(0, 'Preparando el editor…'); await restartEngine(); }
    engineDirty = true;
    try {
      await renderOnce();
    } catch (e) {
      if (!isCrash(e)) throw e;
      console.warn('El editor se ha roto, reintentando una vez:', e);
      setProgress(0, 'Reintentando con la memoria limpia…');
      await restartEngine();
      await renderOnce();
    }
  } catch (e) {
    console.error(e);
    const msg = errText(e);
    const crash = isCrash(e);
    $('errorCard').hidden = false;
    $('errorText').textContent = crash
      ? `El editor se ha quedado sin memoria con estos vídeos.\nPrueba con Calidad «Rápida (720p)», con menos clips o con clips más cortos. Ya puedes volver a intentarlo.`
      : `Algo ha fallado: ${msg}`;
    $('errorLog').textContent = `${msg}\n\n${(e && e.log) || logLines.slice(-40).join('\n')}`;
    $('progress').style.display = 'none';
    $('progressText').style.display = 'none';
    if (crash) restartEngine().catch(() => {});
  } finally {
    try { await wakeLock?.release(); } catch {}
    busy = false; updateRenderBtn();
  }
}

async function share() {
  if (!resultFile) return;
  if (navigator.canShare && navigator.canShare({ files: [resultFile] })) {
    try { await navigator.share({ files: [resultFile] }); } catch {}
    return;
  }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(resultFile);
  a.download = resultFile.name;
  document.body.appendChild(a); a.click(); a.remove();
}

// =====================================================================
// Inicio
// =====================================================================
setupSegments();
$('fileInput').addEventListener('change', (e) => { addFiles(e.target.files); e.target.value = ''; });
$('photoInput').addEventListener('change', (e) => { addPhotos([...e.target.files]); e.target.value = ''; });
$('addText').addEventListener('click', () => {
  const l = { id: nextLayerId++, type: 'text', text: 'Nuevo texto', font: 'poppins', color: '#ffffff', size: 44, upper: false, x: 0.5, y: 0.6, anim: 'typewriter', sound: 'auto', startClip: 'start', offset: 0, dur: 3 };
  layers.push(l); selectedLayerId = l.id; save(); renderLayerUI();
});
$('addClock').addEventListener('click', () => {
  const l = { id: nextLayerId++, type: 'clock', font: 'helvetica', color: '#ffffff', size: 30, upper: false, x: 0.5, y: 0.5, anim: 'pop', sound: 'click', soundPolicy: 'first3' };
  layers.push(l); selectedLayerId = l.id; save(); renderLayerUI(); renderClipList();
});
$('renderBtn').addEventListener('click', render);
$('shareBtn').addEventListener('click', share);
$('closeResult').addEventListener('click', () => {
  const v = $('resultVideo');
  v.pause();
  if (v.src) URL.revokeObjectURL(v.src);
  v.removeAttribute('src'); v.load();
  resultFile = null;
  $('resultCard').hidden = true;
  $('progress').style.display = 'none';
  $('progressText').style.display = 'none';
});
$('sortTime').addEventListener('click', () => { clips.sort((a, b) => (a.time?.sortKey || 0) - (b.time?.sortKey || 0)); renderClipList(); renderLayerUI(); });
$('clearAll').addEventListener('click', () => { [...clips].forEach(removeClip); });
fontsLoaded.then(() => drawStage());
renderLayerUI();
startEngine().catch((e) => console.error(e));
if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js').catch(() => {});

window.__vloglab = { addFiles, addPhotos, render, buildTimeline, outputSize, crash: () => ffmpeg.terminate(), get clips() { return clips; }, get layers() { return layers; }, get resultFile() { return resultFile; }, settings };
