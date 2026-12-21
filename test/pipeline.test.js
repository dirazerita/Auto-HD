'use strict';
const test = require('node:test');
const assert = require('node:assert');
const P = require('../src/core/pipeline');
const { normalizeOptions } = require('../src/core/presets');

test('ukuran target TikTok 9:16 untuk setiap resolusi', () => {
  const info = { width: 480, height: 854 };
  assert.deepStrictEqual(P.targetSize(info, normalizeOptions({ resolution: 1080 })), { W: 1080, H: 1920 });
  assert.deepStrictEqual(P.targetSize(info, normalizeOptions({ resolution: 1440 })), { W: 1440, H: 2560 });
  assert.deepStrictEqual(P.targetSize(info, normalizeOptions({ resolution: 2160 })), { W: 2160, H: 3840 });
});

test('format ikut rasio asli menjaga rasio dan sisi pendek = resolusi', () => {
  const o = normalizeOptions({ format: 'keep' });
  assert.deepStrictEqual(P.targetSize({ width: 640, height: 360 }, o), { W: 1920, H: 1080 });
  assert.deepStrictEqual(P.targetSize({ width: 360, height: 640 }, o), { W: 1080, H: 1920 });
});

test('fps dibatasi maksimal 60 sesuai TikTok', () => {
  assert.strictEqual(P.outputFps({ fps: 120 }, normalizeOptions({})), 60);
  assert.strictEqual(P.outputFps({ fps: 25 }, normalizeOptions({})), 25);
  assert.strictEqual(P.outputFps({ fps: 25 }, normalizeOptions({ fps: '60smooth' })), 60);
});

test('filter menyesuaikan bila cas tidak tersedia', () => {
  const opts = normalizeOptions({ sharpen: 'medium' });
  const withCas = P.postFilters(opts, new Set(['cas', 'deband']));
  const noCas = P.postFilters(opts, new Set(['deband']));
  assert.ok(withCas.some((f) => f.startsWith('cas=')));
  assert.ok(noCas.some((f) => f.startsWith('unsharp=')));
});

test('graf blur memakai latar buram dan overlay di tengah', () => {
  const g = P.buildGraph({ pre: ['hqdn3d'], post: ['format=yuv420p'], W: 1080, H: 1920, fit: 'blur', fixedRatio: true, srcW: 640, srcH: 360 });
  assert.match(g, /split=2/);
  assert.match(g, /boxblur/);
  assert.match(g, /overlay=\(W-w\)\/2:\(H-h\)\/2/);
});

test('skala AI memilih 2x/3x/4x seperlunya', () => {
  assert.strictEqual(P.aiScale({ width: 720, height: 1280 }, normalizeOptions({ upscaler: 'ai-fast' })), 2);
  assert.strictEqual(P.aiScale({ width: 360, height: 640 }, normalizeOptions({ upscaler: 'ai-fast' })), 3);
  assert.strictEqual(P.aiScale({ width: 240, height: 426 }, normalizeOptions({ upscaler: 'ai-fast' })), 4);
  assert.strictEqual(P.aiScale({ width: 720, height: 1280 }, normalizeOptions({ upscaler: 'ai-best' })), 4);
});
