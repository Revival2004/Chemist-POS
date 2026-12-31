import React, { useEffect, useState } from 'react';
import {
  createUserWithEmailAndPassword,
  sendEmailVerification,
  sendPasswordResetEmail,
  signInWithEmailAndPassword,
  signInWithPopup,
  signOut,
  updateProfile,
  User,
} from 'firebase/auth';
import {
  AlertCircle,
  Building2,
  CheckCircle2,
  Clock,
  Eye,
  EyeOff,
  KeyRound,
  LogIn,
  LogOut,
  Mail,
  Moon,
  RefreshCw,
  ShieldCheck,
  Sun,
  UserPlus,
  Users,
  WifiOff,
} from 'lucide-react';
import { auth, googleProvider } from '../lib/firebase';
import { INDUSTRY_OPTIONS, type IndustryId } from '../lib/industryRegistry';
import {
  getValidOfflineAuthCache,
  saveOfflineCredentialDigest,
  verifyOfflineCredentialDigest,
} from '../lib/offlineCache';
import { StaffMember } from '../types/pharmacy';
import { BrandLogo, InsightPosCircularEmblem } from './BrandLogo';
import { PWAInstallButton } from './PWAInstallButton';

export const PENDING_BIZ_SIGNUP_KEY = 'insight_pending_biz_signup';
export const PENDING_SIGNUP_MODE_KEY = 'insight_pending_signup_mode';

export interface PendingBusinessSignupPayload {
  ownerName: string;
  businessName: string;
  industryId: IndustryId;
  phone?: string;
}

interface AuthGateProps {
  firebaseUser: User | null;
  staffProfile: StaffMember | null;
  authLoading: boolean;
  isOffline: boolean;
  offlineWarning: string | null;
  darkMode: boolean;
  pendingInviteCode: string;
  prefillEmail: string;
  claimingInvite: boolean;
  needsOnboarding?: boolean;
  onboardingSubmitting?: boolean;
  onClaimInviteCode: (code: string) => Promise<{ ok: boolean; message: string }>;
  onCreateSelfServeBusiness?: (payload: PendingBusinessSignupPayload) => Promise<{ ok: boolean; message?: string }>;
  onRequestStaffAccess?: (inviteCode?: string) => Promise<{ ok: boolean; message?: string }>;
  onOfflineCachedLogin: (staff: StaffMember) => void;
  onToggleDarkMode: () => void;
}

function formatAuthError(err: unknown): string {
  const code = (err as { code?: string })?.code || '';
  switch (code) {
    case 'auth/email-already-in-use':
      return 'An account with this email already exists. Switch to Sign In to use your credentials.';
    case 'auth/invalid-credential':
    case 'auth/wrong-password':
    case 'auth/user-not-found':
      return 'Incorrect email or password. Please check your credentials or use Forgot password?';
    case 'auth/weak-password':
      return 'Password is too weak. Use at least 6 characters with a mix of letters and numbers.';
    case 'auth/invalid-email':
      return 'Enter a valid email address.';
    case 'auth/too-many-requests':
      return 'Too many attempts. Please wait a moment or reset your password.';
    case 'auth/operation-not-allowed':
      return 'Email/Password sign-in is not yet enabled in Firebase Console. Open Authentication → Sign-in method → Email/Password → Enable & Save.';
    case 'auth/popup-closed-by-user':
    case 'auth/cancelled-popup-request':
      return 'Sign-in popup was closed before completing.';
    case 'auth/network-request-failed':
      return 'Network error. Check your internet connection and try again.';
    default:
      return err instanceof Error ? err.message : 'Authentication failed. Please try again.';
  }
}

function computePasswordStrength(pw: string): { label: string; colorClass: string; pct: number } {
  if (!pw) return { label: '', colorClass: 'bg-slate-200 dark:bg-slate-700', pct: 0 };
  let score = 0;
  if (pw.length >= 6) score += 1;
  if (pw.length >= 10) score += 1;
  if (/[A-Z]/.test(pw) && /[a-z]/.test(pw)) score += 1;
  if (/\d/.test(pw)) score += 1;
  if (/[^A-Za-z0-9]/.test(pw)) score += 1;

  if (pw.length < 6 || score <= 1) {
    return { label: 'Weak', colorClass: 'bg-red-500', pct: 33 };
  }
  if (score <= 3) {
    return { label: 'Fair', colorClass: 'bg-amber-500', pct: 66 };
  }
  return { label: 'Strong', colorClass: 'bg-emerald-500', pct: 100 };
}

