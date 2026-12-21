'use strict';
// Tes ini benar-benar menjalankan ffmpeg bawaan pada video contoh resolusi rendah.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { processVideo, thumbnail, preview, probe } = require('../src/core/job');
const { TMP, makeSample } = require('./helpers');

const OUT = path.join(TMP, 'out');

function assertTikTokReady(res, W, H) {
  const o = res.outInfo;
  assert.strictEqual(o.width, W);
  assert.strictEqual(o.height, H);
  assert.strictEqual(o.codec, 'h264');
  assert.strictEqual(o.pixFmt, 'yuv420p');
  assert.ok(o.fps <= 60);
  assert.ok(res.check.ok, JSON.stringify(res.check));
  assert.ok(!fs.existsSync(res.output.replace(/\.mp4$/, '.part.mp4')));
}

test('480x854 vertikal -> 1080x1920 dengan semua penjernih', { timeout: 300000 }, async () => {
  const src = makeSample('portrait_480x854.mp4', { w: 480, h: 854, seconds: 3 });
  let last = 0;
  const res = await processVideo(src, {
    outputDir: OUT, denoise: 'medium', deblock: true, sharpen: 'strong', color: 'vivid', deband: true, audio: 'normalize',
  }, { onProgress: (p) => { assert.ok(p.percent >= 0 && p.percent <= 100); last = p.percent; } });
  assertTikTokReady(res, 1080, 1920);
  assert.strictEqual(last, 100);
  assert.ok(res.outInfo.hasAudio);
  assert.strictEqual(res.outInfo.audioCodec, 'aac');
});

test('640x360 landscape -> 9:16 dengan latar blur, crop dan pad', { timeout: 300000 }, async () => {
  const src = makeSample('landscape_640x360.mp4', { w: 640, h: 360, seconds: 2 });
  for (const fit of ['blur', 'crop', 'pad']) {
    const res = await processVideo(src, { outputDir: OUT, fit, suffix: `_${fit}` });
    assertTikTokReady(res, 1080, 1920);
  }
});

test('tanpa audio, 120 fps, format ikut rasio asli, kualitas hemat', { timeout: 300000 }, async () => {
  const src = makeSample('noaudio_320x240_120fps.mp4', { w: 320, h: 240, seconds: 2, fps: 120, audio: false });
  const res = await processVideo(src, { outputDir: OUT, format: 'keep', quality: 'small', denoise: 'strong', stabilize: true });
  assert.strictEqual(res.outInfo.width, 1440);
  assert.strictEqual(res.outInfo.height, 1080);
  assert.ok(res.outInfo.fps <= 60.01, `fps ${res.outInfo.fps}`);
  assert.ok(!res.outInfo.hasAudio);
});

test('60 fps halus (interpolasi gerak) dari 24 fps', { timeout: 300000 }, async () => {
  const src = makeSample('smooth_360x640_24.mp4', { w: 360, h: 640, seconds: 1, fps: 24 });
  const res = await processVideo(src, { outputDir: OUT, fps: '60smooth', quality: 'small' });
  assertTikTokReady(res, 1080, 1920);
  assert.ok(Math.abs(res.outInfo.fps - 60) < 0.5, `fps ${res.outInfo.fps}`);
});

test('video interlaced dan piksel tidak persegi (SAR) tetap benar', { timeout: 300000 }, async () => {
  const src = makeSample('sd_interlaced_sar.mp4', { w: 720, h: 480, seconds: 1, extra: ['-flags', '+ildct+ilme', '-x264opts', 'interlaced=1:tff=1', '-aspect', '16:9'] });
  const info = await probe(src);
  assert.ok(Math.abs(info.width / info.height - 16 / 9) < 0.02, `display ${info.width}x${info.height}`);
  const res = await processVideo(src, { outputDir: OUT, format: 'keep' });
  assert.strictEqual(res.outInfo.width, 1920);
  assert.strictEqual(res.outInfo.height, 1080);
});

test('batal di tengah jalan menghapus file setengah jadi', { timeout: 300000 }, async () => {
  const src = makeSample('long_480x854.mp4', { w: 480, h: 854, seconds: 20 });
  const ac = new AbortController();
  const out = path.join(OUT, 'batal_HD_1080p.mp4');
  const p = processVideo(src, { outputDir: OUT, quality: 'high' }, {
    output: out, signal: ac.signal, onProgress: (x) => { if (x.percent > 2) ac.abort(); },
  });
  await assert.rejects(p, (e) => e.cancelled === true);
  assert.ok(!fs.existsSync(out));
  assert.ok(!fs.existsSync(out.replace(/\.mp4$/, '.part.mp4')));
});

test('thumbnail dan pratinjau sebelum/sesudah', { timeout: 120000 }, async () => {
  const src = makeSample('portrait_480x854.mp4', { w: 480, h: 854, seconds: 3 });
  const info = await probe(src);
  const th = await thumbnail(src, info);
  assert.match(th, /^data:image\/jpeg;base64,/);
  const pv = await preview(src, {}, 1);
  assert.strictEqual(pv.width, 1080);
  assert.match(pv.before, /^data:image\/png;base64,/);
  assert.match(pv.after, /^data:image\/png;base64,/);
  assert.notStrictEqual(pv.before, pv.after);
});
