import { BoundedCacheMap } from './trafficGuard.ts';

export interface ProductImageLookupInput {
  brandName?: string;
  genericName?: string;
  category?: string;
  barcode?: string;
  industryId?: string;
  strength?: string;
  dosageForm?: string;
}

export interface ProductImageLookupResult {
  photoUrl: string;
  source: 'openfoodfacts' | 'openbeautyfacts' | 'wikipedia' | 'openverse' | 'none';
  matchedTitle?: string;
}

const USER_AGENT = 'StockMasterPOS/1.0 (https://github.com/stockmaster; product-photo-lookup)';
const REQUEST_TIMEOUT_MS = 4500;
const MAX_URL_LENGTH = 2048;
const HIT_TTL_MS = 1000 * 60 * 60 * 6; // 6 hours
const MISS_TTL_MS = 1000 * 60 * 15; // 15 minutes

const ALLOWED_IMAGE_EXT_RE = /\.(jpe?g|png|webp)(\?.*)?$/i;
const BAD_WIKI_TITLE_RE = /\b(disambiguation|list of|index of|film|album|song|band|musician|singer|politician|footballer|actor|actress|county|city|town|village|river|lake|mountain|school|university|church|company|corporation|history of|clawhammer)\b|,\s*(california|texas|oklahoma|florida|ohio|indiana|michigan|georgia|kentucky|virginia|pennsylvania|new york|illinois|missouri|alabama|tennessee|wisconsin|minnesota|colorado|oregon|washington|canada|india|china|england|scotland|ireland|australia|france|germany|italy|spain|brazil|mexico|kenya|nigeria|ghana|south africa)\b/i;
const BAD_IMAGE_NAME_RE = /(flag|logo|icon|symbol|map|coat_of_arms|seal|diagram|chart|graph|chemical|formula|structure|skeletal|svg\.png|ball[-_ ]?and[-_ ]?stick|3d[-_ ]?balls|molecule|town_of_|city_of_|village_of_|county_|locator|placeholder|no[-_ ]?image|avatar|silhouette|portrait|welcome_sign)/i;

const STOP_WORDS = new Set([
  'the',
  'and',
  'for',
  'with',
  'from',
  'pack',
  'pcs',
  'piece',
  'pieces',
  'unit',
  'units',
  'size',
  'new',
  'original',
  'extra',
  'plus',
  'pro',
  'max',
  'super',
  'general',
  'other',
  'item',
  'items',
  'product',
  'products',
  'stock',
  'generic',
  'brand',
  'grade',
  'type',
  'assorted',
  'mixed',
]);

interface CachedEntry {
  result: ProductImageLookupResult;
  expiresAt: number;
}

const lookupCache = new BoundedCacheMap<string, CachedEntry>({
  maxEntries: 1500,
  ttlMs: HIT_TTL_MS,
});
const inFlightLookups = new Map<string, Promise<ProductImageLookupResult>>();

function cleanText(raw: unknown, maxLen = 120): string {
  if (typeof raw !== 'string') return '';
  return raw.replace(/[\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, maxLen);
}

function sanitizeHttpsUrl(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > MAX_URL_LENGTH) return '';
  if (!/^https:\/\/[^\s]+$/i.test(trimmed)) return '';
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:') return '';
    // Avoid vector SVGs or TIFFs that break or look like diagrams in thumbnails
    const pathLower = parsed.pathname.toLowerCase();
    if (pathLower.endsWith('.svg') || pathLower.endsWith('.tif') || pathLower.endsWith('.tiff')) {
      return '';
    }
    return parsed.toString();
  } catch {
    return '';
  }
}

function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .split(/\s+/)
    .filter((tok) => tok.length >= 2 && !STOP_WORDS.has(tok) && !/^\d+$/.test(tok));
}

