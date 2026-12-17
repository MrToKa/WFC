import { StrictMode } from 'react';
import { FluentProvider, webLightTheme } from '@fluentui/react-components';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  MaterialCableInstallationMaterial,
  MaterialCableType,
  MaterialSupport,
  MaterialTray,
} from '@/api/client';
import { Materials } from './Materials';
import { MasterMaterialDetailsPage } from './Materials/MasterMaterialDetailsPage';
import { MATERIAL_DETAILS_CAPABILITIES } from './Materials/materialCapabilities';

const apiMocks = vi.hoisted(() => ({
  cableTypes: vi.fn(),
  cableInstallationMaterials: vi.fn(),
  trays: vi.fn(),
  trayInstallationMaterials: vi.fn(),
  instruments: vi.fn(),
  instrumentInstallationMaterials: vi.fn(),
  supports: vi.fn(),
}));

vi.mock('@/api/client', async (importOriginal) => {
  const pagination = { page: 1, pageSize: 20, totalPages: 1, totalItems: 0 };
  return {
    ...(await importOriginal<typeof import('@/api/client')>()),
    fetchMaterialDetails: vi.fn().mockResolvedValue({
      category: { label: 'Material' },
      material: {
        id: 'detail',
        name: 'Material details',
        createdAt: '2026-09-06',
        updatedAt: '2026-09-06',
      },
      standardMaterials: [],
    }),
    fetchMaterialChangeLog: vi.fn().mockResolvedValue({ changeLog: [] }),
    fetchTemplateFiles: vi.fn().mockResolvedValue({ files: [] }),
    fetchMaterialTrays: vi.fn().mockResolvedValue({ trays: [], pagination }),
    fetchMaterialSupports: vi.fn().mockResolvedValue({ supports: [], pagination }),
    fetchAllMaterialTrays: apiMocks.trays,
    fetchAllMaterialSupports: apiMocks.supports,
    fetchMaterialLoadCurves: vi.fn().mockResolvedValue({ loadCurves: [], pagination }),
    fetchMaterialCableTypes: apiMocks.cableTypes,
    fetchMaterialCableInstallationMaterials: apiMocks.cableInstallationMaterials,
    fetchMaterialTrayInstallationMaterials: apiMocks.trayInstallationMaterials,
    fetchMaterialInstruments: apiMocks.instruments,
    fetchMaterialInstrumentInstallationMaterials: apiMocks.instrumentInstallationMaterials,
  };
});

const auth = vi.hoisted(() => ({ token: null as string | null }));
vi.mock('@/context/AuthContext', () => ({ useAuth: () => ({ user: null, token: auth.token }) }));
const showToast = vi.hoisted(() => vi.fn());
vi.mock('@/context/ToastContext', () => ({ useToast: () => ({ showToast }) }));

const catalogs = [
  { key: 'cableTypes', label: 'Cable types', primaryCriterion: 'Name' },
  { key: 'cableInstallationMaterials', label: 'Cable installation materials' },
  { key: 'trays', label: 'Trays', manufacturerFacet: true },
  { key: 'trayInstallationMaterials', label: 'Trays installation materials' },
  { key: 'instruments', label: 'Instruments' },
  { key: 'instrumentInstallationMaterials', label: 'Instruments installation materials' },
  { key: 'supports', label: 'Supports', manufacturerFacet: true },
] as const;

const catalogItems = Array.from({ length: 24 }, (_, index) => {
  const number = index + 1;
  const name = `Catalog item ${String(number).padStart(2, '0')}`;
  return {
    id: `material-${number}`,
    name,
    type: name,
    orderNumber: null,
    purpose: number % 2 === 0 ? 'Control' : 'Power',
    manufacturer: number % 2 === 0 ? 'ACME' : 'Other manufacturer',
    material: 'Steel',
    description: null,
    partNo: null,
    remarks: null,
    diameterMm: 10,
    dimensionMm: null,
    heightMm: 100,
    rungHeightMm: 20,
    widthMm: 200,
    lengthMm: 300,
    weightKg: 1.25,
    weightKgPerM: 1.25,
    minimumOrderQuantity: 1,
    orderMeasurement: 'pcs' as const,
    packaging: 'Box' as const,
    unitPrice: 12.5,
    loadCurveId: null,
    loadCurveName: null,
    imageTemplateId: null,
    imageTemplateFileName: null,
    imageTemplateContentType: null,
    createdAt: '2026-09-06T00:00:00.000Z',
    updatedAt: '2026-09-06T00:00:00.000Z',
  };
}) satisfies Array<
  MaterialCableType & MaterialCableInstallationMaterial & MaterialTray & MaterialSupport
