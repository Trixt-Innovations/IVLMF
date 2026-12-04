import {
  type ReactNode,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { createPortal } from 'react-dom';

export interface TooltipProps {
  /** Content rendered inside the floating tooltip panel. */
  content: ReactNode;
  /** Element(s) that trigger the tooltip on hover, focus, or click. */
  children: ReactNode;
  /** Preferred placement relative to the trigger (auto-flips if clipped). */
  side?: 'top' | 'bottom';
  /** Optional className on the wrapper around the trigger element. */
  className?: string;
  /** Optional className on the floating tooltip panel. */
  contentClassName?: string;
  /** Disable the tooltip without removing the trigger. */
  disabled?: boolean;
}

export function Tooltip({
  content,
  children,
  side = 'bottom',
  className = 'inline-flex',
  contentClassName = 'w-72',
  disabled = false,
}: TooltipProps) {
  const [open, setOpen] = useState(false);
  const [pinned, setPinned] = useState(false);
  const [coords, setCoords] = useState<{ top: number; left: number } | null>(null);

  const triggerRef = useRef<HTMLDivElement | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);
  const closeTimerRef = useRef<number | null>(null);
  const tooltipId = useId();

  const clearCloseTimer = () => {
    if (closeTimerRef.current !== null) {
      window.clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
  };

  const scheduleClose = () => {
    clearCloseTimer();
    closeTimerRef.current = window.setTimeout(() => {
      setOpen(false);
    }, 100);
  };

  const updatePosition = useCallback(() => {
    const triggerEl = triggerRef.current;
    const panelEl = panelRef.current;
    if (!triggerEl || !panelEl) return;

    const triggerRect = triggerEl.getBoundingClientRect();
    const panelRect = panelEl.getBoundingClientRect();
    const gap = 8;
    const margin = 12;

    const spaceBelow = window.innerHeight - triggerRect.bottom;
    const spaceAbove = triggerRect.top;

    let useTop = side === 'top';
    if (side === 'bottom' && spaceBelow < panelRect.height + gap + margin && spaceAbove > spaceBelow) {
      useTop = true;
    } else if (side === 'top' && spaceAbove < panelRect.height + gap + margin && spaceBelow > spaceAbove) {
      useTop = false;
    }

    const rawTop = useTop
      ? triggerRect.top - panelRect.height - gap
      : triggerRect.bottom + gap;
    const clampedTop = Math.max(
      margin,
      Math.min(rawTop, window.innerHeight - panelRect.height - margin),
    );

    const centeredLeft = triggerRect.left + triggerRect.width / 2 - panelRect.width / 2;
    const clampedLeft = Math.max(
      margin,
      Math.min(centeredLeft, window.innerWidth - panelRect.width - margin),
    );

    setCoords({ top: clampedTop, left: clampedLeft });
  }, [side]);

  useLayoutEffect(() => {
    if (!open || disabled) {
      setCoords(null);
      return;
    }
    updatePosition();
  }, [open, disabled, updatePosition, content]);

  useEffect(() => {
    if (!open || disabled) return;

    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as Node;
      if (
        triggerRef.current?.contains(target) ||
        panelRef.current?.contains(target)
      ) {
        return;
      }
      setOpen(false);
      setPinned(false);
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setOpen(false);
        setPinned(false);
      }
    };

    const onViewportChange = () => updatePosition();

    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    window.addEventListener('scroll', onViewportChange, true);
    window.addEventListener('resize', onViewportChange);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('scroll', onViewportChange, true);
      window.removeEventListener('resize', onViewportChange);
    };
  }, [open, disabled, updatePosition]);

  useEffect(() => () => clearCloseTimer(), []);

  if (disabled) {
    return <div className={className}>{children}</div>;
  }

  return (
    <>
      <div
        ref={triggerRef}
        tabIndex={0}
        aria-expanded={open}
        aria-describedby={open ? tooltipId : undefined}
        onMouseEnter={() => {
          clearCloseTimer();
          setOpen(true);
        }}
        onMouseLeave={() => {
          if (!pinned) scheduleClose();
        }}
        onFocus={() => {
          clearCloseTimer();
          setOpen(true);
        }}
        onBlur={(e) => {
          const next = e.relatedTarget as Node | null;
          if (
            next &&
            (triggerRef.current?.contains(next) || panelRef.current?.contains(next))
          ) {
            return;
          }
          if (!pinned) setOpen(false);
        }}
        onClick={() => {
          clearCloseTimer();
          setPinned((prev) => {
            const next = !prev;
            setOpen(next);
            return next;
          });
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            clearCloseTimer();
            setPinned((prev) => {
              const next = !prev;
              setOpen(next);
              return next;
            });
          }
        }}
        className={`outline-none focus-visible:ring-2 focus-visible:ring-[#DC3545]/50 rounded-2xl ${className}`}
      >
        {children}
      </div>

      {open &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            ref={panelRef}
            id={tooltipId}
            role="tooltip"
            onMouseEnter={clearCloseTimer}
            onMouseLeave={() => {
              if (!pinned) scheduleClose();
            }}
            style={
              coords
                ? { top: `${coords.top}px`, left: `${coords.left}px`, visibility: 'visible' }
                : { top: 0, left: 0, visibility: 'hidden' }
            }
            className={`fixed z-[9999] rounded-xl border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 p-3.5 shadow-2xl text-left ${contentClassName}`}
          >
            {content}
          </div>,
          document.body,
        )}
    </>
  );
}
