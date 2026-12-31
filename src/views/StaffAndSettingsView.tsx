import React, { useEffect, useMemo, useState } from 'react';
import { deleteDoc, doc, serverTimestamp, setDoc, Timestamp, updateDoc } from 'firebase/firestore';
import {
  AlertTriangle,
  Award,
  BookOpen,
  Building2,
  Check,
  Copy,
  CreditCard,
  Database,
  Download,
  Eye,
  EyeOff,
  FileCheck,
  Mail,
  Moon,
  Palette,
  Plus,
  Power,
  Save,
  Search,
  Send,
  Shield,
  Smartphone,
  Store,
  Sun,
  Trash2,
  Type,
  UserCheck,
  UserPlus,
  X,
} from 'lucide-react';
import {
  downloadExcelCsv,
  formatTimestamp,
  generateDocId,
  logAuditEvent,
  MAIN_BRANCH_ID,
  sanitizeProductPhotoUrl,
  sanitizeString,
} from '../lib/clinical';
import { auth, BOOTSTRAP_ADMIN_EMAIL, db, handleFirestoreError, OperationType } from '../lib/firebase';
import { isNetworkOrOfflineError, OfflineQueuedOp } from '../lib/offlineCache';
import { getActiveTenantBusinessId, isRootLegacyBusiness, scopedDoc } from '../lib/tenantScope';
import { seedSamplePharmacyData } from '../lib/seedData';
import { useSessionState } from '../lib/sessionProgress';
import { MpesaApiGuideModal } from '../components/MpesaApiGuideModal';
import { authorizeBranchCreationApi } from '../lib/billingApi';
import {
  getPlanSpec,
  hasFeatureAccess,
  isSubscriptionOperational,
  SUPER_ADMIN_EMAIL,
} from '../lib/subscriptionPolicy';
import { wipeSuperAdminWorkspaceData } from '../lib/workspaceReset';
import { isValidKraPin, normalizeKraPin } from '../lib/etims';
import { ProductCameraCapture } from '../components/ProductCameraCapture';
import { PlanUpgradeGate } from '../components/PlanUpgradeGate';
import { ColorThemePicker } from '../components/ColorThemePicker';
import { GoogleSheetsPanel } from '../components/GoogleSheetsPanel';
import type { RealtimeSheetsController } from '../hooks/useRealtimeSheetsSync';
import { type ColorThemeId, getColorThemeOption } from '../lib/colorThemes';
import { getIndustryPreviewSample, resolveIndustryDefinition } from '../lib/industryRegistry';
import { PWAInstallButton } from '../components/PWAInstallButton';
import {
  AuditLogCategory,
  AuditLogEntry,
  BLUEPRINT_LIMITS,
  Branch,
  BusinessAccount,
  EtimsConfig,
  Expense,
  FontSizePreference,
  FontStylePreference,
  InventoryBatch,
  MpesaDarajaConfig,
  Patient,
  Product,
  Sale,
  StaffInvite,
  StaffMember,
  StaffRole,
  StoreSettings,
  SubscriptionPlan,
} from '../types/pharmacy';

interface StaffAndSettingsViewProps {
  staff: StaffMember;
  staffList: StaffMember[];
  staffInvites: StaffInvite[];
  settings: StoreSettings;
  mpesaConfig: MpesaDarajaConfig | null;
  etimsConfig: EtimsConfig | null;
  branches?: Branch[];
  auditLogs?: AuditLogEntry[];
  hasCatalogData: boolean;
  darkMode: boolean;
  colorTheme?: ColorThemeId;
  fontSize: FontSizePreference;
  fontStyle: FontStylePreference;
  isOffline?: boolean;
  onToggleDarkMode: () => void;
  onChangeColorTheme?: (theme: ColorThemeId) => void;
  onChangeFontSize: (size: FontSizePreference) => void;
  onChangeFontStyle: (style: FontStylePreference) => void;
  subscription: SubscriptionPlan | null;
  onOpenBilling: () => void;
  onQueueOfflineOp?: (op: OfflineQueuedOp) => void;
  onWorkspaceReset?: () => void;
  onNavigate?: (tab: 'prescriptions' | 'patients' | 'suppliers' | 'shifts') => void;
  onNotify: (msg: string, tone?: 'success' | 'error' | 'info') => void;
  activeBusinessId?: string;
  businessesList?: BusinessAccount[];
  products?: Product[];
  batches?: InventoryBatch[];
  sales?: Sale[];
  patients?: Patient[];
  expenses?: Expense[];
  sheetsRealtime?: RealtimeSheetsController;
}

const FONT_SIZE_OPTIONS: Array<{ id: FontSizePreference; label: string; scale: string }> = [
  { id: 'compact', label: 'Compact', scale: '90%' },
  { id: 'standard', label: 'Standard', scale: '100%' },
  { id: 'large', label: 'Large', scale: '110%' },
  { id: 'xlarge', label: 'Extra Large', scale: '120%' },
];

const FONT_STYLE_OPTIONS: Array<{
  id: FontStylePreference;
  label: string;
  subtitle: string;
  previewFont: string;
}> = [
  {
    id: 'clinical',
    label: 'Clinical Sans',
    subtitle: 'Plus Jakarta + DM Sans',
    previewFont: '"Plus Jakarta Sans", sans-serif',
  },
  {
    id: 'modern',
    label: 'Modern Inter',
    subtitle: 'Clean UI Sans',
    previewFont: '"Inter", sans-serif',
  },
  {
    id: 'editorial',
    label: 'Editorial Serif',
    subtitle: 'Lora + DM Sans',
    previewFont: '"Lora", Georgia, serif',
  },
  {
    id: 'geometric',
    label: 'Geometric Bold',
    subtitle: 'Space Grotesk + Inter',
    previewFont: '"Space Grotesk", sans-serif',
  },
];

const BLANK_DARAJA = (uid: string): MpesaDarajaConfig => ({
  uid,
  stkEnabled: false,
  darajaEnv: 'sandbox',
  transactionType: 'CustomerPayBillOnline',
  shortCode: '',
  tillNumber: '',
  consumerKey: '',
  consumerSecret: '',
  passkey: '',
  callbackUrl: '',
});

const BLANK_ETIMS = (uid: string, kraPin?: string): EtimsConfig => ({
  uid,
  etimsEnabled: false,
  etimsEnv: 'sandbox',
  tin: normalizeKraPin(kraPin || ''),
  bhfId: '00',
  deviceSerial: '',
  scuId: '',
  cmcKey: '',
  autoSubmitOnSale: true,
});

