import type { ButtonHTMLAttributes } from 'react';

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: 'default' | 'outline' | 'ghost';
  size?: 'default' | 'sm' | 'icon';
}

export function Button({
  variant = 'default',
  size = 'default',
  className = '',
  type = 'button',
  ...props
}: ButtonProps) {
  const base =
    'inline-flex items-center justify-center gap-1.5 rounded-lg text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#DC3545]/50 disabled:pointer-events-none disabled:opacity-50 cursor-pointer';

  const variants: Record<NonNullable<ButtonProps['variant']>, string> = {
    default: 'bg-[#DC3545] text-white hover:bg-[#c82333] shadow-xs',
    outline:
      'border border-zinc-200 dark:border-zinc-700 bg-white/80 dark:bg-zinc-900/80 text-zinc-800 dark:text-zinc-200 hover:bg-zinc-100 dark:hover:bg-zinc-800',
    ghost: 'hover:bg-zinc-100 dark:hover:bg-zinc-800/80 text-zinc-700 dark:text-zinc-300',
  };

  const sizes: Record<NonNullable<ButtonProps['size']>, string> = {
    default: 'h-9 px-3.5 py-2',
    sm: 'h-8 px-3 text-xs',
    icon: 'h-8 w-8 p-0',
  };

  return (
    <button
      type={type}
      className={`${base} ${variants[variant]} ${sizes[size]} ${className}`.trim()}
      {...props}
    />
  );
}
