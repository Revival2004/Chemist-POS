import {
  doc,
  getDoc,
  getDocs,
  serverTimestamp,
  setDoc,
  updateDoc,
  writeBatch,
  type DocumentData,
} from 'firebase/firestore';
import { generateDocId, MAIN_BRANCH_ID, sanitizeString } from './clinical';
import { db } from './firebase';
import { scopedCollection, scopedDoc } from './tenantScope';
import { BLUEPRINT_LIMITS } from '../types/pharmacy';

export interface CollectionDef {
  name: string;
  label: string;
  /** Fields that firestore.rules requires == request.auth.uid on create */
  actorUidField: string;
  /** Timestamp fields required == request.time on create */
  createTimeFields: string[];
  /** Collections with allow update: if false (immutable/append-only) */
  immutable?: boolean;
}

/**
 * Strictly ordered so parent documents (products, patients, suppliers, shifts, batches)
 * exist in the destination workspace before dependent records are created.
 */
export const TRANSFER_COLLECTIONS: CollectionDef[] = [
  { name: 'branches', label: 'Branches', actorUidField: 'createdByUid', createTimeFields: ['createdAt', 'updatedAt'] },
  { name: 'products', label: 'Products', actorUidField: 'createdByUid', createTimeFields: ['createdAt', 'updatedAt'] },
  { name: 'batches', label: 'Stock Batches', actorUidField: 'createdByUid', createTimeFields: ['receivedAt', 'updatedAt'] },
  { name: 'suppliers', label: 'Suppliers', actorUidField: 'createdByUid', createTimeFields: ['createdAt', 'updatedAt'] },
  { name: 'purchaseOrders', label: 'Purchase Orders', actorUidField: 'createdByUid', createTimeFields: ['createdAt', 'updatedAt'] },
  { name: 'supplierPayments', label: 'Supplier Payments', actorUidField: 'recordedByUid', createTimeFields: ['createdAt'], immutable: true },
  { name: 'patients', label: 'Customers / Patients', actorUidField: 'createdByUid', createTimeFields: ['createdAt', 'updatedAt'] },
  { name: 'creditPayments', label: 'Credit / Debt Payments', actorUidField: 'recordedByUid', createTimeFields: ['createdAt'], immutable: true },
  { name: 'shifts', label: 'Shifts', actorUidField: 'staffUid', createTimeFields: ['openedAt', 'updatedAt'] },
  { name: 'sales', label: 'Sales & Receipts', actorUidField: 'cashierUid', createTimeFields: ['createdAt', 'updatedAt'] },
  { name: 'prescriptions', label: 'Prescriptions', actorUidField: 'createdByUid', createTimeFields: ['createdAt', 'updatedAt'] },
  { name: 'requestedItems', label: 'Requested Goods', actorUidField: 'createdByUid', createTimeFields: ['createdAt', 'updatedAt'] },
  { name: 'stockAdjustments', label: 'Stock Adjustments', actorUidField: 'performedByUid', createTimeFields: ['createdAt'], immutable: true },
  { name: 'branchTransfers', label: 'Branch Transfers', actorUidField: 'performedByUid', createTimeFields: ['createdAt'], immutable: true },
  { name: 'expenses', label: 'Expenses', actorUidField: 'recordedByUid', createTimeFields: ['createdAt', 'updatedAt'] },
  { name: 'dailyClosures', label: 'End-of-Day Closures', actorUidField: 'closedByUid', createTimeFields: ['closedAt'], immutable: true },
  { name: 'mpesaTransactions', label: 'M-Pesa Transactions', actorUidField: 'createdByUid', createTimeFields: ['createdAt', 'updatedAt'] },
  { name: 'notifications', label: 'Notifications', actorUidField: 'createdByUid', createTimeFields: ['createdAt', 'updatedAt'] },
  { name: 'auditLogs', label: 'Audit Logs', actorUidField: 'actorUid', createTimeFields: ['createdAt'], immutable: true },
];

export interface TransferPreview {
  businessId: string;
  counts: Record<string, number>;
  totalDocs: number;
  hasSettings: boolean;
  warnings: string[];
}

