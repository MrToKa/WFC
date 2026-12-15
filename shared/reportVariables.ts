import { z } from 'zod';

// Immutable definitions. Increment this revision when changing a resolver or its format.
export const resolverRevision = 3;
const systemRows = [
  ['details:project-number', 'Project number', '{{PROJECTNUMBER}}', '', '', 'LV, MV'],
  ['details:project-name', 'Project name', '{{PROJECTNAME}}', '', '', 'LV, MV'],
  ['details:customer', 'Customer', '{{CUSTOMER}}', '', '', ''],
  ['details:current-user', 'Current user', '{{PREPAREDBY}}', '', '', 'LV, MV'],
  ['details:manager', 'Manager', '{{MANAGER}}', '', '', 'LV, MV'],
  ['details:cable-spacing', 'Cable spacing', '{{CABLESPACING}}', '', '', 'LV, MV'],
  [
    'details:bundle-spacing-free',
    'Bundle spacing counted as free space',
    '{{BUNDLESPACINGFREE}}',
    '',
    '',
    'LV, MV',
  ],
  ['details:min-free-space', 'Minimum tray free space', '{{MINFREEWIDTH}}', '', '', 'LV, MV'],
  ['details:max-free-space', 'Maximum tray free space', '{{MAXFREEWIDTH}}', '', '', 'LV, MV'],
  [
    'tray-details:occupied-width-with-spacing',
    'Occupied width with spacing',
    '{{OCCUPIEDWITHSPACINGMM}}',
    '',
    'mm',
    '',
  ],
  [
    'tray-details:occupied-width-without-spacing',
    'Occupied width without spacing',
    '{{OCCUPIEDWITHOUTSPACINGMM}}',
    '',
    'mm',
    '',
  ],
  [
    'tray-details:bundle-spacing-contribution',
    'Bundle spacing contribution',
    '{{BUNDLESPACINGMM}}',
    '',
    'mm',
    '',
  ],
  ['tray-details:central-free-gap', 'Central free gap', '{{CENTRALFREEGAPMM}}', '', 'mm', ''],
  ['tray-details:left-occupied-width', 'Left occupied width', '{{LEFTUSEDWIDTHMM}}', '', 'mm', ''],
  [
    'tray-details:right-occupied-width',
    'Right occupied width',
    '{{RIGHTUSEDWIDTHMM}}',
    '',
    'mm',
    '',
  ],
  ['tray-details:layout-overflow', 'Layout overflow', '{{LAYOUTOVERFLOWMM}}', '', 'mm', ''],
  ['tray-details:bottom-row-segments', 'Bottom row segments', '{{BOTTOMSEGMENTCOUNT}}', '', '', ''],
  [
    'tray-details:trefoil-clamps-enabled',
    'Trefoil clamps enabled',
    '{{TREFOILCLAMPSENABLED}}',
    '',
    '',
    '',
  ],
  [
    'tray-details:trefoil-clamp-spacing',
    'Trefoil clamp spacing',
    '{{TREFOILCLAMPSPACINGMM}}',
    '',
    'mm',
    '',
  ],
  ['tray-details:trefoil-groups', 'Trefoil groups', '{{TREFOILGROUPCOUNT}}', '', '', ''],
  ['tray-details:trefoil-clamp-count', 'Trefoil clamp count', '{{TREFOILCLAMPCOUNT}}', '', '', ''],
  [
    'tray-details:trefoil-clamp-weight',
    'Trefoil clamp weight',
    '{{TREFOILCLAMPWEIGHT}}',
    '',
    'kg',
    '',
  ],
  [
    'tray-details:trefoil-clamp-weight-per-metre',
    'Trefoil clamp weight per metre',
    '{{TREFOILCLAMPWEIGHTPERMETER}}',
    '',
    'kg/m',
    '',
  ],
  [
    'tray-details:trefoil-clamps-table',
    'Trefoil clamps table',
    '{{TREFOILCLAMPSTABLE}}',
    '',
    '',
    '',
  ],
  [
    'tray-details:length-calculated-at',
    'Length calculated at',
    '{{TRAYLENGTHCALCULATEDAT}}',
    '',
    '',
    '',
  ],
  [
    'tray-details:length-element-count',
    'Length element count',
    '{{TRAYLENGTHELEMENTCOUNT}}',
    '',
    '',
    '',
  ],
  ['tray-details:length-origin', 'Length origin', '{{TRAYLENGTHORIGIN}}', '', '', ''],
  ['tray-details:drawing-revision', 'Drawing revision', '{{TRAYDRAWINGREVISION}}', '', '', ''],
  ['tray-details:drawing-state', 'Drawing state', '{{TRAYDRAWINGSTATE}}', '', '', ''],
  ['tray-details:layout-version', 'Layout version', '{{TRAYLAYOUTVERSION}}', '', '', ''],
  ['tray-details:drawing-diagnostics', 'Drawing diagnostics', '{{TRAYDIAGNOSTICS}}', '', '', ''],
  ['tray-details:limit-span', 'Limit span', '{{LOADLIMITSPANM}}', '', 'm', ''],
  ['tray-details:name', 'Tray name', '{{TRAYNAME}}', '{TrayName}', '', 'LV, MV, Space'],
  ['tray-details:type', 'Tray type', '{{TRAYTYPE}}', '{TrayType}', '', 'LV, MV, Space'],
  ['tray-details:manufacturer', 'Tray manufacturer', '{{TRAYMANUFACTURER}}', '', '', 'LV, MV'],
  ['tray-details:purpose', 'Tray purpose', '{{TRAYPURPOSE}}', '{TrayPurpose}', '', 'LV, MV, Space'],
  ['tray-details:width', 'Tray width [mm]', '{{TRAYWIDTH}}', '{TrayWidth}', 'mm', 'LV, MV, Space'],
  [
    'tray-details:height',
    'Tray height [mm]',
    '{{TRAYHEIGHT}}',
    '{TrayHeight}',
    'mm',
    'LV, MV, Space',
  ],
  [
    'tray-details:length',
    'Tray length [mm]',
    '{{TRAYLENGTH}}',
    '{TrayLength}',
    'mm',
    'LV, MV, Space',
  ],
  [
    'tray-details:occupied-space',
    'Space occupied by cables [mm]',
    '{{DIAMETERSSUM}}',
    '{DiametersSum}',
    'mm',
    'LV, MV, Space',
  ],
  [
    'tray-details:free-space',
    'Tray free space [%]',
    '{{FREESPACE}}',
    '{FreeSpace}',
    '%',
    'LV, MV, Space',
  ],
  [
    'tray-details:grounding-note',
    'Grounding cable note',
    '{{GROUNDINGNOTE}}',
    '{GroundingCableNote}',
    '',
    'LV, MV, Space',
  ],
  ['tray-details:rung-height', 'Rung height [mm]', '{{RUNGHEIGHT}}', '', 'mm', 'LV, MV'],
  ['tray-details:useful-height', 'Useful tray height [mm]', '{{USEFULTRAY}}', '', 'mm', 'LV, MV'],
  [
    'tray-details:tray-type-image',
    'Tray type picture',
    '{{TRAYPICTURE}}',
    '{TrayPicture}',
    '',
    'LV, MV, Space',
  ],
  ['tray-details:load-curve-name', 'Assigned load curve', '{{LOADCURVENAME}}', '', '', 'LV, MV'],
  ['tray-details:safety-factor', 'Safety factor [%]', '{{SAFETYFACTOR}}', '', '%', 'LV, MV'],
  [
    'tray-details:calculated-span',
    'Calculated point span [m]',
    '{{CALCULATEDSPAN}}',
    '',
    'm',
    'LV, MV',
  ],
  [
    'tray-details:calculated-load',
    'Calculated point load [kN/m]',
    '{{DESIGNLOAD}}',
    '',
    'kN/m',
    'LV, MV',
  ],
  [
    'tray-details:allowable-load',
    'Allowable load at span [kN/m]',
    '{{ALLOWABLELOAD}}',
    '',
    'kN/m',
    'LV, MV',
  ],
  ['tray-details:load-curve-status', 'Load curve status message', '{{LOADSTATUS}}', '', '', ''],
  [
    'tray-details:load-curve-canvas',
    'Load curve canvas',
    '{{DIAGRAMTRAYPIC}}',
    '{DiagramTrayPic}',
    '',
    'LV, MV, Space',
  ],
  [
    'tray-details:weight-load-per-meter',
    'Tray weight load per meter [kg/m]',
    '{{TRAYLOADPERMETER}}',
    '{TrayLoadPerMeter}',
    'kg/m',
    'LV, MV, Space',
  ],
  [
    'tray-details:total-own-weight',
    'Tray total own weight [kg]',
    '{{TRAYCALCWEIGHT}}',
    '{TrayWeightCalcs}',
    'kg',
    'LV, MV, Space',
  ],
  [
    'tray-details:cables-weight-load-per-meter',
    'Cables weight load per meter [kg/m]',
    '{{CABLESWEIGHTPERMETER}}',
    '{CablesWeightPerMeter}',
    'kg/m',
    'MV, Space',
  ],
  [
    'tray-details:cables-total-weight',
    'Total weight on the tray [kg]',
    '{{CABLESWEIGHTCALCULATIONS}}',
    '{CablesWeightCalculations}',
    'kg',
    'LV, MV, Space',
  ],
  [
    'tray-details:total-weight-load-per-meter',
    'Total weight load per meter [kg/m]',
    '{{TOTALPERPOINT}}',
    '{TotalPerPoint}',
    'kg/m',
    'LV, MV, Space',
  ],
  [
    'tray-details:total-weight',
    'Total weight [kg]',
    '{{TOTALCALC}}',
    '{TotalCalc}',
    'kg',
    'LV, MV, Space',
  ],
  [
    'tray-details:cables-table',
    'Cables laying on the tray',
    '{{CABLESTABLE}}',
    '{CablesTable}',
    '',
    'LV, MV, Space',
  ],
  ['tray-details:support-type', 'Support type', '{{SUPPORTTYPE}}', '', '', 'LV, MV'],
  ['tray-details:support-length', 'Support length [mm]', '{{SUPPORTLENGTH}}', '', 'mm', 'LV, MV'],
  [
    'tray-details:support-distance',
    'Distance between supports [m]',
    '{{DISTANCE}}',
    '{Distance}',
    'm',
    'LV, MV, Space',
  ],
  [
    'tray-details:supports-count',
    'Supports count',
    '{{SUPPORTSCOUNT}}',
    '{SupportsCount}',
    '',
    'LV, MV, Space',
  ],
  [
    'tray-details:support-weight-per-piece',
    'Support weight per piece [kg]',
    '{{SUPPORTWEIGHT}}',
    '{SupportWeight}',
    'kg',
    'LV, MV, Space',
  ],
  [
    'tray-details:supports-total-weight',
    'Supports total weight [kg]',
    '{{SUPPTOTALWEIGHT}}',
    '{SuppTotalWeight}',
    'kg',
    'LV, MV, Space',
  ],
  [
    'tray-details:supports-weight-per-meter',
    'Supports weight load per meter [kg/m]',
    '{{SUPPWEIGHTPERMETER}}',
    '{SuppWeightPerMeter}',
    'kg/m',
    'LV, MV, Space',
  ],
  [
    'tray-details:concept-canvas',
    'Tray cables laying concept canvas',
    '{{FILLPICTURE}}',
    '{FillPicture}',
    '',
    'LV, MV, Space',
  ],
  [
    'tray-details:cables-weight-sum-formula',
    'Individual cable unit masses summation [kg/m]',
    '{{CABLEWEIGHTSUM}}',
    '',
    'kg/m',
    'LV, MV',
  ],
  [
    'tray-details:occupied-width-formula',
    'Occupied installation width calculation [mm]',
    '{{OCCUPIEDWIDTHFORMULA}}',
    '',
    'mm',
    'LV, MV',
  ],
  [
    'tray-details:reported-at',
    'Report generated at',
    '{{REPORTDATE}}',
    '{TodayDate}',
    '',
    'LV, MV, Space',
  ],
  [
    'tray-details:tray-weight-per-meter',
    'Tray weight excluding supports [kg/m]',
    '{{TRAYOWNPERMETER}}',
    '',
    'kg/m',
    'LV, MV',
  ],
  ['tray-details:span-mass', 'Cables plus tray mass [kg/m]', '{{SPANMASS}}', '', 'kg/m', 'LV, MV'],
  [
    'tray-details:span-load-formula',
    'Unfactored tray span load calculation [kN/m]',
    '{{SPANLOADFORMULA}}',
    '',
    'kN/m',
    'LV, MV',
  ],
  [
    'tray-details:design-load-formula',
    'Design load calculation with safety allowance [kN/m]',
    '{{DESIGNLOADFORMULA}}',
    '',
    'kN/m',
    'LV, MV',
  ],
  [
    'tray-details:allowable-load-formula',
    'Allowable load interpolation calculation [kN/m]',
    '{{ALLOWABLELOADFORMULA}}',
    '',
    'kN/m',
    'LV, MV',
  ],
  [
    'tray-details:load-utilization',
    'Load capacity utilization [%]',
    '{{LOADUTILIZATION}}',
    '',
    '%',
    'LV, MV',
  ],
  [
    'tray-details:load-utilization-formula',
    'Load utilization calculation [%]',
    '{{LOADUTILIZATIONFORMULA}}',
    '',
    '%',
    'LV, MV',
  ],
  [
    'tray-details:load-reserve',
    'Remaining design load capacity [kN/m]',
    '{{LOADRESERVE}}',
    '',
    'kN/m',
    'LV, MV',
  ],
  [
    'tray-details:load-reserve-formula',
    'Remaining design load capacity calculation [kN/m]',
    '{{LOADRESERVEFORMULA}}',
    '',
    'kN/m',
    'LV, MV',
  ],
  [
    'tray-details:load-reserve-percent',
    'Remaining design load capacity [%]',
    '{{LOADRESERVEPERCENT}}',
    '',
    '%',
    'LV, MV',
  ],
  [
    'tray-details:max-allowable-span',
    'Maximum allowable span within curve range [m]',
    '{{MAXALLOWABLESPAN}}',
    '',
    'm',
    'LV, MV',
  ],
  [
    'tray-details:load-verification',
    'Load verification conclusion',
    '{{LOADVERIFICATION}}',
    '',
    '',
    'LV, MV',
  ],
  [
    'tray-details:load-range',
    'Documented load curve span range [m]',
    '{{LOADRANGE}}',
    '',
    'm',
    'LV, MV',
  ],
  [
    'tray-details:free-space-percent',
    'Free width result [%]',
    '{{FREEWIDTHRESULT}}',
    '',
    '%',
    'LV, MV',
  ],
  [
    'tray-details:free-space-verification',
    'Free width verification against project limits',
    '{{FREEWIDTHVERIFICATION}}',
    '',
    '',
    'LV, MV',
  ],
  [
    'tray-details:material-weight-per-meter',
    'Material weight per meter',
    '{{TRAYMATERIALWEIGHTPERMETER}}',
    '{TrayWeight}',
    'kg/m',
    'Space',
  ],
  ['tray-details:grounding-flag', 'Grounding flag', '{{GROUNDINGINCLUDED}}', '', '', ''],
  ['tray-details:grounding-type', 'Grounding type', '{{GROUNDINGTYPE}}', '', '', ''],
  ['tray-details:created-at', 'Created at', '{{TRAYCREATEDAT}}', '', '', ''],
  ['tray-details:updated-at', 'Updated at', '{{TRAYUPDATEDAT}}', '', '', ''],
  ['tray-details:limit-highlight', 'Limit highlight', '{{LOADLIMITSPANLABEL}}', '', '', ''],
  ['details:description', 'Description', '{{PROJECTDESCRIPTION}}', '', '', ''],
  ['details:created-at', 'Created at', '{{PROJECTCREATEDAT}}', '', '', ''],
  ['details:updated-at', 'Updated at', '{{PROJECTUPDATEDAT}}', '', '', ''],
  ['details:connection-gap', 'Connection gap', '{{CONNECTIONGAP}}', '', 'm', ''],
  [
    'details:secondary-tray-length',
    'Secondary tray length',
    '{{SECONDARYTRAYLENGTH}}',
    '',
    'm',
    '',
  ],
  ['details:support-distance', 'Support distance', '{{PROJECTSUPPORTDISTANCE}}', '', 'm', ''],
  ['details:support-weight', 'Support weight', '{{PROJECTSUPPORTWEIGHT}}', '', 'kg', ''],
  [
    'details:tray-load-safety-factor',
    'Tray load safety factor',
    '{{PROJECTTRAYLOADSAFETYFACTOR}}',
    '',
    '',
    '',
  ],
  [
    'details:additional-bending-percent',
    'Additional bending percent',
    '{{ADDITIONALBENDINGPERCENT}}',
    '',
    '%',
    '',
  ],
  [
    'details:end-connection-length',
    'End connection length',
    '{{ENDCONNECTIONLENGTH}}',
    '',
    'm',
    '',
  ],
  [
    'table:details:tray-report-templates',
    'Details:tray report templates',
    '{{TRAYTEMPLATESSUMMARY}}',
    '',
    '',
    '',
  ],
  ['table:cables:main', 'Cables summary', '{{CABLETYPESSUMMARY}}', '', '', ''],
  ['table:cable-list:main', 'Cable list summary', '{{CABLELISTSUMMARY}}', '', '', ''],
  ['table:trays:main', 'Trays summary', '{{TRAYSSUMMARY}}', '', '', ''],
  ['table:files:category-word', 'Files:category word', '{{WORDFILESSUMMARY}}', '', '', ''],
  ['table:files:category-excel', 'Files:category excel', '{{EXCELFILESSUMMARY}}', '', '', ''],
  ['table:files:category-pdf', 'Files:category pdf', '{{PDFFILESSUMMARY}}', '', '', ''],
  ['table:files:category-images', 'Files:category images', '{{IMAGESFILESSUMMARY}}', '', '', ''],
  ['table:cable-report:main', 'Cable report summary', '{{CABLEMTOSUMMARY}}', '', '', ''],
  [
    'details:secondary-trigger-distance',
    'Secondary trigger distance',
    '{{SECONDARYTRIGGERDISTANCE}}',
    '',
    'm',
    '',
  ],
  ['tray-details:cable-count', 'Cable count', '{{CABLECOUNT}}', '', '', ''],
  ['tray-details:free-width', 'Free width', '{{FREEWIDTHMM}}', '', 'mm', ''],
  ['tray-details:width-deficit', 'Width deficit', '{{WIDTHDEFICITMM}}', '', 'mm', ''],
  ['tray-details:width-used', 'Width used', '{{WIDTHUSEDPERCENT}}', '', '%', ''],
  [
    'tray-details:target-maximum-occupied-width',
    'Target maximum occupied width',
    '{{TARGETMAXOCCUPIEDMM}}',
    '',
    'mm',
    '',
  ],
  [
    'tray-details:required-width-reduction',
    'Required width reduction',
    '{{TARGETREDUCTIONMM}}',
    '',
    'mm',
    '',
  ],
  ['tray-details:width-status', 'Width status', '{{WIDTHSTATUS}}', '', '', ''],
  ['tray-details:tray-length-in-metres', 'Tray length in metres', '{{TRAYLENGTHM}}', '', 'm', ''],
  ['tray-details:length-source', 'Length source', '{{TRAYLENGTHSOURCE}}', '', '', ''],
  [
    'tray-details:useful-tray-height',
    'Useful tray height',
    '{{TRAYUSEFULHEIGHTMM}}',
    '{TrayHeightFormula}',
    'mm',
    'Space',
  ],
  [
    'tray-details:grounding-weight-per-metre',
    'Grounding weight per metre',
    '{{GROUNDINGWEIGHTPERMETER}}',
    '',
    'kg/m',
    '',
  ],
  ['tray-details:support-count', 'Support count', '{{SUPPORTSCOUNTRESULT}}', '', '', ''],
  ['document:docno', 'Document number', '{{DOCNO}}', '{DocNo}', '', 'Space'],
  ['document:doctype', 'Document type', '{{DOCTYPE}}', '{DocType}', '', 'Space'],
  ['document:docpart', 'Document part', '{{DOCPART}}', '{DocPart}', '', 'Space'],
  ['document:revno', 'Revision number', '{{REVNO}}', '{RevNo}', '', 'Space'],
] as const;

