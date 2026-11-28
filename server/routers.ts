import { COOKIE_NAME } from "@shared/const";
import { z } from "zod";
import { TRPCError } from "@trpc/server";
import * as db from "./db";
import { isValidGovernanceAuditWibDate } from "./governanceAuditDateSearch";
import { getStoreAlerts, getStoreInsights } from "./storeOperations";
import { archiveMonthlyManagementReport, isCompletedJakartaMonth } from "./automatedMonthlyReports";
import { mapFoundationError } from "./foundationErrors";
import { getSessionCookieOptions } from "./_core/cookies";
import { ENV } from "./_core/env";
import { getBranding, logoInput, removeStoreLogo, setStoreLogo } from "./branding";
import { fraudReportInput, fraudReviewInput, getFraudReport, reviewFraudFinding } from "./antiFraud";
import { getShiftCheck, listShiftCheckIngredients, listShiftChecks, reviewShiftCheck, setIngredientShiftCheck, shiftCheckListInput, shiftCheckReviewInput, shiftCheckSubmitInput, submitShiftCheck } from "./shiftChecks";
import { canManageStore, hashPassword, isStoreOwner, memberAccessInput, memberActiveInput, memberCreateInput, memberPasswordInput, publicUser } from "./userAccounts";
import { systemRouter } from "./_core/systemRouter";
import { protectedProcedure, publicProcedure, router } from "./_core/trpc";
import { categoryInput, exchangeInput, exchangeSettlementInput, ingredientInput, inventoryIntelligenceInput, inventoryMovementDrillDownInput, monthlyReportInput, partialRefundInput, productFinancialInput, productInput, recipeInput, saleCompletionInput, saleReversalInput, settlementDateRangeInput, settingsInput, stockMovementInput, stockOpnameBatchInput, stockOpnameFollowUpInput, stockOpnameFollowUpNoteInput, stockOpnameHistoryInput } from "./foundationSchemas";
import { getMonthlyManagementReport } from "./monthlyReports";
import { archiveMonthlyReportArtifactWithOwnerApproval, canAccessMonthlyReportArtifacts, getMonthlyReportActiveArtifactSummary, getMonthlyReportArtifactGovernanceAuditExport, getMonthlyReportArtifactGovernanceSummary, getMonthlyReportArtifactLifecycleHistory, listMonthlyReportArtifacts } from "./monthlyReportArtifacts";
import { generateGovernanceAuditExportArtifact, registerGeneratedGovernanceAuditExport, verifyGovernanceAuditExportBytes } from "./governanceAuditExportIntegrity";
import { createRetentionSummaryExport, getRetentionSummaryExport, verifyRetentionSummaryExport } from "./retentionSummaryExport";
import { issueGovernanceAuditVerificationReceipt } from "./governanceAuditVerificationReceipts";
import { getGovernanceAuditVerificationQrReference, resolveGovernanceAuditVerificationQr, revokeGovernanceAuditVerificationQrReference } from "./governanceAuditVerificationQr";
import { deriveGovernanceAuditQrReceiptPolicyContext } from "./governanceAuditQrExpiry";
import { GOVERNANCE_AUDIT_QR_REVOCATION_REASON_MAX_LENGTH } from "./governanceAuditQrRevocation";
import { generateGovernanceAuditQrPolicyAuditArtifact, getGovernanceAuditQrPolicyAuditExport, verifyGovernanceAuditQrPolicyAuditBytes } from "./governanceAuditQrPolicyAuditExport";
import { generateGovernanceAuditQrPolicyReceiptAuditArtifact, getGovernanceAuditQrPolicyReceiptAuditExport, verifyGovernanceAuditQrPolicyReceiptAuditBytes } from "./governanceAuditQrPolicyReceiptAuditExport";

/** Owner or sysadmin (admin sistem): Settings changes and user management. Kasir get FORBIDDEN. */
const managerProcedure = protectedProcedure.use(({ ctx, next }) => {
  if (!canManageStore(ctx.user, ENV.ownerOpenId)) throw new TRPCError({ code: "FORBIDDEN", message: "Hanya pemilik atau admin sistem yang dapat melakukan ini." });
  return next();
});
const forbidSelf = (ctxUserId: number, targetId: number, message: string) => { if (ctxUserId === targetId) throw new TRPCError({ code: "BAD_REQUEST", message }); };

const idInput = z.object({ id: z.number().int().positive() });
const runMutation = async <T>(entity: string, operation: () => Promise<T>) => {
  try { return await operation(); } catch (error) { throw mapFoundationError(error, entity); }
};

