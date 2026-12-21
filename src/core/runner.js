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

/** Menjalankan Real-ESRGAN pada satu folder gambar. onCount(jumlahSelesai) dipanggil berkala. */
function runRealEsrgan({ inDir, outDir, model, scale, total, onCount, signal }) {
  return new Promise((resolve, reject) => {
    const exe = aiExePath();
    if (!exe || !fs.existsSync(exe)) return reject(new Error('Mesin AI tidak ditemukan di aplikasi ini. Pakai mode Cepat.'));
    if (signal && signal.aborted) return reject(new Cancelled());
    const args = ['-i', inDir, '-o', outDir, '-n', model, '-s', String(scale), '-f', 'png', '-m', path.join(path.dirname(exe), 'models')];
    const child = spawn(exe, args, { windowsHide: true, cwd: path.dirname(exe) });
    let stderr = '';
    child.stderr.on('data', (d) => { stderr = (stderr + d.toString()).slice(-6000); });
    child.stdout.on('data', (d) => { stderr = (stderr + d.toString()).slice(-6000); });
    const timer = setInterval(() => {
      try { onCount && onCount(fs.readdirSync(outDir).length); } catch (_) { /* abaikan */ }
    }, 1000);
    const onAbort = () => killTree(child);
    if (signal) signal.addEventListener('abort', onAbort, { once: true });
    child.on('error', (e) => { clearInterval(timer); reject(e); });
    child.on('close', (code) => {
      clearInterval(timer);
      if (signal) signal.removeEventListener('abort', onAbort);
      if (signal && signal.aborted) return reject(new Cancelled());
      let done = 0;
      try { done = fs.readdirSync(outDir).length; } catch (_) { /* abaikan */ }
      if (code === 0 && done >= total) return resolve();
      const vk = /vulkan|vkCreate|gpu|invalid gpu device/i.test(stderr);
      const err = new Error(vk
        ? 'Mode AI butuh kartu grafis (GPU) yang mendukung Vulkan dan driver terbaru. Pakai mode Cepat bila GPU tidak tersedia.'
        : `Mesin AI gagal memproses video (kode ${code}).`);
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
    child.kill('SIGKILL');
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