export interface TransferProgress {
  phase: 'scanning' | 'copying' | 'restoring' | 'settings' | 'clearing' | 'done';
  label: string;
  completedSteps: number;
  totalSteps: number;
}

export interface TransferOptions {
  sourceBusinessId: string;
  targetBusinessId: string;
  actorUid: string;
  actorName: string;
  actorRole: string;
  copySettings: boolean;
  moveAndClearSource: boolean;
  onProgress?: (progress: TransferProgress) => void;
}

export interface TransferResult {
  copiedCount: number;
  skippedCount: number;
  restoredCount: number;
  deletedFromSourceCount: number;
  settingsCopied: boolean;
  countsByCollection: Record<string, number>;
  warnings: string[];
}

export async function previewBusinessTransfer(sourceBusinessId: string): Promise<TransferPreview> {
  const counts: Record<string, number> = {};
  const warnings: string[] = [];
  let totalDocs = 0;

  for (const col of TRANSFER_COLLECTIONS) {
    try {
      const snap = await getDocs(scopedCollection(db, col.name, sourceBusinessId));
      counts[col.name] = snap.size;
      totalDocs += snap.size;
    } catch (err) {
      counts[col.name] = 0;
      warnings.push(
        `Could not read ${col.label}: ${err instanceof Error ? err.message : 'permission error'}`
      );
    }
  }

  let hasSettings = false;
  try {
    const sSnap = await getDoc(scopedDoc(db, 'settings', 'store', sourceBusinessId));
    hasSettings = sSnap.exists();
  } catch {
    hasSettings = false;
  }

  return { businessId: sourceBusinessId, counts, totalDocs, hasSettings, warnings };
}

/** Allowed store settings keys from firestore.rules isValidStoreSettings */
const OPERATIONAL_SETTINGS_KEYS = [
  'phone',
  'address',
  'kraPin',
  'ppbLicense',
  'logoUrl',
  'currency',
  'defaultVatRate',
  'mpesaPaybill',
  'mpesaTill',
  'receiptFooter',
  'lowStockDefaultThreshold',
  'expiryAlertDays',
  'dailyRevenueGoal',
  'autoEmailReportsEnabled',
  'autoReportEmail',
  'autoReportCadence',
  'autoReportTime',
  'businessDayEndTime',
  'autoPrintMpesaReceipt',
  'lastAutoReportDate',
  'loyaltyEnabled',
  'loyaltyPointsPer100Kes',
  'loyaltyRedeemKesPerPoint',
  'loyaltyTierSilverThreshold',
  'loyaltyTierGoldThreshold',
  'etimsEnabled',
  'etimsBhfId',
  'etimsScuId',
  'etimsEnv',
  'etimsAutoSubmit',
] as const;

