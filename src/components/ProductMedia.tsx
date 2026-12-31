import React, { createContext, useContext, useEffect, useState } from 'react';
import {
  Boxes,
  Cpu,
  Hammer,
  Package,
  Shirt,
  ShoppingBag,
  Sparkles,
  UtensilsCrossed,
} from 'lucide-react';
import paracetamolBoxImg from '../assets/images/med_paracetamol_box_1796373954853.jpg';
import amoxicillinCapsulesImg from '../assets/images/med_amoxicillin_capsules_1796373955248.jpg';
import cetirizineAllergyImg from '../assets/images/med_cetirizine_allergy_1796373955972.jpg';
import vitaminCBottleImg from '../assets/images/med_vitaminc_bottle_1796373955621.jpg';
import orsSachetsImg from '../assets/images/med_ors_sachets_1796373955425.jpg';
import {
  fetchAutoProductImage,
  getCachedAutoProductImage,
  isBrowserOnline,
} from '../lib/autoProductImage';
import { getStockCategoryGroup, sanitizeProductPhotoUrl, StockCategoryGroup } from '../lib/clinical';
import { type IndustryId } from '../lib/industryRegistry';
import { Product } from '../types/pharmacy';

const ProductIndustryContext = createContext<IndustryId>('pharmacy');

export const ProductIndustryProvider: React.FC<{
  value: IndustryId;
  children: React.ReactNode;
}> = ({ value, children }) => (
  <ProductIndustryContext.Provider value={value}>{children}</ProductIndustryContext.Provider>
);

interface ProductImageProps {
  product: Pick<Product, 'brandName' | 'genericName' | 'category' | 'dosageForm' | 'photoUrl' | 'strength'> &
    Partial<Pick<Product, 'barcode'>>;
  industryId?: IndustryId;
  className?: string;
  imgClassName?: string;
  objectFit?: 'contain' | 'cover';
}

/**
 * Resolves the highest-fidelity image for a product:
 * 1. User-uploaded or camera-captured `product.photoUrl` (always wins for all industries)
 * 2. Matched studio pharmaceutical product photography — STRICTLY for pharmacy businesses only
 * 3. Returns `null` when a clean industry-specific icon/illustration should be displayed
 */
export function resolveProductStudioImage(
  product: Pick<Product, 'brandName' | 'genericName' | 'category' | 'dosageForm' | 'photoUrl'>,
  industryId: IndustryId = 'pharmacy'
): string | null {
  const custom = sanitizeProductPhotoUrl(product.photoUrl);
  if (custom) return custom;

  if (industryId !== 'pharmacy') {
    return null;
  }

  const text = `${product.brandName} ${product.genericName} ${product.category} ${product.dosageForm}`.toLowerCase();
  const group = getStockCategoryGroup(product.category, product.dosageForm);

  if (group === 'Medical Tools' || text.includes('inhaler') || text.includes('evohaler')) {
    return null;
  }

  if (
    text.includes('paracetamol') ||
    text.includes('panadol') ||
    text.includes('ibuprofen') ||
    text.includes('brufen') ||
    text.includes('diclofenac') ||
    text.includes('tramadol') ||
    text.includes('pain')
  ) {
    return paracetamolBoxImg;
  }

  if (
    text.includes('amoxicillin') ||
    text.includes('amoxil') ||
    text.includes('augmentin') ||
    text.includes('cipro') ||
    text.includes('antibiotic') ||
    text.includes('omeprazole') ||
    text.includes('capsule')
  ) {
    return amoxicillinCapsulesImg;
  }

  if (
    text.includes('cetirizine') ||
    text.includes('zyrtec') ||
    text.includes('allergy') ||
    text.includes('loratadine') ||
    text.includes('metformin') ||
    text.includes('glucophage') ||
    text.includes('amlodipine') ||
    text.includes('norvasc')
  ) {
    return cetirizineAllergyImg;
  }

  if (
    text.includes('vitamin') ||
    text.includes('redoxon') ||
    text.includes('ascorbic') ||
    text.includes('zinc') ||
    text.includes('supplement') ||
    text.includes('syrup')
  ) {
    return vitaminCBottleImg;
  }

  if (
    text.includes('ors') ||
    text.includes('rehydrate') ||
    text.includes('sachet') ||
    text.includes('coartem') ||
    text.includes('gauze') ||
    text.includes('bandage') ||
    text.includes('first aid')
  ) {
    return orsSachetsImg;
  }

  if (group === 'Supplements & Wellness') return vitaminCBottleImg;
  if (group === 'First Aid & Consumables') return orsSachetsImg;
  if (product.dosageForm.toLowerCase().includes('capsule')) return amoxicillinCapsulesImg;
  if (product.dosageForm.toLowerCase().includes('tablet')) return paracetamolBoxImg;

  return cetirizineAllergyImg;
}