>;

beforeEach(() => {
  auth.token = null;
  showToast.mockClear();
  for (const [key, mock] of Object.entries(apiMocks)) {
    mock.mockReset().mockResolvedValue({ [key]: [] });
  }
});

const selectOption = (dropdownLabel: string, optionName: string) => {
  // Query labelled controls directly rather than recalculating accessible names
  // for every cell/action in a large Fluent table. The role remains part of the query.
  fireEvent.click(screen.getByLabelText(dropdownLabel, { selector: '[role="combobox"]' }));
  fireEvent.click(screen.getByRole('option', { name: optionName }));
};

const Navigation = () => {
  const navigate = useNavigate();
  const location = useLocation();
  return (
    <>
      <button onClick={() => navigate('/materials?tab=loadCurves&filter=kept')}>
        Navigate to curves
      </button>
      <button onClick={() => navigate(-1)}>History back</button>
      <output aria-label="Current query">{location.search}</output>
    </>
  );
};

describe('Materials category navigation', () => {
  it.each([false, true, undefined])(
    'gates Components and its direct URL when enabled=%s',
    async (enabled) => {
      vi.stubEnv('VITE_CAD_DESIGN_ENABLED', enabled === undefined ? undefined : String(enabled));
      try {
        await act(async () => {
          render(
            <FluentProvider theme={webLightTheme}>
              <MemoryRouter initialEntries={['/materials?tab=components']}>
                <Materials />
              </MemoryRouter>
            </FluentProvider>,
          );
        });
        if (enabled !== false) {
          expect(screen.getByRole('tab', { name: 'Components' })).toHaveAttribute(
            'aria-selected',
            'true',
          );
          expect(screen.getByRole('tabpanel', { name: 'Components' })).toBeInTheDocument();
        } else {
          expect(screen.queryByRole('tab', { name: 'Components' })).not.toBeInTheDocument();
          expect(screen.getByRole('tab', { name: 'Cable types' })).toHaveAttribute(
            'aria-selected',
            'true',
          );
        }
      } finally {
        vi.unstubAllEnvs();
      }
    },
  );
  it('keeps the selected tab in sync with navigation and preserves other query parameters', async () => {
    render(
      <FluentProvider theme={webLightTheme}>
        <MemoryRouter initialEntries={['/materials?tab=trays&filter=kept']}>
          <Navigation />
          <Materials />
        </MemoryRouter>
      </FluentProvider>,
    );
    expect(screen.getByRole('tab', { name: 'Trays' })).toHaveAttribute('aria-selected', 'true');
    await screen.findByText('No trays found');

    fireEvent.click(screen.getByRole('button', { name: 'Navigate to curves' }));
    expect(screen.getByRole('tab', { name: 'Load curves' })).toHaveAttribute(
      'aria-selected',
      'true',
    );
    expect(screen.getByRole('tabpanel', { name: 'Load curves' })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'History back' }));
    expect(screen.getByRole('tab', { name: 'Trays' })).toHaveAttribute('aria-selected', 'true');

    fireEvent.click(screen.getByRole('tab', { name: 'Supports' }));
    expect(screen.getByRole('status', { name: 'Current query' })).toHaveTextContent(
      'tab=supports&filter=kept',
    );
  });
});

