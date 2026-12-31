# Security Specification — BlueCross Chemist POS

## 1. Data Invariants
1. **Verified Identity**: Only Google-authenticated users with `email_verified == true` may interact with any endpoint.
2. **No Self-Assigned Privileges**: A user registering their own `staff/{uid}` profile (unless matching the verified bootstrap owner email `revivalthuranira@gmail.com`) can only register with `role == 'cashier'` and `active == false`, preventing unauthorized access until an Admin activates them.
3. **Immutable Ownership & Timestamps**: `createdByUid`, `cashierUid`, `staffUid`, `performedByUid`, and `createdAt` / `openedAt` are immutable after creation and validated against `request.auth.uid` and `request.time`.
4. **Role Tiering**:
   - `admin`: Full store configuration, multi-branch setup, staff role management, product/supplier/PO management, refunds, stock adjustments, and audit log oversight.
   - `pharmacist`: Clinical Rx verification, patient profiles, product & batch management, PO & partial delivery receiving, supplier payments, inter-branch stock transfers, stock write-offs, POS checkout, shifts.
   - `cashier`: POS checkout (reading products/batches/patients/Rx/branches, decrementing batch qty on checkout, awarding/redeeming customer loyalty points, marking verified Rx dispensed, opening/closing own shift, creating sales). Cannot alter store settings, staff roles, delete records, create branch transfers, or adjust wastage stock.
5. **Terminal State Locking**: Closed shifts (`status == 'closed'`), cancelled/dispensed prescriptions, fully received/cancelled POs, and refunded sales cannot be mutated back or tampered with (except Admin-level refund auditing on sales).
6. **Referential Integrity & Append-Only Ledgers**: Sales require an existing `shifts/{shiftId}`; batches require an existing `products/{productId}`; prescriptions require an existing `patients/{patientId}`; purchase orders & supplier payments require an existing `suppliers/{supplierId}`; stock adjustments and branch transfers require existing `products/{productId}` and `batches/{batchId}`. `auditLogs`, `stockAdjustments`, and `branchTransfers` are strictly append-only.
7. **Subscription Verification & Multi-Tenant Enforcement**: SaaS subscriptions support Standard (KSh 950/mo, KSh 8,000/yr) and Premium (KSh 1,350/mo, KSh 10,000/yr) with optional multi-year cycles configured by the Super Admin. Multi-business workspaces isolate store settings, inventory, sales, patients, and billing under `/businesses/{businessId}/*`, while preserving legacy root pharmacy records for `default_pharmacy`. Payment activation, duplicate receipt checks, feature entitlements, and Super Admin tenant management execute behind verified Firebase ID token validation on server APIs (`revivalthuranira@gmail.com` for Super Admin operations).

## 2. Dirty Dozen Attack Payloads (Must Return PERMISSION_DENIED)
1. **Unauthenticated Read**: Read `/products/prod_1` with `auth == null`.
2. **Unverified Email Spoof**: Write `/staff/user1` with `auth.token.email == 'revivalthuranira@gmail.com'` and `email_verified == false`.
3. **Self-Admin Escalation**: Create `/staff/attacker` with `{ uid: 'attacker', role: 'admin', active: true }` as non-bootstrap user.
4. **Role Tampering Update**: Cashier updates own `/staff/cashier1` setting `role: 'admin'`.
5. **Shadow Field Injection**: Create `/products/prod_shadow` with valid fields plus `{ isVerifiedOverride: true }`.
6. **ID Poisoning**: Create `/products/` with doc ID exceeding 128 chars or containing `$` / spaces.
7. **Timestamp Forgery**: Create `/sales/sale_1` with `createdAt` set to a past client timestamp instead of `request.time`.
8. **Cashier Stock Write-Off**: Cashier attempts to create `/stockAdjustments/adj_1` (`qtyDelta: -100`).
9. **Closed Shift Reopen**: Cashier attempts to update `/shifts/shift_closed` from `status: 'closed'` back to `'open'`.
10. **Sale Tampering**: Cashier attempts to update `grandTotal` on completed `/sales/sale_1`.
11. **Orphan Batch Creation**: Pharmacist creates `/batches/batch_orphan` pointing to non-existent `productId: 'fake_999'`.
12. **PII Scraping by Inactive User**: Inactive staff user (`active: false`) attempts to read `/patients/pat_1`.
