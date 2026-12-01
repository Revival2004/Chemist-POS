import React, { useEffect, useMemo, useState } from 'react';
import { deleteDoc, doc, serverTimestamp, setDoc, updateDoc } from 'firebase/firestore';
import {
  Check,
  Copy,
  CreditCard,
  Database,
  Download,
  Eye,
  EyeOff,
  Mail,
  Moon,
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
} from 'lucide-react';
import { downloadExcelCsv, formatTimestamp, sanitizeProductPhotoUrl, sanitizeString } from '../lib/clinical';
import { BOOTSTRAP_ADMIN_EMAIL, db, handleFirestoreError, OperationType } from '../lib/firebase';
import { seedSamplePharmacyData } from '../lib/seedData';
import { useSessionState } from '../lib/sessionProgress';
import { ProductCameraCapture } from '../components/ProductCameraCapture';
import { PWAInstallButton } from '../components/PWAInstallButton';
import {
  BLUEPRINT_LIMITS,
  FontSizePreference,
  FontStylePreference,
  MpesaDarajaConfig,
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
  hasCatalogData: boolean;
  darkMode: boolean;
  fontSize: FontSizePreference;
  fontStyle: FontStylePreference;
  isOffline?: boolean;
  onToggleDarkMode: () => void;
  onChangeFontSize: (size: FontSizePreference) => void;
  onChangeFontStyle: (style: FontStylePreference) => void;
  subscription: SubscriptionPlan | null;
  onOpenBilling: () => void;
  onNavigate?: (tab: 'prescriptions' | 'patients' | 'suppliers' | 'shifts') => void;
  onNotify: (msg: string, tone?: 'success' | 'error' | 'info') => void;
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
  consumerKey: '',
  consumerSecret: '',
  passkey: '',
  callbackUrl: '',
});