describe('Materials catalog filtering and pagination', () => {
  it('uses the common grid, sorts across pages and opens the cable type inspector', async () => {
    apiMocks.cableTypes.mockResolvedValue({ cableTypes: catalogItems });
    render(
      <FluentProvider theme={webLightTheme}>
        <MemoryRouter initialEntries={['/materials?tab=cableTypes']}>
          <Materials />
        </MemoryRouter>
      </FluentProvider>,
    );

    const table = await screen.findByRole('table', { name: 'Cable types' });
    expect(screen.getByRole('button', { name: 'Table layout' })).toBeVisible();
    const typeHeader = within(table).getByRole('button', { name: /^Type/ });
    fireEvent.click(typeHeader);
    fireEvent.click(typeHeader);
    fireEvent.click(within(table).getByRole('cell', { name: 'Catalog item 24' }));
    const preview = screen.getByRole('complementary', { name: 'Cable types preview' });
    expect(within(preview).getByRole('heading', { name: 'Catalog item 24' })).toBeVisible();
    expect(within(preview).getByRole('button', { name: 'Open details' })).toBeVisible();
  });

  it.each(catalogs)(
    'filters and pages the full $label catalog',
    async (catalog) => {
      apiMocks[catalog.key].mockResolvedValue({ [catalog.key]: catalogItems });
      const catalogName = catalog.label.toLowerCase();
      const pageDropdownLabel = `Select ${catalogName} page`;
      const manufacturerFacet = 'manufacturerFacet' in catalog && catalog.manufacturerFacet;
      const facetLabel = manufacturerFacet ? 'Filter by manufacturer' : 'Filter by purpose';
      const facetValue = manufacturerFacet ? 'ACME' : 'Control';
      const facetReset = manufacturerFacet ? 'All manufacturers' : 'All purposes';

      render(
        <FluentProvider theme={webLightTheme}>
          <MemoryRouter initialEntries={[`/materials?tab=${catalog.key}`]}>
            <Materials />
          </MemoryRouter>
        </FluentProvider>,
      );

      await screen.findByText('Catalog item 01');
      expect(screen.getAllByRole('row', { hidden: true })).toHaveLength(11);
      expect(screen.queryByText('Catalog item 11')).not.toBeInTheDocument();
      expect(screen.getByText('Previous', { selector: 'button' })).toBeDisabled();

      fireEvent.click(screen.getByText('Next', { selector: 'button' }));
      expect(screen.getByText('Catalog item 11')).toBeInTheDocument();
      expect(screen.queryByText('Catalog item 01')).not.toBeInTheDocument();

      selectOption(pageDropdownLabel, 'Page 3');
      expect(screen.getByText('Catalog item 21')).toBeInTheDocument();
      expect(screen.getAllByRole('row', { hidden: true })).toHaveLength(5);
      expect(screen.getByText('Next', { selector: 'button' })).toBeDisabled();
      selectOption(pageDropdownLabel, 'Page 2');
      expect(screen.getByText('Catalog item 11')).toBeInTheDocument();

      const search = screen.getByLabelText(`Filter ${catalogName}`);
      fireEvent.change(search, { target: { value: '  CATALOG item 2  ' } });
      expect(screen.getByText('Catalog item 20')).toBeInTheDocument();
      expect(screen.getByText('Catalog item 24')).toBeInTheDocument();
      expect(screen.getAllByRole('row', { hidden: true })).toHaveLength(6);
      expect(
        screen.getByLabelText(pageDropdownLabel, { selector: '[role="combobox"]' }),
      ).toHaveTextContent('Page 1');

      fireEvent.change(search, { target: { value: '' } });
      expect(screen.getByText('Catalog item 01')).toBeInTheDocument();
      fireEvent.click(screen.getByText('Next', { selector: 'button' }));
      selectOption(facetLabel, facetValue);
      expect(screen.getByText('Catalog item 02')).toBeInTheDocument();
      expect(screen.queryByText('Catalog item 01')).not.toBeInTheDocument();
      expect(screen.getByText('Previous', { selector: 'button' })).toBeDisabled();

      fireEvent.change(search, { target: { value: 'Catalog item 2' } });
      expect(screen.getByText('Catalog item 20')).toBeInTheDocument();
      expect(screen.getByText('Catalog item 22')).toBeInTheDocument();
      expect(screen.getByText('Catalog item 24')).toBeInTheDocument();
      expect(screen.getAllByRole('row', { hidden: true })).toHaveLength(4);
      expect(screen.queryByText('Catalog item 21')).not.toBeInTheDocument();

      selectOption('Search criteria', manufacturerFacet ? 'Manufacturer' : 'Purpose');
      expect(screen.queryByRole('table', { hidden: true })).not.toBeInTheDocument();
      selectOption(
        'Search criteria',
        'primaryCriterion' in catalog ? catalog.primaryCriterion : 'Type',
      );
      expect(screen.getByText('Catalog item 24')).toBeInTheDocument();

      fireEvent.change(search, { target: { value: 'missing catalog item' } });
      expect(screen.queryByRole('table', { hidden: true })).not.toBeInTheDocument();
      expect(screen.queryByRole('combobox', { name: pageDropdownLabel })).not.toBeInTheDocument();
      fireEvent.change(search, { target: { value: '' } });
      selectOption(facetLabel, facetReset);
      expect(screen.getByText('Catalog item 01')).toBeInTheDocument();
      expect(screen.getAllByRole('row', { hidden: true })).toHaveLength(11);
      expect(screen.getByText('Previous', { selector: 'button' })).toBeDisabled();
      expect(screen.getByText('Next', { selector: 'button' })).toBeEnabled();
      fireEvent.click(screen.getByText('Next', { selector: 'button' }));
      selectOption('Rows per page', '25');
      expect(screen.getByText('Catalog item 01')).toBeInTheDocument();
      expect(screen.getByText('Catalog item 24')).toBeInTheDocument();
      expect(screen.getAllByRole('row', { hidden: true })).toHaveLength(25);
      expect(screen.getByText('Previous', { selector: 'button' })).toBeDisabled();
      expect(screen.getByText('Next', { selector: 'button' })).toBeDisabled();
      for (const size of ['50', '100']) {
        selectOption('Rows per page', size);
        expect(screen.getAllByRole('row', { hidden: true })).toHaveLength(25);
      }
      selectOption('Rows per page', '10');
      expect(screen.getAllByRole('row', { hidden: true })).toHaveLength(11);
      expect(screen.getByText('Next', { selector: 'button' })).toBeEnabled();
      expect(apiMocks[catalog.key]).toHaveBeenCalledOnce();
      expect(showToast).not.toHaveBeenCalled();
    },
    60000,
  );
});

