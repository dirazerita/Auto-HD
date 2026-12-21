'use strict';
// Menguji alur mode AI (pecah frame -> perbesar -> susun ulang + audio) memakai pengganti
// mesin AI yang memperbesar gambar dengan ffmpeg. Mesin Real-ESRGAN asli butuh GPU Vulkan,
// jadi kualitas AI-nya sendiri tidak diuji di sini.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { TMP, makeSample } = require('./helpers');
const { ffmpegPath } = require('../src/core/binaries');

test('alur mode AI menghasilkan video HD lengkap dengan audio', { skip: process.platform === 'win32', timeout: 300000 }, async () => {
  fs.mkdirSync(TMP, { recursive: true });
  const fake = path.join(TMP, 'fake-realesrgan');
  fs.writeFileSync(fake, `#!/bin/sh
while [ $# -gt 0 ]; do case "$1" in -i) IN="$2"; shift 2;; -o) OUT="$2"; shift 2;; -s) S="$2"; shift 2;; *) shift;; esac; done
for f in "$IN"/*.png; do "${ffmpegPath()}" -loglevel error -y -i "$f" -vf "scale=iw*$S:ih*$S:flags=lanczos" "$OUT/$(basename "$f")" || exit 1; done
`);
  fs.chmodSync(fake, 0o755);
  process.env.AUTOHD_AI_EXE = fake;
  process.env.AUTOHD_AI_CHUNK = '20';
  const { processVideo } = require('../src/core/job');
  const src = makeSample('ai_360x640.mp4', { w: 360, h: 640, seconds: 3, fps: 15 });
  const stages = new Set();
  const res = await processVideo(src, { upscaler: 'ai-fast', outputDir: path.join(TMP, 'out'), suffix: '_AI' }, {
    onProgress: (p) => stages.add(p.stage),
  });
  delete process.env.AUTOHD_AI_EXE;
  assert.ok(stages.has('extract') && stages.has('ai') && stages.has('encode'), [...stages].join(','));
  assert.strictEqual(res.outInfo.width, 1080);
  assert.strictEqual(res.outInfo.height, 1920);
  assert.strictEqual(res.outInfo.codec, 'h264');
  assert.ok(res.outInfo.hasAudio);
  assert.ok(Math.abs(res.outInfo.duration - 3) < 0.25, `durasi ${res.outInfo.duration}`);
  assert.ok(Math.abs(res.outInfo.fps - 15) < 0.1, `fps ${res.outInfo.fps}`);
});

test('mesin AI tidak ada memberi pesan yang jelas', { timeout: 60000 }, async () => {
  process.env.AUTOHD_AI_EXE = path.join(TMP, 'tidak-ada.exe');
  const { processVideo } = require('../src/core/job');
  const src = makeSample('ai_360x640.mp4', { w: 360, h: 640, seconds: 3, fps: 15 });
  await assert.rejects(processVideo(src, { upscaler: 'ai-best', outputDir: path.join(TMP, 'out') }), /Mesin AI tidak ditemukan/);
  delete process.env.AUTOHD_AI_EXE;
});
