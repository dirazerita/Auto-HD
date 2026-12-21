'use strict';
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { ffmpegPath } = require('../src/core/binaries');

const TMP = path.join(__dirname, '.tmp');

/** Membuat video contoh resolusi rendah (pola uji bergerak + nada) supaya tes tidak butuh file luar. */
function makeSample(name, { w, h, seconds = 2, fps = 30, audio = true, extra = [] }) {
  fs.mkdirSync(TMP, { recursive: true });
  const out = path.join(TMP, name);
  if (fs.existsSync(out)) return out;
  const args = ['-hide_banner', '-loglevel', 'error', '-y',
    '-f', 'lavfi', '-i', `testsrc2=size=${w}x${h}:rate=${fps}:duration=${seconds}`];
  if (audio) args.push('-f', 'lavfi', '-i', `sine=frequency=440:duration=${seconds}`);
  args.push('-c:v', 'libx264', '-preset', 'veryfast', '-crf', '35', '-pix_fmt', 'yuv420p', ...extra);
  if (audio) args.push('-c:a', 'aac', '-shortest');
  args.push(out);
  execFileSync(ffmpegPath(), args);
  return out;
}

module.exports = { TMP, makeSample };
