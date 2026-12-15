import type { ReactNode } from 'react';
import { Trans } from '@lingui/react/macro';

import { LanguageSwitcher } from '@/components/language-switcher';
import { ModeToggle } from '@/components/sidebar/mode-toggle';
import { cn } from '@/lib/utils';

export interface AuthShellProps {
  title: ReactNode;
  description?: ReactNode;
  /** Optional status pill shown above the heading inside the card. */
  badge?: ReactNode;
  /** Optional control anchored at the top-left of the utility bar. */
  topLeft?: ReactNode;
  /** Optional companion surface rendered directly below the main auth card. */
  afterCard?: ReactNode;
  children: ReactNode;
}

export function AuthShell({
  title,
  description,
  badge,
  topLeft,
  afterCard,
  children,
}: AuthShellProps) {
  return (
    <div className="flex min-h-dvh w-full flex-col bg-background text-foreground">
      <header
        className={cn(
          'flex h-16 w-full shrink-0 items-center px-4 sm:px-6',
          topLeft ? 'justify-between' : 'justify-end',
        )}
      >
        {topLeft}
        <div className="flex items-center gap-2">
          <LanguageSwitcher />
          <ModeToggle showSettingsLink={false} />
        </div>
      </header>

      <main className="flex flex-1 flex-col items-center justify-center px-4 pt-2 pb-10 sm:px-6">
        <div className="w-full max-w-[400px] space-y-4">
          <div className="rounded-2xl border bg-card p-6 shadow-sm sm:p-8">
            <div className="mb-6 flex flex-col items-center text-center">
              <div className="mb-5 inline-flex items-center gap-2.5">
                <div className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-primary">
                  <div
                    aria-hidden="true"
                    className="size-5 bg-primary-foreground [mask-image:url(/sentry-white.svg)] [mask-size:contain] [mask-repeat:no-repeat] [mask-position:center]"
                  />
                </div>
                <span className="text-lg font-semibold tracking-tight text-foreground">
                  Sentry
                </span>
              </div>

              {badge && <div className="mb-3">{badge}</div>}

              <h1 className="text-xl font-semibold tracking-tight text-foreground sm:text-[1.375rem]">
                {title}
              </h1>
              {description && (
                <p className="mt-1.5 text-sm text-muted-foreground text-balance">
                  {description}
                </p>
              )}
            </div>

            {children}
          </div>

          {afterCard}
        </div>
      </main>

      <footer className="px-4 pb-6 text-center">
        <p className="text-xs text-muted-foreground/80">
          <Trans>Sentry · Douyin live recording and danmu</Trans>
        </p>
      </footer>
    </div>
  );
}
