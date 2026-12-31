import React, { useCallback, useEffect, useRef, useState } from 'react';
import { BrowserMultiFormatReader, type IScannerControls } from '@zxing/browser';
import {
  Barcode,
  Camera,
  CheckCircle2,
  Flashlight,
  ImagePlus,
  Loader2,
  RefreshCw,
  ScanLine,
  Sparkles,
  SwitchCamera,
  X,
} from 'lucide-react';

export interface ScannedProductDetails {
  brandName: string;
  genericName: string;
  activeIngredient: string;
  manufacturer: string;
  barcode: string;
  category: string;
  dosageForm: string;
  strength: string;
  unitOfMeasure: string;
  batchNumber: string;
  expiryDate: string;
  isRxRequired: boolean;
  drugClass: string;
  notes: string;
  photoDataUrl?: string;
}

export type ScannerMode = 'barcode' | 'package';

interface BarcodeAndPackageScannerModalProps {
  open: boolean;
  initialMode?: ScannerMode;
  allowModeSwitch?: boolean;
  allowPackageScan?: boolean;
  industryId?: string;
  industryLabel?: string;
  itemNoun?: string;
  categoryOptions?: string[];
  onClose: () => void;
  onBarcodeDetected: (barcode: string) => void;
  onPackageScanned?: (details: ScannedProductDetails) => void;
  onNotify?: (msg: string, tone?: 'success' | 'error' | 'info') => void;
}

function playScanBeep(): void {
  try {
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.value = 1120;
    gain.gain.value = 0.08;
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.09);
    window.setTimeout(() => void ctx.close().catch(() => {}), 200);
  } catch {
    // ignore audio block
  }
  try {
    navigator.vibrate?.(60);
  } catch {
    // ignore
  }
}

async function detectBarcodeFromImageElement(
  img: HTMLImageElement | HTMLCanvasElement | HTMLVideoElement
): Promise<string> {
  // Prefer native BarcodeDetector on Android Chrome / Edge / Chrome when available
  try {
    const NativeDetector = (
      window as unknown as {
        BarcodeDetector?: new (opts?: { formats?: string[] }) => {
          detect: (src: ImageBitmapSource) => Promise<Array<{ rawValue?: string }>>;
        };
      }
    ).BarcodeDetector;
    if (NativeDetector) {
      const detector = new NativeDetector({
        formats: [
          'ean_13',
          'ean_8',
          'upc_a',
          'upc_e',
          'code_128',
          'code_39',
          'code_93',
          'itf',
          'qr_code',
          'data_matrix',
        ],
      });
      const results = await detector.detect(img);
      const val = results.find((r) => r.rawValue && r.rawValue.trim())?.rawValue?.trim();
      if (val) return val;
    }
  } catch {
    // fall back to ZXing
  }

  // Fallback: @zxing/browser (works on iOS Safari, Firefox, desktop webcams)
  try {
    if (img instanceof HTMLCanvasElement) {
      const reader = new BrowserMultiFormatReader();
      const result = await reader.decodeFromCanvas(img);
      return result?.getText()?.trim() || '';
    }
    if (img instanceof HTMLImageElement) {
      const reader = new BrowserMultiFormatReader();
      const result = await reader.decodeFromImageElement(img);
      return result?.getText()?.trim() || '';
    }
  } catch {
    // no barcode in image
  }
  return '';
}

function resizeToJpegDataUrl(
  source: HTMLVideoElement | HTMLImageElement,
  maxWidth: number,
  quality: number
): string {
  const srcW = source instanceof HTMLVideoElement ? source.videoWidth : source.naturalWidth;
  const srcH = source instanceof HTMLVideoElement ? source.videoHeight : source.naturalHeight;
  if (!srcW || !srcH) return '';
  const scale = Math.min(1, maxWidth / srcW);
  const w = Math.max(1, Math.round(srcW * scale));
  const h = Math.max(1, Math.round(srcH * scale));
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) return '';
  ctx.drawImage(source, 0, 0, w, h);
  return canvas.toDataURL('image/jpeg', quality);
}

