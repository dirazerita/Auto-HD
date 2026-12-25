# Auto HD

Aplikasi desktop (Electron) untuk mengubah **banyak video resolusi rendah menjadi HD sekaligus**, siap diupload ke TikTok.

**Dibuat Oleh : Harindra Darmawan. Powered By Vibetool.Id**

## Fitur

- **Antrean banyak video**: tambah lewat tombol, seret-lepas file, atau seret satu folder. Semua diproses otomatis satu per satu (atau 2-3 sekaligus).
- **Standar upload TikTok**: hasil MP4 H.264 (High), yuv420p, warna BT.709, maks 60 fps, audio AAC 48 kHz, `faststart`. Default 1080x1920 (9:16).
- **Format**: 9:16 TikTok, rasio asli, 16:9, 1:1. Resolusi 1080p, 2K, 4K.
- **Video yang rasionya beda** (misal landscape ke 9:16): latar blur, potong penuh, atau garis hitam.
- **Mesin pembesar**:
  - *Cepat*: Lanczos + pertajam CAS. Jalan di semua komputer, cepat.
  - *AI Cepat*: Real-ESRGAN `realesr-animevideov3` (2x/3x/4x).
  - *AI Terbaik*: Real-ESRGAN `realesrgan-x4plus`. Paling detail, paling lama.
  - Mode AI butuh GPU yang mendukung Vulkan (NVIDIA, AMD, atau Intel dengan driver terbaru). Di GPU bawaan laptop (misal Intel UHD) AI bisa sangat lambat.
  - Sebelum mulai, aplikasi mengecek GPU dan mengukur kecepatan AI pada 1 frame. Kalau perkiraannya lebih dari 15 menit per video (atau 20x durasi untuk video panjang), AI macet, atau tidak ada GPU, video otomatis dikerjakan dengan mode Cepat dan alasannya ditampilkan. Bisa dimatikan di pengaturan.
- **Penjernih**: kurangi noise (4 tingkat), hilangkan kotak-kotak kompresi, ketajaman (4 tingkat), warna natural/cerah, haluskan gradasi (anti belang), stabilkan goyang ringan.
- **Gerak & suara**: 30/60 fps, "60 halus" (interpolasi gerak), ratakan volume ke −14 LUFS.
- **Pratinjau sebelum/sesudah** dengan penggeser, di posisi detik mana saja.
- **Sisa waktu** ditampilkan untuk tiap video, dihitung dari kecepatan yang sebenarnya.
- **Cek kelayakan TikTok** untuk setiap hasil (resolusi, codec, fps, ukuran file, rasio, durasi).
- Semua jalan **offline**: ffmpeg dan mesin AI sudah dibundel, tidak perlu instal apa pun lagi.

## Memasang di Windows

1. Buka tab **Actions** di repo ini, pilih run terbaru "Build Auto HD" yang hijau.
2. Unduh artifact **AutoHD-Windows** (file zip), lalu ekstrak.
3. Jalankan `AutoHD-Setup-x.y.z.exe` untuk dipasang, atau `AutoHD-Portable-x.y.z.exe` untuk langsung dipakai tanpa instal.
4. Installer belum ditandatangani (code signing), jadi Windows SmartScreen bisa memperingatkan. Pilih **More info → Run anyway**.

Hasil disimpan di folder `Auto-HD` di samping video asli, atau folder lain yang dipilih di aplikasi.

## Pengembangan

```bash
npm install
npm start            # jalankan aplikasi
npm test             # tes mesin proses video dengan ffmpeg bawaan
node scripts/fetch-ai.js   # (opsional) unduh mesin AI untuk dicoba saat development
npm run dist:win     # build installer Windows (paling mudah lewat GitHub Actions)
```

Struktur:

- `src/core/` mesin proses video (murni Node.js, bisa diuji tanpa tampilan): `pipeline.js` menyusun filter & pengaturan encode, `job.js` menjalankan proses, `probe.js` membaca info video.
- `src/main/` proses utama Electron (antrean, dialog, IPC).
- `src/renderer/` tampilan aplikasi.
- `.github/workflows/build.yml` tes di Linux dan Windows, lalu build installer Windows.

Komponen pihak ketiga dan lisensinya ada di [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
