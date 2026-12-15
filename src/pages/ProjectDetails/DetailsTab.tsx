import { AddTrayPurpose, TrayPurposeNameEditor, type TrayPurposeManagement } from './TrayPurposeControls';
import { ChangeLogTable } from '@/components/ChangeLogTable';
import { Fragment, useId, useState } from 'react';
import { DraftContext, useSettingsControls } from './SettingsControls';
import { displayValue } from './settingsReview';
import type { SaveResult } from './hooks/useSettingsWrite';
import {
  Accordion,
  AccordionHeader,
  AccordionItem,
  AccordionPanel,
  Body1,
  Button,
  Caption1,
  Checkbox,
  Dropdown,
  Field,
  Input,
  Option,
  Select,
  tokens,
} from '@fluentui/react-components';

import type { MaterialSupport, Project } from '@/api/client';
import type { CableBundleSpacing } from '@/api/types';

import type { ProjectDetailsStyles } from '../ProjectDetails.styles';
import { formatNumeric } from '../ProjectDetails.utils';
import type {
  CableCategoryController,
  CableSpacingController,
} from './hooks/useCableLayoutSettings';
import type { CustomBundleRangesController } from './hooks/useCustomBundleRanges';
import { CABLE_CATEGORY_CONFIG, CABLE_CATEGORY_ORDER } from './hooks/cableLayoutDefaults';
import { ProjectModelSection } from './ProjectModelSection';
import { RoutingPurposePolicyCard } from '@/components/RoutingPurposePolicyCard';
import { CablePositioningCard } from '@/components/CablePositioningCard';

type NumericFieldName =
  | 'connectionGap'
  | 'secondaryTrayLength'
  | 'supportDistance'
  | 'supportWeight'
  | 'additionalBendingPercent'
  | 'endConnectionLength'
  | 'trayLoadSafetyFactor';

type NumericFieldConfig = {
  field: NumericFieldName;
  label: string;
  unit?: string;
  input: string;
  decimals: number;
  error: string | null;
  saving: boolean;
  onInputChange: (value: string) => void;
  onSave: () => Promise<SaveResult>;
};

type SupportDistanceOverrideConfig = {
  trayType: string;
  trayWidthMm: number | null;
  hasWidthConflict: boolean;
  currentDistance: number | null;
  currentSupportType: string | null;
  defaultValue: number | null;
  input: string;
  selectedSupportId: string | null;
  selectedSupportLabel: string;
  selectedSupportMissing: boolean;
  supportOptions: MaterialSupport[];
  supportsLoading: boolean;
  supportsError: string | null;
  error: string | null;
  saving: boolean;
  onInputChange: (value: string) => void;
  onSupportChange: (supportId: string | null) => void;
  onSave: () => Promise<SaveResult>;
};

type FormattedDates = {
  created: string;
  updated: string;
} | null;

export type DetailsTabProps = {
  overview?: React.ReactNode;
  settings?: boolean;
  assistant?: React.ReactNode;
  purposeManagement?: TrayPurposeManagement;
  purposeRevision?: number;
  canExport?: boolean;
  styles: ProjectDetailsStyles;
  project: Project;
  formattedDates: FormattedDates;
  isAdmin: boolean;
  routingPolicyAdmin?: boolean;
  drawingPolicyAdmin?: boolean;
  onDrawingPolicySaved?: () => void;
  modelProjectId?: string | null;
  modelToken?: string | null;
  cableSpacingField: CableSpacingController;
  cableCategoryCards: CableCategoryController[];
  customBundleRanges: CustomBundleRangesController;
  numericFields: NumericFieldConfig[];
  supportDistanceOverrides: SupportDistanceOverrideConfig[];
  trayTemplateRows: Array<{
    purpose: string;
    label: string;
    selectedFileId: string | null;
    selectedFileName: string | null;
    selectedFileAvailable: boolean;
  }>;
  trayTemplateOptions: Array<{ id: string; label: string }>;
  trayTemplateSaving: Record<string, boolean>;
  trayTemplateErrors: Record<string, string | null>;
  canEditTrayTemplates: boolean;
  onTrayTemplateChange: (purpose: string, fileId: string | null) => Promise<void>;
};

