import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { prisma } from '@/lib/prisma';
import { requireRoles, requireSession, resolveStoreScope } from '@/lib/auth';
import { round2 } from '@/lib/pharmacy-math';
import { formatZodError } from '@/lib/validation';
import { logDbMutation } from '@/lib/audit-log';

export const dynamic = 'force-dynamic';

const createPaymentSchema = z.object({
  purchaseId: z.string().uuid(),
  amount: z.coerce.number().positive('Payment amount must be greater than 0'),
  paymentMode: z.enum(['CASH', 'UPI'], {
    message: 'Supplier payment mode must be CASH or UPI',
  }),
  referenceNo: z.string().max(80).optional().nullable(),
});

export async function GET(req: NextRequest) {
  const auth = await requireSession();
  if (auth.error) return auth.error;

  const roleErr = requireRoles(auth.user, ['CENTRAL_ADMIN', 'STORE_MANAGER']);
  if (roleErr) return roleErr;

  const requestedStoreId = req.nextUrl.searchParams.get('storeId');
  const scope = resolveStoreScope(auth.user, requestedStoreId);
  if (scope.error) return scope.error;

  const payments = await prisma.supplierPayment.findMany({
    where: scope.storeId ? { storeId: scope.storeId } : {},
    include: {
      purchase: { select: { grnNumber: true, supplierBillNo: true, netPayable: true } },
      supplier: { select: { name: true } },
      store: { select: { code: true, name: true } },
      recordedBy: { select: { name: true } },
    },
    orderBy: { paidAt: 'desc' },
    take: 100,
  });

  return NextResponse.json({ payments });
}

export async function POST(req: NextRequest) {
  const auth = await requireSession();
  if (auth.error) return auth.error;

  const roleErr = requireRoles(auth.user, ['CENTRAL_ADMIN', 'STORE_MANAGER']);
  if (roleErr) return roleErr;

  try {
    const body = await req.json();
    const parsed = createPaymentSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: `Validation failed: ${formatZodError(parsed.error)}` },
        { status: 400 }
      );
    }

    const { purchaseId, amount, paymentMode, referenceNo } = parsed.data;
    const roundedAmount = round2(amount);

    const result = await prisma.$transaction(async (tx) => {
      const locked = await tx.$queryRaw<
        Array<{
          id: string;
          store_id: string;
          supplier_id: string;
          net_payable: string;
          paid_amount: string;
        }>
      >`
        SELECT id, store_id, supplier_id, net_payable::text, paid_amount::text
        FROM purchases
        WHERE id = ${purchaseId}::uuid
        FOR UPDATE
      `;

      if (locked.length === 0) return { kind: 'NOT_FOUND' as const };
      const row = locked[0];

      if (auth.user.role !== 'CENTRAL_ADMIN' && row.store_id !== auth.user.storeId) {
        return { kind: 'NOT_FOUND' as const };
      }

      const netPayable = Number(row.net_payable);
      const currentPaid = Number(row.paid_amount);
      const remainingDue = round2(Math.max(0, netPayable - currentPaid));

      if (remainingDue <= 0) {
        throw new Error('This purchase bill is already fully PAID');
      }
      if (roundedAmount > remainingDue + 0.01) {
        throw new Error(
          `Payment (₹${roundedAmount.toFixed(2)}) exceeds remaining due (₹${remainingDue.toFixed(2)})`
        );
      }

      const newPaid = round2(Math.min(netPayable, currentPaid + roundedAmount));
      const newStatus = newPaid >= netPayable - 0.01 ? 'PAID' : 'PARTIAL';

      const payment = await tx.supplierPayment.create({
        data: {
          purchaseId: row.id,
          supplierId: row.supplier_id,
          storeId: row.store_id,
          amount: roundedAmount,
          paymentMode,
          referenceNo: referenceNo?.trim() || null,
          recordedByUserId: auth.user.userId,
        },
      });

      const updatedPurchase = await tx.purchase.update({
        where: { id: row.id },
        data: {
          paidAmount: newPaid,
          paymentStatus: newStatus,
        },
      });

      return { kind: 'OK' as const, payment, purchase: updatedPurchase };
    });

    if (result.kind === 'NOT_FOUND') {
      return NextResponse.json({ error: 'Purchase bill not found' }, { status: 404 });
    }

    logDbMutation({
      action: 'SUPPLIER_PAYMENT_RECORDED',
      actor: auth.user.email,
      role: auth.user.role,
      store: auth.user.storeCode ?? result.payment.storeId,
      table: 'supplier_payments',
      recordId: result.payment.id,
      details: {
        grnNo: result.purchase.grnNumber,
        mode: result.payment.paymentMode,
        amount: Number(result.payment.amount).toFixed(2),
        ref: result.payment.referenceNo,
        status: result.purchase.paymentStatus,
      },
    });

    return NextResponse.json(result, { status: 201 });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Failed to record supplier payment';
    return NextResponse.json({ error: message }, { status: 400 });
  }
}
