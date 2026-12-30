import {
  CABLE_MTO_OPTIONS,
  type ApiErrorPayload,
  type Cable,
  type CableInput,
  type CableType,
  type CableTypeInput,
  type Tray,
  type TrayInput,
} from '@/api/client';

import { parseNumberInput, toNullableString } from './ProjectDetails.utils';
import { isBlankCableRouting } from '../../shared/cableRoutingControl';

export const CABLE_TYPES_PER_PAGE = 10;
export const CABLE_LIST_PER_PAGE = 10;
export const CABLE_LIST_PAGE_SIZE_OPTIONS = [10, 25, 50, 100] as const;
export const TRAYS_PER_PAGE = 10;
export const PROJECT_FILES_PER_PAGE = 10;

export type ProjectDetailsTab =
  | 'details'
  | 'settings'
  | 'locator'
  | 'cables'
  | 'cable-list'
  | 'equipment'
  | 'routings-viewer'
  | 'pathfinder'
  | 'trays'
  | 'roxtec'
  | 'files'
  | 'cable-report'
  | 'change-orders'
  | 'internal-ncrs';

export type CableTypeFormState = {
  name: string;
  purpose: string;
  material: string;
  description: string;
  manufacturer: string;
  partNo: string;
  remarks: string;
  diameterMm: string;
  weightKgPerM: string;
  minimumOrderQuantity: string;
  orderMeasurement: 'pcs' | 'pack' | 'meters';
  packaging: 'm' | 'Package' | 'Box' | 'Drum' | 'pcs';
  unitPrice: string;
  source: string;
};

export type CableTypeFormErrors = Partial<Record<keyof CableTypeFormState, string>> & {
  general?: string;
};

export const emptyCableTypeForm: CableTypeFormState = {
  name: '',
  purpose: '',
  material: '',
  description: '',
  manufacturer: '',
  partNo: '',
  remarks: '',
  diameterMm: '',
  weightKgPerM: '',
  minimumOrderQuantity: '1',
  orderMeasurement: 'meters',
  packaging: 'm',
  unitPrice: '0',
  source: '',
};

export const toCableTypeFormState = (cableType: CableType): CableTypeFormState => ({
  name: cableType.name,
  purpose: cableType.purpose ?? '',
  material: '',
  description: '',
  manufacturer: '',
  partNo: '',
  remarks: '',
  diameterMm: cableType.diameterMm !== null ? String(cableType.diameterMm) : '',
  weightKgPerM: cableType.weightKgPerM !== null ? String(cableType.weightKgPerM) : '',
  minimumOrderQuantity: '1',
  orderMeasurement: 'meters',
  packaging: 'm',
  unitPrice: '0',
  source: '',
});

export const parseCableTypeApiErrors = (payload: ApiErrorPayload): CableTypeFormErrors => {
  if (typeof payload === 'string') {
    return { general: payload };
  }

  const fieldErrors = Object.entries(payload.fieldErrors ?? {}).reduce<CableTypeFormErrors>(
    (acc, [field, messages]) => {
      if (messages.length > 0 && field in emptyCableTypeForm) {
        acc[field as keyof CableTypeFormState] = messages[0];
      }
      return acc;
    },
    {},
  );

  const generalMessage = payload.formErrors?.[0];
  if (generalMessage) {
    fieldErrors.general = generalMessage;
  }

  return fieldErrors;
};

export const buildCableTypeInput = (
  values: CableTypeFormState,
): {
  input: CableTypeInput;
  errors: CableTypeFormErrors;
} => {
  const errors: CableTypeFormErrors = {};

  const name = values.name.trim();
  if (name === '') {
    errors.name = 'Name is required';
  }

  const diameterResult = parseNumberInput(values.diameterMm);
  if (diameterResult.error) {
    errors.diameterMm = diameterResult.error;
  }

  const weightResult = parseNumberInput(values.weightKgPerM);
  if (weightResult.error) {
    errors.weightKgPerM = weightResult.error;
  }

  const input: CableTypeInput = {
    name,
    purpose: (() => {
      const trimmed = values.purpose.trim();
      return trimmed === '' ? null : trimmed;
    })(),
    diameterMm: diameterResult.numeric,
    weightKgPerM: weightResult.numeric,
  };

  return { input, errors };
};