export const DetailsTab = (props: DetailsTabProps) => {
  const { assistant, overview, settings = true,
  purposeManagement,
  purposeRevision = 0,
  canExport = false,
  styles,
  project,
  formattedDates,
  isAdmin,
  routingPolicyAdmin = false,
  drawingPolicyAdmin = false,
  onDrawingPolicySaved,
  modelProjectId = null,
  modelToken = null,
  cableSpacingField,
  cableCategoryCards,
  customBundleRanges,
  numericFields,
  supportDistanceOverrides,
  trayTemplateRows,
  trayTemplateOptions,
  trayTemplateSaving,
  trayTemplateErrors,
  canEditTrayTemplates,
  onTrayTemplateChange,
} = props;
  const supportsErrorMessage =
    supportDistanceOverrides.find((override) => override.supportsError)?.supportsError ?? null;
  const isSavingTrayTemplate = Object.values(trayTemplateSaving).some(Boolean);
  const rerouteHelpId = useId();

  const [section, setSection] = useState('All sections');
  const [modelRevision, setModelRevision] = useState(0);
  const sections = ['All sections', 'General', 'Routing', 'Cable positioning', 'Length calculation', 'Tray calculation', 'Model'];
  const hasPermissions = Boolean(routingPolicyAdmin && modelToken && modelProjectId === project.id);
  if (hasPermissions) sections.push('Permissions');
  const hidden = (name: string) => settings && section !== 'All sections' && section !== name;
  const { controls, report, save, confirm, policyDirty } = useSettingsControls(props);
  const numberFields = (...fields: NumericFieldName[]) => (
      <div className={styles.numericFieldsRow}>
        {numericFields.filter(field => fields.includes(field.field)).map((field) => {
          const currentValue = project[field.field];
          const isSpecified = currentValue !== null && currentValue !== undefined;
          const formattedValue = isSpecified
            ? `${formatNumeric(currentValue)}${field.unit ? ` ${field.unit}` : ''}`
            : 'Not specified';

          return (
            <div key={field.field} className={styles.numericField}>
              <Body1 className={styles.numericFieldLabel}>{field.label}</Body1>
              <Caption1>Current value</Caption1>
              <Body1>{formattedValue}</Body1>
              {isAdmin ? (
                <div className={styles.numericFieldControls}>
                  <Field
                    className={styles.numericFieldInput}
                    label={`Update value${field.unit ? ` [${field.unit}]` : ''}`}
                    validationState={field.error ? 'error' : undefined}
                    validationMessage={field.error}
                  >
                    <Input
                      value={field.input}
                      onChange={(_, data) => field.onInputChange(data.value)}
                      disabled={field.saving}
                      inputMode={field.decimals === 0 ? 'numeric' : 'decimal'}
                      type="number"
                      step={
                        field.decimals === 0
                          ? 1
                          : Number((1 / 10 ** field.decimals).toFixed(field.decimals))
                      }
                      min={field.field === 'connectionGap' ? 0.001 : 0}
                      max={field.field === 'connectionGap' ? 100 : undefined}
                      size="small"
                    />
                  </Field>
                  <Button
                    appearance="primary"
                    size="small"
                    onClick={() => void save(field.field, field.label, field.onSave)}
                    disabled={field.saving}
                  >
                    {field.saving ? 'Saving...' : 'Save'}
                  </Button>
                </div>
              ) : null}
            </div>
          );
        })}
      </div>
  );

  return (
    <DraftContext.Provider value={report}>
    <div className={styles.tabPanel} role="tabpanel" aria-label={settings ? 'Project settings' : 'Overview'}>
      {settings ? <>
        <h2>Project settings</h2>
        <Field label="Settings section">
          <Select value={section} onChange={(_, data) => setSection(data.value)}>
            {sections.map(name => <option key={name}>{name}</option>)}
          </Select>
        </Field>
        {isAdmin && <Body1>Each Save applies only to its own card. Review changes below before saving. Changing sections keeps your drafts.</Body1>}
      </> : <Fragment key={modelRevision}>{overview}</Fragment>}
      {controls}
      <div hidden={hidden('General')}><div className={styles.tabPanel}>
      {settings && <><h3>General</h3>
        <Body1>{project.projectNumber} · {project.name} · {project.customer}</Body1>
        <Caption1>{isAdmin ? 'You can edit project settings.' : 'Read-only access'}</Caption1>
      </>}
      {formattedDates ? (
        <div className={styles.metadata}>
          <div className={styles.panel}>
            <Caption1>Created</Caption1>
            <Body1>{formattedDates.created}</Body1>
          </div>
          <div className={styles.panel}>
            <Caption1>Last updated</Caption1>
            <Body1>{formattedDates.updated}</Body1>
          </div>
        </div>
      ) : null}

      <div className={styles.panel}>
        <Caption1>Description</Caption1>
        <Body1>{project.description ? project.description : 'No description provided.'}</Body1>
      </div>
      <div className={styles.panel}>
        <Caption1>Project manager</Caption1>
        <Body1>{project.manager ? project.manager : 'No manager specified.'}</Body1>
      </div>
      </div></div>
      <div hidden={hidden('Model')}>
      <ProjectModelSection
        onSelectionChanged={setModelRevision}
        className={styles.panel}
        projectId={modelProjectId}
        token={modelToken}
        canEdit={Boolean(isAdmin && modelToken && project.id === modelProjectId)}
      />
      </div>
      {settings && <>
      <div hidden={hidden('Routing')}><div className={styles.tabPanel}>
        <h3>Routing</h3>
        <Body1>Connection gap affects which tray ends can connect in the routing network. Prepare the network again before checking affected routes.</Body1>
        {numberFields('connectionGap')}
      </div></div>
      {hasPermissions && <div hidden={hidden('Permissions')}>
      <RoutingPurposePolicyCard
        key={`routing:${project.id}:${purposeRevision}`}
        className={styles.panel}
        projectId={modelProjectId}
        loadedProjectId={project.id}
        token={modelToken}
        isAdmin={routingPolicyAdmin}
      />
      </div>}
      <div hidden={hidden('Cable positioning')}><div className={styles.tabPanel}>
        <h3>Cable positioning</h3>
        <Body1>Bundle dimensions and spacing affect tray fill and free space. Check affected cross sections and routes after saving.</Body1>
      <CablePositioningCard
        key={`positioning:${project.id}:${purposeRevision}`}
        className={styles.panel}
        projectId={modelProjectId}
        loadedProjectId={project.id}
        token={modelToken}
        isAdmin={drawingPolicyAdmin}
        onSaved={onDrawingPolicySaved}
      />
      <div className={styles.panel}>
        <Caption1>Bundles configuration</Caption1>
        <div className={styles.numericFieldsRow}>
          <div className={styles.numericField}>
            <Body1 className={styles.numericFieldLabel}>{cableSpacingField.label}</Body1>
            <Caption1>Current value</Caption1>
            <Body1>{formatNumeric(cableSpacingField.currentValue)}</Body1>
            <Caption1>Current minimum free space</Caption1>
            <Body1>
              {cableSpacingField.minFreeSpaceCurrent !== null
                ? `${cableSpacingField.minFreeSpaceCurrent}%`
                : '-'}
            </Body1>
            <Caption1>Current maximum free space</Caption1>
            <Body1>
              {cableSpacingField.maxFreeSpaceCurrent !== null
                ? `${cableSpacingField.maxFreeSpaceCurrent}%`
                : '-'}
            </Body1>
            {isAdmin ? (
              <div className={styles.numericFieldControls}>
                <Field
                  className={styles.numericFieldInput}
                  label="Update value (1-5)"
                  validationState={cableSpacingField.error ? 'error' : undefined}
                  validationMessage={cableSpacingField.error ?? undefined}
                >
                  <Input
                    value={cableSpacingField.input}
                    onChange={(_, data) => cableSpacingField.onInputChange(data.value)}
                    disabled={cableSpacingField.saving}
                    inputMode="decimal"
                    type="number"
                    step="0.1"
                    min={1}
                    max={5}
                    size="small"
                  />
                </Field>
                <Field
                  className={styles.numericFieldInput}
                  label="Minimum tray free space (1-100%)"
                  validationState={cableSpacingField.minFreeSpaceError ? 'error' : undefined}
                  validationMessage={cableSpacingField.minFreeSpaceError ?? undefined}
                >
                  <Input
                    value={cableSpacingField.minFreeSpaceInput}
                    onChange={(_, data) => cableSpacingField.onMinFreeSpaceChange(data.value)}
                    disabled={cableSpacingField.saving}
                    inputMode="numeric"
                    type="number"
                    step={1}
                    min={1}
                    max={100}
                    size="small"
                  />
                </Field>
                <Field
                  className={styles.numericFieldInput}
                  label="Maximum free space (1-100%)"
                  validationState={cableSpacingField.maxFreeSpaceError ? 'error' : undefined}
                  validationMessage={cableSpacingField.maxFreeSpaceError ?? undefined}
                >
                  <Input
                    value={cableSpacingField.maxFreeSpaceInput}
                    onChange={(_, data) => cableSpacingField.onMaxFreeSpaceChange(data.value)}
                    disabled={cableSpacingField.saving}
                    inputMode="numeric"
                    type="number"
                    step={1}
                    min={1}
                    max={100}
                    size="small"
                  />
                </Field>
                <Button
                  appearance="primary"
                  size="small"
                  onClick={() => void save('spacing', cableSpacingField.label, cableSpacingField.onSave)}
                  disabled={cableSpacingField.saving}
                >
                  {cableSpacingField.saving ? 'Saving...' : 'Save'}
                </Button>
              </div>
            ) : null}
            <Checkbox
              label="Consider space between bundles as free"
              checked={cableSpacingField.considerBundleSpacingAsFree}
              onChange={(_, data) => {
                if (typeof data.checked === 'boolean') {
                  const checked = data.checked;
                  const label = 'Consider space between bundles as free';
                  confirm({
                    label,
                    before: displayValue(cableSpacingField.considerBundleSpacingAsFree),
                    after: displayValue(checked),
                    apply: () => void save('considerBundleSpacingAsFree', label, () => cableSpacingField.onToggleConsiderBundleSpacingAsFree(checked)),
                  });
                }
              }}
              disabled={!isAdmin || cableSpacingField.saving}
            />
            <Checkbox
              label="Require minimum tray free space when routing"
              checked={cableSpacingField.autoRerouteForFreeSpace}
              aria-describedby={rerouteHelpId}
              onChange={(_, data) => {
                if (typeof data.checked === 'boolean') {
                  const checked = data.checked;
                  const label = 'Require minimum tray free space when routing';
                  confirm({
                    label,
                    before: displayValue(cableSpacingField.autoRerouteForFreeSpace),
                    after: displayValue(checked),
                    apply: () => void save('autoRerouteForFreeSpace', label, () => cableSpacingField.onToggleAutoRerouteForFreeSpace(checked)),
                  });
                }
              }}
              disabled={!isAdmin || cableSpacingField.saving || (
                cableSpacingField.minFreeSpaceCurrent === null && !cableSpacingField.autoRerouteForFreeSpace
              )}
            />
            <Caption1 id={rerouteHelpId}>
              Cable routing balances tray loading even when this option is off.{' '}
              {cableSpacingField.minFreeSpaceCurrent === null
                ? 'Set and save the minimum tray free space before enabling this restriction.'
                : `When enabled, uses the project's minimum free space (${cableSpacingField.minFreeSpaceCurrent}%) with a tolerance of 3 percentage points (${Math.max(0, cableSpacingField.minFreeSpaceCurrent - 3)}% accepted).`}
              {' '}With this restriction enabled, if no compliant route is available, the affected cable remains unrouted and other cables continue calculating.
            </Caption1>
          </div>
          {cableCategoryCards.map((card) => {
            const currentMaxRows = card.displayMaxRows.toLocaleString();
            const currentMaxColumns = card.displayMaxColumns.toLocaleString();
            const currentBundleSpacing = card.displayBundleSpacing;
            const currentTrefoilDisplay = card.showTrefoil
              ? card.displayTrefoil === null
                ? 'Not specified'
                : card.displayTrefoil
                  ? 'Enabled'
                  : 'Disabled'
              : null;
            const currentTrefoilSpacingDisplay =
              card.allowTrefoilSpacing && card.displayTrefoilSpacing !== null
                ? card.displayTrefoilSpacing
                  ? 'Enabled'
                  : 'Disabled'
                : null;
            const currentPhaseRotationDisplay =
              card.allowPhaseRotation && card.displayPhaseRotation !== null
                ? card.displayPhaseRotation
                  ? 'Enabled'
                  : 'Disabled'
                : null;

            return (
              <div key={card.key} className={styles.numericField}>
                <Body1 className={styles.numericFieldLabel}>{card.label}</Body1>
                <Caption1>Current max rows</Caption1>
                <Body1>{currentMaxRows}</Body1>
                <Caption1>Current max columns</Caption1>
                <Body1>{currentMaxColumns}</Body1>
                <Caption1>Current space between bundles</Caption1>
                <Body1>{currentBundleSpacing}</Body1>
                {card.showTrefoil ? (
                  <>
                    <Caption1>Trefoil</Caption1>
                    <Body1>{currentTrefoilDisplay}</Body1>
                    {card.allowTrefoilSpacing ? (
                      <>
                        <Caption1>Space between trefoil bundles</Caption1>
                        <Body1>{currentTrefoilSpacingDisplay ?? 'Not specified'}</Body1>
                      </>
                    ) : null}
                    {card.allowPhaseRotation ? (
                      <>
                        <Caption1>Phase rotation</Caption1>
                        <Body1>{currentPhaseRotationDisplay ?? 'Not specified'}</Body1>
                      </>
                    ) : null}
                  </>
                ) : null}
                {isAdmin ? (
                  <>
                    <Field
                      className={styles.numericFieldInput}
                      label="Max rows"
                      validationState={card.errors.maxRows ? 'error' : undefined}
                      validationMessage={card.errors.maxRows}
                    >
                      <Input
                        value={card.inputMaxRows}
                        onChange={(_, data) => card.onMaxRowsChange(data.value)}
                        disabled={card.saving}
                        inputMode="numeric"
                        type="number"
                        min={1}
                        max={1000}
                        step="1"
                        size="small"
                      />
                    </Field>
                    <Field
                      className={styles.numericFieldInput}
                      label="Max columns"
                      validationState={card.errors.maxColumns ? 'error' : undefined}
                      validationMessage={card.errors.maxColumns}
                    >
                      <Input
                        value={card.inputMaxColumns}
                        onChange={(_, data) => card.onMaxColumnsChange(data.value)}
                        disabled={card.saving}
                        inputMode="numeric"
                        type="number"
                        min={1}
                        max={1000}
                        step="1"
                        size="small"
                      />
                    </Field>
                    <Field className={styles.numericFieldInput} label="Space between bundles">
                      <Dropdown
                        value={card.inputBundleSpacing ?? ''}
                        placeholder="Not specified"
                        selectedOptions={card.inputBundleSpacing ? [card.inputBundleSpacing] : []}
                        onOptionSelect={(_, data) => {
                          const optionValue =
                            typeof data.optionValue === 'string' && data.optionValue !== ''
                              ? (data.optionValue as CableBundleSpacing)
                              : null;
                          card.onBundleSpacingChange(optionValue);
                        }}
                        disabled={card.saving}
                      >
                        <Option value="">Not specified</Option>
                        <Option value="0">0</Option>
                        <Option value="1D">1D</Option>
                        <Option value="2D">2D</Option>
                      </Dropdown>
                    </Field>
                    {card.showTrefoil ? (
                      <Checkbox
                        label="Trefoil"
                        checked={card.inputTrefoil}
                        onChange={(_, data) => card.onTrefoilChange(Boolean(data.checked))}
                        disabled={card.saving}
                      />
                    ) : null}
                    {card.allowTrefoilSpacing && card.inputTrefoil ? (
                      <Checkbox
                        label="Space between trefoil bundles"
                        checked={card.inputTrefoilSpacing}
                        onChange={(_, data) => card.onTrefoilSpacingChange(Boolean(data.checked))}
                        disabled={card.saving}
                      />
                    ) : null}
                    {card.allowPhaseRotation && card.inputTrefoil ? (
                      <Checkbox
                        label="Apply phase rotation"
                        checked={card.inputPhaseRotation}
                        onChange={(_, data) => card.onPhaseRotationChange(Boolean(data.checked))}
                        disabled={card.saving}
                      />
                    ) : null}
                    {card.errors.general ? (
                      <Body1 className={styles.errorText}>{card.errors.general}</Body1>
                    ) : null}
                    <div className={styles.numericFieldControls}>
                      <Button
                        appearance="primary"
                        size="small"
                        onClick={() => void save(card.key, card.label, card.onSave)}
                        disabled={card.saving}
                      >
                        {card.saving ? 'Saving...' : 'Save'}
                      </Button>
                    </div>
                  </>
                ) : null}
              </div>
            );
          })}
        </div>

        {/* Custom Bundle Size Ranges Section */}
        {isAdmin ? (
          <div className={styles.variablesIntro} style={{ marginTop: '1.5rem' }}>
            <Caption1>Custom bundle size ranges</Caption1>
            <Body1 style={{ marginBottom: '1rem' }}>
              Define custom cable diameter ranges for grouping cables into bundles. When defined,
              these ranges replace the default bundle size ranges for all trays in this project.
            </Body1>
            <div className={styles.numericFieldsRow}>
              {CABLE_CATEGORY_ORDER.map((key) => {
                const config = CABLE_CATEGORY_CONFIG[key];
                const ranges = customBundleRanges.formState[key];
                const error = customBundleRanges.errors[key];

                return (
                  <div key={key} className={styles.numericField}>
                    <Body1 className={styles.numericFieldLabel}>{config.label}</Body1>
                    {ranges.length === 0 ? (
                      <Body1
                        style={{ fontSize: '0.875rem', color: tokens.colorNeutralForeground3 }}
                      >
                        No custom ranges. Default diameter ranges will be used.
                      </Body1>
                    ) : (
                      ranges.map((range) => (
                        <div
                          key={range.id}
                          style={{
                            display: 'flex',
                            flexWrap: 'wrap',
                            alignItems: 'center',
                            gap: '0.5rem',
                            marginBottom: '0.5rem',
                          }}
                        >
                          <Input
                            style={{ width: '80px' }}
                            value={range.min}
                            type="number"
                            placeholder="Min"
                            aria-label={`${config.label} bundle minimum diameter`}
                            min={0}
                            step={0.1}
                            disabled={customBundleRanges.saving}
                            onChange={(_, data) =>
                              customBundleRanges.onChangeRange(key, range.id, 'min', data.value)
                            }
                          />
                          <span style={{ fontSize: '0.875rem' }}>to</span>
                          <Input
                            style={{ width: '80px' }}
                            value={range.max}
                            type="number"
                            placeholder="Max"
                            aria-label={`${config.label} bundle maximum diameter`}
                            min={0}
                            step={0.1}
                            disabled={customBundleRanges.saving}
                            onChange={(_, data) =>
                              customBundleRanges.onChangeRange(key, range.id, 'max', data.value)
                            }
                          />
                          <span style={{ fontSize: '0.875rem' }}>mm</span>
                          <Button
                            appearance="subtle"
                            size="small"
                            disabled={customBundleRanges.saving}
                            onClick={() => customBundleRanges.onRemoveRange(key, range.id)}
                          >
                            Remove
                          </Button>
                        </div>
                      ))
                    )}
                    {error ? (
                      <Body1 className={styles.errorText} style={{ marginBottom: '0.5rem' }}>
                        {error}
                      </Body1>
                    ) : null}
                    <Button
                      appearance="outline"
                      size="small"
                      disabled={customBundleRanges.saving}
                      onClick={() => customBundleRanges.onAddRange(key)}
                    >
                      Add bundle
                    </Button>
                  </div>
                );
              })}
            </div>
            <div className={styles.numericFieldControls} style={{ marginTop: '1rem' }}>
              <Button
                appearance="secondary"
                size="small"
                disabled={customBundleRanges.saving || !customBundleRanges.hasChanges}
                onClick={() => customBundleRanges.onReset()}
              >
                Reset
              </Button>
              <Button
                appearance="primary"
                size="small"
                disabled={customBundleRanges.saving || !customBundleRanges.hasChanges}
                onClick={() => void save('ranges', 'Custom bundle size ranges', customBundleRanges.onSave)}
              >
                {customBundleRanges.saving ? 'Saving...' : 'Save bundle ranges'}
              </Button>
            </div>
          </div>
        ) : null}
      </div>
      </div></div>
      <div hidden={hidden('Length calculation')}><div className={styles.tabPanel}>
        <h3>Length calculation</h3>
        <Body1>Changes affect future Path Finder length calculations. Review the calculated lengths before updating Design lengths.</Body1>
        {numberFields('secondaryTrayLength', 'additionalBendingPercent', 'endConnectionLength')}
      <div className={styles.panel}>
        <Caption1>Automatic cable length calculation</Caption1>
        <Body1><strong>Path Finder calculated length</strong></Body1>
        <Body1>
          Auto calculated length [m] shows the latest successful checked Path Finder result.
          It is read-only and uses the model geometry and the project allowances below.
        </Body1>
        <Body1>
          ceil((max(0, Geometric length − flagged From/To approach lengths) + Secondary tray
          length × number of flagged approaches + For end connection) × (1 + Additional % for
          bending / 100))
        </Body1>
        <Body1>
          Current Path Finder values: SECONDARY trigger distance {project.secondaryTriggerDistance ?? 2} m;
          {' '}SECONDARY length {project.secondaryTrayLength === null ? 'Not specified' : `${formatNumeric(project.secondaryTrayLength)} m`};
          {' '}end connection reserve {formatNumeric(project.endConnectionLength)} m;
          {' '}bending allowance {formatNumeric(project.additionalBendingPercent)}%.
        </Body1>
        <Caption1>
          Each flagged approach is replaced by SECONDARY. The end connection reserve is added
          once before the percentage, then the result is rounded up. Measured connection gaps
          are already included in geometric length and are not added again. Connection gap
          controls which gaps can be connected.
        </Caption1>
        <Caption1>
          A direct SECONDARY connection uses the actual 3D From/To distance, then adds For end
          connection once before Additional % for bending and rounds up. Secondary tray length
          does not replace this direct distance.
        </Caption1>
        <Caption1>
          Existing Design length remains manually editable and changes from Path Finder only
          after Review → Apply. When both Routing and Design length are empty, the confirmed
          shared-location Save may fill them automatically after successful checks. Pending,
          blocked or outdated calculations are shown beside the retained Auto length.
        </Caption1>
      </div>
      </div></div>
      <div hidden={hidden('Tray calculation')}><div className={styles.tabPanel}>
        <h3>Tray calculation</h3>
        <Body1>Support spacing, weight and the safety factor affect tray loads. Check the affected tray calculations and reports after saving.</Body1>
        {numberFields('supportDistance', 'supportWeight', 'trayLoadSafetyFactor')}
      {supportDistanceOverrides.length > 0 ? (
        <div className={styles.panel}>
          <Caption1>Distance between supports by tray type</Caption1>
          <div className={styles.numericFieldsRow}>
            {supportDistanceOverrides.map((override) => {
              const hasDistanceOverride = override.currentDistance !== null;
              const distanceDisplay = hasDistanceOverride
                ? `${formatNumeric(override.currentDistance)} m`
                : override.defaultValue !== null
                  ? `Default (${formatNumeric(override.defaultValue)} m)`
                  : 'Not specified';
              const supportDisplay = override.currentSupportType ?? 'Not specified';
              const trayWidthDisplay =
                override.trayWidthMm !== null
                  ? `${override.trayWidthMm.toLocaleString()} mm`
                  : 'Not recorded';
              const supportPlaceholder = override.supportsLoading
                ? 'Loading supports...'
                : override.supportOptions.length > 0
                  ? 'Select support'
                  : override.trayWidthMm !== null && !override.hasWidthConflict
                    ? 'No matching supports'
                    : 'No supports available';
              const dropdownDisabled = override.saving || override.supportsLoading;
              const selectedOption = override.selectedSupportId ?? '';

              return (
                <div key={override.trayType} className={styles.numericField}>
                  <Body1 className={styles.numericFieldLabel}>{override.trayType}</Body1>
                  <Caption1>Current distance</Caption1>
                  <Body1>{distanceDisplay}</Body1>
                  <Caption1>Current support</Caption1>
                  <Body1>
                    {supportDisplay}
                    {override.selectedSupportMissing ? ' (not in catalogue)' : ''}
                  </Body1>
                  <Caption1>Tray width</Caption1>
                  <Body1>
                    {trayWidthDisplay}
                    {override.hasWidthConflict ? ' (multiple widths detected)' : ''}
                  </Body1>
                  {override.supportOptions.length === 0 && !override.supportsLoading ? (
                    <Caption1>
                      {override.trayWidthMm !== null && !override.hasWidthConflict
                        ? 'No supports with matching length were found.'
                        : 'No supports available.'}
                    </Caption1>
                  ) : null}
                  {isAdmin ? (
                    <div className={styles.numericFieldControls}>
                      <Field
                        className={styles.numericFieldInput}
                        label="Override distance [m]"
                        validationState={override.error ? 'error' : undefined}
                        validationMessage={override.error}
                      >
                        <Input
                          value={override.input}
                          onChange={(_, data) => override.onInputChange(data.value)}
                          disabled={override.saving}
                          inputMode="decimal"
                          type="number"
                          step="0.1"
                          min={0}
                          size="small"
                        />
                      </Field>
                      <Field className={styles.numericFieldInput} label="Select support">
                        <Dropdown
                          value={override.selectedSupportLabel}
                          placeholder={supportPlaceholder}
                          selectedOptions={[selectedOption]}
                          onOptionSelect={(_, data) => {
                            const optionValue =
                              typeof data.optionValue === 'string' ? data.optionValue : null;
                            override.onSupportChange(
                              optionValue && optionValue !== '' ? optionValue : null,
                            );
                          }}
                          disabled={dropdownDisabled}
                        >
                          <Option value="" text="None (use default support)">
                            None (use default support)
                          </Option>
                          {override.selectedSupportId &&
                          override.selectedSupportId !== '' &&
                          !override.supportOptions.some(
                            (support) => support.id === override.selectedSupportId,
                          ) ? (
                            <Option
                              value={override.selectedSupportId}
                              text={override.selectedSupportLabel}
                            >
                              {override.selectedSupportLabel}
                            </Option>
                          ) : null}
                          {override.supportOptions.map((support) => {
                            const label =
                              support.lengthMm !== null
                                ? `${support.type} - ${support.lengthMm.toLocaleString()} mm`
                                : support.type;

                            return (
                              <Option key={support.id} value={support.id} text={label}>
                                {label}
                              </Option>
                            );
                          })}
                        </Dropdown>
                      </Field>
                      <Button
                        appearance="primary"
                        size="small"
                        onClick={() => void save('support:' + override.trayType, override.trayType + ' support', override.onSave)}
                        disabled={supportDistanceOverrides.some(row => row.saving)}
                      >
                        {override.saving ? 'Saving...' : 'Save'}
                      </Button>
                    </div>
                  ) : null}
                </div>
              );
            })}
          </div>
          {isAdmin ? (
            <Caption1 className={styles.supportOverridesNote}>
              Leave the distance empty and clear the support selection to use the defaults.
            </Caption1>
          ) : null}
          {supportsErrorMessage ? (
            <Body1 className={styles.errorText}>{supportsErrorMessage}</Body1>
          ) : null}
        </div>
      ) : null}
      {isAdmin ? <div className={styles.panel}>
        <Caption1>Tray report templates</Caption1>
        {policyDirty && <Body1>Save or discard your routing permissions and cable positioning edits before changing tray purposes.</Body1>}
        {purposeManagement ? <AddTrayPurpose management={purposeManagement} disabled={policyDirty || !canEditTrayTemplates || isSavingTrayTemplate || Boolean(purposeManagement?.busy)} /> : null}
        {trayTemplateRows.length === 0 ? (
          <Body1>No tray purposes found for this project.</Body1>
        ) : (
          <>
            <Body1>Assign a Word document from the Files tab to each tray purpose.</Body1>
            <div className={styles.tableContainer}>
              <table className={styles.table}>
                <thead>
                  <tr>
                    <th className={styles.tableHeadCell}>Tray purpose</th>
                    <th className={styles.tableHeadCell}>Tray report template</th>
                  </tr>
                </thead>
                <tbody>
                  {trayTemplateRows.map((row) => {
                    const currentError = trayTemplateErrors[row.purpose] ?? null;
                    const isSaving = trayTemplateSaving[row.purpose] ?? false;
                    const selectedOptionValue = row.selectedFileId ?? 'none';
                    const selectedLabel = row.selectedFileId
                      ? (row.selectedFileName ?? 'Selected file unavailable')
                      : 'No template selected';
                    const showMissingOption =
                      Boolean(row.selectedFileId) &&
                      !trayTemplateOptions.some((option) => option.id === row.selectedFileId);

                    return (
                      <tr key={row.purpose}>
                        <td className={styles.tableCell}>
                          {purposeManagement ? <TrayPurposeNameEditor name={row.purpose} management={purposeManagement} disabled={policyDirty || !canEditTrayTemplates || isSavingTrayTemplate || Boolean(purposeManagement?.busy)} /> : <Body1>{row.label}</Body1>}
                          {!row.selectedFileAvailable && row.selectedFileId ? (
                            <Caption1 className={styles.errorText}>
                              The selected file is no longer attached to this project.
                            </Caption1>
                          ) : null}
                        </td>
                        <td className={styles.tableCell}>
                          <Dropdown
                            aria-label={`Tray report template for ${row.label}`}
                            placeholder="Select template"
                            selectedOptions={[selectedOptionValue]}
                            value={selectedLabel}
                            disabled={!canEditTrayTemplates || isSavingTrayTemplate || Boolean(purposeManagement?.busy)}
                            onOptionSelect={(_, data) => {
                              const optionValue = data.optionValue;
                              if (!optionValue) {
                                return;
                              }
                              const nextValue = optionValue === 'none' ? null : optionValue;
                              if (nextValue === row.selectedFileId) {
                                return;
                              }
                              confirm({
                                label: 'Tray report template for ' + row.label,
                                before: selectedLabel,
                                after: trayTemplateOptions.find(option => option.id === nextValue)?.label ?? 'No template selected',
                                apply: () => void onTrayTemplateChange(row.purpose, nextValue),
                              });
                            }}
                          >
                            {showMissingOption && row.selectedFileId ? (
                              <Option key={`${row.purpose}-missing`} value={row.selectedFileId}>
                                {row.selectedFileName ?? 'Previously selected file'}
                              </Option>
                            ) : null}
                            <Option value="none">No template</Option>
                            {trayTemplateOptions.map((option) => (
                              <Option key={option.id} value={option.id}>
                                {option.label}
                              </Option>
                            ))}
                          </Dropdown>
                          {isSaving ? <Caption1>Saving...</Caption1> : null}
                          {currentError ? (
                            <Caption1 className={styles.errorText}>{currentError}</Caption1>
                          ) : null}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            {!canEditTrayTemplates ? (
              <Caption1 className={styles.supportOverridesNote}>
                Only administrators can change tray report templates.
              </Caption1>
            ) : trayTemplateOptions.length === 0 ? (
              <Caption1 className={styles.supportOverridesNote}>
                Upload a Word document in the Files tab to enable selection.
              </Caption1>
            ) : null}
          </>
        )}
      </div> : null}
      </div></div>
      </>}
      {assistant}
      {settings && <div hidden={hidden('General')}>
      <Accordion collapsible defaultOpenItems={[]} key={project.id}>
        <AccordionItem value="change-tracker" className={styles.panel}>
          <AccordionHeader>Change tracker</AccordionHeader>
          <AccordionPanel>
            <ChangeLogTable
              entries={project.changeLog}
              label="Change tracker"
              fileName={`project-${project.projectNumber}-change-log`}
              canExport={canExport}
            />
          </AccordionPanel>
        </AccordionItem>
      </Accordion>
      </div>}
    </div>
    </DraftContext.Provider>
  );
};
