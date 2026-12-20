-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "PurchaseOrderStatus" ADD VALUE 'OVER_RECEIVED';
ALTER TYPE "PurchaseOrderStatus" ADD VALUE 'SHORT_CLOSED';

-- DropIndex
DROP INDEX "purchases_idempotency_key_key";

-- DropIndex
DROP INDEX "sales_idempotency_key_key";

-- AlterTable
ALTER TABLE "products" ADD COLUMN     "dosage_form" VARCHAR(40) NOT NULL DEFAULT 'Tablet',
ADD COLUMN     "hsn_code" VARCHAR(20),
ADD COLUMN     "strength" VARCHAR(80) NOT NULL DEFAULT '';

-- AlterTable
ALTER TABLE "sales" ADD COLUMN     "doctor_id" UUID,
ADD COLUMN     "round_off" DECIMAL(12,2) NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "shortbook_entries" ADD COLUMN     "cancelled_at" TIMESTAMPTZ(6),
ADD COLUMN     "cancelled_by_user_id" UUID,
ADD COLUMN     "notified_at" TIMESTAMPTZ(6),
ADD COLUMN     "notified_by_user_id" UUID,
ADD COLUMN     "procured_at" TIMESTAMPTZ(6),
ADD COLUMN     "procured_transfer_id" UUID,
ALTER COLUMN "customer_name" DROP NOT NULL,
ALTER COLUMN "customer_mobile" DROP NOT NULL;

-- AlterTable
ALTER TABLE "store_batch_inventory" ADD COLUMN     "is_local_quarantined" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "local_quarantine_note" TEXT,
ADD COLUMN     "local_quarantined_at" TIMESTAMPTZ(6),
ADD COLUMN     "local_quarantined_by_user_id" UUID;

-- AlterTable
ALTER TABLE "stores" ADD COLUMN     "next_bill_seq" INTEGER NOT NULL DEFAULT 1;

-- CreateTable
CREATE TABLE "doctors" (
    "id" UUID NOT NULL,
    "store_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "reg_no" VARCHAR(60),
    "phone" VARCHAR(20),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "doctors_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "doctors_store_id_name_key" ON "doctors"("store_id", "name");

-- CreateIndex
CREATE UNIQUE INDEX "purchases_store_id_idempotency_key_key" ON "purchases"("store_id", "idempotency_key");

-- CreateIndex
CREATE UNIQUE INDEX "sales_store_id_idempotency_key_key" ON "sales"("store_id", "idempotency_key");

-- AddForeignKey
ALTER TABLE "doctors" ADD CONSTRAINT "doctors_store_id_fkey" FOREIGN KEY ("store_id") REFERENCES "stores"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "store_batch_inventory" ADD CONSTRAINT "store_batch_inventory_local_quarantined_by_user_id_fkey" FOREIGN KEY ("local_quarantined_by_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sales" ADD CONSTRAINT "sales_doctor_id_fkey" FOREIGN KEY ("doctor_id") REFERENCES "doctors"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "shortbook_entries" ADD CONSTRAINT "shortbook_entries_procured_transfer_id_fkey" FOREIGN KEY ("procured_transfer_id") REFERENCES "stock_transfers"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "shortbook_entries" ADD CONSTRAINT "shortbook_entries_notified_by_user_id_fkey" FOREIGN KEY ("notified_by_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "shortbook_entries" ADD CONSTRAINT "shortbook_entries_cancelled_by_user_id_fkey" FOREIGN KEY ("cancelled_by_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Enforce all domain CHECK constraints inside migration (works on fresh deploy without seed.ts)
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_products_units_per_pack') THEN
    ALTER TABLE products ADD CONSTRAINT chk_products_units_per_pack CHECK (units_per_pack > 0);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_inv_qty_available_nonneg') THEN
    ALTER TABLE store_batch_inventory ADD CONSTRAINT chk_inv_qty_available_nonneg CHECK (qty_available >= 0);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_transfers_distinct_stores') THEN
    ALTER TABLE stock_transfers ADD CONSTRAINT chk_transfers_distinct_stores CHECK (from_store_id <> to_store_id);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_po_items_ordered_pos') THEN
    ALTER TABLE purchase_order_items ADD CONSTRAINT chk_po_items_ordered_pos CHECK (ordered_units > 0);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_sale_items_qty_pos') THEN
    ALTER TABLE sale_items ADD CONSTRAINT chk_sale_items_qty_pos CHECK (qty_units > 0);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_purchases_paid_bounds') THEN
    ALTER TABLE purchases ADD CONSTRAINT chk_purchases_paid_bounds CHECK (paid_amount >= 0 AND paid_amount <= net_payable);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_sale_items_discount_bounds') THEN
    ALTER TABLE sale_items ADD CONSTRAINT chk_sale_items_discount_bounds CHECK (discount_percent >= 0 AND discount_percent <= 100);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_sale_payments_amount_pos') THEN
    ALTER TABLE sale_payments ADD CONSTRAINT chk_sale_payments_amount_pos CHECK (amount > 0);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_transfer_items_qty_bounds') THEN
    ALTER TABLE stock_transfer_items ADD CONSTRAINT chk_transfer_items_qty_bounds CHECK (
      qty_dispatched_units >= 0
      AND qty_received_units >= 0
      AND qty_discrepancy_units >= 0
      AND (qty_dispatched_units = 0 OR qty_received_units + qty_discrepancy_units <= qty_dispatched_units)
    );
  END IF;
END $$;

