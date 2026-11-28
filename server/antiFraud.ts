/**
 * Phase 2.25 Anti-Fraud: rule-based detection over recorded sales and end-of-shift checks.
 * Every finding names its rule, its threshold and the exact transactions/checks behind it, so the
 * owner can audit it. No model or AI text is involved (PRD forbids LLM narrative). See FRD-Phase-2.25.
 */
import { createHash } from "node:crypto";
import { TRPCError } from "@trpc/server";
import { and, desc, gte, lt } from "drizzle-orm";
import { z } from "zod";
import { fraudCaseReviews, shiftChecks } from "../drizzle/schema";
import { actorLabel, getSettings, listSales, requireDb, type Actor } from "./db";

export type Severity = "critical" | "warning" | "info";
export type RuleId = "high_reversal" | "quick_reversal" | "outside_hours" | "repeat_product_refund" | "cash_short" | "stock_short" | "shift_rejected";
export type ReviewStatus = "open" | "safe" | "action";

export const RULES: Record<RuleId, { label: string; explain: string }> = {
  high_reversal: { label: "Void/refund tinggi", explain: "Minimal 3 pembatalan (void, refund, refund sebagian) dan rasio ≥ 10% serta ≥ 2× rasio kasir lain. Mendesak bila ≥ 25%." },
  quick_reversal: { label: "Dibatalkan cepat", explain: "Minimal 3 transaksi di-void/refund ≤ 10 menit setelah dibayar — pola uang diterima lalu transaksi dihapus. Mendesak bila ≥ 5." },
  outside_hours: { label: "Transaksi di luar jam buka", explain: "Penjualan di luar jam operasional toko (Settings). Mendesak bila ≥ 5." },
  repeat_product_refund: { label: "Refund berulang produk sama", explain: "Produk yang sama dibatalkan/direfund ≥ 3 kali pada transaksi kasir ini." },
  cash_short: { label: "Kas sering kurang", explain: "Kas tunai kurang di ≥ 2 cek akhir shift, atau total kurang ≥ Rp50.000. Mendesak bila ≥ 3 kali atau total ≥ Rp100.000." },
  stock_short: { label: "Stok sering kurang", explain: "Hitung fisik kurang dari seharusnya di ≥ 2 cek akhir shift, atau total ≥ Rp50.000. Mendesak bila total ≥ Rp100.000." },
  shift_rejected: { label: "Cek shift ditolak", explain: "Minimal 1 cek akhir shift ditolak pemilik/admin sistem." },
};
const POINTS: Record<Severity, number> = { critical: 40, warning: 20, info: 5 };
const QUICK_REVERSAL_MS = 10 * 60 * 1000;
const round = (value: number, digits = 2) => Number(value.toFixed(digits));

export type FraudSale = {
  id: number; receiptNumber: string; status: string; total: number; completedAt: Date; reversedAt?: Date | null;
  paymentMethod?: string | null; cashierUserId?: number | null; cashierName?: string | null;
  lines: Array<{ productId: number; productName: string; unitPrice: number; quantity: number; partialRefunds: Array<{ id: number; quantity: number; createdAt: Date }> }>;
};
export type FraudShiftCheck = {
  id: number; reference: string; status: string; submittedByUserId: number; submittedByName: string; submittedAt: Date;
  cashVariance: number; totalVarianceValue: number;
};
export type Evidence = { kind: "sale" | "shift"; id: number; label: string; detail: string; at: Date };
export type Finding = {
  key: string; rule: RuleId; label: string; explain: string; severity: Severity; subjectUserId: number; subjectName: string;
  summary: string; value: number; evidence: Evidence[]; review: { status: ReviewStatus; note: string | null; reviewedByName: string | null; reviewedAt: Date | null };
};

const rupiah = (value: number) => new Intl.NumberFormat("id-ID", { style: "currency", currency: "IDR", maximumFractionDigits: 0 }).format(value);
const wibTime = (value: Date) => new Intl.DateTimeFormat("id-ID", { timeZone: "Asia/Jakarta", dateStyle: "medium", timeStyle: "short" }).format(value);
const minutesOfDay = (hhmm: string) => { const [h, m] = hhmm.split(":").map(Number); return h * 60 + m; };
/** Jakarta wall-clock minutes since midnight. */
export function jakartaMinutes(value: Date) {
  const parts = new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Jakarta", hour: "2-digit", minute: "2-digit", hour12: false }).formatToParts(value);
  return Number(parts.find((part) => part.type === "hour")!.value) % 24 * 60 + Number(parts.find((part) => part.type === "minute")!.value);
}
/** True when the sale time is outside open–close; handles stores that close after midnight. */
export function isOutsideHours(value: Date, openTime: string, closeTime: string) {
  const minute = jakartaMinutes(value); const open = minutesOfDay(openTime); const close = minutesOfDay(closeTime);
  if (open === close) return false;
  return open < close ? minute < open || minute >= close : minute < open && minute >= close;
}
export const findingKey = (rule: RuleId, subjectUserId: number, evidence: Evidence[]) =>
  `${rule}:${subjectUserId}:${createHash("sha1").update(evidence.map((item) => `${item.kind}${item.id}`).sort().join(",")).digest("hex").slice(0, 16)}`;

