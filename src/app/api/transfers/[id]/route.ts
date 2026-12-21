import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { prisma } from '@/lib/prisma';
import { requireRoles, requireSession } from '@/lib/auth';
import { allocateFefoBatches } from '@/lib/pharmacy-math';
import { logDbMutation } from '@/lib/audit-log';

export const dynamic = 'force-dynamic';

const actionSchema = z.discriminatedUnion('action', [
  z.object({
    action: z.literal('APPROVE'),
  }),
  z.object({
    action: z.literal('REJECT'),
    notes: z.string().optional(),
  }),
  z.object({
    action: z.literal('DISPATCH'),
    items: z
      .array(
        z.object({
          transferItemId: z.string().uuid(),
          qtyDispatchedUnits: z.number().int().positive(),
          manualBatchId: z.string().uuid().optional().nullable(),
        })
      )
      .optional(),
  }),
  z.object({
    action: z.literal('RECEIVE'),
    items: z
      .array(
        z.object({
          transferItemId: z.string().uuid(),
          qtyReceivedUnits: z.number().int().min(0),
          discrepancyNote: z.string().optional().nullable(),
        })
      )
      .min(1),
  }),
  z.object({
    action: z.literal('FORCE_CLOSE_VARIANCE'),
    note: z.string().min(3).trim(),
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
  const transfer = await prisma.stockTransfer.findUnique({
    where: { id },
    include: {
      fromStore: { select: { id: true, code: true, name: true, type: true } },
      toStore: { select: { id: true, code: true, name: true, type: true } },
      requestedBy: { select: { id: true, name: true } },
      approvedBy: { select: { id: true, name: true } },
      dispatchedBy: { select: { id: true, name: true } },
      receivedBy: { select: { id: true, name: true } },
      items: {
        include: {
          product: true,
          batch: true,
        },
      },
    },
  });

  if (
    !transfer ||
    (auth.user.role !== 'CENTRAL_ADMIN' &&
      transfer.fromStoreId !== auth.user.storeId &&
      transfer.toStoreId !== auth.user.storeId)
  ) {
    return NextResponse.json({ error: 'Transfer not found' }, { status: 404 });
  }

  return NextResponse.json({ transfer });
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
    const body = await req.json();
    const parsed = actionSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: 'Validation failed', details: parsed.error.flatten() },
        { status: 400 }
      );
    }

    const { id: transferId } = await params;
    const data = parsed.data;

    const updated = await prisma.$transaction(async (tx) => {
      const transfer = await tx.stockTransfer.findUnique({
        where: { id: transferId },
        include: { items: true },
      });
      if (!transfer) {
        throw new Error('Transfer not found');
      }
      if (
        auth.user.role !== 'CENTRAL_ADMIN' &&
        transfer.fromStoreId !== auth.user.storeId &&
        transfer.toStoreId !== auth.user.storeId
      ) {
        throw new Error('Transfer not found');
      }

      if (data.action === 'APPROVE') {
        if (transfer.status !== 'REQUESTED') {
          throw new Error(`Cannot approve transfer in status ${transfer.status}`);
        }
        if (
          auth.user.role !== 'CENTRAL_ADMIN' &&
          auth.user.storeId !== transfer.fromStoreId
        ) {
          throw new Error('Forbidden: only Central Admin or Sending Store Manager can approve');
        }
        return tx.stockTransfer.update({
          where: { id: transferId },
          data: {
            status: 'APPROVED',
            approvedByUserId: auth.user.userId,
            approvedAt: new Date(),
          },
          include: {
            fromStore: true,
            toStore: true,
            requestedBy: { select: { id: true, name: true } },
            approvedBy: { select: { id: true, name: true } },
            dispatchedBy: { select: { id: true, name: true } },
            receivedBy: { select: { id: true, name: true } },
            items: { include: { product: true, batch: true } },
          },
        });
      }

      if (data.action === 'REJECT') {
        if (!['REQUESTED', 'APPROVED'].includes(transfer.status)) {
          throw new Error(`Cannot reject transfer in status ${transfer.status}`);
        }
        if (
          auth.user.role !== 'CENTRAL_ADMIN' &&
          auth.user.storeId !== transfer.fromStoreId
        ) {
          throw new Error('Forbidden: only Central Admin or Sending Store Manager can reject');
        }
        return tx.stockTransfer.update({
          where: { id: transferId },
          data: {
            status: 'REJECTED',
            approvedByUserId: auth.user.userId,
            approvedAt: new Date(),
            notes: data.notes || transfer.notes,
          },
          include: {
            fromStore: true,
            toStore: true,
            requestedBy: { select: { id: true, name: true } },
            approvedBy: { select: { id: true, name: true } },
            dispatchedBy: { select: { id: true, name: true } },
            receivedBy: { select: { id: true, name: true } },
            items: { include: { product: true, batch: true } },
          },
        });
      }

      if (data.action === 'DISPATCH') {
        if (transfer.status !== 'APPROVED') {
          throw new Error(`Transfer must be APPROVED before dispatch (current: ${transfer.status})`);
        }
        if (
          auth.user.role !== 'CENTRAL_ADMIN' &&
          auth.user.storeId !== transfer.fromStoreId
        ) {
          throw new Error('Forbidden: only the sending store or Central Admin can dispatch stock');
        }

        const overrideMap = new Map(
          (data.items ?? []).map((i) => [i.transferItemId, i])
        );

        // Deterministic sort by productId to avoid lock-order deadlocks against concurrent sales
        const sortedItems = [...transfer.items].sort((a, b) =>
          a.productId.localeCompare(b.productId)
        );

        for (const tItem of sortedItems) {
          const override = overrideMap.get(tItem.id);
          const qtyToSend = override?.qtyDispatchedUnits ?? tItem.qtyRequestedUnits;

          const lockedBatches = await tx.$queryRaw<
            Array<{
              batch_id: string;
              batch_number: string;
              expiry_date: Date;
              status: 'ACTIVE' | 'RECALLED';
              is_local_quarantined: boolean;
              qty_available: number;
              mrp_per_pack: string;
              cost_per_unit: string;
            }>
          >`
            SELECT
              sbi.batch_id,
              b.batch_number,
              b.expiry_date,
              b.status,
              sbi.is_local_quarantined,
              sbi.qty_available,
              b.mrp_per_pack::text,
              b.cost_per_unit::text
            FROM store_batch_inventory sbi
            JOIN batches b ON b.id = sbi.batch_id
            WHERE sbi.store_id = ${transfer.fromStoreId}::uuid
              AND sbi.product_id = ${tItem.productId}::uuid
              AND sbi.qty_available > 0
            ORDER BY b.expiry_date ASC, sbi.id ASC
            FOR UPDATE OF sbi, b
          `;

          const allocations = allocateFefoBatches(
            lockedBatches.map((r) => ({
              batchId: r.batch_id,
              batchNumber: r.batch_number,
              expiryDate: new Date(r.expiry_date),
              status: r.status,
              isLocalQuarantined: Boolean(r.is_local_quarantined),
              qtyAvailable: Number(r.qty_available),
              mrpPerPack: Number(r.mrp_per_pack),
              costPerUnit: Number(r.cost_per_unit),
            })),
            qtyToSend,
            { manualBatchId: override?.manualBatchId || undefined }
          );

          for (let idx = 0; idx < allocations.length; idx++) {
            const alloc = allocations[idx];
            const updatedInv = await tx.storeBatchInventory.update({
              where: {
                storeId_batchId: {
                  storeId: transfer.fromStoreId,
                  batchId: alloc.batchId,
                },
              },
              data: {
                qtyAvailable: { decrement: alloc.qtyUnits },
              },
            });

            if (updatedInv.qtyAvailable < 0) {
              throw new Error(`Negative inventory guard triggered for batch ${alloc.batchNumber}`);
            }

            if (idx === 0) {
              await tx.stockTransferItem.update({
                where: { id: tItem.id },
                data: {
                  batchId: alloc.batchId,
                  qtyDispatchedUnits: alloc.qtyUnits,
                },
              });
            } else {
              await tx.stockTransferItem.create({
                data: {
                  transferId: transfer.id,
                  productId: tItem.productId,
                  batchId: alloc.batchId,
                  qtyRequestedUnits: alloc.qtyUnits,
                  qtyDispatchedUnits: alloc.qtyUnits,
                },
              });
            }

            await tx.stockLedger.create({
              data: {
                storeId: transfer.fromStoreId,
                productId: tItem.productId,
                batchId: alloc.batchId,
                movementType: 'TRANSFER_OUT',
                qtyDelta: -alloc.qtyUnits,
                balanceAfter: updatedInv.qtyAvailable,
                referenceType: 'TRANSFER',
                referenceId: transfer.id,
                notes: `Dispatched to ${transfer.toStoreId} (${transfer.transferNumber}) -> IN_TRANSIT`,
                createdByUserId: auth.user.userId,
              },
            });
          }
        }

        return tx.stockTransfer.update({
          where: { id: transferId },
          data: {
            status: 'IN_TRANSIT',
            dispatchedByUserId: auth.user.userId,
            dispatchedAt: new Date(),
          },
          include: {
            fromStore: true,
            toStore: true,
            requestedBy: { select: { id: true, name: true } },
            approvedBy: { select: { id: true, name: true } },
            dispatchedBy: { select: { id: true, name: true } },
            receivedBy: { select: { id: true, name: true } },
            items: { include: { product: true, batch: true } },
          },
        });
      }

      if (data.action === 'FORCE_CLOSE_VARIANCE') {
        if (auth.user.role !== 'CENTRAL_ADMIN') {
          throw new Error('Forbidden: only Central Admin can force-close an IN_TRANSIT transfer');
        }
        if (transfer.status !== 'IN_TRANSIT') {
          throw new Error(`Can only force-close IN_TRANSIT transfers (current: ${transfer.status})`);
        }

        for (const tItem of transfer.items) {
          if (!tItem.batchId) continue;
          const existingDestInv = await tx.storeBatchInventory.findUnique({
            where: {
              storeId_batchId: {
                storeId: transfer.toStoreId,
                batchId: tItem.batchId,
              },
            },
          });
          const destBalance = existingDestInv?.qtyAvailable ?? 0;

          await tx.stockTransferItem.update({
            where: { id: tItem.id },
            data: {
              qtyReceivedUnits: 0,
              qtyDiscrepancyUnits: tItem.qtyDispatchedUnits,
              discrepancyNote: `Force closed by Admin: ${data.note}`,
            },
          });

          if (tItem.qtyDispatchedUnits > 0) {
            await tx.stockLedger.create({
              data: {
                storeId: transfer.toStoreId,
                productId: tItem.productId,
                batchId: tItem.batchId,
                movementType: 'TRANSIT_VARIANCE',
                qtyDelta: 0,
                balanceAfter: destBalance,
                referenceType: 'TRANSFER',
                referenceId: transfer.id,
                notes: `Force-closed lost/unreceived IN_TRANSIT (${tItem.qtyDispatchedUnits} U): ${data.note}`,
                createdByUserId: auth.user.userId,
              },
            });
          }
        }

        return tx.stockTransfer.update({
          where: { id: transferId },
          data: {
            status: 'PARTIAL_RECEIVED',
            receivedByUserId: auth.user.userId,
            receivedAt: new Date(),
            notes: transfer.notes
              ? `${transfer.notes} | Force-closed: ${data.note}`
              : `Force-closed: ${data.note}`,
          },
          include: {
            fromStore: true,
            toStore: true,
            requestedBy: { select: { id: true, name: true } },
            approvedBy: { select: { id: true, name: true } },
            dispatchedBy: { select: { id: true, name: true } },
            receivedBy: { select: { id: true, name: true } },
            items: { include: { product: true, batch: true } },
          },
        });
      }

      // RECEIVE action (allows receiving recalled batches so IN_TRANSIT clears, while batch stays RECALLED/unsellable)
      if (transfer.status !== 'IN_TRANSIT') {
        throw new Error(`Transfer must be IN_TRANSIT to confirm receipt (current: ${transfer.status})`);
      }
      if (
        auth.user.role !== 'CENTRAL_ADMIN' &&
        auth.user.storeId !== transfer.toStoreId
      ) {
        throw new Error('Forbidden: only the receiving store or Central Admin can confirm receipt');
      }

      const receiveMap = new Map(data.items.map((i) => [i.transferItemId, i]));
      let anyVariance = false;

      for (const tItem of transfer.items) {
        if (!tItem.batchId) {
          throw new Error('Transfer item is missing dispatched batch reference');
        }
        const batchInfo = await tx.batch.findUnique({ where: { id: tItem.batchId } });
        const rec = receiveMap.get(tItem.id);
        const qtyReceived = rec ? rec.qtyReceivedUnits : tItem.qtyDispatchedUnits;
        if (qtyReceived > tItem.qtyDispatchedUnits) {
          throw new Error(
            `Received qty (${qtyReceived}) cannot exceed dispatched qty (${tItem.qtyDispatchedUnits})`
          );
        }

        const discrepancy = tItem.qtyDispatchedUnits - qtyReceived;
        if (discrepancy > 0) anyVariance = true;

        await tx.stockTransferItem.update({
          where: { id: tItem.id },
          data: {
            qtyReceivedUnits: qtyReceived,
            qtyDiscrepancyUnits: discrepancy,
            discrepancyNote: rec?.discrepancyNote || null,
          },
        });

        const existingDestInv = await tx.storeBatchInventory.findUnique({
          where: {
            storeId_batchId: {
              storeId: transfer.toStoreId,
              batchId: tItem.batchId,
            },
          },
        });

        const newDestBalance = (existingDestInv?.qtyAvailable ?? 0) + qtyReceived;
        if (qtyReceived > 0) {
          await tx.storeBatchInventory.upsert({
            where: {
              storeId_batchId: {
                storeId: transfer.toStoreId,
                batchId: tItem.batchId,
              },
            },
            update: { qtyAvailable: newDestBalance },
            create: {
              storeId: transfer.toStoreId,
              batchId: tItem.batchId,
              productId: tItem.productId,
              qtyAvailable: newDestBalance,
            },
          });

          await tx.stockLedger.create({
            data: {
              storeId: transfer.toStoreId,
              productId: tItem.productId,
              batchId: tItem.batchId,
              movementType: 'TRANSFER_IN',
              qtyDelta: qtyReceived,
              balanceAfter: newDestBalance,
              referenceType: 'TRANSFER',
              referenceId: transfer.id,
              notes:
                batchInfo?.status === 'RECALLED'
                  ? `Received RECALLED batch from ${transfer.fromStoreId} (${transfer.transferNumber}) — QUARANTINED ON ARRIVAL`
                  : `Received from ${transfer.fromStoreId} (${transfer.transferNumber})`,
              createdByUserId: auth.user.userId,
            },
          });

          if (batchInfo?.status !== 'RECALLED') {
            const pendingNotes = await tx.shortbookEntry.findMany({
              where: {
                storeId: transfer.toStoreId,
                productId: tItem.productId,
                status: 'PENDING',
              },
              orderBy: { createdAt: 'asc' },
            });
            let remainingForShortbook = qtyReceived;
            for (const note of pendingNotes) {
              if (remainingForShortbook >= note.qtyRequested) {
                await tx.shortbookEntry.update({
                  where: { id: note.id },
                  data: {
                    status: 'PROCURED',
                    procuredTransferId: transfer.id,
                    procuredAt: new Date(),
                  },
                });
                remainingForShortbook -= note.qtyRequested;
              }
            }
          }
        }

        if (discrepancy > 0) {
          await tx.stockLedger.create({
            data: {
              storeId: transfer.toStoreId,
              productId: tItem.productId,
              batchId: tItem.batchId,
              movementType: 'TRANSIT_VARIANCE',
              qtyDelta: 0,
              balanceAfter: newDestBalance,
              referenceType: 'TRANSFER',
              referenceId: transfer.id,
              notes: rec?.discrepancyNote || `Transit loss/variance of ${discrepancy} unit(s)`,
              createdByUserId: auth.user.userId,
            },
          });
        }
      }

      return tx.stockTransfer.update({
        where: { id: transferId },
        data: {
          status: anyVariance ? 'PARTIAL_RECEIVED' : 'RECEIVED',
          receivedByUserId: auth.user.userId,
          receivedAt: new Date(),
        },
        include: {
          fromStore: true,
          toStore: true,
          requestedBy: { select: { id: true, name: true } },
          approvedBy: { select: { id: true, name: true } },
          dispatchedBy: { select: { id: true, name: true } },
          receivedBy: { select: { id: true, name: true } },
          items: { include: { product: true, batch: true } },
        },
      });
    });

    logDbMutation({
      action: `TRANSFER_${data.action}`,
      actor: auth.user.email,
      role: auth.user.role,
      store: `${updated.fromStore.code}->${updated.toStore.code}`,
      table: 'stock_transfers',
      recordId: updated.id,
      details: {
        trfNo: updated.transferNumber,
        status: updated.status,
        items: updated.items.length,
      },
    });

    return NextResponse.json({ transfer: updated });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Transfer update failed';
    console.error('Transfer action error:', err);
    if (message === 'Transfer not found') {
      return NextResponse.json({ error: message }, { status: 404 });
    }
    if (message.startsWith('Forbidden:')) {
      return NextResponse.json({ error: message }, { status: 403 });
    }
    return NextResponse.json({ error: message }, { status: 400 });
  }
}