export const StaffAndSettingsView: React.FC<StaffAndSettingsViewProps> = ({
  staff,
  staffList,
  staffInvites,
  settings,
  mpesaConfig,
  etimsConfig,
  branches = [],
  auditLogs = [],
  hasCatalogData,
  darkMode,
  colorTheme = 'auto',
  fontSize,
  fontStyle,
  isOffline = false,
  onToggleDarkMode,
  onChangeColorTheme,
  onChangeFontSize,
  onChangeFontStyle,
  subscription,
  onOpenBilling,
  onQueueOfflineOp,
  onWorkspaceReset,
  onNavigate,
  onNotify,
  activeBusinessId,
  businessesList = [],
  products = [],
  batches = [],
  sales = [],
  patients = [],
  expenses = [],
  sheetsRealtime,
}) => {
  const activeIndustry = resolveIndustryDefinition(settings.industryId);
  const isPharmacy = activeIndustry.id === 'pharmacy';
  const previewSample = getIndustryPreviewSample(activeIndustry.id);

  // Personal Profile Name & Photo (editable by every staff member independently of Business Name)
  const [personalName, setPersonalName] = useSessionState<string>('settings_personal_name', staff.displayName);
  const [personalNameDirty, setPersonalNameDirty] = useSessionState<boolean>('settings_personal_name_dirty', false);
  const [personalPhotoUrl, setPersonalPhotoUrl] = useState<string>(() => sanitizeProductPhotoUrl(staff.photoUrl));
  const [personalPhotoDirty, setPersonalPhotoDirty] = useState(false);
  const [savingPersonalName, setSavingPersonalName] = useState(false);

  const [form, setForm] = useSessionState<StoreSettings>('settings_store_form', () => ({ ...settings }));
  const [formDirty, setFormDirty] = useSessionState<boolean>('settings_store_dirty', false);
  const [savingSettings, setSavingSettings] = useState(false);
  const [seeding, setSeeding] = useState(false);

  // Per-user M-Pesa Daraja credentials (blank by default)
  const [daraja, setDaraja] = useSessionState<MpesaDarajaConfig>(
    'settings_daraja_form',
    () => mpesaConfig || BLANK_DARAJA(staff.uid)
  );
  const [darajaDirty, setDarajaDirty] = useSessionState<boolean>('settings_daraja_dirty', false);
  const [savingDaraja, setSavingDaraja] = useState(false);
  const [mpesaGuideOpen, setMpesaGuideOpen] = useState(false);
  const [showSecrets, setShowSecrets] = useSessionState<boolean>('settings_daraja_show_secrets', false);

  // Per-user KRA eTIMS (OSCU/VSCU) credentials
  const [etims, setEtims] = useSessionState<EtimsConfig>(
    'settings_etims_form',
    () => etimsConfig || BLANK_ETIMS(staff.uid, settings.kraPin)
  );
  const [etimsDirty, setEtimsDirty] = useSessionState<boolean>('settings_etims_dirty', false);
  const [savingEtims, setSavingEtims] = useState(false);
  const [testingEtims, setTestingEtims] = useState(false);
  const [showEtimsSecret, setShowEtimsSecret] = useState(false);
  const [etimsTestStatus, setEtimsTestStatus] = useState<{
    ok: boolean;
    message: string;
  } | null>(null);

  // Pre-Approved Staff Onboarding Invite Form
  const [inviteOpen, setInviteOpen] = useSessionState<boolean>('settings_invite_open', false);
  const [inviteName, setInviteName] = useSessionState<string>('settings_invite_name', '');
  const [inviteEmail, setInviteEmail] = useSessionState<string>('settings_invite_email', '');
  const [inviteRole, setInviteRole] = useSessionState<StaffRole>('settings_invite_role', 'cashier');
  const [inviteLicense, setInviteLicense] = useSessionState<string>('settings_invite_license', '');
  const [creatingInvite, setCreatingInvite] = useState(false);
  const [copiedCode, setCopiedCode] = useState<string | null>(null);
  const [emailServerActive, setEmailServerActive] = useState(false);
  const [emailProviderName, setEmailProviderName] = useState<'smtp' | 'resend' | 'none'>('none');
  const [sendingTestEmail, setSendingTestEmail] = useState(false);
  const [testEmailStatus, setTestEmailStatus] = useState<{ ok: boolean; message: string } | null>(null);
  const [lastCreatedInvite, setLastCreatedInvite] = useSessionState<{
    code: string;
    email: string;
    url: string;
    emailSent: boolean;
  } | null>('settings_last_created_invite', null);

  const [settingsSearch, setSettingsSearch] = useState('');
  const [emailSearch, setEmailSearch] = useSessionState<string>('settings_email_search', '');
  const [emailFilter, setEmailFilter] = useSessionState<'all' | 'active' | 'pending' | 'revoked'>(
    'settings_email_filter',
    'all'
  );
  const [copiedEmail, setCopiedEmail] = useState<string | null>(null);
  const [resendingCode, setResendingCode] = useState<string | null>(null);

  // Branch Management State
  const [branchModalOpen, setBranchModalOpen] = useState(false);
  const [editingBranch, setEditingBranch] = useState<Branch | null>(null);
  const [branchNameInput, setBranchNameInput] = useState('');
  const [branchCodeInput, setBranchCodeInput] = useState('');
  const [branchPhoneInput, setBranchPhoneInput] = useState('');
  const [branchAddressInput, setBranchAddressInput] = useState('');
  const [branchKraInput, setBranchKraInput] = useState('');
  const [branchPpbInput, setBranchPpbInput] = useState('');
  const [branchIsMain, setBranchIsMain] = useState(false);
  const [savingBranch, setSavingBranch] = useState(false);

  // Audit Log Filters
  const [auditSearch, setAuditSearch] = useSessionState<string>('settings_audit_search', '');
  const [auditCategory, setAuditCategory] = useSessionState<'all' | AuditLogCategory>(
    'settings_audit_category',
    'all'
  );

  // Super Admin Data Wipe Modal & Asset Links State
  const [wipeConfirmOpen, setWipeConfirmOpen] = useState(false);
  const [wipeConfirmText, setWipeConfirmText] = useState('');
  const [wipingWorkspace, setWipingWorkspace] = useState(false);

  useEffect(() => {
    if (!personalNameDirty) {
      setPersonalName(staff.displayName);
    }
  }, [staff.displayName, personalNameDirty, setPersonalName]);

  useEffect(() => {
    if (!personalPhotoDirty) {
      setPersonalPhotoUrl(sanitizeProductPhotoUrl(staff.photoUrl));
    }
  }, [staff.photoUrl, personalPhotoDirty]);

  useEffect(() => {
    if (!formDirty) {
      setForm({ ...settings });
    }
  }, [settings, formDirty, setForm]);

  useEffect(() => {
    if (!darajaDirty) {
      setDaraja(mpesaConfig || BLANK_DARAJA(staff.uid));
    }
  }, [mpesaConfig, staff.uid, darajaDirty, setDaraja]);

  useEffect(() => {
    if (!etimsDirty) {
      setEtims(etimsConfig || BLANK_ETIMS(staff.uid, settings.kraPin));
    }
  }, [etimsConfig, staff.uid, settings.kraPin, etimsDirty, setEtims]);

  useEffect(() => {
    fetch('/api/email/config')
      .then((r) => r.json())
      .then((d: { configured?: boolean; provider?: 'smtp' | 'resend' | 'none' }) => {
        setEmailServerActive(Boolean(d.configured));
        setEmailProviderName(d.provider || 'none');
      })
      .catch(() => {
        setEmailServerActive(false);
        setEmailProviderName('none');
      });
  }, []);

  const handleSendTestEmail = async () => {
    const target = (form.autoReportEmail || staff.email || '').trim().toLowerCase();
    if (!target || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(target)) {
      setTestEmailStatus({ ok: false, message: 'Enter a valid email address first.' });
      return;
    }
    setSendingTestEmail(true);
    setTestEmailStatus(null);
    try {
      const res = await fetch('/api/email/send', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          to: target,
          subject: `${settings.pharmacyName} — Email Configuration Test`,
          text: `Hello ${staff.displayName},\n\nThis is a test email confirming that transactional email sending is working properly for ${settings.pharmacyName} (${settings.branchName}).\n\nSent at: ${new Date().toLocaleString()}`,
          brandName: settings.pharmacyName,
          brandSubtitle: settings.branchName,
          logoUrl: sanitizeProductPhotoUrl(settings.logoUrl),
        }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        sent?: boolean;
        provider?: string;
        error?: string;
        message?: string;
      };
      if (data.sent) {
        setTestEmailStatus({
          ok: true,
          message: `Test email sent to ${target} via ${(data.provider || 'server').toUpperCase()}.`,
        });
        onNotify(`Test email sent to ${target}.`, 'success');
      } else {
        setTestEmailStatus({
          ok: false,
          message: data.error || data.message || 'Email delivery failed.',
        });
      }
    } catch {
      setTestEmailStatus({ ok: false, message: 'Could not reach email service.' });
    } finally {
      setSendingTestEmail(false);
    }
  };

  const isSuperAdmin = staff.email.toLowerCase() === SUPER_ADMIN_EMAIL.toLowerCase();
  const isAdmin =
    staff.role === 'admin' ||
    staff.email.toLowerCase() === BOOTSTRAP_ADMIN_EMAIL.toLowerCase();

  const planSpec = subscription ? getPlanSpec(subscription.plan) : getPlanSpec('basic');
  const isSubActive = subscription ? isSubscriptionOperational(subscription) : true;
  const canUseMultiBranch = subscription ? hasFeatureAccess(subscription, 'multi_branch') : true;
  const canUseLoyalty = subscription ? hasFeatureAccess(subscription, 'customer_loyalty') : true;

  const onboardedDirectory = useMemo(() => {
    type DirectoryRow = {
      key: string;
      email: string;
      displayName: string;
      role: StaffRole;
      ppbLicense?: string;
      statusLabel: string;
      statusGroup: 'active' | 'pending' | 'revoked';
      sourceLabel: string;
      inviteCode?: string;
      invite?: StaffInvite;
      dateLabel: string;
    };

    const byEmail = new Map<string, DirectoryRow>();

    for (const member of staffList) {
      const emailLower = (member.email || '').trim().toLowerCase();
      if (!emailLower) continue;
      byEmail.set(emailLower, {
        key: `staff:${member.uid}`,
        email: member.email,
        displayName: member.displayName,
        role: member.role,
        ppbLicense: member.ppbLicense,
        statusLabel: member.active ? 'Active Staff' : 'Pending Approval',
        statusGroup: member.active ? 'active' : 'pending',
        sourceLabel: member.inviteCode ? `Invite ${member.inviteCode}` : 'Signed-in Account',
        inviteCode: member.inviteCode,
        dateLabel: formatTimestamp(member.updatedAt || member.createdAt),
      });
    }

    for (const inv of staffInvites) {
      const emailLower = (inv.email || '').trim().toLowerCase();
      if (!emailLower) continue;
      const existing = byEmail.get(emailLower);
      if (existing) {
        if (!existing.inviteCode) existing.inviteCode = inv.inviteCode;
        if (inv.status === 'pending' && existing.statusGroup === 'pending') {
          existing.invite = inv;
          existing.statusLabel = 'Invited (Pending)';
        }
        continue;
      }

      const statusGroup: 'active' | 'pending' | 'revoked' =
        inv.status === 'revoked' ? 'revoked' : inv.status === 'claimed' ? 'active' : 'pending';
      const statusLabel =
        inv.status === 'claimed'
          ? 'Onboarded (Claimed)'
          : inv.status === 'revoked'
          ? 'Revoked'
          : 'Invited (Pending)';

      byEmail.set(emailLower, {
        key: `inv:${inv.inviteCode}`,
        email: inv.email,
        displayName: inv.displayName,
        role: inv.role,
        ppbLicense: inv.ppbLicense,
        statusLabel,
        statusGroup,
        sourceLabel: `Invite ${inv.inviteCode}`,
        inviteCode: inv.inviteCode,
        invite: inv.status === 'pending' ? inv : undefined,
        dateLabel: formatTimestamp(inv.updatedAt || inv.createdAt),
      });
    }

    const q = emailSearch.trim().toLowerCase();
    const all = Array.from(byEmail.values()).sort((a, b) => a.email.localeCompare(b.email));
    const filtered = all.filter((row) => {
      if (emailFilter !== 'all' && row.statusGroup !== emailFilter) return false;
      if (!q) return true;
      return (
        row.email.toLowerCase().includes(q) ||
        row.displayName.toLowerCase().includes(q) ||
        row.role.toLowerCase().includes(q) ||
        (row.inviteCode || '').toLowerCase().includes(q)
      );
    });

    return {
      allCount: all.length,
      activeCount: all.filter((r) => r.statusGroup === 'active').length,
      pendingCount: all.filter((r) => r.statusGroup === 'pending').length,
      rows: filtered,
      allRows: all,
    };
  }, [staffList, staffInvites, emailSearch, emailFilter]);

  const sanitizeStoreSettingsPayload = (sourceForm: StoreSettings): StoreSettings => {
    const cleanBusinessName = sanitizeString(
      sourceForm.pharmacyName.trim(),
      BLUEPRINT_LIMITS.pharmacyNameMax
    );
    if (!cleanBusinessName) {
      throw new Error(isPharmacy ? 'Business / Pharmacy Name cannot be empty.' : 'Business Name cannot be empty.');
    }
    const cleanReportEmail = sanitizeString(
      (sourceForm.autoReportEmail || '').trim().toLowerCase(),
      BLUEPRINT_LIMITS.emailMax
    );
    const rawTime = String(sourceForm.autoReportTime || '20:00').trim();
    const validTime = /^\d{2}:\d{2}$/.test(rawTime) ? rawTime : '20:00';
    const goalVal = Math.max(0, Math.min(100000000, Number(sourceForm.dailyRevenueGoal) || 0));

    const silverMin = Math.max(0, Math.min(100000000, Number(sourceForm.loyaltyTierSilverThreshold ?? 10000)));
    const goldMin = Math.max(silverMin, Math.min(100000000, Number(sourceForm.loyaltyTierGoldThreshold ?? 50000)));

    const resolvedIndustryId = sourceForm.industryId || settings.industryId || 'pharmacy';
    return {
      pharmacyName: cleanBusinessName,
      industryId: resolvedIndustryId,
      branchName: sanitizeString(sourceForm.branchName || 'Main Branch', BLUEPRINT_LIMITS.branchNameMax),
      phone: sanitizeString(sourceForm.phone || '+254 700 000 000', BLUEPRINT_LIMITS.phoneMax),
      address: sanitizeString(sourceForm.address || 'Nairobi, Kenya', BLUEPRINT_LIMITS.addressMax),
      kraPin: sanitizeString(sourceForm.kraPin || '', BLUEPRINT_LIMITS.kraPinMax),
      ppbLicense: sanitizeString(sourceForm.ppbLicense || '', BLUEPRINT_LIMITS.ppbLicenseMax),
      logoUrl: sanitizeProductPhotoUrl(sourceForm.logoUrl),
      currency: 'KES',
      defaultVatRate: Math.max(0, Math.min(50, Number(sourceForm.defaultVatRate) || 0)),
      mpesaPaybill: sanitizeString(sourceForm.mpesaPaybill || '', 30),
      mpesaTill: sanitizeString(sourceForm.mpesaTill || '', 30),
      receiptFooter: sanitizeString(sourceForm.receiptFooter || '', BLUEPRINT_LIMITS.receiptFooterMax),
      lowStockDefaultThreshold: Math.max(0, Number(sourceForm.lowStockDefaultThreshold) || 10),
      expiryAlertDays: Math.max(1, Math.min(365, Number(sourceForm.expiryAlertDays) || 90)),
      dailyRevenueGoal: goalVal,
      autoEmailReportsEnabled: Boolean(sourceForm.autoEmailReportsEnabled),
      autoReportEmail: cleanReportEmail,
      autoReportCadence:
        sourceForm.autoReportCadence === 'daily_scheduled' || sourceForm.autoReportCadence === 'both'
          ? sourceForm.autoReportCadence
          : 'on_eod_close',
      autoReportTime: validTime,
      businessDayEndTime: /^\d{2}:\d{2}$/.test(String(sourceForm.businessDayEndTime || ''))
        ? String(sourceForm.businessDayEndTime)
        : '23:59',
      autoPrintMpesaReceipt: sourceForm.autoPrintMpesaReceipt !== false,
      lastAutoReportDate: sanitizeString(sourceForm.lastAutoReportDate || '', 20),
      loyaltyEnabled: sourceForm.loyaltyEnabled !== false,
      loyaltyPointsPer100Kes: Math.max(0, Math.min(1000, Number(sourceForm.loyaltyPointsPer100Kes ?? 1))),
      loyaltyRedeemKesPerPoint: Math.max(0, Math.min(1000, Number(sourceForm.loyaltyRedeemKesPerPoint ?? 1))),
      loyaltyTierSilverThreshold: silverMin,
      loyaltyTierGoldThreshold: goldMin,
      etimsEnabled: Boolean(sourceForm.etimsEnabled),
      etimsBhfId: sanitizeString(sourceForm.etimsBhfId || '00', 10),
      etimsScuId: sanitizeString(sourceForm.etimsScuId || '', BLUEPRINT_LIMITS.etimsCodeMax),
      etimsEnv: sourceForm.etimsEnv === 'production' ? 'production' : 'sandbox',
      etimsAutoSubmit: sourceForm.etimsAutoSubmit !== false,
    };
  };

  const writeStoreSettingsDoc = async (sourceForm: StoreSettings) => {
    const cleanPayload = sanitizeStoreSettingsPayload(sourceForm);
    await setDoc(scopedDoc(db, 'settings', 'store'), {
      ...cleanPayload,
      updatedByUid: staff.uid,
      updatedAt: serverTimestamp(),
    });
    const activeBizId = getActiveTenantBusinessId();
    if (!isRootLegacyBusiness(activeBizId)) {
      try {
        await updateDoc(doc(db, 'businesses', activeBizId), {
          name: cleanPayload.pharmacyName,
          phone: cleanPayload.phone,
          address: cleanPayload.address,
          mainBranchName: cleanPayload.branchName,
          updatedAt: serverTimestamp(),
        });
      } catch {
        // Non-blocking business header sync
      }
    }
    setFormDirty(false);
  };

  const handleSaveIdentityNames = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanName = sanitizeString(personalName.trim(), BLUEPRINT_LIMITS.displayNameMax);
    if (!cleanName) {
      onNotify('Enter your personal / owner name.', 'error');
      return;
    }
    if (isAdmin && !form.pharmacyName.trim()) {
      onNotify(isPharmacy ? 'Enter the pharmacy / business name.' : 'Enter the business name.', 'error');
      return;
    }

    const safePhotoUrl = sanitizeProductPhotoUrl(personalPhotoUrl);

    const queueNamesOffline = () => {
      if (!onQueueOfflineOp) {
        onNotify('Offline settings queueing is unavailable right now.', 'error');
        return;
      }
      const nextSettingsPayload = isAdmin ? sanitizeStoreSettingsPayload(form) : settings;
      onQueueOfflineOp({
        id: generateDocId('qop'),
        type: 'settings_update',
        createdAtIso: new Date().toISOString(),
        settings: nextSettingsPayload,
        updatedByUid: staff.uid,
        personalDisplayName: cleanName,
        personalPhotoUrl: safePhotoUrl,
      });
      setPersonalName(cleanName);
      setPersonalNameDirty(false);
      setPersonalPhotoDirty(false);
      if (isAdmin) setFormDirty(false);
      onNotify(`Offline Mode: Saved profile "${cleanName}" locally & queued for sync.`, 'info');
    };

    if (isOffline || (typeof navigator !== 'undefined' && !navigator.onLine)) {
      queueNamesOffline();
      return;
    }

    setSavingPersonalName(true);
    try {
      await updateDoc(doc(db, 'staff', staff.uid), {
        displayName: cleanName,
        photoUrl: safePhotoUrl,
        updatedAt: serverTimestamp(),
      });
      setPersonalName(cleanName);
      setPersonalNameDirty(false);
      setPersonalPhotoUrl(safePhotoUrl);
      setPersonalPhotoDirty(false);

      if (isAdmin) {
        await writeStoreSettingsDoc(form);
        onNotify(
          `Saved Business Name "${form.pharmacyName.trim()}" and your profile.`,
          'success'
        );
      } else {
        onNotify(`Your profile name & photo have been saved.`, 'success');
      }
    } catch (error) {
      if (isNetworkOrOfflineError(error)) {
        queueNamesOffline();
      } else {
        handleFirestoreError(error, OperationType.WRITE, isAdmin ? 'settings/store' : `staff/${staff.uid}`);
      }
    } finally {
      setSavingPersonalName(false);
    }
  };

  const handleSaveSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isAdmin) {
      onNotify('Only Administrators can update store settings.', 'error');
      return;
    }

    const queueSettingsOffline = () => {
      if (!onQueueOfflineOp) {
        onNotify('Offline settings queueing is unavailable right now.', 'error');
        return;
      }
      try {
        const cleanPayload = sanitizeStoreSettingsPayload(form);
        onQueueOfflineOp({
          id: generateDocId('qop'),
          type: 'settings_update',
          createdAtIso: new Date().toISOString(),
          settings: cleanPayload,
          updatedByUid: staff.uid,
        });
        setFormDirty(false);
        onNotify('Offline Mode: Store & loyalty settings saved locally & queued for sync.', 'info');
      } catch (err) {
        onNotify(err instanceof Error ? err.message : 'Check store name before saving.', 'error');
      }
    };

    if (isOffline || (typeof navigator !== 'undefined' && !navigator.onLine)) {
      queueSettingsOffline();
      return;
    }

    setSavingSettings(true);
    try {
      await writeStoreSettingsDoc(form);
      void logAuditEvent({
        action: 'update_store_settings',
        category: 'settings',
        summary: `Updated store, tax & loyalty settings for ${form.pharmacyName}`,
        entityId: 'store',
        staff,
      });
      onNotify('Store & loyalty settings saved.', 'success');
    } catch (error) {
      if (isNetworkOrOfflineError(error)) {
        queueSettingsOffline();
      } else {
        handleFirestoreError(error, OperationType.WRITE, 'settings/store');
      }
    } finally {
      setSavingSettings(false);
    }
  };

  const persistDarajaConfig = async (nextConfig: MpesaDarajaConfig, toastMsg: string) => {
    setSavingDaraja(true);
    try {
      await setDoc(doc(db, 'mpesaConfigs', staff.uid), {
        uid: staff.uid,
        stkEnabled: Boolean(nextConfig.stkEnabled),
        darajaEnv: nextConfig.darajaEnv === 'production' ? 'production' : 'sandbox',
        transactionType:
          nextConfig.transactionType === 'CustomerBuyGoodsOnline'
            ? 'CustomerBuyGoodsOnline'
            : 'CustomerPayBillOnline',
        shortCode: sanitizeString(nextConfig.shortCode, 30),
        tillNumber: sanitizeString(nextConfig.tillNumber || '', 30),
        consumerKey: sanitizeString(nextConfig.consumerKey, BLUEPRINT_LIMITS.darajaKeyMax),
        consumerSecret: sanitizeString(nextConfig.consumerSecret, BLUEPRINT_LIMITS.darajaKeyMax),
        passkey: sanitizeString(nextConfig.passkey, BLUEPRINT_LIMITS.darajaPasskeyMax),
        callbackUrl: sanitizeString(nextConfig.callbackUrl, BLUEPRINT_LIMITS.callbackUrlMax),
        updatedAt: serverTimestamp(),
      });
      // Sync per-business Daraja credentials to the server so all staff can initiate STK pushes without seeing secrets.
      try {
        const idToken = await auth.currentUser?.getIdToken();
        if (idToken) {
          await fetch('/api/business/mpesa/config', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${idToken}`,
            },
            body: JSON.stringify({
              businessId: activeBusinessId || getActiveTenantBusinessId(),
              stkEnabled: Boolean(nextConfig.stkEnabled),
              darajaEnv: nextConfig.darajaEnv === 'production' ? 'production' : 'sandbox',
              transactionType:
                nextConfig.transactionType === 'CustomerBuyGoodsOnline'
                  ? 'CustomerBuyGoodsOnline'
                  : 'CustomerPayBillOnline',
              shortCode: sanitizeString(nextConfig.shortCode, 30),
              tillNumber: sanitizeString(nextConfig.tillNumber || '', 30),
              consumerKey: sanitizeString(nextConfig.consumerKey, BLUEPRINT_LIMITS.darajaKeyMax),
              consumerSecret: sanitizeString(nextConfig.consumerSecret, BLUEPRINT_LIMITS.darajaKeyMax),
              passkey: sanitizeString(nextConfig.passkey, BLUEPRINT_LIMITS.darajaPasskeyMax),
              callbackUrl: sanitizeString(nextConfig.callbackUrl, BLUEPRINT_LIMITS.callbackUrlMax),
            }),
          });
        }
      } catch {
        // Non-blocking: admin Firestore config remains saved
      }
      setDarajaDirty(false);
      onNotify(toastMsg, 'success');
    } catch (error) {
      handleFirestoreError(error, OperationType.WRITE, `mpesaConfigs/${staff.uid}`);
    } finally {
      setSavingDaraja(false);
    }
  };

  const handleSaveDaraja = async (e: React.FormEvent) => {
    e.preventDefault();
    await persistDarajaConfig(daraja, 'M-Pesa Daraja settings saved.');
  };

  const handleToggleStk = async () => {
    const nextEnabled = !daraja.stkEnabled;
    const nextConfig = { ...daraja, stkEnabled: nextEnabled };
    setDaraja(nextConfig);
    await persistDarajaConfig(
      nextConfig,
      nextEnabled ? 'M-Pesa STK Push activated.' : 'M-Pesa STK Push deactivated.'
    );
  };

  const handleClearDaraja = async () => {
    setSavingDaraja(true);
    try {
      if (mpesaConfig) {
        await deleteDoc(doc(db, 'mpesaConfigs', staff.uid));
      }
      try {
        const idToken = await auth.currentUser?.getIdToken();
        if (idToken) {
          await fetch(
            `/api/business/mpesa/config?businessId=${encodeURIComponent(
              activeBusinessId || getActiveTenantBusinessId()
            )}`,
            {
              method: 'DELETE',
              headers: { Authorization: `Bearer ${idToken}` },
            }
          );
        }
      } catch {
        // Non-blocking
      }
      setDaraja(BLANK_DARAJA(staff.uid));
      setDarajaDirty(false);
      onNotify('Daraja credentials cleared.', 'info');
    } catch (error) {
      handleFirestoreError(error, OperationType.DELETE, `mpesaConfigs/${staff.uid}`);
    } finally {
      setSavingDaraja(false);
    }
  };

  const updateEtimsField = <K extends keyof EtimsConfig>(key: K, val: EtimsConfig[K]) => {
    setEtimsDirty(true);
    setEtims((prev) => ({ ...prev, [key]: val }));
  };

  const persistEtimsConfig = async (nextConfig: EtimsConfig, toastMsg: string) => {
    const cleanTin = normalizeKraPin(nextConfig.tin);
    if (cleanTin && !isValidKraPin(cleanTin)) {
      onNotify('Invalid Seller KRA PIN format (expected e.g. P051234567X).', 'error');
      return;
    }
    const cleanBhf = sanitizeString(nextConfig.bhfId || '00', 10).padStart(2, '0');
    const cleanScu = sanitizeString(nextConfig.scuId || '', BLUEPRINT_LIMITS.etimsCodeMax);
    const cleanSerial = sanitizeString(nextConfig.deviceSerial || '', BLUEPRINT_LIMITS.etimsCodeMax);
    const cleanCmcKey = sanitizeString(nextConfig.cmcKey || '', BLUEPRINT_LIMITS.etimsKeyMax);
    const envVal: 'sandbox' | 'production' =
      nextConfig.etimsEnv === 'production' ? 'production' : 'sandbox';

    setSavingEtims(true);
    try {
      await setDoc(doc(db, 'etimsConfigs', staff.uid), {
        uid: staff.uid,
        etimsEnabled: Boolean(nextConfig.etimsEnabled),
        etimsEnv: envVal,
        tin: cleanTin,
        bhfId: cleanBhf,
        deviceSerial: cleanSerial,
        scuId: cleanScu,
        cmcKey: cleanCmcKey,
        autoSubmitOnSale: nextConfig.autoSubmitOnSale !== false,
        updatedAt: serverTimestamp(),
      });

      if (isAdmin) {
        await writeStoreSettingsDoc({
          ...settings,
          ...(cleanTin ? { kraPin: cleanTin } : {}),
          etimsEnabled: Boolean(nextConfig.etimsEnabled),
          etimsEnv: envVal,
          etimsBhfId: cleanBhf,
          etimsScuId: cleanScu,
          etimsAutoSubmit: nextConfig.autoSubmitOnSale !== false,
        });
      }
      setEtimsDirty(false);
      onNotify(toastMsg, 'success');
    } catch (error) {
      handleFirestoreError(error, OperationType.WRITE, `etimsConfigs/${staff.uid}`);
    } finally {
      setSavingEtims(false);
    }
  };

  const handleSaveEtims = async (e: React.FormEvent) => {
    e.preventDefault();
    await persistEtimsConfig(etims, 'KRA eTIMS OSCU settings saved.');
  };

  const handleToggleEtims = async () => {
    const nextEnabled = !etims.etimsEnabled;
    const nextConfig = { ...etims, etimsEnabled: nextEnabled };
    setEtims(nextConfig);
    await persistEtimsConfig(
      nextConfig,
      nextEnabled ? 'KRA eTIMS Fiscalization enabled.' : 'KRA eTIMS Fiscalization paused.'
    );
  };

  const handleClearEtims = async () => {
    setSavingEtims(true);
    try {
      if (etimsConfig) {
        await deleteDoc(doc(db, 'etimsConfigs', staff.uid));
      }
      if (isAdmin) {
        await writeStoreSettingsDoc({
          ...settings,
          etimsEnabled: false,
          etimsScuId: '',
        });
      }
      setEtims(BLANK_ETIMS(staff.uid, settings.kraPin));
      setEtimsDirty(false);
      setEtimsTestStatus(null);
      onNotify('KRA eTIMS credentials cleared.', 'info');
    } catch (error) {
      handleFirestoreError(error, OperationType.DELETE, `etimsConfigs/${staff.uid}`);
    } finally {
      setSavingEtims(false);
    }
  };

  const handleTestEtimsConnection = async () => {
    if (isOffline) {
      onNotify('KRA eTIMS gateway test requires an active internet connection.', 'info');
      return;
    }
    setTestingEtims(true);
    setEtimsTestStatus(null);
    try {
      const res = await fetch('/api/etims/test-connection', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          etimsEnabled: etims.etimsEnabled,
          etimsEnv: etims.etimsEnv,
          tin: normalizeKraPin(etims.tin),
          bhfId: etims.bhfId || '00',
          deviceSerial: etims.deviceSerial,
          scuId: etims.scuId,
          cmcKey: etims.cmcKey,
        }),
      });
      const data = (await res.json()) as {
        ok?: boolean;
        scuId?: string;
        taxpayerName?: string;
        branchName?: string;
        message?: string;
      };
      if (data.ok) {
        if (data.scuId && !etims.scuId) {
          setEtims((prev) => ({ ...prev, scuId: data.scuId || prev.scuId }));
        }
        const extra = [data.taxpayerName, data.branchName, data.scuId ? `SCU ${data.scuId}` : '']
          .filter(Boolean)
          .join(' · ');
        setEtimsTestStatus({
          ok: true,
          message: extra ? `${data.message} (${extra})` : data.message || 'Connected to KRA eTIMS.',
        });
        onNotify('KRA eTIMS OSCU gateway connected.', 'success');
      } else {
        setEtimsTestStatus({
          ok: false,
          message: data.message || 'Could not authenticate with KRA eTIMS OSCU.',
        });
        onNotify(data.message || 'KRA eTIMS connection test failed.', 'error');
      }
    } catch {
      setEtimsTestStatus({ ok: false, message: 'Network error testing KRA eTIMS connection.' });
    } finally {
      setTestingEtims(false);
    }
  };

  const handleUpdateStaffRole = async (member: StaffMember, nextRole: StaffRole, nextActive: boolean) => {
    if (!isAdmin) return;
    try {
      await updateDoc(doc(db, 'staff', member.uid), {
        displayName: member.displayName,
        role: nextRole,
        active: nextActive,
        ppbLicense: member.ppbLicense || '',
        branchId: member.branchId || MAIN_BRANCH_ID,
        branchName: member.branchName || settings.branchName || 'Main Branch',
        updatedAt: serverTimestamp(),
      });
      void logAuditEvent({
        action: 'update_staff_access',
        category: 'staff',
        summary: `Updated ${member.displayName} (${nextRole}, ${nextActive ? 'active' : 'inactive'})`,
        entityId: member.uid,
        staff,
      });
      onNotify(`Updated access for ${member.displayName}.`, 'success');
    } catch (error) {
      handleFirestoreError(error, OperationType.UPDATE, `staff/${member.uid}`);
    }
  };

  const handleUpdateStaffBranch = async (member: StaffMember, nextBranchId: string) => {
    if (!isAdmin) return;
    const targetBranchName =
      nextBranchId === MAIN_BRANCH_ID
        ? settings.branchName || 'Main Branch'
        : branches.find((b) => b.id === nextBranchId)?.name || settings.branchName || 'Main Branch';
    try {
      await updateDoc(doc(db, 'staff', member.uid), {
        branchId: nextBranchId,
        branchName: sanitizeString(targetBranchName, BLUEPRINT_LIMITS.branchNameMax),
        updatedAt: serverTimestamp(),
      });
      void logAuditEvent({
        action: 'assign_staff_branch',
        category: 'staff',
        summary: `Assigned ${member.displayName} to ${targetBranchName}`,
        entityId: member.uid,
        staff,
        branchId: nextBranchId,
      });
      onNotify(`Assigned ${member.displayName} to ${targetBranchName}.`, 'success');
    } catch (error) {
      handleFirestoreError(error, OperationType.UPDATE, `staff/${member.uid}`);
    }
  };

  const openBranchModal = (br?: Branch) => {
    if (br) {
      setEditingBranch(br);
      setBranchNameInput(br.name);
      setBranchCodeInput(br.code);
      setBranchPhoneInput(br.phone || '');
      setBranchAddressInput(br.address || '');
      setBranchKraInput(br.kraPin || '');
      setBranchPpbInput(br.ppbLicense || '');
      setBranchIsMain(Boolean(br.isMainBranch));
    } else {
      setEditingBranch(null);
      setBranchNameInput('');
      setBranchCodeInput(`BR-${String(branches.length + 1).padStart(2, '0')}`);
      setBranchPhoneInput('');
      setBranchAddressInput('');
      setBranchKraInput('');
      setBranchPpbInput('');
      setBranchIsMain(false);
    }
    setBranchModalOpen(true);
  };

  const handleSaveBranch = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isAdmin || isOffline) return;
    const cleanName = sanitizeString(branchNameInput.trim(), BLUEPRINT_LIMITS.branchNameMax);
    const cleanCode = sanitizeString(branchCodeInput.trim().toUpperCase(), 30);
    if (!cleanName || !cleanCode) {
      onNotify('Enter branch name and code.', 'error');
      return;
    }
    setSavingBranch(true);
    try {
      if (editingBranch) {
        await updateDoc(scopedDoc(db, 'branches', editingBranch.id), {
          name: cleanName,
          code: cleanCode,
          phone: sanitizeString(branchPhoneInput, BLUEPRINT_LIMITS.phoneMax),
          address: sanitizeString(branchAddressInput, BLUEPRINT_LIMITS.addressMax),
          kraPin: sanitizeString(branchKraInput, BLUEPRINT_LIMITS.kraPinMax),
          ppbLicense: sanitizeString(branchPpbInput, BLUEPRINT_LIMITS.ppbLicenseMax),
          isMainBranch: branchIsMain,
          active: editingBranch.active,
          updatedAt: serverTimestamp(),
        });
        void logAuditEvent({
          action: 'update_branch',
          category: 'branch',
          summary: `Updated branch ${cleanName} (${cleanCode})`,
          entityId: editingBranch.id,
          staff,
          branchId: editingBranch.id,
        });
        onNotify(`Branch "${cleanName}" updated.`, 'success');
      } else {
        if (!canUseMultiBranch || !isSubActive) {
          onNotify(
            !isSubActive
              ? 'Subscription inactive. Renew your monthly plan to add branches.'
              : 'Standard Plan includes 1 business branch. Upgrade to Premium Plan (KSh 1,350/month) for multi-branch management.',
            'info'
          );
          setSavingBranch(false);
          onOpenBilling();
          return;
        }
        try {
          await authorizeBranchCreationApi(branches.length + 1);
        } catch (authErr) {
          onNotify(authErr instanceof Error ? authErr.message : 'Multi-branch requires Premium Plan.', 'error');
          setSavingBranch(false);
          onOpenBilling();
          return;
        }
        const newId = generateDocId('br');
        await setDoc(scopedDoc(db, 'branches', newId), {
          name: cleanName,
          code: cleanCode,
          phone: sanitizeString(branchPhoneInput, BLUEPRINT_LIMITS.phoneMax),
          address: sanitizeString(branchAddressInput, BLUEPRINT_LIMITS.addressMax),
          kraPin: sanitizeString(branchKraInput, BLUEPRINT_LIMITS.kraPinMax),
          ppbLicense: sanitizeString(branchPpbInput, BLUEPRINT_LIMITS.ppbLicenseMax),
          isMainBranch: branchIsMain,
          active: true,
          createdByUid: staff.uid,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
        void logAuditEvent({
          action: 'create_branch',
          category: 'branch',
          summary: `Added ${isPharmacy ? 'pharmacy ' : ''}branch ${cleanName} (${cleanCode})`,
          entityId: newId,
          staff,
          branchId: newId,
        });
        onNotify(`Branch "${cleanName}" added.`, 'success');
      }
      setBranchModalOpen(false);
    } catch (error) {
      handleFirestoreError(error, OperationType.WRITE, 'branches');
    } finally {
      setSavingBranch(false);
    }
  };

  const handleToggleBranchActive = async (br: Branch) => {
    if (!isAdmin || isOffline) return;
    try {
      await updateDoc(scopedDoc(db, 'branches', br.id), {
        active: !br.active,
        updatedAt: serverTimestamp(),
      });
      void logAuditEvent({
        action: br.active ? 'deactivate_branch' : 'activate_branch',
        category: 'branch',
        summary: `${br.active ? 'Deactivated' : 'Activated'} branch ${br.name}`,
        entityId: br.id,
        staff,
        branchId: br.id,
      });
      onNotify(`Branch ${br.name} ${br.active ? 'deactivated' : 'activated'}.`, 'info');
    } catch (error) {
      handleFirestoreError(error, OperationType.UPDATE, `branches/${br.id}`);
    }
  };

  const filteredAuditLogs = useMemo(() => {
    const q = auditSearch.trim().toLowerCase();
    return auditLogs.filter((entry) => {
      if (auditCategory !== 'all' && entry.category !== auditCategory) return false;
      if (!q) return true;
      return (
        entry.summary.toLowerCase().includes(q) ||
        entry.action.toLowerCase().includes(q) ||
        entry.actorName.toLowerCase().includes(q) ||
        (entry.entityId || '').toLowerCase().includes(q)
      );
    });
  }, [auditLogs, auditSearch, auditCategory]);

  const buildInviteUrl = (code: string, email: string) => {
    const origin = typeof window !== 'undefined' ? window.location.origin : '';
    return `${origin}/?invite=${encodeURIComponent(code)}&email=${encodeURIComponent(email)}`;
  };

  const getInviteExpiryMs = (inv: StaffInvite): number | null => {
    const raw = inv.expiresAt as { toMillis?: () => number; seconds?: number } | string | undefined;
    if (raw && typeof raw === 'object') {
      if (typeof raw.toMillis === 'function') return raw.toMillis();
      if (typeof raw.seconds === 'number') return raw.seconds * 1000;
    }
    if (inv.expiresAtIso) {
      const parsed = Date.parse(inv.expiresAtIso);
      if (Number.isFinite(parsed)) return parsed;
    }
    return null;
  };

  const formatInviteRoleLabel = (role: StaffRole): string => {
    if (role === 'admin') return 'Business Owner / Admin';
    if (role === 'pharmacist') return isPharmacy ? 'Pharmacist / Manager' : 'Sales Manager';
    if (role === 'accountant') return 'Accountant';
    return 'Cashier';
  };

  const dispatchOnboardingEmail = async (params: {
    to: string;
    displayName: string;
    role: StaffRole;
    inviteCode: string;
    inviteUrl: string;
    expiresAtIso?: string;
  }): Promise<{ sent: boolean; error?: string }> => {
    const expiryNote = params.expiresAtIso
      ? `This invite code expires in 24 hours (${new Date(params.expiresAtIso).toLocaleString()}).`
      : 'This invite code expires in 24 hours.';
    try {
      const res = await fetch('/api/email/send', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          to: params.to,
          subject: `Staff Invite: ${settings.pharmacyName} POS`,
          text: `Hello ${params.displayName},\n\nYou have been invited by ${staff.displayName} to join ${settings.pharmacyName} (${settings.branchName}) as ${formatInviteRoleLabel(params.role)}.\n\nInvite Code: ${params.inviteCode}\n${expiryNote}\nSign-Up Link: ${params.inviteUrl}\n\nOpen the link above and register with ${params.to} (or Continue with Google) to activate your account with your assigned role only.`,
          actionLabel: 'Activate Staff Account',
          actionUrl: params.inviteUrl,
          brandName: settings.pharmacyName,
          brandSubtitle: settings.branchName,
          logoUrl: sanitizeProductPhotoUrl(settings.logoUrl),
        }),
      });
      const data = (await res.json().catch(() => ({}))) as { sent?: boolean; error?: string; message?: string };
      return {
        sent: Boolean(data.sent),
        error: data.error || data.message,
      };
    } catch {
      return { sent: false, error: 'Could not reach email service.' };
    }
  };

  const handleCreateInvite = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isAdmin) return;

    const cleanEmail = sanitizeString(inviteEmail.trim().toLowerCase(), BLUEPRINT_LIMITS.emailMax);
    const cleanName = sanitizeString(inviteName.trim(), BLUEPRINT_LIMITS.displayNameMax);
    if (!cleanEmail || !cleanName) {
      onNotify('Enter staff full name and email.', 'error');
      return;
    }

    const inviteCode = `ONB-${Math.random().toString(36).slice(2, 8).toUpperCase()}`;
    const inviteUrl = buildInviteUrl(inviteCode, cleanEmail);
    const expiresAtMs = Date.now() + 24 * 60 * 60 * 1000;
    const expiresAtIso = new Date(expiresAtMs).toISOString();

    const inviteBizId = staff.businessId || activeBusinessId || getActiveTenantBusinessId();
    const isScopedBiz = Boolean(inviteBizId && inviteBizId !== 'default_pharmacy');
    setCreatingInvite(true);
    try {
      await setDoc(doc(db, 'staffInvites', inviteCode), {
        inviteCode,
        email: cleanEmail,
        displayName: cleanName,
        role: inviteRole,
        ...(isScopedBiz ? { businessId: inviteBizId } : {}),
        ppbLicense: sanitizeString(inviteLicense.trim(), BLUEPRINT_LIMITS.ppbLicenseMax),
        status: 'pending',
        invitedByUid: staff.uid,
        invitedByName: staff.displayName,
        expiresAt: Timestamp.fromMillis(expiresAtMs),
        expiresAtIso,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });

      const emailResult = await dispatchOnboardingEmail({
        to: cleanEmail,
        displayName: cleanName,
        role: inviteRole,
        inviteCode,
        inviteUrl,
        expiresAtIso,
      });

      setLastCreatedInvite({
        code: inviteCode,
        email: cleanEmail,
        url: inviteUrl,
        emailSent: emailResult.sent,
      });
      setInviteName('');
      setInviteEmail('');
      setInviteLicense('');

      onNotify(
        emailResult.sent
          ? `24h invite email sent to ${cleanEmail} (${inviteCode}).`
          : `24h invite ${inviteCode} created${emailResult.error ? ` (${emailResult.error})` : '. Copy link or open Mail App.'}`,
        emailResult.sent ? 'success' : 'info'
      );
    } catch (error) {
      handleFirestoreError(error, OperationType.CREATE, `staffInvites/${inviteCode}`);
    } finally {
      setCreatingInvite(false);
    }
  };

  const handleRevokeInvite = async (invite: StaffInvite) => {
    if (!isAdmin || invite.status !== 'pending') return;
    try {
      await updateDoc(doc(db, 'staffInvites', invite.inviteCode), {
        status: 'revoked',
        updatedAt: serverTimestamp(),
      });
      onNotify(`Revoked invite ${invite.inviteCode}.`, 'info');
    } catch (error) {
      handleFirestoreError(error, OperationType.UPDATE, `staffInvites/${invite.inviteCode}`);
    }
  };

  const handleCopyInviteUrl = async (code: string, email: string) => {
    await navigator.clipboard.writeText(buildInviteUrl(code, email));
    setCopiedCode(code);
    window.setTimeout(() => setCopiedCode(null), 2000);
    onNotify('Onboarding link copied.', 'success');
  };

  const handleSeedCatalog = async () => {
    if (!isAdmin) {
      onNotify('Only an Administrator can load sample stock.', 'error');
      return;
    }
    setSeeding(true);
    try {
      await seedSamplePharmacyData(staff.uid, staff.displayName);
      onNotify('Sample catalog loaded.', 'success');
    } finally {
      setSeeding(false);
    }
  };

  const inputCls =
    'w-full px-3 py-2 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-600';

  const updateStoreField = <K extends keyof StoreSettings>(field: K, value: StoreSettings[K]) => {
    setFormDirty(true);
    setForm((prev) => ({ ...prev, [field]: value }));
  };

  const updateDarajaField = <K extends keyof MpesaDarajaConfig>(
    field: K,
    value: MpesaDarajaConfig[K]
  ) => {
    setDarajaDirty(true);
    setDaraja((prev) => ({ ...prev, [field]: value }));
  };

  const settingsSearchSections = [
    {
      id: 'identity',
      label: 'Business Name & Owner',
      visible: true,
      keywords: 'business name owner personal greeting profile shop company pharmacy display name',
    },
    {
      id: 'theme',
      label: 'Theme & Billing',
      visible: true,
      keywords: 'theme dark mode light mode color appearance plan billing subscription upgrade standard premium',
    },
    {
      id: 'typography',
      label: 'Font & Text Size',
      visible: true,
      keywords: 'font size text compact standard large xlarge typography style inter serif readable',
    },
    {
      id: 'app_offline',
      label: 'Android App & Offline',
      visible: true,
      keywords: 'android fullscreen app pwa chrome install offline cache sync mobile',
    },
    {
      id: 'mpesa',
      label: 'M-Pesa Daraja',
      visible: isAdmin,
      keywords: 'mpesa daraja stk push paybill till c2b shortcode callback consumer key secret passkey sandbox production payment',
    },
    {
      id: 'etims',
      label: 'KRA eTIMS',
      visible: isAdmin,
      keywords: 'etims kra tax vat oscu vscu scu bhf pin fiscalization invoice receipt sandbox production',
    },
    {
      id: 'store_profile',
      label: 'Store, VAT, Email & Loyalty',
      visible: isAdmin,
      keywords: 'store profile vat tax email smtp resend test email auto report schedule daily goal receipt footer logo address phone industry business type loyalty points redeem tier silver gold low stock expiry alert day end business hours',
    },
    {
      id: 'staff',
      label: 'Staff & Onboarding',
      visible: true,
      keywords: 'staff team onboarding invite code role cashier pharmacist accountant admin permissions users',
    },
    {
      id: 'onboarded',
      label: 'Onboarded Emails',
      visible: isAdmin,
      keywords: 'onboarded emails users directory accounts invite status active pending revoked',
    },
    {
      id: 'branches',
      label: 'Branches',
      visible: isAdmin,
      keywords: 'branch branches outlet location multi-branch transfer store main branch',
    },
    {
      id: 'audit_log',
      label: 'Audit Log',
      visible: isAdmin,
      keywords: 'audit log security operations history activity track actions events',
    },
    {
      id: 'reset',
      label: 'Workspace Reset',
      visible: isSuperAdmin,
      keywords: 'reset wipe clear all data danger zone super admin delete',
    },
  ];

  const normalizedSettingsQuery = settingsSearch.trim().toLowerCase();
  const matchesSetting = (id: string): boolean => {
    if (!normalizedSettingsQuery) return true;
    const section = settingsSearchSections.find((s) => s.id === id);
    if (!section) return true;
    const tokens = normalizedSettingsQuery.split(/\s+/).filter(Boolean);
    const haystack = `${section.label} ${section.keywords}`.toLowerCase();
    return tokens.every((t) => haystack.includes(t));
  };

  const visibleSettingsCount = settingsSearchSections.filter((s) => s.visible).length;
  const matchedSettingsCount = settingsSearchSections.filter(
    (s) => s.visible && matchesSetting(s.id)
  ).length;
  const showStoreCard = isAdmin && matchesSetting('store_profile');
  const showStaffCard = matchesSetting('staff');

  const quickSearchChips = isAdmin
    ? ['M-Pesa', 'Email', 'VAT', 'eTIMS', 'Loyalty', 'Font', 'Staff', 'Branches', 'Theme']
    : ['Font', 'Theme', 'Offline', 'Staff'];

  return (
    <div className="space-y-6">
      {/* Search Settings Bar */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 sm:p-5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="relative flex-1 min-w-[220px]">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={settingsSearch}
              onChange={(e) => setSettingsSearch(e.target.value)}
              placeholder="Search settings (e.g. M-Pesa, email, VAT, loyalty, font, staff, branch, eTIMS)…"
              aria-label="Search settings"
              className="w-full pl-9 pr-9 py-2.5 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl text-xs sm:text-sm text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-500/30"
            />
            {settingsSearch && (
              <button
                type="button"
                onClick={() => setSettingsSearch('')}
                aria-label="Clear settings search"
                className="p-1 rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 absolute right-2 top-1/2 -translate-y-1/2 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            )}
          </div>
          <div className="text-[11px] font-semibold text-slate-500 dark:text-slate-400 whitespace-nowrap">
            {normalizedSettingsQuery
              ? `${matchedSettingsCount} of ${visibleSettingsCount} sections`
              : `${visibleSettingsCount} sections`}
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          {quickSearchChips.map((chip) => {
            const active = normalizedSettingsQuery === chip.toLowerCase();
            return (
              <button
                key={chip}
                type="button"
                onClick={() => setSettingsSearch(active ? '' : chip)}
                className={`px-2.5 py-1 rounded-lg border text-[11px] font-semibold transition-colors cursor-pointer ${
                  active
                    ? 'bg-blue-700 border-blue-700 text-white'
                    : 'bg-slate-50 dark:bg-slate-800 border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:border-blue-400'
                }`}
              >
                {chip}
              </button>
            );
          })}
        </div>
      </div>

      {normalizedSettingsQuery && matchedSettingsCount === 0 && (
        <div className="bg-white dark:bg-slate-900 border border-dashed border-slate-300 dark:border-slate-700 rounded-2xl p-8 text-center space-y-2">
          <Search className="w-6 h-6 text-slate-400 mx-auto" />
          <div className="text-sm font-bold text-slate-900 dark:text-slate-100">
            No settings match &ldquo;{settingsSearch.trim()}&rdquo;
          </div>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Try searching for M-Pesa, Email, VAT, eTIMS, Loyalty, Font, Staff, Branches, Theme, or Offline.
          </p>
          <button
            type="button"
            onClick={() => setSettingsSearch('')}
            className="mt-2 inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-blue-700 hover:bg-blue-800 text-white text-xs font-semibold cursor-pointer"
          >
            <X className="w-3.5 h-3.5" />
            Clear Search
          </button>
        </div>
      )}

      {/* Business Name & Owner / Personal Name Together */}
      <form
        onSubmit={handleSaveIdentityNames}
        className={`bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-5 sm:p-6 space-y-4 ${
          matchesSetting('identity') ? '' : 'hidden'
        }`}
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-blue-50 dark:bg-blue-950 border border-blue-200 dark:border-blue-800 flex items-center justify-center text-blue-700 dark:text-blue-400 shrink-0">
              <UserCheck className="w-5 h-5" />
            </div>
            <div>
              <h3 className="font-display text-base font-extrabold tracking-tight text-slate-900 dark:text-slate-100">
                Business Name &amp; {isAdmin ? "Owner's Name" : 'My Personal Name'}
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Business name appears largest on the Home banner for all staff. Your personal name appears in your greeting.
              </p>
            </div>
          </div>
          <button
            type="submit"
            disabled={
              savingPersonalName ||
              !personalName.trim() ||
              (isAdmin && !form.pharmacyName.trim())
            }
            className="inline-flex items-center justify-center gap-2 px-5 py-2.5 bg-blue-700 hover:bg-blue-800 disabled:opacity-50 text-white text-xs font-semibold rounded-xl transition-colors cursor-pointer whitespace-nowrap shrink-0"
          >
            <Save className="w-4 h-4" />
            {savingPersonalName ? 'Saving…' : isAdmin ? 'Save Profile & Names' : 'Save My Profile'}
          </button>
        </div>

        <ProductCameraCapture
          value={personalPhotoUrl}
          onChange={(nextUrl) => {
            setPersonalPhotoDirty(true);
            setPersonalPhotoUrl(nextUrl);
          }}
          onNotify={onNotify}
          emptyVariant="avatar"
          itemLabel="Profile photo"
          title="My Profile Photo"
          subtitle="Snap a selfie or upload your photo — shown on your profile button & staff list"
        />

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs">
          <div className="space-y-1.5">
            <label className="block font-semibold text-slate-700 dark:text-slate-300">
              {isPharmacy ? 'Business / Pharmacy Name' : 'Business Name'} (Banner Headline · All Staff) *
            </label>
            <input
              type="text"
              required
              disabled={!isAdmin}
              maxLength={BLUEPRINT_LIMITS.pharmacyNameMax}
              value={form.pharmacyName}
              onChange={(e) => updateStoreField('pharmacyName', e.target.value)}
              placeholder={isPharmacy ? 'e.g. Revival Wellness Pharmacy' : 'e.g. Revival Business Ltd'}
              className={`${inputCls} font-semibold disabled:opacity-70`}
            />
            <p className="text-[11px] text-slate-500 dark:text-slate-400">
              {isAdmin
                ? 'Constant across all staff accounts and receipts.'
                : isPharmacy
                ? 'Managed by the Pharmacy Owner / Admin.'
                : 'Managed by the Business Owner / Admin.'}
            </p>
          </div>

          <div className="space-y-1.5">
            <label className="block font-semibold text-slate-700 dark:text-slate-300">
              {isAdmin ? "Owner / My Personal Name (Home Greeting) *" : 'My Personal Name (Home Greeting) *'}
            </label>
            <input
              type="text"
              required
              maxLength={BLUEPRINT_LIMITS.displayNameMax}
              value={personalName}
              onChange={(e) => {
                setPersonalNameDirty(true);
                setPersonalName(e.target.value);
              }}
              placeholder="e.g. Dr Revival"
              className={inputCls}
            />
            <p className="text-[11px] text-slate-500 dark:text-slate-400">
              Preview: Good morning, {personalName.trim() || staff.displayName}
            </p>
          </div>
        </div>
      </form>

      {/* Top Preference Strip */}
      <div className={`grid grid-cols-1 md:grid-cols-2 gap-4 ${matchesSetting('theme') ? '' : 'hidden'}`}>
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-5 flex items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-blue-50 dark:bg-blue-950 border border-blue-200 dark:border-blue-800 flex items-center justify-center text-blue-700 dark:text-blue-400">
              {darkMode ? <Moon className="w-5 h-5" /> : <Sun className="w-5 h-5" />}
            </div>
            <div>
              <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100">Theme</h3>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                {darkMode ? 'Dark Mode' : 'Light Mode'}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onToggleDarkMode}
            className="inline-flex items-center gap-2 px-4 py-2 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 border border-slate-200 dark:border-slate-700 text-slate-800 dark:text-slate-100 text-xs font-semibold rounded-xl transition-colors cursor-pointer whitespace-nowrap"
          >
            {darkMode ? <Sun className="w-4 h-4 text-amber-400" /> : <Moon className="w-4 h-4 text-blue-700" />}
            {darkMode ? 'Light Mode' : 'Dark Mode'}
          </button>
        </div>

        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-5 flex items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-blue-50 dark:bg-blue-950 border border-blue-200 dark:border-blue-800 flex items-center justify-center text-blue-700 dark:text-blue-400">
              <CreditCard className="w-5 h-5" />
            </div>
            <div>
              <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100">Plan &amp; Billing</h3>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                {subscription
                  ? `${planSpec.name} · KSh ${planSpec.priceKes.toLocaleString()}/mo · ${
                      subscription.status === 'expired'
                        ? 'Expired'
                        : subscription.status === 'pending_payment'
                        ? 'Payment Required'
                        : `Renews ${subscription.expiryDate || subscription.nextBillingDate}`
                    }`
                  : 'Basic KSh 1,000/mo · Professional KSh 1,500/mo'}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onOpenBilling}
            className="px-4 py-2 bg-blue-700 hover:bg-blue-800 text-white text-xs font-semibold rounded-xl transition-colors cursor-pointer whitespace-nowrap"
          >
            Manage Plan
          </button>
        </div>
      </div>

      {/* Display Typography: Font Size & Font Style (Available to Every User) */}
      <div
        className={`bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-5 sm:p-6 space-y-5 ${
          matchesSetting('typography') ? '' : 'hidden'
        }`}
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-blue-50 dark:bg-blue-950 border border-blue-200 dark:border-blue-800 flex items-center justify-center text-blue-700 dark:text-blue-400 shrink-0">
              <Type className="w-5 h-5" />
            </div>
            <div>
              <h3 className="font-display text-base font-extrabold tracking-tight text-slate-900 dark:text-slate-100">
                Font Size &amp; Typography Style
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Customize counter text scale and heading typeface for this device. Saved automatically.
              </p>
            </div>
          </div>

          {(fontSize !== 'standard' || fontStyle !== 'clinical' || colorTheme !== 'auto') && (
            <button
              type="button"
              onClick={() => {
                onChangeFontSize('standard');
                onChangeFontStyle('clinical');
                onChangeColorTheme?.('auto');
                onNotify('Display reset to defaults (Auto theme, Clinical Sans).', 'info');
              }}
              className="px-3 py-1.5 text-xs font-semibold text-slate-600 dark:text-slate-300 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 border border-slate-200 dark:border-slate-700 rounded-lg transition-colors cursor-pointer"
            >
              Reset Default
            </button>
          )}
        </div>

        {onChangeColorTheme && (
          <div className="space-y-3 pb-5 border-b border-slate-200 dark:border-slate-800">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Palette className="w-4 h-4 text-[#1565C0] dark:text-blue-400" />
                <label className="text-xs font-bold text-slate-700 dark:text-slate-300">
                  Color Theme (Works in both Light &amp; Dark Mode)
                </label>
              </div>
              <span className="text-[11px] text-slate-500 dark:text-slate-400">
                Active: <strong className="text-slate-800 dark:text-slate-200">{getColorThemeOption(colorTheme).label}</strong>
              </span>
            </div>
            <ColorThemePicker
              variant="grid"
              value={colorTheme}
              activeIndustryId={resolveIndustryDefinition(settings.industryId).id}
              onChange={(nextTheme) => {
                onChangeColorTheme(nextTheme);
                onNotify(`Color theme changed to ${getColorThemeOption(nextTheme).label}.`, 'success');
              }}
            />
          </div>
        )}

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
          {/* Font Size Controls */}
          <div className="space-y-2">
            <label className="block text-xs font-bold text-slate-700 dark:text-slate-300">
              Text &amp; Display Size
            </label>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
              {FONT_SIZE_OPTIONS.map((opt) => {
                const active = fontSize === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => {
                      onChangeFontSize(opt.id);
                      onNotify(`Font size set to ${opt.label} (${opt.scale}).`, 'success');
                    }}
                    className={`px-3 py-2.5 rounded-xl border text-left transition-colors cursor-pointer ${
                      active
                        ? 'bg-blue-700 border-blue-700 text-white'
                        : 'bg-slate-50 dark:bg-slate-800/80 border-slate-200 dark:border-slate-700 text-slate-800 dark:text-slate-200 hover:border-blue-400'
                    }`}
                  >
                    <div className="text-xs font-bold leading-tight">{opt.label}</div>
                    <div className={`text-[11px] font-mono-num mt-0.5 ${active ? 'text-blue-100' : 'text-slate-500 dark:text-slate-400'}`}>
                      {opt.scale}
                    </div>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Font Style Controls */}
          <div className="space-y-2">
            <label className="block text-xs font-bold text-slate-700 dark:text-slate-300">
              Font Style (Headings &amp; UI)
            </label>
            <div className="grid grid-cols-2 gap-2">
              {FONT_STYLE_OPTIONS.map((opt) => {
                const active = fontStyle === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => {
                      onChangeFontStyle(opt.id);
                      onNotify(`Font style set to ${opt.label}.`, 'success');
                    }}
                    className={`px-3 py-2.5 rounded-xl border text-left transition-colors cursor-pointer ${
                      active
                        ? 'bg-blue-700 border-blue-700 text-white'
                        : 'bg-slate-50 dark:bg-slate-800/80 border-slate-200 dark:border-slate-700 text-slate-800 dark:text-slate-200 hover:border-blue-400'
                    }`}
                  >
                    <div
                      className="text-xs sm:text-sm font-bold leading-tight"
                      style={{ fontFamily: opt.previewFont }}
                    >
                      {opt.label}
                    </div>
                    <div className={`text-[11px] mt-0.5 truncate ${active ? 'text-blue-100' : 'text-slate-500 dark:text-slate-400'}`}>
                      {opt.subtitle}
                    </div>
                  </button>
                );
              })}
            </div>
          </div>
        </div>

        {/* Live Counter Card Typography Preview */}
        <div className="p-4 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-0 flex-1 space-y-1">
            <div className="text-[11px] font-bold uppercase tracking-wider text-blue-700 dark:text-blue-400">
              Live Typography Preview
            </div>
            <div className="font-display text-sm sm:text-base font-extrabold text-slate-900 dark:text-slate-100 leading-snug break-words">
              {previewSample.title}
            </div>
            <div className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed break-words">
              {previewSample.subtitle}
            </div>
          </div>
          <div className="shrink-0 text-right">
            <div className="inline-flex items-center px-2.5 py-1 rounded-lg bg-blue-50 dark:bg-blue-950/70 border border-blue-200 dark:border-blue-800 font-mono-num text-sm font-bold text-blue-800 dark:text-blue-300">
              {previewSample.price}
            </div>
          </div>
        </div>
      </div>

      {/* Android Installable App (PWA) & Offline Package Strip */}
      <div
        className={`bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-5 flex flex-wrap items-center justify-between gap-4 ${
          matchesSetting('app_offline') ? '' : 'hidden'
        }`}
      >
        <div className="flex items-start gap-3">
          <div className="w-10 h-10 rounded-xl bg-blue-50 dark:bg-blue-950 border border-blue-200 dark:border-blue-800 flex items-center justify-center text-blue-700 dark:text-blue-400 shrink-0">
            <Smartphone className="w-5 h-5" />
          </div>
          <div className="space-y-1">
            <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100">
              Android Fullscreen App (No Chrome Bar) &amp; Offline Mode
            </h3>
            <p className="text-xs text-slate-500 dark:text-slate-400 leading-relaxed">
              Install via Android Chrome&apos;s <span className="font-semibold">Install App</span> prompt (not bookmark shortcut) for fullscreen launch without the Chrome URL bar. For signed APK/AAB Trusted Web Activity builds, set <code className="font-mono-num">TWA_PACKAGE_NAME</code> and <code className="font-mono-num">TWA_SHA256_FINGERPRINTS</code> for <code className="font-mono-num">/.well-known/assetlinks.json</code>.
            </p>
          </div>
        </div>
        <PWAInstallButton variant="card" />
      </div>

      {/* Mobile Navigation Shortcuts */}
      {onNavigate && (
        <div className="lg:hidden bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 space-y-2.5">
          <div className="text-xs font-bold text-slate-900 dark:text-slate-100">More Modules</div>
          <div className="grid grid-cols-2 gap-2 text-xs">
            {isPharmacy && (
              <button
                type="button"
                onClick={() => onNavigate('prescriptions')}
                className="px-3 py-2.5 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg font-semibold text-slate-800 dark:text-slate-200 text-left cursor-pointer"
              >
                Prescriptions
              </button>
            )}
            <button
              type="button"
              onClick={() => onNavigate('patients')}
              className="px-3 py-2.5 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg font-semibold text-slate-800 dark:text-slate-200 text-left cursor-pointer"
            >
              {isPharmacy ? 'Patients' : `${activeIndustry.customerNoun}s`}
            </button>
            <button
              type="button"
              onClick={() => onNavigate('suppliers')}
              className="px-3 py-2.5 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg font-semibold text-slate-800 dark:text-slate-200 text-left cursor-pointer"
            >
              Suppliers &amp; POs
            </button>
            <button
              type="button"
              onClick={() => onNavigate('shifts')}
              className="px-3 py-2.5 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg font-semibold text-slate-800 dark:text-slate-200 text-left cursor-pointer"
            >
              Shifts &amp; Sales
            </button>
          </div>
        </div>
      )}

      {/* Per-Business M-Pesa Daraja & STK Push Configuration (Business Owners Only) */}
      {isAdmin && (
      <>
      <form
        onSubmit={handleSaveDaraja}
        className={`bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl overflow-hidden ${
          matchesSetting('mpesa') ? '' : 'hidden'
        }`}
      >
        <div className="px-6 py-4 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <Smartphone className="w-4 h-4 text-emerald-600" />
            <h3 className="text-base font-bold text-slate-900 dark:text-slate-100">
              M-Pesa Daraja &amp; STK Push
            </h3>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setMpesaGuideOpen(true)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold border border-emerald-200 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/50 text-emerald-800 dark:text-emerald-300 hover:bg-emerald-100 dark:hover:bg-emerald-900/50 transition-colors cursor-pointer"
            >
              <BookOpen className="w-3.5 h-3.5" />
              Setup Guide
            </button>
            <button
              type="button"
              disabled={savingDaraja || isOffline}
              title={isOffline ? 'Unavailable offline' : undefined}
              onClick={handleToggleStk}
              className={`inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg text-xs font-semibold border transition-colors cursor-pointer disabled:opacity-50 ${
                daraja.stkEnabled
                  ? 'bg-emerald-600 border-emerald-600 text-white hover:bg-emerald-700'
                  : 'bg-slate-100 dark:bg-slate-800 border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700'
              }`}
            >
              <Power className="w-3.5 h-3.5" />
              {daraja.stkEnabled ? 'STK Active' : 'STK Deactivated'}
            </button>
            <button
              type="button"
              onClick={() => setShowSecrets((s) => !s)}
              className="p-2 border border-slate-200 dark:border-slate-700 rounded-lg text-slate-500 hover:text-slate-900 dark:hover:text-white cursor-pointer"
              title={showSecrets ? 'Hide secrets' : 'Show secrets'}
            >
              {showSecrets ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
            </button>
          </div>
        </div>

        <div className="p-6 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 text-xs">
          <div>
            <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">Environment</label>
            <select
              value={daraja.darajaEnv}
              onChange={(e) =>
                updateDarajaField('darajaEnv', e.target.value === 'production' ? 'production' : 'sandbox')
              }
              className={inputCls}
            >
              <option value="sandbox">Sandbox</option>
              <option value="production">Production</option>
            </select>
          </div>

          <div>
            <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">Channel Type</label>
            <select
              value={daraja.transactionType}
              onChange={(e) =>
                updateDarajaField(
                  'transactionType',
                  e.target.value === 'CustomerBuyGoodsOnline'
                    ? 'CustomerBuyGoodsOnline'
                    : 'CustomerPayBillOnline'
                )
              }
              className={inputCls}
            >
              <option value="CustomerPayBillOnline">Paybill</option>
              <option value="CustomerBuyGoodsOnline">Buy Goods Till</option>
            </select>
          </div>

          <div>
            <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
              {daraja.transactionType === 'CustomerBuyGoodsOnline'
                ? 'Store / Head Office Shortcode *'
                : 'Paybill Number (Shortcode)'}
            </label>
            <input
              type="text"
              value={daraja.shortCode}
              onChange={(e) => updateDarajaField('shortCode', e.target.value)}
              placeholder={
                daraja.transactionType === 'CustomerBuyGoodsOnline'
                  ? 'e.g. Store / HO # (not Till)'
                  : 'e.g. 174379 or Paybill #'
              }
              className={`${inputCls} font-mono-num`}
            />
            {daraja.transactionType === 'CustomerBuyGoodsOnline' && (
              <p className="text-[10px] text-slate-500 dark:text-slate-400 mt-1">
                Your M-Pesa Store / Head Office number linked to the Passkey.
              </p>
            )}
          </div>

          {daraja.transactionType === 'CustomerBuyGoodsOnline' && (
            <div>
              <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                Buy Goods Till Number (PartyB) *
              </label>
              <input
                type="text"
                value={daraja.tillNumber || ''}
                onChange={(e) => updateDarajaField('tillNumber', e.target.value)}
                placeholder="e.g. customer Till number"
                className={`${inputCls} font-mono-num`}
              />
              <p className="text-[10px] text-slate-500 dark:text-slate-400 mt-1">
                The Till number customers pay to on M-Pesa (fixes &ldquo;agent number and store number do not match&rdquo;).
              </p>
            </div>
          )}

          <div>
            <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
              Callback URL (Optional)
            </label>
            <input
              type="url"
              value={daraja.callbackUrl}
              onChange={(e) => updateDarajaField('callbackUrl', e.target.value)}
              placeholder="https://..."
              className={`${inputCls} font-mono-num`}
            />
          </div>

          <div className="sm:col-span-2">
            <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">Consumer Key</label>
            <input
              type="text"
              autoComplete="off"
              value={daraja.consumerKey}
              onChange={(e) => updateDarajaField('consumerKey', e.target.value)}
              placeholder="Enter your Daraja Consumer Key"
              className={`${inputCls} font-mono-num`}
            />
          </div>

          <div>
            <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">Consumer Secret</label>
            <input
              type={showSecrets ? 'text' : 'password'}
              autoComplete="new-password"
              value={daraja.consumerSecret}
              onChange={(e) => updateDarajaField('consumerSecret', e.target.value)}
              placeholder="Enter Consumer Secret"
              className={`${inputCls} font-mono-num`}
            />
          </div>

          <div>
            <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">Passkey</label>
            <input
              type={showSecrets ? 'text' : 'password'}
              autoComplete="new-password"
              value={daraja.passkey}
              onChange={(e) => updateDarajaField('passkey', e.target.value)}
              placeholder="Enter Lipa na M-Pesa Passkey"
              className={`${inputCls} font-mono-num`}
            />
          </div>
        </div>

        <div className="px-6 py-3.5 bg-slate-50 dark:bg-slate-950 border-t border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-3">
          <button
            type="button"
            disabled={savingDaraja || isOffline}
            onClick={handleClearDaraja}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-red-700 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/40 rounded-lg cursor-pointer disabled:opacity-50"
          >
            <Trash2 className="w-3.5 h-3.5" />
            Clear Credentials
          </button>
          <button
            type="submit"
            disabled={savingDaraja || isOffline}
            className="inline-flex items-center gap-2 px-5 py-2 bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white text-xs font-semibold rounded-lg cursor-pointer"
          >
            <Save className="w-4 h-4" />
            {savingDaraja ? 'Saving…' : 'Save Daraja Credentials'}
          </button>
        </div>
      </form>

      <MpesaApiGuideModal
        open={mpesaGuideOpen}
        onClose={() => setMpesaGuideOpen(false)}
        onApplyCallbackUrl={(url) => {
          updateDarajaField('callbackUrl', url);
          onNotify('Callback URL filled — click Save Daraja Settings to persist.', 'info');
        }}
        onApplySandboxShortcode={(code) => {
          updateDarajaField('darajaEnv', 'sandbox');
          updateDarajaField('transactionType', 'CustomerPayBillOnline');
          updateDarajaField('shortCode', code);
          onNotify('Sandbox test shortcode 174379 applied.', 'info');
        }}
      />

      {/* KRA eTIMS OSCU / VSCU Fiscalization Integration */}
      <form
        onSubmit={handleSaveEtims}
        className={`bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl overflow-hidden ${
          matchesSetting('etims') ? '' : 'hidden'
        }`}
      >
        <div className="px-6 py-4 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <FileCheck className="w-4 h-4 text-blue-700 dark:text-blue-400" />
            <div>
              <h3 className="text-base font-bold text-slate-900 dark:text-slate-100">
                KRA eTIMS Fiscalization (OSCU / VSCU)
              </h3>
              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                Sign &amp; transmit tax invoices to KRA eTIMS and print official QR codes on receipts. Your CMC Key is stored securely and never printed on receipts.
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={savingEtims || isOffline}
              title={isOffline ? 'Unavailable offline' : undefined}
              onClick={handleToggleEtims}
              className={`inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg text-xs font-semibold border transition-colors cursor-pointer disabled:opacity-50 ${
                etims.etimsEnabled
                  ? 'bg-emerald-600 border-emerald-600 text-white hover:bg-emerald-700'
                  : 'bg-slate-100 dark:bg-slate-800 border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700'
              }`}
            >
              <Power className="w-3.5 h-3.5" />
              {etims.etimsEnabled ? 'eTIMS Active' : 'eTIMS Inactive'}
            </button>
            <button
              type="button"
              onClick={() => setShowEtimsSecret((s) => !s)}
              className="p-2 border border-slate-200 dark:border-slate-700 rounded-lg text-slate-500 hover:text-slate-900 dark:hover:text-white cursor-pointer"
              title={showEtimsSecret ? 'Hide CMC key' : 'Show CMC key'}
            >
              {showEtimsSecret ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
            </button>
          </div>
        </div>

        <div className="p-6 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4 text-xs">
          <div>
            <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">Environment</label>
            <select
              value={etims.etimsEnv}
              onChange={(e) =>
                updateEtimsField('etimsEnv', e.target.value === 'production' ? 'production' : 'sandbox')
              }
              className={inputCls}
            >
              <option value="sandbox">KRA Sandbox (etims-api-sbx.kra.go.ke)</option>
              <option value="production">KRA Production (etims-api.kra.go.ke)</option>
            </select>
          </div>

          <div>
            <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
              Seller KRA PIN (TIN) *
            </label>
            <input
              type="text"
              value={etims.tin}
              onChange={(e) => updateEtimsField('tin', e.target.value.toUpperCase())}
              placeholder="e.g. P051234567X"
              className={`${inputCls} font-mono-num uppercase`}
            />
          </div>

          <div>
            <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
              Branch ID (bhfId)
            </label>
            <input
              type="text"
              value={etims.bhfId}
              onChange={(e) => updateEtimsField('bhfId', e.target.value)}
              placeholder="00 (HQ)"
              className={`${inputCls} font-mono-num`}
            />
          </div>

          <div>
            <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
              OSCU Device Serial (dvcSrlNo) *
            </label>
            <input
              type="text"
              value={etims.deviceSerial}
              onChange={(e) => updateEtimsField('deviceSerial', e.target.value)}
              placeholder="From KRA eTIMS OSCU registration"
              className={`${inputCls} font-mono-num`}
            />
          </div>

          <div>
            <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
              SCU / SDC ID (Optional)
            </label>
            <input
              type="text"
              value={etims.scuId}
              onChange={(e) => updateEtimsField('scuId', e.target.value)}
              placeholder="Auto-filled on KRA Init or manual"
              className={`${inputCls} font-mono-num`}
            />
          </div>

          <div>
            <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
              KRA CMC Key *
            </label>
            <input
              type={showEtimsSecret ? 'text' : 'password'}
              autoComplete="new-password"
              value={etims.cmcKey}
              onChange={(e) => updateEtimsField('cmcKey', e.target.value)}
              placeholder="Enter KRA OSCU Communication Key"
              className={`${inputCls} font-mono-num`}
            />
          </div>

          <div className="sm:col-span-2 lg:col-span-3 flex flex-wrap items-center justify-between gap-3 pt-1">
            <label className="inline-flex items-center gap-2 font-medium text-slate-800 dark:text-slate-200 cursor-pointer">
              <input
                type="checkbox"
                checked={etims.autoSubmitOnSale !== false}
                onChange={(e) => updateEtimsField('autoSubmitOnSale', e.target.checked)}
                className="rounded text-blue-700"
              />
              Auto-submit tax invoice to KRA eTIMS on POS checkout (if offline, queues automatically for sync)
            </label>

            {etimsTestStatus && (
              <span
                className={`text-[11px] font-semibold px-2.5 py-1 rounded-lg border ${
                  etimsTestStatus.ok
                    ? 'bg-emerald-50 dark:bg-emerald-950/60 border-emerald-200 dark:border-emerald-800 text-emerald-700 dark:text-emerald-300'
                    : 'bg-amber-50 dark:bg-amber-950/60 border-amber-200 dark:border-amber-800 text-amber-800 dark:text-amber-300'
                }`}
              >
                {etimsTestStatus.message}
              </span>
            )}
          </div>
        </div>

        <div className="px-6 py-3.5 bg-slate-50 dark:bg-slate-950 border-t border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-3">
          <button
            type="button"
            disabled={savingEtims || isOffline}
            onClick={handleClearEtims}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-red-700 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/40 rounded-lg cursor-pointer disabled:opacity-50"
          >
            <Trash2 className="w-3.5 h-3.5" />
            Clear eTIMS Keys
          </button>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={testingEtims || isOffline}
              onClick={handleTestEtimsConnection}
              className="inline-flex items-center gap-1.5 px-4 py-2 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-50 text-slate-800 dark:text-slate-200 text-xs font-semibold rounded-lg cursor-pointer"
            >
              <Send className="w-3.5 h-3.5 text-blue-700 dark:text-blue-400" />
              {testingEtims ? 'Testing KRA…' : 'Test KRA Connection'}
            </button>
            <button
              type="submit"
              disabled={savingEtims || isOffline}
              className="inline-flex items-center gap-2 px-5 py-2 bg-blue-700 hover:bg-blue-800 disabled:opacity-50 text-white text-xs font-semibold rounded-lg cursor-pointer"
            >
              <Save className="w-4 h-4" />
              {savingEtims ? 'Saving…' : 'Save eTIMS Settings'}
            </button>
          </div>
        </div>
      </form>
      </>
      )}

      {/* Google Sheets Real-Time Multi-Business & Multi-Branch Sync (Business Owners Only) */}
      {isAdmin && sheetsRealtime && (
        <GoogleSheetsPanel
          activeBusinessId={activeBusinessId || getActiveTenantBusinessId()}
          businessesList={businessesList}
          settings={settings}
          products={products}
          batches={batches}
          sales={sales}
          patients={patients}
          expenses={expenses}
          branches={branches}
          auditLogs={auditLogs}
          isOffline={isOffline}
          realtime={sheetsRealtime}
          onNotify={onNotify}
        />
      )}

      {/* Sample Chemist Starter Loader (Pharmacy only) */}
      {isAdmin && isPharmacy && !hasCatalogData && (
        <div className="bg-blue-50 dark:bg-blue-950/60 border border-blue-200 dark:border-blue-800 rounded-xl p-4 flex flex-wrap items-center justify-between gap-4">
          <div className="text-xs font-semibold text-blue-950 dark:text-blue-200">
            Empty Catalog — Load sample OTC &amp; Rx medicines
          </div>
          <button
            type="button"
            disabled={seeding || isOffline}
            onClick={handleSeedCatalog}
            className="inline-flex items-center gap-2 px-4 py-2 bg-blue-700 hover:bg-blue-800 disabled:opacity-50 text-white text-xs font-semibold rounded-lg cursor-pointer"
          >
            <Database className="w-4 h-4" />
            {seeding ? 'Loading…' : 'Load Sample Catalog'}
          </button>
        </div>
      )}

      <div
        className={`grid grid-cols-1 xl:grid-cols-12 gap-6 items-start ${
          showStoreCard || showStaffCard ? '' : 'hidden'
        }`}
      >
        {/* Store & VAT Configuration */}
        <form
          onSubmit={handleSaveSettings}
          className={`${showStaffCard ? 'xl:col-span-6' : 'xl:col-span-12'} bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl overflow-hidden ${
            showStoreCard ? '' : 'hidden'
          }`}
        >
          <div className="px-6 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center gap-2.5">
            <Store className="w-4 h-4 text-blue-700 dark:text-blue-400" />
            <h3 className="text-base font-bold text-slate-900 dark:text-slate-100">
              Store Profile &amp; VAT
            </h3>
          </div>

          <div className="p-6 grid grid-cols-1 sm:grid-cols-2 gap-4 text-xs">
            <ProductCameraCapture
              value={form.logoUrl || ''}
              onChange={(nextUrl) => updateStoreField('logoUrl', nextUrl)}
              onNotify={onNotify}
              disabled={!isAdmin}
              emptyVariant="store"
              itemLabel="Store logo"
              title={isPharmacy ? 'Pharmacy Logo / Owner Image' : 'Business Logo / Owner Image'}
              subtitle="Upload or snap your business logo or owner photo shown on the POS header and receipts"
            />
            <div>
              <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                {isPharmacy ? 'Business / Pharmacy Name (Constant for All Staff) *' : 'Business Name (Constant for All Staff) *'}
              </label>
              <input type="text" required disabled={!isAdmin} value={form.pharmacyName} onChange={(e) => updateStoreField('pharmacyName', e.target.value)} className={inputCls} />
            </div>
            <div>
              <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">Branch *</label>
              <input type="text" required disabled={!isAdmin} value={form.branchName} onChange={(e) => updateStoreField('branchName', e.target.value)} className={inputCls} />
            </div>
            <div>
              <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">Phone *</label>
              <input type="text" required disabled={!isAdmin} value={form.phone} onChange={(e) => updateStoreField('phone', e.target.value)} className={inputCls} />
            </div>
            <div>
              <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">Address *</label>
              <input type="text" required disabled={!isAdmin} value={form.address} onChange={(e) => updateStoreField('address', e.target.value)} className={inputCls} />
            </div>
            {isPharmacy && (
              <div>
                <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">PPB License No.</label>
                <input type="text" disabled={!isAdmin} value={form.ppbLicense || ''} onChange={(e) => updateStoreField('ppbLicense', e.target.value)} className={`${inputCls} font-mono-num`} />
              </div>
            )}
            <div>
              <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">KRA PIN</label>
              <input type="text" disabled={!isAdmin} value={form.kraPin || ''} onChange={(e) => updateStoreField('kraPin', e.target.value)} className={`${inputCls} font-mono-num`} />
            </div>
            <div>
              <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">VAT Rate (%)</label>
              <input type="number" min={0} max={50} step="0.5" disabled={!isAdmin} value={form.defaultVatRate} onChange={(e) => updateStoreField('defaultVatRate', Number(e.target.value))} className={`${inputCls} font-mono-num`} />
            </div>
            <div>
              <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">Expiry Alert (Days)</label>
              <input type="number" min={1} max={365} disabled={!isAdmin} value={form.expiryAlertDays} onChange={(e) => updateStoreField('expiryAlertDays', Number(e.target.value))} className={`${inputCls} font-mono-num`} />
            </div>
            <div>
              <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">M-Pesa Paybill</label>
              <input type="text" disabled={!isAdmin} value={form.mpesaPaybill || ''} placeholder="Optional" onChange={(e) => updateStoreField('mpesaPaybill', e.target.value)} className={`${inputCls} font-mono-num`} />
            </div>
            <div>
              <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">M-Pesa Till</label>
              <input type="text" disabled={!isAdmin} value={form.mpesaTill || ''} placeholder="Optional" onChange={(e) => updateStoreField('mpesaTill', e.target.value)} className={`${inputCls} font-mono-num`} />
            </div>
            <div>
              <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">Daily Sales Goal (KES)</label>
              <input
                type="number"
                min={0}
                step="500"
                disabled={!isAdmin}
                value={form.dailyRevenueGoal ?? 50000}
                onChange={(e) => updateStoreField('dailyRevenueGoal', Number(e.target.value))}
                className={`${inputCls} font-mono-num`}
              />
            </div>
            <div>
              <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">Low Stock Alert Threshold</label>
              <input
                type="number"
                min={0}
                max={10000}
                disabled={!isAdmin}
                value={form.lowStockDefaultThreshold}
                onChange={(e) => updateStoreField('lowStockDefaultThreshold', Number(e.target.value))}
                className={`${inputCls} font-mono-num`}
              />
            </div>
            <div>
              <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">Business Day End Time</label>
              <input
                type="time"
                disabled={!isAdmin}
                value={form.businessDayEndTime || '23:59'}
                onChange={(e) => updateStoreField('businessDayEndTime', e.target.value)}
                className={`${inputCls} font-mono-num`}
              />
              <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-1">
                Dashboard totals stay intact even if a shift closes early, and reset only at this time.
              </p>
            </div>
            <div className="flex items-start pt-5">
              <label className="inline-flex items-start gap-2.5 text-xs font-semibold text-slate-800 dark:text-slate-200 cursor-pointer">
                <input
                  type="checkbox"
                  disabled={!isAdmin}
                  checked={form.autoPrintMpesaReceipt !== false}
                  onChange={(e) => updateStoreField('autoPrintMpesaReceipt', e.target.checked)}
                  className="mt-0.5 rounded border-slate-300 text-emerald-600 focus:ring-emerald-600"
                />
                <span>
                  Auto-print receipt on M-Pesa payment
                  <span className="block font-normal text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                    Immediately reflects confirmed M-Pesa payment and triggers the print prompt.
                  </span>
                </span>
              </label>
            </div>
            <div className="sm:col-span-2">
              <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">Receipt Footer</label>
              <textarea rows={2} disabled={!isAdmin} value={form.receiptFooter || ''} onChange={(e) => updateStoreField('receiptFooter', e.target.value)} className={inputCls} />
            </div>

            {/* Customer Loyalty Program Configuration */}
            {/* Loyalty Program Settings (Professional Plan) */}
            <div className="sm:col-span-2 pt-3 mt-1 border-t border-slate-200 dark:border-slate-800 space-y-3">
              {!canUseLoyalty && (
                <PlanUpgradeGate
                  mode={!isSubActive ? 'expired' : 'upgrade'}
                  featureKey="customer_loyalty"
                  compact
                  onOpenBilling={onOpenBilling}
                />
              )}
              <div className="flex flex-wrap items-center justify-between gap-2">
                <label className="inline-flex items-center gap-2 font-bold text-slate-900 dark:text-slate-100 cursor-pointer">
                  <input
                    type="checkbox"
                    disabled={!isAdmin || !canUseLoyalty}
                    checked={canUseLoyalty && form.loyaltyEnabled !== false}
                    onChange={(e) => updateStoreField('loyaltyEnabled', e.target.checked)}
                    className="rounded border-slate-300 text-blue-700"
                  />
                  <Award className="w-4 h-4 text-amber-600" />
                  Enable Customer Loyalty Points &amp; Tiers
                </label>
              </div>
              {canUseLoyalty && form.loyaltyEnabled !== false && (
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                  <div>
                    <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                      Pts / KSh 100
                    </label>
                    <input
                      type="number"
                      min={0}
                      max={1000}
                      step="0.5"
                      disabled={!isAdmin}
                      value={form.loyaltyPointsPer100Kes ?? 1}
                      onChange={(e) => updateStoreField('loyaltyPointsPer100Kes', Number(e.target.value))}
                      className={`${inputCls} font-mono-num`}
                    />
                  </div>
                  <div>
                    <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                      KSh / Point
                    </label>
                    <input
                      type="number"
                      min={0}
                      max={1000}
                      step="0.5"
                      disabled={!isAdmin}
                      value={form.loyaltyRedeemKesPerPoint ?? 1}
                      onChange={(e) => updateStoreField('loyaltyRedeemKesPerPoint', Number(e.target.value))}
                      className={`${inputCls} font-mono-num`}
                    />
                  </div>
                  <div>
                    <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                      Silver Tier (KSh)
                    </label>
                    <input
                      type="number"
                      min={0}
                      step="1000"
                      disabled={!isAdmin}
                      value={form.loyaltyTierSilverThreshold ?? 10000}
                      onChange={(e) => updateStoreField('loyaltyTierSilverThreshold', Number(e.target.value))}
                      className={`${inputCls} font-mono-num`}
                    />
                  </div>
                  <div>
                    <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                      Gold Tier (KSh)
                    </label>
                    <input
                      type="number"
                      min={0}
                      step="1000"
                      disabled={!isAdmin}
                      value={form.loyaltyTierGoldThreshold ?? 50000}
                      onChange={(e) => updateStoreField('loyaltyTierGoldThreshold', Number(e.target.value))}
                      className={`${inputCls} font-mono-num`}
                    />
                  </div>
                </div>
              )}
            </div>

            {/* Auto Email Reports Configuration */}
            <div className="sm:col-span-2 pt-3 mt-1 border-t border-slate-200 dark:border-slate-800 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <label className="inline-flex items-center gap-2 font-bold text-slate-900 dark:text-slate-100 cursor-pointer">
                  <input
                    type="checkbox"
                    disabled={!isAdmin}
                    checked={Boolean(form.autoEmailReportsEnabled)}
                    onChange={(e) => {
                      setFormDirty(true);
                      setForm({
                        ...form,
                        autoEmailReportsEnabled: e.target.checked,
                        autoReportEmail: form.autoReportEmail || staff.email,
                      });
                    }}
                    className="rounded border-slate-300 text-blue-700"
                  />
                  Auto Email Daily Financial Reports (with Excel CSV)
                </label>
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-[11px] font-semibold text-slate-600 dark:text-slate-300">
                    {emailServerActive
                      ? `Email Server Active (${emailProviderName.toUpperCase()})`
                      : 'Requires SMTP / RESEND_API_KEY'}
                  </span>
                  {emailServerActive && isAdmin && (
                    <button
                      type="button"
                      disabled={sendingTestEmail}
                      onClick={() => void handleSendTestEmail()}
                      className="px-2.5 py-1 text-[11px] font-semibold bg-blue-50 hover:bg-blue-100 dark:bg-blue-950/60 dark:hover:bg-blue-900/60 text-blue-700 dark:text-blue-300 border border-blue-200 dark:border-blue-800 rounded-lg cursor-pointer disabled:opacity-60"
                    >
                      {sendingTestEmail ? 'Sending…' : 'Send Test Email'}
                    </button>
                  )}
                </div>
              </div>
              {testEmailStatus && (
                <div
                  className={`px-3 py-2 rounded-lg text-[11px] font-medium border ${
                    testEmailStatus.ok
                      ? 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-800 dark:text-emerald-200 border-emerald-200 dark:border-emerald-800'
                      : 'bg-red-50 dark:bg-red-950/40 text-red-800 dark:text-red-200 border-red-200 dark:border-red-800'
                  }`}
                >
                  {testEmailStatus.message}
                </div>
              )}

              {form.autoEmailReportsEnabled && (
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div className="sm:col-span-1">
                    <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                      Recipient Email *
                    </label>
                    <input
                      type="email"
                      required={Boolean(form.autoEmailReportsEnabled)}
                      disabled={!isAdmin}
                      value={form.autoReportEmail || ''}
                      onChange={(e) => updateStoreField('autoReportEmail', e.target.value)}
                      placeholder={staff.email}
                      className={inputCls}
                    />
                  </div>
                  <div>
                    <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                      Auto-Send Trigger
                    </label>
                    <select
                      disabled={!isAdmin}
                      value={form.autoReportCadence || 'on_eod_close'}
                      onChange={(e) =>
                        updateStoreField(
                          'autoReportCadence',
                          e.target.value as 'on_eod_close' | 'daily_scheduled' | 'both'
                        )
                      }
                      className={inputCls}
                    >
                      <option value="on_eod_close">On End-of-Day Reset</option>
                      <option value="daily_scheduled">Daily Scheduled Time</option>
                      <option value="both">Both EOD &amp; Scheduled</option>
                    </select>
                  </div>
                  <div>
                    <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                      Scheduled Time
                    </label>
                    <input
                      type="time"
                      disabled={!isAdmin || form.autoReportCadence === 'on_eod_close'}
                      value={form.autoReportTime || '20:00'}
                      onChange={(e) => updateStoreField('autoReportTime', e.target.value)}
                      className={`${inputCls} font-mono-num disabled:opacity-50`}
                    />
                  </div>
                </div>
              )}
            </div>
          </div>

          {isAdmin && (
            <div className="px-6 py-4 bg-slate-50 dark:bg-slate-950 border-t border-slate-200 dark:border-slate-800 flex justify-end">
              <button
                type="submit"
                disabled={savingSettings}
                className="inline-flex items-center gap-2 px-5 py-2 bg-blue-700 hover:bg-blue-800 disabled:opacity-50 text-white text-xs font-semibold rounded-lg cursor-pointer"
              >
                <Save className="w-4 h-4" />
                {savingSettings ? 'Saving…' : 'Save Store Settings'}
              </button>
            </div>
          )}
        </form>

        {/* Staff RBAC Directory + Email Onboarding Invites */}
        <div
          className={`${showStoreCard ? 'xl:col-span-6' : 'xl:col-span-12'} bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl overflow-hidden ${
            showStaffCard ? '' : 'hidden'
          }`}
        >
          <div className="px-6 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-2.5">
            <div className="flex items-center gap-2.5">
              <Shield className="w-4 h-4 text-blue-700 dark:text-blue-400" />
              <h3 className="text-base font-bold text-slate-900 dark:text-slate-100">Staff &amp; Onboarding</h3>
            </div>
            {isAdmin && (
              <button
                type="button"
                disabled={isOffline}
                onClick={() => setInviteOpen((v) => !v)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-blue-700 hover:bg-blue-800 disabled:opacity-50 text-white text-xs font-semibold rounded-lg cursor-pointer whitespace-nowrap"
              >
                <UserPlus className="w-3.5 h-3.5" />
                Add Staff
              </button>
            )}
          </div>

          {isAdmin && inviteOpen && (
            <form
              onSubmit={handleCreateInvite}
              className="p-5 bg-blue-50/70 dark:bg-blue-950/40 border-b border-blue-200 dark:border-blue-800 space-y-3 text-xs"
            >
              <div className="flex items-center justify-between">
                <span className="font-bold text-blue-950 dark:text-blue-200">
                  Pre-Approve &amp; Email Staff Invite
                </span>
                <span className="text-[11px] font-medium text-slate-600 dark:text-slate-400">
                  {emailServerActive ? 'Email Server Active' : 'Link + Mail App'}
                </span>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                <input
                  type="text"
                  required
                  value={inviteName}
                  onChange={(e) => setInviteName(e.target.value)}
                  placeholder={isPharmacy ? 'Full Name (e.g. Dr. Jane Njeri)' : 'Full Name (e.g. Jane Njeri)'}
                  className="px-3 py-2 bg-white dark:bg-slate-900 border border-blue-200 dark:border-blue-800 rounded-lg text-slate-900 dark:text-slate-100"
                />
                <input
                  type="email"
                  required
                  value={inviteEmail}
                  onChange={(e) => setInviteEmail(e.target.value)}
                  placeholder={isPharmacy ? 'staff@chemist.co.ke' : 'staff@business.co.ke'}
                  className="px-3 py-2 bg-white dark:bg-slate-900 border border-blue-200 dark:border-blue-800 rounded-lg text-slate-900 dark:text-slate-100"
                />
                <select
                  value={inviteRole}
                  onChange={(e) => setInviteRole(e.target.value as StaffRole)}
                  className="px-2.5 py-2 bg-white dark:bg-slate-900 border border-blue-200 dark:border-blue-800 rounded-lg text-slate-900 dark:text-slate-100"
                >
                  <option value="cashier">Cashier — POS checkout &amp; customers</option>
                  <option value="pharmacist">{isPharmacy ? 'Pharmacist / Manager — Stock & Rx' : 'Sales Manager — Stock & suppliers'}</option>
                  <option value="accountant">Accountant — Reports &amp; sales (read-only)</option>
                  <option value="admin">Business Owner / Admin — Full control</option>
                </select>
                {isPharmacy && (
                  <input
                    type="text"
                    value={inviteLicense}
                    onChange={(e) => setInviteLicense(e.target.value)}
                    placeholder="PPB License (Optional)"
                    className="px-3 py-2 bg-white dark:bg-slate-900 border border-blue-200 dark:border-blue-800 rounded-lg text-slate-900 dark:text-slate-100 font-mono-num"
                  />
                )}
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="submit"
                  disabled={creatingInvite}
                  className="inline-flex items-center gap-1.5 px-4 py-2 bg-blue-700 hover:bg-blue-800 disabled:opacity-60 text-white font-semibold rounded-lg cursor-pointer"
                >
                  <Send className="w-3.5 h-3.5" />
                  {creatingInvite ? 'Creating…' : 'Create & Email Invite'}
                </button>
              </div>

              {lastCreatedInvite && (
                <div className="p-3 rounded-lg bg-white dark:bg-slate-900 border border-blue-200 dark:border-blue-800 flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <div className="font-semibold text-slate-900 dark:text-slate-100 font-mono-num">
                      {lastCreatedInvite.code}
                    </div>
                    <div className="text-[11px] text-slate-500 dark:text-slate-400">
                      {lastCreatedInvite.emailSent ? 'Email sent' : 'Share link or open Mail App'}
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    <a
                      href={`mailto:${encodeURIComponent(lastCreatedInvite.email)}?subject=${encodeURIComponent(
                        `Staff Invite: ${settings.pharmacyName}`
                      )}&body=${encodeURIComponent(
                        `Invite Code: ${lastCreatedInvite.code}\nLink: ${lastCreatedInvite.url}`
                      )}`}
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 bg-blue-50 dark:bg-blue-950/60 text-blue-700 dark:text-blue-300 font-semibold rounded-md"
                    >
                      <Mail className="w-3.5 h-3.5" />
                      Mail App
                    </a>
                    <button
                      type="button"
                      onClick={() => void handleCopyInviteUrl(lastCreatedInvite.code, lastCreatedInvite.email)}
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 bg-slate-100 dark:bg-slate-800 text-slate-800 dark:text-slate-200 font-semibold rounded-md cursor-pointer"
                    >
                      <Copy className="w-3.5 h-3.5" />
                      Copy Link
                    </button>
                  </div>
                </div>
              )}
            </form>
          )}

          {!isAdmin ? (
            <div className="p-6 text-xs text-slate-600 dark:text-slate-400">
              Role: <span className="font-semibold text-slate-900 dark:text-slate-100 capitalize">{staff.role}</span>
            </div>
          ) : (
            <>
              <div className="divide-y divide-slate-100 dark:divide-slate-800">
                {staffList.map((member) => {
                  const memberPhoto = sanitizeProductPhotoUrl(member.photoUrl);
                  const memberInitials = (member.displayName || member.email || 'ST')
                    .split(/\s+/)
                    .filter(Boolean)
                    .slice(0, 2)
                    .map((part) => part[0]?.toUpperCase() || '')
                    .join('');
                  return (
                  <div key={member.uid} className="p-4 flex flex-wrap items-center justify-between gap-3 text-xs">
                    <div className="flex items-center gap-3 min-w-0">
                      {memberPhoto ? (
                        <img
                          src={memberPhoto}
                          alt={member.displayName}
                          referrerPolicy="no-referrer"
                          className="w-9 h-9 rounded-full object-cover border border-slate-200 dark:border-slate-700 shrink-0"
                        />
                      ) : (
                        <div className="w-9 h-9 rounded-full bg-blue-50 dark:bg-blue-950 border border-blue-200 dark:border-blue-800 text-blue-700 dark:text-blue-300 text-xs font-bold flex items-center justify-center shrink-0">
                          {memberInitials || 'ST'}
                        </div>
                      )}
                      <div className="min-w-0">
                        <div className="font-semibold text-slate-900 dark:text-slate-100 truncate">{member.displayName}</div>
                        <div className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                          {member.email} · {member.branchName || settings.branchName || 'Main Branch'}
                        </div>
                      </div>
                    </div>
                    <div className="flex flex-wrap items-center gap-2 shrink-0">
                      <select
                        aria-label={`Assign branch for ${member.displayName}`}
                        value={member.branchId || MAIN_BRANCH_ID}
                        disabled={isOffline}
                        onChange={(e) => void handleUpdateStaffBranch(member, e.target.value)}
                        className="px-2 py-1.5 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-md text-xs font-medium text-slate-900 dark:text-slate-100 max-w-[140px]"
                      >
                        <option value={MAIN_BRANCH_ID}>{settings.branchName || 'Main Branch'}</option>
                        {branches
                          .filter((b) => b.active && b.id !== MAIN_BRANCH_ID)
                          .map((b) => (
                            <option key={b.id} value={b.id}>
                              {b.name}
                            </option>
                          ))}
                      </select>
                      <select
                        value={member.role}
                        disabled={member.uid === staff.uid}
                        onChange={(e) => handleUpdateStaffRole(member, e.target.value as StaffRole, member.active)}
                        className="px-2 py-1.5 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-md text-xs font-medium text-slate-900 dark:text-slate-100"
                      >
                        <option value="admin">Owner / Admin</option>
                        <option value="pharmacist">{isPharmacy ? 'Pharmacist' : 'Sales Manager'}</option>
                        <option value="accountant">Accountant</option>
                        <option value="cashier">Cashier</option>
                      </select>
                      <button
                        type="button"
                        disabled={member.uid === staff.uid}
                        onClick={() => handleUpdateStaffRole(member, member.role, !member.active)}
                        className={`px-2.5 py-1.5 rounded-md text-xs font-semibold border cursor-pointer disabled:opacity-50 ${
                          member.active
                            ? 'bg-emerald-50 dark:bg-emerald-950/60 border-emerald-200 dark:border-emerald-800 text-emerald-700 dark:text-emerald-400'
                            : 'bg-amber-50 dark:bg-amber-950/60 border-amber-200 dark:border-amber-800 text-amber-800 dark:text-amber-300'
                        }`}
                      >
                        {member.active ? 'Active' : 'Activate'}
                      </button>
                    </div>
                  </div>
                  );
                })}
              </div>

              {staffInvites.length > 0 && (
                <div className="border-t border-slate-200 dark:border-slate-800">
                  <div className="px-4 py-2.5 bg-slate-50 dark:bg-slate-950 text-[11px] font-bold text-slate-600 dark:text-slate-400">
                    Onboarding Invites
                  </div>
                  <div className="divide-y divide-slate-100 dark:divide-slate-800">
                    {staffInvites.map((inv) => {
                      const expMs = getInviteExpiryMs(inv);
                      const isExpired = Boolean(expMs && Date.now() >= expMs && inv.status === 'pending');
                      const expiryLabel = expMs
                        ? isExpired
                          ? 'Expired'
                          : `Expires ${Math.max(1, Math.ceil((expMs - Date.now()) / (60 * 60 * 1000)))}h`
                        : null;
                      return (
                      <div key={inv.id} className="px-4 py-3 flex items-center justify-between gap-2 text-xs">
                        <div className="min-w-0">
                          <div className="font-semibold text-slate-900 dark:text-slate-100 truncate">
                            {inv.displayName}{' '}
                            <span className="font-mono-num text-[11px] text-blue-700 dark:text-blue-400">
                              ({inv.inviteCode})
                            </span>
                            {expiryLabel && (
                              <span
                                className={`ml-1.5 text-[10px] font-bold uppercase ${
                                  isExpired
                                    ? 'text-red-600 dark:text-red-400'
                                    : 'text-amber-700 dark:text-amber-400'
                                }`}
                              >
                                · {expiryLabel}
                              </span>
                            )}
                          </div>
                          <div className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                            {inv.email} · {formatInviteRoleLabel(inv.role)}
                          </div>
                        </div>
                        <div className="flex items-center gap-1.5 shrink-0">
                          {inv.status === 'pending' ? (
                            <>
                              <button
                                type="button"
                                onClick={() => void handleCopyInviteUrl(inv.inviteCode, inv.email)}
                                className="px-2 py-1 bg-slate-100 dark:bg-slate-800 rounded text-[11px] font-medium cursor-pointer"
                              >
                                {copiedCode === inv.inviteCode ? (
                                  <Check className="w-3.5 h-3.5 text-emerald-600 inline" />
                                ) : (
                                  'Copy'
                                )}
                              </button>
                              <button
                                type="button"
                                onClick={() => void handleRevokeInvite(inv)}
                                className="px-2 py-1 text-red-700 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/40 rounded text-[11px] font-medium cursor-pointer"
                              >
                                Revoke
                              </button>
                            </>
                          ) : (
                            <span
                              className={`text-[11px] font-semibold capitalize ${
                                inv.status === 'claimed'
                                  ? 'text-emerald-700 dark:text-emerald-400'
                                  : 'text-slate-400'
                              }`}
                            >
                              {inv.status}
                            </span>
                          )}
                        </div>
                      </div>
                      );
                    })}
                  </div>
                </div>
              )}
            </>
          )}
        </div>
      </div>

      {/* Unified All Onboarded Emails Directory (Admin / Owner) */}
      {isAdmin && (
        <div
          className={`bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl overflow-hidden ${
            matchesSetting('onboarded') ? '' : 'hidden'
          }`}
        >
          <div className="px-6 py-4 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <Mail className="w-4 h-4 text-blue-700 dark:text-blue-400" />
              <div>
                <h3 className="text-base font-bold text-slate-900 dark:text-slate-100">
                  All Onboarded Emails ({onboardedDirectory.allCount})
                </h3>
                <p className="text-[11px] text-slate-500 dark:text-slate-400">
                  {onboardedDirectory.activeCount} active · {onboardedDirectory.pendingCount} pending / invited
                </p>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <div className="relative">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={emailSearch}
                  onChange={(e) => setEmailSearch(e.target.value)}
                  placeholder="Search email, name, code…"
                  className="pl-8 pr-3 py-1.5 text-xs bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100 w-52"
                />
              </div>

              <div className="flex items-center gap-1 bg-slate-100 dark:bg-slate-800 p-1 rounded-lg text-[11px]">
                {(['all', 'active', 'pending', 'revoked'] as const).map((tab) => (
                  <button
                    key={tab}
                    type="button"
                    onClick={() => setEmailFilter(tab)}
                    className={`px-2.5 py-1 rounded-md font-semibold capitalize cursor-pointer ${
                      emailFilter === tab
                        ? 'bg-white dark:bg-slate-900 text-blue-700 dark:text-blue-400 shadow-xs'
                        : 'text-slate-600 dark:text-slate-400'
                    }`}
                  >
                    {tab}
                  </button>
                ))}
              </div>

              {onboardedDirectory.allRows.length > 0 && (
                <button
                  type="button"
                  onClick={() =>
                    downloadExcelCsv({
                      filename: `bluecross-onboarded-emails-${new Date().toISOString().slice(0, 10)}.csv`,
                      reportTitle: 'ONBOARDED STAFF & EMAIL ACCESS DIRECTORY',
                      pharmacyName: settings.pharmacyName,
                      branchName: settings.branchName,
                      filterLabel: `Filter: ${emailFilter.toUpperCase()}`,
                      summaryRows: [
                        ['Total Onboarded Records', onboardedDirectory.allCount],
                        ['Active Accounts', onboardedDirectory.activeCount],
                        ['Pending Invites / Approval', onboardedDirectory.pendingCount],
                      ],
                      headers: isPharmacy
                        ? ['Email', 'Name', 'Role', 'Status', 'Source / Code', 'PPB License', 'Updated']
                        : ['Email', 'Name', 'Role', 'Status', 'Source / Code', 'Updated'],
                      rows: onboardedDirectory.allRows.map((r) =>
                        isPharmacy
                          ? [
                              r.email,
                              r.displayName,
                              r.role.toUpperCase(),
                              r.statusLabel,
                              r.sourceLabel,
                              r.ppbLicense || '',
                              r.dateLabel,
                            ]
                          : [
                              r.email,
                              r.displayName,
                              r.role === 'pharmacist' ? 'MANAGER' : r.role.toUpperCase(),
                              r.statusLabel,
                              r.sourceLabel,
                              r.dateLabel,
                            ]
                      ),
                    })
                  }
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 border border-slate-200 dark:border-slate-700 rounded-lg text-xs font-semibold text-slate-700 dark:text-slate-200 cursor-pointer"
                >
                  <Download className="w-3.5 h-3.5" />
                  Export Emails CSV
                </button>
              )}
            </div>
          </div>

          {onboardedDirectory.rows.length === 0 ? (
            <div className="p-8 text-center text-xs text-slate-500 dark:text-slate-400">
              No onboarded emails match the current filter.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 text-[11px] font-semibold text-slate-600 dark:text-slate-400">
                    <th className="py-3 px-4">Email Address</th>
                    <th className="py-3 px-4">Name</th>
                    <th className="py-3 px-4">Role</th>
                    <th className="py-3 px-4">Status</th>
                    <th className="py-3 px-4">Onboarding Source</th>
                    <th className="py-3 px-4">Updated</th>
                    <th className="py-3 px-4 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {onboardedDirectory.rows.map((row) => (
                    <tr key={row.key} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40">
                      <td className="py-3 px-4 font-mono-num font-semibold text-slate-900 dark:text-slate-100">
                        {row.email}
                      </td>
                      <td className="py-3 px-4 text-slate-700 dark:text-slate-300">
                        {row.displayName}
                        {isPharmacy && row.ppbLicense ? (
                          <span className="ml-1.5 text-[10px] font-mono-num text-slate-400">
                            ({row.ppbLicense})
                          </span>
                        ) : null}
                      </td>
                      <td className="py-3 px-4 capitalize font-medium text-slate-700 dark:text-slate-300">
                        {!isPharmacy && row.role === 'pharmacist' ? 'manager' : row.role}
                      </td>
                      <td className="py-3 px-4">
                        <span
                          className={`inline-flex items-center px-2 py-0.5 rounded-md text-[11px] font-semibold border ${
                            row.statusGroup === 'active'
                              ? 'bg-emerald-50 dark:bg-emerald-950/50 border-emerald-200 dark:border-emerald-800 text-emerald-700 dark:text-emerald-400'
                              : row.statusGroup === 'pending'
                              ? 'bg-amber-50 dark:bg-amber-950/50 border-amber-200 dark:border-amber-800 text-amber-800 dark:text-amber-300'
                              : 'bg-slate-100 dark:bg-slate-800 border-slate-200 dark:border-slate-700 text-slate-500'
                          }`}
                        >
                          {row.statusLabel}
                        </span>
                      </td>
                      <td className="py-3 px-4 font-mono-num text-[11px] text-slate-500 dark:text-slate-400">
                        {row.sourceLabel}
                      </td>
                      <td className="py-3 px-4 font-mono-num text-[11px] text-slate-500 dark:text-slate-400">
                        {row.dateLabel}
                      </td>
                      <td className="py-3 px-4 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={async () => {
                              await navigator.clipboard.writeText(row.email);
                              setCopiedEmail(row.email);
                              window.setTimeout(() => setCopiedEmail(null), 1800);
                              onNotify(`Copied ${row.email}`, 'info');
                            }}
                            className="inline-flex items-center gap-1 px-2.5 py-1 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 rounded-md text-[11px] font-semibold cursor-pointer"
                          >
                            {copiedEmail === row.email ? (
                              <Check className="w-3 h-3 text-emerald-600" />
                            ) : (
                              <Copy className="w-3 h-3" />
                            )}
                            Copy
                          </button>
                          {row.invite && (
                            <button
                              type="button"
                              disabled={isOffline || resendingCode === row.invite.inviteCode}
                              onClick={async () => {
                                const inv = row.invite!;
                                setResendingCode(inv.inviteCode);
                                const newExpMs = Date.now() + 24 * 60 * 60 * 1000;
                                const newExpIso = new Date(newExpMs).toISOString();
                                if (inv.status === 'pending') {
                                  try {
                                    await updateDoc(doc(db, 'staffInvites', inv.inviteCode), {
                                      expiresAt: Timestamp.fromMillis(newExpMs),
                                      expiresAtIso: newExpIso,
                                      updatedAt: serverTimestamp(),
                                    });
                                  } catch {
                                    // Still attempt email resend
                                  }
                                }
                                const result = await dispatchOnboardingEmail({
                                  to: inv.email,
                                  displayName: inv.displayName,
                                  role: inv.role,
                                  inviteCode: inv.inviteCode,
                                  inviteUrl: buildInviteUrl(inv.inviteCode, inv.email),
                                  expiresAtIso: newExpIso,
                                });
                                setResendingCode(null);
                                onNotify(
                                  result.sent
                                    ? `Re-sent fresh 24h invite email to ${inv.email}.`
                                    : result.error || 'Could not reach email service. Copy invite link instead.',
                                  result.sent ? 'success' : 'error'
                                );
                              }}
                              className="inline-flex items-center gap-1 px-2.5 py-1 bg-blue-50 dark:bg-blue-950/60 hover:bg-blue-100 border border-blue-200 dark:border-blue-800 text-blue-700 dark:text-blue-300 rounded-md text-[11px] font-semibold cursor-pointer disabled:opacity-50"
                            >
                              <Send className="w-3 h-3" />
                              {resendingCode === row.invite.inviteCode ? 'Sending…' : 'Resend'}
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* Branches Directory Management (Admin / Owner) */}
      {isAdmin && (
        <div
          className={`bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl overflow-hidden ${
            matchesSetting('branches') ? '' : 'hidden'
          }`}
        >
          <div className="px-6 py-4 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <Building2 className="w-4 h-4 text-blue-700 dark:text-blue-400" />
              <div>
                <h3 className="text-base font-bold text-slate-900 dark:text-slate-100">
                  {isPharmacy ? 'Pharmacy Branches' : 'Branches'} ({branches.length + 1})
                </h3>
                <p className="text-[11px] text-slate-500 dark:text-slate-400">
                  Manage multi-branch outlets, stock scoping, and staff branch assignments
                </p>
              </div>
            </div>
            <button
              type="button"
              disabled={isOffline}
              onClick={() => {
                if (!canUseMultiBranch || !isSubActive) {
                  onNotify('Multi-branch management requires the Professional Plan (KSh 1,500/month).', 'info');
                  onOpenBilling();
                  return;
                }
                openBranchModal();
              }}
              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 bg-blue-700 hover:bg-blue-800 disabled:opacity-50 text-white text-xs font-semibold rounded-lg cursor-pointer whitespace-nowrap"
            >
              <Plus className="w-3.5 h-3.5" />
              {canUseMultiBranch ? 'Add Branch' : 'Add Branch (Pro)'}
            </button>
          </div>
          {!canUseMultiBranch && (
            <div className="p-4 border-b border-slate-200 dark:border-slate-800">
              <PlanUpgradeGate
                mode={!isSubActive ? 'expired' : 'upgrade'}
                featureKey="multi_branch"
                compact
                onOpenBilling={onOpenBilling}
              />
            </div>
          )}

          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 text-[11px] font-semibold text-slate-600 dark:text-slate-400">
                  <th className="py-3 px-4">Branch Name &amp; Code</th>
                  <th className="py-3 px-4">Phone &amp; Address</th>
                  <th className="py-3 px-4">{isPharmacy ? 'PPB / KRA PIN' : 'KRA PIN'}</th>
                  <th className="py-3 px-4">Status</th>
                  <th className="py-3 px-4 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                <tr className="bg-blue-50/30 dark:bg-blue-950/20">
                  <td className="py-3 px-4">
                    <div className="font-semibold text-slate-900 dark:text-slate-100">
                      {settings.branchName || 'Main Branch'}
                    </div>
                    <div className="text-[11px] font-mono-num text-blue-700 dark:text-blue-400">MAIN · Primary</div>
                  </td>
                  <td className="py-3 px-4 text-slate-600 dark:text-slate-300">
                    {settings.phone} · {settings.address}
                  </td>
                  <td className="py-3 px-4 font-mono-num text-slate-600 dark:text-slate-300">
                    {isPharmacy ? `${settings.ppbLicense || '—'} / ` : ''}{settings.kraPin || '—'}
                  </td>
                  <td className="py-3 px-4">
                    <span className="px-2 py-0.5 rounded bg-emerald-50 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-400 text-[11px] font-semibold">
                      Active
                    </span>
                  </td>
                  <td className="py-3 px-4 text-right text-[11px] text-slate-400">Default Store</td>
                </tr>
                {branches.map((br) => (
                  <tr key={br.id} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40">
                    <td className="py-3 px-4">
                      <div className="font-semibold text-slate-900 dark:text-slate-100">{br.name}</div>
                      <div className="text-[11px] font-mono-num text-slate-500 dark:text-slate-400">
                        {br.code} {br.isMainBranch ? '· Flagship' : ''}
                      </div>
                    </td>
                    <td className="py-3 px-4 text-slate-600 dark:text-slate-300">
                      {br.phone || '—'} · {br.address || '—'}
                    </td>
                    <td className="py-3 px-4 font-mono-num text-slate-600 dark:text-slate-300">
                      {isPharmacy ? `${br.ppbLicense || '—'} / ` : ''}{br.kraPin || '—'}
                    </td>
                    <td className="py-3 px-4">
                      <span
                        className={`px-2 py-0.5 rounded text-[11px] font-semibold ${
                          br.active
                            ? 'bg-emerald-50 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-400'
                            : 'bg-slate-100 dark:bg-slate-800 text-slate-500'
                        }`}
                      >
                        {br.active ? 'Active' : 'Inactive'}
                      </span>
                    </td>
                    <td className="py-3 px-4 text-right whitespace-nowrap">
                      <div className="inline-flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => openBranchModal(br)}
                          className="px-2.5 py-1 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 rounded text-[11px] font-semibold cursor-pointer"
                        >
                          Edit
                        </button>
                        <button
                          type="button"
                          disabled={isOffline}
                          onClick={() => void handleToggleBranchActive(br)}
                          className="px-2.5 py-1 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 rounded text-[11px] font-semibold cursor-pointer disabled:opacity-50"
                        >
                          {br.active ? 'Deactivate' : 'Activate'}
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Security & Operations Audit Log (Admin Only) */}
      {isAdmin && (
        <div
          className={`bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl overflow-hidden ${
            matchesSetting('audit_log') ? '' : 'hidden'
          }`}
        >
          <div className="px-6 py-4 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <FileCheck className="w-4 h-4 text-blue-700 dark:text-blue-400" />
              <div>
                <h3 className="text-base font-bold text-slate-900 dark:text-slate-100">
                  Security &amp; Operations Audit Log ({filteredAuditLogs.length})
                </h3>
                <p className="text-[11px] text-slate-500 dark:text-slate-400">
                  Immutable admin-only trail of sales, stock adjustments, transfers, POs, staff access &amp; exports
                </p>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <div className="relative">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={auditSearch}
                  onChange={(e) => setAuditSearch(e.target.value)}
                  placeholder="Search action, staff, ref…"
                  className="pl-8 pr-3 py-1.5 text-xs bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100 w-48"
                />
              </div>
              <select
                value={auditCategory}
                onChange={(e) => setAuditCategory(e.target.value as 'all' | AuditLogCategory)}
                className="px-2.5 py-1.5 text-xs bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100 capitalize"
              >
                <option value="all">All Categories</option>
                {(isPharmacy
                  ? (['sale', 'inventory', 'prescription', 'supplier', 'branch', 'staff', 'reports', 'settings'] as const)
                  : (['sale', 'inventory', 'supplier', 'branch', 'staff', 'reports', 'settings'] as const)
                ).map(
                  (cat) => (
                    <option key={cat} value={cat}>
                      {cat}
                    </option>
                  )
                )}
              </select>
              {filteredAuditLogs.length > 0 && (
                <button
                  type="button"
                  onClick={() =>
                    downloadExcelCsv({
                      filename: `bluecross-audit-log-${new Date().toISOString().slice(0, 10)}.csv`,
                      reportTitle: 'SECURITY & OPERATIONS AUDIT TRAIL',
                      pharmacyName: settings.pharmacyName,
                      branchName: settings.branchName,
                      filterLabel: `Category: ${auditCategory.toUpperCase()}`,
                      headers: ['Timestamp', 'Category', 'Action', 'Summary', 'Actor', 'Role', 'Entity ID'],
                      rows: filteredAuditLogs.slice(0, 300).map((l) => [
                        formatTimestamp(l.createdAt),
                        l.category.toUpperCase(),
                        l.action,
                        l.summary,
                        l.actorName,
                        l.actorRole.toUpperCase(),
                        l.entityId || '',
                      ]),
                    })
                  }
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 border border-slate-200 dark:border-slate-700 rounded-lg text-xs font-semibold text-slate-700 dark:text-slate-200 cursor-pointer"
                >
                  <Download className="w-3.5 h-3.5" />
                  Audit CSV
                </button>
              )}
            </div>
          </div>

          {filteredAuditLogs.length === 0 ? (
            <div className="p-8 text-center text-xs text-slate-500 dark:text-slate-400">
              No audit log entries match your filter yet.
            </div>
          ) : (
            <div className="overflow-x-auto max-h-80 overflow-y-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 text-[11px] font-semibold text-slate-600 dark:text-slate-400">
                    <th className="py-2.5 px-4">Timestamp</th>
                    <th className="py-2.5 px-3">Category</th>
                    <th className="py-2.5 px-4">Summary &amp; Action</th>
                    <th className="py-2.5 px-4">Performed By</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {filteredAuditLogs.slice(0, 100).map((entry) => (
                    <tr key={entry.id} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40">
                      <td className="py-2.5 px-4 font-mono-num text-[11px] text-slate-500 dark:text-slate-400 whitespace-nowrap">
                        {formatTimestamp(entry.createdAt)}
                      </td>
                      <td className="py-2.5 px-3">
                        <span className="px-2 py-0.5 rounded bg-blue-50 dark:bg-blue-950/60 text-blue-700 dark:text-blue-300 text-[10px] font-bold uppercase">
                          {entry.category}
                        </span>
                      </td>
                      <td className="py-2.5 px-4">
                        <div className="font-medium text-slate-900 dark:text-slate-100">{entry.summary}</div>
                        <div className="text-[11px] font-mono-num text-slate-500 dark:text-slate-400">
                          {entry.action}
                          {entry.entityId ? ` · ${entry.entityId}` : ''}
                        </div>
                      </td>
                      <td className="py-2.5 px-4">
                        <div className="font-semibold text-slate-800 dark:text-slate-200">{entry.actorName}</div>
                        <div className="text-[11px] capitalize text-slate-500 dark:text-slate-400">{entry.actorRole}</div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* Branch Add / Edit Modal */}
      {branchModalOpen && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4">
          <form
            onSubmit={handleSaveBranch}
            className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl w-full max-w-md overflow-hidden shadow-xl"
          >
            <div className="px-6 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
              <h3 className="text-base font-bold text-slate-900 dark:text-slate-100">
                {editingBranch ? `Edit Branch: ${editingBranch.name}` : isPharmacy ? 'Add Pharmacy Branch' : 'Add Branch'}
              </h3>
              <button
                type="button"
                onClick={() => setBranchModalOpen(false)}
                className="p-1.5 text-slate-500 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-6 space-y-3 text-xs">
              <div className="grid grid-cols-3 gap-3">
                <div className="col-span-2">
                  <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    Branch Name *
                  </label>
                  <input
                    type="text"
                    required
                    value={branchNameInput}
                    onChange={(e) => setBranchNameInput(e.target.value)}
                    placeholder="e.g. Westlands Annex"
                    className={inputCls}
                  />
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    Code *
                  </label>
                  <input
                    type="text"
                    required
                    value={branchCodeInput}
                    onChange={(e) => setBranchCodeInput(e.target.value)}
                    placeholder="WST-01"
                    className={`${inputCls} font-mono-num uppercase`}
                  />
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">Phone</label>
                  <input
                    type="text"
                    value={branchPhoneInput}
                    onChange={(e) => setBranchPhoneInput(e.target.value)}
                    placeholder="+254 7..."
                    className={inputCls}
                  />
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">Address</label>
                  <input
                    type="text"
                    value={branchAddressInput}
                    onChange={(e) => setBranchAddressInput(e.target.value)}
                    placeholder="Street / Town"
                    className={inputCls}
                  />
                </div>
              </div>
              <div className={`grid gap-3 ${isPharmacy ? 'grid-cols-2' : 'grid-cols-1'}`}>
                {isPharmacy && (
                  <div>
                    <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">PPB License</label>
                    <input
                      type="text"
                      value={branchPpbInput}
                      onChange={(e) => setBranchPpbInput(e.target.value)}
                      className={`${inputCls} font-mono-num`}
                    />
                  </div>
                )}
                <div>
                  <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">KRA PIN</label>
                  <input
                    type="text"
                    value={branchKraInput}
                    onChange={(e) => setBranchKraInput(e.target.value)}
                    className={`${inputCls} font-mono-num`}
                  />
                </div>
              </div>
              <label className="inline-flex items-center gap-2 font-semibold text-slate-700 dark:text-slate-300 cursor-pointer pt-1">
                <input
                  type="checkbox"
                  checked={branchIsMain}
                  onChange={(e) => setBranchIsMain(e.target.checked)}
                  className="rounded border-slate-300 text-blue-700"
                />
                Flagship / Primary Outlet
              </label>
            </div>
            <div className="px-6 py-4 bg-slate-50 dark:bg-slate-950 border-t border-slate-200 dark:border-slate-800 flex justify-end gap-3">
              <button
                type="button"
                onClick={() => setBranchModalOpen(false)}
                className="px-4 py-2 text-xs font-medium text-slate-700 dark:text-slate-300 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-lg cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={savingBranch || isOffline}
                className="px-5 py-2 bg-blue-700 hover:bg-blue-800 disabled:opacity-50 text-white text-xs font-semibold rounded-lg cursor-pointer"
              >
                {savingBranch ? 'Saving…' : editingBranch ? 'Save Changes' : 'Create Branch'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Super Admin Workspace Reset Danger Zone */}
      {isSuperAdmin && (
        <div
          className={`bg-red-50/70 dark:bg-red-950/30 border border-red-200 dark:border-red-900/60 rounded-2xl p-6 flex flex-wrap items-center justify-between gap-4 ${
            matchesSetting('reset') ? '' : 'hidden'
          }`}
        >
          <div className="flex items-start gap-3">
            <div className="w-10 h-10 rounded-xl bg-red-100 dark:bg-red-950 border border-red-200 dark:border-red-800 flex items-center justify-center text-red-700 dark:text-red-400 shrink-0">
              <AlertTriangle className="w-5 h-5" />
            </div>
            <div>
              <h3 className="text-sm font-bold text-red-950 dark:text-red-200">
                Super Admin Workspace Reset ({SUPER_ADMIN_EMAIL})
              </h3>
              <p className="text-xs text-red-800 dark:text-red-300 mt-0.5 max-w-2xl leading-relaxed">
                Clear all products, batches, sales, shifts, prescriptions, patients, suppliers, purchase orders, expenses, branches, billing records, and offline caches while preserving your Super Admin login.
              </p>
            </div>
          </div>
          <button
            type="button"
            disabled={isOffline || wipingWorkspace}
            onClick={() => {
              setWipeConfirmText('');
              setWipeConfirmOpen(true);
            }}
            className="inline-flex items-center gap-2 px-4 py-2.5 bg-red-600 hover:bg-red-700 disabled:opacity-50 text-white text-xs font-bold rounded-xl cursor-pointer whitespace-nowrap"
          >
            <Trash2 className="w-4 h-4" />
            Clear All Data
          </button>
        </div>
      )}

      {/* Super Admin Clear All Data Confirmation Modal */}
      {wipeConfirmOpen && isSuperAdmin && (
        <div className="fixed inset-0 z-50 bg-slate-900/70 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white dark:bg-slate-900 border border-red-200 dark:border-red-900/60 rounded-2xl w-full max-w-md overflow-hidden shadow-2xl">
            <div className="px-6 py-4 bg-red-50 dark:bg-red-950/50 border-b border-red-200 dark:border-red-900/50 flex items-center justify-between">
              <div className="flex items-center gap-2 text-red-800 dark:text-red-200">
                <AlertTriangle className="w-5 h-5" />
                <h3 className="text-base font-bold">Confirm Complete Data Wipe</h3>
              </div>
              <button
                type="button"
                disabled={wipingWorkspace}
                onClick={() => setWipeConfirmOpen(false)}
                className="p-1.5 text-red-700 dark:text-red-300 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-6 space-y-4 text-xs">
              <p className="text-slate-700 dark:text-slate-300 leading-relaxed">
                This permanently deletes every operational record in Firestore, resets tenant billing ledgers, and clears offline browser caches. Your Super Admin account (<span className="font-mono-num font-semibold">{SUPER_ADMIN_EMAIL}</span>) stays intact.
              </p>
              <div>
                <label className="block font-semibold text-slate-800 dark:text-slate-200 mb-1.5">
                  Type <span className="font-mono-num text-red-600">CLEAR</span> to confirm *
                </label>
                <input
                  type="text"
                  value={wipeConfirmText}
                  onChange={(e) => setWipeConfirmText(e.target.value)}
                  placeholder="CLEAR"
                  className="w-full px-3 py-2 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg font-mono-num uppercase text-slate-900 dark:text-slate-100"
                />
              </div>
            </div>
            <div className="px-6 py-4 bg-slate-50 dark:bg-slate-950 border-t border-slate-200 dark:border-slate-800 flex justify-end gap-3">
              <button
                type="button"
                disabled={wipingWorkspace}
                onClick={() => setWipeConfirmOpen(false)}
                className="px-4 py-2 text-xs font-medium text-slate-700 dark:text-slate-300 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-lg cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={wipingWorkspace || wipeConfirmText.trim().toUpperCase() !== 'CLEAR'}
                onClick={async () => {
                  setWipingWorkspace(true);
                  try {
                    const summary = await wipeSuperAdminWorkspaceData(staff.uid);
                    onWorkspaceReset?.();
                    setWipeConfirmOpen(false);
                    onNotify(
                      `Cleared ${summary.deletedDocs} Firestore records and reset billing & local caches.`,
                      'success'
                    );
                  } catch (err) {
                    onNotify(
                      err instanceof Error ? err.message : 'Workspace reset failed.',
                      'error'
                    );
                  } finally {
                    setWipingWorkspace(false);
                  }
                }}
                className="px-5 py-2 bg-red-600 hover:bg-red-700 disabled:opacity-50 text-white text-xs font-bold rounded-lg cursor-pointer"
              >
                {wipingWorkspace ? 'Wiping All Data…' : 'Wipe Everything Now'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