export const StaffAndSettingsView: React.FC<StaffAndSettingsViewProps> = ({
  staff,
  staffList,
  staffInvites,
  settings,
  mpesaConfig,
  hasCatalogData,
  darkMode,
  fontSize,
  fontStyle,
  isOffline = false,
  onToggleDarkMode,
  onChangeFontSize,
  onChangeFontStyle,
  subscription,
  onOpenBilling,
  onNavigate,
  onNotify,
}) => {
  // Personal Profile Name (editable by every staff member independently of Business Name)
  const [personalName, setPersonalName] = useSessionState<string>('settings_personal_name', staff.displayName);
  const [personalNameDirty, setPersonalNameDirty] = useSessionState<boolean>('settings_personal_name_dirty', false);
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
  const [showSecrets, setShowSecrets] = useSessionState<boolean>('settings_daraja_show_secrets', false);

  // Pre-Approved Staff Onboarding Invite Form
  const [inviteOpen, setInviteOpen] = useSessionState<boolean>('settings_invite_open', false);
  const [inviteName, setInviteName] = useSessionState<string>('settings_invite_name', '');
  const [inviteEmail, setInviteEmail] = useSessionState<string>('settings_invite_email', '');
  const [inviteRole, setInviteRole] = useSessionState<StaffRole>('settings_invite_role', 'cashier');
  const [inviteLicense, setInviteLicense] = useSessionState<string>('settings_invite_license', '');
  const [creatingInvite, setCreatingInvite] = useState(false);
  const [copiedCode, setCopiedCode] = useState<string | null>(null);
  const [emailServerActive, setEmailServerActive] = useState(false);
  const [lastCreatedInvite, setLastCreatedInvite] = useSessionState<{
    code: string;
    email: string;
    url: string;
    emailSent: boolean;
  } | null>('settings_last_created_invite', null);

  const [emailSearch, setEmailSearch] = useSessionState<string>('settings_email_search', '');
  const [emailFilter, setEmailFilter] = useSessionState<'all' | 'active' | 'pending' | 'revoked'>(
    'settings_email_filter',
    'all'
  );
  const [copiedEmail, setCopiedEmail] = useState<string | null>(null);
  const [resendingCode, setResendingCode] = useState<string | null>(null);

  useEffect(() => {
    if (!personalNameDirty) {
      setPersonalName(staff.displayName);
    }
  }, [staff.displayName, personalNameDirty, setPersonalName]);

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
    fetch('/api/email/config')
      .then((r) => r.json())
      .then((d: { configured?: boolean }) => setEmailServerActive(Boolean(d.configured)))
      .catch(() => setEmailServerActive(false));
  }, []);

  const isAdmin =
    staff.role === 'admin' ||
    staff.email.toLowerCase() === BOOTSTRAP_ADMIN_EMAIL.toLowerCase();

  const isLifetimePro =
    subscription?.plan === 'pro' &&
    (subscription.lastPaymentRef === 'LIFETIME-PRO-OWNER' || subscription.nextBillingDate === '2099-12-31');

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

  const writeStoreSettingsDoc = async (sourceForm: StoreSettings) => {
    const cleanBusinessName = sanitizeString(
      sourceForm.pharmacyName.trim(),
      BLUEPRINT_LIMITS.pharmacyNameMax
    );
    if (!cleanBusinessName) {
      throw new Error('Business / Pharmacy Name cannot be empty.');
    }
    const cleanReportEmail = sanitizeString(
      (sourceForm.autoReportEmail || '').trim().toLowerCase(),
      BLUEPRINT_LIMITS.emailMax
    );
    const rawTime = String(sourceForm.autoReportTime || '20:00').trim();
    const validTime = /^\d{2}:\d{2}$/.test(rawTime) ? rawTime : '20:00';
    const goalVal = Math.max(0, Math.min(100000000, Number(sourceForm.dailyRevenueGoal) || 0));

    await setDoc(doc(db, 'settings', 'store'), {
      pharmacyName: cleanBusinessName,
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
      lastAutoReportDate: sanitizeString(sourceForm.lastAutoReportDate || '', 20),
      updatedByUid: staff.uid,
      updatedAt: serverTimestamp(),
    });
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
      onNotify('Enter the business / pharmacy name.', 'error');
      return;
    }
    if (isOffline) {
      onNotify('Saving names is unavailable while offline.', 'info');
      return;
    }
    setSavingPersonalName(true);
    try {
      await updateDoc(doc(db, 'staff', staff.uid), {
        displayName: cleanName,
        updatedAt: serverTimestamp(),
      });
      setPersonalName(cleanName);
      setPersonalNameDirty(false);

      if (isAdmin) {
        await writeStoreSettingsDoc(form);
        onNotify(
          `Saved Business Name "${form.pharmacyName.trim()}" and Name "${cleanName}".`,
          'success'
        );
      } else {
        onNotify(`Personal greeting name saved as "${cleanName}".`, 'success');
      }
    } catch (error) {
      handleFirestoreError(error, OperationType.WRITE, isAdmin ? 'settings/store' : `staff/${staff.uid}`);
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
    setSavingSettings(true);
    try {
      await writeStoreSettingsDoc(form);
      onNotify('Store settings saved.', 'success');
    } catch (error) {
      handleFirestoreError(error, OperationType.WRITE, 'settings/store');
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
        consumerKey: sanitizeString(nextConfig.consumerKey, BLUEPRINT_LIMITS.darajaKeyMax),
        consumerSecret: sanitizeString(nextConfig.consumerSecret, BLUEPRINT_LIMITS.darajaKeyMax),
        passkey: sanitizeString(nextConfig.passkey, BLUEPRINT_LIMITS.darajaPasskeyMax),
        callbackUrl: sanitizeString(nextConfig.callbackUrl, BLUEPRINT_LIMITS.callbackUrlMax),
        updatedAt: serverTimestamp(),
      });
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
      setDaraja(BLANK_DARAJA(staff.uid));
      setDarajaDirty(false);
      onNotify('Daraja credentials cleared.', 'info');
    } catch (error) {
      handleFirestoreError(error, OperationType.DELETE, `mpesaConfigs/${staff.uid}`);
    } finally {
      setSavingDaraja(false);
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
        updatedAt: serverTimestamp(),
      });
      onNotify(`Updated access for ${member.displayName}.`, 'success');
    } catch (error) {
      handleFirestoreError(error, OperationType.UPDATE, `staff/${member.uid}`);
    }
  };

  const buildInviteUrl = (code: string, email: string) => {
    const origin = typeof window !== 'undefined' ? window.location.origin : '';
    return `${origin}/?invite=${encodeURIComponent(code)}&email=${encodeURIComponent(email)}`;
  };

  const dispatchOnboardingEmail = async (params: {
    to: string;
    displayName: string;
    role: StaffRole;
    inviteCode: string;
    inviteUrl: string;
  }): Promise<{ sent: boolean; error?: string }> => {
    try {
      const res = await fetch('/api/email/send', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          to: params.to,
          subject: `Staff Invite: ${settings.pharmacyName} POS`,
          text: `Hello ${params.displayName},\n\nYou have been invited by ${staff.displayName} to join ${settings.pharmacyName} (${settings.branchName}) as ${params.role.toUpperCase()}.\n\nInvite Code: ${params.inviteCode}\nSign-Up Link: ${params.inviteUrl}\n\nOpen the link above and register with ${params.to} (or Continue with Google) to activate your account immediately.`,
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

    setCreatingInvite(true);
    try {
      await setDoc(doc(db, 'staffInvites', inviteCode), {
        inviteCode,
        email: cleanEmail,
        displayName: cleanName,
        role: inviteRole,
        ppbLicense: sanitizeString(inviteLicense.trim(), BLUEPRINT_LIMITS.ppbLicenseMax),
        status: 'pending',
        invitedByUid: staff.uid,
        invitedByName: staff.displayName,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });

      const emailResult = await dispatchOnboardingEmail({
        to: cleanEmail,
        displayName: cleanName,
        role: inviteRole,
        inviteCode,
        inviteUrl,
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
          ? `Onboarding email sent to ${cleanEmail} (${inviteCode}).`
          : `Invite ${inviteCode} created${emailResult.error ? ` (${emailResult.error})` : '. Copy link or open Mail App.'}`,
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

  return (
    <div className="space-y-6">
      {/* Business Name & Owner / Personal Name Together */}
      <form
        onSubmit={handleSaveIdentityNames}
        className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-5 sm:p-6 space-y-4"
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
              isOffline ||
              !personalName.trim() ||
              (isAdmin && !form.pharmacyName.trim())
            }
            className="inline-flex items-center justify-center gap-2 px-5 py-2.5 bg-blue-700 hover:bg-blue-800 disabled:opacity-50 text-white text-xs font-semibold rounded-xl transition-colors cursor-pointer whitespace-nowrap shrink-0"
          >
            <Save className="w-4 h-4" />
            {savingPersonalName ? 'Saving…' : isAdmin ? 'Save Names' : 'Save My Name'}
          </button>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs">
          <div className="space-y-1.5">
            <label className="block font-semibold text-slate-700 dark:text-slate-300">
              Business / Pharmacy Name (Banner Headline · All Staff) *
            </label>
            <input
              type="text"
              required
              disabled={!isAdmin}
              maxLength={BLUEPRINT_LIMITS.pharmacyNameMax}
              value={form.pharmacyName}
              onChange={(e) => updateStoreField('pharmacyName', e.target.value)}
              placeholder="e.g. Revival Wellness Pharmacy"
              className={`${inputCls} font-semibold disabled:opacity-70`}
            />
            <p className="text-[11px] text-slate-500 dark:text-slate-400">
              {isAdmin
                ? 'Constant across all staff accounts and receipts.'
                : 'Managed by the Pharmacy Owner / Admin.'}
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
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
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
                {isLifetimePro
                  ? 'Pro Dispensary · Lifetime Active'
                  : subscription?.plan === 'pro'
                  ? 'Pro · KSh 20,000/mo'
                  : subscription?.plan === 'basic'
                  ? 'Basic · KSh 12,000/mo'
                  : subscription?.plan === 'trial'
                  ? `7-Day Free Trial (Ends ${subscription.nextBillingDate})`
                  : '7-Day Free Trial · Basic & Pro'}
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
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-5 sm:p-6 space-y-5">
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

          {(fontSize !== 'standard' || fontStyle !== 'clinical') && (
            <button
              type="button"
              onClick={() => {
                onChangeFontSize('standard');
                onChangeFontStyle('clinical');
                onNotify('Display font reset to Clinical Sans (Standard).', 'info');
              }}
              className="px-3 py-1.5 text-xs font-semibold text-slate-600 dark:text-slate-300 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 border border-slate-200 dark:border-slate-700 rounded-lg transition-colors cursor-pointer"
            >
              Reset Default
            </button>
          )}
        </div>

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
              Augmentin 625mg Duo Tablets
            </div>
            <div className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed break-words">
              Amoxicillin / Clavulanic Acid · 625mg · Medicine · Rx Required · Exempt
            </div>
          </div>
          <div className="shrink-0 text-right">
            <div className="inline-flex items-center px-2.5 py-1 rounded-lg bg-blue-50 dark:bg-blue-950/70 border border-blue-200 dark:border-blue-800 font-mono-num text-sm font-bold text-blue-800 dark:text-blue-300">
              KSh 1,250.00
            </div>
          </div>
        </div>
      </div>

      {/* Android Installable App (PWA) & Offline Package Strip */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-5 flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-xl bg-blue-50 dark:bg-blue-950 border border-blue-200 dark:border-blue-800 flex items-center justify-center text-blue-700 dark:text-blue-400 shrink-0">
            <Smartphone className="w-5 h-5" />
          </div>
          <div>
            <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100">Android App &amp; Offline Install</h3>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Install BlueCross POS directly to Android Home Screen or package <code>dist/</code> into an <code>.apk</code> via PWABuilder / Capacitor.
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
            <button
              type="button"
              onClick={() => onNavigate('prescriptions')}
              className="px-3 py-2.5 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg font-semibold text-slate-800 dark:text-slate-200 text-left cursor-pointer"
            >
              Prescriptions
            </button>
            <button
              type="button"
              onClick={() => onNavigate('patients')}
              className="px-3 py-2.5 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg font-semibold text-slate-800 dark:text-slate-200 text-left cursor-pointer"
            >
              Patients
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

      {/* Per-User M-Pesa Daraja & STK Push Configuration (Blank by Default) */}
      <form
        onSubmit={handleSaveDaraja}
        className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl overflow-hidden"
      >
        <div className="px-6 py-4 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <Smartphone className="w-4 h-4 text-emerald-600" />
            <h3 className="text-base font-bold text-slate-900 dark:text-slate-100">
              M-Pesa Daraja &amp; STK Push
            </h3>
          </div>

          <div className="flex items-center gap-2">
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
              Business Shortcode
            </label>
            <input
              type="text"
              value={daraja.shortCode}
              onChange={(e) => updateDarajaField('shortCode', e.target.value)}
              placeholder="Paybill or Till"
              className={`${inputCls} font-mono-num`}
            />
          </div>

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

      {/* Sample Chemist Starter Loader */}
      {isAdmin && !hasCatalogData && (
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

      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
        {/* Store & VAT Configuration */}
        <form
          onSubmit={handleSaveSettings}
          className="xl:col-span-6 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl overflow-hidden"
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
              disabled={!isAdmin || isOffline}
              emptyVariant="store"
              itemLabel="Store logo"
              title="Pharmacy Logo / Owner Image"
              subtitle="Upload or snap your business logo or owner photo shown on the POS header and receipts"
            />
            <div>
              <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">Business / Pharmacy Name (Constant for All Staff) *</label>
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
            <div>
              <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">PPB License No.</label>
              <input type="text" disabled={!isAdmin} value={form.ppbLicense || ''} onChange={(e) => updateStoreField('ppbLicense', e.target.value)} className={`${inputCls} font-mono-num`} />
            </div>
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
            <div className="sm:col-span-2">
              <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">Receipt Footer</label>
              <textarea rows={2} disabled={!isAdmin} value={form.receiptFooter || ''} onChange={(e) => updateStoreField('receiptFooter', e.target.value)} className={inputCls} />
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
                <span className="text-[11px] text-slate-500 dark:text-slate-400">
                  {emailServerActive ? 'Email Server Active' : 'Requires RESEND_API_KEY / SMTP'}
                </span>
              </div>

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
                disabled={savingSettings || isOffline}
                className="inline-flex items-center gap-2 px-5 py-2 bg-blue-700 hover:bg-blue-800 disabled:opacity-50 text-white text-xs font-semibold rounded-lg cursor-pointer"
              >
                <Save className="w-4 h-4" />
                {savingSettings ? 'Saving…' : 'Save Store Settings'}
              </button>
            </div>
          )}
        </form>

        {/* Staff RBAC Directory + Email Onboarding Invites */}
        <div className="xl:col-span-6 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl overflow-hidden">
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
                  placeholder="Full Name (e.g. Dr. Jane Njeri)"
                  className="px-3 py-2 bg-white dark:bg-slate-900 border border-blue-200 dark:border-blue-800 rounded-lg text-slate-900 dark:text-slate-100"
                />
                <input
                  type="email"
                  required
                  value={inviteEmail}
                  onChange={(e) => setInviteEmail(e.target.value)}
                  placeholder="staff@chemist.co.ke"
                  className="px-3 py-2 bg-white dark:bg-slate-900 border border-blue-200 dark:border-blue-800 rounded-lg text-slate-900 dark:text-slate-100"
                />
                <select
                  value={inviteRole}
                  onChange={(e) => setInviteRole(e.target.value as StaffRole)}
                  className="px-2.5 py-2 bg-white dark:bg-slate-900 border border-blue-200 dark:border-blue-800 rounded-lg text-slate-900 dark:text-slate-100"
                >
                  <option value="cashier">Cashier</option>
                  <option value="pharmacist">Pharmacist</option>
                  <option value="admin">Admin</option>
                </select>
                <input
                  type="text"
                  value={inviteLicense}
                  onChange={(e) => setInviteLicense(e.target.value)}
                  placeholder="PPB License (Optional)"
                  className="px-3 py-2 bg-white dark:bg-slate-900 border border-blue-200 dark:border-blue-800 rounded-lg text-slate-900 dark:text-slate-100 font-mono-num"
                />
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
                {staffList.map((member) => (
                  <div key={member.uid} className="p-4 flex items-center justify-between gap-3 text-xs">
                    <div className="min-w-0">
                      <div className="font-semibold text-slate-900 dark:text-slate-100 truncate">{member.displayName}</div>
                      <div className="text-[11px] text-slate-500 dark:text-slate-400 truncate">{member.email}</div>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      <select
                        value={member.role}
                        disabled={member.uid === staff.uid}
                        onChange={(e) => handleUpdateStaffRole(member, e.target.value as StaffRole, member.active)}
                        className="px-2 py-1.5 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-md text-xs font-medium text-slate-900 dark:text-slate-100"
                      >
                        <option value="admin">Admin</option>
                        <option value="pharmacist">Pharmacist</option>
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
                ))}
              </div>

              {staffInvites.length > 0 && (
                <div className="border-t border-slate-200 dark:border-slate-800">
                  <div className="px-4 py-2.5 bg-slate-50 dark:bg-slate-950 text-[11px] font-bold text-slate-600 dark:text-slate-400">
                    Onboarding Invites
                  </div>
                  <div className="divide-y divide-slate-100 dark:divide-slate-800">
                    {staffInvites.map((inv) => (
                      <div key={inv.id} className="px-4 py-3 flex items-center justify-between gap-2 text-xs">
                        <div className="min-w-0">
                          <div className="font-semibold text-slate-900 dark:text-slate-100 truncate">
                            {inv.displayName}{' '}
                            <span className="font-mono-num text-[11px] text-blue-700 dark:text-blue-400">
                              ({inv.inviteCode})
                            </span>
                          </div>
                          <div className="text-[11px] text-slate-500 dark:text-slate-400 truncate capitalize">
                            {inv.email} · {inv.role}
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
                    ))}
                  </div>
                </div>
              )}
            </>
          )}
        </div>
      </div>

      {/* Unified All Onboarded Emails Directory (Admin / Owner) */}
      {isAdmin && (
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl overflow-hidden">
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
                      headers: ['Email', 'Name', 'Role', 'Status', 'Source / Code', 'PPB License', 'Updated'],
                      rows: onboardedDirectory.allRows.map((r) => [
                        r.email,
                        r.displayName,
                        r.role.toUpperCase(),
                        r.statusLabel,
                        r.sourceLabel,
                        r.ppbLicense || '',
                        r.dateLabel,
                      ]),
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
                        {row.ppbLicense ? (
                          <span className="ml-1.5 text-[10px] font-mono-num text-slate-400">
                            ({row.ppbLicense})
                          </span>
                        ) : null}
                      </td>
                      <td className="py-3 px-4 capitalize font-medium text-slate-700 dark:text-slate-300">
                        {row.role}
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
                                const result = await dispatchOnboardingEmail({
                                  to: inv.email,
                                  displayName: inv.displayName,
                                  role: inv.role,
                                  inviteCode: inv.inviteCode,
                                  inviteUrl: buildInviteUrl(inv.inviteCode, inv.email),
                                });
                                setResendingCode(null);
                                onNotify(
                                  result.sent
                                    ? `Re-sent onboarding email to ${inv.email}.`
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
    </div>
  );
};
