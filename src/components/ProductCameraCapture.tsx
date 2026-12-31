import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Camera, ImagePlus, Loader2, Package, RefreshCw, Sparkles, Store, Trash2, User, X } from 'lucide-react';
import { sanitizeProductPhotoUrl } from '../lib/clinical';
import { BLUEPRINT_LIMITS } from '../types/pharmacy';

interface ProductCameraCaptureProps {
  value: string;
  onChange: (nextPhotoUrl: string) => void;
  onNotify?: (msg: string, tone?: 'success' | 'error' | 'info') => void;
  onAutoFind?: () => void | Promise<void>;
  autoFinding?: boolean;
  title?: string;
  subtitle?: string;
  itemLabel?: string;
  emptyVariant?: 'package' | 'store' | 'avatar';
  disabled?: boolean;
}

function compressCanvasToDataUrl(
  source: HTMLVideoElement | HTMLImageElement,
  srcWidth: number,
  srcHeight: number
): string {
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d');
  if (!ctx || srcWidth <= 0 || srcHeight <= 0) return '';

  const attempts: Array<{ maxDim: number; quality: number }> = [
    { maxDim: 380, quality: 0.8 },
    { maxDim: 320, quality: 0.72 },
    { maxDim: 260, quality: 0.65 },
    { maxDim: 220, quality: 0.58 },
  ];

  for (const { maxDim, quality } of attempts) {
    const scale = Math.min(1, maxDim / Math.max(srcWidth, srcHeight));
    const width = Math.max(1, Math.round(srcWidth * scale));
    const height = Math.max(1, Math.round(srcHeight * scale));
    canvas.width = width;
    canvas.height = height;
    ctx.clearRect(0, 0, width, height);
    ctx.drawImage(source, 0, 0, width, height);
    const encoded = canvas.toDataURL('image/jpeg', quality);
    if (encoded.length <= BLUEPRINT_LIMITS.photoUrlMax) {
      return encoded;
    }
  }
  return '';
}

