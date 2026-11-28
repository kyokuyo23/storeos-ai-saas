CREATE TABLE "loginThrottle" (
	"key" varchar(200) PRIMARY KEY NOT NULL,
	"failures" integer DEFAULT 0 NOT NULL,
	"windowStartedAt" timestamp (0) with time zone DEFAULT now() NOT NULL,
	"lockedUntil" timestamp (0) with time zone
);

ALTER TABLE "exchangeSettlements" ADD COLUMN "createdByUserId" integer;
ALTER TABLE "exchangeSettlements" ADD COLUMN "createdByName" varchar(120);
ALTER TABLE "exchanges" ADD COLUMN "createdByUserId" integer;
ALTER TABLE "exchanges" ADD COLUMN "createdByName" varchar(120);
ALTER TABLE "partialRefunds" ADD COLUMN "createdByUserId" integer;
ALTER TABLE "partialRefunds" ADD COLUMN "createdByName" varchar(120);
ALTER TABLE "sales" ADD COLUMN "paymentMethod" "payment_method" DEFAULT 'cash' NOT NULL;
ALTER TABLE "sales" ADD COLUMN "cashierUserId" integer;
ALTER TABLE "sales" ADD COLUMN "cashierName" varchar(120);
ALTER TABLE "sales" ADD COLUMN "reversedByUserId" integer;
ALTER TABLE "sales" ADD COLUMN "reversedByName" varchar(120);
ALTER TABLE "shiftChecks" ADD COLUMN "expectedCash" numeric(14, 2) DEFAULT 0 NOT NULL;
ALTER TABLE "shiftChecks" ADD COLUMN "expectedNonCash" numeric(14, 2) DEFAULT 0 NOT NULL;
ALTER TABLE "shiftChecks" ADD COLUMN "cashVariance" numeric(14, 2) DEFAULT 0 NOT NULL;
ALTER TABLE "shiftChecks" ADD COLUMN "nonCashVariance" numeric(14, 2) DEFAULT 0 NOT NULL;
ALTER TABLE "stockMovements" ADD COLUMN "actorName" varchar(120);
ALTER TABLE "exchangeSettlements" ADD CONSTRAINT "exchangeSettlements_createdByUserId_users_id_fk" FOREIGN KEY ("createdByUserId") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;
ALTER TABLE "exchanges" ADD CONSTRAINT "exchanges_createdByUserId_users_id_fk" FOREIGN KEY ("createdByUserId") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;
ALTER TABLE "partialRefunds" ADD CONSTRAINT "partialRefunds_createdByUserId_users_id_fk" FOREIGN KEY ("createdByUserId") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;
ALTER TABLE "sales" ADD CONSTRAINT "sales_cashierUserId_users_id_fk" FOREIGN KEY ("cashierUserId") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;
ALTER TABLE "sales" ADD CONSTRAINT "sales_reversedByUserId_users_id_fk" FOREIGN KEY ("reversedByUserId") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;
CREATE INDEX "sales_completed_idx" ON "sales" USING btree ("completedAt");
CREATE INDEX "sales_cashier_idx" ON "sales" USING btree ("cashierUserId","completedAt");