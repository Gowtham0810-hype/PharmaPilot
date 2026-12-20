/**
 * Deterministic pharmacy math & FEFO allocation engine.
 * All stock quantities are integer base units (e.g., tablets, bottles).
 * All currency calculations round cleanly to 2 decimal places (4 for unit cost).
 */

export function round2(value: number): number {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

export function round4(value: number): number {
  return Math.round((value + Number.EPSILON) * 10000) / 10000;
}

export function splitGstCgstSgst(gstAmount: number): { cgst: number; sgst: number } {
  const gstPaise = Math.round(gstAmount * 100);
  const cgstPaise = Math.round(gstPaise / 2);
  const sgstPaise = gstPaise - cgstPaise;
  return { cgst: cgstPaise / 100, sgst: sgstPaise / 100 };
}

export function getIstDateKey(date: Date = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(date);
}

export function getIstDayStartUtc(date: Date = new Date()): Date {
  return new Date(`${getIstDateKey(date)}T00:00:00.000+05:30`);
}

export function getIstChartLabel(dateKeyYmd: string): string {
  return new Date(`${dateKeyYmd}T12:00:00.000+05:30`).toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    timeZone: 'Asia/Kolkata',
  });
}

export function formatIstDateTime(iso: string | Date): string {
  return (
    new Date(iso).toLocaleString('en-IN', {
      timeZone: 'Asia/Kolkata',
      day: '2-digit',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hour12: true,
    }) + ' IST'
  );
}

export function packsToUnits(packs: number, unitsPerPack: number): number {
  if (!Number.isInteger(packs) || packs < 0) {
    throw new Error('Packs must be a non-negative integer');
  }
  if (!Number.isInteger(unitsPerPack) || unitsPerPack <= 0) {
    throw new Error('Units per pack must be a positive integer');
  }
  return packs * unitsPerPack;
}

export function formatUnitsAsPackAndLoose(
  totalUnits: number,
  unitsPerPack: number | null | undefined,
  baseUnitName = 'Tablet'
): string {
  const unitLabel = baseUnitName || 'Unit';
  if (!unitsPerPack || unitsPerPack <= 1) {
    return `${totalUnits} ${unitLabel}${totalUnits === 1 ? '' : 's'}`;
  }
  const packWord = /tablet|capsule/i.test(unitLabel) ? 'Strip' : 'Pack';
  const packs = Math.floor(totalUnits / unitsPerPack);
  const loose = totalUnits % unitsPerPack;
  if (packs > 0 && loose > 0) {
    return `${packs} ${packWord}${packs === 1 ? '' : 's'} + ${loose} ${unitLabel}(s)`;
  }
  if (packs > 0) {
    return `${packs} ${packWord}${packs === 1 ? '' : 's'} (${totalUnits} ${unitLabel}${totalUnits === 1 ? '' : 's'})`;
  }
  return `${loose} ${unitLabel}(s)`;
}

export interface PurchaseLineInput {
  qtyPacks: number;
  freePacks: number;
  unitsPerPack: number;
  ptrPerPack: number;
  mrpPerPack: number;
  discountPercent: number;
  schemeAmount: number;
  gstPercent: number;
}

export interface PurchaseLineCalculated {
  billedUnits: number;
  freeUnits: number;
  unitsReceived: number;
  grossAmount: number;
  discountAmount: number;
  lineBase: number;
  lineGst: number;
  lineTotal: number;
  costPerUnit: number;
  marginPercentOnMrp: number;
}

/**
 * Computes eVitalRx-style purchase line totals.
 * Purchase PTR is GST-exclusive:
 *   gross = qtyPacks * ptrPerPack
 *   discount = gross * (discountPercent / 100) + schemeAmount
 *   base = max(0, gross - discount)
 *   gst = base * (gstPercent / 100)
 *   total = base + gst
 * Effective unit cost spreads base cost (or net cost) across billed + free units.
 */
