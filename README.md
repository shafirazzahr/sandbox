# Platform AI Pengelolaan Ekosistem KA Nasional — Microservices + MySQL

UI prototipe (`web/`) terhubung ke backend microservices lewat **API Gateway**. Setiap service punya **database MySQL sendiri**.
Diuji pada Node.js 22 dan MariaDB 10.11 (kompatibel MySQL). Disarankan Node.js 20+ dan MySQL 8.

## Langkah menjalankan (Windows, MySQL Installer)
1. **Pastikan MySQL berjalan.** PowerShell: `Get-Service MySQL*` -> Status harus `Running`. Jika `Stopped`: buka `services.msc`, klik kanan **MySQL80** -> Start.
2. Ekstrak zip, buka terminal **di dalam folder yang berisi `package.json`**.
3. `npm install` (memasang driver `mysql2`).
4. `npm run db:setup` — masukkan password user `root` MySQL (yang Anda buat saat MySQL Installer). Skrip membuat 7 database (`akp_identity`, `akp_request`, `akp_gpu`, `akp_catalog`, `akp_survey`, `akp_notification`, `akp_broker`) dan 7 user yang hanya berhak atas database miliknya. Cukup dijalankan sekali.
5. `npm start`, lalu buka **http://localhost:8080**.
6. `Ctrl+C` untuk berhenti. Tabel dibuat otomatis oleh tiap service saat pertama berjalan.

Melihat data: buka **MySQL Workbench** -> koneksi lokal -> panel Schemas -> `akp_*`.

| Masalah | Penyebab / solusi |
|---|---|
| `ECONNREFUSED ... 3306` | Service MySQL belum jalan (langkah 1), atau port bukan 3306: `$env:MYSQL_PORT="3307"` lalu ulangi |
| `ER_ACCESS_DENIED_ERROR` saat `npm start` | `npm run db:setup` belum dijalankan |
| `Password root salah` saat db:setup | Gunakan password root dari MySQL Installer |
| Ingin reset data | MySQL Workbench: `DROP DATABASE akp_request;` dst., lalu `npm start` (tabel dibuat ulang) |

Variabel opsional: `MYSQL_HOST`, `MYSQL_PORT`, `DB_PREFIX` (default `akp`), `MYSQL_USER` + `MYSQL_PASSWORD` (satu user untuk semua service, mis. saat belajar). Password demo user service: `akp_demo_pw` — **ganti di produksi** (`database/init.sql`).

## Skenario demo (toast di kiri bawah; aliran event di http://localhost:8080/console.html)
1. **Akun Reviewer** -> setujui pengajuan **#003** (SINKRON: UI -> Gateway -> request-service).
2. **Akun Validator** -> setujui **#003**.
3. Toast muncul sendiri (ASINKRON lewat broker): alokasi GPU -> kredensial dataset -> semua sumber daya siap.
4. **Akun Pengguna** -> Portal GPU -> reservasi (kapasitas & kuota dicek gpu-service, dengan penguncian baris MySQL).
5. Form pengajuan GPU: divalidasi sinkron ke identity, gpu, catalog.
6. Form OWASP & survei kepuasan -> survey-service.
Matikan toast: `?toast=0` pada URL.

## Arsitektur
```
Browser/UI -> api-bridge.js -> API Gateway :8080 (JWT, rate limit, routing, correlation-id)
   ├─ identity :4001 ── login, token API dataset           (akp_identity)
   ├─ request  :4002 ── pengajuan, review, validasi, saga  (akp_request)
   ├─ gpu      :4003 ── alokasi, reservasi, job            (akp_gpu)
   ├─ catalog  :4004 ── dataset, hak akses                 (akp_catalog)
   ├─ survey   :4005 ── assessment risiko, survei          (akp_survey)
   └─ notification :4006 ── konsumen event                 (akp_notification)
Event Broker :4000 ── pub/sub durable, retry+backoff, dead-letter   (akp_broker)
```
| Pola | Di mana |
|---|---|
| Database per service | 1 database + 1 user MySQL per service. User `akp_identity` ditolak membaca `akp_request` (error 1142) |
| Synchronous | `request` -> `identity`, `gpu`, `catalog` saat submit (timeout + circuit breaker); `/internal/*` tidak terekspos gateway |
| API Gateway | `gateway/index.js`: satu pintu, JWT, rate limit, header `x-user-*` palsu dibuang |
| Asynchronous | `request.approved` -> gpu, catalog -> identity -> `request.provisioned` -> notification. Transactional outbox + consumer idempoten (dalam transaksi MySQL) |
| Konkurensi | `SELECT ... FOR UPDATE`: review/validasi ganda ditolak 409, kapasitas GPU tidak bisa dipesan ganda, secret token keluar sekali |

