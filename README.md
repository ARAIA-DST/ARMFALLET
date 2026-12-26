# Family Wallet — PWA + Google Apps Script

Family Wallet adalah PWA keuangan keluarga untuk dua pengguna. Versi 1.2.0 memakai:

- **Frontend:** HTML, CSS, JavaScript tanpa framework.
- **Hosting + API proxy:** Vercel (region Singapore / `sin1`).
- **Backend:** Google Apps Script Web App.
- **Database:** satu Google Spreadsheet dengan enam sheet: `Users`, `Wallets`, `Transactions`, `Categories`, `AuditLogs`, `Savings`.
- **Bukti nota:** Google Drive, folder privat.
- **Offline:** shell aplikasi di-cache Service Worker; transaksi disimpan dalam IndexedDB dan dikirim saat koneksi kembali.

Tidak memerlukan Firebase, Google Cloud project tambahan, atau library frontend eksternal.

## Fitur versi 1.2.0

1. Login dengan PIN 6 digit tanpa username. PIN setiap anggota harus berbeda.
2. Dashboard gabungan untuk dua anggota keluarga.
3. Sepuluh dompet awal: dompet pribadi (Cash, BCA, BNI, Mandiri, SeaBank, Flip) dan dompet istri (BCA, Mandiri, DANA, GoPay).
4. Catatan income, expense, dan transfer antar-dompet.
5. Transfer disimpan sebagai satu transaksi internal: saldo dompet asal berkurang dan saldo tujuan bertambah. Transfer tidak menambah income atau expense keluarga.
6. Foto nota dari kamera/galeri dikompres di perangkat dan disimpan ke folder Drive privat.
7. Geolocation diminta saat menyimpan transaksi. Koordinat disimpan di `Transactions` dan `AuditLogs`, tidak ditampilkan di antarmuka.
8. Transaksi offline masuk antrean lokal, ditampilkan sebagai `PENDING`, lalu disinkronkan dengan idempotensi saat online.
9. Riwayat, saldo setiap dompet, cashflow bulanan, pengeluaran per kategori, dan saldo per anggota.
10. Ubah PIN dan logout.
11. Savings Goals dengan alokasi virtual dan rekening khusus.
12. Dashboard memiliki filter keluarga/anggota, total aset, total alokasi tabungan, dan dana tersedia.
13. Privacy mode menyamarkan nominal di seluruh layar.
14. Validasi backend dan offline queue mencegah expense/transfer memakai saldo yang sudah dialokasikan ke tabungan.

## Batas fungsi yang perlu diketahui

- **Belum ada koneksi mutasi bank otomatis.** BCA, BNI, Mandiri, SeaBank, Flip, DANA, dan GoPay dicatat sebagai dompet manual. Integrasi rekening pribadi memerlukan API/mitra resmi dan persetujuan masing-masing penyedia. Versi ini belum membaca aplikasi bank.
- **Foto nota sudah dapat diambil dan disimpan, tetapi OCR otomatis belum diaktifkan.** Nominal, toko, dan item nota tetap diinput atau dikoreksi manual. OCR dapat ditambahkan sebagai fase berikutnya.
- **Login pertama wajib online.** Setelah pernah login dan dashboard berhasil dimuat, aplikasi dapat dibuka offline pada perangkat yang sama selama data lokal belum dihapus. Jika token 12 jam kedaluwarsa, transaksi lokal tetap antre; masuk kembali dengan PIN saat online untuk melanjutkan sinkronisasi.
- Sinkronisasi berjalan saat aplikasi terbuka dan koneksi tersedia. Browser yang menutup seluruh proses tidak dapat dijamin menjalankan sinkronisasi latar belakang pada semua perangkat.
- Jika izin lokasi ditolak, browser tidak mendukung lokasi, atau waktu pengambilan habis, transaksi tetap dapat disimpan tetapi koordinat kosong.
- Setiap transaksi baru dibuat dari dompet milik anggota yang sedang login. Transfer dapat menuju dompet siapa pun di keluarga.
- Dashboard menampilkan seluruh saldo kedua anggota karena pilihan akses yang ditetapkan adalah `both`.
- Data transaksi pada layar riwayat mengambil 100 transaksi terbaru dari server pada versi awal.

---

# A. Persiapan

Siapkan:

