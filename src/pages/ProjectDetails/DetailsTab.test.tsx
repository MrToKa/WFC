import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import { useState, type ComponentProps } from 'react';
import { FluentProvider, webLightTheme } from '@fluentui/react-components';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { useProjectDetailsStyles } from '../ProjectDetails.styles';
import { DetailsTab } from './DetailsTab';

type DetailsProps = ComponentProps<typeof DetailsTab>;

const fixture: Omit<DetailsProps, 'styles' | 'onTrayTemplateChange'> = {
  project: {
    id: 'project-1',
    projectNumber: 'P-1',
    name: 'Project',
    customer: 'Customer',
    manager: null,
    description: null,
    connectionGap: 1,
    secondaryTrayLength: null,
    supportDistance: null,
    supportWeight: null,
    additionalBendingPercent: 10,
    endConnectionLength: 5,
    trayLoadSafetyFactor: null,
    supportDistanceOverrides: {},
    trayPurposeTemplates: {},
    cableLayout: {
      cableSpacing: null,
      considerBundleSpacingAsFree: null,
      minFreeSpacePercent: null,
      maxFreeSpacePercent: null,
      mv: null,
      power: null,
      vfd: null,
      control: null,
      customBundleRanges: null,
    },
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
  },
  formattedDates: null,
  isAdmin: true,
  cableSpacingField: {
    label: 'Cable spacing',
    currentValue: null,
    minFreeSpaceCurrent: null,
    maxFreeSpaceCurrent: null,
    input: '',
    minFreeSpaceInput: '',
    maxFreeSpaceInput: '',
    error: null,
    minFreeSpaceError: null,
    maxFreeSpaceError: null,
    saving: false,
    considerBundleSpacingAsFree: false,
    autoRerouteForFreeSpace: false,
    onInputChange: vi.fn(),
    onMinFreeSpaceChange: vi.fn(),
    onMaxFreeSpaceChange: vi.fn(),
    onSave: vi.fn(async () => {}),
    onToggleConsiderBundleSpacingAsFree: vi.fn(async () => {}),
    onToggleAutoRerouteForFreeSpace: vi.fn(async () => {}),
  },
  cableCategoryCards: [],
  customBundleRanges: {
    formState: { mv: [], power: [], vfd: [], control: [] },
    errors: { mv: null, power: null, vfd: null, control: null },
    saving: false,
    hasChanges: false,
    onAddRange: vi.fn(),
    onRemoveRange: vi.fn(),
    onChangeRange: vi.fn(),
    onSave: vi.fn(async () => {}),
    onReset: vi.fn(),
  },
  numericFields: [],
  supportDistanceOverrides: [],
  trayTemplateRows: [
    {
      purpose: 'power',
      label: 'Power',
      selectedFileId: null,
      selectedFileName: null,
      selectedFileAvailable: true,
    },
    {
      purpose: 'control',
      label: 'Control',
      selectedFileId: null,
      selectedFileName: null,
      selectedFileAvailable: true,
    },
  ],
  trayTemplateOptions: [{ id: 'template-1', label: 'Tray report.docx' }],
  trayTemplateSaving: {},
  trayTemplateErrors: {},
  canEditTrayTemplates: true,
};

const StatefulDetails = ({
  onSave,
  canEdit = true,
}: {
  onSave: DetailsProps['onTrayTemplateChange'];
  canEdit?: boolean;
}) => {
  const styles = useProjectDetailsStyles();
  const [saving, setSaving] = useState<Record<string, boolean>>({});
  const save: DetailsProps['onTrayTemplateChange'] = async (purpose, fileId) => {
    setSaving({ [purpose]: true });
    try {
      await onSave(purpose, fileId);
    } finally {
      setSaving({});
    }
  };
  return (
    <FluentProvider theme={webLightTheme}>
      <DetailsTab
        {...fixture}
        styles={styles}
        isAdmin={canEdit}
        canEditTrayTemplates={canEdit}
        trayTemplateSaving={saving}
        onTrayTemplateChange={save}
      />
    </FluentProvider>
  );
};

const NumericDetails = ({ project = fixture.project, isAdmin = true, numericFields = [] }: { project?: DetailsProps['project']; isAdmin?: boolean; numericFields?: DetailsProps['numericFields'] }) => {
  const styles = useProjectDetailsStyles();
  return <FluentProvider theme={webLightTheme}><DetailsTab {...fixture} styles={styles} project={project} isAdmin={isAdmin} numericFields={numericFields} onTrayTemplateChange={vi.fn(async () => {})} /></FluentProvider>;
};

