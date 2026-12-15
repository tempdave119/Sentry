import { createLazyFileRoute } from '@tanstack/react-router';
import { Trans } from '@lingui/react/macro';
import { Monitor, Moon, Palette, Sun } from 'lucide-react';
import { LanguageSettingsCard } from '@/components/config/appearance/language-settings-card';
import { SettingsCard } from '@/components/config/settings-card';
import { useTheme } from '@/components/providers/theme-provider';
import { cn } from '@/lib/utils';
import type { Mode } from '@/lib/theme-config';

export const Route = createLazyFileRoute('/_authed/_dashboard/config/theme')({
  component: ConfigTheme,
});

const MODE_OPTIONS: ReadonlyArray<{
  value: Mode;
  icon: React.ComponentType<{ className?: string }>;
  label: React.ReactNode;
}> = [
  { value: 'light', icon: Sun, label: <Trans>Light</Trans> },
  { value: 'dark', icon: Moon, label: <Trans>Dark</Trans> },
  { value: 'system', icon: Monitor, label: <Trans>System</Trans> },
];

function ConfigTheme() {
  const { mode, setMode } = useTheme();

  return (
    <div className="flex flex-col gap-6">
      <SettingsCard
        title={<Trans>Appearance</Trans>}
        description={<Trans>Choose how Sentry looks in this browser.</Trans>}
        icon={Palette}
        iconColor="text-primary"
      >
        <div
          className="flex flex-wrap gap-2"
          role="radiogroup"
          aria-label="Theme"
        >
          {MODE_OPTIONS.map(({ value, icon: Icon, label }) => (
            <button
              key={value}
              type="button"
              role="radio"
              aria-checked={mode === value}
              onClick={() => setMode(value)}
              className={cn(
                'inline-flex items-center gap-2 rounded-lg border px-3.5 py-2 text-sm font-medium transition-colors',
                mode === value
                  ? 'border-primary/50 bg-primary/10 text-primary'
                  : 'border-border/60 bg-background/50 text-muted-foreground hover:bg-muted/50 hover:text-foreground',
              )}
            >
              <Icon className="h-4 w-4" />
              {label}
            </button>
          ))}
        </div>
      </SettingsCard>
      <LanguageSettingsCard />
    </div>
  );
}
