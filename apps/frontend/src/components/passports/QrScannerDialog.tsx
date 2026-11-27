import jsQR from 'jsqr';
import { X } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';

interface BarcodeDetectorLike {
  detect(source: HTMLVideoElement): Promise<Array<{ rawValue?: string }>>;
}

declare global {
  interface Window {
    BarcodeDetector?: new (opts?: { formats?: string[] }) => BarcodeDetectorLike;
  }
}

interface QrScannerDialogProps {
  open: boolean;
  onClose: () => void;
  onDetected: (code: string) => void;
}

function describeCameraError(err: unknown): string {
  if (err instanceof DOMException) {
    if (err.name === 'NotAllowedError' || err.name === 'PermissionDeniedError') {
      return 'Camera permission denied. Allow camera access in your browser settings, or enter the code below.';
    }
    if (err.name === 'NotFoundError' || err.name === 'DevicesNotFoundError') {
      return 'No camera detected on this device. Enter the passport code below.';
    }
    if (err.name === 'NotReadableError' || err.name === 'TrackStartError') {
      return 'Camera is currently in use by another application.';
    }
  }
  return 'Unable to start camera. Enter the passport code manually below.';
}

export function QrScannerDialog({ open, onClose, onDetected }: QrScannerDialogProps) {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const titleId = useId();
  const manualInputId = useId();

  const [cameraError, setCameraError] = useState<string | null>(null);
  const [decoderNote, setDecoderNote] = useState<string | null>(null);
  const [manualCode, setManualCode] = useState('');

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;

    if (open && !dialog.open) {
      setManualCode('');
      setCameraError(null);
      setDecoderNote(null);
      dialog.showModal();
    } else if (!open && dialog.open) {
      dialog.close();
    }
  }, [open]);

  // Safari light-dismiss fallback for <dialog closedby="any">
  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog || 'closedBy' in HTMLDialogElement.prototype) return;

    const isOutside = (e: PointerEvent) => {
      const r = dialog.getBoundingClientRect();
      return (
        e.clientX < r.left ||
        e.clientX > r.right ||
        e.clientY < r.top ||
        e.clientY > r.bottom
      );
    };

    let pressedOutside = false;
    const onDown = (e: PointerEvent) => {
      pressedOutside = isOutside(e);
    };
    const onUp = (e: PointerEvent) => {
      if (pressedOutside && isOutside(e)) dialog.close();
    };
    dialog.addEventListener('pointerdown', onDown);
    dialog.addEventListener('pointerup', onUp);
    return () => {
      dialog.removeEventListener('pointerdown', onDown);
      dialog.removeEventListener('pointerup', onUp);
    };
  }, []);

  // 1. Request camera access FIRST via getUserMedia(), THEN check BarcodeDetector (with jsQR fallback)
  useEffect(() => {
    if (!open) return;

    let cancelled = false;
    let stream: MediaStream | null = null;
    let rafId = 0;

    const startScanner = async () => {
      if (!navigator.mediaDevices?.getUserMedia) {
        setCameraError(
          window.isSecureContext
            ? 'Camera API unavailable in this browser. Enter the code below.'
            : 'Camera access requires HTTPS or localhost. Enter the code below.',
        );
        return;
      }

      // Ask for camera permission FIRST before inspecting QR decoder support
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: { ideal: 'environment' } },
          audio: false,
        });
      } catch (err) {
        if (!cancelled) {
          setCameraError(describeCameraError(err));
        }
        return;
      }

      if (cancelled) {
        stream.getTracks().forEach((t) => t.stop());
        return;
      }

      const video = videoRef.current;
      if (!video) {
        stream.getTracks().forEach((t) => t.stop());
        return;
      }

      video.srcObject = stream;
      try {
        await video.play();
      } catch {
        // ignore play interruption if dialog closed rapidly
      }

      // Now that camera permission is granted and video is live, select native BarcodeDetector or jsQR fallback
      let nativeDetector: BarcodeDetectorLike | null = null;
      if (typeof window.BarcodeDetector === 'function') {
        try {
          nativeDetector = new window.BarcodeDetector({ formats: ['qr_code'] });
        } catch {
          nativeDetector = null;
        }
      }

      const offscreenCanvas = nativeDetector ? null : document.createElement('canvas');
      const offscreenCtx = offscreenCanvas
        ? offscreenCanvas.getContext('2d', { willReadFrequently: true })
        : null;

      if (!nativeDetector) {
        setDecoderNote('Scanning via software QR reader');
      }

      const tick = async () => {
        if (cancelled || !videoRef.current) return;
        const vid = videoRef.current;

        if (vid.readyState >= 2 && vid.videoWidth > 0 && vid.videoHeight > 0) {
          if (nativeDetector) {
            try {
              const codes = await nativeDetector.detect(vid);
              const hit = codes.find((c) => c.rawValue?.trim());
              if (hit?.rawValue) {
                onDetected(hit.rawValue.trim());
                onClose();
                return;
              }
            } catch {
              // continue next frame
            }
          } else if (offscreenCanvas && offscreenCtx) {
            offscreenCanvas.width = vid.videoWidth;
            offscreenCanvas.height = vid.videoHeight;
            offscreenCtx.drawImage(vid, 0, 0, vid.videoWidth, vid.videoHeight);
            const imageData = offscreenCtx.getImageData(0, 0, vid.videoWidth, vid.videoHeight);
            const decoded = jsQR(imageData.data, imageData.width, imageData.height, {
              inversionAttempts: 'dontInvert',
            });
            if (decoded?.data?.trim()) {
              onDetected(decoded.data.trim());
              onClose();
              return;
            }
          }
        }

        rafId = window.requestAnimationFrame(() => void tick());
      };

      rafId = window.requestAnimationFrame(() => void tick());
    };

    void startScanner();

    return () => {
      cancelled = true;
      window.cancelAnimationFrame(rafId);
      if (stream) {
        stream.getTracks().forEach((t) => t.stop());
      }
    };
  }, [open, onClose, onDetected]);

  const handleManualSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!manualCode.trim()) return;
    onDetected(manualCode.trim());
    onClose();
  };

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby={titleId}
      onClose={() => {
        if (dialogRef.current) dialogRef.current.returnValue = '';
        onClose();
      }}
      {...({ closedby: 'any' } as Record<string, string>)}
      className="m-auto w-[min(92vw,28rem)] rounded-2xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 text-zinc-900 dark:text-zinc-100 p-0 shadow-2xl"
    >
      <div className="p-6 space-y-5">
        <div className="flex items-center justify-between">
          <div>
            <h1 id={titleId} className="text-base font-semibold">
              Scan Passport QR
            </h1>
            {decoderNote && !cameraError && (
              <p className="text-[11px] text-zinc-500 mt-0.5">{decoderNote}</p>
            )}
          </div>
          <button
            type="button"
            aria-label="Close QR scanner"
            onClick={onClose}
            className="rounded-lg p-1.5 text-zinc-500 hover:bg-zinc-100 dark:hover:bg-zinc-800 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {cameraError ? (
          <div className="rounded-xl border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-950 p-4 text-xs text-zinc-600 dark:text-zinc-400 leading-relaxed">
            {cameraError}
          </div>
        ) : (
          <div className="aspect-square w-full overflow-hidden rounded-xl bg-zinc-950 border border-zinc-800">
            <video ref={videoRef} playsInline muted className="w-full h-full object-cover" />
          </div>
        )}

        <form onSubmit={handleManualSubmit} className="space-y-2.5">
          <label
            htmlFor={manualInputId}
            className="block text-xs font-medium text-zinc-600 dark:text-zinc-400"
          >
            Manual / Handheld Scanner Code
          </label>
          <div className="flex gap-2">
            <input
              id={manualInputId}
              name="code"
              type="text"
              required
              autoCorrect="off"
              autoCapitalize="none"
              spellCheck={false}
              value={manualCode}
              onChange={(e) => setManualCode(e.target.value)}
              placeholder="DVP-RV-1936 or RV-1936"
              className="flex-1 rounded-xl border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-950 px-3.5 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-[#DC3545]/50"
            />
            <Button type="submit">Open</Button>
          </div>
        </form>
      </div>
    </dialog>
  );
}
