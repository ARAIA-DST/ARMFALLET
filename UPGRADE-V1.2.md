# Upgrade Family Wallet ke v1.2.0

## Yang berubah
- Dashboard filter: seluruh keluarga / anggota.
- Total Aset, Total Savings, Available Funds. Total Savings adalah bagian dari Total Aset, bukan tambahan aset.
- Wallet preview mencakup keluarga dan menampilkan saldo dialokasikan serta saldo tersedia.
- Privacy mode menyamarkan nominal di semua modul.
- Navigasi utama menjadi 5 item; Settings tetap tersedia melalui avatar kanan atas.
- Dashboard menyesuaikan income/expense per anggota melalui agregat backend.
- Expense dan transfer ditolak bila nominal melebihi saldo yang belum dialokasikan. Validasi dilakukan di frontend dan Apps Script.
- Service worker cache dinaikkan ke v1.2.0 agar perangkat mengambil aset baru.

## Upgrade tanpa reset database
1. Backup Google Spreadsheet.
2. Ganti file `gas/Code.gs` dengan file versi ini. Tidak ada sheet/kolom baru pada v1.2.0. Sheet `Savings` yang sudah ada tetap digunakan.
3. Save, lalu Deploy > Manage deployments > Edit > New version. Pertahankan deployment URL dan Script Properties.
4. Upload seluruh isi folder project ini ke repository GitHub yang sama, overwrite source lama. Jangan mengubah environment variables Vercel.
5. Deploy ulang di Vercel.
6. Di perangkat, tutup lalu buka kembali PWA. Jika aset lama masih muncul, tutup aplikasi sepenuhnya dan buka ulang; service worker versi baru akan mengganti cache lama.

## Catatan perilaku
- Alokasi Savings adalah penandaan dana terhadap dompet sumber; alokasi tidak mengurangi saldo rekening aktual.
- Available Funds = saldo dompet dikurangi semua alokasi aktif pada dompet itu.
- Pengeluaran/transfer dari dompet akan ditolak bila melebihi Available Funds. Tambah pemasukan tetap diperbolehkan.
- Untuk memindahkan uang secara nyata ke rekening khusus, catat transaksi Transfer terpisah dan alokasikan dana pada dompet tujuan.
- Dashboard per anggota memakai pemilik dompet sebagai atribusi income/expense; transfer internal tidak masuk sebagai income atau expense.
- Kontribusi ke tujuan bersama dicatat dari dompet milik anggota yang sedang login. Anggota lain dapat menyetor dari PIN dan dompetnya sendiri.
- Belum termasuk budget, recurring transactions, debt/receivables, OCR nota, atau integrasi mutasi bank otomatis. Itu fase berikutnya.