export const buildMaterialCableTypeInput = (
  values: CableTypeFormState,
): {
  input: {
    name: string;
    purpose: string | null;
    material: string | null;
    description: string | null;
    manufacturer: string | null;
    partNo: string | null;
    remarks: string | null;
    diameterMm: number | null;
    weightKgPerM: number | null;
    minimumOrderQuantity: number;
    orderMeasurement: 'pcs' | 'pack' | 'meters';
    packaging: 'm' | 'Package' | 'Box' | 'Drum' | 'pcs';
    unitPrice: number;
    source: string | null;
  };
  errors: CableTypeFormErrors;
} => {
  const { input, errors } = buildCableTypeInput(values);
  const minimumOrderResult = parseNumberInput(values.minimumOrderQuantity);
  const unitPriceResult = parseNumberInput(values.unitPrice);
  if (
    minimumOrderResult.error ||
    minimumOrderResult.numeric === null ||
    minimumOrderResult.numeric <= 0
  ) {
    errors.minimumOrderQuantity = 'Minimum order quantity must be greater than zero';
  }
  if (unitPriceResult.error || unitPriceResult.numeric === null) {
    errors.unitPrice = 'Price must be a non-negative number';
  }

  return {
    input: {
      name: input.name,
      purpose: input.purpose ?? null,
      material: toNullableString(values.material),
      description: toNullableString(values.description),
      manufacturer: toNullableString(values.manufacturer),
      partNo: toNullableString(values.partNo),
      remarks: toNullableString(values.remarks),
      diameterMm: input.diameterMm ?? null,
      weightKgPerM: input.weightKgPerM ?? null,
      minimumOrderQuantity: minimumOrderResult.numeric ?? 1,
      orderMeasurement: values.orderMeasurement,
      packaging: values.packaging,
      unitPrice: unitPriceResult.numeric ?? 0,
      source: toNullableString(values.source),
    },
    errors,
  };
};

export type TrayFormState = {
  name: string;
  type: string;
  purpose: string;
  widthMm: string;
  heightMm: string;
  lengthMm: string;
};

export type TrayFormErrors = Partial<Record<keyof TrayFormState, string>> & {
  general?: string;
};

export const emptyTrayForm: TrayFormState = {
  name: '',
  type: '',
  purpose: '',
  widthMm: '',
  heightMm: '',
  lengthMm: '',
};

export const toTrayFormState = (tray: Tray): TrayFormState => ({
  name: tray.name,
  type: tray.type ?? '',
  purpose: tray.purpose ?? '',
  widthMm: tray.widthMm !== null ? String(tray.widthMm) : '',
  heightMm: tray.heightMm !== null ? String(tray.heightMm) : '',
  lengthMm: tray.lengthMm !== null ? String(tray.lengthMm) : '',
});

export const parseTrayApiErrors = (payload: ApiErrorPayload): TrayFormErrors => {
  if (typeof payload === 'string') {
    return { general: payload };
  }

  const fieldErrors: TrayFormErrors = {};

  for (const [field, messages] of Object.entries(payload.fieldErrors ?? {})) {
    if (messages.length === 0) {
      continue;
    }
    if (field in emptyTrayForm) {
      fieldErrors[field as keyof TrayFormState] = messages[0];
    }
  }

  const generalMessage = payload.formErrors?.[0];
  if (generalMessage) {
    fieldErrors.general = generalMessage;
  }

  return fieldErrors;
};

export const buildTrayInput = (
  values: TrayFormState,
): {
  input: TrayInput;
  errors: TrayFormErrors;
} => {
  const errors: TrayFormErrors = {};

  const name = values.name.trim();
  if (name === '') {
    errors.name = 'Name is required';
  }

  const typeValue = values.type.trim();
  if (typeValue === '') {
    errors.type = 'Type is required';
  }
  const type = typeValue === '' ? null : typeValue;
  const purpose = toNullableString(values.purpose);
  const widthResult = parseNumberInput(values.widthMm);
  if (widthResult.error) {
    errors.widthMm = widthResult.error;
  }
  const heightResult = parseNumberInput(values.heightMm);
  if (heightResult.error) {
    errors.heightMm = heightResult.error;
  }
  const lengthResult = parseNumberInput(values.lengthMm);
  if (lengthResult.error) {
    errors.lengthMm = lengthResult.error;
  }

  const input: TrayInput = {
    name,
    type,
    purpose,
    widthMm: widthResult.numeric,
    heightMm: heightResult.numeric,
    lengthMm: lengthResult.numeric,
  };

  return { input, errors };
};

