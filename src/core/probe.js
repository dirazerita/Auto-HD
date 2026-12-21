'use strict';
const { execFile } = require('child_process');
const { ffprobePath } = require('./binaries');

function parseRate(r) {
  if (!r || typeof r !== 'string') return 0;
  const [n, d] = r.split('/').map(Number);
  if (!d) return n || 0;
  return n / d;
}

function rotationOf(stream) {
  let rot = 0;
  if (stream.tags && stream.tags.rotate) rot = Number(stream.tags.rotate) || 0;
  for (const sd of stream.side_data_list || []) {
    if (typeof sd.rotation === 'number') rot = sd.rotation;
  }
  return ((Math.round(rot) % 360) + 360) % 360;
}

function sarOf(stream) {
  const s = stream.sample_aspect_ratio;
  if (!s || s === '0:1' || s === 'N/A') return 1;
  const [n, d] = s.split(':').map(Number);
  return n > 0 && d > 0 ? n / d : 1;
}

/** Membaca info video: ukuran tampil (sudah memperhitungkan rotasi & SAR), durasi, fps, audio. */
function probe(file) {
  return new Promise((resolve, reject) => {
    execFile(
      ffprobePath(),
      ['-v', 'error', '-print_format', 'json', '-show_streams', '-show_format', file],
      { maxBuffer: 16 * 1024 * 1024, windowsHide: true },
      (err, stdout) => {
        if (err) return reject(new Error('File tidak bisa dibaca sebagai video.'));
        let data;
        try { data = JSON.parse(stdout); } catch (e) { return reject(new Error('Info video tidak terbaca.')); }
        const v = (data.streams || []).find((s) => s.codec_type === 'video' && !(s.disposition && s.disposition.attached_pic));
        if (!v) return reject(new Error('Tidak ada gambar video di file ini.'));
        const a = (data.streams || []).find((s) => s.codec_type === 'audio');
        const rot = rotationOf(v);
        const sar = sarOf(v);
        let w = Math.round((v.width || 0) * sar);
        let h = v.height || 0;
        if (rot === 90 || rot === 270) [w, h] = [h, w];
        let fps = parseRate(v.avg_frame_rate) || parseRate(v.r_frame_rate) || 30;
        if (!isFinite(fps) || fps <= 0 || fps > 240) fps = parseRate(v.r_frame_rate) || 30;
        const duration = Number(data.format && data.format.duration) || Number(v.duration) || 0;
        const fieldOrder = v.field_order || 'unknown';
        resolve({
          file,
          width: w,
          height: h,
          codedWidth: v.width,
          codedHeight: v.height,
          rotation: rot,
          sar,
          fps: Math.round(fps * 1000) / 1000,
          rFrameRate: v.r_frame_rate,
          duration,
          frames: Math.max(1, Math.round(duration * fps)),
          codec: v.codec_name,
          pixFmt: v.pix_fmt,
          interlaced: ['tt', 'bb', 'tb', 'bt'].includes(fieldOrder),
          hasAudio: !!a,
          audioCodec: a ? a.codec_name : null,
          bitrate: Number(data.format && data.format.bit_rate) || 0,
          sizeBytes: Number(data.format && data.format.size) || 0,
          formatName: data.format && data.format.format_name,
        });
      }
    );
  });
}

module.exports = { probe, parseRate };