1. Akun Google yang akan menjadi pemilik spreadsheet dan folder bukti nota.
2. Akun GitHub.
3. Akun Vercel.
4. Dua PIN 6 digit yang berbeda untuk kamu dan istri.
5. Satu secret acak minimal 32 karakter. Contoh cara membuatnya di terminal:

```bash
openssl rand -hex 32
```

Jangan gunakan contoh secret yang sama di banyak aplikasi. Simpan secret dengan aman. **Jangan menaruh secret, PIN, atau token di file frontend maupun repository GitHub.**

# B. Setup Google Apps Script

## 1. Buat project

1. Buka <https://script.google.com/home>.
2. Pilih **New project** dan beri nama `Family Wallet Backend`.
3. Hapus isi `Code.gs`, lalu salin seluruh isi file `gas/Code.gs` dari repository ini.
4. Buka **Project Settings** (ikon roda gigi), aktifkan tampilan file manifest `appsscript.json`.
5. Buka `appsscript.json`, lalu ganti isinya dengan konten file `gas/appsscript.json`.

## 2. Isi Script Properties

Di **Project Settings → Script Properties**, buat tiga property berikut:

| Property | Value |
|---|---|
| `PROXY_SECRET` | Secret acak minimal 32 karakter yang kamu buat |
| `SETUP_PIN_1` | PIN 6 digit milik kamu |
| `SETUP_PIN_2` | PIN 6 digit milik istri, wajib berbeda |

Jangan beri spasi di awal/akhir. Property `PIN_PEPPER` akan dibuat otomatis saat inisialisasi. Dua property PIN setup akan dihapus otomatis sesudah setup berhasil.

## 3. Jalankan inisialisasi

1. Pilih fungsi `initializeFamilyWallet` pada dropdown fungsi di editor Apps Script.
2. Klik **Run**.
3. Selesaikan layar izin Google untuk Spreadsheet dan Drive.
4. Buka **Execution log**. URL spreadsheet dan ID folder receipt akan dicatat di log.

Jika sebelumnya muncul error `You can't remove all the sheets in a document`, gunakan `gas/Code.gs` versi terbaru dari paket ini. Versi terbaru mempertahankan sheet bawaan yang kosong dengan mengganti namanya menjadi `Users`, bukan menghapusnya. Setelah mengganti kode di Apps Script, jalankan kembali `initializeFamilyWallet()`. Karena error lama terjadi sebelum proses seed dan penghapusan PIN setup, properti `SETUP_PIN_1` dan `SETUP_PIN_2` biasanya masih tersedia.
5. Periksa Google Drive. Harus ada spreadsheet `Family Wallet Database` dan folder `Family Wallet Receipts`.

Inisialisasi versi Savings membuat enam sheet:

| Sheet | Isi |
|---|---|
| `Users` | Dua akun dan hash PIN |
| `Wallets` | Sepuluh dompet, pemilik, jenis, saldo awal |
| `Transactions` | Income, expense, transfer, nota, dan lokasi |
| `Categories` | Kategori pemasukan dan pengeluaran |
| `AuditLogs` | Login, perubahan PIN, pembuatan transaksi, perangkat, dan lokasi |
| `Savings` | Tujuan tabungan dan mutasi alokasi per dompet |

### Isi saldo awal

Semua dompet dibuat dengan saldo awal `0`. Sebelum pemakaian, buka sheet `Wallets` dan isi kolom `opening_balance` sesuai saldo nyata setiap rekening/dompet. Jangan mengubah urutan atau nama header. Nilai ini menjadi saldo pembuka; transaksi setelahnya akan menambah/mengurangi saldo.

### Ubah nama akun

Di sheet `Users`, kamu dapat mengganti `Saya` dan `Istri` pada kolom `display_name`. Jangan mengubah `user_id`, `pin_salt`, atau `pin_hash`.

## 4. Deploy Apps Script sebagai Web App

1. Klik **Deploy → New deployment**.
2. Pada **Select type**, pilih **Web app**.
3. **Execute as:** `Me`.
4. **Who has access:** `Anyone`.
5. Klik **Deploy**, setujui izin bila diminta, lalu salin URL yang berakhiran `/exec`.

