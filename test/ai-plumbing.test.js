'use strict';
// Menguji alur mode AI memakai pengganti mesin Real-ESRGAN (skrip yang memperbesar gambar
// dengan ffmpeg dan bisa diatur: nama GPU, lama per frame, macet). Mesin asli butuh GPU Vulkan,
// jadi kualitas AI-nya sendiri tidak diuji di sini.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { TMP, makeSample } = require('./helpers');
const { ffmpegPath } = require('../src/core/binaries');
const AI = require('../src/core/ai');

const unix = process.platform !== 'win32';
const FAKE = path.join(TMP, 'fake-realesrgan');
const LOG = path.join(TMP, 'fake-realesrgan.log');

function writeFake() {
  fs.mkdirSync(TMP, { recursive: true });
  fs.writeFileSync(FAKE, `#!/bin/sh
echo "$@" >> "${LOG}"
printf "%b" "$FAKE_GPUS" >&2
while [ $# -gt 0 ]; do case "$1" in -i) IN="$2"; shift 2;; -o) OUT="$2"; shift 2;; -s) S="$2"; shift 2;; *) shift;; esac; done
N=0
for f in "$IN"/*.png; do
  N=$((N+1))
  if [ -n "$FAKE_STALL_AFTER" ] && [ "$N" -gt "$FAKE_STALL_AFTER" ]; then sleep 1000; fi
  [ -n "$FAKE_SPF" ] && sleep "$FAKE_SPF"
  "${ffmpegPath()}" -loglevel error -y -i "$f" -vf "scale=iw*$S:ih*$S:flags=bicubic" "$OUT/$(basename "$f")" || exit 1
done
`);
  fs.chmodSync(FAKE, 0o755);
}

function setup(env) {
  writeFake();
  fs.writeFileSync(LOG, '');
  require('../src/core/job').resetAiState();
  for (const k of ['FAKE_GPUS', 'FAKE_SPF', 'FAKE_STALL_AFTER', 'AUTOHD_AI_MAX_SEC']) delete process.env[k];
  process.env.AUTOHD_AI_EXE = FAKE;
  process.env.AUTOHD_AI_CHUNK = '20';
  Object.assign(process.env, env);
}

const sample = () => makeSample('ai_360x640.mp4', { w: 360, h: 640, seconds: 3, fps: 15 });
const OUT = path.join(TMP, 'out');

test('daftar GPU: kartu grafis dipilih daripada GPU bawaan, software dikenali', () => {
  const gpus = AI.parseGpus('[0 Intel(R) UHD Graphics 620]  queueC=0[1]  queueG=0[1]\n[1 NVIDIA GeForce MX250]  queueC=2[8]\n[0 Intel(R) UHD Graphics 620]  bugsbn1=0\n');
  assert.strictEqual(gpus.length, 2);
  assert.strictEqual(AI.pickGpu(gpus).index, 1);
  assert.strictEqual(AI.classifyGpu('llvmpipe (LLVM 15.0.7, 256 bits)'), 'software');
  assert.strictEqual(AI.classifyGpu('Microsoft Direct3D12 (Intel(R) UHD Graphics)'), 'software');
  assert.strictEqual(AI.classifyGpu('AMD Radeon(TM) Graphics'), 'integrated');
  assert.strictEqual(AI.classifyGpu('AMD Radeon RX 6600'), 'discrete');
});

test('GPU cepat: AI dipakai, GPU kartu grafis dipilih, video HD lengkap dengan audio', { skip: !unix, timeout: 300000 }, async () => {
  setup({ FAKE_GPUS: '[0 Intel(R) UHD Graphics 630]  queueC=0[1]\\n[1 NVIDIA GeForce GTX 1650]  queueC=2[8]\\n' });
  const { processVideo } = require('../src/core/job');
  const stages = new Set();
  let sawEta = false;
  const res = await processVideo(sample(), { upscaler: 'ai-fast', outputDir: OUT, suffix: '_AI' }, {
    onProgress: (p) => { stages.add(p.stage); if (p.stage === 'ai' && p.eta > 0) sawEta = true; },
  });
  assert.strictEqual(res.engineUsed, 'ai-fast');
  assert.strictEqual(res.gpu, 'NVIDIA GeForce GTX 1650');
  assert.ok(['check', 'extract', 'bench', 'ai'].every((s) => stages.has(s)), [...stages].join(','));
  assert.ok(sawEta, 'sisa waktu dilaporkan');
  const log = fs.readFileSync(LOG, 'utf8').trim().split('\n');
  assert.ok(log.slice(1).every((l) => / -g 1(\s|$)/.test(l)), log.join('\n'));
  assert.ok(log.slice(1).every((l) => / -s 3 /.test(l)), 'skala 3x untuk 360x640 -> 1080x1920');
  assert.strictEqual(res.outInfo.width, 1080);
  assert.strictEqual(res.outInfo.height, 1920);
  assert.ok(res.outInfo.hasAudio);
  assert.ok(Math.abs(res.outInfo.duration - 3) < 0.25, `durasi ${res.outInfo.duration}`);
});

