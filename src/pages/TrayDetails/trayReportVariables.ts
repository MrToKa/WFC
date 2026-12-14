import { definitions } from '../../../shared/reportVariables';
export const TRAY_REPORT_VARIABLES = [
  {
    id: 'tray-details:cables-weight-sum-formula',
    name: 'Individual cable unit masses summation [kg/m]',
    placeholder: '{{CABLEWEIGHTSUM}}',
  },
  {
    id: 'tray-details:occupied-width-formula',
    name: 'Occupied installation width calculation [mm]',
    placeholder: '{{OCCUPIEDWIDTHFORMULA}}',
  },
  { id: 'tray-details:reported-at', name: 'Report generated at', placeholder: '{{REPORTDATE}}' },
  {
    id: 'tray-details:tray-weight-per-meter',
    name: 'Tray weight excluding supports [kg/m]',
    placeholder: '{{TRAYOWNPERMETER}}',
  },
  {
    id: 'tray-details:span-mass',
    name: 'Cables plus tray mass [kg/m]',
    placeholder: '{{SPANMASS}}',
  },
  {
    id: 'tray-details:span-load-formula',
    name: 'Unfactored tray span load calculation [kN/m]',
    placeholder: '{{SPANLOADFORMULA}}',
  },
  {
    id: 'tray-details:design-load-formula',
    name: 'Design load calculation with safety allowance [kN/m]',
    placeholder: '{{DESIGNLOADFORMULA}}',
  },
  {
    id: 'tray-details:allowable-load-formula',
    name: 'Allowable load interpolation calculation [kN/m]',
    placeholder: '{{ALLOWABLELOADFORMULA}}',
  },
  {
    id: 'tray-details:load-utilization',
    name: 'Load capacity utilization [%]',
    placeholder: '{{LOADUTILIZATION}}',
  },
  {
    id: 'tray-details:load-utilization-formula',
    name: 'Load utilization calculation [%]',
    placeholder: '{{LOADUTILIZATIONFORMULA}}',
  },
  {
    id: 'tray-details:load-reserve',
    name: 'Remaining design load capacity [kN/m]',
    placeholder: '{{LOADRESERVE}}',
  },
  {
    id: 'tray-details:load-reserve-formula',
    name: 'Remaining design load capacity calculation [kN/m]',
    placeholder: '{{LOADRESERVEFORMULA}}',
  },
  {
    id: 'tray-details:load-reserve-percent',
    name: 'Remaining design load capacity [%]',
    placeholder: '{{LOADRESERVEPERCENT}}',
  },
  {
    id: 'tray-details:max-allowable-span',
    name: 'Maximum allowable span within curve range [m]',
    placeholder: '{{MAXALLOWABLESPAN}}',
  },
  {
    id: 'tray-details:load-verification',
    name: 'Load verification conclusion',
    placeholder: '{{LOADVERIFICATION}}',
  },
  {
    id: 'tray-details:load-range',
    name: 'Documented load curve span range [m]',
    placeholder: '{{LOADRANGE}}',
  },
  {
    id: 'tray-details:free-space-percent',
    name: 'Free width result [%]',
    placeholder: '{{FREEWIDTHRESULT}}',
  },
  {
    id: 'tray-details:free-space-verification',
    name: 'Free width verification against project limits',
    placeholder: '{{FREEWIDTHVERIFICATION}}',
  },
] as const;

export const TRAY_REPORT_PLACEHOLDERS: Record<string, string> = Object.fromEntries(
  definitions().filter(field => field.source !== 'Document').map(field => [field.id, field.token]),
);