export function buildFraudReport(input: {
  sales: FraudSale[];
  shiftChecks: FraudShiftCheck[];
  openTime: string;
  closeTime: string;
  reviews: Map<string, { status: string; note: string | null; reviewedByName: string; reviewedAt: Date }>;
}) {
  type Cashier = { userId: number; name: string; sales: FraudSale[]; reversals: Evidence[]; reversalValue: number; checks: FraudShiftCheck[] };
  const cashiers = new Map<number, Cashier>();
  const cashier = (userId: number, name: string) => {
    if (!cashiers.has(userId)) cashiers.set(userId, { userId, name, sales: [], reversals: [], reversalValue: 0, checks: [] });
    return cashiers.get(userId)!;
  };
  let unattributedSales = 0;
  for (const sale of input.sales) {
    if (!sale.cashierUserId) { unattributedSales += 1; continue; }
    const entry = cashier(sale.cashierUserId, sale.cashierName || `Pengguna #${sale.cashierUserId}`);
    entry.sales.push(sale);
    if (sale.status === "voided" || sale.status === "refunded") {
      entry.reversals.push({ kind: "sale", id: sale.id, label: sale.receiptNumber, detail: `${sale.status === "voided" ? "Void" : "Refund"} ${rupiah(sale.total)}`, at: sale.reversedAt ?? sale.completedAt });
      entry.reversalValue += sale.total;
    }
    for (const line of sale.lines) for (const refund of line.partialRefunds) {
      entry.reversals.push({ kind: "sale", id: sale.id, label: sale.receiptNumber, detail: `Refund sebagian ${line.productName} ×${refund.quantity}`, at: refund.createdAt });
      entry.reversalValue += line.unitPrice * refund.quantity;
    }
  }
  for (const check of input.shiftChecks) cashier(check.submittedByUserId, check.submittedByName).checks.push(check);

  const storeSales = Array.from(cashiers.values()).reduce((total, entry) => total + entry.sales.length, 0);
  const storeReversals = Array.from(cashiers.values()).reduce((total, entry) => total + entry.reversals.length, 0);
  const storeRate = storeSales ? storeReversals / storeSales : 0;

  const findings: Finding[] = [];
  const push = (entry: Cashier, rule: RuleId, severity: Severity, summary: string, value: number, evidence: Evidence[]) => {
    const key = findingKey(rule, entry.userId, evidence);
    const review = input.reviews.get(key);
    findings.push({ key, rule, label: RULES[rule].label, explain: RULES[rule].explain, severity, subjectUserId: entry.userId, subjectName: entry.name, summary, value: round(value), evidence: evidence.sort((a, b) => b.at.getTime() - a.at.getTime()),
      review: review ? { status: review.status as ReviewStatus, note: review.note, reviewedByName: review.reviewedByName, reviewedAt: review.reviewedAt } : { status: "open", note: null, reviewedByName: null, reviewedAt: null } });
  };

  for (const entry of Array.from(cashiers.values())) {
    const saleCount = entry.sales.length;
    const reversalCount = entry.reversals.length;
    const rate = saleCount ? reversalCount / saleCount : 0;
    // Compare with the other cashiers (not the store average including this cashier). A sole cashier is compared with 0.
    const otherSales = storeSales - saleCount;
    const othersRate = otherSales > 0 ? (storeReversals - reversalCount) / otherSales : 0;
    if (reversalCount >= 3 && rate >= 0.1 && rate >= 2 * othersRate) {
      push(entry, "high_reversal", rate >= 0.25 ? "critical" : "warning", `${reversalCount} pembatalan dari ${saleCount} transaksi (${round(rate * 100, 1)}%; kasir lain ${round(othersRate * 100, 1)}%), nilai ${rupiah(entry.reversalValue)}.`, entry.reversalValue, [...entry.reversals]);
    }
    const quick = entry.sales.filter((sale) => (sale.status === "voided" || sale.status === "refunded") && sale.reversedAt && sale.reversedAt.getTime() - sale.completedAt.getTime() <= QUICK_REVERSAL_MS);
    if (quick.length >= 3) {
      push(entry, "quick_reversal", quick.length >= 5 ? "critical" : "warning", `${quick.length} transaksi dibatalkan ≤ 10 menit setelah dibayar, total ${rupiah(quick.reduce((total, sale) => total + sale.total, 0))}.`, quick.reduce((total, sale) => total + sale.total, 0),
        quick.map((sale) => ({ kind: "sale" as const, id: sale.id, label: sale.receiptNumber, detail: `Dibatalkan ${Math.round((sale.reversedAt!.getTime() - sale.completedAt.getTime()) / 60000)} menit setelah bayar · ${rupiah(sale.total)}`, at: sale.completedAt })));
    }
    const outside = entry.sales.filter((sale) => isOutsideHours(sale.completedAt, input.openTime, input.closeTime));
    if (outside.length) {
      push(entry, "outside_hours", outside.length >= 5 ? "critical" : "warning", `${outside.length} transaksi di luar jam buka ${input.openTime}–${input.closeTime} WIB, total ${rupiah(outside.reduce((total, sale) => total + sale.total, 0))}.`, outside.reduce((total, sale) => total + sale.total, 0),
        outside.map((sale) => ({ kind: "sale" as const, id: sale.id, label: sale.receiptNumber, detail: `${wibTime(sale.completedAt)} WIB · ${rupiah(sale.total)}`, at: sale.completedAt })));
    }
    const byProduct = new Map<number, { name: string; evidence: Evidence[] }>();
    for (const sale of entry.sales) for (const line of sale.lines) {
      const fullyReversed = sale.status === "voided" || sale.status === "refunded";
      const events = (fullyReversed ? 1 : 0) + line.partialRefunds.length;
      if (!events) continue;
      const bucket = byProduct.get(line.productId) ?? { name: line.productName, evidence: [] };
      for (let index = 0; index < events; index += 1) bucket.evidence.push({ kind: "sale", id: sale.id, label: sale.receiptNumber, detail: `${line.productName} dibatalkan/direfund`, at: sale.reversedAt ?? sale.completedAt });
      byProduct.set(line.productId, bucket);
    }
    for (const bucket of Array.from(byProduct.values())) if (bucket.evidence.length >= 3) {
      push(entry, "repeat_product_refund", "warning", `${bucket.name} dibatalkan/direfund ${bucket.evidence.length} kali.`, 0, bucket.evidence);
    }
    const cashShort = entry.checks.filter((check) => check.cashVariance < 0);
    const cashShortTotal = cashShort.reduce((total, check) => total + check.cashVariance, 0);
    if (cashShort.length >= 2 || cashShortTotal <= -50000) {
      push(entry, "cash_short", cashShort.length >= 3 || cashShortTotal <= -100000 ? "critical" : "warning", `Kas tunai kurang di ${cashShort.length} cek shift, total ${rupiah(cashShortTotal)}.`, cashShortTotal,
        cashShort.map((check) => ({ kind: "shift" as const, id: check.id, label: check.reference, detail: `Kas ${rupiah(check.cashVariance)}`, at: check.submittedAt })));
    }
    const stockShort = entry.checks.filter((check) => check.totalVarianceValue < 0);
    const stockShortTotal = stockShort.reduce((total, check) => total + check.totalVarianceValue, 0);
    if (stockShort.length >= 2 || stockShortTotal <= -50000) {
      push(entry, "stock_short", stockShortTotal <= -100000 ? "critical" : "warning", `Stok fisik kurang di ${stockShort.length} cek shift, total ${rupiah(stockShortTotal)}.`, stockShortTotal,
        stockShort.map((check) => ({ kind: "shift" as const, id: check.id, label: check.reference, detail: `Stok ${rupiah(check.totalVarianceValue)}`, at: check.submittedAt })));
    }
    const rejected = entry.checks.filter((check) => check.status === "rejected");
    if (rejected.length) {
      push(entry, "shift_rejected", "warning", `${rejected.length} cek akhir shift ditolak.`, 0, rejected.map((check) => ({ kind: "shift" as const, id: check.id, label: check.reference, detail: "Ditolak saat ditinjau", at: check.submittedAt })));
    }
  }

  const severityRank: Record<Severity, number> = { critical: 0, warning: 1, info: 2 };
  findings.sort((a, b) => Number(a.review.status !== "open") - Number(b.review.status !== "open") || severityRank[a.severity] - severityRank[b.severity] || a.subjectName.localeCompare(b.subjectName, "id"));

  const people = Array.from(cashiers.values()).map((entry) => {
    const own = findings.filter((finding) => finding.subjectUserId === entry.userId && finding.review.status !== "safe");
    const score = Math.min(100, own.reduce((total, finding) => total + POINTS[finding.severity], 0));
    const cashShortTotal = entry.checks.filter((check) => check.cashVariance < 0).reduce((total, check) => total + check.cashVariance, 0);
    return {
      userId: entry.userId, name: entry.name, score, level: score >= 60 ? "Tinggi" as const : score >= 20 ? "Sedang" as const : "Rendah" as const,
      saleCount: entry.sales.length, revenue: round(entry.sales.reduce((total, sale) => total + sale.total, 0)),
      reversalCount: entry.reversals.length, reversalRate: entry.sales.length ? round((entry.reversals.length / entry.sales.length) * 100, 1) : 0, reversalValue: round(entry.reversalValue),
      shiftCheckCount: entry.checks.length, cashShortTotal: round(cashShortTotal), openFindings: own.filter((finding) => finding.review.status === "open").length,
    };
  }).sort((a, b) => b.score - a.score || a.name.localeCompare(b.name, "id"));

  const open = findings.filter((finding) => finding.review.status === "open");
  return {
    findings,
    cashiers: people,
    totals: {
      openFindings: open.length,
      openCritical: open.filter((finding) => finding.severity === "critical").length,
      highRiskCashiers: people.filter((person) => person.level === "Tinggi").length,
      reversalValue: round(people.reduce((total, person) => total + person.reversalValue, 0)),
      cashShortTotal: round(people.reduce((total, person) => total + person.cashShortTotal, 0)),
      storeReversalRate: round(storeRate * 100, 1),
      unattributedSales,
    },
    rules: RULES,
  };
}

