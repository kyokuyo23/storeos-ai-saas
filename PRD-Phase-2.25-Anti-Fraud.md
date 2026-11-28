# PRD — StoreOS Phase 2.25: Menu Anti-Fraud

**Versi:** 1.0 · **Tanggal:** 29 November 2026 · Mengacu: BRD-Phase-2.25-Anti-Fraud.md

## 1. Ringkasan
Menu **Anti-Fraud** (khusus pemilik & admin sistem) menjalankan aturan tetap atas transaksi dan cek akhir shift periode 7/30/90 hari, lalu menampilkan: ringkasan, risiko per kasir, dan daftar temuan dengan bukti serta tombol keputusan.

## 2. Aturan deteksi
| Aturan | Kondisi | Tingkat |
|---|---|---|
| Void/refund tinggi | ≥ 3 pembatalan (void, refund, refund sebagian) **dan** rasio ≥ 10% **dan** ≥ 2× rasio kasir lain | Perhatian; Mendesak bila ≥ 25% |
| Dibatalkan cepat | ≥ 3 transaksi di-void/refund ≤ 10 menit setelah dibayar | Perhatian; Mendesak bila ≥ 5 |
| Di luar jam buka | ≥ 1 transaksi di luar jam operasional (Settings) | Perhatian; Mendesak bila ≥ 5 |
| Refund berulang produk sama | Produk sama dibatalkan/direfund ≥ 3 kali | Perhatian |
| Kas sering kurang | Kas tunai kurang di ≥ 2 cek shift, atau total ≤ −Rp50.000 | Perhatian; Mendesak bila ≥ 3 kali atau ≤ −Rp100.000 |
| Stok sering kurang | Stok fisik kurang di ≥ 2 cek shift, atau total ≤ −Rp50.000 | Perhatian; Mendesak bila ≤ −Rp100.000 |
| Cek shift ditolak | ≥ 1 cek shift ditolak | Perhatian |

## 3. Skor risiko
Skor kasir = jumlah poin temuan yang belum dinyatakan aman (Mendesak 40, Perhatian 20, Info 5), maksimum 100. **Tinggi** ≥ 60, **Sedang** ≥ 20, selain itu **Rendah**.

## 4. Keputusan
- **Tandai aman** — alasan wajib; temuan keluar dari skor.
- **Perlu tindakan** — catatan opsional; tetap dihitung.
- Keputusan melekat pada bukti: bila ada kejadian baru, temuan baru muncul sebagai *Belum ditinjau*.
- Temuan tentang diri sendiri hanya dapat ditinjau pemilik.

## 5. Akses
| Aksi | Kasir | Admin sistem | Pemilik |
|---|---|---|---|
| Membuka Anti-Fraud | ❌ | ✅ | ✅ |
| Meninjau temuan | ❌ | ✅ (kecuali tentang diri sendiri) | ✅ |
| Mengubah jam operasional | ❌ | ✅ | ✅ |

## 6. Kriteria penerimaan
| ID | Kriteria |
|---|---|
| AC-01 | Setiap aturan pada §2 memicu temuan sesuai ambang dan tidak memicu di bawah ambang |
| AC-02 | Setiap temuan menampilkan aturan, ringkasan angka, dan daftar bukti (nomor transaksi / referensi cek shift) |
| AC-03 | "Tandai aman" tanpa alasan ditolak; keputusan menyimpan peninjau dan waktu |
| AC-04 | Bukti baru menghasilkan temuan baru berstatus Belum ditinjau |
| AC-05 | Kasir mendapat FORBIDDEN untuk laporan dan peninjauan |
| AC-06 | Temuan terbuka (Perhatian/Mendesak, 30 hari) muncul di Alerts |
| AC-07 | Transaksi lama tanpa kasir tidak dinilai dan jumlahnya ditampilkan |
