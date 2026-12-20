import { describe, it, expect } from 'vitest';
import {
  allocateFefoBatches,
  calculateInvoiceRoundOff,
  calculatePurchaseLine,
  calculateSaleLine,
  findStrictAlternates,
  formatUnitsAsPackAndLoose,
  getIstDateKey,
  isBatchExpired,
  isStrictAlternateMatch,
  packsToUnits,
  splitGstCgstSgst,
  validateIncomingBatch,
  type AllocatableBatch,
} from '../src/lib/pharmacy-math';

describe('Pharmacy Pack-to-Unit & Accounting Invariants', () => {
  it('converts packs to base integer units accurately', () => {
    expect(packsToUnits(4, 15)).toBe(60);
    expect(() => packsToUnits(-1, 10)).toThrow();
    expect(() => packsToUnits(2, 0)).toThrow();
  });

  it('computes purchase line totals, free-pack effective unit cost, and margin', () => {
    const res = calculatePurchaseLine({
      qtyPacks: 10,
      freePacks: 2,
      unitsPerPack: 10,
      ptrPerPack: 100,
      mrpPerPack: 150,
      discountPercent: 10,
      schemeAmount: 0,
      gstPercent: 12,
    });

    expect(res.billedUnits).toBe(100);
    expect(res.freeUnits).toBe(20);
    expect(res.unitsReceived).toBe(120);
    expect(res.grossAmount).toBe(1000);
    expect(res.discountAmount).toBe(100);
    expect(res.lineBase).toBe(900);
    expect(res.lineGst).toBe(108);
    expect(res.lineTotal).toBe(1008);
    expect(res.costPerUnit).toBe(7.5); // 900 / 120 units
  });

  it('back-calculates GST cleanly on GST-inclusive retail MRP sales (12% and 5% GST slabs)', () => {
    // 1 strip of 10 tablets @ MRP 112/pack, 12% GST => Rs 100 taxable + Rs 12 GST
    const res12 = calculateSaleLine({
      qtyUnits: 10,
      unitsPerPack: 10,
      mrpPerPack: 112,
      discountPercent: 0,
      gstPercent: 12,
    });

    expect(res12.lineTotal).toBe(112);
    expect(res12.taxableAmount).toBe(100);
    expect(res12.gstAmount).toBe(12);

    // 1 strip of 15 tablets @ MRP 105/pack, 5% GST (GST 2.0 general formulation slab) => Rs 100 taxable + Rs 5 GST
    const res5 = calculateSaleLine({
      qtyUnits: 15,
      unitsPerPack: 15,
      mrpPerPack: 105,
      discountPercent: 0,
      gstPercent: 5,
    });

    expect(res5.lineTotal).toBe(105);
    expect(res5.taxableAmount).toBe(100);
    expect(res5.gstAmount).toBe(5);

    // Dolo 650 MRP Rs 33.00 @ 5% GST -> taxable Rs 31.43 + GST Rs 1.57 (CGST 0.79 + SGST 0.78)
    const dolo5 = calculateSaleLine({
      qtyUnits: 15,
      unitsPerPack: 15,
      mrpPerPack: 33,
      discountPercent: 0,
      gstPercent: 5,
    });
    expect(dolo5.lineTotal).toBe(33);
    expect(dolo5.taxableAmount).toBe(31.43);
    expect(dolo5.gstAmount).toBe(1.57);
    expect(splitGstCgstSgst(dolo5.gstAmount)).toEqual({ cgst: 0.79, sgst: 0.78 });

    // Discounted MRP Rs 21.00 - 10% = Rs 18.90 -> nearest-rupee round-off = +0.10 => Rs 19.00
    const discLine = calculateSaleLine({
      qtyUnits: 10,
      unitsPerPack: 10,
      mrpPerPack: 21,
      discountPercent: 10,
      gstPercent: 5,
    });
    expect(discLine.lineTotal).toBe(18.9);
    expect(calculateInvoiceRoundOff(discLine.lineTotal)).toEqual({
      rawTotal: 18.9,
      roundOff: 0.1,
      netPayable: 19,
    });
  });

  it('formats unit and strip breakdowns cleanly with remainder and null/zero guards', () => {
    expect(formatUnitsAsPackAndLoose(65, 15, 'Tablet')).toBe('4 Strips + 5 Tablet(s)');
    expect(formatUnitsAsPackAndLoose(60, 15, 'Tablet')).toBe('4 Strips (60 Tablets)');
    expect(formatUnitsAsPackAndLoose(12, 1, 'Bottle')).toBe('12 Bottles');
    expect(formatUnitsAsPackAndLoose(10, null, 'Tablet')).toBe('10 Tablets');
    expect(formatUnitsAsPackAndLoose(10, 0, 'Tablet')).toBe('10 Tablets');
  });
});