const text = z
  .string()
  .trim()
  .min(1)
  .max(500)
  .refine((value) => !/[{}\x00-\x08\x0b-\x1f]/.test(value), 'Invalid text or nested placeholder');
const marker = z
  .string()
  .trim()
  .regex(/^(?:\{\{[a-zA-Z][\w.-]{0,79}\}\}|\{[a-zA-Z][\w.-]{0,79}\})$/, 'Use {{NAME}} or {Name}');
export const overridesSchema = z
  .array(
    z
      .object({
        id: z.string().regex(/^[a-zA-Z0-9:-]{1,120}$/),
        aliases: z.array(marker).max(30),
        constant: z.object({ name: text, token: marker, value: text }).strict().optional(),
        manualValue: text.optional(),
      })
      .strict(),
  )
  .max(500);
export type Override = z.infer<typeof overridesSchema>[number];
export type Catalog = {
  version: number;
  revision: number;
  base: number | null;
  changes: Override[];
};
export type Definition = {
  id: string;
  name: string;
  token: string;
  aliases: string[];
  unit: string;
  usage: string;
  source: string;
  kind: string;
  value?: string;
};

export function definitions(changes: Override[] = []): Definition[] {
  const all = new Map<string, Definition>();
  for (const [id, name, token, alias, unit, usage] of systemRows) {
    const source = id.startsWith('details:')
      ? 'Project'
      : id.startsWith('document:')
        ? 'Document'
        : id.startsWith('table:')
          ? 'Summary'
          : 'Tray';
    const kind = /PICTURE|DIAGRAMTRAYPIC/.test(token)
      ? 'Image'
      : token === '{{CABLESTABLE}}' || token === '{{TREFOILCLAMPSTABLE}}'
        ? 'Table'
        : source === 'Summary'
          ? 'Summary'
          : unit
            ? 'Quantity'
            : 'Text';
    if (all.has(id)) throw new Error('Duplicate system ID ' + id);
    all.set(id, { id, name, token, aliases: alias ? [alias] : [], unit, usage, source, kind });
  }
  const edited = new Set<string>();
  for (const { id, aliases, constant, manualValue } of overridesSchema.parse(changes)) {
    if (edited.has(id)) throw new Error('Duplicate change for ' + id);
    edited.add(id);
    if (constant) {
      if (!id.startsWith('custom:') || all.has(id) || manualValue !== undefined)
        throw new Error('Invalid constant ID or value override');
      all.set(id, {
        ...constant,
        id,
        aliases,
        unit: '',
        usage: '',
        source: 'Constant',
        kind: 'Text',
      });
    } else {
      const row = all.get(id);
      if (!row || row.source === 'Constant') throw new Error('Unknown field ' + id);
      row.aliases.push(...aliases);
      if (manualValue !== undefined) row.value = manualValue;
    }
  }
  const seen = new Set<string>();
  for (const row of all.values())
    for (const token of [row.token, ...row.aliases]) {
      const key = token.toUpperCase();
      if (seen.has(key)) throw new Error('Duplicate placeholder ' + token);
      seen.add(key);
    }
  return [...all.values()];
}