const CapacityDetails = ({ min = null, enabled = false, canEdit = true, saving = false, toggle }: {
  min?: number | null; enabled?: boolean; canEdit?: boolean; saving?: boolean;
  toggle: DetailsProps['cableSpacingField']['onToggleAutoRerouteForFreeSpace'];
}) => {
  const styles = useProjectDetailsStyles();
  return <FluentProvider theme={webLightTheme}><DetailsTab {...fixture} styles={styles} isAdmin={canEdit}
    cableSpacingField={{ ...fixture.cableSpacingField, minFreeSpaceCurrent: min, autoRerouteForFreeSpace: enabled, saving, onToggleAutoRerouteForFreeSpace: toggle }}
    onTrayTemplateChange={vi.fn(async () => {})} /></FluentProvider>;
};

describe('DetailsTab automatic free-space rerouting', () => {
  const label = 'Require minimum tray free space when routing';
  it('starts disabled and requires a saved project minimum before enabling', () => {
    const toggle = vi.fn(async () => {});
    render(<CapacityDetails toggle={toggle} />);
    const checkbox = screen.getByRole('checkbox', { name: label });
    expect(checkbox).not.toBeChecked(); expect(checkbox).toBeDisabled();
    expect(checkbox).toHaveAccessibleDescription(/balances tray loading even when this option is off/);
    expect(checkbox).toHaveAccessibleDescription(/Set and save the minimum tray free space/);
    expect(toggle).not.toHaveBeenCalled();
  });
  it('uses the actual project threshold and three percentage-point tolerance', async () => {
    const toggle = vi.fn(async () => {});
    render(<CapacityDetails min={42} toggle={toggle} />);
    const checkbox = screen.getByRole('checkbox', { name: label });
    expect(checkbox).toBeEnabled();
    expect(checkbox).toHaveAccessibleDescription(/When enabled, uses the project's minimum free space/);
    expect(checkbox).toHaveAccessibleDescription(/minimum free space \(42%\).*3 percentage points \(39% accepted\)/);
    expect(checkbox).toHaveAccessibleDescription(/the affected cable remains unrouted and other cables continue calculating/);
    fireEvent.click(checkbox);
    expect(toggle).not.toHaveBeenCalled();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save change' })); });
    expect(toggle).toHaveBeenCalledExactlyOnceWith(true);
  });
  it('allows an existing enabled setting to be turned off even if its minimum was removed', async () => {
    const toggle = vi.fn(async () => {});
    render(<CapacityDetails enabled toggle={toggle} />);
    const checkbox = screen.getByRole('checkbox', { name: label });
    expect(checkbox).toBeChecked(); expect(checkbox).toBeEnabled();
    fireEvent.click(checkbox);
    expect(toggle).not.toHaveBeenCalled();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save change' })); });
    expect(toggle).toHaveBeenCalledExactlyOnceWith(false);
  });
  it.each([{ canEdit: false, saving: false }, { canEdit: true, saving: true }])('prevents edits with current permissions or while saving: %j', props => {
    render(<CapacityDetails min={42} toggle={vi.fn(async () => {})} {...props} />);
    expect(screen.getByRole('checkbox', { name: label })).toBeDisabled();
  });
});

describe('DetailsTab tray report templates', () => {
  it('renders a separate metre gap card with three-decimal input and existing read-only behavior', async () => {
    const change = vi.fn(), save = vi.fn(async () => {}), numericFields: DetailsProps['numericFields'] = [{ field: 'connectionGap', label: 'Connection gap', unit: 'm', input: '1', decimals: 3, error: null, saving: false, onInputChange: change, onSave: save }];
    const { rerender } = render(<NumericDetails numericFields={numericFields} />), card = screen.getByText('Connection gap').parentElement!;
    expect(within(card).getByText('1 m')).toBeVisible(); const input = within(card).getByRole('spinbutton', { name: 'Update value [m]' }); expect(input).toHaveAttribute('step', '0.001'); expect(input).toHaveAttribute('min', '0.001'); expect(input).toHaveAttribute('max', '100');
    fireEvent.change(input, { target: { value: '0.25' } }); expect(change).toHaveBeenCalledWith('0.25'); await act(async () => { fireEvent.click(within(card).getByRole('button', { name: 'Save' })); }); expect(save).toHaveBeenCalledOnce();
    rerender(<NumericDetails numericFields={numericFields} isAdmin={false} />); expect(screen.getByText('Connection gap')).toBeVisible(); expect(screen.queryByRole('spinbutton', { name: 'Update value [m]' })).toBeNull();
  });
  it('explains the checked Path Finder Auto field, exact allowance order and separate Design approval', () => {
    render(<NumericDetails project={{ ...fixture.project, connectionGap: 1, secondaryTrayLength: 4, secondaryTriggerDistance: 1.5, endConnectionLength: 6, additionalBendingPercent: 10 }} />);
    expect(screen.queryByText('Tray-list estimate')).toBeNull(); expect(screen.getByText('Path Finder calculated length')).toBeVisible();
    expect(screen.getByText(/Auto calculated length \[m\] shows the latest successful checked Path Finder result/)).toBeVisible();
    expect(screen.getByText('ceil((max(0, Geometric length − flagged From/To approach lengths) + Secondary tray length × number of flagged approaches + For end connection) × (1 + Additional % for bending / 100))')).toBeVisible();
    expect(screen.getByText('Current Path Finder values: SECONDARY trigger distance 1.5 m; SECONDARY length 4 m; end connection reserve 6 m; bending allowance 10%.')).toBeVisible(); expect(screen.getByText(/Measured connection gaps are already included in geometric length and are not added again/)).toBeVisible();
    expect(screen.getByText(/direct SECONDARY connection uses the actual 3D From\/To distance/)).toBeVisible();
    expect(screen.getByText(/Existing Design length remains manually editable/)).toBeVisible();
  });
  it('keeps the separate model section visible for read-only project access', () => {
    render(<StatefulDetails onSave={vi.fn(async () => {})} canEdit={false} />);
    expect(screen.getByRole('region', { name: '3D model' })).toBeInTheDocument();
  });

  it('preserves numeric field draft and explicit save handlers independently of model selection', async () => {
    const change = vi.fn();
    const save = vi.fn(async () => {});
    const traySave = vi.fn(async () => {});
    const NumericDetails = () => {
      const styles = useProjectDetailsStyles();
      return <FluentProvider theme={webLightTheme}><DetailsTab {...fixture} styles={styles} onTrayTemplateChange={traySave} numericFields={[{
        field: 'additionalBendingPercent', label: 'Additional bending', input: '10', decimals: 0,
        error: null, saving: false, onInputChange: change, onSave: save,
      }]} /></FluentProvider>;
    };
    render(<NumericDetails />);
    fireEvent.change(screen.getByRole('spinbutton', { name: 'Update value' }), { target: { value: '15' } });
    expect(change).toHaveBeenCalledExactlyOnceWith('15');
    const numericCard = screen.getByText('Additional bending').parentElement;
    expect(numericCard).not.toBeNull();
    await act(async () => { fireEvent.click(within(numericCard!).getByRole('button', { name: 'Save' })); });
    expect(save).toHaveBeenCalledOnce();
    expect(traySave).not.toHaveBeenCalled();
  });

  it('initially collapses the change tracker and opens it on demand', () => {
    render(<StatefulDetails onSave={vi.fn(async () => {})} />);
    const toggle = screen.getByRole('button', { name: 'Change tracker' });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByText('No recorded changes yet. Future saved changes will appear here.')).toBeVisible();
  });
  it('disables every template selector while one assignment is saving, then enables them again', async () => {
    let finishSave!: () => void;
    const onSave = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          finishSave = resolve;
        }),
    );
    render(<StatefulDetails onSave={onSave} />);
    const power = screen.getByRole('combobox', { name: 'Tray report template for Power' });
    const control = screen.getByRole('combobox', { name: 'Tray report template for Control' });
    expect(power).toBeEnabled();
    expect(control).toBeEnabled();

    fireEvent.click(power);
    fireEvent.click(await screen.findByRole('option', { name: 'Tray report.docx' }));
    expect(onSave).not.toHaveBeenCalled();
    expect(screen.getByText(/New value .*Tray report.docx/)).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Save change' }));
    expect(onSave).toHaveBeenCalledExactlyOnceWith('power', 'template-1');
    expect(power).toBeDisabled();
    expect(control).toBeDisabled();
    expect(screen.getAllByText('Saving...')).toHaveLength(1);

    await act(async () => finishSave());
    await waitFor(() => expect(control).toBeEnabled());
    expect(power).toBeEnabled();
    expect(screen.queryByText('Saving...')).not.toBeInTheDocument();
  });

  it('hides report templates when editing permission is absent', () => {
    const onSave = vi.fn(async () => {});
    render(<StatefulDetails onSave={onSave} canEdit={false} />);
    expect(screen.queryByRole('combobox', { name: 'Tray report template for Power' })).not.toBeInTheDocument();
    expect(screen.queryByRole('combobox', { name: 'Tray report template for Control' })).not.toBeInTheDocument();
    expect(screen.queryByRole('option', { name: 'Tray report.docx' })).not.toBeInTheDocument();
    expect(onSave).not.toHaveBeenCalled();
    expect(screen.queryByText('Tray report templates')).not.toBeInTheDocument();
  });
});

