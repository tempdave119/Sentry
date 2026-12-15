import type { UseFormReturn } from 'react-hook-form';
import {
  FormControl,
  FormDescription,
  FormField,
  FormItem,
  FormLabel,
} from '@/components/ui/form';
import { Switch } from '@/components/ui/switch';
import { Trans } from '@lingui/react/macro';
import { Clapperboard } from 'lucide-react';
import type { StreamerFormValues } from '@/api/schemas';
import {
  CONFIG_DESCRIPTION,
  ConfigSectionHeading,
} from '@/components/config/shared/config-field';

interface StreamerRecordingFieldsProps {
  form: UseFormReturn<StreamerFormValues>;
}

/** How a streamer is recorded: whether monitoring is on. */
export function StreamerRecordingFields({
  form,
}: StreamerRecordingFieldsProps) {
  return (
    <section className="space-y-4">
      <ConfigSectionHeading icon={Clapperboard}>
        <Trans>Recording</Trans>
      </ConfigSectionHeading>

      <FormField
        control={form.control}
        name="enabled"
        render={({ field }) => (
          <FormItem className="flex flex-row items-center justify-between gap-4 rounded-xl border border-border/50 bg-background/50 px-4 py-3 shadow-sm">
            <div className="space-y-1">
              <FormLabel className="cursor-pointer text-xs font-bold uppercase tracking-wider text-muted-foreground">
                <Trans>Enable monitoring</Trans>
              </FormLabel>
              <FormDescription className={CONFIG_DESCRIPTION}>
                <Trans>Check this streamer and record when it goes live.</Trans>
              </FormDescription>
            </div>
            <FormControl>
              <Switch checked={field.value} onCheckedChange={field.onChange} />
            </FormControl>
          </FormItem>
        )}
      />
    </section>
  );
}