export function calculatePurchaseLine(input: PurchaseLineInput): PurchaseLineCalculated {
  const {
    qtyPacks,
    freePacks,
    unitsPerPack,
    ptrPerPack,
    mrpPerPack,
    discountPercent,
    schemeAmount,
    gstPercent,
  } = input;

  if (qtyPacks <= 0) throw new Error('Purchased packs must be greater than 0');
  if (freePacks < 0) throw new Error('Free packs cannot be negative');
  if (unitsPerPack <= 0) throw new Error('Units per pack must be greater than 0');
  if (ptrPerPack < 0 || mrpPerPack < 0) throw new Error('PTR and MRP cannot be negative');

  const billedUnits = qtyPacks * unitsPerPack;
  const freeUnits = freePacks * unitsPerPack;
  const unitsReceived = billedUnits + freeUnits;

  const grossAmount = round2(qtyPacks * ptrPerPack);
  const pctDiscount = round2(grossAmount * (discountPercent / 100));
  const totalDiscount = round2(pctDiscount + schemeAmount);
  const lineBase = round2(Math.max(0, grossAmount - totalDiscount));
  const lineGst = round2(lineBase * (gstPercent / 100));
  const lineTotal = round2(lineBase + lineGst);

  const costPerUnit = round4(lineBase / unitsReceived);
  const mrpPerUnit = mrpPerPack / unitsPerPack;
  const mrpExclGstPerUnit = mrpPerUnit / (1 + gstPercent / 100);
  const marginPercentOnMrp =
    mrpExclGstPerUnit > 0 ? round2(((mrpExclGstPerUnit - costPerUnit) / mrpExclGstPerUnit) * 100) : 0;

  return {
    billedUnits,
    freeUnits,
    unitsReceived,
    grossAmount,
    discountAmount: totalDiscount,
    lineBase,
    lineGst,
    lineTotal,
    costPerUnit,
    marginPercentOnMrp,
  };
}

export interface SaleLineInput {
  qtyUnits: number;
  unitsPerPack: number;
  mrpPerPack: number;
  discountPercent: number;
  gstPercent: number;
}

export interface SaleLineCalculated {
  mrpPerUnit: number;
  grossTotal: number;
  discountAmount: number;
  lineTotal: number;
  taxableAmount: number;
  gstAmount: number;
}

/**
 * Indian pharmacy retail billing: MRP is GST-inclusive.
 * Computed in integer paise with one rounding step per line:
 * Discount applies to MRP total; taxable value and GST are back-calculated from net line total.
 */
export function calculateSaleLine(input: SaleLineInput): SaleLineCalculated {
  const { qtyUnits, unitsPerPack, mrpPerPack, discountPercent, gstPercent } = input;
  if (!Number.isInteger(qtyUnits) || qtyUnits <= 0) {
    throw new Error('Sale quantity must be a positive integer in base units');
  }
  if (unitsPerPack <= 0) throw new Error('Units per pack must be positive');
  if (discountPercent < 0 || discountPercent > 100) {
    throw new Error('Discount percent must be between 0 and 100');
  }

  const mrpPerUnit = round4(mrpPerPack / unitsPerPack);
  const grossPaise = Math.round((qtyUnits * mrpPerPack * 100) / unitsPerPack);
  const discountPaise = Math.round((grossPaise * discountPercent) / 100);
  const lineTotalPaise = grossPaise - discountPaise;
  const taxablePaise = Math.round(lineTotalPaise / (1 + gstPercent / 100));
  const gstPaise = lineTotalPaise - taxablePaise;

  return {
    mrpPerUnit,
    grossTotal: grossPaise / 100,
    discountAmount: discountPaise / 100,
    lineTotal: lineTotalPaise / 100,
    taxableAmount: taxablePaise / 100,
    gstAmount: gstPaise / 100,
  };
}

