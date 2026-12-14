import { useState } from 'react';
import { createLazyFileRoute, Link } from '@tanstack/react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { queryKeys } from '@/api/query-keys';
import { invalidateProxyQueries } from '@/api/proxies';
import {
  listChannels,
  deleteChannel,
  testChannel,
} from '@/server/functions/notifications';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { CardSkeleton } from '@/components/shared/card-skeleton';
import { DashboardHeader } from '@/components/shared/dashboard-header';
import { Bell, ListOrdered, Plus } from 'lucide-react';
import { Trans } from '@lingui/react/macro';
import { useLingui } from '@lingui/react';
import { msg } from '@lingui/core/macro';
import { toast } from 'sonner';
import { ChannelCard } from '@/components/notifications/channel-card';
import { ChannelForm } from '@/components/notifications/channel-form';
import { SubscriptionManager } from '@/components/notifications/subscription-manager';
import { NotificationChannel } from '@/api/schemas';
import { AnimatePresence, motion } from 'motion/react';
import { Badge } from '@/components/ui/badge';
import { cn } from '@/lib/utils';
import { containerVariants, itemVariants } from '@/lib/animation';
import { useNotificationDot } from '@/hooks/use-notification-dot';
import { CARD_GRID } from '@/lib/grid';

export const Route = createLazyFileRoute('/_authed/_dashboard/notifications/')({
  component: NotificationsPage,
});

function NotificationsPage() {
  const queryClient = useQueryClient();
  const { i18n } = useLingui();
  const [isFormOpen, setIsFormOpen] = useState(false);
  const [editingChannel, setEditingChannel] =
    useState<NotificationChannel | null>(null);
  const [isSubsOpen, setIsSubsOpen] = useState(false);
  const [subsChannel, setSubsChannel] = useState<NotificationChannel | null>(
    null,
  );

  const { hasCriticalDot } = useNotificationDot();

  const { data: channels, isLoading } = useQuery({
    queryKey: queryKeys.notifications.channels(),
    queryFn: () => listChannels(),
  });

  const deleteMutation = useMutation({
    mutationFn: (id: string) => deleteChannel({ data: id }),
    onSuccess: () => {
      toast.success(i18n._(msg`Channel deleted`));
      void queryClient.invalidateQueries({
        queryKey: queryKeys.notifications.channels(),
      });
      void invalidateProxyQueries(queryClient);
    },
    onError: (err) => {
      toast.error(err.message || i18n._(msg`Failed to delete channel`));
    },
  });

  const testMutation = useMutation({
    mutationFn: (id: string) => testChannel({ data: id }),
    onSuccess: () => {
      toast.success(i18n._(msg`Test notification sent`));
    },
    onError: (err) => {
      toast.error(err.message || i18n._(msg`Failed to send test notification`));
    },
  });

  const handleEdit = (channel: NotificationChannel) => {
    setEditingChannel(channel);
    setIsFormOpen(true);
  };

  const handleDelete = (id: string) => {
    deleteMutation.mutate(id);
  };

  const handleTest = (id: string) => {
    testMutation.mutate(id);
  };

  const handleManageSubscriptions = (channel: NotificationChannel) => {
    setSubsChannel(channel);
    setIsSubsOpen(true);
  };

  const handleCreate = () => {
    setEditingChannel(null);
    setIsFormOpen(true);
  };

  return (
    <motion.div
      className="space-y-6"
      variants={containerVariants}
      initial="hidden"
      animate="visible"
    >
      <DashboardHeader
        variants={itemVariants}
        icon={Bell}
        title={<Trans>Notifications</Trans>}
        subtitle={<Trans>Manage where system notifications are sent</Trans>}
        actions={
          <>
            <Badge variant="secondary" className="h-9 px-3 text-sm">
              {channels?.length || 0} <Trans>channels</Trans>
            </Badge>
            <Button variant="outline" asChild className="relative">
              <Link to="/notifications/events">
                <ListOrdered className="mr-2 h-4 w-4" />
                <Trans>Events</Trans>
                {hasCriticalDot && (
                  <div className="absolute -top-1 -right-1 flex items-center justify-center">
                    <motion.div
                      animate={{
                        scale: [1, 1.8, 1],
                        opacity: [0.5, 0, 0.5],
                      }}
                      transition={{
                        duration: 2,
                        repeat: Infinity,
                        ease: 'easeInOut',
                      }}
                      className="absolute h-3 w-3 rounded-full bg-red-500/60 blur-[1px]"
                    />
                    <div className="relative h-2 w-2 rounded-full bg-red-500 ring-2 ring-background shadow-[0_0_10px_rgba(239,68,68,0.6)]" />
                  </div>
                )}
              </Link>
            </Button>
            <Button onClick={handleCreate}>
              <Plus className="mr-2 h-4 w-4" />
              <Trans>Add Channel</Trans>
            </Button>
          </>
        }
      />

      <div className="pb-20 w-full">
        <AnimatePresence mode="wait">
          {isLoading ? (
            <motion.div
              key="loading"
              initial={false}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0, transition: { duration: 0.1 } }}
              className={cn(CARD_GRID, 'gap-6')}
            >
              {[1, 2, 3, 4].map((i) => (
                <CardSkeleton key={i}>
                  <div className="flex justify-between items-start">
                    <Skeleton className="h-10 w-10 rounded-full" />
                    <Skeleton className="h-6 w-8" />
                  </div>
                  <div className="space-y-2 pt-2">
                    <Skeleton className="h-6 w-3/4" />
                    <Skeleton className="h-4 w-1/2" />
                  </div>
                </CardSkeleton>
              ))}
            </motion.div>
          ) : (
            <motion.div
              key="list"
              variants={containerVariants}
              initial="hidden"
              animate="visible"
              exit="exit"
              className={cn(CARD_GRID, 'gap-6')}
            >
              {(channels || []).map((channel) => (
                <motion.div key={channel.id} variants={itemVariants}>
                  <ChannelCard
                    channel={channel}
                    onEdit={handleEdit}
                    onDelete={handleDelete}
                    onTest={handleTest}
                    onManageSubscriptions={handleManageSubscriptions}
                  />
                </motion.div>
              ))}
            </motion.div>
          )}
        </AnimatePresence>
      </div>

      <ChannelForm
        open={isFormOpen}
        onOpenChange={(open) => {
          setIsFormOpen(open);
          if (!open) setEditingChannel(null);
        }}
        channel={editingChannel}
      />

      <SubscriptionManager
        open={isSubsOpen}
        onOpenChange={(open) => {
          setIsSubsOpen(open);
          if (!open) setSubsChannel(null);
        }}
        channel={subsChannel}
      />
    </motion.div>
  );
}
