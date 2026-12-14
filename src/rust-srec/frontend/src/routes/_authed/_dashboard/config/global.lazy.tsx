import { createLazyFileRoute } from '@tanstack/react-router';
import { zodResolver } from '@hookform/resolvers/zod';
import { AnimatePresence, motion } from 'motion/react';
import { queryKeys } from '@/api/query-keys';
import { GlobalConfigFormSchema } from '@/api/schemas';
import { getGlobalConfig, updateGlobalConfig } from '@/server/functions';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Form } from '@/components/ui/form';
import { toast } from 'sonner';
import { z } from 'zod';
import { msg } from '@lingui/core/macro';
import { Trans } from '@lingui/react/macro';
import { useLingui } from '@lingui/react';
import {
  get,
  useForm,
  useFormState,
  type Control,
  type FieldErrors,
} from 'react-hook-form';
import {
  useMemo,
  useCallback,
  useEffect,
  useState,
  type ComponentType,
  type ReactNode,
} from 'react';
import {
  FolderOutput,
  Globe,
  Loader2,
  MessagesSquare,
  Network,
  RotateCcw,
  Save,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import {
  SETTINGS_DOCKED_TAB_TRIGGER_CLASS,
  SETTINGS_DOCKED_TABS_FOOTER_CLASS,
  SETTINGS_DOCKED_TABS_LIST_CLASS,
  SettingsCard,
} from '@/components/config/settings-card';
import {
  SettingsCardSkeleton,
  SettingsTabbedHeaderSkeleton,
} from '@/components/config/settings-card-skeleton';
import { FileConfigCard } from '@/components/config/global/file-config-card';
import { NetworkSystemCard } from '@/components/config/global/network-system-card';
import { GlobalDanmuStatisticsCard } from '@/components/config/global/danmu-statistics-card';
import {
  SentryConcurrencyCard,
  SentryPostProcessingCard,
  SentryRetentionCard,
} from '@/components/config/global/sentry-global-cards';
import { QueryError } from '@/components/shared/query-error';
import { UnsavedChangesGuard } from '@/components/shared/unsaved-changes-guard';
import { danmuStatisticsFormValue } from '@/components/config/shared/danmu-statistics-value';
import { usePrefersReducedMotion } from '@/hooks/use-prefers-reduced-motion';

export type GlobalSettingsTab = 'recording' | 'network' | 'danmu';

type GlobalConfig = z.infer<typeof GlobalConfigFormSchema>;
type GlobalConfigFormInput = z.input<typeof GlobalConfigFormSchema>;
type GlobalConfigFormValues = z.output<typeof GlobalConfigFormSchema>;

interface TabDefinition {
  id: GlobalSettingsTab;
  icon: ComponentType<{ className?: string }>;
  label: ReactNode;
  fieldPaths: readonly (keyof GlobalConfigFormInput)[];
}

const TAB_DEFS: readonly TabDefinition[] = [
  {
    id: 'recording',
    icon: FolderOutput,
    label: <Trans>Recording &amp; Storage</Trans>,
    fieldPaths: [
      'record_danmu',
      'auto_thumbnail',
      'output_folder',
      'output_filename_template',
      'output_file_format',
      'session_complete_pipeline',
      'max_concurrent_downloads',
      'output_retention_days',
      'output_retention_delete_files',
    ],
  },
  {
    id: 'network',
    icon: Network,
    label: <Trans>Detection &amp; Network</Trans>,
    fieldPaths: [
      'streamer_check_delay_ms',
      'poll_windows',
      'offline_check_delay_ms',
      'offline_check_count',
      'proxy_route',
      'stream_proxy_allow_private_targets',
      'public_url',
    ],
  },
  {
    id: 'danmu',
    icon: MessagesSquare,
    label: <Trans>Danmu</Trans>,
    fieldPaths: ['danmu_statistics'],
  },
];

function hasDirtyValue(val: unknown): boolean {
  if (val === true) return true;
  if (Array.isArray(val)) return val.some(hasDirtyValue);
  if (val && typeof val === 'object') {
    return Object.values(val).some(hasDirtyValue);
  }
  return false;
}

function tabHasError(
  tab: TabDefinition,
  errors: FieldErrors<GlobalConfigFormInput>,
): boolean {
  return tab.fieldPaths.some((path) => Boolean(get(errors, path)));
}

function TabLoadingSkeleton({ tab }: { tab: GlobalSettingsTab }) {
  switch (tab) {
    case 'recording':
      return (
        <div className="space-y-6">
          <SettingsCardSkeleton sections={[3, 3]} />
          <SettingsCardSkeleton sections={[2]} />
        </div>
      );
    case 'network':
      return <SettingsCardSkeleton sections={[3, 2, 1]} />;
    case 'danmu':
      return <SettingsCardSkeleton sections={[2, 2]} />;
  }
}

export const Route = createLazyFileRoute('/_authed/_dashboard/config/global')({
  component: GlobalConfigPage,
});

function GlobalConfigPage() {
  const { tab } = Route.useSearch();
  const {
    data: config,
    isLoading,
    error,
    refetch,
  } = useQuery({
    queryKey: queryKeys.config.global(),
    queryFn: () => getGlobalConfig(),
  });

  const resolvedInitialTab: GlobalSettingsTab =
    tab && ['recording', 'network', 'danmu'].includes(tab)
      ? (tab as GlobalSettingsTab)
      : 'recording';

  if (error && !config) {
    return (
      <SettingsCard
        title={<Trans>Global Settings</Trans>}
        description={
          <Trans>
            Default settings applied to every channel unless overridden.
          </Trans>
        }
        icon={Globe}
        tone="hero"
      >
        <QueryError
          title={<Trans>Failed to load global settings</Trans>}
          error={error}
          onRetry={() => void refetch()}
        />
      </SettingsCard>
    );
  }

  if (isLoading || !config) {
    return (
      <div className="@container space-y-6 pb-20">
        <SettingsTabbedHeaderSkeleton tabCount={TAB_DEFS.length} />
        <TabLoadingSkeleton tab={resolvedInitialTab} />
      </div>
    );
  }

  return (
    <GlobalConfigForm config={config} initialTab={resolvedInitialTab} />
  );
}

function toFormValues(config: GlobalConfig) {
  return {
    ...config,
    danmu_statistics: danmuStatisticsFormValue(config.danmu_statistics),
    public_url: config.public_url ?? '',
    pipeline: config.pipeline ?? null,
    session_complete_pipeline: config.session_complete_pipeline ?? null,
    paired_segment_pipeline: config.paired_segment_pipeline ?? null,
  };
}

function GlobalTabTrigger({
  tab,
  control,
}: {
  tab: TabDefinition;
  control: Control<GlobalConfigFormInput>;
}) {
  const { errors, dirtyFields } = useFormState({ control });
  const hasError = tabHasError(tab, errors);
  const isTabDirty =
    !hasError &&
    tab.fieldPaths.some((path) => hasDirtyValue(get(dirtyFields, path)));
  const Icon = tab.icon;

  return (
    <TabsTrigger
      value={tab.id}
      aria-invalid={hasError || undefined}
      className={SETTINGS_DOCKED_TAB_TRIGGER_CLASS}
    >
      <Icon className="h-3.5 w-3.5 sm:h-4 sm:w-4 shrink-0" aria-hidden="true" />
      <span>{tab.label}</span>
      {hasError ? (
        <span
          className="size-1.5 rounded-full bg-destructive shrink-0"
          aria-hidden="true"
        />
      ) : isTabDirty ? (
        <span
          className="size-1.5 rounded-full bg-primary shrink-0"
          aria-hidden="true"
        />
      ) : null}
    </TabsTrigger>
  );
}

export function GlobalConfigForm({
  config,
  initialTab,
}: {
  config: GlobalConfig;
  initialTab?: GlobalSettingsTab;
}) {
  const queryClient = useQueryClient();
  const { i18n } = useLingui();
  const prefersReducedMotion = usePrefersReducedMotion();

  const [activeTab, setActiveTab] = useState<GlobalSettingsTab>(
    () => initialTab ?? 'recording',
  );

  useEffect(() => {
    if (initialTab) setActiveTab(initialTab);
  }, [initialTab]);

  const defaultValues = useMemo(() => toFormValues(config), [config]);

  const form = useForm<GlobalConfigFormInput, unknown, GlobalConfigFormValues>({
    resolver: zodResolver(GlobalConfigFormSchema),
    defaultValues,
    values: defaultValues,
    reValidateMode: 'onBlur',
  });

  const updateMutation = useMutation({
    mutationFn: (data: GlobalConfigFormValues) => updateGlobalConfig({ data }),
    onSuccess: (saved) => {
      toast.success(i18n._(msg`Settings updated successfully`));
      queryClient.setQueryData(queryKeys.config.global(), saved);
      form.reset(toFormValues(saved));
    },
    onError: (error) => {
      toast.error(error.message || i18n._(msg`Failed to update settings`));
    },
  });

  const { isDirty } = useFormState({ control: form.control });
  const isPending = updateMutation.isPending;

  const onSubmit = useCallback(
    (data: GlobalConfigFormValues) => {
      updateMutation.mutate(data);
    },
    [updateMutation],
  );

  const onInvalid = useCallback(
    (errors: FieldErrors<GlobalConfigFormInput>) => {
      const activeDef = TAB_DEFS.find((tab) => tab.id === activeTab);
      if (activeDef && tabHasError(activeDef, errors)) return;

      const firstInvalidTab = TAB_DEFS.find((tab) => tabHasError(tab, errors));
      if (firstInvalidTab) {
        setActiveTab(firstInvalidTab.id);
      }
    },
    [activeTab],
  );

  const handleDiscard = useCallback(() => {
    form.reset(defaultValues);
  }, [form, defaultValues]);

  const barVisible = isDirty || isPending;

  return (
    <Form {...form}>
      <UnsavedChangesGuard when={isDirty && !isPending} />
      <form
        id="global-config-form"
        onSubmit={form.handleSubmit(onSubmit, onInvalid)}
        className="@container pb-24"
      >
        <Tabs
          value={activeTab}
          onValueChange={(value) => setActiveTab(value as GlobalSettingsTab)}
          className="gap-6"
        >
          <SettingsCard
            title={<Trans>Global Settings</Trans>}
            description={
              <Trans>
                Default settings applied to every channel unless overridden.
              </Trans>
            }
            icon={Globe}
            tone="hero"
            footer={
              <div className={SETTINGS_DOCKED_TABS_FOOTER_CLASS}>
                <TabsList className={SETTINGS_DOCKED_TABS_LIST_CLASS}>
                  {TAB_DEFS.map((tab) => (
                    <GlobalTabTrigger
                      key={tab.id}
                      tab={tab}
                      control={form.control}
                    />
                  ))}
                </TabsList>
              </div>
            }
          />

          <TabsContent
            value="recording"
            className="mt-0 space-y-6 focus-visible:outline-none"
          >
            <FileConfigCard />
            <SentryPostProcessingCard />
            <SentryConcurrencyCard />
            <SentryRetentionCard />
          </TabsContent>

          <TabsContent
            value="network"
            className="mt-0 space-y-6 focus-visible:outline-none"
          >
            <NetworkSystemCard />
          </TabsContent>

          <TabsContent
            value="danmu"
            className="mt-0 space-y-6 focus-visible:outline-none"
          >
            <GlobalDanmuStatisticsCard />
          </TabsContent>
        </Tabs>

        <AnimatePresence>
          {barVisible && (
            <motion.div
              initial={
                prefersReducedMotion ? { opacity: 0 } : { opacity: 0, y: 16 }
              }
              animate={{ opacity: 1, y: 0 }}
              exit={
                prefersReducedMotion ? { opacity: 0 } : { opacity: 0, y: 16 }
              }
              transition={{ duration: 0.18 }}
              className="sticky bottom-4 z-40 mt-6"
            >
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-primary/25 bg-card/95 px-4 py-3 shadow-lg backdrop-blur-md">
                <div className="flex items-center gap-2 text-xs text-muted-foreground">
                  <span
                    className="size-2 shrink-0 rounded-full bg-primary"
                    aria-hidden="true"
                  />
                  <Trans>You have unsaved changes.</Trans>
                </div>

                <div className="ml-auto flex items-center gap-2">
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="h-9 gap-1.5 text-xs"
                    disabled={isPending}
                    onClick={handleDiscard}
                  >
                    <RotateCcw className="size-3.5" aria-hidden="true" />
                    <Trans context="form action">Discard</Trans>
                  </Button>

                  <Button
                    type="submit"
                    size="sm"
                    className="h-9 gap-2 px-4 text-xs font-semibold"
                    disabled={isPending}
                  >
                    {isPending ? (
                      <Loader2
                        className="size-3.5 animate-spin"
                        aria-hidden="true"
                      />
                    ) : (
                      <Save className="size-3.5" aria-hidden="true" />
                    )}
                    {isPending ? (
                      <Trans>Saving...</Trans>
                    ) : (
                      <Trans>Save Changes</Trans>
                    )}
                  </Button>
                </div>
              </div>
            </motion.div>
          )}
        </AnimatePresence>
      </form>
    </Form>
  );
}
