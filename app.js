import { FFmpeg } from './vendor/ffmpeg/index.js';

// ---------- Constantes ----------
const W = 720, H = 1280, FPS = 30, SR = 44100;
const TITLE_SECONDS = 2.6;

const LOOKS = {
  natural: 'eq=contrast=1.03:saturation=1.04',
  warm: 'colorbalance=rs=0.06:bs=-0.06:rm=0.04:bm=-0.04,eq=saturation=1.05:contrast=1.02',
  film: 'eq=contrast=0.9:brightness=0.03:saturation=0.82,colorbalance=rs=0.04:bs=-0.03',
  bw: 'hue=s=0,eq=contrast=1.08',
};

const FONTS = {
  minimal: { css: (s) => `500 ${s}px "Helvetica Neue", Helvetica, Arial, sans-serif`, size: 30 },
  elegant: { css: (s) => `italic 400 ${s}px Didot, "Bodoni 72", Georgia, serif`, size: 50 },
  script: { css: (s) => `${s}px "Snell Roundhand", "Apple Chancery", "Brush Script MT", cursive`, size: 56 },
};

// ---------- Estado ----------
const DEFAULTS = {
  shotLen: '1.3', shotsPerClip: '1', slow: '1', look: 'natural',
  textMode: 'time', font: 'minimal', textPos: 'center',
  popSound: 'pop', whoosh: '0', origAudio: 'off',
};
const settings = { ...DEFAULTS };
try { Object.assign(settings, JSON.parse(localStorage.getItem('vloglab-settings') || '{}')); } catch {}
const saveSettings = () => { try { localStorage.setItem('vloglab-settings', JSON.stringify(settings)); } catch {} };

let clips = [];
let nextId = 1;
let ffmpeg = null;
let engineReady = null;
let busy = false;
let resultFile = null;
const logLines = [];

const $ = (id) => document.getElementById(id);

