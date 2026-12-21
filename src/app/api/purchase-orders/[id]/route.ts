import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { prisma } from '@/lib/prisma';
import { requireRoles, requireSession } from '@/lib/auth';
import { logDbMutation } from '@/lib/audit-log';

export const dynamic = 'force-dynamic';

const poActionSchema = z.discriminatedUnion('action', [
  z.object({
    action: z.literal('CANCEL'),
    reason: z.string().max(240).optional(),
  }),
  z.object({
    action: z.literal('CLOSE_SHORT'),
    reason: z.string().min(3, 'Enter a short-close reason (min 3 characters)').max(240).trim(),
  }),
]);

export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const auth = await requireSession();
  if (auth.error) return auth.error;

  const roleErr = requireRoles(auth.user, ['CENTRAL_ADMIN', 'STORE_MANAGER']);
  if (roleErr) return roleErr;

  const { id } = await params;
  const po = await prisma.purchaseOrder.findUnique({
    where: { id },
    include: {
      store: { select: { id: true, code: true, name: true, type: true } },
      supplier: { select: { id: true, name: true, phone: true } },
      createdBy: { select: { id: true, name: true } },
      items: { include: { product: true } },
      purchases: true,
    },
  });

  // Return 404 for cross-store access so record existence is not revealed
  if (!po || (auth.user.role !== 'CENTRAL_ADMIN' && po.storeId !== auth.user.storeId)) {
    return NextResponse.json({ error: 'Purchase Order not found' }, { status: 404 });
  }

  return NextResponse.json({ purchaseOrder: po });
}

export async function PATCH(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const auth = await requireSession();
  if (auth.error) return auth.error;

  const roleErr = requireRoles(auth.user, ['CENTRAL_ADMIN', 'STORE_MANAGER']);
  if (roleErr) return roleErr;

  try {
    const { id } = await params;
    const body = await req.json();
    const parsed = poActionSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message || 'Invalid PO action' },
        { status: 400 }
      );
    }

    const existing = await prisma.purchaseOrder.findUnique({
      where: { id },
      include: { items: true },
    });

    if (!existing || (auth.user.role !== 'CENTRAL_ADMIN' && existing.storeId !== auth.user.storeId)) {
      return NextResponse.json({ error: 'Purchase Order not found' }, { status: 404 });
    }

    const totalReceived = existing.items.reduce((s, i) => s + i.receivedUnits, 0);

    if (parsed.data.action === 'CANCEL') {
      if (existing.status !== 'PENDING' || totalReceived > 0) {
        return NextResponse.json(
          {
            error:
              totalReceived > 0
                ? 'Cannot cancel a Purchase Order that already has received stock — use Close Short instead.'
                : `Cannot cancel PO in status ${existing.status}`,
          },
          { status: 400 }
        );
      }
      const noteText = parsed.data.reason?.trim()
        ? `Cancelled by ${auth.user.name}: ${parsed.data.reason.trim()}`
        : `Cancelled by ${auth.user.name}`;
      const updated = await prisma.purchaseOrder.update({
        where: { id },
        data: {
          status: 'CANCELLED',
          notes: existing.notes ? `${existing.notes} | ${noteText}` : noteText,
        },
      });
      logDbMutation({
        action: 'PO_CANCELLED',
        actor: auth.user.email,
        role: auth.user.role,
        store: auth.user.storeCode ?? updated.storeId,
        table: 'purchase_orders',
        recordId: updated.id,
        details: { poNo: updated.poNumber, status: updated.status },
      });
      return NextResponse.json({ purchaseOrder: updated });
    }

    // CLOSE_SHORT: closes a PARTIALLY_RECEIVED PO permanently while keeping ordered vs received gap intact
    if (existing.status !== 'PARTIALLY_RECEIVED') {
      return NextResponse.json(
        {
          error: `Only PARTIALLY_RECEIVED Purchase Orders can be short-closed (current: ${existing.status})`,
        },
        { status: 400 }
      );
    }

    const closeNote = `Short-closed by ${auth.user.name}: ${parsed.data.reason}`;
    const updated = await prisma.purchaseOrder.update({
      where: { id },
      data: {
        status: 'SHORT_CLOSED',
        notes: existing.notes ? `${existing.notes} | ${closeNote}` : closeNote,
      },
    });
    logDbMutation({
      action: 'PO_SHORT_CLOSED',
      actor: auth.user.email,
      role: auth.user.role,
      store: auth.user.storeCode ?? updated.storeId,
      table: 'purchase_orders',
      recordId: updated.id,
      details: { poNo: updated.poNumber, status: updated.status },
    });
    return NextResponse.json({ purchaseOrder: updated });
  } catch (err) {
    console.error('PO update error:', err);
    return NextResponse.json({ error: 'Failed to update Purchase Order' }, { status: 500 });
  }
}
