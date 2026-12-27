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
| Folder | Isi |
|---|---|
| `web/` | Tampilan |
| `gateway/` | Pintu masuk semua permintaan |
| `services/` | Logika tiap layanan |
| `shared/` | Kode bersama |
| `database/` | Skrip database |

## Menjalankan di laptop
1. Pastikan MySQL berjalan.
2. `npm install`
3. `npm run db:setup` (cukup sekali)
4. `npm start`
5. Buka http://localhost:8080

## Deploy
Push ke branch `main`, lalu Railway memperbarui otomatis. Cek kondisi layanan di `/api/health`.

## Belum tersedia
- Login dengan akun sendiri (saat ini otomatis memakai akun demo)
- Penyimpanan isi berkas dan Audit Trail
- Penyimpanan Project

## Melihat data
Buka MySQL Workbench, lalu lihat database `sandbox_*` di panel Schemas.