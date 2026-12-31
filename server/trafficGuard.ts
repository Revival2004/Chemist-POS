import type { NextFunction, Request, Response } from 'express';

/**
 * Bounded in-memory cache with TTL expiration and FIFO capacity eviction.
 * Prevents unbounded Map growth under high concurrent traffic or attack bursts.
 */
export class BoundedCacheMap<K, V> {
  private map = new Map<K, { value: V; expiresAt: number }>();
  private readonly maxEntries: number;
  private readonly ttlMs: number;
  private sweepTimer: NodeJS.Timeout | null = null;

  constructor(options: { maxEntries: number; ttlMs: number; sweepIntervalMs?: number }) {
    this.maxEntries = Math.max(1, options.maxEntries);
    this.ttlMs = Math.max(1000, options.ttlMs);

    const interval = options.sweepIntervalMs ?? Math.min(this.ttlMs, 5 * 60 * 1000);
    if (interval > 0) {
      this.sweepTimer = setInterval(() => this.prune(), interval);
      this.sweepTimer.unref();
    }
  }

  get(key: K): V | undefined {
    const entry = this.map.get(key);
    if (!entry) return undefined;
    if (Date.now() >= entry.expiresAt) {
      this.map.delete(key);
      return undefined;
    }
    return entry.value;
  }

  has(key: K): boolean {
    return this.get(key) !== undefined;
  }

  set(key: K, value: V, customTtlMs?: number): void {
    const now = Date.now();
    // Refresh insertion order for FIFO/LRU-lite eviction
    if (this.map.has(key)) {
      this.map.delete(key);
    } else if (this.map.size >= this.maxEntries) {
      // First drop expired entries cheaply; if still full, evict oldest
      const oldestKey = this.map.keys().next().value;
      if (oldestKey !== undefined) {
        this.map.delete(oldestKey);
      }
    }
    this.map.set(key, {
      value,
      expiresAt: now + (customTtlMs ?? this.ttlMs),
    });
  }

  delete(key: K): boolean {
    return this.map.delete(key);
  }

  get size(): number {
    return this.map.size;
  }

  prune(now = Date.now()): number {
    let removed = 0;
    for (const [key, entry] of this.map.entries()) {
      if (now >= entry.expiresAt) {
        this.map.delete(key);
        removed += 1;
      }
    }
    return removed;
  }

  clear(): void {
    this.map.clear();
  }

  dispose(): void {
    if (this.sweepTimer) {
      clearInterval(this.sweepTimer);
      this.sweepTimer = null;
    }
  }
}

interface RateBucket {
  count: number;
  resetAt: number;
}

export interface RateLimiterOptions {
  /** Maximum requests allowed within windowMs per key */
  maxRequests: number;
  /** Window duration in milliseconds */
  windowMs: number;
  /** Max distinct client buckets held in memory */
  maxBuckets?: number;
  /** Optional custom key extractor (defaults to client IP) */
  keyFn?: (req: Request) => string;
  /** Optional human-readable error message */
  message?: string;
}

/**
 * Extracts a normalized client identifier safe behind reverse proxies (trust proxy = 1).
 */
export function resolveClientKey(req: Request, scope: string): string {
  const ip = (req.ip || req.socket.remoteAddress || 'unknown').trim().slice(0, 80);
  return `${scope}:${ip}`;
}

/**
 * Zero-dependency fixed-window rate limiter with bounded bucket memory.
 * Isolates noisy or runaway clients so other businesses remain unaffected under heavy traffic.
 */
export function createRateLimiter(options: RateLimiterOptions) {
  const maxRequests = Math.max(1, options.maxRequests);
  const windowMs = Math.max(1000, options.windowMs);
  const maxBuckets = Math.max(100, options.maxBuckets ?? 50_000);
  const keyFn = options.keyFn || ((req: Request) => resolveClientKey(req, 'ip'));
  const message =
    options.message || 'Too many requests from this client. Please retry shortly.';

  const buckets = new Map<string, RateBucket>();

  const sweepTimer = setInterval(() => {
    const now = Date.now();
    for (const [k, bucket] of buckets.entries()) {
      if (now >= bucket.resetAt) {
        buckets.delete(k);
      }
    }
  }, Math.min(windowMs, 60_000));
  sweepTimer.unref();

  return function rateLimitMiddleware(req: Request, res: Response, next: NextFunction) {
    const now = Date.now();
    const key = keyFn(req);
    let bucket = buckets.get(key);

    if (!bucket || now >= bucket.resetAt) {
      if (!bucket && buckets.size >= maxBuckets) {
        const oldestKey = buckets.keys().next().value;
        if (oldestKey !== undefined) {
          buckets.delete(oldestKey);
        }
      }
      bucket = { count: 1, resetAt: now + windowMs };
      buckets.set(key, bucket);
      res.setHeader('X-RateLimit-Limit', String(maxRequests));
      res.setHeader('X-RateLimit-Remaining', String(maxRequests - 1));
      next();
      return;
    }

    bucket.count += 1;
    const remaining = Math.max(0, maxRequests - bucket.count);
    res.setHeader('X-RateLimit-Limit', String(maxRequests));
    res.setHeader('X-RateLimit-Remaining', String(remaining));

    if (bucket.count > maxRequests) {
      const retryAfterSec = Math.max(1, Math.ceil((bucket.resetAt - now) / 1000));
      res.setHeader('Retry-After', String(retryAfterSec));
      res.status(429).json({
        error: message,
        retryAfterSec,
      });
      return;
    }

    next();
  };
}
