import { useSettingsWrite, type ReloadSettings, type SaveResult } from './useSettingsWrite';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { ApiError, Project } from '@/api/client';
import {
  formatDecimalInputValue,
  limitDecimalInput,
  parseNumberInput,
  roundToDecimalPlaces
} from '../../ProjectDetails.utils';

type ShowToast = (props: {
  intent: 'success' | 'error' | 'warning' | 'info';
  title: string;
  body?: string;
}) => void;

type UpdatableNumericProjectField =
  | 'connectionGap'
  | 'secondaryTrayLength'
  | 'supportDistance'
  | 'supportWeight'
  | 'additionalBendingPercent'
  | 'endConnectionLength'
  | 'trayLoadSafetyFactor';

type NumericFieldLabelMap = Record<UpdatableNumericProjectField, string>;

export const NUMERIC_FIELD_LABELS: NumericFieldLabelMap = {
  connectionGap: 'Connection gap',
  secondaryTrayLength: 'Secondary tray length',
  supportDistance: 'Default distance between supports',
  supportWeight: 'Support weight',
  additionalBendingPercent: 'Additional % for bending',
  endConnectionLength: 'For end connection',
  trayLoadSafetyFactor: 'Tray load safety factor'
};

const FIELD_DECIMAL_PLACES: Record<UpdatableNumericProjectField, number> = {
  connectionGap: 3,
  secondaryTrayLength: 1,
  supportDistance: 1,
  supportWeight: 1,
  additionalBendingPercent: 1,
  endConnectionLength: 1,
  trayLoadSafetyFactor: 0
};

type UseProjectNumericFieldParams = {
  project: Project | null;
  field: UpdatableNumericProjectField;
  token: string | null;
  isAdmin: boolean;
  showToast: ShowToast;
  reloadProject: ReloadSettings;
};

export type NumericFieldController = {
  input: string;
  error: string | null;
  saving: boolean;
  decimals: number;
  onInputChange: (value: string) => void;
  onSave: () => Promise<SaveResult>;
};

export const useProjectNumericField = ({
  project,
  field,
  token,
  isAdmin,
  showToast,
  reloadProject
}: UseProjectNumericFieldParams): NumericFieldController => {
  const writeSettings = useSettingsWrite(project?.id, token, isAdmin, reloadProject, showToast);
  const [input, setInput] = useState<string>('');
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState<boolean>(false);
  const decimals = FIELD_DECIMAL_PLACES[field] ?? 1;

  const persisted = project?.[field];
  useEffect(() => {
    setInput(persisted == null ? '' : formatDecimalInputValue(persisted, decimals));
    setError(null);
    setSaving(false);
  }, [project?.id, token, isAdmin, field, decimals, persisted]);

  const onInputChange = useCallback(
    (value: string) => {
      const nextValue = limitDecimalInput(value, decimals);
      setInput(nextValue);
      setError(null);
    },
    [decimals]
  );

  const onSave = useCallback(async () => {
    const label = NUMERIC_FIELD_LABELS[field];

    if (!project || !token) {
      showToast({
        intent: 'error',
        title: 'Sign-in required',
        body: `You need to be signed in to update the ${label.toLowerCase()}.`
      });
      return;
    }

    if (!isAdmin) {
      showToast({
        intent: 'error',
        title: 'Administrator access required',
        body: `Only administrators can update the ${label.toLowerCase()}.`
      });
      return;
    }

    const parsed = parseNumberInput(input);
    if (parsed.error) {
      setError(parsed.error);
      return;
    }

    if (
      (field === 'connectionGap' || field === 'additionalBendingPercent' || field === 'endConnectionLength') &&
      parsed.numeric === null
    ) {
      setError(field === 'connectionGap' ? 'Enter a connection gap greater than 0 and no more than 100 metres.' : 'Enter a value of 0 or greater.');
      return;
    }

    const nextValue =
      parsed.numeric !== null
        ? roundToDecimalPlaces(parsed.numeric, decimals)
        : null;
    if (field === 'connectionGap' && (nextValue === null || nextValue <= 0 || nextValue > 100)) {
      setError('Enter a connection gap greater than 0 and no more than 100 metres.');
      return;
    }
    const currentValue = project[field];

    if (currentValue === nextValue) {
      setError('No changes to save.');
      return;
    }

    setSaving(true);
    setError(null);

    try {
      const result = await writeSettings({
        [field]: nextValue
      });
      if (result !== 'saved') return result;
      showToast({
        intent: 'success',
        title: `${label} updated`
      });
      return result;
    } catch (error) {
      console.error(`Failed to update ${field}`, error);
      const message =
        error instanceof ApiError
          ? error.message
          : `Failed to update ${label.toLowerCase()}.`;
      setError(message);
      showToast({
        intent: 'error',
        title: 'Update failed',
        body: message
      });
    } finally {
      setSaving(false);
    }
  }, [decimals, field, input, isAdmin, project, writeSettings, showToast, token]);

  return useMemo(
    () => ({
      input,
      error,
      saving,
      decimals,
      onInputChange,
      onSave
    }),
    [decimals, error, input, onInputChange, onSave, saving]
  );
};
