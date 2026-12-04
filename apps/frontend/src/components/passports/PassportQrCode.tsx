import { Download } from 'lucide-react';
import QRCode from 'qrcode';
import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';

interface PassportQrCodeProps {
  qrValue: string;
  valveTag: string;
  passportNumber: string;
}

export function PassportQrCode({ qrValue, valveTag, passportNumber }: PassportQrCodeProps) {
  const [qrUrl, setQrUrl] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    void QRCode.toDataURL(qrValue, {
      width: 512,
      margin: 2,
      errorCorrectionLevel: 'M',
      color: { dark: '#18181b', light: '#ffffff' },
    }).then((url) => {
      if (active) setQrUrl(url);
    });
    return () => {
      active = false;
    };
  }, [qrValue]);

  const handleDownload = async () => {
    const dataUrl =
      qrUrl ??
      (await QRCode.toDataURL(qrValue, {
        width: 512,
        margin: 2,
        errorCorrectionLevel: 'M',
        color: { dark: '#18181b', light: '#ffffff' },
      }));

    // Render a print-ready labeled PNG card (QR + valveTag + passportNumber)
    const img = new Image();
    img.src = dataUrl;
    await new Promise<void>((resolve, reject) => {
      img.onload = () => resolve();
      img.onerror = () => reject(new Error('Failed to load QR image'));
    });

    const pad = 28;
    const footerH = 56;
    const canvas = document.createElement('canvas');
    canvas.width = img.width + pad * 2;
    canvas.height = img.height + pad * 2 + footerH;
    const ctx = canvas.getContext('2d');

    let downloadHref = dataUrl;
    if (ctx) {
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(img, pad, pad);
      ctx.fillStyle = '#18181b';
      ctx.textAlign = 'center';
      ctx.font = 'bold 24px ui-sans-serif, system-ui, sans-serif';
      ctx.fillText(valveTag, canvas.width / 2, img.height + pad + 26);
      ctx.fillStyle = '#52525b';
      ctx.font = '16px ui-monospace, SFMono-Regular, Menlo, monospace';
      ctx.fillText(passportNumber, canvas.width / 2, img.height + pad + 50);
      downloadHref = canvas.toDataURL('image/png');
    }

    const link = document.createElement('a');
    link.href = downloadHref;
    link.download = `${valveTag.toLowerCase().replace(/[^a-z0-9-_]+/g, '-')}-qr.png`;
    document.body.append(link);
    link.click();
    link.remove();
  };

  return (
    <div className="rounded-2xl border border-zinc-200/80 dark:border-zinc-800 bg-white/80 dark:bg-zinc-900/80 backdrop-blur-sm p-4 flex sm:flex-col items-center justify-between sm:justify-center gap-3 shrink-0">
      <div className="bg-white p-2 rounded-xl border border-zinc-200/80 shadow-xs">
        {qrUrl ? (
          <img
            src={qrUrl}
            alt={`QR code for ${valveTag} (${passportNumber})`}
            className="w-28 h-28 object-contain block"
          />
        ) : (
          <div className="w-28 h-28 rounded-lg bg-zinc-100 animate-pulse" aria-hidden="true" />
        )}
      </div>

      <Button
        type="button"
        variant="outline"
        size="sm"
        onClick={() => void handleDownload()}
        disabled={!qrUrl}
        className="gap-1.5 text-xs"
      >
        <Download className="w-3.5 h-3.5" aria-hidden="true" />
        Download QR
      </Button>
    </div>
  );
}