describe('project purpose catalog management in Details', () => {
  function CatalogDetails({ empty = false, busy = false }: { empty?: boolean; busy?: boolean }) {
    const styles = useProjectDetailsStyles();
    return <FluentProvider theme={webLightTheme}><DetailsTab {...fixture} styles={styles}
      trayTemplateRows={empty ? [] : fixture.trayTemplateRows}
      purposeManagement={{ busy, error: null, counts: {}, create: vi.fn(), rename: vi.fn(), remove: vi.fn() }}
      onTrayTemplateChange={vi.fn(async () => {})} /></FluentProvider>;
  }
  it('provides purpose creation even before the project has its first tray', () => {
    render(<CatalogDetails empty />);
    expect(screen.getByLabelText('New tray purpose')).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Add purpose' })).toBeDisabled();
  });
  it('blocks full-map template changes during an atomic purpose rename', () => {
    render(<CatalogDetails busy />);
    for (const select of screen.getAllByRole('combobox', { name: /Tray report template for/ })) expect(select).toBeDisabled();
  });
});

describe('Project settings review', () => {
  const numericFields: DetailsProps['numericFields'] = [
    { field: 'connectionGap', label: 'Connection gap', input: '2', unit: 'm', decimals: 3, error: null,
      saving: false, onInputChange: vi.fn(), onSave: async () => 'saved' },
    { field: 'endConnectionLength', label: 'End reserve', input: '7', unit: 'm', decimals: 1, error: null,
      saving: false, onInputChange: vi.fn(), onSave: async () => {} },
  ];

  it('keeps the comparison visible across sections and reports independent failures', async () => {
    render(<NumericDetails numericFields={numericFields} />);
    const section = screen.getByRole('combobox', { name: 'Settings section' });
    expect(within(section).queryByRole('option', { name: 'Permissions' })).toBeNull();
    fireEvent.change(section, { target: { value: 'Routing' } });
    expect(screen.getByText('End reserve')).not.toBeVisible();
    const review = screen.getByRole('table', { name: 'Review unsaved settings' });
    expect(within(review).getByRole('row', { name: 'Connection gap [m] 1 2' })).toBeVisible();
    expect(within(review).getByRole('row', { name: 'End reserve [m] 5 7' })).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('Connection gap [m] · Saved')).toBeVisible();
    fireEvent.change(section, { target: { value: 'Length calculation' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('Some settings were not saved')).toBeVisible();
    expect(screen.getByText('Connection gap [m] · Saved')).toBeVisible();
    expect(screen.getByText('End reserve [m] · Not saved')).toBeVisible();
  });

  it('warns before reload, switching tabs or leaving the project and allows explicit discard', async () => {
    const router = createMemoryRouter([
      { path: '/projects/1', element: <NumericDetails numericFields={numericFields} /> },
      { path: '/projects/2', element: <p>Next project</p> },
    ], { initialEntries: ['/projects/1?tab=settings'] });
    render(<RouterProvider router={router} />);
    const event = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
    await act(async () => { await router.navigate('/projects/1?tab=details'); });
    fireEvent.click(await screen.findByRole('button', { name: 'Stay here' }));
    expect(router.state.location.search).toBe('?tab=settings');
    await act(async () => { await router.navigate('/projects/2'); });
    fireEvent.click(await screen.findByRole('button', { name: 'Discard changes' }));
    expect(await screen.findByText('Next project')).toBeVisible();
    const clean = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(clean);
    expect(clean.defaultPrevented).toBe(false);
    router.dispose();
  });

  it('shows the dashboard on Overview and keeps project metadata and model controls in Settings', () => {
    function ProjectView({ settings }: { settings: boolean }) {
      const styles = useProjectDetailsStyles();
      return <DetailsTab {...fixture} styles={styles} settings={settings} overview={<p>Overview summary</p>}
        formattedDates={{ created: 'Created date', updated: 'Updated date' }}
        numericFields={numericFields} onTrayTemplateChange={vi.fn()} />;
    }
    const { rerender } = render(<ProjectView settings={false} />);
    expect(screen.getByText('Overview summary')).toBeVisible();
    expect(screen.queryByRole('region', { name: '3D model' })).toBeNull();
    for (const label of ['Created', 'Last updated', 'Description', 'Project manager']) {
      expect(screen.queryByText(label)).toBeNull();
    }
    expect(screen.queryByText('Change tracker')).toBeNull();
    expect(screen.queryByText('Connection gap')).toBeNull();
    expect(screen.queryByText('Unsaved changes')).toBeNull();

    rerender(<ProjectView settings />);
    expect(screen.queryByText('Overview summary')).toBeNull();
    expect(screen.getByRole('region', { name: '3D model' })).toBeVisible();
    for (const label of ['Created', 'Last updated', 'Description', 'Project manager']) {
      expect(screen.getByText(label)).toBeVisible();
    }
  });
});