const CategoryMedicalIllustration: React.FC<{
  group: StockCategoryGroup;
  dosageForm?: string;
}> = ({ group, dosageForm }) => {
  const form = (dosageForm || '').toLowerCase();

  if (group === 'Medical Tools') {
    return (
      <svg viewBox="0 0 120 90" fill="none" className="w-full h-full max-w-[112px] max-h-[84px]">
        <rect x="22" y="16" width="76" height="58" rx="10" fill="var(--brand-soft)" stroke="var(--brand-primary)" strokeWidth="2.5" />
        <rect x="32" y="26" width="56" height="24" rx="4" fill="#FFFFFF" stroke="#BAE6FD" strokeWidth="1.8" />
        <path d="M38 38H48L52 31L57 44L62 35L66 38H82" stroke="var(--brand-primary)" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" />
        <circle cx="42" cy="61" r="4.5" fill="var(--brand-accent)" />
        <rect x="54" y="58" width="28" height="6" rx="3" fill="#CBD5E1" />
      </svg>
    );
  }

  if (form.includes('inhaler')) {
    return (
      <svg viewBox="0 0 120 90" fill="none" className="w-full h-full max-w-[112px] max-h-[84px]">
        <path d="M44 16H70V54L84 62V76H44V16Z" fill="var(--brand-soft)" stroke="var(--brand-primary)" strokeWidth="2.5" strokeLinejoin="round" />
        <rect x="50" y="10" width="14" height="12" rx="3" fill="var(--brand-accent)" />
        <rect x="76" y="61" width="12" height="15" rx="2.5" fill="var(--brand-primary)" />
        <path d="M51 34H63" stroke="var(--brand-primary)" strokeWidth="2.2" strokeLinecap="round" />
      </svg>
    );
  }

  return (
    <svg viewBox="0 0 120 90" fill="none" className="w-full h-full max-w-[112px] max-h-[84px]">
      <rect x="20" y="18" width="52" height="54" rx="8" fill="var(--brand-soft)" stroke="var(--brand-primary)" strokeWidth="2.4" />
      <path d="M46 31V51M36 41H56" stroke="var(--brand-primary)" strokeWidth="4" strokeLinecap="round" />
      <rect x="64" y="34" width="38" height="38" rx="7" fill="#FFFFFF" stroke="var(--brand-accent)" strokeWidth="2.2" />
      <circle cx="76" cy="46" r="4" fill="#E2E8F0" />
      <circle cx="90" cy="46" r="4" fill="#E2E8F0" />
      <circle cx="76" cy="60" r="4" fill="#E2E8F0" />
      <circle cx="90" cy="60" r="4" fill="#E2E8F0" />
    </svg>
  );
};

const IndustryPlaceholderIcon: React.FC<{ industryId: IndustryId }> = ({ industryId }) => {
  const iconCls = 'w-[46%] h-[46%] max-w-10 max-h-10 text-[var(--brand-primary)] opacity-80';
  switch (industryId) {
    case 'hardware':
      return <Hammer className={iconCls} strokeWidth={1.8} />;
    case 'beauty':
      return <Sparkles className={iconCls} strokeWidth={1.8} />;
    case 'dining':
      return <UtensilsCrossed className={iconCls} strokeWidth={1.8} />;
    case 'mart':
      return <ShoppingBag className={iconCls} strokeWidth={1.8} />;
    case 'fashion':
      return <Shirt className={iconCls} strokeWidth={1.8} />;
    case 'tech':
      return <Cpu className={iconCls} strokeWidth={1.8} />;
    case 'wholesale':
      return <Boxes className={iconCls} strokeWidth={1.8} />;
    default:
      return <Package className={iconCls} strokeWidth={1.8} />;
  }
};