export function calculateInvoiceRoundOff(rawTotal: number): {
  rawTotal: number;
  roundOff: number;
  netPayable: number;
} {
  const rawPaise = Math.round(rawTotal * 100);
  const roundedRupees = Math.round(rawPaise / 100);
  const roundOffPaise = roundedRupees * 100 - rawPaise;
  return {
    rawTotal: rawPaise / 100,
    roundOff: roundOffPaise / 100,
    netPayable: roundedRupees,
  };
}

export interface AllocatableBatch {
  batchId: string;
  batchNumber: string;
  expiryDate: Date;
  status: 'ACTIVE' | 'RECALLED';
  isLocalQuarantined?: boolean;
  qtyAvailable: number;
  mrpPerPack: number;
  costPerUnit: number;
}

export interface BatchAllocation {
  batchId: string;
  batchNumber: string;
  expiryDate: Date;
  qtyUnits: number;
  mrpPerPack: number;
  costPerUnit: number;
}

export function isBatchExpired(expiryDate: Date, referenceDate: Date = new Date()): boolean {
  const expYmd = expiryDate.toISOString().slice(0, 10);
  const refIstYmd = getIstDateKey(referenceDate);
  return expYmd < refIstYmd;
}

/**
 * Shared validator for all GRN / purchase entry paths (manual, PO-linked, CSV import).
 * Rejects past-expiry batches and invalid quantities/prices.
 */
export function validateIncomingBatch(
  input: { batchNumber: string; expiryDate: Date; qtyPacks: number; ptrPerPack: number; mrpPerPack: number },
  referenceDate: Date = new Date()
): void {
  if (!input.batchNumber.trim()) {
    throw new Error('Batch number is mandatory on every purchase line');
  }
  if (Number.isNaN(input.expiryDate.getTime())) {
    throw new Error(`Invalid expiry date for batch ${input.batchNumber}`);
  }
  if (isBatchExpired(input.expiryDate, referenceDate)) {
    throw new Error(
      `Cannot receive expired batch ${input.batchNumber} (expiry: ${input.expiryDate.toISOString().slice(0, 10)})`
    );
  }
  if (!Number.isInteger(input.qtyPacks) || input.qtyPacks <= 0) {
    throw new Error(`Batch ${input.batchNumber}: qtyPacks must be a positive integer`);
  }
  if (input.mrpPerPack < 0 || input.ptrPerPack < 0) {
    throw new Error(`Batch ${input.batchNumber}: PTR and MRP cannot be negative`);
  }
}

/**
 * FEFO allocator with optional manual batch override.
 * Hard-blocks any EXPIRED, RECALLED, or locally QUARANTINED batch.
 */
export function allocateFefoBatches(
  batches: AllocatableBatch[],
  requestedUnits: number,
  options?: { manualBatchId?: string; referenceDate?: Date }
): BatchAllocation[] {
  if (!Number.isInteger(requestedUnits) || requestedUnits <= 0) {
    throw new Error('Requested units must be a positive integer');
  }

  const refDate = options?.referenceDate ?? new Date();

  if (options?.manualBatchId) {
    const manual = batches.find((b) => b.batchId === options.manualBatchId);
    if (!manual) {
      throw new Error('Selected batch does not exist in this store');
    }
    if (manual.status === 'RECALLED') {
      throw new Error(`Batch ${manual.batchNumber} has been RECALLED and cannot be dispensed`);
    }
    if (manual.isLocalQuarantined) {
      throw new Error(`Batch ${manual.batchNumber} is QUARANTINED at this store and cannot be dispensed`);
    }
    if (isBatchExpired(manual.expiryDate, refDate)) {
      throw new Error(`Batch ${manual.batchNumber} is EXPIRED and cannot be dispensed`);
    }
    if (manual.qtyAvailable < requestedUnits) {
      throw new Error(
        `Insufficient stock in manually selected batch ${manual.batchNumber} (available: ${manual.qtyAvailable}, requested: ${requestedUnits})`
      );
    }
    return [
      {
        batchId: manual.batchId,
        batchNumber: manual.batchNumber,
        expiryDate: manual.expiryDate,
        qtyUnits: requestedUnits,
        mrpPerPack: manual.mrpPerPack,
        costPerUnit: manual.costPerUnit,
      },
    ];
  }

  const eligible = batches
    .filter(
      (b) =>
        b.status === 'ACTIVE' &&
        !b.isLocalQuarantined &&
        !isBatchExpired(b.expiryDate, refDate) &&
        b.qtyAvailable > 0
    )
    .sort((a, b) => a.expiryDate.getTime() - b.expiryDate.getTime());

  const totalAvailable = eligible.reduce((sum, b) => sum + b.qtyAvailable, 0);
  if (totalAvailable < requestedUnits) {
    throw new Error(`Insufficient non-expired active stock (available: ${totalAvailable}, requested: ${requestedUnits})`);
  }

  const allocations: BatchAllocation[] = [];
  let remaining = requestedUnits;

  for (const batch of eligible) {
    if (remaining <= 0) break;
    const take = Math.min(batch.qtyAvailable, remaining);
    allocations.push({
      batchId: batch.batchId,
      batchNumber: batch.batchNumber,
      expiryDate: batch.expiryDate,
      qtyUnits: take,
      mrpPerPack: batch.mrpPerPack,
      costPerUnit: batch.costPerUnit,
    });
    remaining -= take;
  }

  return allocations;
}

