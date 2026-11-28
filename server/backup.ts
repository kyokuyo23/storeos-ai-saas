/**
 * Owner-only JSON backup of all business data. Password hashes and login counters are left out;
 * stored files (logo, shift photos, report artifacts) are listed by key and size, not embedded.
 */
import { getTableColumns, getTableName } from "drizzle-orm";
import type { PgTable } from "drizzle-orm/pg-core";
import * as schema from "../drizzle/schema";
import { requireDb } from "./db";

const TABLES: PgTable[] = [
  schema.businessSettings, schema.users, schema.categories, schema.products, schema.ingredients, schema.recipes, schema.recipeItems,
  schema.sales, schema.saleItems, schema.saleItemIngredients, schema.partialRefunds, schema.exchanges, schema.exchangeItems,
  schema.exchangeItemIngredients, schema.exchangeSettlements, schema.stockMovements, schema.stockOpnameFollowUps,
  schema.shiftChecks, schema.shiftCheckItems, schema.shiftCheckPhotos, schema.monthlyReportArtifacts, schema.monthlyReportArtifactLifecycleEvents,
  schema.retentionSummaryExports, schema.governanceAuditQrExpiryPolicies, schema.governanceAuditQrExpiryPolicyHistory,
  schema.governanceAuditQrRevocations, schema.governanceAuditVerificationReceiptIndex, schema.storedObjects,
];
const OMIT: Record<string, string[]> = { users: ["passwordHash"], storedObjects: ["data"] };

export async function buildBackup(now = new Date()) {
  const db = await requireDb();
  const tables: Record<string, unknown[]> = {};
  for (const table of TABLES) {
    const name = getTableName(table);
    const omit = new Set(OMIT[name] ?? []);
    const columns = Object.fromEntries(Object.entries(getTableColumns(table)).filter(([key]) => !omit.has(key)));
    tables[name] = await db.select(columns).from(table);
  }
  return {
    format: "storeos-backup",
    version: 1,
    generatedAt: now.toISOString(),
    note: "Hash kata sandi tidak disertakan. File (logo, foto cek shift, artefak laporan) hanya dicantumkan metadata-nya.",
    counts: Object.fromEntries(Object.entries(tables).map(([name, rows]) => [name, rows.length])),
    tables,
  };
}