// ---------- Motor (ffmpeg.wasm) ----------
function startEngine() {
  if (engineReady) return engineReady;
  ffmpeg = new FFmpeg();
  ffmpeg.on('log', ({ message }) => {
    logLines.push(message);
    if (logLines.length > 400) logLines.shift();
  });
  const base = new URL('./vendor/core/', location.href).href;
  engineReady = ffmpeg.load({
    coreURL: base + 'ffmpeg-core.js',
    wasmURL: base + 'ffmpeg-core.wasm',
  }).then(() => {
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

async function run(args) {
  logLines.length = 0;
  const code = await ffmpeg.exec(args);
  return code;
}

async function runOrThrow(args, what) {
  const code = await run(args);
  if (code !== 0) {
    const err = new Error(`Falló: ${what}`);
    err.log = logLines.slice(-40).join('\n');
    throw err;
  }
}

async function safeDelete(path) { try { await ffmpeg.deleteFile(path); } catch {} }

// Monta el archivo del usuario sin copiarlo en memoria (WORKERFS). Si falla, lo copia.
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

// Lee la hora de grabación de los metadatos del vídeo (iPhone guarda la hora local).
// Se hacen de una en una para que los mensajes del editor no se mezclen.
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
    const apple = text.match(/creationdate\s*:\s*(\d{4})-(\d\d)-(\d\d)T(\d\d):(\d\d)/i);
    if (apple) return { h: +apple[4], m: +apple[5], sortKey: Date.parse(apple[0].split(':').slice(1).join(':').trim()) || 0 };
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
  const ampm = hh < 12 ? 'am' : 'pm';
  const h12 = hh % 12 === 0 ? 12 : hh % 12;
  return `${h12}:${String(mm).padStart(2, '0')}${ampm}`;
}

// ---------- Análisis de movimiento (lo hace Safari, rápido) ----------
function waitEvent(el, ev) { return new Promise((res, rej) => {
  const ok = () => { cleanup(); res(); };
  const bad = () => { cleanup(); rej(new Error('video error')); };
  const cleanup = () => { el.removeEventListener(ev, ok); el.removeEventListener('error', bad); };
  el.addEventListener(ev, ok, { once: true }); el.addEventListener('error', bad, { once: true });
}); }

async function seek(video, t) {
  if (Math.abs(video.currentTime - t) < 0.001) return;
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
  // iOS no pinta fotogramas hasta que se reproduce una vez.
  try { await v.play(); v.pause(); } catch {}

  const sw = 36, sh = 64;
  const c = document.createElement('canvas'); c.width = sw; c.height = sh;
  const ctx = c.getContext('2d', { willReadFrequently: true });
  const step = Math.max(0.2, clip.duration / 50);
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
  clip.video = v; // se reutiliza para las miniaturas
}

function srcLen() { return parseFloat(settings.shotLen) * speed(); }
function speed() { return settings.slow === '1' ? 0.8 : 1; }

// Elige los trozos con más "acción" (movimiento local), evitando el principio
// y el final del clip (cuando se pulsa grabar/parar) y los barridos de cámara.
function chooseStarts(clip) {
  const len = srcLen();
  const k = parseInt(settings.shotsPerClip, 10);
  const dur = clip.duration;
  const m0 = Math.min(0.35, dur * 0.1), m1 = Math.min(0.25, dur * 0.08);
  const maxStart = dur - m1 - len;
  if (maxStart <= m0) return [Math.max(0, (dur - len) / 2)];
  const score = (s) => {
    let sum = 0;
    for (const p of clip.samples) {
      if (p.t >= s && p.t <= s + len) sum += p.mean * (p.changed > 0.65 ? 0.25 : 1);
    }
    return sum;
  };
  const cands = [];
  for (let s = m0; s <= maxStart; s += 0.1) cands.push({ s, v: score(s) + 0.001 * (1 - Math.abs((s + len / 2) / dur - 0.5)) });
  cands.sort((a, b) => b.v - a.v);
  const picked = [];
  for (const c of cands) {
    if (picked.length >= k) break;
    if (picked.every((p) => Math.abs(p - c.s) >= len * 1.05)) picked.push(c.s);
  }
  return picked.sort((a, b) => a - b).map((s) => Math.round(s * 10) / 10);
}

async function drawThumb(clip, canvas, t) {
  const v = clip.video;
  if (!v) return;
  await seek(v, Math.min(t, clip.duration - 0.05));
  const ctx = canvas.getContext('2d');
  canvas.width = 128; canvas.height = 228;
  const r = Math.max(canvas.width / v.videoWidth, canvas.height / v.videoHeight);
  const dw = v.videoWidth * r, dh = v.videoHeight * r;
  ctx.drawImage(v, (canvas.width - dw) / 2, (canvas.height - dh) / 2, dw, dh);
}

// ---------- UI de clips ----------
async function addFiles(files) {
  const list = [...files].filter((f) => f.type.startsWith('video/') || /\.(mov|mp4|m4v)$/i.test(f.name));
  for (const file of list) {
    const clip = { id: nextId++, file, url: URL.createObjectURL(file), text: '', starts: [], ready: false };
    clips.push(clip);
    renderClipList();
    try {
      await analyzeClip(clip);
      clip.starts = chooseStarts(clip);
      clip.ready = true;
    } catch (e) {
      clip.error = 'No se pudo leer este vídeo';
    }
    renderClipList();
    readRecordedTime(clip).then((t) => {
      clip.time = t;
      if (!clip.textEdited) clip.text = formatTime(t);
      renderClipList();
    });
  }
}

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
    name.textContent = clip.error ? `⚠︎ ${clip.error}` : clip.ready ? `Clip ${idx + 1} · ${clip.duration.toFixed(1)} s` : `Clip ${idx + 1} · analizando…`;
    meta.appendChild(name);

    if (settings.textMode !== 'none') {
      const inp = document.createElement('input');
      inp.type = 'text'; inp.value = clip.text; inp.maxLength = 40;
      inp.placeholder = settings.textMode === 'time' ? 'Hora' : 'Texto de este clip';
      inp.addEventListener('input', () => { clip.text = inp.value; clip.textEdited = true; });
      meta.appendChild(inp);
    }

    if (clip.ready) {
      const len = srcLen();
      clip.starts.forEach((s, si) => {
        const lab = document.createElement('label');
        lab.className = 'small';
        const span = document.createElement('span');
        span.textContent = `${clip.starts.length > 1 ? `Plano ${si + 1}` : 'Trozo elegido'}: desde ${s.toFixed(1)} s`;
        const r = document.createElement('input');
        r.type = 'range'; r.min = 0; r.max = Math.max(0, clip.duration - len).toFixed(1); r.step = 0.1; r.value = s;
        r.addEventListener('input', () => {
          clip.starts[si] = parseFloat(r.value);
          span.textContent = `${clip.starts.length > 1 ? `Plano ${si + 1}` : 'Trozo elegido'}: desde ${clip.starts[si].toFixed(1)} s`;
          if (si === 0) drawThumb(clip, canvas, clip.starts[0] + len / 2);
        });
        lab.append(span, r);
        meta.appendChild(lab);
      });
      drawThumb(clip, canvas, (clip.starts[0] || 0) + len / 2);
    }
    li.appendChild(meta);

    const tools = document.createElement('div');
    tools.className = 'tools';
    const mk = (txt, cls, fn, label) => { const b = document.createElement('button'); b.className = 'icon-btn ' + cls; b.textContent = txt; b.setAttribute('aria-label', label); b.onclick = fn; return b; };
    tools.append(
      mk('↑', '', () => { if (idx > 0) { [clips[idx - 1], clips[idx]] = [clips[idx], clips[idx - 1]]; renderClipList(); } }, 'Subir'),
      mk('↓', '', () => { if (idx < clips.length - 1) { [clips[idx + 1], clips[idx]] = [clips[idx], clips[idx + 1]]; renderClipList(); } }, 'Bajar'),
      mk('✕', 'del', () => { removeClip(clip); }, 'Quitar'),
    );
    li.appendChild(tools);
    ul.appendChild(li);
  });
  updateRenderBtn();
}

