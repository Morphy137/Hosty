import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Check, Download, RefreshCw, Search, ShieldCheck } from 'lucide-react';
import { fetchCatalog, installCatalogPack } from '../../api/daemonApi';
import type { CatalogPack, GameAvailability, GamePackInfo } from '../../types/daemon';
import { formatBytes } from '../../utils/format';
import { resolveLocalized } from '../../utils/localized';
import { Badge, type BadgeVariant } from '../ui/Badge';
import { Button } from '../ui/Button';
import { Input } from '../ui/Input';
import { Select } from '../ui/Select';
import { Skeleton } from '../ui/Skeleton';
import { PackCard, PackLogo, type PackDetail } from './PackCard';

const PLACEHOLDER_ROWS = 3;
const ALL_CATEGORIES = '__all__';

const STATUS_VARIANT: Record<GameAvailability, BadgeVariant> = {
  available: 'success',
  beta: 'warning',
  coming_soon: 'neutral'
};

const getStatusVariant = (status: string): BadgeVariant =>
  status in STATUS_VARIANT ? STATUS_VARIANT[status as GameAvailability] : 'neutral';

interface CatalogPacksProps {
  /** Called with the installed packs after an install or update, so the rest of the app refreshes. */
  onInstalled: (packs: GamePackInfo[]) => void;
  /** Bump to refetch the catalog (for example after installing or removing a pack elsewhere). */
  refreshKey: number;
}