export async function executeBusinessTransfer(opts: TransferOptions): Promise<TransferResult> {
  const {
    sourceBusinessId,
    targetBusinessId,
    actorUid,
    actorName,
    actorRole,
    copySettings,
    moveAndClearSource,
    onProgress,
  } = opts;

  if (!sourceBusinessId || !targetBusinessId || sourceBusinessId === targetBusinessId) {
    throw new Error('Select two different businesses to transfer operations.');
  }

  const warnings: string[] = [];
  const countsByCollection: Record<string, number> = {};
  let copiedCount = 0;
  let skippedCount = 0;
  let restoredCount = 0;
  let deletedFromSourceCount = 0;
  let settingsCopied = false;

  // Keep track of docs whose non-initial status must be restored in Pass 2 (allowed for Admin)
  const pendingStatusRestores: Array<{
    colName: string;
    docId: string;
    patch: Record<string, unknown>;
  }> = [];

  // Keep track of source refs successfully copied (for optional Move/Clear phase)
  const sourceDocsByCollection = new Map<string, Array<{ id: string; ref: ReturnType<typeof scopedDoc> }>>();

  const totalSteps =
    TRANSFER_COLLECTIONS.length + (copySettings ? 1 : 0) + (moveAndClearSource ? 1 : 0) + 1;
  let completedSteps = 0;

  // Ensure destination has at least one branch doc if source has MAIN_BRANCH_ID
  for (const col of TRANSFER_COLLECTIONS) {
    onProgress?.({
      phase: 'copying',
      label: `Transferring ${col.label}…`,
      completedSteps,
      totalSteps,
    });

    let srcDocs;
    try {
      const snap = await getDocs(scopedCollection(db, col.name, sourceBusinessId));
      srcDocs = snap.docs;
    } catch (err) {
      warnings.push(
        `Skipped reading ${col.label}: ${err instanceof Error ? err.message : 'error'}`
      );
      countsByCollection[col.name] = 0;
      completedSteps++;
      continue;
    }

    if (srcDocs.length === 0) {
      countsByCollection[col.name] = 0;
      completedSteps++;
      continue;
    }

    // Track source docs so optional Move mode only removes collections that copied cleanly
    sourceDocsByCollection.set(
      col.name,
      srcDocs.map((d) => ({ id: d.id, ref: d.ref }))
    );

    // Fetch existing doc IDs in destination so re-runs are safely idempotent
    const existingTargetIds = new Set<string>();
    try {
      const destSnap = await getDocs(scopedCollection(db, col.name, targetBusinessId));
      for (const d of destSnap.docs) existingTargetIds.add(d.id);
    } catch {
      // Proceed cautiously if destination collection is empty/unreadable
    }

    const toWrite = srcDocs.filter((d) => {
      if (existingTargetIds.has(d.id)) {
        skippedCount++;
        return false;
      }
      return true;
    });

    countsByCollection[col.name] = 0;
    const now = serverTimestamp();

    // Commit in safe chunks of 200 writes (well below Firestore 500-op limit)
    for (let i = 0; i < toWrite.length; i += 200) {
      const chunk = toWrite.slice(i, i + 200);
      const wb = writeBatch(db);
      for (const snapDoc of chunk) {
        const raw = snapDoc.data() as DocumentData;
        const payload: Record<string, unknown> = { ...raw };

        // Normalize required creator/actor UID field to the authenticated Admin executing transfer
        payload[col.actorUidField] = actorUid;

        // Normalize required server timestamps
        for (const tf of col.createTimeFields) {
          payload[tf] = now;
        }

        // Collection-specific Firestore create-rule guards + Pass 2 status restore queue
        if (col.name === 'shifts') {
          const origStatus = payload.status;
          const origCounted = payload.countedCash;
          const origVariance = payload.variance;
          delete payload.closedAt;
          if (origStatus === 'closed') {
            payload.status = 'open';
            const patch: Record<string, unknown> = {
              status: 'closed',
              closedAt: now,
              updatedAt: now,
            };
            if (typeof origCounted === 'number') patch.countedCash = origCounted;
            if (typeof origVariance === 'number') patch.variance = origVariance;
            pendingStatusRestores.push({ colName: 'shifts', docId: snapDoc.id, patch });
          }
        } else if (col.name === 'sales') {
          const origStatus = payload.status;
          if (origStatus === 'partially_returned' || origStatus === 'refunded') {
            payload.status = 'completed';
            pendingStatusRestores.push({
              colName: 'sales',
              docId: snapDoc.id,
              patch: { status: origStatus, updatedAt: now },
            });
          }
        } else if (col.name === 'purchaseOrders') {
          const origStatus = payload.status;
          const origPaid = payload.paidAmount;
          const origPayStatus = payload.paymentStatus;
          delete payload.receivedAt;
          if (
            origStatus === 'partially_received' ||
            origStatus === 'received' ||
            origStatus === 'cancelled'
          ) {
            payload.status = 'ordered';
            const patch: Record<string, unknown> = {
              status: origStatus,
              updatedAt: now,
            };
            if (origStatus === 'received' || origStatus === 'partially_received') {
              patch.receivedAt = now;
            }
            if (typeof origPaid === 'number') patch.paidAmount = origPaid;
            if (origPayStatus) patch.paymentStatus = origPayStatus;
            pendingStatusRestores.push({ colName: 'purchaseOrders', docId: snapDoc.id, patch });
          }
        } else if (col.name === 'prescriptions') {
          const origStatus = payload.status;
          if (origStatus === 'dispensed' || origStatus === 'cancelled') {
            payload.status = 'pending';
            pendingStatusRestores.push({
              colName: 'prescriptions',
              docId: snapDoc.id,
              patch: { status: origStatus, updatedAt: now },
            });
          }
        } else if (col.name === 'branches' && snapDoc.id === MAIN_BRANCH_ID) {
          // Ensure main branch always stays valid
          payload.isMainBranch = true;
        }

        wb.set(scopedDoc(db, col.name, snapDoc.id, targetBusinessId), payload);
      }

      try {
        await wb.commit();
        copiedCount += chunk.length;
        countsByCollection[col.name] += chunk.length;
      } catch (err) {
        // Fallback row-by-row so one unexpected legacy doc doesn't block all others
        for (const snapDoc of chunk) {
          try {
            const raw = snapDoc.data() as DocumentData;
            const payload: Record<string, unknown> = { ...raw };
            payload[col.actorUidField] = actorUid;
            for (const tf of col.createTimeFields) payload[tf] = serverTimestamp();
            if (col.name === 'shifts') {
              delete payload.closedAt;
              payload.status = 'open';
            } else if (col.name === 'sales') {
              payload.status = 'completed';
            } else if (col.name === 'purchaseOrders') {
              delete payload.receivedAt;
              if (payload.status !== 'draft' && payload.status !== 'ordered') {
                payload.status = 'ordered';
              }
            } else if (col.name === 'prescriptions') {
              if (payload.status !== 'pending' && payload.status !== 'verified') {
                payload.status = 'pending';
              }
            }
            await setDoc(scopedDoc(db, col.name, snapDoc.id, targetBusinessId), payload);
            copiedCount++;
            countsByCollection[col.name]++;
          } catch (rowErr) {
            warnings.push(
              `${col.label} [${snapDoc.id}]: ${
                rowErr instanceof Error ? rowErr.message : 'write failed'
              }`
            );
          }
        }
        if (err instanceof Error && chunk.length > 0 && countsByCollection[col.name] === 0) {
          warnings.push(`${col.label} batch note: ${err.message}`);
        }
      }
    }

    completedSteps++;
  }

  // Pass 2: Restore closed shifts, refunded/returned sales, received POs, dispensed Rx
  onProgress?.({
    phase: 'restoring',
    label: `Restoring ${pendingStatusRestores.length} record status(es)…`,
    completedSteps,
    totalSteps,
  });

  for (let i = 0; i < pendingStatusRestores.length; i += 200) {
    const chunk = pendingStatusRestores.slice(i, i + 200);
    const wb = writeBatch(db);
    for (const item of chunk) {
      wb.update(scopedDoc(db, item.colName, item.docId, targetBusinessId), item.patch);
    }
    try {
      await wb.commit();
      restoredCount += chunk.length;
    } catch {
      for (const item of chunk) {
        try {
          await updateDoc(scopedDoc(db, item.colName, item.docId, targetBusinessId), item.patch);
          restoredCount++;
        } catch (err) {
          warnings.push(
            `Status restore ${item.colName}/${item.docId}: ${
              err instanceof Error ? err.message : 'error'
            }`
          );
        }
      }
    }
  }
  completedSteps++;

  // Pass 3: Optionally copy operational store settings while keeping destination name & industryId
  if (copySettings) {
    onProgress?.({
      phase: 'settings',
      label: 'Copying operational store settings…',
      completedSteps,
      totalSteps,
    });
    try {
      const srcSnap = await getDoc(scopedDoc(db, 'settings', 'store', sourceBusinessId));
      const destSnap = await getDoc(scopedDoc(db, 'settings', 'store', targetBusinessId));
      if (srcSnap.exists()) {
        const srcData = srcSnap.data() as Record<string, unknown>;
        const destData = destSnap.exists() ? (destSnap.data() as Record<string, unknown>) : {};
        const merged: Record<string, unknown> = {
          pharmacyName: destData.pharmacyName || srcData.pharmacyName || 'General Retail Shop',
          industryId: destData.industryId || 'other',
          branchName: destData.branchName || srcData.branchName || 'Main Branch',
          phone: srcData.phone || destData.phone || '+254 700 000 000',
          address: srcData.address || destData.address || 'Nairobi, Kenya',
          currency: 'KES',
          defaultVatRate: typeof srcData.defaultVatRate === 'number' ? srcData.defaultVatRate : 16,
          lowStockDefaultThreshold:
            typeof srcData.lowStockDefaultThreshold === 'number'
              ? srcData.lowStockDefaultThreshold
              : 15,
          expiryAlertDays:
            typeof srcData.expiryAlertDays === 'number' ? srcData.expiryAlertDays : 90,
          updatedByUid: actorUid,
          updatedAt: serverTimestamp(),
        };

        for (const key of OPERATIONAL_SETTINGS_KEYS) {
          if (srcData[key] !== undefined) {
            merged[key] = srcData[key];
          }
        }
        // Always keep destination's own trading name & industryId
        if (destData.pharmacyName) merged.pharmacyName = destData.pharmacyName;
        if (destData.industryId) merged.industryId = destData.industryId;
        if (destData.branchName) merged.branchName = destData.branchName;

        await setDoc(scopedDoc(db, 'settings', 'store', targetBusinessId), merged);
        settingsCopied = true;
      }
    } catch (err) {
      warnings.push(
        `Could not copy store settings: ${err instanceof Error ? err.message : 'permission error'}`
      );
    }
    completedSteps++;
  }

  // Pass 4: Optional Move mode — clear source operational records ONLY when zero warnings occurred
  if (moveAndClearSource) {
    if (warnings.length > 0) {
      warnings.push(
        'Source business was NOT cleared because some items reported warnings. Verify destination data first.'
      );
    } else {
      onProgress?.({
        phase: 'clearing',
        label: 'Clearing copied records from source business…',
        completedSteps,
        totalSteps,
      });
      // Delete in reverse dependency order
      for (const col of [...TRANSFER_COLLECTIONS].reverse()) {
        const docs = sourceDocsByCollection.get(col.name) || [];
        for (let i = 0; i < docs.length; i += 350) {
          const chunk = docs.slice(i, i + 350);
          const wb = writeBatch(db);
          for (const d of chunk) {
            wb.delete(d.ref);
          }
          try {
            await wb.commit();
            deletedFromSourceCount += chunk.length;
          } catch (err) {
            warnings.push(
              `Could not clear source ${col.label}: ${err instanceof Error ? err.message : 'error'}`
            );
          }
        }
      }
    }
    completedSteps++;
  }

  // Record audit trail on destination business
  try {
    const safeRole = ['admin', 'pharmacist', 'accountant', 'cashier'].includes(actorRole)
      ? actorRole
      : 'admin';
    await setDoc(scopedDoc(db, 'auditLogs', generateDocId('log'), targetBusinessId), {
      action: moveAndClearSource ? 'business_operations_moved' : 'business_operations_copied',
      category: 'settings',
      summary: sanitizeString(
        `${moveAndClearSource ? 'Moved' : 'Copied'} ${copiedCount} record(s) from ${sourceBusinessId} (${skippedCount} skipped)`,
        240
      ),
      details: sanitizeString(
        `Settings copied: ${settingsCopied ? 'yes' : 'no'} · Statuses restored: ${restoredCount} · Source cleared: ${deletedFromSourceCount} · Warnings: ${warnings.length}`,
        400
      ),
      actorUid,
      actorName: sanitizeString(actorName || 'Admin', BLUEPRINT_LIMITS.displayNameMax),
      actorRole: safeRole,
      createdAt: serverTimestamp(),
    });
  } catch {
    // Non-critical
  }

  onProgress?.({
    phase: 'done',
    label: 'Transfer complete',
    completedSteps: totalSteps,
    totalSteps,
  });

  return {
    copiedCount,
    skippedCount,
    restoredCount,
    deletedFromSourceCount,
    settingsCopied,
    countsByCollection,
    warnings,
  };
}
