# AI Eng Sandbox

Portal layanan infrastruktur AI, bagian dari Platform AI Pengelolaan Ekosistem KA Nasional. Pengguna mengajukan pemakaian GPU dan dataset, lalu reviewer, validator, dan admin memprosesnya. Status: prototipe.

## Fitur
- Pengajuan GPU dengan persetujuan bertahap
- Permohonan akses dataset
- Tambah Data, Kebutuhan Data, dan Manajemen Data
- Form OWASP dan survei kepuasan

## Teknologi
- **Frontend:** HTML, CSS, JavaScript
- **Backend:** Node.js (microservices dengan API Gateway)
- **Database:** MySQL, satu database per service (`sandbox_*`)
- **Deploy:** Railway

## Struktur folder
```
ai-ka-platform/
├── web/                          # Tampilan (frontend)
│   ├── index.html                # Halaman utama
│   ├── data_sandbox.html         # AI Data Sandbox
│   ├── portal_gpu_komdigi_responsive (2).html   # Portal GPU
│   ├── GPU_Sharing___Survei_Kepuasan_Pengguna.html   # Survei kepuasan
│   ├── form_survei_kesesuaian_data_owaps.html        # Form OWASP
│   ├── console.html              # Pemantau aliran event
│   ├── api-bridge.js             # Penghubung halaman ke API
│   └── data-access-sync.js       # Penghubung Data Sandbox ke database
├── gateway/index.js              # Pintu masuk semua permintaan
├── services/                     # Backend, satu folder per layanan
│   ├── identity/                 # Login dan pengguna
│   ├── request/                  # Pengajuan, review, validasi
│   ├── gpu/                      # Alokasi dan reservasi GPU
│   ├── catalog/                  # Dataset dan hak akses
│   ├── survey/                   # Survei dan assessment
│   ├── notification/             # Notifikasi
│   └── event-broker/             # Pengantar pesan antar layanan
├── shared/lib.js                 # Kode yang dipakai bersama
├── database/init.sql             # Membuat database dan user
├── scripts/                      # Skrip setup dan menjalankan
├── tests/                        # Pengujian
├── start-all.js                  # Menjalankan semua layanan
├── Dockerfile                    # Dipakai Railway saat build
├── docker-compose.yml            # Menjalankan dengan Docker
└── package.json                  # Daftar pustaka dan perintah
```

## Akses mockup
[https://app-production-71cbd741.up.railway.app](https://app-production-71cbd741.up.railway.app/)
