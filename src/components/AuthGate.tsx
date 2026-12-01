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
  CheckCircle2,
  Clock,
  KeyRound,
  LogIn,
  LogOut,
  Mail,
  Moon,
  ShieldCheck,
  Sun,
  WifiOff,
} from 'lucide-react';
import { auth, googleProvider } from '../lib/firebase';
import {
  getValidOfflineAuthCache,
  saveOfflineCredentialDigest,
  verifyOfflineCredentialDigest,
} from '../lib/offlineCache';
import { StaffMember } from '../types/pharmacy';
import { BrandLogo } from './BrandLogo';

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
  onClaimInviteCode: (code: string) => Promise<{ ok: boolean; message: string }>;
  onOfflineCachedLogin: (staff: StaffMember) => void;
  onToggleDarkMode: () => void;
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
  onClaimInviteCode,
  onOfflineCachedLogin,
  onToggleDarkMode,
}) => {
  const [authTab, setAuthTab] = useState<'signin' | 'signup'>(pendingInviteCode ? 'signup' : 'signin');
  const [email, setEmail] = useState(prefillEmail || '');
  const [password, setPassword] = useState('');
  const [fullName, setFullName] = useState('');
  const [inviteCode, setInviteCode] = useState(pendingInviteCode || '');
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [infoMsg, setInfoMsg] = useState<string | null>(null);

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
        setErrorMsg('You are offline with no recent cached login (3h window).');
      }
      return;
    }
    setSubmitting(true);
    setErrorMsg(null);
    setInfoMsg(null);
    try {
      await signInWithPopup(auth, googleProvider);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Google Sign-In failed. Please try again.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleEmailAuth = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    setErrorMsg(null);
    setInfoMsg(null);
    try {
      if (authTab === 'signin') {
        if (isOffline) {
          const validDigest = await verifyOfflineCredentialDigest(email.trim(), password);
          if (
            validDigest &&
            cachedSession &&
            cachedSession.cache.staff.email.toLowerCase() === email.trim().toLowerCase()
          ) {
            onOfflineCachedLogin(cachedSession.cache.staff);
            return;
          }
          setErrorMsg(
            'Offline sign-in requires a matching account logged in within the last 3 hours.'
          );
          return;
        }

        await signInWithEmailAndPassword(auth, email.trim(), password);
        await saveOfflineCredentialDigest(email.trim(), password);
      } else {
        if (isOffline) {
          setErrorMsg('Cannot create a new account while offline.');
          return;
        }
        if (inviteCode.trim()) {
          localStorage.setItem('bluecross_pending_invite', inviteCode.trim().toUpperCase());
        }
        const cred = await createUserWithEmailAndPassword(auth, email.trim(), password);
        if (fullName.trim()) {
          await updateProfile(cred.user, { displayName: fullName.trim() });
        }
        await saveOfflineCredentialDigest(email.trim(), password);
        await sendEmailVerification(cred.user);
        setInfoMsg('Account created. Verify your email link to activate access.');
      }
    } catch (err: unknown) {
      const code = (err as { code?: string })?.code || '';
      if (code === 'auth/network-request-failed' && cachedSession) {
        const validDigest = await verifyOfflineCredentialDigest(email.trim(), password);
        if (
          validDigest &&
          cachedSession.cache.staff.email.toLowerCase() === email.trim().toLowerCase()
        ) {
          onOfflineCachedLogin(cachedSession.cache.staff);
          return;
        }
      }
      if (code === 'auth/operation-not-allowed') {
        setErrorMsg(
          'Email/Password sign-in is disabled in Firebase Console (Authentication → Sign-in method → Enable Email/Password). Use Google Sign-In below.'
        );
      } else {
        setErrorMsg(err instanceof Error ? err.message : 'Authentication failed.');
      }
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
    try {
      await sendPasswordResetEmail(auth, email.trim());
      setInfoMsg(`Password reset email sent to ${email.trim()}.`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Could not send reset email.');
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
          <h1 className="text-xl font-bold text-slate-900 dark:text-slate-100">Verify Your Staff Email</h1>
          <p className="text-sm text-slate-600 dark:text-slate-400 mt-2 leading-relaxed">
            Verification link sent to <span className="font-semibold text-slate-900 dark:text-slate-100">{firebaseUser.email}</span>.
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
              onClick={() => window.location.reload()}
              className="px-4 py-2.5 bg-blue-700 hover:bg-blue-800 text-white text-xs font-semibold rounded-lg cursor-pointer"
            >
              I Have Verified — Continue
            </button>
            <button
              type="button"
              disabled={isOffline}
              onClick={async () => {
                setErrorMsg(null);
                try {
                  await sendEmailVerification(firebaseUser);
                  setInfoMsg('Verification email resent.');
                } catch (err) {
                  setErrorMsg(err instanceof Error ? err.message : 'Wait before resending.');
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

  // Signed in & verified, awaiting Admin activation (or instant Invite Code claim)
  if (firebaseUser && staffProfile && !staffProfile.active) {
    return (
      <div className="min-h-screen bg-slate-50 dark:bg-slate-950 flex items-center justify-center p-6">
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-8 w-full max-w-md space-y-5">
          <div>
            <div className="w-11 h-11 rounded-xl bg-amber-50 dark:bg-amber-950/60 border border-amber-200 dark:border-amber-800 flex items-center justify-center text-amber-700 dark:text-amber-400 mb-4">
              <Clock className="w-5 h-5" />
            </div>
            <h1 className="text-xl font-bold text-slate-900 dark:text-slate-100">Account Pending Activation</h1>
            <p className="text-sm text-slate-600 dark:text-slate-400 mt-1.5 leading-relaxed">
              <span className="font-semibold text-slate-900 dark:text-slate-100">{firebaseUser.email}</span> awaits Pharmacy Admin approval or a Staff Invite Code.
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

  // Instant 1-second Auth Screen (supports offline cached session if logged out within 3 hrs)
  return (
    <div className="min-h-screen bg-slate-50 dark:bg-slate-950 flex items-center justify-center p-4 sm:p-6">
      <div className="w-full max-w-5xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl overflow-hidden grid grid-cols-1 lg:grid-cols-12 shadow-sm">
        {/* Left Clinical Graphic Panel */}
        <div className="lg:col-span-6 bg-gradient-to-br from-blue-800 via-blue-900 to-slate-900 text-white p-8 flex flex-col justify-between relative overflow-hidden">
          <div className="relative z-10">
            <div className="inline-flex items-center gap-3 mb-6">
              <BrandLogo size="lg" />
              <div>
                <div className="text-lg font-bold tracking-tight font-display">BlueCross POS</div>
                <div className="text-xs text-blue-200">Clinical POS &amp; Dispensary Cloud</div>
              </div>
            </div>

            <h1 className="text-2xl sm:text-3xl font-bold leading-tight text-balance">
              Pharmacy Point of Sale
            </h1>
          </div>

          <div className="relative z-10 mt-6 rounded-xl overflow-hidden border border-blue-400/20 bg-blue-950/50">
            <img
              src="/src/assets/images/pharmacy_clinical_hero_1795857956006.jpg"
              alt="BlueCross clinical pharmacy dispensary counter"
              referrerPolicy="no-referrer"
              className="w-full h-48 sm:h-56 object-cover"
            />
          </div>

          <div className="relative z-10 mt-5 pt-4 border-t border-blue-700/60 flex flex-wrap items-center justify-between gap-2 text-xs text-blue-100">
            <span>Basic KSh 12,000/mo · Pro KSh 20,000/mo</span>
            <span>KES · FEFO · M-Pesa &amp; Paystack</span>
          </div>
        </div>

        {/* Right Sign-In / Sign-Up Form */}
        <div className="lg:col-span-6 p-7 sm:p-10 flex flex-col justify-center">
          <div className="flex items-center justify-between gap-2 mb-4">
            <div className="flex items-center gap-2 text-blue-700 dark:text-blue-400 text-xs font-semibold">
              <ShieldCheck className="w-4 h-4" />
              <span>Authorized Staff Access</span>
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
                    {cachedSession.minutesRemaining}m left in 3h window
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
              onClick={() => {
                setAuthTab('signin');
                setErrorMsg(null);
              }}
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
              onClick={() => {
                setAuthTab('signup');
                setErrorMsg(null);
              }}
              className={`flex-1 py-2 text-xs font-semibold rounded-md transition-colors cursor-pointer disabled:opacity-50 ${
                authTab === 'signup'
                  ? 'bg-white dark:bg-slate-900 text-blue-700 dark:text-blue-400 shadow-sm'
                  : 'text-slate-600 dark:text-slate-400'
              }`}
            >
              Create Staff Account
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
            <span>or use staff email</span>
            <div className="flex-1 h-px bg-slate-200 dark:bg-slate-800" />
          </div>

          <form onSubmit={handleEmailAuth} className="space-y-3 text-xs">
            {authTab === 'signup' && (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">Full Name</label>
                  <input
                    type="text"
                    required
                    value={fullName}
                    onChange={(e) => setFullName(e.target.value)}
                    placeholder="Dr. Brian Mwangi"
                    className="w-full px-3.5 py-2.5 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-600"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    Invite Code (Optional)
                  </label>
                  <input
                    type="text"
                    value={inviteCode}
                    onChange={(e) => handleInviteChange(e.target.value)}
                    placeholder="ONB-XXXXXX"
                    className="w-full px-3.5 py-2.5 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100 font-mono-num uppercase focus:outline-none focus:ring-2 focus:ring-blue-600"
                  />
                </div>
              </div>
            )}
            <div>
              <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">Staff Email</label>
              <input
                type="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="pharmacist@bluecrosschemist.co.ke"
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
              <input
                type="password"
                required
                minLength={6}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="Minimum 6 characters"
                className="w-full px-3.5 py-2.5 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-600"
              />
            </div>
            <button
              type="submit"
              disabled={submitting}
              className="w-full py-2.5 px-4 bg-slate-900 dark:bg-slate-800 hover:bg-slate-800 dark:hover:bg-slate-700 text-white text-xs font-semibold rounded-xl transition-colors cursor-pointer"
            >
              {submitting
                ? 'Authenticating…'
                : authTab === 'signin'
                ? isOffline
                  ? 'Sign In Offline (Cached)'
                  : 'Sign In with Email'
                : 'Register & Send Verification Email'}
            </button>
          </form>
        </div>
      </div>
    </div>
  );
};