describe('FEFO Allocation, Manual Override & Safety Guardrails', () => {
  const refDate = new Date('2026-12-18T00:00:00Z');

  const sampleBatches: AllocatableBatch[] = [
    {
      batchId: 'b-expired',
      batchNumber: 'EXP-01',
      expiryDate: new Date('2026-11-30T00:00:00Z'),
      status: 'ACTIVE',
      qtyAvailable: 50,
      mrpPerPack: 100,
      costPerUnit: 7,
    },
    {
      batchId: 'b-recalled',
      batchNumber: 'REC-01',
      expiryDate: new Date('2027-01-15T00:00:00Z'),
      status: 'RECALLED',
      qtyAvailable: 50,
      mrpPerPack: 100,
      costPerUnit: 7,
    },
    {
      batchId: 'b-late',
      batchNumber: 'LATE-02',
      expiryDate: new Date('2028-05-01T00:00:00Z'),
      status: 'ACTIVE',
      qtyAvailable: 40,
      mrpPerPack: 100,
      costPerUnit: 7,
    },
    {
      batchId: 'b-early',
      batchNumber: 'EARLY-01',
      expiryDate: new Date('2027-03-01T00:00:00Z'),
      status: 'ACTIVE',
      qtyAvailable: 15,
      mrpPerPack: 100,
      costPerUnit: 7,
    },
  ];

  it('skips EXPIRED and RECALLED batches and splits across valid FEFO batches', () => {
    const alloc = allocateFefoBatches(sampleBatches, 25, { referenceDate: refDate });
    expect(alloc).toHaveLength(2);
    expect(alloc[0].batchId).toBe('b-early');
    expect(alloc[0].qtyUnits).toBe(15);
    expect(alloc[1].batchId).toBe('b-late');
    expect(alloc[1].qtyUnits).toBe(10);
  });

  it('allows valid manual batch override', () => {
    const alloc = allocateFefoBatches(sampleBatches, 10, {
      manualBatchId: 'b-late',
      referenceDate: refDate,
    });
    expect(alloc).toHaveLength(1);
    expect(alloc[0].batchId).toBe('b-late');
    expect(alloc[0].qtyUnits).toBe(10);
  });

  it('hard-blocks manual override on RECALLED or EXPIRED batch', () => {
    expect(() =>
      allocateFefoBatches(sampleBatches, 5, { manualBatchId: 'b-recalled', referenceDate: refDate })
    ).toThrow(/RECALLED/);

    expect(() =>
      allocateFefoBatches(sampleBatches, 5, { manualBatchId: 'b-expired', referenceDate: refDate })
    ).toThrow(/EXPIRED/);
  });

  it('hard-blocks locally quarantined batches from FEFO and manual allocation', () => {
    const withHold: AllocatableBatch[] = [
      {
        batchId: 'b-local-hold',
        batchNumber: 'HOLD-01',
        expiryDate: new Date('2027-01-10T00:00:00Z'),
        status: 'ACTIVE',
        isLocalQuarantined: true,
        qtyAvailable: 100,
        mrpPerPack: 100,
        costPerUnit: 7,
      },
      ...sampleBatches,
    ];

    const alloc = allocateFefoBatches(withHold, 10, { referenceDate: refDate });
    expect(alloc).toHaveLength(1);
    expect(alloc[0].batchId).toBe('b-early');

    expect(() =>
      allocateFefoBatches(withHold, 5, { manualBatchId: 'b-local-hold', referenceDate: refDate })
    ).toThrow(/QUARANTINED/);
  });

  it('validates incoming purchase batches and rejects past-expiry lines', () => {
    expect(() =>
      validateIncomingBatch(
        {
          batchNumber: 'PAST-01',
          expiryDate: new Date('2026-12-01T00:00:00Z'),
          qtyPacks: 5,
          ptrPerPack: 50,
          mrpPerPack: 100,
        },
        refDate
      )
    ).toThrow(/expired/i);

    expect(() =>
      validateIncomingBatch(
        {
          batchNumber: 'GOOD-01',
          expiryDate: new Date('2027-06-01T00:00:00Z'),
          qtyPacks: 5,
          ptrPerPack: 50,
          mrpPerPack: 100,
        },
        refDate
      )
    ).not.toThrow();
  });

  it('matches alternate medicines strictly by salt, strength, and dosage form', () => {
    const augmentin625 = {
      id: 'aug-625',
      genericComposition: 'Amoxicillin + Clavulanic Acid',
      strength: '500mg + 125mg',
      dosageForm: 'Tablet',
    };
    const moxikind625 = {
      id: 'moxi-625',
      genericComposition: '  amoxicillin + clavulanic acid ',
      strength: '500mg + 125mg',
      dosageForm: 'tablet',
    };
    const reversedOrderFormatted = {
      id: 'rev-625',
      genericComposition: 'Clavulanic Acid + Amoxicillin',
      strength: '500 mg / 125 mg',
      dosageForm: 'Tablet',
    };
    const augmentin375 = {
      id: 'aug-375',
      genericComposition: 'Amoxicillin + Clavulanic Acid',
      strength: '250mg + 125mg',
      dosageForm: 'Tablet',
    };
    const augmentinSyrup = {
      id: 'aug-syrup',
      genericComposition: 'Amoxicillin + Clavulanic Acid',
      strength: '500mg + 125mg',
      dosageForm: 'Syrup',
    };
    const emptySaltA = { id: 'e1', genericComposition: '', strength: '500mg', dosageForm: 'Tablet' };
    const emptySaltB = { id: 'e2', genericComposition: '', strength: '500mg', dosageForm: 'Tablet' };
    const nullStrengthA = { id: 'n1', genericComposition: 'Paracetamol', strength: null, dosageForm: 'Tablet' };
    const nullStrengthB = { id: 'n2', genericComposition: 'Paracetamol', strength: null, dosageForm: 'Tablet' };
    const emptyFormA = { id: 'f1', genericComposition: 'Paracetamol', strength: '500mg', dosageForm: '' };
    const emptyFormB = { id: 'f2', genericComposition: 'Paracetamol', strength: '500mg', dosageForm: '' };

    expect(isStrictAlternateMatch(augmentin625, moxikind625)).toBe(true);
    expect(isStrictAlternateMatch(augmentin625, reversedOrderFormatted)).toBe(true);
    expect(isStrictAlternateMatch(augmentin625, augmentin625)).toBe(false);
    expect(isStrictAlternateMatch(augmentin625, augmentin375)).toBe(false);
    expect(isStrictAlternateMatch(augmentin625, augmentinSyrup)).toBe(false);
    // Null / empty values must NEVER equal null / empty
    expect(isStrictAlternateMatch(emptySaltA, emptySaltB)).toBe(false);
    expect(isStrictAlternateMatch(nullStrengthA, nullStrengthB)).toBe(false);
    expect(isStrictAlternateMatch(emptyFormA, emptyFormB)).toBe(false);
  });

  it('excludes self and expired, recalled, or quarantined batches from strict alternates', () => {
    const augTarget = {
      id: 'aug-625',
      genericComposition: 'Amoxicillin + Clavulanic Acid',
      strength: '500mg + 125mg',
      dosageForm: 'Tablet',
    };
    const candidates = [
      {
        product: augTarget, // self must be excluded even if batches exist
        batches: [
          {
            batchId: 'b-self',
            batchNumber: 'SELF',
            expiryDate: new Date('2028-01-01T00:00:00Z'),
            status: 'ACTIVE' as const,
            qtyAvailable: 20,
            mrpPerPack: 200,
            costPerUnit: 14,
          },
        ],
      },
      {
        product: {
          id: 'alt-expired-recalled-held',
          genericComposition: 'Clavulanic Acid + Amoxicillin',
          strength: '500 mg / 125 mg',
          dosageForm: 'Tablet',
        },
        batches: [
          {
            batchId: 'b-exp',
            batchNumber: 'EXP',
            expiryDate: new Date('2026-01-01T00:00:00Z'),
            status: 'ACTIVE' as const,
            qtyAvailable: 30,
            mrpPerPack: 180,
            costPerUnit: 12,
          },
          {
            batchId: 'b-rec',
            batchNumber: 'REC',
            expiryDate: new Date('2028-01-01T00:00:00Z'),
            status: 'RECALLED' as const,
            qtyAvailable: 30,
            mrpPerPack: 180,
            costPerUnit: 12,
          },
          {
            batchId: 'b-hold',
            batchNumber: 'HOLD',
            expiryDate: new Date('2028-01-01T00:00:00Z'),
            status: 'ACTIVE' as const,
            isLocalQuarantined: true,
            qtyAvailable: 30,
            mrpPerPack: 180,
            costPerUnit: 12,
          },
        ],
      },
      {
        product: {
          id: 'alt-sellable',
          genericComposition: 'Clavulanic Acid + Amoxicillin',
          strength: '500 mg / 125 mg',
          dosageForm: 'Tablet',
        },
        batches: [
          {
            batchId: 'b-good',
            batchNumber: 'GOOD',
            expiryDate: new Date('2028-01-01T00:00:00Z'),
            status: 'ACTIVE' as const,
            isLocalQuarantined: false,
            qtyAvailable: 25,
            mrpPerPack: 182,
            costPerUnit: 12.6,
          },
        ],
      },
    ];

    const results = findStrictAlternates(augTarget, candidates, refDate);
    expect(results).toHaveLength(1);
    expect(results[0].product.id).toBe('alt-sellable');
  });

  it('evaluates batch expiry strictly using Asia/Kolkata (IST) calendar date', () => {
    // 2026-12-20T20:00:00Z is already 2026-12-21T01:30:00+05:30 in IST
    const afterMidnightIst = new Date('2026-12-20T20:00:00Z');
    expect(getIstDateKey(afterMidnightIst)).toBe('2026-12-21');
    expect(isBatchExpired(new Date('2026-12-20T00:00:00Z'), afterMidnightIst)).toBe(true);
    expect(isBatchExpired(new Date('2026-12-21T00:00:00Z'), afterMidnightIst)).toBe(false);
  });
});