test('hanya GPU software (seperti tanpa kartu grafis): langsung mode Cepat, tetap jadi HD', { skip: !unix, timeout: 300000 }, async () => {
  setup({ FAKE_GPUS: '[0 llvmpipe (LLVM 15.0.7, 256 bits)]  queueC=0[1]\\n' });
  const { processVideo } = require('../src/core/job');
  const notices = [];
  const t0 = Date.now();
  const res = await processVideo(sample(), { upscaler: 'ai-best', outputDir: OUT, suffix: '_sw' }, { onProgress: (p) => { if (p.notice) notices.push(p.notice); } });
  assert.strictEqual(res.engineUsed, 'fast');
  assert.match(res.fallbackReason, /Tidak ada GPU/);
  assert.ok(notices.length === 1);
  assert.strictEqual(res.outInfo.width, 1080);
  assert.ok(Date.now() - t0 < 60000);
});

test('AI terlalu lambat (hasil ukur): pindah ke mode Cepat sebelum mulai, video berikutnya langsung Cepat', { skip: !unix, timeout: 300000 }, async () => {
  setup({ FAKE_GPUS: '[0 Intel(R) UHD Graphics 620]  queueC=0[1]\\n', FAKE_SPF: '0.6', AUTOHD_AI_MAX_SEC: '10' });
  const { processVideo } = require('../src/core/job');
  const res = await processVideo(sample(), { upscaler: 'ai-best', outputDir: OUT, suffix: '_slow' });
  assert.strictEqual(res.engineUsed, 'fast');
  assert.match(res.fallbackReason, /AI butuh sekitar/);
  const runs = fs.readFileSync(LOG, 'utf8').trim().split('\n').length;
  assert.strictEqual(runs, 2, 'hanya cek GPU + 1 frame uji');
  const res2 = await processVideo(sample(), { upscaler: 'ai-best', outputDir: OUT, suffix: '_slow2' });
  assert.strictEqual(res2.engineUsed, 'fast');
  assert.match(res2.fallbackReason, /sudah dicek/);
  assert.strictEqual(fs.readFileSync(LOG, 'utf8').trim().split('\n').length, 2, 'tidak mengukur ulang');
});

test('pilihan "tetap AI" dihormati walau lambat', { skip: !unix, timeout: 300000 }, async () => {
  setup({ FAKE_GPUS: '[0 Intel(R) UHD Graphics 620]  queueC=0[1]\\n', FAKE_SPF: '0.05', AUTOHD_AI_MAX_SEC: '1' });
  const { processVideo } = require('../src/core/job');
  const res = await processVideo(sample(), { upscaler: 'ai-fast', aiAutoFallback: false, outputDir: OUT, suffix: '_keepai' });
  assert.strictEqual(res.engineUsed, 'ai-fast');
});

test('mesin AI macet di tengah jalan: dihentikan dan dialihkan ke mode Cepat', { skip: !unix, timeout: 300000 }, async () => {
  // Batas macet minimal 60 detik di aplikasi; di tes dipercepat lewat AUTOHD_AI_STALL_MS.
  setup({ FAKE_GPUS: '[0 NVIDIA GeForce RTX 3060]  queueC=2[8]\\n', FAKE_STALL_AFTER: '5', AUTOHD_AI_STALL_MS: '3000' });
  const { processVideo } = require('../src/core/job');
  const res = await processVideo(sample(), { upscaler: 'ai-fast', outputDir: OUT, suffix: '_stall' });
  delete process.env.AUTOHD_AI_STALL_MS;
  assert.strictEqual(res.engineUsed, 'fast');
  assert.match(res.fallbackReason, /berhenti bergerak/);
  assert.strictEqual(res.outInfo.height, 1920);
});

test('mesin AI tidak ada: mode Cepat dipakai dengan alasan yang jelas', { timeout: 120000 }, async () => {
  require('../src/core/job').resetAiState();
  process.env.AUTOHD_AI_EXE = path.join(TMP, 'tidak-ada.exe');
  const { processVideo } = require('../src/core/job');
  const res = await processVideo(sample(), { upscaler: 'ai-best', outputDir: OUT, suffix: '_noengine' });
  assert.strictEqual(res.engineUsed, 'fast');
  assert.match(res.fallbackReason, /Mesin AI tidak ada/);
  await assert.rejects(processVideo(sample(), { upscaler: 'ai-best', aiAutoFallback: false, outputDir: OUT }), /Mesin AI tidak ada/);
  delete process.env.AUTOHD_AI_EXE;
  require('../src/core/job').resetAiState();
});

test('skala AI untuk video landscape ke 9:16 dengan latar blur cukup 2x', () => {
  const P = require('../src/core/pipeline');
  const { normalizeOptions } = require('../src/core/presets');
  assert.strictEqual(P.aiScale({ width: 640, height: 360 }, normalizeOptions({ upscaler: 'ai-fast', fit: 'blur' })), 2);
  assert.strictEqual(P.aiScale({ width: 640, height: 360 }, normalizeOptions({ upscaler: 'ai-fast', fit: 'crop' })), 4);
});
