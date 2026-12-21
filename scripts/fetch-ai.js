'use strict';
// Mengunduh mesin AI Real-ESRGAN (ncnn-vulkan, lisensi BSD-3-Clause) untuk dibundel ke installer.
// File diverifikasi dengan SHA-256 sebelum dipakai. Pemakaian: node scripts/fetch-ai.js [win32|linux]
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');

const RELEASE = 'https://github.com/xinntao/Real-ESRGAN/releases/download/v0.2.5.0';
const FILES = {
  win32: { name: 'realesrgan-ncnn-vulkan-20220424-windows.zip', sha256: 'abc02804e17982a3be33675e4d471e91ea374e65b70167abc09e31acb412802d' },
  linux: { name: 'realesrgan-ncnn-vulkan-20220424-ubuntu.zip', sha256: 'e5aa6eb131234b87c0c51f82b89390f5e3e642b7b70f2b9bbe95b6a285a40c96' },
};
const KEEP_MODELS = ['realesr-animevideov3-x2', 'realesr-animevideov3-x3', 'realesr-animevideov3-x4', 'realesrgan-x4plus'];

async function main() {
  const platform = process.argv[2] || process.platform;
  const spec = FILES[platform];
  if (!spec) throw new Error(`Platform ${platform} belum didukung untuk mesin AI.`);
  const dest = path.join(__dirname, '..', 'resources', 'ai', platform);
  const exe = platform === 'win32' ? 'realesrgan-ncnn-vulkan.exe' : 'realesrgan-ncnn-vulkan';
  if (fs.existsSync(path.join(dest, exe))) { console.log('Mesin AI sudah ada:', dest); return; }

  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'autohd-ai-'));
  const zip = path.join(work, spec.name);
  console.log('Mengunduh', spec.name);
  const res = await fetch(`${RELEASE}/${spec.name}`);
  if (!res.ok) throw new Error(`Unduhan gagal: HTTP ${res.status}`);
  const buf = Buffer.from(await res.arrayBuffer());
  const hash = crypto.createHash('sha256').update(buf).digest('hex');
  if (hash !== spec.sha256) throw new Error(`SHA-256 tidak cocok (${hash}). File tidak dipakai.`);
  fs.writeFileSync(zip, buf);

  const out = path.join(work, 'x');
  fs.mkdirSync(out);
  if (process.platform === 'win32') {
    // tar.exe bawaan Windows 10+ (bsdtar) bisa membuka zip.
    const tar = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe');
    execFileSync(tar, ['-xf', zip, '-C', out], { stdio: 'inherit' });
  } else {
    execFileSync('unzip', ['-q', zip, '-d', out], { stdio: 'inherit' });
  }
  // Isi zip bisa langsung di akar atau di satu subfolder.
  let root = out;
  if (!fs.existsSync(path.join(root, exe))) {
    const sub = fs.readdirSync(out).map((n) => path.join(out, n)).find((p) => fs.existsSync(path.join(p, exe)));
    if (!sub) throw new Error('File mesin AI tidak ditemukan di dalam zip.');
    root = sub;
  }
  fs.mkdirSync(path.join(dest, 'models'), { recursive: true });
  for (const n of fs.readdirSync(root)) {
    if (n === exe || /\.(dll|so)$/i.test(n)) fs.copyFileSync(path.join(root, n), path.join(dest, n));
  }
  for (const m of KEEP_MODELS) {
    for (const ext of ['.bin', '.param']) fs.copyFileSync(path.join(root, 'models', m + ext), path.join(dest, 'models', m + ext));
  }
  if (platform !== 'win32') fs.chmodSync(path.join(dest, exe), 0o755);
  fs.rmSync(work, { recursive: true, force: true });
  console.log('Mesin AI siap di', dest);
}

main().catch((e) => { console.error(e.message); process.exit(1); });
