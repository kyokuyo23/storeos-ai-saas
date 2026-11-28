# FRD — StoreOS Phase 2.25: Menu Anti-Fraud

**Versi:** 1.0 · **Tanggal:** 29 November 2026 · Mengacu: PRD-Phase-2.25-Anti-Fraud.md

## 1. Data
| Tabel/kolom | Isi |
|---|---|
| `businessSettings.openTime`, `closeTime` | `HH:MM` WIB, default `07:00` dan `22:00`; tutup lewat tengah malam didukung |
| `fraudCaseReviews` | `findingKey` (unik), `rule`, `subjectUserId`, `status` (`safe`·`action`), `note`, `reviewedByUserId`, `reviewedByName`, `reviewedAt` |

Temuan tidak disimpan; dihitung ulang dari data setiap kali. `findingKey = aturan : id kasir : sha1(id bukti terurut)[0..16]`.

## 2. Sumber data
- Penjualan dengan `completedAt` dalam periode (`listSales({start,end})`), termasuk `cashierUserId`, status, `reversedAt`, refund sebagian per baris.
- Cek akhir shift dengan `submittedAt` dalam periode: `cashVariance`, `totalVarianceValue`, `status`.
- Penjualan tanpa `cashierUserId` (sebelum Phase 2.24 v1.1) dihitung terpisah, tidak dinilai.

## 3. Prosedur (tRPC `antiFraud.*`, pemilik/admin sistem)
| Prosedur | Perilaku |
|---|---|
| `report({days: 7\|30\|90})` | `findings`, `cashiers` (skor, level, metrik), `totals`, `rules`, `storeHours` |
| `review({findingKey, rule, subjectUserId, status, note})` | Upsert keputusan; `safe` wajib `note`; FORBIDDEN bila `subjectUserId` = peninjau dan bukan pemilik |

Alerts: `getOpenFraudSummary` (30 hari) menambah alert `fraud-open` (Mendesak bila ada temuan mendesak). Kegagalan analisis tidak menghilangkan alert stok.

## 4. Aturan perhitungan
- Rasio pembatalan kasir = (void + refund + jumlah kejadian refund sebagian) / jumlah transaksi kasir. Pembanding = rasio kasir lain; kasir tunggal dibandingkan dengan 0.
- "Dibatalkan cepat" = `reversedAt − completedAt ≤ 10 menit` pada transaksi void/refund penuh.
- Di luar jam = menit WIB < buka atau ≥ tutup (bila tutup < buka: di antara tutup dan buka).
- Nilai pembatalan = total transaksi void/refund + Σ harga × jumlah refund sebagian.

## 5. Pengujian
Unit: ambang tiap aturan, jam lewat tengah malam, skor dan level, keputusan melekat pada bukti, data tanpa kasir. Router: akses kasir FORBIDDEN, admin sistem tidak meninjau diri sendiri, alasan wajib untuk aman.