## Pemetaan UI -> API (`web/api-bridge.js`)
| Aksi di UI | Panggilan |
|---|---|
| Kirim pengajuan GPU | `POST /api/requests` |
| Reviewer/Validator setuju/tolak kartu 002 & 003 | `POST /api/requests/{id}/review` dan `/validate` |
| Ajukan/batalkan reservasi (Portal GPU) | `POST /api/gpu/reservations`, `DELETE ...` |
| Form OWASP / survei kepuasan | `POST /api/surveys/assessment` dan `/satisfaction` |
| Akun di pojok atas | Login otomatis ke akun demo yang sesuai |

Kartu 002/003 dipetakan ke pengajuan demo `req_demo_002/003` (di-seed). Pengajuan baru dari form tersimpan di backend, tetapi UI belum punya kartu reviewer untuk pengajuan baru (lihat `/console.html`). Katalog di `data_sandbox.html` masih dirender dari data di file itu sendiri; ID dataset-nya sudah di-seed ke catalog-service.

## Tes
`$env:MYSQL_ROOT_PASSWORD="password-root"` lalu:
- `npm test` — 36 tes backend (membuat database sementara `akptxxxx_*`, dihapus otomatis)
- `npm run test:ui` — 19 tes pada halaman asli via jsdom

## Akun demo (ganti di produksi)
`pemohon@ / reviewer@ / validator@ / admin@kai.example` — sandi `pemohon123 / reviewer123 / validator123 / admin123`

## Docker (belum diuji di lingkungan pembuatan)
`docker compose up --build` dengan `MYSQL_ROOT_PASSWORD`, `JWT_SECRET`, `INTERNAL_KEY`. Hanya gateway yang membuka port. Produksi: ganti event-broker dengan RabbitMQ/Kafka; kontrak event tetap.


## Permohonan akses dataset (sudah tersimpan ke database)

Fitur **Ajukan Akses** di `data_sandbox.html` kini tersambung ke **catalog-service** lewat API Gateway (`web/data-access-sync.js`). Tampilan tidak berubah.

| Aksi di UI | Panggilan | Hasil di database `akp_catalog` |
|---|---|---|
| Pengguna mengirim formulir permohonan | `POST /api/catalog/access-requests` | baris baru di `access_requests` (status `Menunggu Verifikasi`) |
| Admin menyetujui / menolak | `POST /api/catalog/access-requests/:id/decision` | status `Disetujui` / `Ditolak`; jika disetujui, baris di `dataset_grants` |
| Membuka halaman / pindah perspektif | `GET /api/catalog/access-requests` | permohonan dibaca dari database, tetap ada setelah muat ulang |

Pola komunikasi: permohonan baru dan keputusan diumumkan sebagai pesan `dataset.access.requested` dan `dataset.access.decided` lewat event broker (asinkron); notification-service memberi tahu admin dan pemohon.

Cek di MySQL Workbench: `SELECT id, dataset_id, status, submitted_at FROM akp_catalog.access_requests ORDER BY seq DESC;`

Belum tersambung: Tambah Data, Kebutuhan Data, riwayat Audit Trail (masih lokal di halaman), dan penerbitan API Key sungguhan (kunci di halaman masih tiruan sisi klien). Permohonan contoh bawaan (REQ-2026-0141 dst.) tetap data lokal.


## Tambah Data (sudah tersimpan ke database)

Fitur **Tambah Data** (halaman Tambah Data untuk Pengguna/Admin, dan **Manajemen Data → Tambah Dataset Baru** untuk Admin) serta **Validasi Tambah Data** oleh Admin Validator kini tersambung ke **catalog-service** lewat API Gateway (`web/data-access-sync.js`). Tampilan tidak berubah.

