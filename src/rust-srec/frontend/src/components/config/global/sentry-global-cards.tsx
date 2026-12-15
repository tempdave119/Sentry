import { memo, useId } from 'react';
import { useFormContext, useWatch } from 'react-hook-form';
import { Trans } from '@lingui/react/macro';
import { Cpu, History, Layers } from 'lucide-react';
import type { DagPipelineDefinition } from '@/api/schemas';
import { SettingsCard } from '../settings-card';
import { OutputRetentionFields } from './output-retention-fields';
import { Input } from '@/components/ui/input';
import {
  FormControl,
  FormField,
  FormItem,
  FormMessage,
} from '@/components/ui/form';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { SETTING_ROW_CLASS } from '@/components/ui/switch-card';
import {
  CONFIG_INPUT,
  ConfigFieldLabel,
  FieldInfo,
} from '@/components/config/shared/config-field';

const DEFAULT_REMUX_PIPELINE_NAME = 'remux-mp4';

function remuxConfigOf(
  pipeline: DagPipelineDefinition | null | undefined,
): Record<string, unknown> | null {
  const step = pipeline?.steps?.find(
    (entry) =>
      entry.step.type === 'inline' && entry.step.processor === 'remux',
  );
  if (!step || step.step.type !== 'inline') return null;
  const config = step.step.config;
  return config && typeof config === 'object' && !Array.isArray(config)
    ? (config as Record<string, unknown>)
    : {};
}

function autoMp4Enabled(pipeline: DagPipelineDefinition | null | undefined) {
  const config = remuxConfigOf(pipeline);
  return (
    config !== null &&
    typeof config.format === 'string' &&
    config.format.toLowerCase() === 'mp4'
  );
}

function keepSourceFlvEnabled(
  pipeline: DagPipelineDefinition | null | undefined,
) {
  const config = remuxConfigOf(pipeline);
  return config === null || config.remove_input_on_success !== true;
}

function defaultRemuxPipeline(removeInput: boolean): DagPipelineDefinition {
  return {
    name: DEFAULT_REMUX_PIPELINE_NAME,
    steps: [
      {
        id: 'remux',
        step: {
          type: 'inline',
          processor: 'remux',
          config: {
            format: 'mp4',
            remove_input_on_success: removeInput,
          },
        },
        depends_on: [],
      },
    ],
  };
}

/** Sentry-native post-processing switches replacing the generic DAG editor. */
export const SentryPostProcessingCard = memo(() => {
  const form = useFormContext();
  const pipeline = useWatch({
    control: form.control,
    name: 'session_complete_pipeline',
  }) as DagPipelineDefinition | null | undefined;
  const autoMp4 = autoMp4Enabled(pipeline);
  const keepSource = keepSourceFlvEnabled(pipeline);
  const autoId = useId();
  const sourceId = useId();

  const setPipeline = (next: DagPipelineDefinition | null) => {
    form.setValue('session_complete_pipeline', next as never, {
      shouldDirty: true,
      shouldValidate: true,
    });
  };

  const toggleAutoMp4 = (enabled: boolean) => {
    if (!enabled) {
      setPipeline(null);
      return;
    }
    setPipeline(defaultRemuxPipeline(!keepSource));
  };

  const toggleKeepSource = (keep: boolean) => {
    if (!pipeline) return;
    const next: DagPipelineDefinition = {
      ...pipeline,
      steps: pipeline.steps.map((entry) => {
        if (
          entry.step.type !== 'inline' ||
          entry.step.processor !== 'remux'
        ) {
          return entry;
        }
        const rawConfig = entry.step.config;
        const config =
          rawConfig && typeof rawConfig === 'object' && !Array.isArray(rawConfig)
            ? (rawConfig as Record<string, unknown>)
            : {};
        return {
          ...entry,
          step: {
            ...entry.step,
            config: {
              ...config,
              format: 'mp4',
              remove_input_on_success: !keep,
            },
          },
        };
      }),
    };
    setPipeline(next);
  };

  return (
    <SettingsCard
      title={<Trans>Post-processing</Trans>}
      description={
        <Trans>
          Automatic MP4 conversion after a recording session ends.
        </Trans>
      }
      icon={Layers}
      iconColor="text-orange-500"
      iconBgColor="bg-orange-500/10"
    >
      <div className="space-y-3">
        <div className={SETTING_ROW_CLASS}>
          <div className="space-y-0.5">
            <Label htmlFor={autoId}>
              <Trans>Automatically convert to MP4</Trans>
            </Label>
            <p className="text-xs text-muted-foreground">
              <Trans>
                Remux the recorded FLV to MP4 when the live session ends.
              </Trans>
            </p>
          </div>
          <Switch
            id={autoId}
            checked={autoMp4}
            onCheckedChange={toggleAutoMp4}
          />
        </div>
        <div className={SETTING_ROW_CLASS}>
          <div className="space-y-0.5">
            <Label htmlFor={sourceId} className={!autoMp4 ? 'text-muted-foreground' : ''}>
              <Trans>Keep source FLV</Trans>
            </Label>
            <p className="text-xs text-muted-foreground">
              <Trans>
                Keep the original FLV alongside the MP4. Turn off to delete the
                source after remuxing.
              </Trans>
            </p>
          </div>
          <Switch
            id={sourceId}
            checked={autoMp4 && keepSource}
            disabled={!autoMp4}
            onCheckedChange={toggleKeepSource}
          />
        </div>
      </div>
    </SettingsCard>
  );
});
SentryPostProcessingCard.displayName = 'SentryPostProcessingCard';

/** Concurrency limit Sentry exposes (max simultaneous recordings). */
export const SentryConcurrencyCard = memo(() => (
  <SettingsCard
    title={<Trans>Recording concurrency</Trans>}
    description={<Trans>How many streamers may record at the same time.</Trans>}
    icon={Cpu}
    iconColor="text-green-500"
    iconBgColor="bg-green-500/10"
  >
    <FormField
      name="max_concurrent_downloads"
      render={({ field }) => (
        <FormItem className="max-w-xs space-y-2">
          <ConfigFieldLabel>
            <Trans>Max Downloads</Trans>
            <FieldInfo
              icon={<Cpu className="h-4 w-4" />}
              title={<Trans>Max Downloads</Trans>}
            >
              <Trans>
                How many streamers may record at the same time. Recordings past
                this limit wait in the queue until a slot frees up.
              </Trans>
            </FieldInfo>
          </ConfigFieldLabel>
          <FormControl>
            <Input
              className={CONFIG_INPUT}
              type="number"
              min={1}
              {...field}
              onChange={(event) => field.onChange(Number(event.target.value))}
            />
          </FormControl>
          <FormMessage />
        </FormItem>
      )}
    />
  </SettingsCard>
));
SentryConcurrencyCard.displayName = 'SentryConcurrencyCard';

/** Output retention settings for Sentry-managed media files. */
export const SentryRetentionCard = memo(() => (
  <SettingsCard
    title={<Trans>Storage retention</Trans>}
    description={<Trans>Output cleanup by retention days.</Trans>}
    icon={History}
    iconColor="text-indigo-500"
    iconBgColor="bg-indigo-500/10"
  >
    <div className="grid grid-cols-1 @md:grid-cols-2 gap-5">
      <OutputRetentionFields />
    </div>
  </SettingsCard>
));
SentryRetentionCard.displayName = 'SentryRetentionCard';