async function removeClip(clip) {
  clips = clips.filter((c) => c !== clip);
  URL.revokeObjectURL(clip.url);
  if (clip.inPath && ffmpeg) {
    if (clip.inPath.startsWith('/in')) { try { await ffmpeg.unmount(`/in${clip.id}`); await ffmpeg.deleteDir(`/in${clip.id}`); } catch {} }
    else await safeDelete(clip.inPath);
  }
  renderClipList();
}

function updateRenderBtn() {
  const ok = clips.some((c) => c.ready) && !busy && ffmpeg && engineReady;
  $('renderBtn').disabled = !ok;
}

function setupSegments() {
  document.querySelectorAll('.seg').forEach((seg) => {
    const key = seg.dataset.key;
    const sync = () => seg.querySelectorAll('button').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.v === settings[key])));
    seg.addEventListener('click', (e) => {
      const b = e.target.closest('button');
      if (!b) return;
      settings[key] = b.dataset.v;
      saveSettings();
      sync();
      if (key === 'shotLen' || key === 'shotsPerClip' || key === 'slow') clips.forEach((c) => { if (c.ready) c.starts = chooseStarts(c); });
      if (key === 'textMode') clips.forEach((c) => { if (!c.textEdited) c.text = key === 'textMode' && settings.textMode === 'time' && c.time ? formatTime(c.time) : ''; });
      if (['shotLen', 'shotsPerClip', 'slow', 'textMode'].includes(key)) renderClipList();
    });
    sync();
  });
}