export const ProductImage: React.FC<ProductImageProps> = ({
  product,
  industryId: explicitIndustryId,
  className = '',
  imgClassName = '',
  objectFit = 'contain',
}) => {
  const contextIndustryId = useContext(ProductIndustryContext);
  const industryId = explicitIndustryId ?? contextIndustryId;
  const customPhoto = sanitizeProductPhotoUrl(product.photoUrl);

  const [autoPhotoUrl, setAutoPhotoUrl] = useState<string>(() => {
    if (customPhoto) return '';
    return (
      getCachedAutoProductImage({
        brandName: product.brandName,
        genericName: product.genericName,
        category: product.category,
        barcode: product.barcode,
        industryId,
        strength: product.strength,
        dosageForm: product.dosageForm,
      }) || ''
    );
  });
  const [imgFailedUrl, setImgFailedUrl] = useState<string | null>(null);
  const [onlineTick, setOnlineTick] = useState(0);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const handleOnline = () => setOnlineTick((n) => n + 1);
    window.addEventListener('online', handleOnline);
    return () => window.removeEventListener('online', handleOnline);
  }, []);

  useEffect(() => {
    if (customPhoto) {
      setAutoPhotoUrl('');
      return;
    }

    const query = {
      brandName: product.brandName,
      genericName: product.genericName,
      category: product.category,
      barcode: product.barcode,
      industryId,
      strength: product.strength,
      dosageForm: product.dosageForm,
    };

    const cached = getCachedAutoProductImage(query);
    if (cached !== undefined) {
      setAutoPhotoUrl(cached);
      return;
    }

    if (!isBrowserOnline()) return;

    let cancelled = false;
    void fetchAutoProductImage(query).then((resolved) => {
      if (!cancelled && resolved) {
        setAutoPhotoUrl(resolved);
      }
    });

    return () => {
      cancelled = true;
    };
  }, [
    customPhoto,
    product.brandName,
    product.genericName,
    product.category,
    product.barcode,
    product.strength,
    product.dosageForm,
    industryId,
    onlineTick,
  ]);

  const primarySrc =
    customPhoto && imgFailedUrl !== customPhoto
      ? customPhoto
      : autoPhotoUrl && imgFailedUrl !== autoPhotoUrl
      ? autoPhotoUrl
      : '';

  const fallbackStudioSrc = resolveProductStudioImage(product, industryId);
  const src =
    primarySrc ||
    (fallbackStudioSrc && imgFailedUrl !== fallbackStudioSrc ? fallbackStudioSrc : '');

  if (!src) {
    if (industryId === 'pharmacy') {
      const group = getStockCategoryGroup(product.category, product.dosageForm);
      return (
        <div
          className={`flex items-center justify-center bg-[#F4F7FB] dark:bg-slate-800/80 ${className}`}
          aria-label={`${product.brandName} clinical packaging illustration`}
        >
          <CategoryMedicalIllustration group={group} dosageForm={product.dosageForm} />
        </div>
      );
    }

    return (
      <div
        className={`flex items-center justify-center bg-[var(--brand-soft)] dark:bg-slate-800/80 ${className}`}
        aria-label={`${product.brandName} product thumbnail`}
      >
        <IndustryPlaceholderIcon industryId={industryId} />
      </div>
    );
  }

  return (
    <div className={`flex items-center justify-center bg-white dark:bg-slate-900 overflow-hidden ${className}`}>
      <img
        src={src}
        alt={
          industryId === 'pharmacy'
            ? `${product.brandName}${product.strength ? ` ${product.strength}` : ''} pharmaceutical packaging`
            : `${product.brandName}${product.strength ? ` ${product.strength}` : ''}`
        }
        referrerPolicy="no-referrer"
        loading="lazy"
        onError={() => setImgFailedUrl(src)}
        className={`w-full h-full ${objectFit === 'contain' ? 'object-contain' : 'object-cover'} ${imgClassName}`}
      />
    </div>
  );
};