export const BarcodeAndPackageScannerModal: React.FC<BarcodeAndPackageScannerModalProps> = ({
  open,
  initialMode = 'barcode',
  allowModeSwitch = true,
  allowPackageScan = true,
  industryId = 'general',
  industryLabel = 'General Retail',
  itemNoun = 'Product',
  categoryOptions = [],
  onClose,
  onBarcodeDetected,
  onPackageScanned,
  onNotify,
}) => {
  const [mode, setMode] = useState<ScannerMode>(initialMode);
  const [facingMode, setFacingMode] = useState<'environment' | 'user'>('environment');
  const [torchSupported, setTorchSupported] = useState(false);
  const [torchOn, setTorchOn] = useState(false);
  const [cameraError, setCameraError] = useState('');
  const [cameraReady, setCameraReady] = useState(false);
  const [manualBarcode, setManualBarcode] = useState('');
  const [lastScannedBarcode, setLastScannedBarcode] = useState('');

  // Package scanner state
  const [analyzingPackage, setAnalyzingPackage] = useState(false);
  const [capturedPreview, setCapturedPreview] = useState<string>('');
  const [attachPhoto, setAttachPhoto] = useState(true);
  const [scannedDetails, setScannedDetails] = useState<ScannedProductDetails | null>(null);
  const [packageError, setPackageError] = useState('');

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const zxingControlsRef = useRef<IScannerControls | null>(null);
  const scanLoopTimerRef = useRef<number | null>(null);
  const barcodeDetectedRef = useRef(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const stopCamera = useCallback(() => {
    if (scanLoopTimerRef.current !== null) {
      window.clearTimeout(scanLoopTimerRef.current);
      scanLoopTimerRef.current = null;
    }
    if (zxingControlsRef.current) {
      try {
        zxingControlsRef.current.stop();
      } catch {
        // ignore
      }
      zxingControlsRef.current = null;
    }
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => {
        try {
          t.stop();
        } catch {
          // ignore
        }
      });
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
    setCameraReady(false);
    setTorchOn(false);
    setTorchSupported(false);
  }, []);

  useEffect(() => {
    if (open) {
      setMode(allowPackageScan ? initialMode : 'barcode');
      setCameraError('');
      setPackageError('');
      setManualBarcode('');
      setLastScannedBarcode('');
      setCapturedPreview('');
      setScannedDetails(null);
      barcodeDetectedRef.current = false;
    } else {
      stopCamera();
    }
    return () => {
      stopCamera();
    };
  }, [open, initialMode, allowPackageScan, stopCamera]);

  const handleBarcodeHit = useCallback(
    (code: string) => {
      const cleaned = code.trim();
      if (!cleaned || barcodeDetectedRef.current) return;
      barcodeDetectedRef.current = true;
      playScanBeep();
      setLastScannedBarcode(cleaned);
      stopCamera();
      onBarcodeDetected(cleaned);
      onClose();
    },
    [onBarcodeDetected, onClose, stopCamera]
  );

  // Start live camera whenever modal is open and we are not showing a package preview
  useEffect(() => {
    if (!open || (mode === 'package' && (capturedPreview || scannedDetails))) {
      stopCamera();
      return;
    }

    let cancelled = false;
    barcodeDetectedRef.current = false;
    setCameraError('');
    setCameraReady(false);

    const start = async () => {
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        setCameraError(
          'Camera is unavailable in this browser. Use "Take / Upload Photo" or enter the barcode manually.'
        );
        return;
      }

      try {
        let stream: MediaStream;
        try {
          stream = await navigator.mediaDevices.getUserMedia({
            video: {
              facingMode: { ideal: facingMode },
              width: { ideal: 1280 },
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

        if (cancelled) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }

        streamRef.current = stream;
        const track = stream.getVideoTracks()[0];
        if (track && typeof track.getCapabilities === 'function') {
          const caps = track.getCapabilities() as { torch?: boolean };
          setTorchSupported(Boolean(caps.torch));
        }

        const video = videoRef.current;
        if (!video) return;
        video.srcObject = stream;
        await video.play().catch(() => {});
        if (cancelled) return;
        setCameraReady(true);

        if (mode === 'barcode') {
          const NativeDetector = (
            window as unknown as {
              BarcodeDetector?: new (opts?: { formats?: string[] }) => {
                detect: (src: ImageBitmapSource) => Promise<Array<{ rawValue?: string }>>;
              };
            }
          ).BarcodeDetector;

          if (NativeDetector) {
            const detector = new NativeDetector({
              formats: [
                'ean_13',
                'ean_8',
                'upc_a',
                'upc_e',
                'code_128',
                'code_39',
                'code_93',
                'itf',
                'qr_code',
                'data_matrix',
              ],
            });
            const tick = async () => {
              if (cancelled || barcodeDetectedRef.current) return;
              if (video.readyState >= 2) {
                try {
                  const found = await detector.detect(video);
                  const val = found.find((r) => r.rawValue && r.rawValue.trim())?.rawValue?.trim();
                  if (val) {
                    handleBarcodeHit(val);
                    return;
                  }
                } catch {
                  // continue scanning
                }
              }
              scanLoopTimerRef.current = window.setTimeout(() => void tick(), 180);
            };
            void tick();
          } else {
            // ZXing continuous fallback for iOS Safari / Firefox
            try {
              const reader = new BrowserMultiFormatReader();
              const controls = await reader.decodeFromStream(stream, video, (result) => {
                if (cancelled || barcodeDetectedRef.current) return;
                const txt = result?.getText()?.trim();
                if (txt) handleBarcodeHit(txt);
              });
              if (cancelled) {
                controls.stop();
              } else {
                zxingControlsRef.current = controls;
              }
            } catch {
              // ignore decode init error; user can still upload photo or enter manually
            }
          }
        }
      } catch (err) {
        if (!cancelled) {
          const msg =
            err instanceof Error && /permission|denied/i.test(err.message)
              ? 'Camera permission denied. Allow camera access or use "Take / Upload Photo".'
              : 'Could not start camera. Use "Take / Upload Photo" or enter the barcode manually.';
          setCameraError(msg);
        }
      }
    };

    void start();
    return () => {
      cancelled = true;
      stopCamera();
    };
  }, [open, mode, facingMode, capturedPreview, scannedDetails, handleBarcodeHit, stopCamera]);

  const handleToggleTorch = async () => {
    const track = streamRef.current?.getVideoTracks()[0];
    if (!track) return;
    const next = !torchOn;
    try {
      await track.applyConstraints({
        advanced: [{ torch: next } as MediaTrackConstraintSet],
      });
      setTorchOn(next);
    } catch {
      onNotify?.('Flashlight is not available on this camera.', 'info');
    }
  };

  const analyzePackageDataUrl = async (
    highResDataUrl: string,
    thumbDataUrl: string,
    localBarcode: string
  ) => {
    setCapturedPreview(highResDataUrl);
    setPackageError('');
    setScannedDetails(null);
    setAnalyzingPackage(true);
    stopCamera();

    try {
      const res = await fetch('/api/scan-product-package', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          imageDataUrl: highResDataUrl,
          detectedBarcode: localBarcode,
          industryId,
          industryLabel,
          categoryOptions: categoryOptions.slice(0, 80),
        }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        error?: string;
        details?: Partial<ScannedProductDetails>;
      };
      if (!res.ok || !data.details) {
        setPackageError(
          data.error || 'Could not read product details from this photo. Try a clearer, well-lit shot of the front label.'
        );
        return;
      }

      const d = data.details;
      const merged: ScannedProductDetails = {
        brandName: String(d.brandName || '').trim(),
        genericName: String(d.genericName || '').trim(),
        activeIngredient: String(d.activeIngredient || '').trim(),
        manufacturer: String(d.manufacturer || '').trim(),
        barcode: String(d.barcode || localBarcode || '').trim(),
        category: String(d.category || '').trim(),
        dosageForm: String(d.dosageForm || '').trim(),
        strength: String(d.strength || '').trim(),
        unitOfMeasure: String(d.unitOfMeasure || '').trim(),
        batchNumber: String(d.batchNumber || '').trim(),
        expiryDate: String(d.expiryDate || '').trim(),
        isRxRequired: Boolean(d.isRxRequired),
        drugClass: String(d.drugClass || '').trim(),
        notes: String(d.notes || '').trim(),
        photoDataUrl: thumbDataUrl || undefined,
      };
      playScanBeep();
      setScannedDetails(merged);
    } catch {
      setPackageError('Could not reach package scanner service. Check your internet connection.');
    } finally {
      setAnalyzingPackage(false);
    }
  };

  const handleCapturePackageFromCamera = async () => {
    const video = videoRef.current;
    if (!video || video.readyState < 2) return;
    const highRes = resizeToJpegDataUrl(video, 1280, 0.85);
    const thumb = resizeToJpegDataUrl(video, 480, 0.72);
    if (!highRes) {
      setPackageError('Could not capture photo from camera. Try again.');
      return;
    }
    const localBarcode = await detectBarcodeFromImageElement(video);
    void analyzePackageDataUrl(highRes, thumb, localBarcode);
  };

  const handleFilePicked = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (!file.type.startsWith('image/')) {
      onNotify?.('Select an image file.', 'error');
      return;
    }

    const reader = new FileReader();
    reader.onload = () => {
      const rawUrl = typeof reader.result === 'string' ? reader.result : '';
      if (!rawUrl) return;
      const img = new Image();
      img.onload = async () => {
        const localBarcode = await detectBarcodeFromImageElement(img);
        if (mode === 'barcode') {
          if (localBarcode) {
            handleBarcodeHit(localBarcode);
          } else {
            setCameraError(
              'No barcode detected in that photo. Try moving closer, increasing lighting, or type the barcode below.'
            );
          }
          return;
        }
        const highRes = resizeToJpegDataUrl(img, 1280, 0.85);
        const thumb = resizeToJpegDataUrl(img, 480, 0.72);
        if (!highRes) return;
        void analyzePackageDataUrl(highRes, thumb, localBarcode);
      };
      img.onerror = () => {
        setCameraError('Could not read that image file.');
      };
      img.src = rawUrl;
    };
    reader.readAsDataURL(file);
  };

  const handleApplyPackageDetails = () => {
    if (!scannedDetails || !onPackageScanned) return;
    onPackageScanned({
      ...scannedDetails,
      photoDataUrl: attachPhoto ? scannedDetails.photoDataUrl : undefined,
    });
    onClose();
  };

  const handleRetake = () => {
    setCapturedPreview('');
    setScannedDetails(null);
    setPackageError('');
    setAnalyzingPackage(false);
  };

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-[70] bg-slate-950/75 backdrop-blur-xs flex items-center justify-center p-3 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-label={mode === 'barcode' ? 'Barcode scanner' : 'Product package scanner'}
    >
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl w-full max-w-lg max-h-[92vh] flex flex-col overflow-hidden shadow-2xl">
        {/* Top Bar */}
        <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-2 shrink-0">
          <div className="flex items-center gap-2 min-w-0">
            {mode === 'barcode' ? (
              <Barcode className="w-5 h-5 text-[#1565C0] dark:text-blue-400 shrink-0" />
            ) : (
              <Sparkles className="w-5 h-5 text-[#1565C0] dark:text-blue-400 shrink-0" />
            )}
            <h3 className="font-display text-sm sm:text-base font-extrabold text-[#102A43] dark:text-white truncate">
              {mode === 'barcode' ? 'Barcode Scanner' : `Scan ${itemNoun} Package`}
            </h3>
          </div>
          <button
            type="button"
            onClick={() => {
              stopCamera();
              onClose();
            }}
            aria-label="Close scanner"
            className="p-1.5 rounded-lg text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer shrink-0"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Mode Switch */}
        {allowModeSwitch && allowPackageScan && (
          <div className="px-4 pt-3 shrink-0">
            <div className="grid grid-cols-2 gap-1 p-1 bg-slate-100 dark:bg-slate-800 rounded-xl">
              <button
                type="button"
                onClick={() => {
                  setMode('barcode');
                  setCapturedPreview('');
                  setScannedDetails(null);
                  setPackageError('');
                }}
                className={`inline-flex items-center justify-center gap-1.5 py-2 text-xs font-bold rounded-lg cursor-pointer transition-colors ${
                  mode === 'barcode'
                    ? 'bg-white dark:bg-slate-900 text-[#1565C0] dark:text-blue-300 shadow-xs'
                    : 'text-slate-600 dark:text-slate-400'
                }`}
              >
                <Barcode className="w-4 h-4" />
                Barcode
              </button>
              <button
                type="button"
                onClick={() => {
                  setMode('package');
                  setCameraError('');
                }}
                className={`inline-flex items-center justify-center gap-1.5 py-2 text-xs font-bold rounded-lg cursor-pointer transition-colors ${
                  mode === 'package'
                    ? 'bg-white dark:bg-slate-900 text-[#1565C0] dark:text-blue-300 shadow-xs'
                    : 'text-slate-600 dark:text-slate-400'
                }`}
              >
                <Sparkles className="w-4 h-4" />
                Package Auto-Fill
              </button>
            </div>
          </div>
        )}

        {/* Body */}
        <div className="p-4 space-y-3 overflow-y-auto flex-1">
          {/* Hidden file picker for photo snap / upload */}
          <input
            ref={fileInputRef}
            type="file"
            accept="image/*"
            capture="environment"
            className="hidden"
            onChange={(e) => void handleFilePicked(e)}
          />

          {/* Live Camera Viewport (shown unless package photo preview is active) */}
          {!(mode === 'package' && (capturedPreview || scannedDetails)) && (
            <div className="relative w-full aspect-[4/3] bg-slate-950 rounded-2xl overflow-hidden flex items-center justify-center">
              <video
                ref={videoRef}
                playsInline
                muted
                autoPlay
                className="w-full h-full object-cover"
              />

              {/* Aiming Frame */}
              {cameraReady && mode === 'barcode' && (
                <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
                  <div className="w-[78%] h-[42%] border-2 border-emerald-400 rounded-xl shadow-[0_0_0_9999px_rgba(2,6,23,0.45)] relative overflow-hidden">
                    <div className="absolute inset-x-2 top-1/2 -translate-y-1/2 h-0.5 bg-red-500 animate-pulse" />
                  </div>
                </div>
              )}
              {cameraReady && mode === 'package' && (
                <div className="pointer-events-none absolute inset-4 border-2 border-dashed border-white/80 rounded-xl flex items-end justify-center pb-2">
                  <span className="px-2.5 py-1 rounded-lg bg-slate-950/70 text-[11px] font-semibold text-white">
                    Frame front label, brand name &amp; pack size
                  </span>
                </div>
              )}

              {/* Camera utility buttons */}
              {cameraReady && (
                <div className="absolute top-2.5 right-2.5 flex items-center gap-1.5">
                  {torchSupported && (
                    <button
                      type="button"
                      onClick={() => void handleToggleTorch()}
                      title={torchOn ? 'Turn off flashlight' : 'Turn on flashlight'}
                      aria-label="Toggle flashlight"
                      className={`p-2 rounded-full cursor-pointer ${
                        torchOn ? 'bg-amber-400 text-slate-950' : 'bg-slate-950/65 text-white'
                      }`}
                    >
                      <Flashlight className="w-4 h-4" />
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() =>
                      setFacingMode((f) => (f === 'environment' ? 'user' : 'environment'))
                    }
                    title="Switch camera"
                    aria-label="Switch camera"
                    className="p-2 rounded-full bg-slate-950/65 text-white cursor-pointer"
                  >
                    <SwitchCamera className="w-4 h-4" />
                  </button>
                </div>
              )}

              {/* Loading / Error overlay */}
              {!cameraReady && !cameraError && (
                <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 text-slate-300 text-xs bg-slate-950/80">
                  <Loader2 className="w-6 h-6 animate-spin text-blue-400" />
                  <span>Starting camera…</span>
                </div>
              )}
              {cameraError && (
                <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 p-4 text-center text-xs text-slate-200 bg-slate-950/90">
                  <Camera className="w-7 h-7 text-amber-400" />
                  <p className="max-w-xs">{cameraError}</p>
                </div>
              )}
            </div>
          )}

          {/* Mode-Specific Actions */}
          {mode === 'barcode' ? (
            <div className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-600 dark:text-slate-400">
                <span className="inline-flex items-center gap-1.5 font-medium">
                  <ScanLine className="w-3.5 h-3.5 text-emerald-500" />
                  {lastScannedBarcode
                    ? `Detected: ${lastScannedBarcode}`
                    : 'Hold barcode steady inside the green box'}
                </span>
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1.5 bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-800 dark:text-slate-200 rounded-lg font-semibold cursor-pointer"
                >
                  <ImagePlus className="w-3.5 h-3.5" />
                  From Photo
                </button>
              </div>

              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  if (manualBarcode.trim()) handleBarcodeHit(manualBarcode);
                }}
                className="flex items-center gap-2 pt-2 border-t border-slate-200 dark:border-slate-800"
              >
                <input
                  type="text"
                  value={manualBarcode}
                  onChange={(e) => setManualBarcode(e.target.value)}
                  placeholder="Or type / scan with USB scanner…"
                  className="flex-1 px-3 py-2 text-xs bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl font-mono-num text-slate-900 dark:text-white"
                />
                <button
                  type="submit"
                  disabled={!manualBarcode.trim()}
                  className="px-4 py-2 text-xs font-bold bg-[#1565C0] hover:bg-[#104E96] text-white rounded-xl cursor-pointer disabled:opacity-50"
                >
                  Use Code
                </button>
              </form>
            </div>
          ) : (
            <div className="space-y-3">
              {/* Capture / Upload buttons when no result yet */}
              {!capturedPreview && !scannedDetails && (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  <button
                    type="button"
                    disabled={!cameraReady}
                    onClick={() => void handleCapturePackageFromCamera()}
                    className="inline-flex items-center justify-center gap-2 py-2.5 px-4 bg-[#1565C0] hover:bg-[#104E96] text-white text-xs font-bold rounded-xl cursor-pointer disabled:opacity-50"
                  >
                    <Camera className="w-4 h-4" />
                    Capture &amp; Read Package
                  </button>
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    className="inline-flex items-center justify-center gap-2 py-2.5 px-4 bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-800 dark:text-slate-100 text-xs font-bold rounded-xl cursor-pointer"
                  >
                    <ImagePlus className="w-4 h-4" />
                    Take / Upload Photo
                  </button>
                </div>
              )}

              {/* Preview + Reading spinner */}
              {capturedPreview && (
                <div className="flex items-start gap-3 p-3 bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 rounded-xl">
                  <img
                    src={capturedPreview}
                    alt="Scanned package"
                    className="w-20 h-20 rounded-lg object-cover border border-slate-200 dark:border-slate-700 shrink-0"
                  />
                  <div className="min-w-0 flex-1 text-xs space-y-1">
                    {analyzingPackage ? (
                      <div className="flex items-center gap-2 font-semibold text-[#1565C0] dark:text-blue-300">
                        <Loader2 className="w-4 h-4 animate-spin shrink-0" />
                        Reading package label &amp; extracting details…
                      </div>
                    ) : packageError ? (
                      <div className="text-red-600 dark:text-red-400 font-medium">
                        {packageError}
                      </div>
                    ) : (
                      <div className="flex items-center gap-1.5 font-bold text-emerald-700 dark:text-emerald-300">
                        <CheckCircle2 className="w-4 h-4 shrink-0" />
                        Package scanned — review details below
                      </div>
                    )}
                    <button
                      type="button"
                      onClick={handleRetake}
                      className="inline-flex items-center gap-1 text-[11px] font-semibold text-slate-600 dark:text-slate-300 hover:text-[#1565C0] cursor-pointer mt-1"
                    >
                      <RefreshCw className="w-3 h-3" />
                      Retake Photo
                    </button>
                  </div>
                </div>
              )}

              {/* Extracted fields preview */}
              {scannedDetails && (
                <div className="space-y-3 text-xs">
                  <div className="grid grid-cols-2 gap-2">
                    <div>
                      <label className="block text-[10px] font-bold uppercase text-slate-500 mb-0.5">
                        Brand / Product Name
                      </label>
                      <input
                        type="text"
                        value={scannedDetails.brandName}
                        onChange={(e) =>
                          setScannedDetails({ ...scannedDetails, brandName: e.target.value })
                        }
                        className="w-full px-2.5 py-1.5 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg text-slate-900 dark:text-white"
                      />
                    </div>
                    <div>
                      <label className="block text-[10px] font-bold uppercase text-slate-500 mb-0.5">
                        Generic / Type
                      </label>
                      <input
                        type="text"
                        value={scannedDetails.genericName}
                        onChange={(e) =>
                          setScannedDetails({ ...scannedDetails, genericName: e.target.value })
                        }
                        className="w-full px-2.5 py-1.5 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg text-slate-900 dark:text-white"
                      />
                    </div>
                    <div>
                      <label className="block text-[10px] font-bold uppercase text-slate-500 mb-0.5">
                        Manufacturer
                      </label>
                      <input
                        type="text"
                        value={scannedDetails.manufacturer}
                        onChange={(e) =>
                          setScannedDetails({ ...scannedDetails, manufacturer: e.target.value })
                        }
                        className="w-full px-2.5 py-1.5 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg text-slate-900 dark:text-white"
                      />
                    </div>
                    <div>
                      <label className="block text-[10px] font-bold uppercase text-slate-500 mb-0.5">
                        Barcode
                      </label>
                      <input
                        type="text"
                        value={scannedDetails.barcode}
                        onChange={(e) =>
                          setScannedDetails({ ...scannedDetails, barcode: e.target.value })
                        }
                        className="w-full px-2.5 py-1.5 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg font-mono-num text-slate-900 dark:text-white"
                      />
                    </div>
                    <div>
                      <label className="block text-[10px] font-bold uppercase text-slate-500 mb-0.5">
                        Category
                      </label>
                      <input
                        type="text"
                        value={scannedDetails.category}
                        onChange={(e) =>
                          setScannedDetails({ ...scannedDetails, category: e.target.value })
                        }
                        className="w-full px-2.5 py-1.5 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg text-slate-900 dark:text-white"
                      />
                    </div>
                    <div>
                      <label className="block text-[10px] font-bold uppercase text-slate-500 mb-0.5">
                        Strength / Size
                      </label>
                      <input
                        type="text"
                        value={scannedDetails.strength}
                        onChange={(e) =>
                          setScannedDetails({ ...scannedDetails, strength: e.target.value })
                        }
                        className="w-full px-2.5 py-1.5 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg text-slate-900 dark:text-white"
                      />
                    </div>
                    <div>
                      <label className="block text-[10px] font-bold uppercase text-slate-500 mb-0.5">
                        Form / Pack Type
                      </label>
                      <input
                        type="text"
                        value={scannedDetails.dosageForm}
                        onChange={(e) =>
                          setScannedDetails({ ...scannedDetails, dosageForm: e.target.value })
                        }
                        className="w-full px-2.5 py-1.5 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg text-slate-900 dark:text-white"
                      />
                    </div>
                    <div>
                      <label className="block text-[10px] font-bold uppercase text-slate-500 mb-0.5">
                        Unit of Measure
                      </label>
                      <input
                        type="text"
                        value={scannedDetails.unitOfMeasure}
                        onChange={(e) =>
                          setScannedDetails({ ...scannedDetails, unitOfMeasure: e.target.value })
                        }
                        className="w-full px-2.5 py-1.5 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg text-slate-900 dark:text-white"
                      />
                    </div>
                    {(scannedDetails.batchNumber || scannedDetails.expiryDate) && (
                      <>
                        <div>
                          <label className="block text-[10px] font-bold uppercase text-slate-500 mb-0.5">
                            Batch / Lot No.
                          </label>
                          <input
                            type="text"
                            value={scannedDetails.batchNumber}
                            onChange={(e) =>
                              setScannedDetails({ ...scannedDetails, batchNumber: e.target.value })
                            }
                            className="w-full px-2.5 py-1.5 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg font-mono-num text-slate-900 dark:text-white"
                          />
                        </div>
                        <div>
                          <label className="block text-[10px] font-bold uppercase text-slate-500 mb-0.5">
                            Expiry Date
                          </label>
                          <input
                            type="text"
                            value={scannedDetails.expiryDate}
                            onChange={(e) =>
                              setScannedDetails({ ...scannedDetails, expiryDate: e.target.value })
                            }
                            placeholder="YYYY-MM-DD"
                            className="w-full px-2.5 py-1.5 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg font-mono-num text-slate-900 dark:text-white"
                          />
                        </div>
                      </>
                    )}
                  </div>

                  {scannedDetails.photoDataUrl && (
                    <label className="inline-flex items-center gap-2 text-[11px] font-medium text-slate-700 dark:text-slate-300 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={attachPhoto}
                        onChange={(e) => setAttachPhoto(e.target.checked)}
                        className="rounded border-slate-300 text-blue-700"
                      />
                      Also use this photo as the product image
                    </label>
                  )}

                  {scannedDetails.notes && (
                    <div className="p-2.5 rounded-lg bg-blue-50 dark:bg-blue-950/40 border border-blue-200 dark:border-blue-800 text-[11px] text-blue-800 dark:text-blue-200">
                      {scannedDetails.notes}
                    </div>
                  )}

                  <div className="flex items-center justify-end gap-2 pt-1">
                    <button
                      type="button"
                      onClick={handleRetake}
                      className="px-3.5 py-2 text-xs font-semibold bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 rounded-xl cursor-pointer"
                    >
                      Scan Another
                    </button>
                    <button
                      type="button"
                      onClick={handleApplyPackageDetails}
                      className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-bold bg-[#1565C0] hover:bg-[#104E96] text-white rounded-xl cursor-pointer"
                    >
                      <CheckCircle2 className="w-4 h-4" />
                      Fill Details
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
