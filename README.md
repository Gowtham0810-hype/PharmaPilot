# PharmaPilot — Multi-Store Pharmacy Operations ERP

**PharmaPilot** is a full-stack multi-location pharmacy inventory, procurement, counter billing, inter-store transfer, and batch-traceability ERP built with **Next.js 16 (App Router + TypeScript)**, **Prisma 6**, and **PostgreSQL 16**.

It runs **1 Central Warehouse (`WH-01`)** and **2 Retail Pharmacy Stores (`STR-A`, `STR-B`)** from one shared relational database with strict store-level isolation, row-locked FEFO stock deductions, and live ledger/payable self-reconciliation.

---

## Key Capabilities

- **Multi-Location Isolation & RBAC**
  - Roles: `CENTRAL_ADMIN`, `STORE_MANAGER` (Retail Store or Warehouse), and `CASHIER`.
  - Session tokens re-verify `users.is_active`, `role`, and `store_id` against PostgreSQL on every request.
  - Non-admin queries and `SELECT ... FOR UPDATE` row locks are strictly scoped to the user's session store (`WH-01` is blocked from Counter POS, Customers, Doctors, and Shortbook; Cashiers are restricted to shift metrics and a `10%` max discount).
- **Global Masters (`CENTRAL_ADMIN` Only)**
  - Single global product catalog (brand, salt/generic composition, strength, dosage form, schedule type, HSN, GST%, pack size, reference MRP/PTR) with CSV bulk import + preview modal.
  - Central distributor/supplier master.
- **Procurement & Supplier Payables**
  - Purchase Orders (`PENDING`, `PARTIALLY_RECEIVED`, `COMPLETED`, `OVER_RECEIVED`, `SHORT_CLOSED`, `CANCELLED`) tracking ordered vs. received gaps.
  - Goods Receipt Notes (GRNs) via manual entry, PO linking, or CSV upload—supporting `10+1` free-pack schemes, batch expiry validation (past expiry rejected), and store-scoped idempotency.
  - Supplier payment settlement (`CASH` and `UPI` with optional UTR/reference) with live payment trail per GRN.
- **Counter POS Billing (Retail Stores Only)**
  - Automatic **FEFO** (First-Expiry-First-Out) batch allocation with optional manual batch override; hard-blocks expired, recalled, and locally held batches on the server.
  - Strip-to-unit conversion (`store_batch_inventory` stored in integer base units) and exact integer-paise GST calculation (`CGST + SGST` + nearest-rupee `round_off`).
  - Gapless sequential invoice numbering per store (`INV-STR-A-00001`), printable tax invoices (`DUPLICATE COPY` on reprints), searchable Customer & Doctor directories, and strict same-salt + strength + dosage-form alternate medicine suggestions.
- **Inter-Store Transfers & Warehouse Operations**
  - 7-state workflow (`REQUESTED` → `APPROVED`/`REJECTED` → `IN_TRANSIT` → `RECEIVED`/`PARTIAL_RECEIVED`/`CANCELLED`).
  - Stock leaves the sender at dispatch (`IN_TRANSIT`), supports multi-batch FEFO splits across transfer item rows, and records `TRANSIT_VARIANCE` on short receipts (plus Admin `FORCE_CLOSE_VARIANCE`).
- **Batch Genealogy, Recall & Local Quarantine**
  - End-to-end trace by batch across origin GRN, per-store holdings, inter-store transfers, and counter bills.
  - Store Managers can place/release a **Local Hold**; Central Admin can trigger/release business-wide **Batch** or **Delivery (GRN) Recalls**.
- **Shortbook Alerts & Reconciliation Reports**
  - Retail walk-in demand tracker (`PENDING` → `PROCURED` auto-updated FIFO on GRN/Transfer receipt → `NOTIFIED` / `CANCELLED`).
  - Store-scoped & consolidated **Reports & Audit**: Day-End Shift, GST & Margin, Payable Aging, Stock & Expiry Valuation, and **Ledger Integrity** verifying:
    1. `SUM(stock_ledger.qty_delta) == store_batch_inventory.qty_available` per store-batch.
    2. `SUM(supplier_payments.amount) == purchases.paid_amount` per GRN.

