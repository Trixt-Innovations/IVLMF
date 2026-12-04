import { X } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { createPassportOnJetson } from '@/lib/api';
import type { PassportDetailResponse } from '@/lib/types';

interface CreatePassportDialogProps {
  open: boolean;
  onClose: () => void;
  onCreated: (detail: PassportDetailResponse) => void;
}

export function CreatePassportDialog({ open, onClose, onCreated }: CreatePassportDialogProps) {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const titleId = useId();
  const baseId = useId();

  const [secondaryRef, setSecondaryRef] = useState('');
  const [setPressure, setSetPressure] = useState('');
  const [manufacturer, setManufacturer] = useState('');
  const [typeStyle, setTypeStyle] = useState('');
  const [inletSize, setInletSize] = useState('');
  const [outletSize, setOutletSize] = useState('');
  const [orifice, setOrifice] = useState('');
  const [serialNumber, setSerialNumber] = useState('');
  const [location, setLocation] = useState('');
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;

    if (open && !dialog.open) {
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

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    try {
      const parsedPressure = setPressure.trim() ? Number(setPressure) : null;
      const created = await createPassportOnJetson({
        secondary_reference: secondaryRef.trim() || null,
        set_pressure: parsedPressure,
        manufacturer: manufacturer.trim() || null,
        model_number: typeStyle.trim() || null,
        inlet_size: inletSize.trim() || null,
        outlet_size: outletSize.trim() || null,
        orifice_designation: orifice.trim().toUpperCase() || null,
        serial_number: serialNumber.trim() || null,
        installation_location: location.trim() || null,
      });
      toast.success(`Created ${created.valve.valve_tag} (${created.passport.passport_number})`);
      setSecondaryRef('');
      setSetPressure('');
      setManufacturer('');
      setTypeStyle('');
      setInletSize('');
      setOutletSize('');
      setOrifice('');
      setSerialNumber('');
      setLocation('');
      onCreated(created);
      onClose();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to create passport');
    } finally {
      setSubmitting(false);
    }
  };

  const inputClass =
    'w-full rounded-xl border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-950 px-3.5 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-[#DC3545]/50';

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby={titleId}
      onClose={() => {
        if (dialogRef.current) dialogRef.current.returnValue = '';
        onClose();
      }}
      {...({ closedby: 'any' } as Record<string, string>)}
      className="m-auto w-[min(92vw,34rem)] rounded-2xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 text-zinc-900 dark:text-zinc-100 p-0 shadow-2xl"
    >
      <form
        onSubmit={(e) => void handleSubmit(e)}
        method="POST"
        action="/api/passports"
        className="p-6 space-y-5"
      >
        <div className="flex items-center justify-between">
          <h1 id={titleId} className="text-base font-semibold">
            New Digital Passport
          </h1>
          <button
            type="button"
            aria-label="Close dialog"
            onClick={onClose}
            className="rounded-lg p-1.5 text-zinc-500 hover:bg-zinc-100 dark:hover:bg-zinc-800 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-sm">
          <div className="space-y-1.5">
            <label
              htmlFor={`${baseId}-secref`}
              className="block text-xs font-medium text-zinc-600 dark:text-zinc-400"
            >
              Secondary Ref (RV-XXXX)
            </label>
            <input
              id={`${baseId}-secref`}
              name="secondary_reference"
              type="text"
              autoFocus
              autoCorrect="off"
              autoCapitalize="characters"
              spellCheck={false}
              value={secondaryRef}
              onChange={(e) => setSecondaryRef(e.target.value)}
              placeholder="RV-2048"
              className={inputClass}
            />
          </div>

          <div className="space-y-1.5">
            <label
              htmlFor={`${baseId}-setp`}
              className="block text-xs font-medium text-zinc-600 dark:text-zinc-400"
            >
              Set Pressure (bar) <span aria-hidden="true">*</span>
            </label>
            <input
              id={`${baseId}-setp`}
              name="set_pressure"
              type="number"
              step="any"
              min="0.01"
              required
              value={setPressure}
              onChange={(e) => setSetPressure(e.target.value)}
              placeholder="35.0"
              className={inputClass}
            />
          </div>

          <div className="space-y-1.5">
            <label
              htmlFor={`${baseId}-make`}
              className="block text-xs font-medium text-zinc-600 dark:text-zinc-400"
            >
              Manufacturer
            </label>
            <input
              id={`${baseId}-make`}
              name="manufacturer"
              type="text"
              value={manufacturer}
              onChange={(e) => setManufacturer(e.target.value)}
              placeholder="Anderson Greenwood"
              className={inputClass}
            />
          </div>

          <div className="space-y-1.5">
            <label
              htmlFor={`${baseId}-type`}
              className="block text-xs font-medium text-zinc-600 dark:text-zinc-400"
            >
              Type / Style
            </label>
            <input
              id={`${baseId}-type`}
              name="model_number"
              type="text"
              value={typeStyle}
              onChange={(e) => setTypeStyle(e.target.value)}
              placeholder="JOS-E-54-S-N2-J"
              className={inputClass}
            />
          </div>

          <div className="grid grid-cols-3 gap-2.5 sm:col-span-2">
            <div className="space-y-1.5">
              <label
                htmlFor={`${baseId}-inlet`}
                className="block text-xs font-medium text-zinc-600 dark:text-zinc-400"
              >
                Inlet Size (in)
              </label>
              <input
                id={`${baseId}-inlet`}
                name="inlet_size"
                type="text"
                autoCorrect="off"
                spellCheck={false}
                value={inletSize}
                onChange={(e) => setInletSize(e.target.value)}
                placeholder="2"
                className={inputClass}
              />
            </div>

            <div className="space-y-1.5">
              <label
                htmlFor={`${baseId}-outlet`}
                className="block text-xs font-medium text-zinc-600 dark:text-zinc-400"
              >
                Outlet Size (in)
              </label>
              <input
                id={`${baseId}-outlet`}
                name="outlet_size"
                type="text"
                autoCorrect="off"
                spellCheck={false}
                value={outletSize}
                onChange={(e) => setOutletSize(e.target.value)}
                placeholder="3"
                className={inputClass}
              />
            </div>

            <div className="space-y-1.5">
              <label
                htmlFor={`${baseId}-orifice`}
                className="block text-xs font-medium text-zinc-600 dark:text-zinc-400"
              >
                Orifice
              </label>
              <input
                id={`${baseId}-orifice`}
                name="orifice_designation"
                type="text"
                autoCorrect="off"
                autoCapitalize="characters"
                spellCheck={false}
                value={orifice}
                onChange={(e) => setOrifice(e.target.value)}
                placeholder="J"
                className={inputClass}
              />
            </div>
          </div>

          <div className="space-y-1.5">
            <label
              htmlFor={`${baseId}-sn`}
              className="block text-xs font-medium text-zinc-600 dark:text-zinc-400"
            >
              Serial Number
            </label>
            <input
              id={`${baseId}-sn`}
              name="serial_number"
              type="text"
              autoCorrect="off"
              autoCapitalize="characters"
              spellCheck={false}
              value={serialNumber}
              onChange={(e) => setSerialNumber(e.target.value)}
              className={inputClass}
            />
          </div>

          <div className="space-y-1.5">
            <label
              htmlFor={`${baseId}-loc`}
              className="block text-xs font-medium text-zinc-600 dark:text-zinc-400"
            >
              Tag Location
            </label>
            <input
              id={`${baseId}-loc`}
              name="installation_location"
              type="text"
              value={location}
              onChange={(e) => setLocation(e.target.value)}
              className={inputClass}
            />
          </div>
        </div>

        <div className="flex justify-end gap-2 pt-2">
          <Button type="button" variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" disabled={submitting}>
            {submitting ? 'Creating...' : 'Create Passport'}
          </Button>
        </div>
      </form>
    </dialog>
  );
}
