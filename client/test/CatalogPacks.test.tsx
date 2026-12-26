// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import '../src/i18n';
import { CatalogPacks } from '../src/components/packs/CatalogPacks';
import type { CatalogPack } from '../src/types/daemon';

const fetchCatalogMock = vi.fn();
const installCatalogPackMock = vi.fn();

vi.mock('../src/api/daemonApi', async () => {
  const actual = await vi.importActual<typeof import('../src/api/daemonApi')>('../src/api/daemonApi');
  return {
    ...actual,
    fetchCatalog: () => fetchCatalogMock(),
    installCatalogPack: (id: string) => installCatalogPackMock(id)
  };
});

const samplePacks: CatalogPack[] = [
  {
    id: 'voxel-alpha',
    name: 'Voxel Alpha',
    version: '1.0.0',
    author: { name: 'Author A' },
    description: { en: 'Build blocks together' },
    category: 'voxel',
    status: 'available',
    logoUrl: null,
    hasCode: false,
    size: 1024,
    installedVersion: null,
    updateAvailable: false
  },
  {
    id: 'survive-beta',
    name: 'Survive Beta',
    version: '0.5.0',
    author: { name: 'Author B' },
    description: { en: 'Hardcore survival sandbox' },
    category: 'survival',
    status: 'beta',
    logoUrl: null,
    hasCode: false,
    size: 2048,
    installedVersion: null,
    updateAvailable: false
  },
  {
    id: 'future-game',
    name: 'Future Game',
    version: '0.1.0',
    author: null,
    description: { en: 'Not playable yet' },
    category: 'sandbox',
    status: 'coming_soon',
    logoUrl: null,
    hasCode: false,
    size: 512,
    installedVersion: null,
    updateAvailable: false
  }
];

describe('CatalogPacks', () => {
  beforeEach(() => {
    fetchCatalogMock.mockResolvedValue({ packs: samplePacks });
    installCatalogPackMock.mockResolvedValue({ packs: [] });
    window.HTMLElement.prototype.scrollIntoView = vi.fn();
    window.HTMLElement.prototype.hasPointerCapture = vi.fn();
    window.HTMLElement.prototype.releasePointerCapture = vi.fn();
    globalThis.ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    };
  });

  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it('renders status badges for beta and coming_soon packs', async () => {
    render(<CatalogPacks refreshKey={0} onInstalled={vi.fn()} />);

    expect(await screen.findByText('Voxel Alpha')).toBeInTheDocument();
    expect(screen.getByText('Beta')).toBeInTheDocument();
    expect(screen.getByText('Coming soon')).toBeInTheDocument();
  });

  it('filters packs by search query', async () => {
    const user = userEvent.setup();
    render(<CatalogPacks refreshKey={0} onInstalled={vi.fn()} />);

    await screen.findByText('Voxel Alpha');
    const search = screen.getByPlaceholderText('Search catalog...');
    await user.type(search, 'hardcore');

    expect(screen.queryByText('Voxel Alpha')).not.toBeInTheDocument();
    expect(screen.getByText('Survive Beta')).toBeInTheDocument();
    expect(screen.queryByText('Future Game')).not.toBeInTheDocument();

    await user.clear(search);
    await user.type(search, 'nonexistent-pack-xyz');
    expect(await screen.findByText('No packs match your search.')).toBeInTheDocument();
  });

  it('filters packs by category selector', async () => {
    const user = userEvent.setup();
    render(<CatalogPacks refreshKey={0} onInstalled={vi.fn()} />);

    await screen.findByText('Voxel Alpha');
    await user.click(screen.getByRole('combobox', { name: 'Filter by category' }));
    await user.click(await screen.findByRole('option', { name: 'Survival' }));

    await waitFor(() => {
      expect(screen.queryByText('Voxel Alpha')).not.toBeInTheDocument();
      expect(screen.getByText('Survive Beta')).toBeInTheDocument();
      expect(screen.queryByText('Future Game')).not.toBeInTheDocument();
    });
  });
});