export const ProductCameraCapture: React.FC<ProductCameraCaptureProps> = ({
  value,
  onChange,
  onNotify,
  onAutoFind,
  autoFinding = false,
  title = 'Product Visual Photo (Pack / Bottle / Device)',
  subtitle = 'Snap a photo, upload one, or leave blank to auto-match online when saved',
  itemLabel = 'Product photo',
  emptyVariant = 'package',
  disabled = false,
}) => {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [cameraOpen, setCameraOpen] = useState(false);
  const [startingCamera, setStartingCamera] = useState(false);
  const [facingMode, setFacingMode] = useState<'environment' | 'user'>(
    emptyVariant === 'avatar' ? 'user' : 'environment'
  );
  const [cameraError, setCameraError] = useState<string | null>(null);

  const stopCamera = useCallback(() => {
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((track) => track.stop());
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
    setCameraOpen(false);
    setStartingCamera(false);
  }, []);

  useEffect(() => {
    return () => {
      if (streamRef.current) {
        streamRef.current.getTracks().forEach((track) => track.stop());
        streamRef.current = null;
      }
    };
  }, []);

  const startCamera = useCallback(
    async (mode: 'environment' | 'user' = facingMode) => {
      if (disabled) return;
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        setCameraError('Live camera API is unavailable in this browser. Use Upload Photo instead.');
        return;
      }

      if (streamRef.current) {
        streamRef.current.getTracks().forEach((track) => track.stop());
        streamRef.current = null;
      }

      setCameraError(null);
      setStartingCamera(true);
      setCameraOpen(true);

      try {
        let stream: MediaStream;
        try {
          stream = await navigator.mediaDevices.getUserMedia({
            video: {
              facingMode: { ideal: mode },
              width: { ideal: 960 },
              height: { ideal: 720 },
            },
            audio: false,
          });
        } catch {
          stream = await navigator.mediaDevices.getUserMedia({
            video: true,
            audio: false,
          });
        }

        streamRef.current = stream;
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          await videoRef.current.play().catch(() => {});
        }
      } catch (err) {
        stopCamera();
        const message =
          err instanceof Error && err.name === 'NotAllowedError'
            ? 'Camera permission denied. Allow camera access or use Upload Photo.'
            : 'Unable to access camera hardware. Use Upload Photo below.';
        setCameraError(message);
        onNotify?.(message, 'info');
      } finally {
        setStartingCamera(false);
      }
    },
    [disabled, facingMode, onNotify, stopCamera]
  );

  const handleSnapFrame = () => {
    const video = videoRef.current;
    if (!video || video.videoWidth === 0 || video.videoHeight === 0) {
      onNotify?.('Camera feed is still initializing. Try again in a moment.', 'info');
      return;
    }

    const compressed = compressCanvasToDataUrl(video, video.videoWidth, video.videoHeight);
    if (!compressed) {
      onNotify?.('Could not compress captured photo within storage limits.', 'error');
      return;
    }

    onChange(compressed);
    stopCamera();
    onNotify?.(`${itemLabel} captured.`, 'success');
  };

  const handleToggleFacing = () => {
    const next = facingMode === 'environment' ? 'user' : 'environment';
    setFacingMode(next);
    void startCamera(next);
  };

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    if (!file.type.startsWith('image/')) {
      onNotify?.('Please select a valid image file (JPEG, PNG, or WebP).', 'error');
      return;
    }

    const reader = new FileReader();
    reader.onload = () => {
      const result = typeof reader.result === 'string' ? reader.result : '';
      if (!result) return;
      const img = new Image();
      img.onload = () => {
        const compressed = compressCanvasToDataUrl(img, img.naturalWidth, img.naturalHeight);
        if (!compressed) {
          onNotify?.('Image exceeds maximum size even after compression.', 'error');
          return;
        }
        onChange(compressed);
        stopCamera();
        onNotify?.(`${itemLabel} attached.`, 'success');
      };
      img.onerror = () => {
        onNotify?.('Unable to decode selected image.', 'error');
      };
      img.src = result;
    };
    reader.readAsDataURL(file);
  };

  const safePhoto = sanitizeProductPhotoUrl(value);
  const EmptyIcon = emptyVariant === 'store' ? Store : emptyVariant === 'avatar' ? User : Package;
  const previewShapeClass = emptyVariant === 'avatar' ? 'rounded-full' : 'rounded-xl';

  return (
    <div className="sm:col-span-2 bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-xl p-3.5 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3 min-w-0">
          {safePhoto ? (
            <img
              src={safePhoto}
              alt={title}
              referrerPolicy="no-referrer"
              className={`w-16 h-16 ${previewShapeClass} object-cover border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 shrink-0`}
            />
          ) : (
            <div className={`w-16 h-16 ${previewShapeClass} border border-dashed border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 flex items-center justify-center text-slate-400 shrink-0`}>
              <EmptyIcon className="w-6 h-6" />
            </div>
          )}
          <div className="min-w-0">
            <div className="text-xs font-semibold text-slate-900 dark:text-slate-100">
              {title}
            </div>
            <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
              {safePhoto
                ? safePhoto.startsWith('https://')
                  ? 'Matched product photo attached automatically'
                  : `Photo ready (${Math.round(safePhoto.length / 1024)} KB compressed)`
                : subtitle}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {!cameraOpen && (
            <button
              type="button"
              disabled={disabled}
              onClick={() => void startCamera(facingMode)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-blue-700 hover:bg-blue-800 disabled:opacity-50 text-white text-xs font-semibold rounded-lg transition-colors cursor-pointer"
            >
              <Camera className="w-3.5 h-3.5" />
              {safePhoto ? 'Retake Camera' : 'Open Camera'}
            </button>
          )}
          <button
            type="button"
            disabled={disabled}
            onClick={() => fileInputRef.current?.click()}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-white dark:bg-slate-900 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-50 border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 text-xs font-medium rounded-lg transition-colors cursor-pointer"
          >
            <ImagePlus className="w-3.5 h-3.5" />
            Upload Photo
          </button>
          {onAutoFind && !cameraOpen && (
            <button
              type="button"
              disabled={disabled || autoFinding}
              onClick={() => void onAutoFind()}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-emerald-50 dark:bg-emerald-950/50 hover:bg-emerald-100 dark:hover:bg-emerald-900/50 disabled:opacity-50 border border-emerald-200 dark:border-emerald-800 text-emerald-700 dark:text-emerald-300 text-xs font-medium rounded-lg transition-colors cursor-pointer"
            >
              {autoFinding ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Sparkles className="w-3.5 h-3.5" />
              )}
              {autoFinding ? 'Finding…' : 'Auto-Find'}
            </button>
          )}
          {safePhoto && !disabled && (
            <button
              type="button"
              onClick={() => onChange('')}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 text-red-600 hover:bg-red-50 dark:hover:bg-red-950/40 border border-red-200 dark:border-red-900/60 text-xs font-medium rounded-lg transition-colors cursor-pointer"
              title={`Remove ${itemLabel.toLowerCase()}`}
            >
              <Trash2 className="w-3.5 h-3.5" />
              Remove
            </button>
          )}
          <input
            ref={fileInputRef}
            type="file"
            accept="image/*"
            disabled={disabled}
            onChange={handleFileChange}
            className="hidden"
          />
        </div>
      </div>

      {cameraError && (
        <div className="text-[11px] text-amber-700 dark:text-amber-300 bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-900 rounded-lg px-3 py-2">
          {cameraError}
        </div>
      )}

      {cameraOpen && (
        <div className="relative rounded-xl overflow-hidden bg-slate-950 border border-slate-800">
          <video
            ref={videoRef}
            autoPlay
            playsInline
            muted
            className="w-full max-h-60 object-cover bg-slate-950"
          />
          {startingCamera && (
            <div className="absolute inset-0 flex items-center justify-center bg-slate-950/70 text-xs text-slate-200">
              Starting camera…
            </div>
          )}
          <div className="px-3 py-2.5 bg-slate-900/95 border-t border-slate-800 flex items-center justify-between gap-2">
            <button
              type="button"
              onClick={handleToggleFacing}
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 bg-slate-800 hover:bg-slate-700 text-slate-200 text-[11px] font-medium rounded-lg cursor-pointer"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              Flip Camera
            </button>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={stopCamera}
                className="inline-flex items-center gap-1 px-3 py-1.5 bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-medium rounded-lg cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
                Cancel
              </button>
              <button
                type="button"
                onClick={handleSnapFrame}
                className="inline-flex items-center gap-1.5 px-4 py-1.5 bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold rounded-lg cursor-pointer"
              >
                <Camera className="w-3.5 h-3.5" />
                Capture Photo
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