URL ini menjadi `FAMILY_WALLET_GAS_URL` di Vercel. Backend memeriksa `PROXY_SECRET` sebelum menerima aksi API. Jangan menaruh URL deployment bersama secret di frontend.

Jika opsi akses `Anyone` tidak tersedia, kebijakan akun/Google Workspace dapat membatasi deployment web app publik. Gunakan akun Google yang mengizinkan deployment tersebut atau minta admin Workspace memeriksa kebijakannya.

> Setelah mengubah kode Apps Script, lakukan **Deploy → Manage deployments → Edit → New version → Deploy**. Menekan Save saja tidak memperbarui versi Web App yang sudah dipublikasikan.

---

# C. Deploy ke GitHub dan Vercel

## 1. Upload source ke GitHub

1. Buat repository baru, misalnya `family-wallet`.
2. Upload **isi folder project ini** ke root repository, bukan folder ZIP-nya.
3. Pastikan struktur root repository terlihat seperti ini:

```text
family-wallet/
├── api/
│   └── finance.js
├── assets/
│   ├── apple-touch-icon.png
│   ├── icon-192.png
│   └── icon-512.png
├── gas/
│   ├── Code.gs
│   └── appsscript.json
├── app.js
├── index.html
├── manifest.webmanifest
├── styles.css
├── sw.js
├── vercel.json
└── README.md
```

## 2. Import repository ke Vercel

1. Buka <https://vercel.com/new>.
2. Import repository `family-wallet`.
3. Framework Preset: **Other**.
4. Root Directory: root repository.
5. Build Command: kosongkan / override menjadi kosong jika dashboard meminta.
6. Output Directory: kosongkan (static files dilayani dari root project).
7. Deploy.

## 3. Isi environment variables di Vercel

Buka **Project → Settings → Environment Variables**. Tambahkan:

| Name | Value |
|---|---|
| `FAMILY_WALLET_GAS_URL` | URL Apps Script `/exec` dari langkah B.4 |
| `FAMILY_WALLET_PROXY_SECRET` | Nilai yang sama persis dengan Script Property `PROXY_SECRET` |

Pilih environment Production (tambahkan Preview juga hanya jika diperlukan). Klik Save lalu lakukan **Redeploy** agar environment variables diterapkan.

Vercel Functions memiliki batas request body standar 4.5 MB. Aplikasi mengompres foto nota di browser dan membatasi hasil kompresi hingga sekitar 1.2 MB agar request tetap di bawah batas tersebut.

## 4. Uji endpoint

Buka domain Vercel hasil deploy. Halaman harus tampil dengan layar login Family Wallet. Untuk uji konfigurasi, lakukan login memakai PIN kamu. Jika muncul `Konfigurasi server belum lengkap`, periksa dua Environment Variables dan redeploy. Jika muncul error backend Google, periksa URL `/exec`, deployment Apps Script, dan `PROXY_SECRET` pada kedua sisi.

Endpoint `/api/finance` hanya menerima POST dan daftar aksi yang diizinkan. Browser tidak pernah menerima `PROXY_SECRET`.

---

# D. Instalasi di perangkat

PWA membutuhkan domain HTTPS. Domain bawaan `*.vercel.app` sudah menggunakan HTTPS.

## Android (Chrome)

1. Buka domain Family Wallet di Chrome.
2. Login setidaknya sekali dan biarkan dashboard termuat.
3. Pilih menu Chrome **Install app** atau **Add to Home screen**.
4. Buka aplikasi dari ikon Family Wallet.

## iPhone / iPad (Safari)

1. Buka domain Family Wallet menggunakan Safari.
2. Login setidaknya sekali dan biarkan dashboard termuat.
3. Tekan tombol **Share**.
4. Pilih **Add to Home Screen**.
5. Tekan **Add**.

Pada iOS, instalasi PWA dilakukan melalui menu Share Safari; browser lain dapat meneruskan ke Safari sesuai versi iOS.

## Windows (Edge / Chrome)

1. Buka domain Family Wallet.
2. Pada Edge, pilih ikon **App available / Install this site as an app** di address bar, atau menu **Apps → Install this site as an app**.
3. Pada Chrome, gunakan ikon install di address bar atau menu **Install page as app**.

Tablet Android dan tablet Windows mengikuti langkah platform masing-masing. Browser harus mendukung Service Worker dan IndexedDB untuk pengalaman offline.