describe('Returning from material details', () => {
  it.each(catalogs)(
    'restores the page, page size and filters for $label',
    async (catalog) => {
      const items = Array.from({ length: 80 }, (_, index) => ({
        ...catalogItems[index % catalogItems.length],
        id: 'return-' + index,
        name: 'Return item ' + String(index + 1).padStart(2, '0'),
        type: 'Return item ' + String(index + 1).padStart(2, '0'),
      }));
      let resolveStaleRequest!: (value: unknown) => void;
      let requests = 0;
      apiMocks[catalog.key].mockImplementation(() => {
        requests += 1;
        if (requests === 3)
          return new Promise((resolve) => {
            resolveStaleRequest = resolve;
          });
        return Promise.resolve({ [catalog.key]: items });
      });
      const capability = Object.values(MATERIAL_DETAILS_CAPABILITIES).find(
        (value) => value.tab === catalog.key,
      )!;
      render(
        <StrictMode>
          <FluentProvider theme={webLightTheme}>
            <MemoryRouter initialEntries={['/materials?tab=' + catalog.key]}>
              <Routes>
                <Route path="/materials" element={<Materials />} />
                <Route
                  path="/materials/:category/:materialId"
                  element={
                    <MasterMaterialDetailsPage
                      category={capability.category}
                      idParam="materialId"
                      getTitle={() => 'Material details'}
                      getProperties={() => []}
                    />
                  }
                />
              </Routes>
            </MemoryRouter>
          </FluentProvider>
        </StrictMode>,
      );
      await screen.findByText('Return item 01');
      fireEvent.change(screen.getByLabelText('Filter ' + catalog.label.toLowerCase()), {
        target: { value: 'Return item' },
      });
      const manufacturer = 'manufacturerFacet' in catalog;
      selectOption(
        manufacturer ? 'Filter by manufacturer' : 'Filter by purpose',
        manufacturer ? 'ACME' : 'Control',
      );
      selectOption('Rows per page', '25');
      fireEvent.click(screen.getByText('Next', { selector: 'button' }));
      const tableBefore = screen.getByRole('table', { hidden: true }).textContent;
      expect(
        screen.getByLabelText('Select ' + catalog.label.toLowerCase() + ' page', {
          selector: '[role="combobox"]',
        }),
      ).toHaveTextContent('Page 2');
      fireEvent.click(screen.getAllByText('Details', { selector: 'button' })[0]);
      fireEvent.click(await screen.findByRole('button', { name: 'Back to Materials' }));
      await waitFor(() =>
        expect(
          screen.getByLabelText('Select ' + catalog.label.toLowerCase() + ' page', {
            selector: '[role="combobox"]',
          }),
        ).toHaveTextContent('Page 2'),
      );
      expect(
        screen.getByLabelText('Rows per page', { selector: '[role="combobox"]' }),
      ).toHaveTextContent('25');
      await act(async () => {
        resolveStaleRequest({ [catalog.key]: items });
      });
      expect(
        screen.getByLabelText('Select ' + catalog.label.toLowerCase() + ' page', {
          selector: '[role="combobox"]',
        }),
      ).toHaveTextContent('Page 2');
      expect(screen.getByRole('table', { hidden: true }).textContent).toBe(tableBefore);
      expect(screen.getByLabelText('Filter ' + catalog.label.toLowerCase())).toHaveValue(
        'Return item',
      );
    },
    60000,
  );
});

