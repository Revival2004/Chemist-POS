import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import type { Request, Response, NextFunction } from 'express';
import { SUPER_ADMIN_EMAIL } from '../src/lib/subscriptionPolicy.ts';

export interface VerifiedFirebaseUser {
  uid: string;
  email: string;
  emailVerified: boolean;
  name: string;
  isSuperAdmin: boolean;
}

export interface AuthedRequest extends Request {
  firebaseUser?: VerifiedFirebaseUser;
}

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

function resolveFirebaseProjectId(): string {
  const fromEnv = process.env.FIREBASE_PROJECT_ID?.trim();
  if (fromEnv) return fromEnv;
  try {
    const cfgPath = path.resolve(__dirname, '..', 'firebase-applet-config.json');
    const parsed = JSON.parse(fs.readFileSync(cfgPath, 'utf8')) as { projectId?: string };
    if (parsed.projectId) return parsed.projectId;
  } catch {
    // Fallback below if config not present
  }
  return 'gen-lang-client-0436666946';
}

const FIREBASE_PROJECT_ID = resolveFirebaseProjectId();
const GOOGLE_CERTS_URL =
  'https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com';

let cachedCerts: { certs: Record<string, string>; expiresAt: number } | null = null;

async function fetchGooglePublicCerts(): Promise<Record<string, string>> {
  if (cachedCerts && Date.now() < cachedCerts.expiresAt) {
    return cachedCerts.certs;
  }
  const res = await fetch(GOOGLE_CERTS_URL, { signal: AbortSignal.timeout(8000) });
  if (!res.ok) {
    throw new Error(`Failed to fetch Google x509 certs (${res.status})`);
  }
  const cacheControl = res.headers.get('cache-control') || '';
  const maxAgeMatch = /max-age=(\d+)/i.exec(cacheControl);
  const ttlMs = maxAgeMatch ? Math.max(60, Number(maxAgeMatch[1])) * 1000 : 3_600_000;
  const certs = (await res.json()) as Record<string, string>;
  cachedCerts = { certs, expiresAt: Date.now() + ttlMs };
  return certs;
}

function base64UrlToBuffer(segment: string): Buffer {
  const normalized = segment.replace(/-/g, '+').replace(/_/g, '/');
  const padLen = (4 - (normalized.length % 4)) % 4;
  return Buffer.from(normalized + '='.repeat(padLen), 'base64');
}

export async function verifyFirebaseIdToken(idToken: string): Promise<VerifiedFirebaseUser> {
  const parts = idToken.split('.');
  if (parts.length !== 3) {
    throw new Error('Malformed Firebase ID token.');
  }

  const [headerB64, payloadB64, sigB64] = parts;
  const header = JSON.parse(base64UrlToBuffer(headerB64).toString('utf8')) as {
    alg?: string;
    kid?: string;
  };
  const payload = JSON.parse(base64UrlToBuffer(payloadB64).toString('utf8')) as {
    aud?: string;
    iss?: string;
    sub?: string;
    user_id?: string;
    email?: string;
    email_verified?: boolean;
    name?: string;
    exp?: number;
    iat?: number;
    auth_time?: number;
  };

  if (header.alg !== 'RS256' || !header.kid) {
    throw new Error('Unsupported token algorithm.');
  }

  const nowSec = Math.floor(Date.now() / 1000);
  if (!payload.exp || payload.exp <= nowSec) {
    throw new Error('Firebase session expired. Sign in again.');
  }
  if (!payload.iat || payload.iat > nowSec + 300) {
    throw new Error('Invalid token issued-at claim.');
  }
  if (payload.aud !== FIREBASE_PROJECT_ID) {
    throw new Error('Token audience mismatch.');
  }
  if (payload.iss !== `https://securetoken.google.com/${FIREBASE_PROJECT_ID}`) {
    throw new Error('Token issuer mismatch.');
  }
  const uid = String(payload.sub || payload.user_id || '').trim();
  if (!uid || uid.length > 128) {
    throw new Error('Token subject missing.');
  }
  const email = String(payload.email || '').trim().toLowerCase();
  if (!email || payload.email_verified !== true) {
    throw new Error('Verified Google email is required.');
  }

  let certs = await fetchGooglePublicCerts();
  let pem = certs[header.kid];
  if (!pem) {
    // Force refresh once in case Google rotated keys
    cachedCerts = null;
    certs = await fetchGooglePublicCerts();
    pem = certs[header.kid];
  }
  if (!pem) {
    throw new Error('Signing certificate not found for token kid.');
  }

  const verifier = crypto.createVerify('RSA-SHA256');
  verifier.update(`${headerB64}.${payloadB64}`);
  verifier.end();
  const signatureValid = verifier.verify(pem, base64UrlToBuffer(sigB64));
  if (!signatureValid) {
    throw new Error('Invalid Firebase ID token signature.');
  }

  return {
    uid,
    email,
    emailVerified: true,
    name: String(payload.name || email.split('@')[0] || 'Staff').trim(),
    isSuperAdmin: email === SUPER_ADMIN_EMAIL.toLowerCase(),
  };
}

export type TokenVerifier = (idToken: string) => Promise<VerifiedFirebaseUser>;

export function createFirebaseAuthMiddleware(verifier: TokenVerifier = verifyFirebaseIdToken) {
  return async function requireVerifiedFirebaseAuth(
    req: AuthedRequest,
    res: Response,
    next: NextFunction
  ) {
    const authHeader = String(req.headers.authorization || '');
    const match = /^Bearer\s+(.+)$/i.exec(authHeader);
    if (!match) {
      res.status(401).json({ error: 'Authentication token required.' });
      return;
    }

    try {
      const user = await verifier(match[1].trim());
      req.firebaseUser = user;
      next();
    } catch (err) {
      res.status(401).json({
        error: err instanceof Error ? err.message : 'Unauthorized request.',
      });
    }
  };
}

export function requireSuperAdmin(req: AuthedRequest, res: Response, next: NextFunction) {
  if (!req.firebaseUser || !req.firebaseUser.isSuperAdmin) {
    res.status(403).json({
      error: `Super Admin access is restricted to ${SUPER_ADMIN_EMAIL}.`,
    });
    return;
  }
  next();
}