export const fraudReportInput = z.object({ days: z.union([z.literal(7), z.literal(30), z.literal(90)]).default(30) }).optional();
export const fraudReviewInput = z.object({
  findingKey: z.string().min(10).max(160),
  rule: z.enum(Object.keys(RULES) as [RuleId, ...RuleId[]]),
  subjectUserId: z.number().int().positive(),
  status: z.enum(["safe", "action"]),
  note: z.string().trim().max(1000).optional().nullable(),
}).refine((input) => input.status !== "safe" || Boolean(input.note?.trim()), { message: "Tulis alasan mengapa temuan ini aman.", path: ["note"] });

export async function getFraudReport(days: 7 | 30 | 90, now = new Date()) {
  const end = now;
  const start = new Date(now.getTime() - days * 24 * 60 * 60 * 1000);
  const db = await requireDb();
  const [sales, checks, settings, reviews] = await Promise.all([
    listSales({ start, end }),
    db.select({ id: shiftChecks.id, reference: shiftChecks.reference, status: shiftChecks.status, submittedByUserId: shiftChecks.submittedByUserId, submittedByName: shiftChecks.submittedByName, submittedAt: shiftChecks.submittedAt, cashVariance: shiftChecks.cashVariance, totalVarianceValue: shiftChecks.totalVarianceValue })
      .from(shiftChecks).where(and(gte(shiftChecks.submittedAt, start), lt(shiftChecks.submittedAt, end))).orderBy(desc(shiftChecks.submittedAt)),
    getSettings(),
    db.select().from(fraudCaseReviews),
  ]);
  const report = buildFraudReport({
    sales: sales as unknown as FraudSale[],
    shiftChecks: checks,
    openTime: settings.openTime ?? "07:00",
    closeTime: settings.closeTime ?? "22:00",
    reviews: new Map(reviews.map((review) => [review.findingKey, review])),
  });
  return { days, generatedAt: now, period: { start, end }, storeHours: { openTime: settings.openTime ?? "07:00", closeTime: settings.closeTime ?? "22:00" }, ...report };
}

