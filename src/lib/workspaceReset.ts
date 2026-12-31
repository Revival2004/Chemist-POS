import {
  collection,
  deleteDoc,
  doc,
  getDocs,
  writeBatch,
} from 'firebase/firestore';
import { auth, db } from './firebase';
import { clearAllOfflineStorage } from './offlineCache';
import { clearAllSessionProgress } from './sessionProgress';

const LISTABLE_COLLECTIONS = [
  'sales',
  'shifts',
  'batches',
  'products',
  'patients',
  'prescriptions',
  'expenses',
  'dailyClosures',
  'suppliers',
  'purchaseOrders',
  'supplierPayments',
  'stockAdjustments',
  'branches',
  'branchTransfers',
  'notifications',
  'mpesaTransactions',
  'billingInvoices',
  'auditLogs',
  'staffInvites',
] as const;

const SCOPED_SUBCOLLECTIONS = [
  'sales',
  'shifts',
  'batches',
  'products',
  'patients',
  'prescriptions',
  'expenses',
  'dailyClosures',
  'suppliers',
  'purchaseOrders',
  'supplierPayments',
  'stockAdjustments',
  'branches',
  'branchTransfers',
  'notifications',
  'mpesaTransactions',
  'billingInvoices',
  'auditLogs',
] as const;

export interface WorkspaceWipeResult {
  deletedDocs: number;
  serverReset: boolean;
  warnings: string[];
}

async function deleteCollectionRefDocs(
  colRef: ReturnType<typeof collection>,
  excludeDocIds: string[] = []
): Promise<number> {
  const snap = await getDocs(colRef);
  const targets = snap.docs.filter((d) => !excludeDocIds.includes(d.id));
  if (targets.length === 0) return 0;

  let deleted = 0;
  for (let i = 0; i < targets.length; i += 400) {
    const chunk = targets.slice(i, i + 400);
    const wb = writeBatch(db);
    for (const d of chunk) {
      wb.delete(d.ref);
    }
    await wb.commit();
    deleted += chunk.length;
  }
  return deleted;
}

export async function wipeSuperAdminWorkspaceData(superAdminUid: string): Promise<WorkspaceWipeResult> {
  let deletedDocs = 0;
  const warnings: string[] = [];

  for (const colName of LISTABLE_COLLECTIONS) {
    try {
      deletedDocs += await deleteCollectionRefDocs(collection(db, colName));
    } catch (err) {
      warnings.push(
        `Skipped ${colName}: ${err instanceof Error ? err.message : 'permission or network error'}`
      );
    }
  }

  // Delete all subcollections and documents under /businesses/*
  try {
    const bizSnap = await getDocs(collection(db, 'businesses'));
    for (const bizDoc of bizSnap.docs) {
      for (const subCol of SCOPED_SUBCOLLECTIONS) {
        try {
          deletedDocs += await deleteCollectionRefDocs(
            collection(db, 'businesses', bizDoc.id, subCol)
          );
        } catch {
          // Ignore empty or unreadable subcollections
        }
      }
      for (const [subCol, docId] of [
        ['settings', 'store'],
        ['subscriptions', 'current'],
      ] as const) {
        try {
          await deleteDoc(doc(db, 'businesses', bizDoc.id, subCol, docId));
          deletedDocs += 1;
        } catch {
          // Ignore missing singleton docs
        }
      }
      try {
        await deleteDoc(bizDoc.ref);
        deletedDocs += 1;
      } catch {
        // Ignore if already deleted
      }
    }
  } catch (err) {
    warnings.push(
      `Skipped businesses: ${err instanceof Error ? err.message : 'permission or network error'}`
    );
  }

  // Delete secondary staff profiles (keep Super Admin account active)
  try {
    deletedDocs += await deleteCollectionRefDocs(collection(db, 'staff'), [superAdminUid]);
  } catch (err) {
    warnings.push(`Skipped staff: ${err instanceof Error ? err.message : 'error'}`);
  }

  // Delete fixed singleton/owner-scoped documents
  const singletonTargets: Array<[string, string]> = [
    ['settings', 'store'],
    ['subscriptions', 'current'],
    ['mpesaConfigs', superAdminUid],
    ['etimsConfigs', superAdminUid],
    ['platformConfig', 'pricing'],
  ];
  for (const [colName, docId] of singletonTargets) {
    try {
      await deleteDoc(doc(db, colName, docId));
      deletedDocs += 1;
    } catch {
      // Document may not exist; safe to ignore
    }
  }

  // Reset server billing ledger for Super Admin
  let serverReset = false;
  try {
    const token = await auth.currentUser?.getIdToken();
    if (token) {
      const res = await fetch('/api/super-admin/workspace/reset', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
      });
      serverReset = res.ok;
    }
  } catch {
    warnings.push('Server billing ledger reset could not be reached.');
  }

  // Clear browser local caches, offline queue, and session progress
  clearAllOfflineStorage();
  clearAllSessionProgress();

  return {
    deletedDocs,
    serverReset,
    warnings,
  };
}
