'use strict';
// Lokasi ffmpeg, ffprobe dan mesin AI (Real-ESRGAN) yang dibundel bersama aplikasi.
const fs = require('fs');
const path = require('path');

function unpacked(p) {
  // Di aplikasi terpaket, binary berada di app.asar.unpacked, bukan di dalam app.asar.
  return p ? p.replace(/app\.asar([\\/])/, 'app.asar.unpacked$1') : p;
}

function ffmpegPath() {
  if (process.env.AUTOHD_FFMPEG) return process.env.AUTOHD_FFMPEG;
  return unpacked(require('ffmpeg-static'));
}

function ffprobePath() {
  if (process.env.AUTOHD_FFPROBE) return process.env.AUTOHD_FFPROBE;
  return unpacked(require('ffprobe-static').path);
}

// Folder mesin AI: saat dikemas ada di resources/ai, saat development di <repo>/resources/ai/<platform>.
function aiDir() {
  if (process.env.AUTOHD_AI_DIR) return process.env.AUTOHD_AI_DIR;
  const candidates = [];
  if (process.resourcesPath) candidates.push(path.join(process.resourcesPath, 'ai'));
  candidates.push(path.join(__dirname, '..', '..', 'resources', 'ai', process.platform));
  for (const dir of candidates) {
    if (fs.existsSync(path.join(dir, aiExeName()))) return dir;
  }
  return null;
}

function aiExeName() {
  return process.platform === 'win32' ? 'realesrgan-ncnn-vulkan.exe' : 'realesrgan-ncnn-vulkan';
}

function aiExePath() {
  if (process.env.AUTOHD_AI_EXE) return process.env.AUTOHD_AI_EXE;
  const dir = aiDir();
  return dir ? path.join(dir, aiExeName()) : null;
}

module.exports = { ffmpegPath, ffprobePath, aiDir, aiExePath, unpacked };