/** Browse the signed game catalog and install or update packs from it. */
export const CatalogPacks: React.FC<CatalogPacksProps> = ({ onInstalled, refreshKey }) => {
  const { t, i18n } = useTranslation();
  const [packs, setPacks] = useState<CatalogPack[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [installingId, setInstallingId] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [categoryFilter, setCategoryFilter] = useState(ALL_CATEGORIES);
  const mountedRef = useRef(true);
  const loadRequestIdRef = useRef(0);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const load = useCallback(async () => {
    const requestId = ++loadRequestIdRef.current;
    setError(null);
    try {
      const result = await fetchCatalog();
      if (!mountedRef.current || requestId !== loadRequestIdRef.current) return;
      setPacks(result.packs);
    } catch (err) {
      if (!mountedRef.current || requestId !== loadRequestIdRef.current) return;
      setError(err instanceof Error ? err.message : String(err));
      setPacks((current) => current ?? []);
    }
  }, []);

  useEffect(() => {
    // Deferred so the effect itself never sets state synchronously.
    void Promise.resolve().then(load);
  }, [load, refreshKey]);

  const install = async (pack: CatalogPack) => {
    if (installingId !== null) return;
    setInstallingId(pack.id);
    setError(null);
    try {
      const result = await installCatalogPack(pack.id);
      if (!mountedRef.current) return;
      onInstalled(result.packs);
      await load();
    } catch (err) {
      if (!mountedRef.current) return;
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      if (mountedRef.current) setInstallingId(null);
    }
  };

  const categoryOptions = useMemo(() => {
    const unique = new Set<string>();
    for (const pack of packs ?? []) {
      if (pack.category) unique.add(pack.category);
    }
    return [
      { value: ALL_CATEGORIES, label: t('packs.filter_all_categories') },
      ...[...unique]
        .sort((a, b) => a.localeCompare(b))
        .map((category) => ({
          value: category,
          label: t(`packs.category.${category}`, { defaultValue: category })
        }))
    ];
  }, [packs, t]);

  const filteredPacks = useMemo(() => {
    if (!packs) return [];
    const normalizedQuery = query.trim().toLowerCase();
    return packs.filter((pack) => {
      if (categoryFilter !== ALL_CATEGORIES && pack.category !== categoryFilter) return false;
      if (!normalizedQuery) return true;
      const description = resolveLocalized(pack.description ?? undefined, i18n.language) ?? '';
      return (
        pack.name.toLowerCase().includes(normalizedQuery) ||
        pack.id.toLowerCase().includes(normalizedQuery) ||
        description.toLowerCase().includes(normalizedQuery)
      );
    });
  }, [packs, query, categoryFilter, i18n.language]);

  if (packs === null) {
    return (
      <div className="space-y-2" aria-busy="true">
        {Array.from({ length: PLACEHOLDER_ROWS }, (_, index) => (
          <Skeleton key={index} className="h-[68px] rounded-[10px]" />
        ))}
      </div>
    );
  }

  return (
    <div className="space-y-3">
      <p className="flex items-start gap-2 text-[12px] text-soft">
        <ShieldCheck className="mt-0.5 h-3.5 w-3.5 shrink-0 text-success-fg" />
        <span>{t('packs.catalog_hint')}</span>
      </p>

      {packs.length > 0 && (
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative min-w-[180px] flex-1">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-mute" />
            <Input
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder={t('packs.search_placeholder')}
              aria-label={t('packs.search_placeholder')}
              className="pl-9"
            />
          </div>
          {categoryOptions.length > 1 && (
            <Select
              value={categoryFilter}
              onValueChange={setCategoryFilter}
              ariaLabel={t('packs.filter_category')}
              className="w-44 shrink-0"
              options={categoryOptions}
            />
          )}
        </div>
      )}

      {error && (
        <div className="flex items-center justify-between gap-3 rounded-[8px] border border-hairline bg-surface-2 p-3 text-[12px]">
          <span className="text-danger-fg">{error}</span>
          <Button size="sm" variant="secondary" leadingIcon={<RefreshCw className="h-3.5 w-3.5" />} onClick={() => void load()}>
            {t('packs.catalog_retry')}
          </Button>
        </div>
      )}
      {!error && packs.length === 0 && <p className="text-[13px] text-mute">{t('packs.catalog_empty')}</p>}
      {packs.length > 0 && filteredPacks.length === 0 && (
        <p className="text-[13px] text-mute">{t('packs.catalog_no_matches')}</p>
      )}

      <ul className="space-y-2">
        {filteredPacks.map((pack) => {
          const description = resolveLocalized(pack.description ?? undefined, i18n.language);
          const category = pack.category ? t(`packs.category.${pack.category}`, { defaultValue: pack.category }) : null;
          const size = formatBytes(pack.size);
          const isInstalled = pack.installedVersion !== null;
          const showStatusBadge = pack.status === 'beta' || pack.status === 'coming_soon' || (pack.status && pack.status !== 'available');
          const details: PackDetail[] = [
            { label: t('packs.detail_id'), value: <code className="font-mono">{pack.id}</code> },
            { label: t('packs.detail_version'), value: `v${pack.version}` },
            ...(isInstalled ? [{ label: t('packs.detail_installed'), value: `v${pack.installedVersion}` }] : []),
            ...(category ? [{ label: t('packs.detail_category'), value: category }] : []),
            { label: t('packs.detail_size'), value: size },
            ...(description ? [{ label: t('packs.detail_description'), value: description }] : [])
          ];

          return (
            <PackCard
              key={pack.id}
              logo={<PackLogo src={pack.logoUrl} />}
              name={pack.name}
              version={pack.version}
              author={pack.author}
              meta={[...(category ? [category] : []), size]}
              description={description}
              details={details}
              badges={
                <>
                  <Badge variant="success" title={t('packs.verified_hint')}>
                    <ShieldCheck className="h-3 w-3" aria-hidden="true" />
                    {t('packs.verified')}
                  </Badge>
                  {showStatusBadge && (
                    <Badge variant={getStatusVariant(pack.status)}>
                      {t(`wizard.game_status.${pack.status}`, { defaultValue: pack.status })}
                    </Badge>
                  )}
                  {pack.hasCode && <Badge variant="neutral">{t('packs.has_code')}</Badge>}
                </>
              }
              actions={
                isInstalled && !pack.updateAvailable ? (
                  <Badge variant="neutral">
                    <Check className="h-3 w-3" aria-hidden="true" />
                    {t('packs.up_to_date')}
                  </Badge>
                ) : (
                  <Button
                    size="sm"
                    variant="primary"
                    loading={installingId === pack.id}
                    disabled={installingId !== null}
                    leadingIcon={<Download className="h-3.5 w-3.5" />}
                    onClick={() => void install(pack)}
                  >
                    {pack.updateAvailable ? t('packs.update') : t('packs.install_catalog')}
                  </Button>
                )
              }
            />
          );
        })}
      </ul>
    </div>
  );
};
