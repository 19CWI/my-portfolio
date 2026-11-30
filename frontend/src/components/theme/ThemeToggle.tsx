import type { ReactNode } from 'react';
import type { ThemePreference } from '../../lib/theme';
import { cn } from '../../lib/cn';
import { useTheme } from './ThemeProvider';

const iconProps = {
  width: 16,
  height: 16,
  viewBox: '0 0 24 24',
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 2,
  strokeLinecap: 'round',
  strokeLinejoin: 'round',
  'aria-hidden': true,
} as const;

const OPTIONS: Array<{ value: ThemePreference; label: string; icon: ReactNode }> = [
  {
    value: 'light',
    label: 'Light theme',
    icon: (
      <svg {...iconProps}>
        <circle cx="12" cy="12" r="4" />
        <path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" />
      </svg>
    ),
  },
  {
    value: 'dark',
    label: 'Dark theme',
    icon: (
      <svg {...iconProps}>
        <path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z" />
      </svg>
    ),
  },
  {
    value: 'system',
    label: 'System theme',
    icon: (
      <svg {...iconProps}>
        <rect x="2" y="3" width="20" height="14" rx="2" />
        <path d="M8 21h8M12 17v4" />
      </svg>
    ),
  },
];

/** Segmented light / dark / system switch. The pressed button is the stored preference. */
export function ThemeToggle({ className }: { className?: string }) {
  const { preference, setPreference } = useTheme();

  return (
    <fieldset
      className={cn(
        'inline-flex min-w-0 rounded-lg border border-line bg-surface-muted/60 p-0.5',
        className,
      )}
    >
      <legend className="sr-only">Color theme</legend>
      {OPTIONS.map((option) => {
        const pressed = option.value === preference;
        return (
          <button
            key={option.value}
            type="button"
            aria-pressed={pressed}
            aria-label={option.label}
            title={option.label}
            onClick={() => setPreference(option.value)}
            className={cn(
              'grid size-8 place-items-center rounded-md transition-colors',
              pressed ? 'bg-surface-raised text-fg shadow-sm' : 'text-fg-muted hover:text-fg',
            )}
          >
            {option.icon}
          </button>
        );
      })}
    </fieldset>
  );
}
