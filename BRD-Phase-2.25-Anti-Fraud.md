# BRD — StoreOS Phase 2.25: Menu Anti-Fraud

**Versi:** 1.0 · **Tanggal:** 29 November 2026 · **Status:** Draft untuk persetujuan pemilik

## 1. Latar belakang
Phase 2.24 menambahkan cek akhir shift, pencatatan kasir per transaksi, metode bayar, dan pembatasan akses kasir. Datanya sudah ada, tetapi pemilik masih harus membaca riwayat satu per satu untuk melihat pola kecurangan.

## 2. Masalah bisnis
| Masalah | Dampak |
|---|---|
| Pola void/refund berlebih, pembatalan cepat, dan transaksi di luar jam buka tidak terlihat tanpa membaca semua transaksi | Penggelapan uang tunai tidak terdeteksi |
| Kas/stok kurang berulang dari kasir yang sama tersebar di banyak cek shift | Pola per orang tidak terlihat |
| Tidak ada catatan keputusan pemilik atas kejadian yang mencurigakan | Tidak bisa diaudit |

## 3. Tujuan
1. Satu menu yang menampilkan temuan otomatis per kasir dengan bukti transaksi/cek shift.
2. Skor risiko per kasir yang transparan (bukan "kotak hitam").
3. Pemilik/admin sistem mencatat keputusan: **Aman** (dengan alasan) atau **Perlu tindakan**.
4. Temuan terbuka muncul di Alerts.

## 4. Ruang lingkup
**Termasuk:** 7 aturan deteksi, skor per kasir, periode 7/30/90 hari, keputusan per temuan, jam operasional di Settings, alert.
**Tidak termasuk:** model AI/LLM (PRD StoreOS melarang narasi LLM), notifikasi WhatsApp/email, sanksi otomatis.

## 5. Ukuran keberhasilan
| Ukuran | Target |
|---|---|
| Setiap temuan menampilkan aturan dan bukti yang dapat diklik | 100% |
| Keputusan tercatat dengan peninjau dan waktu | 100% |
| Kasir dapat membuka menu Anti-Fraud | Tidak |

## 6. Persetujuan
| Peran | Nama | Status | Tanggal |
|---|---|---|---|
| Product owner |  | Pending |  |
