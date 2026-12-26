import React, { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Archive, RotateCcw, Trash2 } from 'lucide-react';
import { createBackup, deleteBackup, fetchBackups, fetchInstallerVersions, installServer, restoreBackup } from '../../api/daemonApi';
import type { BackupInfo, GameDriverSummary } from '../../types/daemon';
import { useCachedResource } from '../../hooks/useCachedResource';
import { Button } from '../ui/Button';
import { Dialog } from '../ui/Dialog';
import { Select } from '../ui/Select';
import { Skeleton } from '../ui/Skeleton';
import { useToast } from '../ui/toastContext';

const BYTES_PER_MEGABYTE = 1024 * 1024;
const PLACEHOLDER_ROWS = 2;

interface BackupsTabProps {
  instanceId: string;
  isRunning: boolean;
  game?: GameDriverSummary;
  currentVariant?: string;
  currentVersion?: string;
}

export const BackupsTab: React.FC<BackupsTabProps> = ({ instanceId, isRunning, game, currentVariant, currentVersion }) => {
  const { t } = useTranslation();
  const { toast } = useToast();
  const [isBusy, setIsBusy] = useState(false);
  const [confirmAction, setConfirmAction] = useState<
    | { kind: 'restore'; name: string }
    | { kind: 'version'; variantId: string; versionId: string }
    | null
  >(null);
  // Cached per server: returning to the tab shows the last list at once and refreshes it in the background.
  const backupsResource = useCachedResource<BackupInfo[]>(
    `backups:${instanceId}`,
    () => fetchBackups(instanceId).then((result) => result.backups)
  );
  const backups = backupsResource.data ?? [];
  const refresh = backupsResource.refresh;

  const variants = (game?.installer?.variants ?? []).filter((variant) => variant.automatic);
  const [variantId, setVariantId] = useState(currentVariant ?? '');
  const activeVariant = variants.find((variant) => variant.id === variantId) ?? variants[0];
  const gameId = game?.id ?? '';
  const activeVariantId = activeVariant?.id ?? '';
  const versionsResource = useCachedResource<string[]>(
    gameId && activeVariantId ? `versions:${gameId}:${activeVariantId}` : null,
    () => fetchInstallerVersions(gameId, activeVariantId)
  );
  const versions = versionsResource.data ?? [];
  const [pickedVersion, setPickedVersion] = useState('');
  const versionId = versions.includes(pickedVersion)
    ? pickedVersion
    : versions.includes(currentVersion ?? '')
      ? (currentVersion as string)
      : (versions[0] ?? '');

  const run = async (operation: () => Promise<unknown>, successKey: string) => {
    setIsBusy(true);
    try {
      await operation();
      await refresh();
      toast({ title: t(successKey), variant: 'success' });
    } catch (error) {
      toast({ title: error instanceof Error ? error.message : String(error), variant: 'error' });
    } finally {
      setIsBusy(false);
    }
  };

  const handleRestore = (name: string) => {
    setConfirmAction({ kind: 'restore', name });
  };

  return (
    <div className="space-y-4 p-6">
      <div className="flex items-start justify-between gap-4">
        <div>
          <h2 className="text-[15px] font-semibold text-ink">{t('backups.title')}</h2>
          <p className="text-[12px] text-soft">{t('backups.description')}</p>
        </div>
        <Button
          variant="primary"
          loading={isBusy}
          leadingIcon={<Archive className="h-3.5 w-3.5" />}
          onClick={() => void run(() => createBackup(instanceId), 'backups.created')}
        >
          {t('backups.create')}
        </Button>
      </div>

      {activeVariant && (versionsResource.isLoading || versions.length > 0) && (
        <div className="space-y-2 rounded-[8px] border border-hairline bg-surface-2 p-3.5">
          <h3 className="text-[13px] font-semibold text-ink">{t('backups.version_title')}</h3>
          <p className="text-[12px] text-soft">{t('backups.version_hint')}</p>
          <div className="flex flex-wrap items-center gap-2">
            <Select
              value={activeVariant.id}
              onValueChange={setVariantId}
              disabled={isBusy || isRunning}
              ariaLabel={t('backups.select_variant')}
              className="w-44"
              options={variants.map((variant) => ({ value: variant.id, label: variant.name }))}
            />
            {versionsResource.isLoading ? (
              <Skeleton className="h-8 w-36" />
            ) : (
              <Select
                value={versionId}
                onValueChange={setPickedVersion}
                disabled={isBusy || isRunning}
                ariaLabel={t('backups.select_version')}
                className="w-36"
                options={versions.map((version) => ({ value: version, label: version }))}
              />
            )}
            <Button
              variant="secondary"
              disabled={isBusy || isRunning || !versionId}
              onClick={() => setConfirmAction({ kind: 'version', variantId: activeVariant.id, versionId })}
            >
              {t('backups.version_update')}
            </Button>
          </div>
        </div>
      )}

      {isRunning && <p className="text-[12px] text-mute">{t('backups.stop_first')}</p>}
      {!backupsResource.isLoading && backups.length === 0 && <p className="text-[13px] text-mute">{t('backups.empty')}</p>}

      <ul className="space-y-2" aria-busy={backupsResource.isLoading || backupsResource.isRefreshing}>
        {backupsResource.isLoading &&
          Array.from({ length: PLACEHOLDER_ROWS }, (_, index) => <Skeleton key={index} className="h-[58px] w-full rounded-[8px]" />)}
        {backups.map((backup) => (
          <li
            key={backup.name}
            className="flex items-center justify-between gap-3 rounded-[8px] border border-hairline bg-surface-2 p-3.5"
          >
            <div className="min-w-0">
              <div className="truncate font-mono text-[12px] text-ink">{backup.name}</div>
              <div className="text-[11px] text-mute">
                {new Date(backup.createdAt).toLocaleString()} · {(backup.sizeBytes / BYTES_PER_MEGABYTE).toFixed(1)} MB
              </div>
            </div>
            <div className="flex shrink-0 items-center gap-2">
              <Button
                size="sm"
                variant="secondary"
                disabled={isBusy || isRunning}
                leadingIcon={<RotateCcw className="h-3.5 w-3.5" />}
                onClick={() => handleRestore(backup.name)}
              >
                {t('backups.restore')}
              </Button>
              <button
                type="button"
                aria-label={t('backups.delete')}
                title={t('backups.delete')}
                disabled={isBusy}
                className="cursor-pointer rounded-[4px] p-1 text-mute hover:bg-surface-3 hover:text-danger-fg"
                onClick={() => void run(() => deleteBackup(instanceId, backup.name), 'backups.deleted')}
              >
                <Trash2 className="h-3.5 w-3.5" />
              </button>
            </div>
          </li>
        ))}
      </ul>

      <Dialog
        open={confirmAction !== null}
        onOpenChange={(open) => !open && setConfirmAction(null)}
        size="sm"
        title={
          confirmAction?.kind === 'version'
            ? t('backups.version_confirm_title')
            : t('backups.restore_confirm_title')
        }
        description={
          confirmAction?.kind === 'version' ? t('backups.version_confirm') : t('backups.confirm_restore')
        }
        footer={
          <>
            <Button variant="secondary" onClick={() => setConfirmAction(null)}>
              {t('common.cancel')}
            </Button>
            <Button
              variant="primary"
              disabled={isBusy}
              onClick={() => {
                const action = confirmAction;
                setConfirmAction(null);
                if (!action) return;
                if (action.kind === 'restore') {
                  void run(() => restoreBackup(instanceId, action.name), 'backups.restored');
                } else {
                  void run(() => installServer(action.variantId, action.versionId, instanceId), 'backups.version_started');
                }
              }}
            >
              {confirmAction?.kind === 'version' ? t('backups.version_update') : t('backups.restore')}
            </Button>
          </>
        }
      />
    </div>
  );
};
