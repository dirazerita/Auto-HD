'use strict';
// Pengaturan bawaan dan pilihan. Nilai default disusun agar hasil langsung siap upload ke TikTok:
// 1080x1920 (9:16), H.264 High, yuv420p, maks 60 fps, AAC 48 kHz, faststart.

const DEFAULTS = Object.freeze({
  format: 'tiktok',        // tiktok (9:16) | keep (ikut rasio asli) | landscape (16:9) | square (1:1)
  resolution: 1080,        // sisi pendek: 1080 (Full HD) | 1440 (2K) | 2160 (4K)
  fit: 'blur',             // blur | crop | pad (khusus format dengan rasio tetap)
  upscaler: 'fast',        // fast (Lanczos) | ai-fast | ai-best
  aiAutoFallback: true,    // pindah ke mode Cepat bila AI terlalu lambat / macet / tidak ada GPU
  denoise: 'light',        // off | light | medium | strong
  deblock: true,           // hilangkan kotak-kotak kompresi
  sharpen: 'medium',       // off | light | medium | strong
  color: 'natural',        // off | natural | vivid
  deband: true,            // halus-kan gradasi (anti belang)
  stabilize: false,        // kurangi goyang ringan
  fps: 'keep',             // keep | 30 | 60 | 60smooth
  audio: 'normalize',      // keep | normalize (−14 LUFS)
  quality: 'high',         // high | balanced | small
  outputDir: '',           // kosong = subfolder "Auto-HD" di samping video asli
  suffix: '_HD',
  concurrency: 1,
});

const FORMATS = {
  tiktok: { label: 'TikTok 9:16 (vertikal)', ratio: [9, 16] },
  keep: { label: 'Ikuti rasio asli', ratio: null },
  landscape: { label: 'Landscape 16:9', ratio: [16, 9] },
  square: { label: 'Kotak 1:1', ratio: [1, 1] },
};

const QUALITY = {
  // TikTok selalu mengompres ulang video, jadi preset x264 yang lebih lambat hampir tidak
  // terlihat bedanya setelah upload. Kualitas dijaga lewat CRF yang rendah.
  high: { crf: 16, preset: 'medium', label: 'Tinggi' },
  balanced: { crf: 18, preset: 'fast', label: 'Seimbang' },
  small: { crf: 21, preset: 'faster', label: 'Hemat ukuran' },
};

// Batas bitrate per resolusi (Mbps) agar file tidak terlalu besar untuk diupload.
const MAXRATE = { 1080: 20, 1440: 30, 2160: 45 };

function normalizeOptions(opts) {
  const o = Object.assign({}, DEFAULTS, opts || {});
  if (!FORMATS[o.format]) o.format = DEFAULTS.format;
  o.resolution = [1080, 1440, 2160].includes(Number(o.resolution)) ? Number(o.resolution) : 1080;
  if (!['blur', 'crop', 'pad'].includes(o.fit)) o.fit = 'blur';
  if (!['fast', 'ai-fast', 'ai-best'].includes(o.upscaler)) o.upscaler = 'fast';
  if (!['off', 'light', 'medium', 'strong'].includes(o.denoise)) o.denoise = 'light';
  if (!['off', 'light', 'medium', 'strong'].includes(o.sharpen)) o.sharpen = 'medium';
  if (!['off', 'natural', 'vivid'].includes(o.color)) o.color = 'natural';
  if (!['keep', '30', '60', '60smooth'].includes(String(o.fps))) o.fps = 'keep';
  o.fps = String(o.fps);
  if (!['keep', 'normalize'].includes(o.audio)) o.audio = 'normalize';
  if (!QUALITY[o.quality]) o.quality = 'high';
  o.aiAutoFallback = o.aiAutoFallback !== false;
  o.deblock = !!o.deblock;
  o.deband = !!o.deband;
  o.stabilize = !!o.stabilize;
  o.concurrency = Math.min(3, Math.max(1, Number(o.concurrency) || 1));
  o.suffix = typeof o.suffix === 'string' ? o.suffix.replace(/[\\/:*?"<>|]/g, '') : '_HD';
  return o;
}

module.exports = { DEFAULTS, FORMATS, QUALITY, MAXRATE, normalizeOptions };