export type CableFormState = {
  cableId: string;
  revision: string;
  mto: string;
  tag: string;
  cableTypeId: string;
  fromLocation: string;
  toLocation: string;
  routing: string;
  remarks?: string;
  initialRouting?: string;
  initialManualRouting?: string;
  initialManualRoutingProtected?: string;
  delivery: string;
  designLength: string;
  installLength?: string;
  pullDate?: string;
  connectedFrom?: string;
  connectedTo?: string;
  tested?: string;
  manualRoutingProtected?: string;
  executionLocked?: string;
  executionUnlockReason?: string;
  expectedCableWriteRevision?: string;
  expectedRoutingControlRevision?: string;
};

export type CableFormErrors = Partial<Record<keyof CableFormState, string>> & {
  general?: string;
};

export const emptyCableForm: CableFormState = {
  cableId: '',
  revision: '',
  mto: '',
  tag: '',
  cableTypeId: '',
  fromLocation: '',
  toLocation: '',
  routing: '',
  remarks: '',
  delivery: '',
  designLength: '',
  installLength: '',
  pullDate: '',
  connectedFrom: '',
  connectedTo: '',
  tested: '',
  manualRoutingProtected: 'false',
  executionUnlockReason: '',
};

export const toCableFormState = (cable: Cable): CableFormState => ({
  cableId: String(cable.cableId),
  revision: cable.revision ?? '',
  mto: cable.mto ?? '',
  tag: cable.tag ?? '',
  cableTypeId: cable.cableTypeId,
  fromLocation: cable.fromLocation ?? '',
  toLocation: cable.toLocation ?? '',
  routing: cable.routingControl
    ? (cable.routingControl.manualRouting ?? '')
    : (cable.routing ?? ''),
  remarks: cable.remarks ?? '',
  delivery: cable.delivery ?? '',
  designLength: cable.designLength !== null ? String(cable.designLength) : '',
  installLength: cable.installLength != null ? String(cable.installLength) : '',
  pullDate: cable.pullDate?.slice(0, 10) ?? '',
  connectedFrom: cable.connectedFrom?.slice(0, 10) ?? '',
  connectedTo: cable.connectedTo?.slice(0, 10) ?? '',
  tested: cable.tested?.slice(0, 10) ?? '',
  manualRoutingProtected: String(cable.routingControl?.manualProtected ?? Boolean(cable.routing)),
  executionLocked: String(cable.routingControl?.executionLocked ?? false),
  executionUnlockReason: '',
  expectedCableWriteRevision: cable.cableWriteRevision,
  expectedRoutingControlRevision: cable.routingControlRevision,
});

export const toCableEditFormState = (cable: Cable): CableFormState => {
  const form = toCableFormState(cable);
  const usedRouting = cable.routing ?? form.routing;
  return {
    ...form,
    routing: usedRouting,
    initialRouting: usedRouting,
    initialManualRouting: form.routing,
    initialManualRoutingProtected: form.manualRoutingProtected,
  };
};

/** Shared by Details, edit dialogs and inline edits: typing a route expresses manual intent. */
export function changeCableFormField(
  values: CableFormState,
  field: keyof CableFormState,
  value: string,
): CableFormState {
  return {
    ...values,
    [field]: value,
    ...(field === 'routing' && value !== values.routing
      ? { manualRoutingProtected: String(!isBlankCableRouting(value)) }
      : {}),
  };
}

export const parseCableFormErrors = (payload: ApiErrorPayload): CableFormErrors => {
  if (typeof payload === 'string') {
    return { general: payload };
  }

  const fieldErrors: CableFormErrors = {};

  for (const [field, messages] of Object.entries(payload.fieldErrors ?? {})) {
    if (messages.length === 0) {
      continue;
    }
    if (field in emptyCableForm) {
      fieldErrors[field as keyof CableFormState] = messages[0];
    }
  }

  const generalMessage = payload.formErrors?.[0];
  if (generalMessage) {
    fieldErrors.general = generalMessage;
  }

  return fieldErrors;
};