/** Owner or admin sistem records a decision; nobody but the owner may decide on a finding about themselves. */
export async function reviewFraudFinding(reviewer: Actor & { isOwner: boolean }, input: z.infer<typeof fraudReviewInput>) {
  if (input.subjectUserId === reviewer.id && !reviewer.isOwner) throw new TRPCError({ code: "FORBIDDEN", message: "Temuan tentang diri Anda harus ditinjau pemilik." });
  const db = await requireDb();
  const values = { findingKey: input.findingKey, rule: input.rule, subjectUserId: input.subjectUserId, status: input.status, note: input.note?.trim() || null, reviewedByUserId: reviewer.id, reviewedByName: actorLabel(reviewer) ?? "Pengguna", reviewedAt: new Date() };
  await db.insert(fraudCaseReviews).values(values).onConflictDoUpdate({ target: fraudCaseReviews.findingKey, set: values });
  return { success: true } as const;
}

/** Open warning/critical findings in the last 30 days, for the Alerts page. */
export async function getOpenFraudSummary(now = new Date()) {
  const report = await getFraudReport(30, now);
  const open = report.findings.filter((finding) => finding.review.status === "open" && finding.severity !== "info");
  return { openCount: open.length, criticalCount: open.filter((finding) => finding.severity === "critical").length };
}