export const appRouter = router({
  system: systemRouter,
  auth: router({
    me: publicProcedure.query(({ ctx }) => (ctx.user ? publicUser(ctx.user, ENV.ownerOpenId) : null)),
    logout: publicProcedure.mutation(({ ctx }) => { ctx.res.clearCookie(COOKIE_NAME, { ...getSessionCookieOptions(ctx.req), maxAge: -1 }); return { success: true } as const; }),
  }),
  category: router({
    list: protectedProcedure.query(() => db.listCategories()),
    create: managerProcedure.input(categoryInput).mutation(({ input }) => runMutation("Kategori", () => db.createCategory(input))),
  }),
  product: router({
    list: protectedProcedure.query(() => db.listProducts()),
    financialDetail: managerProcedure.input(productFinancialInput).query(({ input }) => runMutation("Produk", () => db.getProductFinancialDetail(input))),
    create: managerProcedure.input(productInput).mutation(({ input }) => runMutation("Produk", () => db.createProduct(input))),
    update: managerProcedure.input(idInput.extend({ data: productInput })).mutation(({ input }) => runMutation("Produk", () => db.updateProduct(input.id, input.data))),
  }),
  ingredient: router({
    list: managerProcedure.query(() => db.listIngredients()),
    create: managerProcedure.input(ingredientInput).mutation(({ input }) => runMutation("Bahan", () => db.createIngredient(input))),
    update: managerProcedure.input(idInput.extend({ data: ingredientInput })).mutation(({ input }) => runMutation("Bahan", () => db.updateIngredient(input.id, input.data))),
    setShiftCheck: managerProcedure.input(idInput.extend({ shiftCheck: z.boolean() })).mutation(({ input }) => runMutation("Bahan", () => setIngredientShiftCheck(input.id, input.shiftCheck))),
  }),
  antiFraud: router({
    /** Phase 2.25: rule-based findings and per-cashier risk; owner / admin sistem only. */
    report: managerProcedure.input(fraudReportInput).query(({ input }) => runMutation("Anti-Fraud", () => getFraudReport(input?.days ?? 30))),
    review: managerProcedure.input(fraudReviewInput).mutation(({ ctx, input }) => runMutation("Anti-Fraud", () => reviewFraudFinding({ ...ctx.user, isOwner: isStoreOwner(ctx.user, ENV.ownerOpenId) }, input))),
  }),
  shiftCheck: router({
    /** Blind count: names and units only, never system balances. */
    items: protectedProcedure.query(() => runMutation("Cek shift", () => listShiftCheckIngredients())),
    submit: protectedProcedure.input(shiftCheckSubmitInput).mutation(({ ctx, input }) => runMutation("Cek shift", () => submitShiftCheck(ctx.user, input))),
    list: protectedProcedure.input(shiftCheckListInput).query(({ ctx, input }) => runMutation("Cek shift", () => listShiftChecks({
      status: input?.status,
      ...(canManageStore(ctx.user, ENV.ownerOpenId) ? {} : { submittedByUserId: ctx.user.id }),
    }))),
    get: protectedProcedure.input(idInput).query(async ({ ctx, input }) => {
      const check = await runMutation("Cek shift", () => getShiftCheck(input.id));
      if (!check) throw new TRPCError({ code: "NOT_FOUND", message: "Cek shift tidak ditemukan." });
      if (check.submittedByUserId !== ctx.user.id && !canManageStore(ctx.user, ENV.ownerOpenId)) throw new TRPCError({ code: "FORBIDDEN", message: "Anda hanya dapat melihat cek shift Anda sendiri." });
      return check;
    }),
    review: managerProcedure.input(shiftCheckReviewInput).mutation(({ ctx, input }) => runMutation("Cek shift", () => reviewShiftCheck({ ...ctx.user, canReviewOwn: isStoreOwner(ctx.user, ENV.ownerOpenId) }, input))),
  }),
  stockMovement: router({
    list: managerProcedure.query(() => db.listStockMovements()),
    intelligence: managerProcedure.input(inventoryIntelligenceInput.optional()).query(({ input }) => db.getInventoryIntelligence(input)),
    drillDown: managerProcedure.input(inventoryMovementDrillDownInput).query(({ input }) => runMutation("Bahan", () => db.getIngredientMovementDrillDown(input))),
    record: managerProcedure.input(stockMovementInput).mutation(({ ctx, input }) => runMutation("Pergerakan stok", () => db.recordStockMovement(input, ctx.user))),
    recordOpnameBatch: managerProcedure.input(stockOpnameBatchInput).mutation(({ ctx, input }) => runMutation("Stock opname", () => db.recordStockOpnameBatch(input, ctx.user))),
    opnameSessions: managerProcedure.input(stockOpnameHistoryInput.optional()).query(({ input }) => db.listStockOpnameSessions(input)),
    updateOpnameFollowUp: managerProcedure.input(stockOpnameFollowUpInput).mutation(({ input }) => runMutation("Tindak lanjut opname", () => db.updateStockOpnameFollowUp(input))),
    updateOpnameFollowUpNote: managerProcedure.input(stockOpnameFollowUpNoteInput).mutation(({ input }) => runMutation("Catatan tindak lanjut opname", () => db.updateStockOpnameFollowUpNote(input))),
  }),
  recipe: router({
    list: protectedProcedure.query(() => db.listRecipes()),
    save: managerProcedure.input(recipeInput).mutation(({ input }) => runMutation("Resep", () => db.saveRecipe(input))),
  }),
  alerts: router({
    list: managerProcedure.query(() => runMutation("Alert toko", () => getStoreAlerts())),
  }),
  insights: router({
    overview: managerProcedure.input(z.object({ days: z.union([z.literal(7), z.literal(30), z.literal(90)]) }).optional()).query(({ input }) => runMutation("Insight toko", () => getStoreInsights(input?.days ?? 30))),
  }),
  dashboard: router({
    dailySettlements: managerProcedure.input(settlementDateRangeInput.optional()).query(({ input }) => db.getDailySettlementSummary(input)),
    financials: managerProcedure.input(settlementDateRangeInput.optional()).query(({ input }) => db.getFinancialDashboard(input)),
    openOpnameSessions: managerProcedure.query(() => db.getOpenStockOpnameSummary()),
  }),
  reports: router({
    monthlySummary: managerProcedure.input(monthlyReportInput).query(({ input }) => runMutation("Laporan bulanan", () => getMonthlyManagementReport(input))),
    monthlyArtifacts: managerProcedure.input(z.object({
      year: z.number().int().min(2000).max(2200).optional(),
      month: z.number().int().min(1).max(12).optional(),
      startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
      endDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
      datePreset: z.enum(["current_month", "previous_month", "last_3_months", "current_quarter", "previous_quarter", "current_year"]).optional(),
      format: z.enum(["csv", "html", "pdf"]).optional(),
      integrity: z.literal("healthy").optional(),
      retentionStatus: z.enum(["normal", "approaching", "eligible"]).optional(),
    }).refine((input) => !(input.datePreset && (input.startDate || input.endDate)), { message: "Gunakan preset atau rentang Jakarta/WIB, bukan keduanya." }).refine((input) => !input.startDate && !input.endDate || Boolean(input.startDate && input.endDate), { message: "Rentang Jakarta/WIB harus lengkap." }).optional()).query(({ ctx, input }) => {
      if (!canAccessMonthlyReportArtifacts(ctx.user)) throw new TRPCError({ code: "FORBIDDEN", message: "Akses artefak laporan dibatasi untuk pemilik StoreOS." });
      return runMutation("Artefak laporan bulanan", () => listMonthlyReportArtifacts(ctx.user.openId, input));
    }),
    monthlyArtifactGovernance: managerProcedure.query(({ ctx }) => {
      if (!canAccessMonthlyReportArtifacts(ctx.user)) throw new TRPCError({ code: "FORBIDDEN", message: "Akses governance laporan dibatasi untuk pemilik StoreOS." });
      return runMutation("Governance artefak laporan", () => getMonthlyReportArtifactGovernanceSummary(ctx.user.openId));
    }),
    monthlyActiveArtifactSummary: managerProcedure.input(z.object({
      startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
      endDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
      datePreset: z.enum(["current_month", "previous_month", "last_3_months", "current_quarter", "previous_quarter", "current_year"]).optional(),
    }).refine((input) => input.datePreset ? !input.startDate && !input.endDate : Boolean(input.startDate && input.endDate), { message: "Gunakan preset review atau rentang Jakarta/WIB lengkap." })).query(({ ctx, input }) => {
      if (!canAccessMonthlyReportArtifacts(ctx.user)) throw new TRPCError({ code: "FORBIDDEN", message: "Ringkasan artefak laporan dibatasi untuk pemilik StoreOS." });
      return runMutation("Ringkasan artefak aktif", () => getMonthlyReportActiveArtifactSummary(ctx.user.openId, input));
    }),
    generateMonthlyArtifact: managerProcedure.input(z.object({ year: z.number().int().min(2000).max(2100), month: z.number().int().min(1).max(12) })).mutation(({ ctx, input }) => {
      if (!canAccessMonthlyReportArtifacts(ctx.user)) throw new TRPCError({ code: "FORBIDDEN", message: "Pembuatan arsip laporan dibatasi untuk pemilik StoreOS." });
      if (!isCompletedJakartaMonth(input.year, input.month)) throw new TRPCError({ code: "BAD_REQUEST", message: "Arsip hanya dapat dibuat untuk bulan Jakarta/WIB yang sudah selesai." });
      return runMutation("Arsip laporan bulanan", () => archiveMonthlyManagementReport(input.year, input.month));
    }),
    createMonthlyRetentionSummaryExport: managerProcedure.input(z.object({
      startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
      endDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
      datePreset: z.enum(["current_month", "previous_month", "last_3_months", "current_quarter", "previous_quarter", "current_year"]).optional(),
      format: z.enum(["csv", "html", "pdf"]),
    }).refine((input) => input.datePreset ? !input.startDate && !input.endDate : Boolean(input.startDate && input.endDate), { message: "Gunakan preset review atau rentang Jakarta/WIB lengkap." })
      .refine((input) => (!input.startDate || isValidGovernanceAuditWibDate(input.startDate)) && (!input.endDate || isValidGovernanceAuditWibDate(input.endDate)), { message: "Tanggal review harus tanggal kalender yang valid (YYYY-MM-DD)." })
      .refine((input) => !input.startDate || !input.endDate || input.startDate <= input.endDate, { message: "Tanggal akhir review tidak boleh lebih awal dari tanggal mulai." })).mutation(({ ctx, input }) => {
      if (!canAccessMonthlyReportArtifacts(ctx.user)) throw new TRPCError({ code: "FORBIDDEN", message: "Ekspor ringkasan retensi dibatasi untuk pemilik StoreOS." });
      const { format, ...range } = input;
      return runMutation("Ekspor ringkasan retensi", () => createRetentionSummaryExport(ctx.user, range, format));
    }),
    getMonthlyRetentionSummaryExport: managerProcedure.input(z.object({ exportId: z.string().min(32).max(128) })).query(({ ctx, input }) => {
      if (!canAccessMonthlyReportArtifacts(ctx.user)) throw new TRPCError({ code: "FORBIDDEN", message: "Ekspor ringkasan retensi dibatasi untuk pemilik StoreOS." });
      return runMutation("Ekspor ringkasan retensi", () => getRetentionSummaryExport(ctx.user, input.exportId));
    }),
    verifyMonthlyRetentionSummaryExport: managerProcedure.input(z.object({ exportId: z.string().min(32).max(128) })).mutation(({ ctx, input }) => {
      if (!canAccessMonthlyReportArtifacts(ctx.user)) throw new TRPCError({ code: "FORBIDDEN", message: "Verifikasi ekspor ringkasan retensi dibatasi untuk pemilik StoreOS." });
      return runMutation("Verifikasi ekspor ringkasan retensi", () => verifyRetentionSummaryExport(ctx.user, input.exportId));
    }),
    monthlyArtifactLifecycleHistory: managerProcedure.input(z.object({ year: z.number().int().min(2000).max(2200), month: z.number().int().min(1).max(12) })).query(({ ctx, input }) => {
      if (!canAccessMonthlyReportArtifacts(ctx.user)) throw new TRPCError({ code: "FORBIDDEN", message: "Akses riwayat lifecycle laporan dibatasi untuk pemilik StoreOS." });
      return runMutation("Riwayat lifecycle artefak", () => getMonthlyReportArtifactLifecycleHistory(input.year, input.month, ctx.user.openId));
    }),
    monthlyArtifactGovernanceAuditExport: managerProcedure.input(z.object({
      year: z.number().int().min(2000).max(2200).optional(),
      month: z.number().int().min(1).max(12).optional(),
      lifecycleStatus: z.enum(["generated", "verified", "retained", "eligible_for_archive", "archived"]).optional(),
      artifactFormat: z.enum(["csv", "html", "pdf"]).optional(),
      artifactScope: z.enum(["active", "archived_or_retired"]).optional(),
    }).optional()).query(({ ctx, input }) => {
      if (!canAccessMonthlyReportArtifacts(ctx.user)) throw new TRPCError({ code: "FORBIDDEN", message: "Ekspor audit governance dibatasi untuk pemilik StoreOS." });
      return runMutation("Ekspor audit governance", () => getMonthlyReportArtifactGovernanceAuditExport(ctx.user.openId, input ?? {}));
    }),
    generateMonthlyArtifactGovernanceAuditExport: managerProcedure.input(z.object({
      year: z.number().int().min(2000).max(2200).optional(),
      month: z.number().int().min(1).max(12).optional(),
      lifecycleStatus: z.enum(["generated", "verified", "retained", "eligible_for_archive", "archived"]).optional(),
      artifactFormat: z.enum(["csv", "html", "pdf"]).optional(),
      artifactScope: z.enum(["active", "archived_or_retired"]).optional(),
      format: z.enum(["csv", "pdf"]),
    })).mutation(({ ctx, input }) => {
      if (!canAccessMonthlyReportArtifacts(ctx.user)) throw new TRPCError({ code: "FORBIDDEN", message: "Ekspor audit governance dibatasi untuk pemilik StoreOS." });
      const { format, ...filters } = input;
      return runMutation("Ekspor audit governance", async () => {
        const artifact = await generateGovernanceAuditExportArtifact(ctx.user.openId, filters, format);
        registerGeneratedGovernanceAuditExport(ctx.user.openId, artifact);
        return artifact;
      });
    }),
    verifyMonthlyArtifactGovernanceAuditExport: managerProcedure.input(z.object({
      exportId: z.string().min(32).max(128),
      bytesBase64: z.string().min(4).max(14_000_000),
    })).mutation(({ ctx, input }) => {
      if (!canAccessMonthlyReportArtifacts(ctx.user)) throw new TRPCError({ code: "FORBIDDEN", message: "Verifikasi ekspor audit governance dibatasi untuk pemilik StoreOS." });
      return runMutation("Verifikasi ekspor audit governance", () => Promise.resolve(verifyGovernanceAuditExportBytes(input.exportId, input.bytesBase64)));
    }),
    monthlyArtifactGovernanceAuditQrPolicyExport: managerProcedure.input(z.object({
      startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
      endDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
      datePreset: z.enum(["today", "last_7_days", "last_30_days", "current_month", "previous_month", "last_3_months", "last_12_months", "current_quarter", "previous_quarter", "current_year"]).optional(),
      searchTerm: z.string().min(1).max(160).optional(),
      direction: z.enum(["increase", "decrease", "initial", "no_op"]).optional(),
      actorOpenId: z.string().min(1).max(64).optional(),
      scope: z.literal("governance_audit_qr_expiry").optional(),
    }).optional()).query(({ ctx, input }) => {
      if (!canAccessMonthlyReportArtifacts(ctx.user)) throw new TRPCError({ code: "FORBIDDEN", message: "Ekspor audit kebijakan QR dibatasi untuk pemilik StoreOS." });
      return runMutation("Ekspor audit kebijakan QR", () => getGovernanceAuditQrPolicyAuditExport(ctx.user.openId, input ?? {}));
    }),
    generateMonthlyArtifactGovernanceAuditQrPolicyExport: managerProcedure.input(z.object({
      startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
      endDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
      datePreset: z.enum(["today", "last_7_days", "last_30_days", "current_month", "previous_month", "last_3_months", "last_12_months", "current_quarter", "previous_quarter", "current_year"]).optional(),
      searchTerm: z.string().min(1).max(160).optional(),
      direction: z.enum(["increase", "decrease", "initial", "no_op"]).optional(),
      actorOpenId: z.string().min(1).max(64).optional(),
      scope: z.literal("governance_audit_qr_expiry").optional(),
      format: z.enum(["csv", "pdf"]),
    })).mutation(({ ctx, input }) => {
      if (!canAccessMonthlyReportArtifacts(ctx.user)) throw new TRPCError({ code: "FORBIDDEN", message: "Ekspor audit kebijakan QR dibatasi untuk pemilik StoreOS." });
      const { format, ...filters } = input;
      return runMutation("Ekspor audit kebijakan QR", () => generateGovernanceAuditQrPolicyAuditArtifact(ctx.user.openId, filters, format));
    }),
    verifyMonthlyArtifactGovernanceAuditQrPolicyExport: managerProcedure.input(z.object({
      exportId: z.string().min(32).max(128),
      bytesBase64: z.string().min(4).max(14_000_000),
    })).mutation(({ ctx, input }) => {
      if (!canAccessMonthlyReportArtifacts(ctx.user)) throw new TRPCError({ code: "FORBIDDEN", message: "Verifikasi ekspor audit kebijakan QR dibatasi untuk pemilik StoreOS." });
      return runMutation("Verifikasi ekspor audit kebijakan QR", () => Promise.resolve(verifyGovernanceAuditQrPolicyAuditBytes(input.exportId, input.bytesBase64)));
    }),
    monthlyArtifactGovernanceAuditQrPolicyReceiptExport: managerProcedure.input(z.object({
      startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
      endDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
      datePreset: z.enum(["today", "last_7_days", "last_30_days", "current_month", "previous_month", "last_3_months", "last_12_months", "current_quarter", "previous_quarter", "current_year"]).optional(),
      searchTerm: z.string().min(1).max(160).optional(),
      direction: z.enum(["increase", "decrease", "initial", "unchanged"]).optional(),
      actorOpenId: z.string().min(1).max(64).optional(),
      verificationStatus: z.literal("verified").optional(),
      qrStatus: z.enum(["active", "expired", "revoked", "invalid"]).optional(),
      receiptFormat: z.enum(["csv", "pdf"]).optional(),
      scope: z.literal("governance_audit_qr_policy_receipt").optional(),
    }).optional()).query(({ ctx, input }) => {
      if (!canAccessMonthlyReportArtifacts(ctx.user)) throw new TRPCError({ code: "FORBIDDEN", message: "Ekspor gabungan kebijakan dan receipt QR dibatasi untuk pemilik StoreOS." });
      return runMutation("Ekspor gabungan kebijakan dan receipt QR", () => getGovernanceAuditQrPolicyReceiptAuditExport(ctx.user.openId, input ?? {}));
    }),
    generateMonthlyArtifactGovernanceAuditQrPolicyReceiptExport: managerProcedure.input(z.object({
      startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
      endDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
      datePreset: z.enum(["today", "last_7_days", "last_30_days", "current_month", "previous_month", "last_3_months", "last_12_months", "current_quarter", "previous_quarter", "current_year"]).optional(),
      searchTerm: z.string().min(1).max(160).optional(),
      direction: z.enum(["increase", "decrease", "initial", "unchanged"]).optional(),
      actorOpenId: z.string().min(1).max(64).optional(),
      verificationStatus: z.literal("verified").optional(),
      qrStatus: z.enum(["active", "expired", "revoked", "invalid"]).optional(),
      receiptFormat: z.enum(["csv", "pdf"]).optional(),
      scope: z.literal("governance_audit_qr_policy_receipt").optional(),
      format: z.enum(["csv", "pdf"]),
    })).mutation(({ ctx, input }) => {
      if (!canAccessMonthlyReportArtifacts(ctx.user)) throw new TRPCError({ code: "FORBIDDEN", message: "Ekspor gabungan kebijakan dan receipt QR dibatasi untuk pemilik StoreOS." });
      const { format, ...filters } = input;
      return runMutation("Ekspor gabungan kebijakan dan receipt QR", () => generateGovernanceAuditQrPolicyReceiptAuditArtifact(ctx.user.openId, filters, format));
    }),
    verifyMonthlyArtifactGovernanceAuditQrPolicyReceiptExport: managerProcedure.input(z.object({
      exportId: z.string().min(32).max(160),
      bytesBase64: z.string().min(4).max(14_000_000),
    })).mutation(({ ctx, input }) => {
      if (!canAccessMonthlyReportArtifacts(ctx.user)) throw new TRPCError({ code: "FORBIDDEN", message: "Verifikasi ekspor gabungan kebijakan dan receipt QR dibatasi untuk pemilik StoreOS." });
      return runMutation("Verifikasi ekspor gabungan kebijakan dan receipt QR", () => Promise.resolve(verifyGovernanceAuditQrPolicyReceiptAuditBytes(input.exportId, input.bytesBase64)));
    }),
    issueMonthlyArtifactGovernanceAuditVerificationReceipt: managerProcedure.input(z.object({
      exportId: z.string().min(32).max(128),
      bytesBase64: z.string().min(4).max(14_000_000),
      receiptFormat: z.enum(["csv", "pdf"]),
    })).mutation(({ ctx, input }) => {
      if (!canAccessMonthlyReportArtifacts(ctx.user)) throw new TRPCError({ code: "FORBIDDEN", message: "Bukti verifikasi ekspor audit dibatasi untuk pemilik StoreOS." });
      return runMutation("Bukti verifikasi ekspor audit", async () => {
        const [policy, history] = await Promise.all([
          db.getGovernanceAuditQrExpiryPolicy(ctx.user.openId),
          db.listGovernanceAuditQrExpiryPolicyHistory(ctx.user.openId),
        ]);
        const qrPolicyContext = deriveGovernanceAuditQrReceiptPolicyContext(policy.validityMinutes, history);
        return issueGovernanceAuditVerificationReceipt(ctx.user.openId, { ...input, qrValidityMinutes: policy.validityMinutes, qrPolicyContext });
      });
    }),
    getMonthlyArtifactGovernanceAuditQrExpiryPolicy: managerProcedure.query(({ ctx }) => {
      if (!canAccessMonthlyReportArtifacts(ctx.user)) throw new TRPCError({ code: "FORBIDDEN", message: "Pengaturan masa berlaku QR dibatasi untuk pemilik StoreOS." });
      return runMutation("Pengaturan masa berlaku QR", () => db.getGovernanceAuditQrExpiryPolicy(ctx.user.openId));
    }),
    updateMonthlyArtifactGovernanceAuditQrExpiryPolicy: managerProcedure.input(z.object({
      validityMinutes: z.number().int().min(5).max(10_080),
    })).mutation(({ ctx, input }) => {
      if (!canAccessMonthlyReportArtifacts(ctx.user)) throw new TRPCError({ code: "FORBIDDEN", message: "Pengaturan masa berlaku QR dibatasi untuk pemilik StoreOS." });
      return runMutation("Pengaturan masa berlaku QR", () => db.updateGovernanceAuditQrExpiryPolicy(ctx.user.openId, input.validityMinutes, ctx.user.openId));
    }),
    listMonthlyArtifactGovernanceAuditQrExpiryPolicyHistory: managerProcedure.query(({ ctx }) => {
      if (!canAccessMonthlyReportArtifacts(ctx.user)) throw new TRPCError({ code: "FORBIDDEN", message: "Riwayat kebijakan QR dibatasi untuk pemilik StoreOS." });
      return runMutation("Riwayat kebijakan QR", () => db.listGovernanceAuditQrExpiryPolicyHistory(ctx.user.openId));
    }),
    revokeMonthlyArtifactGovernanceAuditVerificationQr: managerProcedure.input(z.object({
      referenceId: z.string().regex(/^qr_[a-f0-9]{32}$/),
      exportId: z.string().min(32).max(128),
      receiptId: z.string().min(32).max(160),
      reason: z.string().max(GOVERNANCE_AUDIT_QR_REVOCATION_REASON_MAX_LENGTH).optional(),
    })).mutation(({ ctx, input }) => {
      if (!canAccessMonthlyReportArtifacts(ctx.user)) throw new TRPCError({ code: "FORBIDDEN", message: "Pencabutan QR audit dibatasi untuk pemilik StoreOS." });
      return runMutation("Pencabutan QR audit", async () => {
        const reference = getGovernanceAuditVerificationQrReference(ctx.user.openId, input);
        if (reference.status === "not_found" || reference.status === "invalid_reference") {
          return { outcome: reference.status, message: reference.message } as const;
        }
        const result = await db.revokeGovernanceAuditQrReference({
          ownerOpenId: ctx.user.openId,
          referenceId: input.referenceId,
          exportId: input.exportId,
          receiptId: input.receiptId,
          actorOpenId: ctx.user.openId,
          reason: input.reason,
          previousStatus: reference.status,
        });
        revokeGovernanceAuditVerificationQrReference(input.referenceId);
        return { ...result, message: result.outcome === "revoked" ? "Referensi QR telah dicabut." : "Referensi QR sudah dicabut sebelumnya." };
      });
    }),
    getMonthlyArtifactGovernanceAuditQrRevocation: managerProcedure.input(z.object({
      referenceId: z.string().regex(/^qr_[a-f0-9]{32}$/),
    })).query(({ ctx, input }) => {
      if (!canAccessMonthlyReportArtifacts(ctx.user)) throw new TRPCError({ code: "FORBIDDEN", message: "Riwayat pencabutan QR audit dibatasi untuk pemilik StoreOS." });
      return runMutation("Riwayat pencabutan QR audit", () => db.getGovernanceAuditQrRevocation(ctx.user.openId, input.referenceId));
    }),
    resolveMonthlyArtifactGovernanceAuditVerificationQr: managerProcedure.input(z.object({
      referenceId: z.string().regex(/^qr_[a-f0-9]{32}$/),
      exportId: z.string().min(32).max(128),
      receiptId: z.string().min(32).max(160),
    })).query(({ ctx, input }) => {
      if (!canAccessMonthlyReportArtifacts(ctx.user)) throw new TRPCError({ code: "FORBIDDEN", message: "Verifikasi QR ekspor audit dibatasi untuk pemilik StoreOS." });
      return runMutation("Verifikasi QR ekspor audit", () => resolveGovernanceAuditVerificationQr(ctx.user.openId, input));
    }),
    archiveMonthlyArtifact: managerProcedure.input(z.object({ year: z.number().int().min(2000).max(2200), month: z.number().int().min(1).max(12) })).mutation(({ ctx, input }) => {
      if (!canAccessMonthlyReportArtifacts(ctx.user)) throw new TRPCError({ code: "FORBIDDEN", message: "Arsip laporan dibatasi untuk pemilik StoreOS." });
      return runMutation("Arsip artefak laporan", () => archiveMonthlyReportArtifactWithOwnerApproval(input.year, input.month, ctx.user.openId, ctx.user.openId));
    }),
  }),
  sale: router({
    /** A kasir sees only the sales they rang up; owner/sysadmin see every sale. */
    list: protectedProcedure.query(({ ctx }) => db.listSales(canManageStore(ctx.user, ENV.ownerOpenId) ? {} : { cashierUserId: ctx.user.id })),
    catalog: protectedProcedure.query(() => runMutation("Katalog POS", () => db.listSellableProducts())),
    complete: protectedProcedure.input(saleCompletionInput).mutation(({ ctx, input }) => runMutation("Penjualan", () => db.completeSale(input, ctx.user))),
    // Void, refund and exchanges need the owner or an admin sistem (anti-fraud): a kasir cannot reverse their own sales.
    reverse: managerProcedure.input(saleReversalInput).mutation(({ ctx, input }) => runMutation("Pembatalan transaksi", () => db.reverseSale(input, ctx.user))),
    partialRefund: managerProcedure.input(partialRefundInput).mutation(({ ctx, input }) => runMutation("Refund sebagian", () => db.partialRefundSaleItem(input, ctx.user))),
    exchange: managerProcedure.input(exchangeInput).mutation(({ ctx, input }) => runMutation("Penukaran item", () => db.exchangeSaleItem(input, ctx.user))),
    settleExchange: managerProcedure.input(exchangeSettlementInput).mutation(({ ctx, input }) => runMutation("Pembayaran penukaran", () => db.settleExchange(input, ctx.user))),
  }),
  users: router({
    list: managerProcedure.query(() => db.listMemberAccounts()),
    create: managerProcedure.input(memberCreateInput).mutation(async ({ input }) => {
      if (await db.getMemberByUsername(input.username)) throw new TRPCError({ code: "CONFLICT", message: "Nama pengguna sudah dipakai." });
      const passwordHash = await hashPassword(input.password);
      return runMutation("Pengguna", () => db.createMemberAccount({ name: input.name, username: input.username, passwordHash, accessLevel: input.accessLevel }));
    }),
    resetPassword: managerProcedure.input(memberPasswordInput).mutation(async ({ input }) => {
      const passwordHash = await hashPassword(input.password);
      if (!(await runMutation("Pengguna", () => db.setMemberPassword(input.id, passwordHash)))) throw new TRPCError({ code: "NOT_FOUND", message: "Pengguna tidak ditemukan." });
      return { success: true } as const;
    }),
    setActive: managerProcedure.input(memberActiveInput).mutation(async ({ ctx, input }) => {
      forbidSelf(ctx.user.id, input.id, "Anda tidak dapat menonaktifkan akun Anda sendiri.");
      if (!(await runMutation("Pengguna", () => db.setMemberActive(input.id, input.isActive)))) throw new TRPCError({ code: "NOT_FOUND", message: "Pengguna tidak ditemukan." });
      return { success: true } as const;
    }),
    setAccessLevel: managerProcedure.input(memberAccessInput).mutation(async ({ ctx, input }) => {
      forbidSelf(ctx.user.id, input.id, "Anda tidak dapat mengubah peran akun Anda sendiri.");
      if (!(await runMutation("Pengguna", () => db.setMemberAccessLevel(input.id, input.accessLevel)))) throw new TRPCError({ code: "NOT_FOUND", message: "Pengguna tidak ditemukan." });
      return { success: true } as const;
    }),
  }),
  settings: router({
    get: protectedProcedure.query(() => db.getSettings()),
    update: managerProcedure.input(settingsInput).mutation(({ input }) => runMutation("Pengaturan", () => db.updateSettings(input))),
    branding: protectedProcedure.query(() => runMutation("Branding", () => getBranding())),
    setLogo: managerProcedure.input(logoInput).mutation(({ input }) => runMutation("Logo", () => setStoreLogo(input))),
    removeLogo: managerProcedure.mutation(() => runMutation("Logo", () => removeStoreLogo())),
  }),
});
export type AppRouter = typeof appRouter;