export interface AlternateProductCandidate {
  id: string;
  genericComposition?: string | null;
  strength?: string | null;
  dosageForm?: string | null;
}

function normalizeSaltComposition(value: string | null | undefined): string {
  const parts = (value || '')
    .split(/[+/,]/)
    .map((part) => part.trim().toLowerCase().replace(/\s+/g, ' '))
    .filter(Boolean)
    .sort();
  return parts.join(' + ');
}

function normalizeStrengthSpec(value: string | null | undefined): string {
  const parts = (value || '')
    .split(/[+/,]/)
    .map((part) =>
      part
        .trim()
        .toLowerCase()
        .replace(/(\d)\s+([a-z%]+)/g, '$1$2')
        .replace(/\s+/g, ' ')
    )
    .filter(Boolean)
    .sort();
  return parts.join(' + ');
}

function normalizeDosageForm(value: string | null | undefined): string {
  return (value || '').trim().toLowerCase().replace(/\s+/g, ' ');
}

/**
 * Strict same-store alternate matching:
 * Matches ONLY when salt (component-order-insensitive), strength (unit-spacing/separator normalized),
 * and dosageForm all match identically and non-empty. Never matches null/empty == null/empty.
 */
export function isStrictAlternateMatch(
  target: AlternateProductCandidate,
  candidate: AlternateProductCandidate
): boolean {
  if (!target.id || !candidate.id || target.id === candidate.id) return false;
  const tSalt = normalizeSaltComposition(target.genericComposition);
  const cSalt = normalizeSaltComposition(candidate.genericComposition);
  const tStrength = normalizeStrengthSpec(target.strength);
  const cStrength = normalizeStrengthSpec(candidate.strength);
  const tForm = normalizeDosageForm(target.dosageForm);
  const cForm = normalizeDosageForm(candidate.dosageForm);

  if (!tSalt || !cSalt || !tStrength || !cStrength || !tForm || !cForm) return false;
  return tSalt === cSalt && tStrength === cStrength && tForm === cForm;
}

/**
 * Filters strict alternate candidates that have sellable (non-expired, ACTIVE, non-quarantined, qty > 0)
 * stock batches in the local store.
 */
export function findStrictAlternates<
  T extends { product: AlternateProductCandidate; batches: AllocatableBatch[] }
>(target: AlternateProductCandidate, candidates: T[], referenceDate: Date = new Date()): T[] {
  return candidates.filter((group) => {
    if (!isStrictAlternateMatch(target, group.product)) return false;
    return group.batches.some(
      (b) =>
        b.status === 'ACTIVE' &&
        !b.isLocalQuarantined &&
        !isBatchExpired(b.expiryDate, referenceDate) &&
        b.qtyAvailable > 0
    );
  });
}
