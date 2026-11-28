import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => (process.env.OWNER_OPEN_ID = "owner-1", {
  listSales: vi.fn(async (_filter: unknown) => []),
  listSellableProducts: vi.fn(async () => [{ id: 1, name: "Latte", categoryName: "Kopi", sellingPrice: 18000, unit: "cup", available: true }]),
  completeSale: vi.fn(async () => ({ id: 1 })),
  reverseSale: vi.fn(async () => ({ id: 1 })),
  partialRefundSaleItem: vi.fn(async () => ({ id: 1 })),
  listIngredients: vi.fn(async () => []),
  recordStockMovement: vi.fn(async () => ({ id: 1 })),
  getSettings: vi.fn(async () => ({ id: 1 })),
}));
vi.mock("./db", () => h);
vi.mock("./monthlyReportArtifacts", () => ({ canAccessMonthlyReportArtifacts: (user: { openId: string; role: string } | null) => user?.openId === "owner-1" && user.role === "admin" }));

import { appRouter } from "./routers";
import { IP_LIMIT, LOCK_MS, nextFailureState, USERNAME_LIMIT, WINDOW_MS, clientIp, throttleKeys } from "./loginThrottle";
import { splitRevenueByPaymentMethod } from "./shiftChecks";

const caller = (user: Record<string, unknown> | null) => appRouter.createCaller({ user: user as any, req: {} as any, res: { clearCookie: vi.fn() } as any });
const owner = { id: 1, openId: "owner-1", role: "admin", name: "Pemilik" };
const kasir = { id: 2, openId: "member_k1", role: "user", name: "Kasir 1", username: "kasir1", isActive: true, accessLevel: "member" };
const sysadmin = { ...kasir, id: 4, openId: "member_sys", username: "sysadmin", accessLevel: "sysadmin" };

describe("kasir access (anti-fraud)", () => {
  beforeEach(() => vi.clearAllMocks());

  it("kasir can sell and see only their own sales; owner/sysadmin see all", async () => {
    await caller(kasir).sale.complete({ items: [{ productId: 1, quantity: 1 }], paymentMethod: "card" });
    expect(h.completeSale).toHaveBeenCalledWith(expect.objectContaining({ paymentMethod: "card" }), kasir);
    await caller(kasir).sale.list();
    expect(h.listSales).toHaveBeenLastCalledWith({ cashierUserId: 2 });
    await caller(owner).sale.list();
    expect(h.listSales).toHaveBeenLastCalledWith({});
    await caller(sysadmin).sale.list();
    expect(h.listSales).toHaveBeenLastCalledWith({});
    await expect(caller(kasir).sale.catalog()).resolves.toEqual([expect.not.objectContaining({ currentStock: expect.anything() })]);
  });

  it("kasir cannot void/refund, see stock balances, record stock or open reports", async () => {
    await expect(caller(kasir).sale.reverse({ saleId: 1, type: "void" })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(caller(kasir).sale.partialRefund({ saleId: 1, saleItemId: 1, quantity: 1 })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(caller(kasir).ingredient.list()).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(caller(kasir).stockMovement.record({ ingredientId: 1, type: "purchase", quantity: 1 } as any)).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(caller(kasir).dashboard.financials()).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(caller(kasir).reports.monthlySummary({ year: 2026, month: 10 } as any)).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(h.reverseSale).not.toHaveBeenCalled();
    expect(h.listIngredients).not.toHaveBeenCalled();
  });

  it("anti-fraud is owner/admin only and nobody but the owner reviews a finding about themselves", async () => {
    await expect(caller(kasir).antiFraud.report({ days: 30 })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(caller(kasir).antiFraud.review({ findingKey: "cash_short:2:abcdef0123456789", rule: "cash_short", subjectUserId: 2, status: "action" })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(caller(sysadmin).antiFraud.review({ findingKey: "cash_short:4:abcdef0123456789", rule: "cash_short", subjectUserId: 4, status: "action" })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(caller(owner).antiFraud.review({ findingKey: "cash_short:2:abcdef0123456789", rule: "cash_short", subjectUserId: 2, status: "safe" })).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });

  it("voids and refunds are recorded with the approving manager", async () => {
    await caller(sysadmin).sale.reverse({ saleId: 9, type: "refund", reason: "Salah pesanan" });
    expect(h.reverseSale).toHaveBeenCalledWith({ saleId: 9, type: "refund", reason: "Salah pesanan" }, sysadmin);
  });
});

describe("login lockout", () => {
  const now = new Date("2026-11-28T03:00:00Z");
  it("locks a username after 5 failures inside 15 minutes and restarts the window afterwards", () => {
    let row: ReturnType<typeof nextFailureState> | undefined;
    for (let attempt = 1; attempt < USERNAME_LIMIT; attempt += 1) {
      row = nextFailureState(row, now, USERNAME_LIMIT);
      expect(row.lockedUntil).toBeNull();
    }
    row = nextFailureState(row, now, USERNAME_LIMIT);
    expect(row.lockedUntil?.getTime()).toBe(now.getTime() + LOCK_MS);
    const later = new Date(now.getTime() + WINDOW_MS + 1);
    expect(nextFailureState(row, later, USERNAME_LIMIT)).toMatchObject({ failures: 1, windowStartedAt: later });
    expect(IP_LIMIT).toBeGreaterThan(USERNAME_LIMIT);
  });

  it("uses the edge-provided client IP", () => {
    expect(clientIp({ headers: { "x-real-ip": "1.2.3.4", "x-forwarded-for": "9.9.9.9" }, socket: {} } as any)).toBe("1.2.3.4");
    expect(clientIp({ headers: { "x-forwarded-for": "5.6.7.8, 10.0.0.1" }, socket: {} } as any)).toBe("5.6.7.8");
    // An attacker's device and the owner's device count separately for the same username.
    expect(throttleKeys("pemilik", "1.2.3.4").user).not.toBe(throttleKeys("pemilik", "5.6.7.8").user);
  });
});

describe("shift income split", () => {
  it("buckets net revenue by the sale's payment method", () => {
    const line = (saleId: number, unitPrice: number) => ({ id: saleId * 10, productId: 1, productName: "Latte", quantity: 1, unitPrice, lineTotal: unitPrice, refundedQuantity: 0, partialRefunds: [], exchanges: [], ingredientSnapshots: [] });
    const sale = (id: number, paymentMethod: string, unitPrice: number) => ({ id, status: "completed", completedAt: new Date(), paymentMethod, lines: [line(id, unitPrice)] });
    expect(splitRevenueByPaymentMethod([sale(1, "cash", 18000), sale(2, "card", 22000), sale(3, "cash", 10000)] as any)).toEqual({ expectedCash: 28000, expectedNonCash: 22000 });
  });
});