// ---------- Textos (se dibujan como imagen y se superponen) ----------
function drawTextLayer(text, title) {
  const c = document.createElement('canvas');
  c.width = W; c.height = H;
  const ctx = c.getContext('2d');
  const f = FONTS[settings.font] || FONTS.minimal;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = '#fff';
  ctx.shadowColor = 'rgba(0,0,0,0.35)';
  ctx.shadowBlur = 10;
  ctx.shadowOffsetY = 1;
  const fit = (str, size) => {
    let s = size;
    ctx.font = f.css(s);
    while (ctx.measureText(str).width > W * 0.86 && s > 14) { s -= 2; ctx.font = f.css(s); }
  };
  if (title) {
    fit(title, Math.round(f.size * 1.15));
    ctx.fillText(title, W / 2, H * 0.12);
  }
  if (text) {
    let y = settings.textPos === 'top' ? H * 0.2 : settings.textPos === 'bottom' ? H * 0.74 : H * 0.5;
    if (settings.textPos === 'top' && !title) y = H * 0.12;
    fit(text, f.size);
    ctx.fillText(text, W / 2, y);
  }
  return new Promise((res) => c.toBlob(async (b) => res(new Uint8Array(await b.arrayBuffer())), 'image/png'));
}

// ---------- Sonidos (creados por la app, sin derechos de autor) ----------
function makeNoise(ctx, seconds) {
  const b = ctx.createBuffer(1, Math.ceil(ctx.sampleRate * seconds), ctx.sampleRate);
  const d = b.getChannelData(0);
  for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
  return b;
}

function schedulePop(ctx, t, kind) {
  if (kind === 'pop') {
    const o = ctx.createOscillator(), g = ctx.createGain();
    o.type = 'sine';
    o.frequency.setValueAtTime(950, t);
    o.frequency.exponentialRampToValueAtTime(260, t + 0.09);
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(0.7, t + 0.005);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.12);
    o.connect(g).connect(ctx.destination);
    o.start(t); o.stop(t + 0.14);
  } else if (kind === 'click') {
    const n = ctx.createBufferSource(); n.buffer = makeNoise(ctx, 0.03);
    const bp = ctx.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = 3200; bp.Q.value = 2;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.9, t); g.gain.exponentialRampToValueAtTime(0.0001, t + 0.025);
    n.connect(bp).connect(g).connect(ctx.destination);
    n.start(t); n.stop(t + 0.03);
  }
}

function scheduleWhoosh(ctx, center) {
  const dur = 0.45, t = Math.max(0, center - dur * 0.6);
  const n = ctx.createBufferSource(); n.buffer = makeNoise(ctx, dur);
  const bp = ctx.createBiquadFilter(); bp.type = 'bandpass'; bp.Q.value = 1.2;
  bp.frequency.setValueAtTime(400, t); bp.frequency.exponentialRampToValueAtTime(2800, t + dur * 0.6); bp.frequency.exponentialRampToValueAtTime(900, t + dur);
  const g = ctx.createGain();
  g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(0.35, t + dur * 0.6); g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  n.connect(bp).connect(g).connect(ctx.destination);
  n.start(t); n.stop(t + dur);
}