function stripPackagingSuffixes(text: string): string {
  return text
    .replace(/\b\d+(\.\d+)?\s*(ml|l|ltr|litre|litres|g|gm|gms|kg|kgs|mg|mcg|iu|oz|lb|mm|cm|m|ft|in|pcs|pc|pack|sachet|tabs|tab|caps|cap|tablets|capsules|bottles?|boxes?|bags?)\b/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function computeOverlapScore(queryTokens: string[], candidateText: string): number {
  if (queryTokens.length === 0) return 0;
  const candLower = candidateText.toLowerCase();
  const candTokens = new Set(tokenize(candidateText));
  let matched = 0;
  let exactHits = 0;
  for (const tok of queryTokens) {
    if (candTokens.has(tok)) {
      matched += 1;
      exactHits += 1;
    } else if (tok.length >= 4 && candLower.includes(tok)) {
      matched += 0.7;
    }
  }
  const ratio = matched / queryTokens.length;
  return ratio + exactHits * 0.15;
}

async function fetchJsonWithTimeout<T>(url: string): Promise<T | null> {
  try {
    const res = await fetch(url, {
      headers: {
        'User-Agent': USER_AGENT,
        Accept: 'application/json',
      },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    if (!res.ok) return null;
    const ct = res.headers.get('content-type') || '';
    if (!ct.includes('json')) return null;
    return (await res.json()) as T;
  } catch {
    return null;
  }
}

async function lookupOpenFactsBarcode(
  host: 'world.openfoodfacts.org' | 'world.openbeautyfacts.org',
  source: 'openfoodfacts' | 'openbeautyfacts',
  barcode: string
): Promise<ProductImageLookupResult | null> {
  const digits = barcode.replace(/\D/g, '');
  if (digits.length < 8 || digits.length > 14) return null;
  const data = await fetchJsonWithTimeout<{
    status?: number;
    product?: {
      product_name?: string;
      image_front_small_url?: string;
      image_front_url?: string;
    };
  }>(`https://${host}/api/v2/product/${digits}.json?fields=product_name,image_front_small_url,image_front_url`);
  if (data?.status !== 1 || !data.product) return null;
  const url =
    sanitizeHttpsUrl(data.product.image_front_small_url) ||
    sanitizeHttpsUrl(data.product.image_front_url);
  if (!url) return null;
  return {
    photoUrl: url,
    source,
    matchedTitle: cleanText(data.product.product_name, 80) || digits,
  };
}

async function lookupOpenFactsSearch(
  host: 'world.openfoodfacts.org' | 'world.openbeautyfacts.org',
  source: 'openfoodfacts' | 'openbeautyfacts',
  query: string,
  requiredTokens: string[]
): Promise<ProductImageLookupResult | null> {
  const q = cleanText(query, 80);
  if (q.length < 2) return null;
  const url = `https://${host}/cgi/search.pl?search_terms=${encodeURIComponent(
    q
  )}&search_simple=1&action=process&json=1&page_size=6&fields=product_name,brands,image_front_small_url,image_front_url`;
  const data = await fetchJsonWithTimeout<{
    products?: Array<{
      product_name?: string;
      brands?: string;
      image_front_small_url?: string;
      image_front_url?: string;
    }>;
  }>(url);
  const products = Array.isArray(data?.products) ? data.products : [];
  let best: { score: number; result: ProductImageLookupResult } | null = null;
  for (const prod of products) {
    const imgUrl =
      sanitizeHttpsUrl(prod.image_front_small_url) ||
      sanitizeHttpsUrl(prod.image_front_url);
    if (!imgUrl) continue;
    const label = `${prod.brands || ''} ${prod.product_name || ''}`.trim();
    const score = computeOverlapScore(requiredTokens, label);
    // Require meaningful token match so unrelated packaged foods never slip in
    if (score < 0.65) continue;
    if (!best || score > best.score) {
      best = {
        score,
        result: {
          photoUrl: imgUrl,
          source,
          matchedTitle: cleanText(prod.product_name || prod.brands || q, 80),
        },
      };
    }
  }
  return best?.result || null;
}

async function lookupWikipediaImage(
  query: string,
  requiredTokens: string[],
  industryId: string
): Promise<ProductImageLookupResult | null> {
  const q = cleanText(query, 80);
  if (q.length < 2) return null;
  const url = `https://en.wikipedia.org/w/api.php?action=query&generator=search&gsrsearch=${encodeURIComponent(
    q
  )}&gsrlimit=6&prop=pageimages&piprop=thumbnail&pithumbsize=360&format=json`;
  const data = await fetchJsonWithTimeout<{
    query?: {
      pages?: Record<
        string,
        {
          title?: string;
          index?: number;
          thumbnail?: { source?: string };
        }
      >;
    };
  }>(url);
  const pages = Object.values(data?.query?.pages || {}).sort(
    (a, b) => (a.index ?? 99) - (b.index ?? 99)
  );
  let best: { score: number; result: ProductImageLookupResult } | null = null;
  for (const page of pages) {
    const title = cleanText(page.title, 100);
    if (!title || BAD_WIKI_TITLE_RE.test(title)) continue;
    const rawThumb = page.thumbnail?.source || '';
    const imgUrl = sanitizeHttpsUrl(rawThumb);
    if (!imgUrl) continue;
    if (BAD_IMAGE_NAME_RE.test(imgUrl)) continue;
    if (!ALLOWED_IMAGE_EXT_RE.test(imgUrl)) continue;

    // For non-pharmacy businesses, avoid random pharmaceutical pages
    if (industryId !== 'pharmacy' && /\b(medication|drug|antibiotic|pharmaceutical|tablet|capsule)\b/i.test(title)) {
      continue;
    }

    const score = computeOverlapScore(requiredTokens, title);
    // Require strong match so single-word tangents like "Cement, California" don't override "Cement Bag"
    const minScore = requiredTokens.length <= 1 ? 0.65 : 0.78;
    if (score < minScore) continue;
    if (!best || score > best.score) {
      best = {
        score,
        result: {
          photoUrl: imgUrl,
          source: 'wikipedia',
          matchedTitle: title,
        },
      };
    }
  }
  return best?.result || null;
}

async function lookupOpenverseImage(
  query: string,
  requiredTokens: string[],
  industryId: string
): Promise<ProductImageLookupResult | null> {
  const q = cleanText(query, 80);
  if (q.length < 2) return null;
  const url = `https://api.openverse.org/v1/images/?q=${encodeURIComponent(
    q
  )}&page_size=8&mature=false&size=small,medium`;
  const data = await fetchJsonWithTimeout<{
    results?: Array<{
      id?: string;
      title?: string;
      thumbnail?: string;
      url?: string;
      width?: number;
      height?: number;
    }>;
  }>(url);
  const results = Array.isArray(data?.results) ? data.results : [];
  let best: { score: number; result: ProductImageLookupResult } | null = null;
  for (const item of results) {
    const title = cleanText(item.title, 120);
    if (!title || BAD_IMAGE_NAME_RE.test(title)) continue;
    if (industryId !== 'pharmacy' && /\b(pill|medication|prescription|pharmacy|hospital|syringe)\b/i.test(title)) {
      continue;
    }
    const thumbUrl = sanitizeHttpsUrl(item.thumbnail) || sanitizeHttpsUrl(item.url);
    if (!thumbUrl) continue;
    if (BAD_IMAGE_NAME_RE.test(thumbUrl)) continue;
    let score = computeOverlapScore(requiredTokens, title);
    // Mild penalty for overly wordy blog/event photo captions
    if (title.split(/\s+/).length > 10) score -= 0.12;
    if (score < 0.5) continue;
    if (!best || score > best.score) {
      best = {
        score,
        result: {
          photoUrl: thumbUrl,
          source: 'openverse',
          matchedTitle: title,
        },
      };
    }
  }
  return best?.result || null;
}

function buildLookupCacheKey(input: ProductImageLookupInput): string {
  const industryId = cleanText(input.industryId, 32).toLowerCase() || 'general';
  const barcode = cleanText(input.barcode, 32).replace(/\D/g, '');
  const brand = cleanText(input.brandName, 80).toLowerCase();
  const generic = cleanText(input.genericName, 80).toLowerCase();
  const category = cleanText(input.category, 60).toLowerCase();
  return `${industryId}|${barcode}|${brand}|${generic}|${category}`;
}

export function buildSearchQueries(input: ProductImageLookupInput): {
  primaryQuery: string;
  secondaryQuery: string;
  categoryFallbackQuery: string;
  tokens: string[];
} {
  const brand = stripPackagingSuffixes(cleanText(input.brandName, 80));
  const generic = stripPackagingSuffixes(cleanText(input.genericName, 80));
  const category = cleanText(input.category, 60);
  const industryId = cleanText(input.industryId, 32).toLowerCase() || 'general';

  const primaryQuery = brand || generic || category;
  let secondaryQuery = '';
  if (generic && generic.toLowerCase() !== brand.toLowerCase()) {
    secondaryQuery = generic;
  } else if (industryId === 'hardware' && brand) {
    secondaryQuery = `${brand} tool`;
  } else if (industryId === 'pharmacy' && brand) {
    secondaryQuery = `${brand} medicine`;
  } else if (industryId === 'dining' && brand) {
    secondaryQuery = `${brand} food`;
  }

  const categoryFallbackQuery =
    category && !['general', 'other', 'misc', 'standard'].includes(category.toLowerCase())
      ? category
      : '';

  const tokenSource = [brand, generic].filter(Boolean).join(' ') || primaryQuery;
  const tokens = Array.from(new Set(tokenize(tokenSource)));

  return { primaryQuery, secondaryQuery, categoryFallbackQuery, tokens };
}

async function runLookupPipeline(input: ProductImageLookupInput): Promise<ProductImageLookupResult> {
  const industryId = cleanText(input.industryId, 32).toLowerCase() || 'general';
  const barcode = cleanText(input.barcode, 32);
  const { primaryQuery, secondaryQuery, categoryFallbackQuery, tokens } = buildSearchQueries(input);

  if (!primaryQuery && !barcode) {
    return { photoUrl: '', source: 'none' };
  }

  // 1. Exact barcode match for packaged/retail products
  if (barcode && industryId !== 'pharmacy') {
    const barcodeHosts: Array<
      ['world.openfoodfacts.org' | 'world.openbeautyfacts.org', 'openfoodfacts' | 'openbeautyfacts']
    > =
      industryId === 'beauty'
        ? [
            ['world.openbeautyfacts.org', 'openbeautyfacts'],
            ['world.openfoodfacts.org', 'openfoodfacts'],
          ]
        : [
            ['world.openfoodfacts.org', 'openfoodfacts'],
            ['world.openbeautyfacts.org', 'openbeautyfacts'],
          ];
    for (const [host, source] of barcodeHosts) {
      const hit = await lookupOpenFactsBarcode(host, source, barcode);
      if (hit) return hit;
    }
  }

  const brandTokens = Array.from(new Set(tokenize(stripPackagingSuffixes(cleanText(input.brandName, 80)))));
  const genericTokens = Array.from(new Set(tokenize(stripPackagingSuffixes(cleanText(input.genericName, 80)))));
  const activeTokens = brandTokens.length > 0 ? brandTokens : tokens;

  // 2. Industry-routed text lookup for highest accuracy & zero cross-industry leakage
  if (industryId === 'beauty') {
    const obf = await lookupOpenFactsSearch('world.openbeautyfacts.org', 'openbeautyfacts', primaryQuery, activeTokens);
    if (obf) return obf;
    if (secondaryQuery) {
      const obf2 = await lookupOpenFactsSearch('world.openbeautyfacts.org', 'openbeautyfacts', secondaryQuery, genericTokens.length ? genericTokens : tokens);
      if (obf2) return obf2;
    }
  } else if (industryId === 'mart' || industryId === 'wholesale' || industryId === 'dining') {
    const off = await lookupOpenFactsSearch('world.openfoodfacts.org', 'openfoodfacts', primaryQuery, activeTokens);
    if (off) return off;
    if (secondaryQuery) {
      const off2 = await lookupOpenFactsSearch('world.openfoodfacts.org', 'openfoodfacts', secondaryQuery, genericTokens.length ? genericTokens : tokens);
      if (off2) return off2;
    }
  }

  // 3. For pharmacy, prefer real packaged photos on Openverse first (avoid Wikipedia chemical diagrams)
  if (industryId === 'pharmacy') {
    const medQuery = primaryQuery.toLowerCase().includes('medicine') || primaryQuery.toLowerCase().includes('tablet') || primaryQuery.toLowerCase().includes('capsule')
      ? primaryQuery
      : `${primaryQuery} ${input.dosageForm || 'tablets'}`.trim();
    const ovMed = await lookupOpenverseImage(medQuery, activeTokens, industryId);
    if (ovMed) return ovMed;
  }

  // 4. Wikipedia product/object/substance thumbnail (crisp, clean encyclopedic photography)
  const wikiPrimary = await lookupWikipediaImage(primaryQuery, activeTokens, industryId);
  if (wikiPrimary) return wikiPrimary;

  if (secondaryQuery) {
    const wikiSecondary = await lookupWikipediaImage(
      secondaryQuery,
      genericTokens.length ? genericTokens : tokens,
      industryId
    );
    if (wikiSecondary) return wikiSecondary;
  }

  // 5. Openverse CC-licensed real photography fallback (great for bags, tools, hardware, local brands)
  const ovPrimary = await lookupOpenverseImage(primaryQuery, activeTokens, industryId);
  if (ovPrimary) return ovPrimary;

  if (secondaryQuery) {
    const ovSecondary = await lookupOpenverseImage(
      secondaryQuery,
      genericTokens.length ? genericTokens : tokens,
      industryId
    );
    if (ovSecondary) return ovSecondary;
  }

  // 5. Broad packaged-goods fallback for general retail if nothing matched yet
  if (industryId === 'general') {
    const off = await lookupOpenFactsSearch('world.openfoodfacts.org', 'openfoodfacts', primaryQuery, activeTokens);
    if (off) return off;
  }

  // 6. Category-level visual fallback so every item gets a clean matching image when online
  if (categoryFallbackQuery) {
    const catTokens = tokenize(categoryFallbackQuery);
    if (catTokens.length > 0) {
      const catWiki = await lookupWikipediaImage(categoryFallbackQuery, catTokens, industryId);
      if (catWiki) return catWiki;
      const catOv = await lookupOpenverseImage(categoryFallbackQuery, catTokens, industryId);
      if (catOv) return catOv;
    }
  }

  return { photoUrl: '', source: 'none' };
}

export async function lookupAutoProductImage(
  input: ProductImageLookupInput
): Promise<ProductImageLookupResult> {
  const key = buildLookupCacheKey(input);
  const now = Date.now();
  const cached = lookupCache.get(key);
  if (cached && cached.expiresAt > now) {
    return cached.result;
  }

  const pending = inFlightLookups.get(key);
  if (pending) return pending;

  const promise = runLookupPipeline(input)
    .then((result) => {
      lookupCache.set(key, {
        result,
        expiresAt: Date.now() + (result.photoUrl ? HIT_TTL_MS : MISS_TTL_MS),
      });
      return result;
    })
    .catch(() => {
      const fallback: ProductImageLookupResult = { photoUrl: '', source: 'none' };
      lookupCache.set(key, { result: fallback, expiresAt: Date.now() + 60_000 });
      return fallback;
    })
    .finally(() => {
      inFlightLookups.delete(key);
    });

  inFlightLookups.set(key, promise);
  return promise;
}