---

## Tech Stack

| Layer | Technology |
| :--- | :--- |
| **Framework** | Next.js `16.5.3` (App Router, Turbopack), React `18.3.1`, TypeScript |
| **Database & ORM** | PostgreSQL `16` (Docker locally), Prisma `6.3.1` + raw `$queryRaw` `FOR UPDATE` locks |
| **Styling & Charts** | Tailwind CSS `3.4.17`, Lucide React, Recharts `2.15.1` |
| **Auth & Validation** | HTTP-only JWT (`jose`), `bcryptjs`, `zod` |
| **CSV & Testing** | `papaparse`, Vitest `5.1.2` |

---

## Local Setup

### 1. Prerequisites
- **Node.js 18+** (tested on Node 24) & `npm`
- **Docker** (for local PostgreSQL 16)

### 2. Environment Variables
Copy `.env.example` to `.env`:

```env
DATABASE_URL="postgresql://pharmapilot:pharmapilot_dev_password@localhost:5432/pharmapilot?schema=public"
JWT_SECRET="replace-with-strong-32-char-random-secret"
NEXT_PUBLIC_APP_NAME="PharmaPilot ERP"
```

### 3. Start Database, Migrate & Seed
```bash
# Start PostgreSQL 16 container
docker compose up -d

# Install dependencies
npm install

# Generate Prisma client and apply migrations (includes all 21 tables & 9 SQL CHECK constraints)
npx prisma generate
npm run db:deploy

# Seed locations, users, suppliers, catalog, batches, and sample transactions
npm run db:seed
```

### 4. Run Development Server & Tests
```bash
# Run unit invariant tests
npm test

# Start dev server (http://localhost:3000)
npm run dev
```

To run a production build locally:
```bash
npm run build
npm start
```

---

## Demo Accounts

All seeded accounts use password **`demo1234`**:

| Persona | Email | Scope |
| :--- | :--- | :--- |
| **Central Admin (CFO)** | `admin@pharmapilot.in` | Consolidated + all locations (`WH-01`, `STR-A`, `STR-B`) |
| **Warehouse Officer** | `warehouse@pharmapilot.in` | `WH-01` (Central Warehouse Hub) |
| **Store Manager — Store A** | `manager.a@pharmapilot.in` | `STR-A` (MG Road Pharmacy) |
| **Cashier — Store A** | `cashier.a@pharmapilot.in` | `STR-A` (Shift POS, Stock lookup, Shortbook) |
| **Store Manager — Store B** | `manager.b@pharmapilot.in` | `STR-B` (Indiranagar Pharmacy) |
| **Cashier — Store B** | `cashier.b@pharmapilot.in` | `STR-B` (Shift POS, Stock lookup, Shortbook) |

---

## Project Scripts

| Command | Description |
| :--- | :--- |
| `npm run dev` | Starts Next.js development server |
| `npm run build` | Runs `prisma generate && next build` |
| `npm start` | Runs `prisma migrate deploy && next start` |
| `npm test` | Runs Vitest math & compliance invariant tests ([tests/pharmacy-invariants.test.ts](tests/pharmacy-invariants.test.ts)) |
| `npm run db:migrate` | Creates/applies development migrations (`prisma migrate dev`) |
| `npm run db:deploy` | Applies committed migrations (`prisma migrate deploy`) |
| `npm run db:seed` | Seeds demo locations, RBAC users, catalog, batches & Check constraints |

---

## Health Check & Deployment

- **Health endpoint:** `GET /api/health` returns `{"status":"ok","database":"connected"}`.
- **Migrations:** [prisma/migrations](prisma/migrations) contains `20261218190403_init` and `20261220201000_sync_and_hardening`, so `npm start` deploys all 21 application tables and 9 PostgreSQL `CHECK` constraints cleanly on Railway or any PostgreSQL 16 host.
- **Post-deploy seed:** Run `npx tsx prisma/seed.ts` once against the production `DATABASE_URL` to populate the demo stores, users, and initial inventory.