export const AuthGate: React.FC<AuthGateProps> = ({
  firebaseUser,
  staffProfile,
  authLoading,
  isOffline,
  offlineWarning,
  darkMode,
  pendingInviteCode,
  prefillEmail,
  claimingInvite,
  needsOnboarding = false,
  onboardingSubmitting = false,
  onClaimInviteCode,
  onCreateSelfServeBusiness,
  onRequestStaffAccess,
  onOfflineCachedLogin,
  onToggleDarkMode,
}) => {
  const [authTab, setAuthTab] = useState<'signin' | 'signup'>(pendingInviteCode ? 'signup' : 'signin');
  const [signupAccountType, setSignupAccountType] = useState<'business' | 'staff'>(
    pendingInviteCode ? 'staff' : 'business'
  );
  const [email, setEmail] = useState(prefillEmail || '');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [fullName, setFullName] = useState('');
  const [businessName, setBusinessName] = useState('');
  const [industryId, setIndustryId] = useState<IndustryId>('other');
  const [phone, setPhone] = useState('');
  const [inviteCode, setInviteCode] = useState(pendingInviteCode || '');
  const [showPassword, setShowPassword] = useState(false);
  const [showConfirmPassword, setShowConfirmPassword] = useState(false);
  const [checkingVerified, setCheckingVerified] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [infoMsg, setInfoMsg] = useState<string | null>(null);

  const passwordStrength = computePasswordStrength(password);
  const passwordsMatch = !confirmPassword || password === confirmPassword;

  const switchTab = (next: 'signin' | 'signup') => {
    setAuthTab(next);
    setConfirmPassword('');
    setShowPassword(false);
    setShowConfirmPassword(false);
    setErrorMsg(null);
    setInfoMsg(null);
  };

  const cachedSession = getValidOfflineAuthCache();

  useEffect(() => {
    if (prefillEmail && !email) setEmail(prefillEmail);
    if (pendingInviteCode && !inviteCode) setInviteCode(pendingInviteCode);
  }, [prefillEmail, pendingInviteCode, email, inviteCode]);

  const handleInviteChange = (val: string) => {
    const clean = val.toUpperCase().trim();
    setInviteCode(clean);
    try {
      if (clean) {
        localStorage.setItem('bluecross_pending_invite', clean);
      } else {
        localStorage.removeItem('bluecross_pending_invite');
      }
    } catch {
      // Ignore storage errors
    }
  };

  const handleGoogleSignIn = async () => {
    if (isOffline) {
      if (cachedSession) {
        onOfflineCachedLogin(cachedSession.cache.staff);
      } else {
        setErrorMsg('You are offline with no recent cached login (7-day window).');
      }
      return;
    }
    setSubmitting(true);
    setErrorMsg(null);
    setInfoMsg(null);
    try {
      await signInWithPopup(auth, googleProvider);
    } catch (err) {
      setErrorMsg(formatAuthError(err));
    } finally {
      setSubmitting(false);
    }
  };

  const handleEmailAuth = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    setErrorMsg(null);
    setInfoMsg(null);
    const cleanEmail = email.trim();
    const cleanName = fullName.trim();
    const cleanPhone = phone.trim();
    try {
      if (authTab === 'signin') {
        if (isOffline) {
          const validDigest = await verifyOfflineCredentialDigest(cleanEmail, password);
          if (
            validDigest &&
            cachedSession &&
            cachedSession.cache.staff.email.toLowerCase() === cleanEmail.toLowerCase()
          ) {
            onOfflineCachedLogin(cachedSession.cache.staff);
            return;
          }
          setErrorMsg(
            'Offline sign-in requires a matching account logged in within the last 7 days.'
          );
          return;
        }

        await signInWithEmailAndPassword(auth, cleanEmail, password);
        await saveOfflineCredentialDigest(cleanEmail, password);
      } else {
        if (isOffline) {
          setErrorMsg('Cannot create a new account while offline.');
          return;
        }
        if (cleanName.length < 2) {
          setErrorMsg('Please enter your full name (at least 2 characters).');
          return;
        }
        if (password.length < 6) {
          setErrorMsg('Password must be at least 6 characters long.');
          return;
        }
        if (password !== confirmPassword) {
          setErrorMsg('Passwords do not match. Please re-enter your confirmation password.');
          return;
        }
        if (signupAccountType === 'business') {
          if (businessName.trim().length < 2) {
            setErrorMsg('Please enter your business name (at least 2 characters).');
            return;
          }
          const bizPayload: PendingBusinessSignupPayload = {
            ownerName: cleanName,
            businessName: businessName.trim(),
            industryId,
            phone: cleanPhone || undefined,
          };
          try {
            localStorage.setItem(PENDING_BIZ_SIGNUP_KEY, JSON.stringify(bizPayload));
            localStorage.removeItem(PENDING_SIGNUP_MODE_KEY);
            localStorage.removeItem('bluecross_pending_invite');
          } catch {
            // Ignore storage errors
          }
        } else {
          try {
            localStorage.removeItem(PENDING_BIZ_SIGNUP_KEY);
            localStorage.setItem(PENDING_SIGNUP_MODE_KEY, 'staff');
            if (inviteCode.trim()) {
              localStorage.setItem('bluecross_pending_invite', inviteCode.trim().toUpperCase());
            } else {
              localStorage.removeItem('bluecross_pending_invite');
            }
          } catch {
            // Ignore storage errors
          }
        }
        const cred = await createUserWithEmailAndPassword(auth, cleanEmail, password);
        await updateProfile(cred.user, { displayName: cleanName });
        if (cleanPhone) {
          try {
            localStorage.setItem(`insight_pending_phone_${cleanEmail.toLowerCase()}`, cleanPhone);
          } catch {
            // Ignore storage errors
          }
        }
        await saveOfflineCredentialDigest(cleanEmail, password);
        await sendEmailVerification(cred.user);
        setConfirmPassword('');
        setInfoMsg(
          signupAccountType === 'business'
            ? 'Account created! Verify your email link to launch your business immediately with an 8-day free trial.'
            : 'Account created! Verify your email link to continue with your invite code or request Business Admin approval.'
        );
      }
    } catch (err: unknown) {
      const code = (err as { code?: string })?.code || '';
      if (code === 'auth/network-request-failed' && cachedSession) {
        const validDigest = await verifyOfflineCredentialDigest(cleanEmail, password);
        if (
          validDigest &&
          cachedSession.cache.staff.email.toLowerCase() === cleanEmail.toLowerCase()
        ) {
          onOfflineCachedLogin(cachedSession.cache.staff);
          return;
        }
      }
      setErrorMsg(formatAuthError(err));
    } finally {
      setSubmitting(false);
    }
  };

  const handleForgotPassword = async () => {
    if (isOffline) {
      setErrorMsg('Password reset requires an internet connection.');
      return;
    }
    if (!email.trim()) {
      setErrorMsg('Enter your email address first.');
      return;
    }
    setErrorMsg(null);
    setInfoMsg(null);
    try {
      await sendPasswordResetEmail(auth, email.trim());
      setInfoMsg(`Password reset email sent to ${email.trim()}.`);
    } catch (err) {
      setErrorMsg(formatAuthError(err));
    }
  };

  const handleCheckVerified = async () => {
    if (!firebaseUser) return;
    setCheckingVerified(true);
    setErrorMsg(null);
    setInfoMsg(null);
    try {
      await firebaseUser.reload();
      await firebaseUser.getIdToken(true);
      if (auth.currentUser?.emailVerified) {
        window.location.reload();
      } else {
        setInfoMsg(
          'Still waiting for verification — open the link we sent to your inbox (or spam folder), then try again.'
        );
      }
    } catch (err) {
      setErrorMsg(formatAuthError(err));
    } finally {
      setCheckingVerified(false);
    }
  };

  const handlePendingClaim = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setInfoMsg(null);
    const result = await onClaimInviteCode(inviteCode);
    if (result.ok) {
      setInfoMsg(result.message);
    } else {
      setErrorMsg(result.message);
    }
  };

  // Signed in via Email/Password, awaiting email verification
  if (firebaseUser && !firebaseUser.emailVerified) {
    return (
      <div className="min-h-screen bg-slate-50 dark:bg-slate-950 flex items-center justify-center p-6">
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-8 w-full max-w-md">
          <div className="w-11 h-11 rounded-xl bg-blue-50 dark:bg-blue-950 border border-blue-200 dark:border-blue-800 flex items-center justify-center text-blue-700 dark:text-blue-400 mb-5">
            <Mail className="w-5 h-5" />
          </div>
          <h1 className="text-xl font-bold text-slate-900 dark:text-slate-100">Verify Your Email</h1>
          <p className="text-sm text-slate-600 dark:text-slate-400 mt-2 leading-relaxed">
            We sent a verification link to{' '}
            <span className="font-semibold text-slate-900 dark:text-slate-100">{firebaseUser.email}</span>.
            Click it to confirm your email, then return here to continue.
          </p>
          {errorMsg && (
            <div className="mt-4 p-3 rounded-lg bg-red-50 dark:bg-red-950/60 border border-red-200 dark:border-red-800 text-red-700 dark:text-red-300 text-xs">
              {errorMsg}
            </div>
          )}
          {infoMsg && (
            <div className="mt-4 p-3 rounded-lg bg-emerald-50 dark:bg-emerald-950/60 border border-emerald-200 dark:border-emerald-800 text-emerald-800 dark:text-emerald-300 text-xs">
              {infoMsg}
            </div>
          )}
          <div className="mt-6 flex flex-wrap items-center gap-3">
            <button
              type="button"
              disabled={checkingVerified || isOffline}
              onClick={handleCheckVerified}
              className="inline-flex items-center gap-1.5 px-4 py-2.5 bg-blue-700 hover:bg-blue-800 disabled:opacity-60 text-white text-xs font-semibold rounded-lg cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${checkingVerified ? 'animate-spin' : ''}`} />
              {checkingVerified ? 'Checking…' : 'I Have Verified — Continue'}
            </button>
            <button
              type="button"
              disabled={isOffline}
              onClick={async () => {
                setErrorMsg(null);
                setInfoMsg(null);
                try {
                  await sendEmailVerification(firebaseUser);
                  setInfoMsg('Verification email resent. Check your inbox and spam folder.');
                } catch (err) {
                  setErrorMsg(formatAuthError(err));
                }
              }}
              className="px-4 py-2.5 text-xs font-medium text-blue-700 dark:text-blue-400 bg-blue-50 dark:bg-blue-950/60 rounded-lg cursor-pointer disabled:opacity-50"
            >
              Resend Link
            </button>
            <button
              type="button"
              onClick={() => signOut(auth)}
              className="ml-auto inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-600 dark:text-slate-400 hover:text-slate-900 cursor-pointer"
            >
              <LogOut className="w-3.5 h-3.5" />
              Sign Out
            </button>
          </div>
        </div>
      </div>
    );
  }

  // Verified brand-new user (e.g. Google Sign-In) chooses: Launch Business (8-Day Free Trial) vs Join as Staff
  if (firebaseUser && firebaseUser.emailVerified && !staffProfile && needsOnboarding) {
    return (
      <div className="min-h-screen bg-slate-50 dark:bg-slate-950 flex items-center justify-center p-6">
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-7 sm:p-8 w-full max-w-lg space-y-5 shadow-sm">
          <div>
            <div className="w-11 h-11 rounded-xl bg-blue-50 dark:bg-blue-950 border border-blue-200 dark:border-blue-800 flex items-center justify-center text-blue-700 dark:text-blue-400 mb-4">
              {signupAccountType === 'business' ? (
                <Building2 className="w-5 h-5" />
              ) : (
                <Users className="w-5 h-5" />
              )}
            </div>
            <h1 className="text-xl font-bold text-slate-900 dark:text-slate-100">
              Welcome, {firebaseUser.displayName || firebaseUser.email?.split('@')[0]}
            </h1>
            <p className="text-sm text-slate-600 dark:text-slate-400 mt-1">
              Start your own business instantly with an <strong>8-day free trial</strong>, or join an existing business as staff.
            </p>
          </div>

          <div className="grid grid-cols-2 gap-1.5 bg-slate-100 dark:bg-slate-800 p-1 rounded-xl text-xs font-semibold">
            <button
              type="button"
              onClick={() => {
                setSignupAccountType('business');
                setErrorMsg(null);
              }}
              className={`py-2 px-3 rounded-lg inline-flex items-center justify-center gap-1.5 cursor-pointer transition-colors ${
                signupAccountType === 'business'
                  ? 'bg-white dark:bg-slate-900 text-blue-700 dark:text-blue-400 shadow-sm'
                  : 'text-slate-600 dark:text-slate-400'
              }`}
            >
              <Building2 className="w-3.5 h-3.5" />
              Start My Business
            </button>
            <button
              type="button"
              onClick={() => {
                setSignupAccountType('staff');
                setErrorMsg(null);
              }}
              className={`py-2 px-3 rounded-lg inline-flex items-center justify-center gap-1.5 cursor-pointer transition-colors ${
                signupAccountType === 'staff'
                  ? 'bg-white dark:bg-slate-900 text-blue-700 dark:text-blue-400 shadow-sm'
                  : 'text-slate-600 dark:text-slate-400'
              }`}
            >
              <Users className="w-3.5 h-3.5" />
              Join as Staff
            </button>
          </div>

          {errorMsg && (
            <div className="p-3 rounded-lg bg-red-50 dark:bg-red-950/60 border border-red-200 dark:border-red-800 text-red-700 dark:text-red-300 text-xs">
              {errorMsg}
            </div>
          )}

          {signupAccountType === 'business' ? (
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                setErrorMsg(null);
                if (businessName.trim().length < 2) {
                  setErrorMsg('Please enter your business name.');
                  return;
                }
                if (!onCreateSelfServeBusiness) return;
                const res = await onCreateSelfServeBusiness({
                  ownerName: fullName.trim() || firebaseUser.displayName || firebaseUser.email?.split('@')[0] || 'Owner',
                  businessName: businessName.trim(),
                  industryId,
                  phone: phone.trim() || undefined,
                });
                if (!res.ok && res.message) setErrorMsg(res.message);
              }}
              className="space-y-3 text-xs"
            >
              <div>
                <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                  Business Name *
                </label>
                <input
                  type="text"
                  required
                  value={businessName}
                  onChange={(e) => setBusinessName(e.target.value)}
                  placeholder="e.g. Uzima General Retail"
                  className="w-full px-3.5 py-2.5 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-600"
                />
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    Business Type *
                  </label>
                  <select
                    value={industryId}
                    onChange={(e) => setIndustryId(e.target.value as IndustryId)}
                    className="w-full px-3 py-2.5 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-600"
                  >
                    {INDUSTRY_OPTIONS.map((opt) => (
                      <option key={opt.id} value={opt.id}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    Phone Number (Optional)
                  </label>
                  <input
                    type="tel"
                    value={phone}
                    onChange={(e) => setPhone(e.target.value)}
                    placeholder="+254 7XX XXX XXX"
                    className="w-full px-3.5 py-2.5 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-600"
                  />
                </div>
              </div>
              <div className="p-3 rounded-lg bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800 text-emerald-800 dark:text-emerald-300 text-[11px]">
                Instant access with an <strong>8-day free trial</strong> — no approval needed. After 8 days, renew inside Billing to continue.
              </div>
              <button
                type="submit"
                disabled={onboardingSubmitting || isOffline}
                className="w-full py-2.5 bg-blue-700 hover:bg-blue-800 disabled:opacity-50 text-white font-semibold rounded-xl cursor-pointer"
              >
                {onboardingSubmitting ? 'Launching Your Business…' : 'Start 8-Day Free Trial'}
              </button>
            </form>
          ) : (
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                setErrorMsg(null);
                if (!onRequestStaffAccess) return;
                const res = await onRequestStaffAccess(inviteCode.trim() || undefined);
                if (!res.ok && res.message) setErrorMsg(res.message);
              }}
              className="space-y-3 text-xs"
            >
              <div>
                <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                  Staff Invite Code (Optional)
                </label>
                <input
                  type="text"
                  value={inviteCode}
                  onChange={(e) => handleInviteChange(e.target.value)}
                  placeholder="ONB-XXXXXX"
                  className="w-full px-3.5 py-2.5 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg font-mono-num uppercase text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-600"
                />
                <p className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">
                  With a valid invite code you join instantly. Without one, your Business Admin approves your account.
                </p>
              </div>
              <button
                type="submit"
                disabled={onboardingSubmitting || isOffline}
                className="w-full py-2.5 bg-slate-900 hover:bg-slate-800 disabled:opacity-50 text-white font-semibold rounded-xl cursor-pointer"
              >
                {onboardingSubmitting
                  ? 'Submitting…'
                  : inviteCode.trim()
                  ? 'Activate with Invite Code'
                  : 'Request Business Admin Approval'}
              </button>
            </form>
          )}

          <div className="pt-3 border-t border-slate-200 dark:border-slate-800 flex justify-end">
            <button
              type="button"
              onClick={() => signOut(auth)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-600 dark:text-slate-400 hover:text-slate-900 cursor-pointer"
            >
              <LogOut className="w-3.5 h-3.5" />
              Sign Out
            </button>
          </div>
        </div>
      </div>
    );
  }

  // Signed in & verified staff, awaiting their Business Admin approval (or instant Invite Code claim)
  if (firebaseUser && staffProfile && !staffProfile.active) {
    return (
      <div className="min-h-screen bg-slate-50 dark:bg-slate-950 flex items-center justify-center p-6">
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-8 w-full max-w-md space-y-5">
          <div>
            <div className="w-11 h-11 rounded-xl bg-amber-50 dark:bg-amber-950/60 border border-amber-200 dark:border-amber-800 flex items-center justify-center text-amber-700 dark:text-amber-400 mb-4">
              <Clock className="w-5 h-5" />
            </div>
            <h1 className="text-xl font-bold text-slate-900 dark:text-slate-100">Waiting for Business Admin Approval</h1>
            <p className="text-sm text-slate-600 dark:text-slate-400 mt-1.5 leading-relaxed">
              <span className="font-semibold text-slate-900 dark:text-slate-100">{firebaseUser.email}</span> is registered as a staff member and awaits your Business Admin&apos;s approval or a Staff Invite Code.
            </p>
          </div>

          {errorMsg && (
            <div className="p-3 rounded-lg bg-red-50 dark:bg-red-950/50 border border-red-200 dark:border-red-800 text-red-700 dark:text-red-300 text-xs">
              {errorMsg}
            </div>
          )}

          {infoMsg && (
            <div className="p-3 rounded-lg bg-emerald-50 dark:bg-emerald-950/50 border border-emerald-200 dark:border-emerald-800 text-emerald-700 dark:text-emerald-300 text-xs">
              {infoMsg}
            </div>
          )}

          <form onSubmit={handlePendingClaim} className="space-y-2.5 text-xs pt-1">
            <label className="block font-semibold text-slate-700 dark:text-slate-300">
              Have a Staff Invite Code?
            </label>
            <div className="flex gap-2">
              <input
                type="text"
                value={inviteCode}
                onChange={(e) => handleInviteChange(e.target.value)}
                placeholder="ONB-XXXXXX"
                className="flex-1 px-3 py-2 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg font-mono-num uppercase text-slate-900 dark:text-slate-100"
              />
              <button
                type="submit"
                disabled={claimingInvite || !inviteCode.trim() || isOffline}
                className="inline-flex items-center gap-1.5 px-4 py-2 bg-blue-700 hover:bg-blue-800 disabled:opacity-50 text-white font-semibold rounded-lg cursor-pointer"
              >
                <KeyRound className="w-3.5 h-3.5" />
                {claimingInvite ? 'Activating…' : 'Activate'}
              </button>
            </div>
          </form>

          <div className="pt-4 border-t border-slate-200 dark:border-slate-800 flex items-center justify-between">
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="px-4 py-2 text-xs font-semibold text-blue-700 dark:text-blue-400 bg-blue-50 dark:bg-blue-950/60 hover:bg-blue-100 rounded-lg cursor-pointer"
            >
              Check Status
            </button>
            <button
              type="button"
              onClick={() => signOut(auth)}
              className="inline-flex items-center gap-2 px-4 py-2 text-xs font-medium text-slate-700 dark:text-slate-300 border border-slate-200 dark:border-slate-700 rounded-lg cursor-pointer"
            >
              <LogOut className="w-4 h-4" />
              Sign Out
            </button>
          </div>
        </div>
      </div>
    );
  }

  // Instant 1-second Auth Screen (supports offline cached session)
  return (
    <div className="min-h-screen bg-slate-50 dark:bg-slate-950 flex flex-col">
      <div className="h-8 px-4 sm:px-6 bg-[#102A43] text-white border-b border-blue-900/60 flex items-center justify-between text-[11px] font-semibold tracking-wider uppercase shrink-0">
        <span className="font-extrabold tracking-[0.14em]">INSIGHT POS</span>
        <span className="text-[10px] text-blue-200">Multi-Industry Business &amp; Retail Cloud</span>
      </div>
      <div className="flex-1 flex items-center justify-center p-4 sm:p-6">
      <div className="w-full max-w-5xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl overflow-hidden grid grid-cols-1 lg:grid-cols-12 shadow-sm">
        {/* Left Brand Graphic Panel */}
        <div className="lg:col-span-6 bg-gradient-to-br from-blue-800 via-blue-900 to-slate-900 text-white p-8 flex flex-col justify-between relative overflow-hidden">
          <div className="relative z-10">
            <div className="inline-flex items-center gap-3 mb-6">
              <BrandLogo size="lg" />
              <div>
                <div className="text-lg font-bold tracking-tight font-display">Insight POS</div>
                <div className="text-xs text-blue-200">Multi-Industry Cloud</div>
              </div>
            </div>

            <h1 className="text-2xl sm:text-3xl font-bold leading-tight text-balance">
              Multi-Industry Point of Sale
            </h1>
          </div>

          <div className="relative z-10 mt-6 rounded-2xl border border-blue-400/20 bg-blue-950/45 py-6 px-4 flex items-center justify-center">
            <InsightPosCircularEmblem className="w-52 h-52 sm:w-60 sm:h-60" />
          </div>

          <div className="relative z-10 mt-5 pt-4 border-t border-blue-700/60 flex flex-wrap items-center justify-between gap-2 text-xs text-blue-100">
            <span>Pharmacy · Hardware · Mart · Dining · Retail</span>
            <span>KES · M-Pesa &amp; Offline Sync</span>
          </div>
        </div>

        {/* Right Sign-In / Sign-Up Form */}
        <div className="lg:col-span-6 p-7 sm:p-10 flex flex-col justify-center">
          <div className="flex items-center justify-between gap-2 mb-4">
            <div className="flex items-center gap-2 text-blue-700 dark:text-blue-400 text-xs font-semibold">
              <ShieldCheck className="w-4 h-4" />
              <span>Account Access</span>
            </div>
            <div className="flex items-center gap-2.5">
              {/* Subtle Offline / Online status dot */}
              <div
                className="inline-flex items-center gap-1.5 text-[11px] font-medium text-slate-500 dark:text-slate-400"
                title={isOffline ? 'Offline Mode — Cached Login & Queue Active' : 'Connected to Firestore'}
              >
                <span
                  className={`w-2 h-2 rounded-full ${
                    isOffline ? 'bg-amber-500 animate-pulse' : 'bg-emerald-500'
                  }`}
                />
                <span>{isOffline ? 'Offline Mode' : authLoading ? 'Checking…' : 'Online'}</span>
              </div>
              <PWAInstallButton variant="header" />
              <button
                type="button"
                onClick={onToggleDarkMode}
                title={darkMode ? 'Switch to Light Mode' : 'Switch to Dark Mode'}
                aria-label={darkMode ? 'Switch to Light Mode' : 'Switch to Dark Mode'}
                className="p-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer"
              >
                {darkMode ? <Sun className="w-3.5 h-3.5 text-amber-400" /> : <Moon className="w-3.5 h-3.5" />}
              </button>
            </div>
          </div>

          {/* 3-Hour Offline Cached Login Banner */}
          {isOffline && cachedSession && (
            <div className="mb-4 p-3.5 rounded-xl bg-amber-50 dark:bg-amber-950/50 border border-amber-200 dark:border-amber-800 space-y-2.5">
              <div className="flex items-start gap-2 text-xs text-amber-900 dark:text-amber-200">
                <WifiOff className="w-4 h-4 shrink-0 mt-0.5" />
                <div>
                  <div className="font-bold">Cached Offline Login Available</div>
                  <div className="text-[11px] opacity-90">
                    {cachedSession.cache.staff.displayName} ({cachedSession.cache.staff.email}) ·{' '}
                    {cachedSession.minutesRemaining >= 1440
                      ? `${Math.ceil(cachedSession.minutesRemaining / 1440)}d`
                      : `${Math.ceil(cachedSession.minutesRemaining / 60)}h`}{' '}
                    left in 7-day offline window
                  </div>
                </div>
              </div>
              <button
                type="button"
                onClick={() => onOfflineCachedLogin(cachedSession.cache.staff)}
                className="w-full py-2 px-3 bg-amber-600 hover:bg-amber-700 text-white text-xs font-semibold rounded-lg transition-colors cursor-pointer"
              >
                Continue Offline as {cachedSession.cache.staff.displayName}
              </button>
            </div>
          )}

          {/* Auth Mode Tabs */}
          <div className="flex items-center gap-1 bg-slate-100 dark:bg-slate-800 p-1 rounded-lg mb-5">
            <button
              type="button"
              onClick={() => switchTab('signin')}
              className={`flex-1 py-2 text-xs font-semibold rounded-md transition-colors cursor-pointer ${
                authTab === 'signin'
                  ? 'bg-white dark:bg-slate-900 text-blue-700 dark:text-blue-400 shadow-sm'
                  : 'text-slate-600 dark:text-slate-400'
              }`}
            >
              Sign In
            </button>
            <button
              type="button"
              disabled={isOffline}
              onClick={() => switchTab('signup')}
              className={`flex-1 py-2 inline-flex items-center justify-center gap-1.5 text-xs font-semibold rounded-md transition-colors cursor-pointer disabled:opacity-50 ${
                authTab === 'signup'
                  ? 'bg-white dark:bg-slate-900 text-blue-700 dark:text-blue-400 shadow-sm'
                  : 'text-slate-600 dark:text-slate-400'
              }`}
            >
              <UserPlus className="w-3.5 h-3.5" />
              Sign Up
            </button>
          </div>

          {offlineWarning && (
            <div className="mb-4 p-3 rounded-lg bg-amber-50 dark:bg-amber-950/50 border border-amber-200 dark:border-amber-800 text-amber-800 dark:text-amber-300 text-xs flex items-start gap-2">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{offlineWarning}</span>
            </div>
          )}

          {errorMsg && (
            <div className="mb-4 p-3 rounded-lg bg-red-50 dark:bg-red-950/50 border border-red-200 dark:border-red-800 text-red-700 dark:text-red-300 text-xs flex items-start gap-2">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{errorMsg}</span>
            </div>
          )}

          {infoMsg && (
            <div className="mb-4 p-3 rounded-lg bg-emerald-50 dark:bg-emerald-950/50 border border-emerald-200 dark:border-emerald-800 text-emerald-700 dark:text-emerald-300 text-xs flex items-start gap-2">
              <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{infoMsg}</span>
            </div>
          )}

          {/* Fast 1-Click Google Sign-In */}
          <button
            type="button"
            disabled={submitting || (isOffline && !cachedSession)}
            onClick={handleGoogleSignIn}
            className="w-full flex items-center justify-center gap-2.5 px-5 py-3 bg-blue-700 hover:bg-blue-800 disabled:opacity-60 text-white text-sm font-semibold rounded-xl transition-colors cursor-pointer"
          >
            <LogIn className="w-4 h-4" />
            {isOffline ? 'Use Cached Offline Login' : 'Continue with Google'}
          </button>

          <div className="my-5 flex items-center gap-3 text-[11px] text-slate-400">
            <div className="flex-1 h-px bg-slate-200 dark:bg-slate-800" />
            <span>or use email &amp; password</span>
            <div className="flex-1 h-px bg-slate-200 dark:bg-slate-800" />
          </div>

          <form onSubmit={handleEmailAuth} className="space-y-3 text-xs">
            {authTab === 'signup' && (
              <>
                <div className="grid grid-cols-2 gap-1.5 bg-slate-100 dark:bg-slate-800 p-1 rounded-xl text-[11px] font-semibold">
                  <button
                    type="button"
                    onClick={() => {
                      setSignupAccountType('business');
                      setErrorMsg(null);
                    }}
                    className={`py-2 px-2.5 rounded-lg inline-flex items-center justify-center gap-1.5 cursor-pointer transition-colors ${
                      signupAccountType === 'business'
                        ? 'bg-white dark:bg-slate-900 text-blue-700 dark:text-blue-400 shadow-sm'
                        : 'text-slate-600 dark:text-slate-400'
                    }`}
                  >
                    <Building2 className="w-3.5 h-3.5" />
                    Start Business (8d Trial)
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setSignupAccountType('staff');
                      setErrorMsg(null);
                    }}
                    className={`py-2 px-2.5 rounded-lg inline-flex items-center justify-center gap-1.5 cursor-pointer transition-colors ${
                      signupAccountType === 'staff'
                        ? 'bg-white dark:bg-slate-900 text-blue-700 dark:text-blue-400 shadow-sm'
                        : 'text-slate-600 dark:text-slate-400'
                    }`}
                  >
                    <Users className="w-3.5 h-3.5" />
                    Join as Staff
                  </button>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                      Full Name
                    </label>
                    <input
                      type="text"
                      required
                      autoComplete="name"
                      value={fullName}
                      onChange={(e) => setFullName(e.target.value)}
                      placeholder="e.g. Jane Wanjiku"
                      className="w-full px-3.5 py-2.5 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-600"
                    />
                  </div>
                  <div>
                    <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                      Phone Number (Optional)
                    </label>
                    <input
                      type="tel"
                      autoComplete="tel"
                      value={phone}
                      onChange={(e) => setPhone(e.target.value)}
                      placeholder="+254 7XX XXX XXX"
                      className="w-full px-3.5 py-2.5 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-600"
                    />
                  </div>
                </div>

                {signupAccountType === 'business' && (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                        Business Name *
                      </label>
                      <input
                        type="text"
                        required
                        value={businessName}
                        onChange={(e) => setBusinessName(e.target.value)}
                        placeholder="e.g. Uzima Retail"
                        className="w-full px-3.5 py-2.5 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-600"
                      />
                    </div>
                    <div>
                      <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                        Business Type *
                      </label>
                      <select
                        value={industryId}
                        onChange={(e) => setIndustryId(e.target.value as IndustryId)}
                        className="w-full px-3 py-2.5 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-600"
                      >
                        {INDUSTRY_OPTIONS.map((opt) => (
                          <option key={opt.id} value={opt.id}>
                            {opt.label}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>
                )}
              </>
            )}

            <div>
              <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                Email Address
              </label>
              <input
                type="email"
                required
                autoComplete="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="you@business.com"
                className="w-full px-3.5 py-2.5 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-600"
              />
            </div>

            <div>
              <div className="flex justify-between mb-1">
                <label className="font-semibold text-slate-700 dark:text-slate-300">Password</label>
                {authTab === 'signin' && (
                  <button
                    type="button"
                    disabled={isOffline}
                    onClick={handleForgotPassword}
                    className="text-blue-700 dark:text-blue-400 hover:underline cursor-pointer disabled:opacity-50"
                  >
                    Forgot password?
                  </button>
                )}
              </div>
              <div className="relative">
                <input
                  type={showPassword ? 'text' : 'password'}
                  required
                  minLength={6}
                  autoComplete={authTab === 'signin' ? 'current-password' : 'new-password'}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="Minimum 6 characters"
                  className="w-full px-3.5 py-2.5 pr-10 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-600"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((prev) => !prev)}
                  aria-label={showPassword ? 'Hide password' : 'Show password'}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 cursor-pointer"
                >
                  {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>

              {authTab === 'signup' && password.length > 0 && (
                <div className="mt-1.5 flex items-center gap-2">
                  <div className="flex-1 h-1.5 bg-slate-200 dark:bg-slate-700 rounded-full overflow-hidden">
                    <div
                      className={`h-full transition-all duration-200 ${passwordStrength.colorClass}`}
                      style={{ width: `${passwordStrength.pct}%` }}
                    />
                  </div>
                  <span className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
                    {passwordStrength.label}
                  </span>
                </div>
              )}
            </div>

            {authTab === 'signup' && (
              <>
                <div>
                  <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    Confirm Password
                  </label>
                  <div className="relative">
                    <input
                      type={showConfirmPassword ? 'text' : 'password'}
                      required
                      minLength={6}
                      autoComplete="new-password"
                      value={confirmPassword}
                      onChange={(e) => setConfirmPassword(e.target.value)}
                      placeholder="Re-enter your password"
                      className={`w-full px-3.5 py-2.5 pr-10 bg-slate-50 dark:bg-slate-800 border rounded-lg text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 ${
                        confirmPassword && !passwordsMatch
                          ? 'border-red-400 dark:border-red-600 focus:ring-red-500'
                          : 'border-slate-200 dark:border-slate-700 focus:ring-blue-600'
                      }`}
                    />
                    <button
                      type="button"
                      onClick={() => setShowConfirmPassword((prev) => !prev)}
                      aria-label={showConfirmPassword ? 'Hide confirm password' : 'Show confirm password'}
                      className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 cursor-pointer"
                    >
                      {showConfirmPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                    </button>
                  </div>
                  {confirmPassword && !passwordsMatch && (
                    <p className="mt-1 text-[11px] text-red-600 dark:text-red-400">
                      Passwords do not match.
                    </p>
                  )}
                </div>

                {signupAccountType === 'staff' && (
                  <div>
                    <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                      Invite Code (Optional — or await Business Admin approval)
                    </label>
                    <input
                      type="text"
                      value={inviteCode}
                      onChange={(e) => handleInviteChange(e.target.value)}
                      placeholder="ONB-XXXXXX"
                      className="w-full px-3.5 py-2.5 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100 font-mono-num uppercase focus:outline-none focus:ring-2 focus:ring-blue-600"
                    />
                  </div>
                )}
              </>
            )}

            <button
              type="submit"
              disabled={submitting || (authTab === 'signup' && !passwordsMatch)}
              className="w-full py-2.5 px-4 bg-slate-900 dark:bg-slate-800 hover:bg-slate-800 dark:hover:bg-slate-700 disabled:opacity-60 text-white text-xs font-semibold rounded-xl transition-colors cursor-pointer"
            >
              {submitting
                ? authTab === 'signin'
                  ? 'Signing In…'
                  : 'Creating Account…'
                : authTab === 'signin'
                ? isOffline
                  ? 'Sign In Offline (Cached)'
                  : 'Sign In'
                : signupAccountType === 'business'
                ? 'Start 8-Day Free Trial & Verify Email'
                : 'Register as Staff & Verify Email'}
            </button>
          </form>

          <p className="mt-4 text-center text-xs text-slate-500 dark:text-slate-400">
            {authTab === 'signin' ? (
              <>
                New here?{' '}
                <button
                  type="button"
                  disabled={isOffline}
                  onClick={() => switchTab('signup')}
                  className="font-semibold text-blue-700 dark:text-blue-400 hover:underline cursor-pointer disabled:opacity-50"
                >
                  Sign Up
                </button>
              </>
            ) : (
              <>
                Already have an account?{' '}
                <button
                  type="button"
                  onClick={() => switchTab('signin')}
                  className="font-semibold text-blue-700 dark:text-blue-400 hover:underline cursor-pointer"
                >
                  Sign In
                </button>
              </>
            )}
          </p>
        </div>
      </div>
      </div>
    </div>
  );
};