async function renderFx(totalDur, popTimes, cutTimes) {
  const ctx = new OfflineAudioContext(2, Math.ceil(SR * (totalDur + 0.2)), SR);
  if (settings.popSound !== 'none') popTimes.forEach((t) => schedulePop(ctx, t, settings.popSound));
  if (settings.whoosh === '1') cutTimes.forEach((t) => scheduleWhoosh(ctx, t));
  const buf = await ctx.startRendering();
  return encodeWav(buf);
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

function previewSound() {
  const ctx = new (window.AudioContext || window.webkitAudioContext)();
  const t = ctx.currentTime + 0.05;
  if (settings.popSound !== 'none') schedulePop(ctx, t, settings.popSound);
  if (settings.whoosh === '1') scheduleWhoosh(ctx, t + 0.6);
}

// ---------- Creación del vídeo ----------
function setProgress(frac, text) {
  $('progress').style.display = 'block';
  $('progressText').style.display = 'block';
  $('progress').firstElementChild.style.width = `${Math.round(frac * 100)}%`;
  $('progressText').textContent = text;
}

async function render() {
  if (busy) return;
  busy = true; updateRenderBtn();
  $('errorCard').hidden = true;
  let wakeLock = null;
  try { wakeLock = await navigator.wakeLock?.request('screen'); } catch {}
  const temp = [];
  try {
    setProgress(0, 'Preparando…');
    await engineReady;

    const L = parseFloat(settings.shotLen);
    const sp = speed();
    const title = $('titleInput').value.trim();
    const shots = [];
    for (const clip of clips.filter((c) => c.ready)) {
      for (const s of clip.starts) {
        const avail = (clip.duration - s) / sp;
        const len = Math.max(0.3, Math.min(L, avail));
        shots.push({ clip, start: s, len });
      }
    }
    if (!shots.length) throw new Error('Añade al menos un clip.');

    // Calcula tiempos de cada plano y dónde suenan los pops
    let t = 0, prevText = null, prevHadTitle = false;
    const popTimes = [], cutTimes = [];
    for (const sh of shots) {
      sh.frames = Math.max(1, Math.round(sh.len * FPS));
      sh.t0 = t;
      sh.text = settings.textMode === 'none' ? '' : (sh.clip.text || '').trim();
      sh.title = title && t < TITLE_SECONDS ? title : '';
      if ((sh.text && sh.text !== prevText) || (sh.title && !prevHadTitle)) popTimes.push(t + 0.04);
      if (t > 0) cutTimes.push(t);
      prevText = sh.text; prevHadTitle = !!sh.title;
      t += sh.frames / FPS;
    }
    const totalDur = t;
    const look = LOOKS[settings.look] || '';
    const wantOrig = settings.origAudio !== 'off';
    const vol = settings.origAudio === 'low' ? 0.3 : 0.9;
    const steps = shots.length + 2;

    for (let i = 0; i < shots.length; i++) {
      const sh = shots[i];
      setProgress(i / steps, `Editando plano ${i + 1} de ${shots.length}…`);
      ffmpeg.on('progress', onProg);
      function onProg({ progress }) { if (progress >= 0 && progress <= 1) setProgress((i + progress) / steps, `Editando plano ${i + 1} de ${shots.length}…`); }
      const input = await ensureInput(sh.clip);
      const srcDur = (sh.len * sp + 0.15).toFixed(3);
      const args = ['-hide_banner', '-ss', sh.start.toFixed(3), '-t', srcDur, '-i', input];
      let fc = `[0:v]scale=${W}:${H}:force_original_aspect_ratio=increase:flags=bilinear,crop=${W}:${H},setsar=1,${look ? look + ',' : ''}setpts=(PTS-STARTPTS)/${sp},fps=${FPS}`;
      if (sh.text || sh.title) {
        const png = `ov${i}.png`;
        await ffmpeg.writeFile(png, await drawTextLayer(sh.text, sh.title));
        temp.push(png);
        args.push('-loop', '1', '-i', png);
        fc += `[v];[v][1:v]overlay=0:0:shortest=1,format=yuv420p[o]`;
      } else {
        fc += `,format=yuv420p[o]`;
      }
      const out = `shot${i}.mp4`;
      args.push('-filter_complex', fc, '-map', '[o]', '-frames:v', String(sh.frames), '-an',
        '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '21', '-r', String(FPS), '-video_track_timescale', '15360', out);
      try { await runOrThrow(args, `plano ${i + 1}`); } finally { ffmpeg.off('progress', onProg); }
      temp.push(out);

      if (wantOrig) {
        const a = `a${i}.wav`;
        const dur = (sh.frames / FPS).toFixed(3);
        const af = `${sp !== 1 ? `atempo=${sp},` : ''}volume=${vol},apad`;
        const code = await run(['-hide_banner', '-ss', sh.start.toFixed(3), '-t', srcDur, '-i', input, '-vn', '-af', af, '-t', dur, '-ar', String(SR), '-ac', '2', a]);
        if (code !== 0) await runOrThrow(['-hide_banner', '-f', 'lavfi', '-i', `anullsrc=r=${SR}:cl=stereo`, '-t', dur, a], 'silencio');
        temp.push(a);
      }
    }

    setProgress((steps - 2) / steps, 'Uniendo los planos…');
    await ffmpeg.writeFile('list.txt', shots.map((_, i) => `file 'shot${i}.mp4'`).join('\n'));
    temp.push('list.txt');
    await runOrThrow(['-hide_banner', '-f', 'concat', '-safe', '0', '-i', 'list.txt', '-c', 'copy', 'video.mp4'], 'unir planos');
    temp.push('video.mp4');

    setProgress((steps - 1) / steps, 'Añadiendo sonidos…');
    await ffmpeg.writeFile('fx.wav', await renderFx(totalDur, popTimes, cutTimes));
    temp.push('fx.wav');
    const final = ['-hide_banner', '-i', 'video.mp4', '-i', 'fx.wav'];
    if (wantOrig) {
      await ffmpeg.writeFile('alist.txt', shots.map((_, i) => `file 'a${i}.wav'`).join('\n'));
      temp.push('alist.txt');
      await runOrThrow(['-hide_banner', '-f', 'concat', '-safe', '0', '-i', 'alist.txt', '-c', 'copy', 'orig.wav'], 'unir audio');
      temp.push('orig.wav');
      final.push('-i', 'orig.wav', '-filter_complex', '[1:a][2:a]amix=inputs=2:duration=first:normalize=0[a]', '-map', '0:v', '-map', '[a]');
    } else {
      final.push('-map', '0:v', '-map', '1:a');
    }
    final.push('-c:v', 'copy', '-c:a', 'aac', '-b:a', '160k', '-t', totalDur.toFixed(3), '-movflags', '+faststart', 'out.mp4');
    await runOrThrow(final, 'añadir sonidos');
    temp.push('out.mp4');

    const data = await ffmpeg.readFile('out.mp4');
    const stamp = new Date().toISOString().slice(0, 16).replace(/[-:T]/g, '');
    resultFile = new File([data], `vlog-${stamp}.mp4`, { type: 'video/mp4' });
    const v = $('resultVideo');
    if (v.src) URL.revokeObjectURL(v.src);
    v.src = URL.createObjectURL(resultFile);
    $('resultCard').hidden = false;
    setProgress(1, `¡Listo! ${totalDur.toFixed(1)} s · ${shots.length} planos`);
    $('resultCard').scrollIntoView({ behavior: 'smooth' });
  } catch (e) {
    console.error(e);
    $('errorCard').hidden = false;
    $('errorText').textContent = `Algo ha fallado: ${e.message}`;
    $('errorLog').textContent = e.log || logLines.slice(-40).join('\n') || String(e.stack || e);
    $('progress').style.display = 'none';
    $('progressText').style.display = 'none';
  } finally {
    for (const f of temp) await safeDelete(f);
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

// ---------- Inicio ----------
setupSegments();
$('fileInput').addEventListener('change', (e) => { addFiles(e.target.files); e.target.value = ''; });
$('renderBtn').addEventListener('click', render);
$('shareBtn').addEventListener('click', share);
$('testSound').addEventListener('click', previewSound);
$('sortTime').addEventListener('click', () => {
  clips.sort((a, b) => (a.time?.sortKey || 0) - (b.time?.sortKey || 0));
  renderClipList();
});
$('clearAll').addEventListener('click', () => { [...clips].forEach(removeClip); });
startEngine().catch((e) => console.error(e));
if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js').catch(() => {});

// Para pruebas automáticas
window.__vloglab = { addFiles, render, get clips() { return clips; }, get resultFile() { return resultFile; }, settings };
