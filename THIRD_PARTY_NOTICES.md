# Komponen pihak ketiga di Auto HD

Auto HD membundel program berikut. Masing-masing tetap berlisensi sesuai pemiliknya.

| Komponen | Kegunaan | Lisensi | Sumber |
|---|---|---|---|
| FFmpeg (lewat paket `ffmpeg-static`) | Membaca, membersihkan, memperbesar dan menyimpan video | GPL v3 (build statis dengan libx264) | https://ffmpeg.org, https://github.com/eugeneware/ffmpeg-static |
| FFprobe (lewat paket `ffprobe-static`) | Membaca info video | GPL v3 | https://ffmpeg.org |
| Real-ESRGAN ncnn Vulkan v0.2.5.0 | Mode AI (memperbesar dengan AI) | BSD-3-Clause | https://github.com/xinntao/Real-ESRGAN |
| ncnn | Mesin jalannya model AI | BSD-3-Clause | https://github.com/Tencent/ncnn |
| Electron | Kerangka aplikasi desktop | MIT | https://www.electronjs.org |

FFmpeg dijalankan sebagai program terpisah dan tidak diubah. Kode sumber FFmpeg tersedia di situs resminya.