| Aksi di UI | Panggilan | Hasil di database `akp_catalog` |
|---|---|---|
| Mengirim formulir Tambah Data | `POST /api/catalog/dataset-submissions` | baris baru di `dataset_submissions` (status `Menunggu Validasi`); ID `DS-KOM-022` dst. dibuat server |
| Validator menekan ACC / Tolak | `POST /api/catalog/dataset-submissions/:id/validation` | status `Disetujui` / `Ditolak`; jika disetujui, dataset masuk tabel `datasets` (+ `lineage`) |
| Membuka halaman / pindah menu | `GET /api/catalog/dataset-submissions` | dataset dibaca dari database dan tetap ada setelah dimuat ulang |

Dataset yang disetujui langsung dikenali layanan lain: bisa dipilih saat pengajuan GPU (validasi sinkron request-service) dan bisa diajukan aksesnya. Dataset berstatus Private yang disetujui hanya terlihat oleh pemiliknya (tabel `private_datasets`). Pesan `dataset.submission.created` / `dataset.submission.decided` diumumkan lewat event broker; notification-service memberi tahu validator dan pemilik.

Keamanan: server menentukan ID dan status, hanya peran yang tepat yang boleh membuat/memutuskan, dan field yang ditampilkan UI tanpa escape HTML (layer, format, versi, ukuran, sensitivitas) dibatasi ke daftar/pola aman.

Cek di MySQL Workbench: `SELECT id, title, visibility, status FROM akp_catalog.dataset_submissions ORDER BY seq DESC;`

Belum tersambung: isi berkas yang dipilih saat Tambah Data (UI hanya mengirim nama dan ukuran berkas, belum ada penyimpanan berkas) dan Audit Trail.


## Kebutuhan Data dan Manajemen Data (sudah tersimpan ke database)

Keduanya tersambung ke **catalog-service** lewat API Gateway (`web/data-access-sync.js`). Tampilan tidak berubah.

**Kebutuhan Data** (tabel `data_needs`)

| Aksi di UI | Panggilan | Hasil |
|---|---|---|
| Pengguna mengirim usulan | `POST /api/catalog/data-needs` | baris baru, ID `NEED-2026-003` dst. dibuat server |
| Admin "Penuhi Kebutuhan Data Ini" | `POST .../:id/claim` | penyedia tercatat, status Menunggu Peninjauan (satu penyedia per usulan) |
| Admin ubah status / "Batal Penuhi" | `POST .../:id/status`, `POST .../:id/unclaim` | status berubah / penyedia dilepas |
| Admin Tambah Data untuk usulan | (lewat Tambah Data) | dataset tertaut otomatis, status Dalam Kurasi; saat Validator setuju menjadi Tersedia di Katalog, saat ditolak kembali Menunggu Peninjauan |

**Manajemen Data** (tabel `dataset_submissions`, `dataset_versions`, `datasets`)

| Aksi di UI | Panggilan | Hasil |
|---|---|---|
| Admin "Ubah / Perbarui" | `POST /api/catalog/dataset-submissions/:id/update` | data diperbarui, riwayat versi bertambah, katalog ikut diperbarui |
| Admin "Hapus" | `DELETE /api/catalog/dataset-submissions/:id` | dataset, versi, lineage, hak akses dihapus; permohonan akses yang menunggu otomatis ditolak sistem; usulan kebutuhan data yang tertaut dilepas |

Aturan: Admin hanya dapat mengubah/menghapus dataset Public atau Private miliknya sendiri, dan hanya pemilik data yang boleh menjadikan datasetnya Private. Pemilik diberi tahu (asinkron) saat datasetnya diubah/dihapus Admin. Dataset contoh bawaan (DS-KOM-001..021) dan usulan NEED-2026-001/002 tetap lokal; halaman memberi tahu bila perubahan tidak disimpan ke database.

Cek di MySQL Workbench: `SELECT id, title, status, provider_name, linked_dataset_id FROM akp_catalog.data_needs ORDER BY seq DESC;` dan `SELECT dataset_id, version, vdate, changes FROM akp_catalog.dataset_versions ORDER BY seq DESC;`
