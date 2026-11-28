import { describe, expect, it, vi } from "vitest";

vi.mock("./db", () => ({ actorLabel: () => "x", getSettings: vi.fn(), listSales: vi.fn(), requireDb: vi.fn() }));

import { buildFraudReport, findingKey, isOutsideHours, type FraudSale, type FraudShiftCheck } from "./antiFraud";

const at = (iso: string) => new Date(iso);
let nextId = 1;
const sale = (cashierUserId: number, completedAt: string, extra: Partial<FraudSale> = {}): FraudSale => {
  const id = nextId++;
  return { id, receiptNumber: `TRX-${id}`, status: "completed", total: 20000, completedAt: at(completedAt), reversedAt: null, paymentMethod: "cash", cashierUserId, cashierName: cashierUserId === 1 ? "Ani" : "Budi",
    lines: [{ productId: 10, productName: "Latte", unitPrice: 20000, quantity: 1, partialRefunds: [] }], ...extra };
};
const voided = (cashierUserId: number, completedAt: string, minutesLater: number) => sale(cashierUserId, completedAt, { status: "voided", reversedAt: new Date(at(completedAt).getTime() + minutesLater * 60000) });
const check = (id: number, userId: number, cashVariance: number, totalVarianceValue = 0, status = "approved"): FraudShiftCheck => ({ id, reference: `SHC-${id}`, status, submittedByUserId: userId, submittedByName: userId === 1 ? "Ani" : "Budi", submittedAt: at("2026-11-20T10:00:00Z"), cashVariance, totalVarianceValue });
const base = { openTime: "07:00", closeTime: "22:00", reviews: new Map() };

describe("anti-fraud rules", () => {
  it("handles store hours, including stores that close after midnight", () => {
    expect(isOutsideHours(at("2026-11-20T23:30:00Z"), "07:00", "22:00")).toBe(true); // 06:30 WIB
    expect(isOutsideHours(at("2026-11-20T02:00:00Z"), "07:00", "22:00")).toBe(false); // 09:00 WIB
    expect(isOutsideHours(at("2026-11-20T16:30:00Z"), "10:00", "02:00")).toBe(false); // 23:30 WIB, open past midnight
    expect(isOutsideHours(at("2026-11-20T21:00:00Z"), "10:00", "02:00")).toBe(true); // 04:00 WIB
  });

  it("flags a cashier whose void/refund rate is far above the other cashiers, and quick voids", () => {
    const sales = [
      ...Array.from({ length: 8 }, (_, i) => sale(1, `2026-11-20T0${i + 1}:00:00Z`)),
      voided(1, "2026-11-20T03:10:00Z", 3), voided(1, "2026-11-20T04:10:00Z", 5), voided(1, "2026-11-20T05:10:00Z", 8),
      ...Array.from({ length: 20 }, (_, i) => sale(2, `2026-11-21T0${i % 9 + 1}:${String(i).padStart(2, "0")}:00Z`)),
    ];
    const report = buildFraudReport({ ...base, sales, shiftChecks: [] });
    const ani = report.findings.filter((finding) => finding.subjectName === "Ani");
    expect(ani.map((finding) => [finding.rule, finding.severity])).toEqual(expect.arrayContaining([["high_reversal", "critical"], ["quick_reversal", "warning"], ["repeat_product_refund", "warning"]]));
    expect(report.findings.some((finding) => finding.subjectName === "Budi")).toBe(false);
    expect(report.cashiers[0]).toMatchObject({ name: "Ani", level: "Tinggi", reversalCount: 3, saleCount: 11 });
    expect(report.cashiers.find((person) => person.name === "Budi")).toMatchObject({ score: 0, level: "Rendah" });
  });

  it("flags repeated cash and stock shortages and rejected shift checks", () => {
    const report = buildFraudReport({ ...base, sales: [], shiftChecks: [check(1, 2, -15000, -3000), check(2, 2, -40000, -6000, "rejected"), check(3, 1, 0)] });
    const rules = report.findings.map((finding) => [finding.rule, finding.severity]);
    expect(rules).toEqual(expect.arrayContaining([["cash_short", "warning"], ["stock_short", "warning"], ["shift_rejected", "warning"]]));
    expect(report.findings.find((finding) => finding.rule === "cash_short")!.value).toBe(-55000);
    expect(report.totals.cashShortTotal).toBe(-55000);
  });

  it("keeps a review decision while the evidence is unchanged; 'safe' removes it from the score", () => {
    const shiftChecks = [check(1, 2, -60000)];
    const first = buildFraudReport({ ...base, sales: [], shiftChecks });
    const key = first.findings[0].key;
    expect(key).toBe(findingKey("cash_short", 2, [{ kind: "shift", id: 1, label: "", detail: "", at: new Date() }]));
    const reviewed = buildFraudReport({ ...base, sales: [], shiftChecks, reviews: new Map([[key, { status: "safe", note: "Uang kembalian salah, sudah diganti", reviewedByName: "Pemilik", reviewedAt: new Date() }]]) });
    expect(reviewed.findings[0].review.status).toBe("safe");
    expect(reviewed.cashiers[0].score).toBe(0);
    expect(reviewed.totals.openFindings).toBe(0);
    // A new shortage changes the evidence, so it shows up as a new open finding.
    const again = buildFraudReport({ ...base, sales: [], shiftChecks: [...shiftChecks, check(2, 2, -10000)], reviews: new Map([[key, { status: "safe", note: "x", reviewedByName: "Pemilik", reviewedAt: new Date() }]]) });
    expect(again.findings[0].review.status).toBe("open");
  });

  it("flags outside-hours sales and counts legacy sales without a cashier separately", () => {
    const report = buildFraudReport({ ...base, sales: [sale(1, "2026-11-20T22:30:00Z"), sale(0 as unknown as number, "2026-11-20T03:00:00Z", { cashierUserId: null })], shiftChecks: [] });
    expect(report.findings.map((finding) => finding.rule)).toEqual(["outside_hours"]);
    expect(report.totals.unattributedSales).toBe(1);
  });
});