---

# E. Cara penggunaan awal

1. Masuk dengan PIN masing-masing. Tidak ada username; sistem mencocokkan hash PIN ke profil.
2. Isi saldo awal setiap dompet pada sheet `Wallets` kolom `opening_balance`.
3. Pilih **Income** untuk mencatat gaji, fee jasa, insentif, jualan, atau pendapatan lain.
4. Pilih **Expense** untuk pengeluaran.
5. Pilih **Transfer** untuk memindahkan saldo antar-dompet. Pilih dompet asal milik akun yang sedang login dan dompet tujuan keluarga.
6. Lampirkan foto nota dari kamera atau galeri jika diperlukan.
7. Izinkan lokasi saat browser meminta izin. Lokasi tidak ditampilkan di layar transaksi.
8. Saat offline, transaksi berlabel `PENDING`. Saat perangkat kembali online dan aplikasi terbuka, antrean akan dikirim otomatis.

## Kategori bawaan

**Income:** Gaji, Fee jasa, Insentif, Jualan, Pendapatan lain.

**Expense:** Makan & minum, Transportasi, Belanja rumah, Tagihan, Kesehatan, Belanja pribadi, Hiburan, Pendidikan, Keluarga, Lainnya.

Kategori tambahan dapat ditambahkan sebagai baris baru di sheet `Categories` dengan ID unik, tipe `income` atau `expense`, dan `is_active` bernilai `TRUE`.

---

# F. Struktur dan arti data transaksi

`Transactions` menyimpan satu baris per pergerakan keuangan:

- `type`: `income`, `expense`, atau `transfer`.
- `wallet_id`: dompet sumber untuk income/expense dan dompet asal untuk transfer.
- `to_wallet_id`: hanya diisi untuk transfer.
- `category_id`: kategori untuk income/expense; kosong untuk transfer.
- `amount`: nominal positif. Arah pergerakan ditentukan oleh `type`.
- `actor_user_id`: anggota yang membuat transaksi.
- `client_txn_id`: ID unik dari perangkat untuk mencegah transaksi ganda saat sync ulang.
- `latitude`, `longitude`, `location_accuracy`, `location_captured_at`: metadata lokasi bila tersedia.
- `receipt_file_id`, `receipt_name`: referensi foto di folder Drive privat.

`AuditLogs` menyimpan jejak tindakan dan metadata perangkat/lokasi. Koordinat sengaja tidak ditampilkan pada UI standar.

---

# G. Backup, keamanan, dan troubleshooting

## Backup

- Lakukan backup berkala spreadsheet melalui **File → Make a copy** atau unduh XLSX.
- Backup folder `Family Wallet Receipts` secara berkala.
- Jangan menghapus baris transaksi lama atau mengubah header sheet.
- Sebelum melakukan perubahan struktur, buat salinan database.

## Keamanan

- Hash PIN menggunakan salt unik per pengguna dan pepper yang disimpan di Script Properties, bukan di spreadsheet.
- API proxy secret hanya disimpan di Vercel Environment Variables dan Apps Script Script Properties.
- Token sesi ditandatangani di backend dan berlaku 12 jam.
- Folder bukti nota tidak dibagikan publik.
- Login dibatasi percobaan berulang berbasis cache Apps Script. Ini perlindungan dasar, bukan pengganti pemantauan keamanan tingkat enterprise.
- Logout menghapus token pada perangkat tersebut. Token perangkat lain tetap berlaku sampai kedaluwarsa.
- Batasi akses editor Apps Script, spreadsheet, folder Drive, repository GitHub, dan project Vercel hanya kepada pihak tepercaya.

## Troubleshooting

