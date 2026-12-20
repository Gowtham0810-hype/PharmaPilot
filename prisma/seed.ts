import { PrismaClient, UserRole, StoreType } from '@prisma/client';
import bcrypt from 'bcryptjs';

const prisma = new PrismaClient();

async function applyPostgresCheckConstraints() {
  await prisma.$executeRawUnsafe(`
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
  `);
}

async function main() {
  console.log('Applying DB check constraints & seeding PharmaPilot database...');
  await applyPostgresCheckConstraints();

  const passwordHash = await bcrypt.hash('demo1234', 10);

  // 1. Locations: 1 Central Warehouse + 2 Retail Stores
  const warehouse = await prisma.store.upsert({
    where: { code: 'WH-01' },
    update: {},
    create: {
      code: 'WH-01',
      name: 'Central Warehouse Hub',
      type: StoreType.WAREHOUSE,
      address: 'Plot 14, Pharma Logistics Park, Bengaluru',
      phone: '080-4100-1000',
      gstin: '29AABCP1000H1Z1',
      upiId: 'pharmapilot.wh@upi',
    },
  });

  const storeA = await prisma.store.upsert({
    where: { code: 'STR-A' },
    update: {},
    create: {
      code: 'STR-A',
      name: 'Store A - MG Road Pharmacy',
      type: StoreType.RETAIL,
      address: '42 MG Road, Bengaluru',
      phone: '080-4100-2001',
      gstin: '29AABCP1000H1Z2',
      upiId: 'pharmapilot.storea@upi',
    },
  });

  const storeB = await prisma.store.upsert({
    where: { code: 'STR-B' },
    update: {},
    create: {
      code: 'STR-B',
      name: 'Store B - Indiranagar Pharmacy',
      type: StoreType.RETAIL,
      address: '100 Feet Road, Indiranagar, Bengaluru',
      phone: '080-4100-2002',
      gstin: '29AABCP1000H1Z3',
      upiId: 'pharmapilot.storeb@upi',
    },
  });

  // 2. RBAC Users
  const usersToSeed = [
    {
      email: 'admin@pharmapilot.in',
      name: 'Central Admin (CFO)',
      role: UserRole.CENTRAL_ADMIN,
      storeId: null,
    },
    {
      email: 'warehouse@pharmapilot.in',
      name: 'Vikram Shetty (Warehouse Officer)',
      role: UserRole.STORE_MANAGER,
      storeId: warehouse.id,
    },
    {
      email: 'manager.a@pharmapilot.in',
      name: 'Aarav Mehta (Manager - Store A)',
      role: UserRole.STORE_MANAGER,
      storeId: storeA.id,
    },
    {
      email: 'cashier.a@pharmapilot.in',
      name: 'Diya Nair (Cashier - Store A)',
      role: UserRole.CASHIER,
      storeId: storeA.id,
    },
    {
      email: 'manager.b@pharmapilot.in',
      name: 'Rohan Kulkarni (Manager - Store B)',
      role: UserRole.STORE_MANAGER,
      storeId: storeB.id,
    },
    {
      email: 'cashier.b@pharmapilot.in',
      name: 'Sneha Rao (Cashier - Store B)',
      role: UserRole.CASHIER,
      storeId: storeB.id,
    },
  ];

  const userMap: Record<string, string> = {};
  for (const u of usersToSeed) {
    const record = await prisma.user.upsert({
      where: { email: u.email },
      update: { name: u.name, role: u.role, storeId: u.storeId },
      create: {
        email: u.email,
        name: u.name,
        passwordHash,
        role: u.role,
        storeId: u.storeId,
      },
    });
    userMap[u.email] = record.id;
  }

  // 3. Distributors / Suppliers
  const suppliersData = [
    {
      name: 'MedLine Pharma Distributors',
      gstin: '29AAACN1234F1Z5',
      phone: '9845011223',
      email: 'orders@medlinepharma.in',
      address: 'Chamrajpet Pharma Market, Bengaluru',
      paymentTermsDays: 30,
    },
    {
      name: 'Apollo Wholesale Supplies',
      gstin: '29AABCA5678G1Z9',
      phone: '9845044556',
      email: 'dispatch@apollowholesale.in',
      address: 'Yeshwanthpur Industrial Estate, Bengaluru',
      paymentTermsDays: 15,
    },
    {
      name: 'Zenith Lifecare Agencies',
      gstin: '29AADCZ9012H1Z3',
      phone: '9845077889',
      email: 'billing@zenithlifecare.in',
      address: 'Koramangala 4th Block, Bengaluru',
      paymentTermsDays: 30,
    },
  ];

  const suppliers: Record<string, string> = {};
  for (const s of suppliersData) {
    const sup = await prisma.supplier.upsert({
      where: { name: s.name },
      update: {},
      create: s,
    });
    suppliers[s.name] = sup.id;
  }

  // 4. Global Master Products
  const productsData = [
    {
      sku: 'MED-DOLO650',
      name: 'Dolo 650mg Tablet',
      brand: 'Micro Labs',
      genericComposition: 'Paracetamol',
      strength: '650mg',
      dosageForm: 'Tablet',
      category: 'Analgesic / Antipyretic',
      scheduleType: 'OTC',
      hsnCode: '3004',
      packLabel: '15 Tablets / Strip',
      unitsPerPack: 15,
      baseUnitName: 'Tablet',
      mrpPerPack: '33.00',
      defaultPtrPerPack: '23.50',
      gstPercent: '5.00',
      barcode: '8901234000011',
    },
    {
      sku: 'MED-AUG625',
      name: 'Augmentin 625 Duo Tablet',
      brand: 'GSK',
      genericComposition: 'Amoxicillin + Clavulanic Acid',
      strength: '500mg + 125mg',
      dosageForm: 'Tablet',
      category: 'Antibiotic',
      scheduleType: 'Schedule H',
      hsnCode: '3004',
      packLabel: '10 Tablets / Strip',
      unitsPerPack: 10,
      baseUnitName: 'Tablet',
      mrpPerPack: '201.70',
      defaultPtrPerPack: '148.00',
      gstPercent: '5.00',
      barcode: '8901234000028',
    },
    {
      sku: 'MED-MOXICV625',
      name: 'Moxikind-CV 625 Tablet',
      brand: 'Mankind',
      genericComposition: 'Amoxicillin + Clavulanic Acid',
      strength: '500mg + 125mg',
      dosageForm: 'Tablet',
      category: 'Antibiotic',
      scheduleType: 'Schedule H',
      hsnCode: '3004',
      packLabel: '10 Tablets / Strip',
      unitsPerPack: 10,
      baseUnitName: 'Tablet',
      mrpPerPack: '182.00',
      defaultPtrPerPack: '126.00',
      gstPercent: '5.00',
      barcode: '8901234000097',
    },
    {
      sku: 'MED-AUG375',
      name: 'Augmentin 375 Tablet',
      brand: 'GSK',
      genericComposition: 'Amoxicillin + Clavulanic Acid',
      strength: '250mg + 125mg',
      dosageForm: 'Tablet',
      category: 'Antibiotic',
      scheduleType: 'Schedule H',
      hsnCode: '3004',
      packLabel: '10 Tablets / Strip',
      unitsPerPack: 10,
      baseUnitName: 'Tablet',
      mrpPerPack: '145.00',
      defaultPtrPerPack: '104.00',
      gstPercent: '5.00',
      barcode: '8901234000103',
    },
    {
      sku: 'MED-AZI500',
      name: 'Azithral 500 Tablet',
      brand: 'Alembic',
      genericComposition: 'Azithromycin',
      strength: '500mg',
      dosageForm: 'Tablet',
      category: 'Antibiotic',
      scheduleType: 'Schedule H',
      hsnCode: '3004',
      packLabel: '5 Tablets / Strip',
      unitsPerPack: 5,
      baseUnitName: 'Tablet',
      mrpPerPack: '119.50',
      defaultPtrPerPack: '84.00',
      gstPercent: '5.00',
      barcode: '8901234000035',
    },
    {
      sku: 'MED-PAN40',
      name: 'Pan 40 Tablet',
      brand: 'Alkem',
      genericComposition: 'Pantoprazole',
      strength: '40mg',
      dosageForm: 'Tablet',
      category: 'Gastrointestinal',
      scheduleType: 'Schedule H',
      hsnCode: '3004',
      packLabel: '15 Tablets / Strip',
      unitsPerPack: 15,
      baseUnitName: 'Tablet',
      mrpPerPack: '155.00',
      defaultPtrPerPack: '108.00',
      gstPercent: '5.00',
      barcode: '8901234000042',
    },
    {
      sku: 'MED-GLY500',
      name: 'Glycomet 500 SR Tablet',
      brand: 'USV',
      genericComposition: 'Metformin Sustained Release',
      strength: '500mg',
      dosageForm: 'Tablet',
      category: 'Antidiabetic',
      scheduleType: 'Schedule H',
      hsnCode: '3004',
      packLabel: '20 Tablets / Strip',
      unitsPerPack: 20,
      baseUnitName: 'Tablet',
      mrpPerPack: '45.00',
      defaultPtrPerPack: '31.50',
      gstPercent: '5.00',
      barcode: '8901234000059',
    },
    {
      sku: 'MED-ATOR10',
      name: 'Atorva 10 Tablet',
      brand: 'Zydus',
      genericComposition: 'Atorvastatin',
      strength: '10mg',
      dosageForm: 'Tablet',
      category: 'Cardiac',
      scheduleType: 'Schedule H',
      hsnCode: '3004',
      packLabel: '15 Tablets / Strip',
      unitsPerPack: 15,
      baseUnitName: 'Tablet',
      mrpPerPack: '88.50',
      defaultPtrPerPack: '62.00',
      gstPercent: '5.00',
      barcode: '8901234000066',
    },
    {
      sku: 'MED-CET10',
      name: 'Okacet 10mg Tablet',
      brand: 'Cipla',
      genericComposition: 'Cetirizine',
      strength: '10mg',
      dosageForm: 'Tablet',
      category: 'Antihistamine',
      scheduleType: 'OTC',
      hsnCode: '3004',
      packLabel: '10 Tablets / Strip',
      unitsPerPack: 10,
      baseUnitName: 'Tablet',
      mrpPerPack: '21.00',
      defaultPtrPerPack: '14.20',
      gstPercent: '5.00',
      barcode: '8901234000073',
    },
    {
      sku: 'MED-BENADRYL',
      name: 'Benadryl Cough Formula 100ml',
      brand: 'Kenvue',
      genericComposition: 'Diphenhydramine + Ammonium Chloride',
      strength: '14mg + 138mg / 5ml',
      dosageForm: 'Syrup',
      category: 'Respiratory',
      scheduleType: 'OTC',
      hsnCode: '3004',
      packLabel: '1 Bottle (100ml)',
      unitsPerPack: 1,
      baseUnitName: 'Bottle',
      mrpPerPack: '129.00',
      defaultPtrPerPack: '92.00',
      gstPercent: '5.00',
      barcode: '8901234000080',
    },
  ];

  const productMap: Record<string, { id: string; unitsPerPack: number }> = {};
  for (const p of productsData) {
    const prod = await prisma.product.upsert({
      where: { sku: p.sku },
      update: {
        genericComposition: p.genericComposition,
        strength: p.strength,
        dosageForm: p.dosageForm,
        hsnCode: p.hsnCode,
        gstPercent: p.gstPercent,
      },
      create: p,
    });
    productMap[p.sku] = { id: prod.id, unitsPerPack: prod.unitsPerPack };

    // Seed Min-Max defaults for both retail stores
    for (const st of [storeA, storeB]) {
      await prisma.storeProductSetting.upsert({
        where: { storeId_productId: { storeId: st.id, productId: prod.id } },
        update: {},
        create: {
          storeId: st.id,
          productId: prod.id,
          minQtyUnits: p.unitsPerPack * 3,
          maxQtyUnits: p.unitsPerPack * 15,
        },
      });
    }
  }

  // 5. Seed initial sample stock only if no purchases exist yet (idempotent)
  const existingPurchases = await prisma.purchase.count();
  if (existingPurchases === 0) {
    const adminId = userMap['admin@pharmapilot.in'];
    const managerAId = userMap['manager.a@pharmapilot.in'];
    const managerBId = userMap['manager.b@pharmapilot.in'];
    const medlineId = suppliers['MedLine Pharma Distributors'];
    const apolloId = suppliers['Apollo Wholesale Supplies'];

    // Warehouse initial PO & GRN for Dolo 650 + Augmentin 625
    const poWh = await prisma.purchaseOrder.create({
      data: {
        poNumber: 'PO-WH-0001',
        storeId: warehouse.id,
        supplierId: medlineId,
        status: 'COMPLETED',
        priority: 'NORMAL',
        notes: 'Initial central warehouse replenishment',
        createdByUserId: adminId,
        items: {
          create: [
            {
              productId: productMap['MED-DOLO650'].id,
              orderedPacks: 20,
              orderedUnits: 300,
              receivedUnits: 300,
              expectedPtrPerPack: '23.50',
            },
            {
              productId: productMap['MED-AUG625'].id,
              orderedPacks: 10,
              orderedUnits: 100,
              receivedUnits: 100,
              expectedPtrPerPack: '148.00',
            },
          ],
        },
      },
      include: { items: true },
    });

    const grnWh = await prisma.purchase.create({
      data: {
        grnNumber: 'GRN-WH-0001',
        storeId: warehouse.id,
        supplierId: medlineId,
        poId: poWh.id,
        supplierBillNo: 'ML-2026-8801',
        billDate: new Date('2026-12-10'),
        dueDate: new Date('2027-01-09'),
        totalBaseAmount: '1950.00',
        totalDiscountAmount: '0.00',
        totalGstAmount: '234.00',
        netPayable: '2184.00',
        paidAmount: '0.00',
        paymentStatus: 'DUE',
        idempotencyKey: 'seed-grn-wh-0001',
        createdByUserId: adminId,
      },
    });

    const doloBatchWh = await prisma.batch.create({
      data: {
        productId: productMap['MED-DOLO650'].id,
        supplierId: medlineId,
        originPurchaseId: grnWh.id,
        batchNumber: 'DL-2601',
        expiryDate: new Date('2027-08-31'),
        ptrPerPack: '23.50',
        mrpPerPack: '33.00',
        costPerUnit: '1.5667',
        status: 'ACTIVE',
      },
    });

    const augBatchWh = await prisma.batch.create({
      data: {
        productId: productMap['MED-AUG625'].id,
        supplierId: medlineId,
        originPurchaseId: grnWh.id,
        batchNumber: 'AG-2604',
        expiryDate: new Date('2027-05-31'),
        ptrPerPack: '148.00',
        mrpPerPack: '201.70',
        costPerUnit: '14.8000',
        status: 'ACTIVE',
      },
    });

    await prisma.purchaseItem.createMany({
      data: [
        {
          purchaseId: grnWh.id,
          poItemId: poWh.items[0].id,
          productId: productMap['MED-DOLO650'].id,
          batchId: doloBatchWh.id,
          qtyPacks: 20,
          freePacks: 0,
          unitsReceived: 300,
          ptrPerPack: '23.50',
          mrpPerPack: '33.00',
          discountPercent: '0.00',
          schemeAmount: '0.00',
          gstPercent: '12.00',
          lineBase: '470.00',
          lineGst: '56.40',
          lineTotal: '526.40',
        },
        {
          purchaseId: grnWh.id,
          poItemId: poWh.items[1].id,
          productId: productMap['MED-AUG625'].id,
          batchId: augBatchWh.id,
          qtyPacks: 10,
          freePacks: 0,
          unitsReceived: 100,
          ptrPerPack: '148.00',
          mrpPerPack: '201.70',
          discountPercent: '0.00',
          schemeAmount: '0.00',
          gstPercent: '12.00',
          lineBase: '1480.00',
          lineGst: '177.60',
          lineTotal: '1657.60',
        },
      ],
    });

    await prisma.storeBatchInventory.createMany({
      data: [
        {
          storeId: warehouse.id,
          batchId: doloBatchWh.id,
          productId: productMap['MED-DOLO650'].id,
          qtyAvailable: 300,
        },
        {
          storeId: warehouse.id,
          batchId: augBatchWh.id,
          productId: productMap['MED-AUG625'].id,
          qtyAvailable: 100,
        },
      ],
    });

    await prisma.stockLedger.createMany({
      data: [
        {
          storeId: warehouse.id,
          productId: productMap['MED-DOLO650'].id,
          batchId: doloBatchWh.id,
          movementType: 'GRN_IN',
          qtyDelta: 300,
          balanceAfter: 300,
          referenceType: 'PURCHASE',
          referenceId: grnWh.id,
          notes: 'Seeded warehouse stock',
          createdByUserId: adminId,
        },
        {
          storeId: warehouse.id,
          productId: productMap['MED-AUG625'].id,
          batchId: augBatchWh.id,
          movementType: 'GRN_IN',
          qtyDelta: 100,
          balanceAfter: 100,
          referenceType: 'PURCHASE',
          referenceId: grnWh.id,
          notes: 'Seeded warehouse stock',
          createdByUserId: adminId,
        },
      ],
    });

    // Store A initial stock:
    // - Pan 40 (2 batches for FEFO)
    // - Dolo 650 (in stock)
    // - Moxikind-CV 625 (same salt + strength + dosage form as Augmentin 625, which is OOS at Store A)
    // - Augmentin 375 (same salt + Tablet, DIFFERENT strength 250mg+125mg -> tests strict non-match)
    // - Azithral 500 is intentionally OOS at Store A with NO alternate -> tests Shortbook path
    const grnA = await prisma.purchase.create({
      data: {
        grnNumber: 'GRN-A-0001',
        storeId: storeA.id,
        supplierId: medlineId,
        supplierBillNo: 'ML-2026-9012',
        billDate: new Date('2026-12-12'),
        dueDate: new Date('2027-01-11'),
        totalBaseAmount: '2753.00',
        totalDiscountAmount: '0.00',
        totalGstAmount: '330.36',
        netPayable: '3083.36',
        paidAmount: '0.00',
        paymentStatus: 'DUE',
        idempotencyKey: 'seed-grn-a-0001',
        createdByUserId: managerAId,
      },
    });

    const panBatchEarly = await prisma.batch.create({
      data: {
        productId: productMap['MED-PAN40'].id,
        supplierId: medlineId,
        originPurchaseId: grnA.id,
        batchNumber: 'PN-EARLY-01',
        expiryDate: new Date('2027-02-28'), // Nearer expiry -> FEFO picks first!
        ptrPerPack: '108.00',
        mrpPerPack: '155.00',
        costPerUnit: '7.2000',
        status: 'ACTIVE',
      },
    });

    const panBatchLater = await prisma.batch.create({
      data: {
        productId: productMap['MED-PAN40'].id,
        supplierId: medlineId,
        originPurchaseId: grnA.id,
        batchNumber: 'PN-LATE-02',
        expiryDate: new Date('2028-04-30'),
        ptrPerPack: '108.00',
        mrpPerPack: '155.00',
        costPerUnit: '7.2000',
        status: 'ACTIVE',
      },
    });

    const doloBatchA = await prisma.batch.create({
      data: {
        productId: productMap['MED-DOLO650'].id,
        supplierId: medlineId,
        originPurchaseId: grnA.id,
        batchNumber: 'DL-A-2602',
        expiryDate: new Date('2027-11-30'),
        ptrPerPack: '23.50',
        mrpPerPack: '33.00',
        costPerUnit: '1.5667',
        status: 'ACTIVE',
      },
    });

    const moxiBatchA = await prisma.batch.create({
      data: {
        productId: productMap['MED-MOXICV625'].id,
        supplierId: medlineId,
        originPurchaseId: grnA.id,
        batchNumber: 'MX-A-2601',
        expiryDate: new Date('2027-09-30'),
        ptrPerPack: '126.00',
        mrpPerPack: '182.00',
        costPerUnit: '12.6000',
        status: 'ACTIVE',
      },
    });

    const aug375BatchA = await prisma.batch.create({
      data: {
        productId: productMap['MED-AUG375'].id,
        supplierId: medlineId,
        originPurchaseId: grnA.id,
        batchNumber: 'AG375-A-26',
        expiryDate: new Date('2027-10-31'),
        ptrPerPack: '104.00',
        mrpPerPack: '145.00',
        costPerUnit: '10.4000',
        status: 'ACTIVE',
      },
    });

    const okacetBatchA = await prisma.batch.create({
      data: {
        productId: productMap['MED-CET10'].id,
        supplierId: medlineId,
        originPurchaseId: grnA.id,
        batchNumber: 'OK-A-2605',
        expiryDate: new Date('2028-01-31'),
        ptrPerPack: '14.20',
        mrpPerPack: '21.00',
        costPerUnit: '1.4200',
        status: 'ACTIVE',
      },
    });

    await prisma.purchaseItem.createMany({
      data: [
        {
          purchaseId: grnA.id,
          productId: productMap['MED-PAN40'].id,
          batchId: panBatchEarly.id,
          qtyPacks: 4,
          freePacks: 0,
          unitsReceived: 60,
          ptrPerPack: '108.00',
          mrpPerPack: '155.00',
          discountPercent: '0.00',
          schemeAmount: '0.00',
          gstPercent: '12.00',
          lineBase: '432.00',
          lineGst: '51.84',
          lineTotal: '483.84',
        },
        {
          purchaseId: grnA.id,
          productId: productMap['MED-PAN40'].id,
          batchId: panBatchLater.id,
          qtyPacks: 6,
          freePacks: 0,
          unitsReceived: 90,
          ptrPerPack: '108.00',
          mrpPerPack: '155.00',
          discountPercent: '0.00',
          schemeAmount: '0.00',
          gstPercent: '12.00',
          lineBase: '648.00',
          lineGst: '77.76',
          lineTotal: '725.76',
        },
        {
          purchaseId: grnA.id,
          productId: productMap['MED-DOLO650'].id,
          batchId: doloBatchA.id,
          qtyPacks: 6,
          freePacks: 0,
          unitsReceived: 90,
          ptrPerPack: '23.50',
          mrpPerPack: '33.00',
          discountPercent: '0.00',
          schemeAmount: '0.00',
          gstPercent: '12.00',
          lineBase: '141.00',
          lineGst: '16.92',
          lineTotal: '157.92',
        },
        {
          purchaseId: grnA.id,
          productId: productMap['MED-MOXICV625'].id,
          batchId: moxiBatchA.id,
          qtyPacks: 4,
          freePacks: 0,
          unitsReceived: 40,
          ptrPerPack: '126.00',
          mrpPerPack: '182.00',
          discountPercent: '0.00',
          schemeAmount: '0.00',
          gstPercent: '12.00',
          lineBase: '504.00',
          lineGst: '60.48',
          lineTotal: '564.48',
        },
        {
          purchaseId: grnA.id,
          productId: productMap['MED-AUG375'].id,
          batchId: aug375BatchA.id,
          qtyPacks: 3,
          freePacks: 0,
          unitsReceived: 30,
          ptrPerPack: '104.00',
          mrpPerPack: '145.00',
          discountPercent: '0.00',
          schemeAmount: '0.00',
          gstPercent: '12.00',
          lineBase: '312.00',
          lineGst: '37.44',
          lineTotal: '349.44',
        },
        {
          purchaseId: grnA.id,
          productId: productMap['MED-CET10'].id,
          batchId: okacetBatchA.id,
          qtyPacks: 5,
          freePacks: 0,
          unitsReceived: 50,
          ptrPerPack: '14.20',
          mrpPerPack: '21.00',
          discountPercent: '0.00',
          schemeAmount: '0.00',
          gstPercent: '12.00',
          lineBase: '71.00',
          lineGst: '8.52',
          lineTotal: '79.52',
        },
      ],
    });

    await prisma.storeBatchInventory.createMany({
      data: [
        {
          storeId: storeA.id,
          batchId: panBatchEarly.id,
          productId: productMap['MED-PAN40'].id,
          qtyAvailable: 60,
        },
        {
          storeId: storeA.id,
          batchId: panBatchLater.id,
          productId: productMap['MED-PAN40'].id,
          qtyAvailable: 90,
        },
        {
          storeId: storeA.id,
          batchId: doloBatchA.id,
          productId: productMap['MED-DOLO650'].id,
          qtyAvailable: 90,
        },
        {
          storeId: storeA.id,
          batchId: moxiBatchA.id,
          productId: productMap['MED-MOXICV625'].id,
          qtyAvailable: 40,
        },
        {
          storeId: storeA.id,
          batchId: aug375BatchA.id,
          productId: productMap['MED-AUG375'].id,
          qtyAvailable: 30,
        },
        {
          storeId: storeA.id,
          batchId: okacetBatchA.id,
          productId: productMap['MED-CET10'].id,
          qtyAvailable: 50,
        },
      ],
    });

    await prisma.stockLedger.createMany({
      data: [
        {
          storeId: storeA.id,
          productId: productMap['MED-PAN40'].id,
          batchId: panBatchEarly.id,
          movementType: 'GRN_IN',
          qtyDelta: 60,
          balanceAfter: 60,
          referenceType: 'PURCHASE',
          referenceId: grnA.id,
          notes: 'Seeded Store A FEFO early batch',
          createdByUserId: managerAId,
        },
        {
          storeId: storeA.id,
          productId: productMap['MED-PAN40'].id,
          batchId: panBatchLater.id,
          movementType: 'GRN_IN',
          qtyDelta: 90,
          balanceAfter: 90,
          referenceType: 'PURCHASE',
          referenceId: grnA.id,
          notes: 'Seeded Store A FEFO later batch',
          createdByUserId: managerAId,
        },
        {
          storeId: storeA.id,
          productId: productMap['MED-DOLO650'].id,
          batchId: doloBatchA.id,
          movementType: 'GRN_IN',
          qtyDelta: 90,
          balanceAfter: 90,
          referenceType: 'PURCHASE',
          referenceId: grnA.id,
          notes: 'Seeded Store A Dolo 650',
          createdByUserId: managerAId,
        },
        {
          storeId: storeA.id,
          productId: productMap['MED-MOXICV625'].id,
          batchId: moxiBatchA.id,
          movementType: 'GRN_IN',
          qtyDelta: 40,
          balanceAfter: 40,
          referenceType: 'PURCHASE',
          referenceId: grnA.id,
          notes: 'Seeded Store A Moxikind-CV 625 (strict alternate for Augmentin 625)',
          createdByUserId: managerAId,
        },
        {
          storeId: storeA.id,
          productId: productMap['MED-AUG375'].id,
          batchId: aug375BatchA.id,
          movementType: 'GRN_IN',
          qtyDelta: 30,
          balanceAfter: 30,
          referenceType: 'PURCHASE',
          referenceId: grnA.id,
          notes: 'Seeded Store A Augmentin 375 (different strength)',
          createdByUserId: managerAId,
        },
        {
          storeId: storeA.id,
          productId: productMap['MED-CET10'].id,
          batchId: okacetBatchA.id,
          movementType: 'GRN_IN',
          qtyDelta: 50,
          balanceAfter: 50,
          referenceType: 'PURCHASE',
          referenceId: grnA.id,
          notes: 'Seeded Store A Okacet 10mg',
          createdByUserId: managerAId,
        },
      ],
    });

    // Store B initial stock (so Store B POS & Store-to-Store transfers work immediately too)
    const grnB = await prisma.purchase.create({
      data: {
        grnNumber: 'GRN-B-0001',
        storeId: storeB.id,
        supplierId: apolloId,
        supplierBillNo: 'AW-2026-4410',
        billDate: new Date('2026-12-13'),
        dueDate: new Date('2026-12-28'),
        totalBaseAmount: '857.50',
        totalDiscountAmount: '0.00',
        totalGstAmount: '102.90',
        netPayable: '960.40',
        paidAmount: '0.00',
        paymentStatus: 'DUE',
        idempotencyKey: 'seed-grn-b-0001',
        createdByUserId: managerBId,
      },
    });

    const augBatchB = await prisma.batch.create({
      data: {
        productId: productMap['MED-AUG625'].id,
        supplierId: apolloId,
        originPurchaseId: grnB.id,
        batchNumber: 'AG-B-2607',
        expiryDate: new Date('2027-07-31'),
        ptrPerPack: '148.00',
        mrpPerPack: '201.70',
        costPerUnit: '14.8000',
        status: 'ACTIVE',
      },
    });

    const doloBatchB = await prisma.batch.create({
      data: {
        productId: productMap['MED-DOLO650'].id,
        supplierId: apolloId,
        originPurchaseId: grnB.id,
        batchNumber: 'DL-B-2608',
        expiryDate: new Date('2027-12-31'),
        ptrPerPack: '23.50',
        mrpPerPack: '33.00',
        costPerUnit: '1.5667',
        status: 'ACTIVE',
      },
    });

    await prisma.purchaseItem.createMany({
      data: [
        {
          purchaseId: grnB.id,
          productId: productMap['MED-AUG625'].id,
          batchId: augBatchB.id,
          qtyPacks: 5,
          freePacks: 0,
          unitsReceived: 50,
          ptrPerPack: '148.00',
          mrpPerPack: '201.70',
          discountPercent: '0.00',
          schemeAmount: '0.00',
          gstPercent: '12.00',
          lineBase: '740.00',
          lineGst: '88.80',
          lineTotal: '828.80',
        },
        {
          purchaseId: grnB.id,
          productId: productMap['MED-DOLO650'].id,
          batchId: doloBatchB.id,
          qtyPacks: 5,
          freePacks: 0,
          unitsReceived: 75,
          ptrPerPack: '23.50',
          mrpPerPack: '33.00',
          discountPercent: '0.00',
          schemeAmount: '0.00',
          gstPercent: '12.00',
          lineBase: '117.50',
          lineGst: '14.10',
          lineTotal: '131.60',
        },
      ],
    });

    await prisma.storeBatchInventory.createMany({
      data: [
        {
          storeId: storeB.id,
          batchId: augBatchB.id,
          productId: productMap['MED-AUG625'].id,
          qtyAvailable: 50,
        },
        {
          storeId: storeB.id,
          batchId: doloBatchB.id,
          productId: productMap['MED-DOLO650'].id,
          qtyAvailable: 75,
        },
      ],
    });

    await prisma.stockLedger.createMany({
      data: [
        {
          storeId: storeB.id,
          productId: productMap['MED-AUG625'].id,
          batchId: augBatchB.id,
          movementType: 'GRN_IN',
          qtyDelta: 50,
          balanceAfter: 50,
          referenceType: 'PURCHASE',
          referenceId: grnB.id,
          notes: 'Seeded Store B Augmentin 625',
          createdByUserId: managerBId,
        },
        {
          storeId: storeB.id,
          productId: productMap['MED-DOLO650'].id,
          batchId: doloBatchB.id,
          movementType: 'GRN_IN',
          qtyDelta: 75,
          balanceAfter: 75,
          referenceType: 'PURCHASE',
          referenceId: grnB.id,
          notes: 'Seeded Store B Dolo 650',
          createdByUserId: managerBId,
        },
      ],
    });

    await prisma.customer.create({
      data: {
        storeId: storeA.id,
        name: 'Rahul Sharma',
        mobile: '9900112233',
      },
    });
    await prisma.customer.create({
      data: {
        storeId: storeB.id,
        name: 'Ananya Verma',
        mobile: '9880011223',
      },
    });
  }

  const seededDoctors = [
    { storeId: storeA.id, name: 'Dr. Arvind Rao', regNo: 'KMC-48219', phone: '9845011223' },
    { storeId: storeA.id, name: 'Dr. Meenakshi Iyer', regNo: 'KMC-51904', phone: '9845022334' },
    { storeId: storeB.id, name: 'Dr. Siddharth Hegde', regNo: 'KMC-60312', phone: '9845033445' },
  ];
  for (const doc of seededDoctors) {
    await prisma.doctor.upsert({
      where: { storeId_name: { storeId: doc.storeId, name: doc.name } },
      update: {},
      create: doc,
    });
  }

  console.log('Seed completed successfully.');
}

main()
  .catch((err) => {
    console.error('Seed failed:', err);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