describe('optional material STEP actions', () => {
  it.each(catalogs)('offers STEP files for $label except cable types', async (catalog) => {
    vi.stubEnv('VITE_CAD_DESIGN_ENABLED', 'true');
    apiMocks[catalog.key].mockResolvedValue({ [catalog.key]: [catalogItems[0]] });
    try {
      render(
        <FluentProvider theme={webLightTheme}>
          <MemoryRouter initialEntries={['/materials?tab=' + catalog.key]}>
            <Materials />
          </MemoryRouter>
        </FluentProvider>,
      );
      await screen.findByText(catalogItems[0].type);
      if (catalog.key === 'cableTypes') {
        expect(screen.queryByRole('button', { name: 'STEP file' })).not.toBeInTheDocument();
        expect(screen.queryByRole('columnheader', { name: 'STEP' })).not.toBeInTheDocument();
      } else {
        fireEvent.click(screen.getByRole('button', { name: 'STEP file' }));
        expect(screen.getByRole('dialog')).toBeInTheDocument();
        expect(screen.getByRole('heading', { name: /STEP file/ })).toHaveTextContent(
          catalogItems[0].type,
        );
      }
    } finally {
      vi.unstubAllEnvs();
    }
  });
  it('omits STEP actions for load curves', async () => {
    render(
      <FluentProvider theme={webLightTheme}>
        <MemoryRouter initialEntries={['/materials?tab=loadCurves']}>
          <Materials />
        </MemoryRouter>
      </FluentProvider>,
    );
    await screen.findByText(/No load curves found/);
    expect(screen.queryByRole('button', { name: 'STEP file' })).not.toBeInTheDocument();
  });
});

describe('material STEP list status', () => {
  it.each([
    ['supports', 'support'],
    ['cableInstallationMaterials', 'cable-installation-material'],
    ['trayInstallationMaterials', 'tray-installation-material'],
    ['instruments', 'instrument'],
    ['instrumentInstallationMaterials', 'instrument-installation-material'],
  ] as const)('reads %s attachment status by material owner ID', async (tab, category) => {
    auth.token = 'reader-token';
    apiMocks[tab].mockResolvedValue({ [tab]: [catalogItems[0], catalogItems[1]] });
    const request = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        components: [
          {
            materialTrayId: null,
            materialOwnerId: catalogItems[0].id,
            materialOwnerCategory: category,
            latestAssetId: 'asset',
            latestRevision: 2,
          },
        ],
      }),
    });
    vi.stubGlobal('fetch', request);
    try {
      render(
        <FluentProvider theme={webLightTheme}>
          <MemoryRouter initialEntries={['/materials?tab=' + tab]}>
            <Materials />
          </MemoryRouter>
        </FluentProvider>,
      );
      expect(await screen.findByText('STEP attached')).toHaveAttribute('title', 'STEP revision 2');
      expect(screen.getByText('No STEP')).toBeInTheDocument();
      expect(request).toHaveBeenCalledWith(
        expect.stringContaining('/components/materials?category=' + category),
        expect.any(Object),
      );
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
