'use strict';
const { spawn, execFile } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { ffmpegPath, aiExePath } = require('./binaries');

let availCache = null;
/** Daftar filter yang tersedia di ffmpeg bawaan (agar fitur menyesuaikan diri bila ada yang tidak ada). */
function availableFilters() {
  if (availCache) return Promise.resolve(availCache);
  return new Promise((resolve) => {
    execFile(ffmpegPath(), ['-hide_banner', '-filters'], { maxBuffer: 8 * 1024 * 1024, windowsHide: true }, (err, stdout) => {
      const set = new Set();
      for (const line of String(stdout || '').split('\n')) {
        const m = line.match(/^\s*[TSC.]{3}\s+(\S+)\s+\S+->\S+/);
        if (m) set.add(m[1]);
      }
      availCache = set;
      resolve(set);
    });
  });
}

class Cancelled extends Error {
  constructor() { super('Dibatalkan'); this.cancelled = true; }
}

/**
 * Menjalankan ffmpeg dengan laporan kemajuan.
 * onTime(detik) dipanggil saat ffmpeg melaporkan posisi waktu keluaran.
 */
function runFfmpeg(args, { onTime, signal } = {}) {
  return new Promise((resolve, reject) => {
    if (signal && signal.aborted) return reject(new Cancelled());
    const full = ['-nostdin', '-loglevel', 'error', '-progress', 'pipe:1', '-nostats', ...args];
    const child = spawn(ffmpegPath(), full, { windowsHide: true });
    let stderr = '';
    let buf = '';
    child.stdout.on('data', (d) => {
      buf += d.toString();
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i).trim();
        buf = buf.slice(i + 1);
        const m = line.match(/^out_time_(?:us|ms)=(\d+)/);
        if (m && onTime) onTime(Number(m[1]) / 1e6);
      }
    });
    child.stderr.on('data', (d) => { stderr = (stderr + d.toString()).slice(-8000); });
    const onAbort = () => killTree(child);
    if (signal) signal.addEventListener('abort', onAbort, { once: true });
    child.on('error', (e) => reject(e));
    child.on('close', (code) => {
      if (signal) signal.removeEventListener('abort', onAbort);
      if (signal && signal.aborted) return reject(new Cancelled());
      if (code === 0) return resolve();
      const err = new Error(friendlyError(stderr) || `ffmpeg berhenti dengan kode ${code}`);
      err.detail = stderr;
      reject(err);
    });
  });
}

/**
 * Menjalankan Real-ESRGAN pada satu folder gambar. onCount(jumlahSelesai) dipanggil berkala.
 * gpu = nomor GPU yang dipakai (null = pilihan mesin). stallMs = batas waktu tanpa frame baru;
 * bila terlewati, proses dihentikan dan error.stalled = true.
 */
function runRealEsrgan({ inDir, outDir, model, scale, total, onCount, signal, gpu = null, stallMs = 0 }) {
  return new Promise((resolve, reject) => {
    const exe = aiExePath();
    if (!exe || !fs.existsSync(exe)) return reject(new Error('Mesin AI tidak ditemukan di aplikasi ini. Pakai mode Cepat.'));
    if (signal && signal.aborted) return reject(new Cancelled());
    const args = ['-i', inDir, '-o', outDir, '-n', model, '-s', String(scale), '-f', 'png', '-j', '1:2:2',
      '-m', path.join(path.dirname(exe), 'models')];
    if (gpu !== null && gpu !== undefined) args.push('-g', String(gpu));
    // Di Linux/Mac dijalankan sebagai grup proses sendiri supaya bisa dihentikan beserta anak prosesnya.
    const child = spawn(exe, args, { windowsHide: true, cwd: path.dirname(exe), detached: process.platform !== 'win32' });
    let stderr = '';
    let stalled = false;
    child.stderr.on('data', (d) => { stderr = (stderr + d.toString()).slice(-6000); });
    child.stdout.on('data', (d) => { stderr = (stderr + d.toString()).slice(-6000); });
    let lastCount = -1;
    let lastChange = Date.now();
    const timer = setInterval(() => {
      let n = 0;
      try { n = fs.readdirSync(outDir).length; } catch (_) { /* abaikan */ }
      if (n !== lastCount) { lastCount = n; lastChange = Date.now(); if (onCount) onCount(n); }
      if (stallMs && Date.now() - lastChange > stallMs && n < total) { stalled = true; killTree(child); }
    }, 500);
    const onAbort = () => killTree(child);
    if (signal) signal.addEventListener('abort', onAbort, { once: true });
    child.on('error', (e) => { clearInterval(timer); reject(e); });
    child.on('close', (code) => {
      clearInterval(timer);
      if (signal) signal.removeEventListener('abort', onAbort);
      if (signal && signal.aborted) return reject(new Cancelled());
      let done = 0;
      try { done = fs.readdirSync(outDir).length; } catch (_) { /* abaikan */ }
      if (onCount) onCount(done);
      if (!stalled && code === 0 && done >= total) return resolve({ stderr });
      let err;
      if (stalled) {
        err = new Error(`Mesin AI berhenti bergerak (tidak ada frame baru selama ${Math.round(stallMs / 1000)} detik).`);
        err.stalled = true;
      } else if (/vulkan|vkCreate|invalid gpu device/i.test(stderr)) {
        err = new Error('Mode AI butuh kartu grafis (GPU) yang mendukung Vulkan dan driver terbaru.');
        err.noGpu = true;
      } else {
        err = new Error(`Mesin AI gagal memproses video (kode ${code}).`);
      }
      err.detail = stderr;
      reject(err);
    });
  });
}

function friendlyError(stderr) {
  const s = String(stderr || '');
  if (/No space left on device/i.test(s)) return 'Ruang disk penuh. Kosongkan ruang lalu coba lagi.';
  if (/Permission denied/i.test(s)) return 'Tidak punya izin menulis ke folder hasil. Pilih folder lain.';
  if (/Invalid data found|moov atom not found/i.test(s)) return 'File video rusak atau tidak lengkap.';
  const last = s.trim().split('\n').filter(Boolean).pop();
  return last ? `Gagal memproses: ${last.slice(0, 200)}` : '';
}

function killTree(child) {
  if (!child || child.exitCode !== null) return;
  if (process.platform === 'win32') {
    try { spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true }); } catch (_) { child.kill(); }
  } else {
    try { process.kill(-child.pid, 'SIGKILL'); } catch (_) { try { child.kill('SIGKILL'); } catch (__) { /* sudah berhenti */ } }
  }
}

function makeTempDir(prefix = 'autohd-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function rmrf(p) {
  try { fs.rmSync(p, { recursive: true, force: true }); } catch (_) { /* abaikan */ }
}

/** Ambil satu frame sebagai gambar (buffer). */
function grabFrame(args) {
  return new Promise((resolve, reject) => {
    execFile(ffmpegPath(), ['-nostdin', '-loglevel', 'error', ...args],
      { encoding: 'buffer', maxBuffer: 64 * 1024 * 1024, windowsHide: true },
      (err, stdout, stderr) => {
        if (err) return reject(new Error(friendlyError(stderr && stderr.toString()) || 'Gagal mengambil gambar dari video.'));
        resolve(stdout);
      });
  });
}

module.exports = { availableFilters, runFfmpeg, runRealEsrgan, Cancelled, makeTempDir, rmrf, grabFrame, killTree };