export const buildCableInput = (
  values: CableFormState,
): {
  input: CableInput;
  errors: CableFormErrors;
} => {
  const errors: CableFormErrors = {};

  const cableIdValue = values.cableId.trim();
  let cableId: number | null = null;

  if (cableIdValue === '') {
    errors.cableId = 'Cable ID is required';
  } else {
    const parsedCableId = Number(cableIdValue);
    if (!Number.isFinite(parsedCableId) || !Number.isInteger(parsedCableId) || parsedCableId < 0) {
      errors.cableId = 'Cable ID must be a non-negative integer';
    } else {
      cableId = parsedCableId;
    }
  }

  const tag = values.tag.trim();
  if (tag === '') {
    errors.tag = 'Tag is required';
  }

  const cableTypeId = values.cableTypeId.trim();
  if (cableTypeId === '') {
    errors.cableTypeId = 'Cable type is required';
  }

  const normalize = (text: string): string => {
    const trimmed = text.trim();
    return trimmed === '' ? '' : trimmed;
  };

  const input: CableInput = {
    cableId: cableId ?? 0,
    revision: normalize(values.revision),
    mto: null,
    cableTypeId,
    tag,
    fromLocation: normalize(values.fromLocation),
    toLocation: normalize(values.toLocation),
    // Prefilling the used route must not turn an unchanged automatic/execution route
    // into a manual mutation when saving another field.
    routing: normalize(
      values.initialRouting !== undefined &&
        values.routing === values.initialRouting &&
        values.manualRoutingProtected === values.initialManualRoutingProtected
        ? (values.initialManualRouting ?? values.routing)
        : values.routing,
    ),
    remarks: toNullableString(values.remarks ?? ''),
    delivery: normalize(values.delivery),
  };
  if (isBlankCableRouting(input.routing)) input.routing = '';

  const normalizedMto = values.mto.trim();
  if (normalizedMto === '') {
    input.mto = null;
  } else if (CABLE_MTO_OPTIONS.includes(normalizedMto as (typeof CABLE_MTO_OPTIONS)[number])) {
    input.mto = normalizedMto as (typeof CABLE_MTO_OPTIONS)[number];
  } else {
    errors.mto = 'Select a valid MTO';
  }

  const designLengthValue = values.designLength.trim();
  if (designLengthValue !== '') {
    const parsed = Number(designLengthValue);
    if (!Number.isFinite(parsed) || !Number.isInteger(parsed) || parsed < 0) {
      errors.designLength = 'Design length must be a non-negative integer';
    } else {
      input.designLength = parsed;
    }
  } else {
    input.designLength = null;
  }

  if (values.manualRoutingProtected !== undefined)
    input.manualRoutingProtected =
      values.manualRoutingProtected === 'true' && !isBlankCableRouting(values.routing);
  if (values.expectedCableWriteRevision)
    input.expectedCableWriteRevision = values.expectedCableWriteRevision;
  if (values.expectedRoutingControlRevision)
    input.expectedRoutingControlRevision = values.expectedRoutingControlRevision;
  if (values.executionUnlockReason?.trim())
    input.executionUnlockReason = values.executionUnlockReason.trim();
  if (values.installLength !== undefined) {
    const text = values.installLength.trim(),
      length = text ? Number(text) : null;
    if (length !== null && (!Number.isFinite(length) || !Number.isInteger(length) || length < 0))
      errors.installLength = 'Install length must be a non-negative integer';
    else input.installLength = length;
  }
  for (const field of ['pullDate', 'connectedFrom', 'connectedTo', 'tested'] as const) {
    if (values[field] === undefined) continue;
    const text = values[field]!.trim();
    if (!text) {
      input[field] = null;
      continue;
    }
    const parsed = new Date(`${text}T00:00:00.000Z`);
    if (
      !/^\d{4}-\d{2}-\d{2}$/.test(text) ||
      !Number.isFinite(parsed.getTime()) ||
      parsed.toISOString().slice(0, 10) !== text
    )
      errors[field] = 'Enter a valid date';
    else input[field] = text;
  }

  return { input, errors };
};