| Gejala | Pemeriksaan |
|---|---|
| `Konfigurasi server belum lengkap` | Pastikan `FAMILY_WALLET_GAS_URL` dan `FAMILY_WALLET_PROXY_SECRET` sudah tersimpan di Vercel, lalu redeploy. |
| `Backend Google tidak mengirim respons JSON` | Pastikan URL memakai `/exec`, bukan `/dev`, dan deployment bertipe Web App. |
| `Request tidak diizinkan` | Samakan `PROXY_SECRET` di Apps Script dan `FAMILY_WALLET_PROXY_SECRET` di Vercel. |
| `Database belum diinisialisasi` | Jalankan `initializeFamilyWallet()` sekali dari editor Apps Script. |
| Login selalu gagal | Pastikan PIN yang dipakai sama dengan dua PIN saat inisialisasi. Cek sheet `Users` tidak diubah pada kolom hash/salt. |
| Transaksi pending tidak hilang | Buka aplikasi saat online, login lagi jika sesi kedaluwarsa, dan periksa apakah API Apps Script masih ter-deploy. Jangan hapus data browser. |
| Lokasi kosong | Beri izin Location untuk domain Vercel dan pastikan perangkat mengaktifkan layanan lokasi. |
| Kamera tidak terbuka | Gunakan HTTPS, izinkan Camera/Photos, atau pilih foto dari galeri. |
| Aplikasi tidak bisa di-install | Buka domain HTTPS di browser yang mendukung PWA, bukan preview file lokal. |

---

# H. Catatan pengembangan berikutnya

Urutan peningkatan yang disarankan setelah versi ini dipakai dan diuji:

1. OCR nota lokal dengan koreksi manual dan antrean OCR terpisah.
2. Import mutasi CSV/Excel dengan pemetaan kolom dan deduplikasi.
3. Anggaran bulanan, target tabungan, dan pengingat.
4. Pagination riwayat dan ekspor laporan PDF/Excel.
5. Integrasi API bank/e-wallet hanya melalui jalur resmi, izin pemilik rekening, dan perjanjian penyedia.
6. Pengelolaan perangkat/sesi dan PIN recovery yang aman.

**Penting:** versi ini merupakan fondasi MVP yang dapat di-deploy, bukan sistem perbankan/open banking. Lakukan uji transaksi nominal kecil dan periksa saldo di spreadsheet sebelum mencatat data keuangan keluarga dalam skala penuh.

## Family Wallet v1.2.0 — upgrade existing database (non-destructive)

Versi 1.2.0 tidak menambah atau menghapus sheet maupun kolom. Sheet `Savings` dari v1.1.0 tetap dipakai. Jangan menjalankan `initializeFamilyWallet()` untuk upgrade v1.2.0, karena database sudah terbentuk dan tidak memerlukan inisialisasi ulang.

1. Buat backup spreadsheet terlebih dahulu (File → Make a copy).
2. Ganti isi file Apps Script `Code.gs` dengan `gas/Code.gs` dari paket v1.2.0, lalu Save.
3. Deploy Apps Script sebagai versi baru (Deploy → Manage deployments → Edit → New version). Pertahankan URL deployment, Script Properties, spreadsheet ID, dan folder Drive.
4. Upload seluruh isi folder project v1.2.0 ke repository GitHub yang sama, menggantikan source lama.
5. Redeploy Vercel. Pertahankan environment variables yang sudah ada.
6. Tutup aplikasi PWA sepenuhnya lalu buka kembali agar service worker v1.2.0 mengambil aset terbaru.

### Perubahan perhitungan dan perlindungan saldo

- Total Aset adalah jumlah saldo aktual seluruh dompet.
- Total Savings adalah bagian dari Total Aset yang telah diberi alokasi; tidak dijumlahkan lagi sebagai aset tambahan.
- Available Funds = saldo aktual dompet dikurangi total alokasi aktif pada dompet tersebut.
- Expense dan Transfer dari suatu dompet ditolak jika nominalnya melebihi Available Funds. Validasi ada di browser untuk umpan balik cepat dan di Apps Script sebagai pemeriksaan server.
- Setoran ke tujuan bersama harus berasal dari dompet anggota yang sedang login. Anggota lain dapat menyetor dari akunnya sendiri.
- Grafik cashflow bulanan dihitung backend dari seluruh transaksi bulan berjalan, tidak hanya 100 transaksi yang ditampilkan pada riwayat.
- Privacy Mode menyamarkan nominal seluruh layar dan menyembunyikan bentuk grafik cashflow.

Alokasi Savings tetap merupakan pencatatan peruntukan dana, bukan pemindahan uang di bank. Untuk memindahkan uang secara nyata ke rekening khusus, catat Transfer antar-dompet terlebih dahulu. Melepas alokasi juga bukan pengeluaran; catat Expense terpisah bila uang benar-benar dibelanjakan.
