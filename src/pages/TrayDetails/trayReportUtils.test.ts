import { calculateTrefoilClampWeight, TREFOIL_CLAMPS } from './trefoilClamps';
import { definitions } from '../../../shared/reportVariables';
import { checkReportTemplate } from '../../../shared/checkReportTemplate';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import JSZip from 'jszip';
import { describe, expect, it } from 'vitest';
import {
  buildTrayPlaceholderValues,
  replaceDocxPlaceholders,
  resolveTrayReportImageFallbacks,
  type DocxImageDefinition,
  type TrayPlaceholderContext,
} from './trayReportUtils';
import { TRAY_REPORT_PLACEHOLDERS, TRAY_REPORT_VARIABLES } from './trayReportVariables';
import { evaluateLoadCurve } from './loadAssessment';

const createContext = (): TrayPlaceholderContext => ({
  project: {
    projectNumber: 'P-100',
    name: 'LV distribution',
    customer: 'Example customer',
    manager: 'Engineer',
    description: '',
    createdAt: '2026-10-01T08:00:00Z',
    updatedAt: '2026-10-01T08:00:00Z',
    supportDistance: 2,
    supportWeight: 2,
    trayLoadSafetyFactor: 20,
  } as TrayPlaceholderContext['project'],
  trays: [],
  tray: {
    name: 'LV-01',
    type: 'KL 100.603 F',
    purpose: 'LV',
    widthMm: 600,
    heightMm: 100,
    lengthMm: 10000,
    createdAt: '2026-10-01T08:00:00Z',
    updatedAt: '2026-10-01T08:00:00Z',
  } as TrayPlaceholderContext['tray'],
  trayCables: [
    {
      cableId: 1,
      tag: 'LV-C001',
      typeName: 'Power cable',
      purpose: 'LV',
      diameterMm: 25,
      weightKgPerM: 15,
    },
  ] as TrayPlaceholderContext['trayCables'],
  projectCableTypes: [],
  projectCables: [],
  projectFiles: [],
  trayTemplatePurposeCount: 1,
  trayFreeSpacePercent: 75,
  trayOccupiedWidthMm: 150,
  includeGroundingCable: false,
  groundingCableTypeName: null,
  supportCalculations: {
    lengthMeters: 10,
    distanceMeters: 2,
    supportsCount: 6,
    weightPerPieceKg: 2,
    totalWeightKg: 12,
    weightPerMeterKg: 1.2,
  },
  supportTypeDisplay: 'Wall bracket',
  supportLengthMm: 650,
  trayWeightLoadPerMeterKg: 6.2,
  trayWeightPerMeterKg: 5,
  trayTotalOwnWeightKg: 62,
  cablesWeightLoadPerMeterKg: 15,
  cablesTotalWeightKg: 150,
  totalWeightLoadPerMeterKg: 21.2,
  totalWeightKg: 212,
  groundingCableWeightKgPerM: null,
  projectCableSpacingMm: 5,
  considerBundleSpacingAsFree: false,
  minFreeSpacePercent: 20,
  maxFreeSpacePercent: 80,
  safetyFactorPercent: 20,
  safetyFactorStatusMessage: null,
  chartSpanMeters: 2,
  safetyAdjustedLoadKnPerM: 0.2353596,
  chartEvaluation: evaluateLoadCurve(
    'curve',
    [
      { spanM: 1, loadKnPerM: 1 },
      { spanM: 3, loadKnPerM: 0.5 },
    ],
    2,
    0.2353596,
    1.2,
    null,
  ),
  selectedLoadCurveName: 'Example manufacturer curve',
  numberFormatter: new Intl.NumberFormat('en-GB', { maximumFractionDigits: 3 }),
  percentageFormatter: new Intl.NumberFormat('en-GB', { maximumFractionDigits: 2 }),
  dateTimeFormatter: new Intl.DateTimeFormat('en-GB', {
    dateStyle: 'medium',
    timeStyle: 'short',
    timeZone: 'Europe/Kiev',
  }),
  loadCurveImageFileName: 'curve.png',
  bundlesImageFileName: 'layout.png',
  materialTrayMetadata: {
    manufacturer: 'Niedax',
    heightMm: 100,
    widthMm: 600,
    weightKgPerM: 5,
    rungHeightMm: 15,
    imageTemplateId: 'image',
    imageTemplateFileName: 'tray.jpg',
    imageTemplateContentType: 'image/jpeg',
  },
  currentUserDisplay: 'Example engineer',
});
const blobBytes = (blob: Blob): Promise<ArrayBuffer> =>
  new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as ArrayBuffer);
    reader.onerror = reject;
    reader.readAsArrayBuffer(blob);
  });
const xmlOf = async (blob: Blob) =>
  (await JSZip.loadAsync(await blobBytes(blob))).file('word/document.xml')!.async('string');
const inputBlob = async (xml: string) => {
  const zip = new JSZip();
  zip.file('word/document.xml', xml);
  return new Blob([Uint8Array.from(await zip.generateAsync({ type: 'uint8array' }))]);
};
const paragraphXml = (text: string) =>
  `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${text}</w:body></w:document>`;

describe('tray report Variables API', () => {
  it.each([
    { label: 'missing catalog image', id: null, contentType: null },
    {
      label: 'non-image catalog attachment',
      id: 'catalog-document',
      contentType: 'application/pdf',
    },
    { label: 'untyped catalog attachment', id: 'catalog-document', contentType: null },
  ])('keeps an honest export fallback for a $label', async ({ id, contentType }) => {
    const context = createContext();
    context.materialTrayMetadata = {
      ...context.materialTrayMetadata!,
      imageTemplateId: id,
      imageTemplateContentType: contentType,
    };
    const bundle = buildTrayPlaceholderValues(context);
    const token = TRAY_REPORT_PLACEHOLDERS['tray-details:tray-type-image'];
    expect(bundle.images['tray-details:tray-type-image']).toBe('trayTemplate');
    const replacements = resolveTrayReportImageFallbacks(
      { [token]: bundle.values['tray-details:tray-type-image'] },
      { [token]: bundle.images['tray-details:tray-type-image'] },
      {},
    );
    const output = await replaceDocxPlaceholders(
      await inputBlob(paragraphXml(`<w:p><w:r><w:t>${token}</w:t></w:r></w:p>`)),
      replacements,
    );
    const xml = await xmlOf(output);
    expect(xml).toContain('Tray type illustration is unavailable.');
    expect(xml).not.toContain(token);
    expect(xml).not.toContain('*****');
  });

  it('replaces every unresolved optional image alias after download or preparation failure', async () => {
    const sources = {
      '{{TRAYPICTURE}}': 'trayTemplate',
      '{{CUSTOMTRAYIMAGE}}': 'trayTemplate',
      '{{DIAGRAMTRAYPIC}}': 'loadCurve',
      '{{FILLPICTURE}}': 'bundles',
    } as const;
    const replacements = resolveTrayReportImageFallbacks({}, sources, {});
    const output = await replaceDocxPlaceholders(
      await inputBlob(
        paragraphXml(
          Object.keys(sources)
            .map((token) => `<w:p><w:r><w:t>${token}</w:t></w:r></w:p>`)
            .join(''),
        ),
      ),
      replacements,
    );
    const xml = await xmlOf(output);
    expect(xml).not.toMatch(/\{\{[A-Z]+\}\}/);
    expect(xml).toContain('Tray load curve visualization is unavailable.');
    expect(xml).toContain('Tray laying concept visualization is unavailable.');
    expect(xml.match(/Tray type illustration is unavailable\./g)).toHaveLength(2);
  });

  it('provides every new variable and gives the correct calculation and reserve', () => {
    const bundle = buildTrayPlaceholderValues(createContext());
    for (const variable of TRAY_REPORT_VARIABLES) expect(bundle.values[variable.id]).toBeDefined();
    expect(bundle.values['tray-details:span-load-formula']).toContain(
      '(15 + 5) x 9.80665 / 1000 = 0.196133',
    );
    expect(bundle.values['tray-details:design-load-formula']).toContain('0.23536 kN/m');
    expect(bundle.values['tray-details:allowable-load-formula']).toContain('= 0.75 kN/m');
    expect(bundle.values['tray-details:load-utilization']).toBe('31.38 %');
    expect(bundle.values['tray-details:load-reserve']).toBe('0.51464 kN/m');
    expect(bundle.values['tray-details:load-verification']).toMatch(/^PASS/);
  });
  it('shows every routed cable mass and adds the optional grounding conductor once', () => {
    const context = createContext();
    context.trayCables = [
      { ...context.trayCables[0], cableId: 2, weightKgPerM: 2 },
      { ...context.trayCables[0], cableId: 1, weightKgPerM: 1 },
      { ...context.trayCables[0], cableId: 3, weightKgPerM: 0.5, purpose: 'Grounding' },
    ];
    context.includeGroundingCable = true;
    context.groundingCableWeightKgPerM = 0.5;
    context.cablesWeightLoadPerMeterKg = 4;
    expect(
      buildTrayPlaceholderValues(context).values['tray-details:cables-weight-sum-formula'],
    ).toBe('1 + 2 + 0.5 + 0.5 = 4 kg/m');
    context.cablesWeightLoadPerMeterKg = null;
    expect(
      buildTrayPlaceholderValues(context).values['tray-details:cables-weight-sum-formula'],
    ).toBe('*****');
  });
  it('keeps routed grounding mass in the report when the optional conductor is disabled', () => {
    const context = createContext();
    const grounding = {
      ...context.trayCables[0],
      cableId: 642,
      tag: '=H1=KF1=MAA1=XBC1=WEB1',
      typeName: 'RZ1-K GREEN/YELLOW 0.6/1 kV 1x185mm²',
      weightKgPerM: 2,
      purpose: 'Grounding',
    };
    context.trayCables.push(grounding);
    context.includeGroundingCable = false;
    context.cablesWeightLoadPerMeterKg = 17;
    const bundle = buildTrayPlaceholderValues(context);
    expect(bundle.values['tray-details:cables-weight-sum-formula']).toBe('15 + 2 = 17 kg/m');
    expect(bundle.values['tray-details:cables-weight-load-per-meter']).toBe(
      'Sum of 2 routed cable weights = 17 kg/m',
    );
    expect(bundle.tables['tray-details:cables-table'].rows[1]).toContain(grounding.tag);
  });
  it('includes clamp mass once in the component sum and carries the combined load through totals', () => {
    const context = createContext();
    context.trayCables = [
      { ...context.trayCables[0], cableId: 2, weightKgPerM: 2 },
      { ...context.trayCables[0], cableId: 1, weightKgPerM: 1 },
      { ...context.trayCables[0], cableId: 3, weightKgPerM: 0.5, purpose: 'Grounding' },
    ];
    context.includeGroundingCable = true;
    context.groundingCableWeightKgPerM = 0.5;
    context.trefoilClampsWeightKgPerM = 0.25;
    context.cablesWeightLoadPerMeterKg = 4.25;
    context.cablesTotalWeightKg = 42.5;
    context.totalWeightLoadPerMeterKg = 10.45;
    context.totalWeightKg = 104.5;
    const values = buildTrayPlaceholderValues(context).values;
    expect(values['tray-details:cables-weight-sum-formula']).toBe(
      '1 + 2 + 0.5 + 0.5 + 0.25 = 4.25 kg/m',
    );
    expect(values['tray-details:cables-weight-load-per-meter']).toBe(
      'Sum of 3 routed cable weights plus grounding cable plus trefoil clamps = 4.25 kg/m',
    );
    expect(values['tray-details:cables-total-weight']).toBe('4.25 * 10 = 42.5 kg');
    expect(values['tray-details:total-weight-load-per-meter']).toBe('6.2 + 4.25 = 10.45 kg/m');
    expect(values['tray-details:total-weight']).toBe('62 + 42.5 = 104.5 kg');
    expect(values['tray-details:span-load-formula']).toBe(
      '(4.25 + 5) x 9.80665 / 1000 = 0.090712 kN/m',
    );
  });
  it('preserves the original component formula when clamp mass is zero or omitted', () => {
    const context = createContext();
    const omitted = buildTrayPlaceholderValues(context).values;
    context.trefoilClampsWeightKgPerM = 0;
    const disabled = buildTrayPlaceholderValues(context).values;
    expect(disabled['tray-details:cables-weight-sum-formula']).toBe('15 = 15 kg/m');
    expect(disabled['tray-details:cables-weight-load-per-meter']).toBe(
      'Sum of 1 routed cable weights = 15 kg/m',
    );
    expect(disabled['tray-details:cables-weight-sum-formula']).toBe(
      omitted['tray-details:cables-weight-sum-formula'],
    );
    expect(disabled['tray-details:cables-weight-load-per-meter']).toBe(
      omitted['tray-details:cables-weight-load-per-meter'],
    );
  });
  it.each([null, Number.NaN, Number.POSITIVE_INFINITY, -1])(
    'does not publish a partial component sum when clamp mass is %s',
    (trefoilClampsWeightKgPerM) => {
      const values = buildTrayPlaceholderValues({
        ...createContext(),
        trefoilClampsWeightKgPerM,
      }).values;
      expect(values['tray-details:cables-weight-sum-formula']).toBe('*****');
      expect(values['tray-details:cables-weight-load-per-meter']).toBe('*****');
    },
  );
  it('exports the occupied-width calculation from the actual Tray details layout', () => {
    const context = createContext();
    context.occupiedWidthFormula = '140 + 10 = 150 mm';
    expect(buildTrayPlaceholderValues(context).values['tray-details:occupied-width-formula']).toBe(
      '140 + 10 = 150 mm',
    );
  });
  it('preserves the signed deficit and fails a layout that exceeds the tray width', () => {
    const context = createContext();
    context.trayOccupiedWidthMm = 650;
    context.trayFreeSpacePercent = -8.33;
    context.freeWidthMm = -50;
    context.minFreeSpacePercent = 20;
    context.maxFreeSpacePercent = null;
    const values = buildTrayPlaceholderValues(context).values;
    expect(values['tray-details:free-space']).toMatch(/^\(\(600 - 650\) \/ 600\) \* 100 = -8/);
    expect(values['tray-details:free-width']).toBe('-50');
    expect(values['tray-details:width-deficit']).toBe('50');
    expect(values['tray-details:width-status']).toBe('DEFICIT');
    expect(values['tray-details:required-width-reduction']).toBe('170');
    expect(values['tray-details:free-space-verification']).toMatch(/^FAIL/);
  });
  it('reports an overload with a negative reserve', () => {
    const context = createContext();
    context.safetyAdjustedLoadKnPerM = 0.9;
    context.chartEvaluation = evaluateLoadCurve(
      'curve',
      [
        { spanM: 1, loadKnPerM: 1 },
        { spanM: 3, loadKnPerM: 0.5 },
      ],
      2,
      0.9,
      1.2,
      null,
    );
    const values = buildTrayPlaceholderValues(context).values;
    expect(values['tray-details:load-verification']).toMatch(/^FAIL/);
    expect(values['tray-details:load-reserve']).toBe('-0.15 kN/m');
  });
  it('does not report PASS or capacity utilization outside the curve range', () => {
    const context = createContext();
    context.chartSpanMeters = 4;
    context.chartEvaluation = evaluateLoadCurve(
      'curve',
      [
        { spanM: 1, loadKnPerM: 1 },
        { spanM: 3, loadKnPerM: 0.5 },
      ],
      4,
      0.2,
      1.2,
      null,
    );
    const values = buildTrayPlaceholderValues(context).values;
    expect(values['tray-details:load-verification']).toMatch(/^NOT VERIFIED/);
    expect(values['tray-details:load-utilization']).toBe('*****');
  });
  it('matches the support counting rule rather than equating L/s to the count', () => {
    const context = createContext();
    context.supportCalculations = {
      ...context.supportCalculations,
      lengthMeters: 4.5,
      supportsCount: 4,
    };
    const values = buildTrayPlaceholderValues(context).values;
    expect(values['tray-details:supports-count']).toBe(
      'floor(4.5 / 2) = 2; remainder = 0.5 m; N = max(2, 2 + 1) + 1 = 4',
    );
  });
  it('uses the bundle occupied width instead of assuming cables lie in one row', () => {
    expect(buildTrayPlaceholderValues(createContext()).values['tray-details:free-space']).toBe(
      '((600 - 150) / 600) * 100 = 75 %',
    );
  });
});

describe('Word export', () => {
  it('keeps distinct image bytes and dimensions when long names collide with each other and existing media', async () => {
    const reference = await JSZip.loadAsync(
      readFileSync('Template files/ReportMacroTemplate_MV.docx'),
    );
    const curveBytes = await reference.file('word/media/image2.png')!.async('uint8array');
    const bundleBytes = await reference.file('word/media/image3.png')!.async('uint8array');
    expect(curveBytes).not.toEqual(bundleBytes);

    const prefix = 'a'.repeat(80);
    const existingName = `${'a'.repeat(48)}-1.png`;
    const zip = new JSZip();
    zip.file(
      'word/document.xml',
      paragraphXml(
        '<w:p><w:r><w:t>{{DIAGRAMTRAYPIC}}</w:t></w:r></w:p>' +
          '<w:p><w:r><w:t>{{FILLPICTURE}}</w:t></w:r></w:p>',
      ),
    );
    zip.file(
      'word/_rels/document.xml.rels',
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
        `<Relationship Id="rId9" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/${existingName}"/>` +
        '</Relationships>',
    );
    zip.file(
      '[Content_Types].xml',
      '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="png" ContentType="image/png"/></Types>',
    );
    zip.file(`word/media/${existingName}`, curveBytes);
    const images: Record<string, DocxImageDefinition> = {
      '{{DIAGRAMTRAYPIC}}': {
        data: curveBytes,
        widthEmu: 1828800,
        heightEmu: 914400,
        fileName: `${prefix}_LoadCurve`,
        contentType: 'image/png',
        description: 'Expected load curve',
      },
      '{{FILLPICTURE}}': {
        data: bundleBytes,
        widthEmu: 914400,
        heightEmu: 3657600,
        fileName: `${prefix}_Bundles`,
        contentType: 'image/png',
        description: 'Expected portrait bundles',
      },
    };
    const output = await replaceDocxPlaceholders(
      new Blob([Uint8Array.from(await zip.generateAsync({ type: 'uint8array' }))]),
      resolveTrayReportImageFallbacks(
        {},
        {
          '{{DIAGRAMTRAYPIC}}': 'loadCurve',
          '{{FILLPICTURE}}': 'bundles',
        },
        images,
      ),
      { images },
    );
    const result = await JSZip.loadAsync(await blobBytes(output));
    const rels = new DOMParser().parseFromString(
      await result.file('word/_rels/document.xml.rels')!.async('string'),
      'application/xml',
    );
    const relationships = new Map(
      Array.from(rels.getElementsByTagName('Relationship')).map(
        (node) => [node.getAttribute('Id')!, node.getAttribute('Target')!] as const,
      ),
    );
    expect(relationships.get('rId9')).toBe(`media/${existingName}`);
    expect(await result.file(`word/media/${existingName}`)!.async('uint8array')).toEqual(
      curveBytes,
    );
    const document = new DOMParser().parseFromString(
      await result.file('word/document.xml')!.async('string'),
      'application/xml',
    );
    const wordNs = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
    const drawingNs = 'http://schemas.openxmlformats.org/drawingml/2006/main';
    const wpNs = 'http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing';
    const relNs = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
    const paragraphs = Array.from(document.getElementsByTagNameNS(wordNs, 'p'));
    const targets: string[] = [];
    for (const image of Object.values(images)) {
      const paragraph = paragraphs.find(
        (node) =>
          node.getElementsByTagNameNS(wpNs, 'docPr')[0]?.getAttribute('name') === image.description,
      )!;
      expect(paragraph).toBeDefined();
      const blip = paragraph.getElementsByTagNameNS(drawingNs, 'blip')[0];
      const target = relationships.get(blip.getAttributeNS(relNs, 'embed')!)!;
      targets.push(target);
      expect(target).not.toBe(`media/${existingName}`);
      expect(await result.file(`word/${target}`)!.async('uint8array')).toEqual(image.data);
      const extent = paragraph.getElementsByTagNameNS(wpNs, 'extent')[0];
      expect(extent.getAttribute('cx')).toBe(String(image.widthEmu));
      expect(extent.getAttribute('cy')).toBe(String(image.heightEmu));
    }
    expect(new Set(targets).size).toBe(2);
    expect(await result.file('word/document.xml')!.async('string')).not.toMatch(/\{\{[A-Z]+\}\}/);
    const contentTypes = new DOMParser().parseFromString(
      await result.file('[Content_Types].xml')!.async('string'),
      'application/xml',
    );
    expect(contentTypes.getElementsByTagName('Default')).toHaveLength(1);
  });

  it('preserves the reference calculation order and places all conclusions before the final picture', async () => {
    const zip = await JSZip.loadAsync(readFileSync('Template files/ReportMacroTemplate_LV.docx'));
    const xml = await zip.file('word/document.xml')!.async('string');
    const document = new DOMParser().parseFromString(xml, 'application/xml');
    const ns = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
    const text = Array.from(document.getElementsByTagNameNS(ns, 'p'))
      .map((p) => p.textContent ?? '')
      .join('\n');
    const headings = Array.from(document.getElementsByTagNameNS(ns, 'p'))
      .filter((p) =>
        /^Heading/.test(p.getElementsByTagNameNS(ns, 'pStyle')[0]?.getAttribute('w:val') ?? ''),
      )
      .map((p) => p.textContent ?? '');
    const titles = [
      'Cable tray dimensions',
      'Support dimensions',
      'Cables laying on the tray',
      'Weight calculations',
      'Supports weight calculations',
      'Tray own weight calculations',
      'Cables on tray weight calculations',
      'Total weight',
      'Tray loading calculations',
      'Free space calculations',
      'Space occupied by cables',
      'Cable tray free space',
      'Assessment results',
      'Cable laying concept',
    ];
    for (let index = 1; index < titles.length; index += 1)
      expect(headings.indexOf(titles[index])).toBeGreaterThan(headings.indexOf(titles[index - 1]));
    const assessment = text.lastIndexOf('Assessment results');
    const finalPage = text.indexOf('Cable laying concept');
    for (const token of [
      '{{LOADVERIFICATION}}',
      '{{FREEWIDTHVERIFICATION}}',
      '{{LOADUTILIZATIONFORMULA}}',
      '{{LOADRESERVEFORMULA}}',
    ]) {
      expect(text.indexOf(token)).toBeGreaterThan(assessment);
      expect(text.indexOf(token)).toBeLessThan(finalPage);
      expect(text.split(token)).toHaveLength(2);
    }
    const finalHeading = Array.from(document.getElementsByTagNameNS(ns, 'p')).find(
      (p) => p.textContent === 'Cable laying concept',
    )!;
    expect(finalHeading.getElementsByTagNameNS(ns, 'pageBreakBefore')).toHaveLength(1);
  });

  it('replaces split Word runs, preserves surrounding formatting, and escapes XML', async () => {
    const input = await inputBlob(
      paragraphXml(
        '<w:p><w:r><w:rPr><w:b/></w:rPr><w:t>Label </w:t></w:r><w:r><w:t>{{TRAY</w:t></w:r><w:r><w:t>NAME}} end</w:t></w:r></w:p>',
      ),
    );
    const output = await replaceDocxPlaceholders(input, { '{{TRAYNAME}}': 'A & B < C' });
    const xml = await xmlOf(output);
    expect(xml).toContain('A &amp; B &lt; C');
    expect(xml).toContain(' end');
    expect(xml).toContain('<w:b');
    expect(xml).not.toContain('{{TRAY');
  });
  it('handles overlapping aliases once without replacing tokens in inserted values', async () => {
    const input = await inputBlob(
      paragraphXml('<w:p><w:r><w:t>{{TRAYNAME}} TRAYNAME</w:t></w:r></w:p>'),
    );
    const xml = await xmlOf(
      await replaceDocxPlaceholders(input, { TRAYNAME: 'old', '{{TRAYNAME}}': 'TRAYNAME' }),
    );
    expect(xml).toContain('TRAYNAME old');
  });
  it('uses the same width marker for different projects and keeps zero distinct from missing', () => {
    const first = createContext(),
      second = createContext();
    second.project.name = 'Other project';
    second.tray.widthMm = 300;
    second.freeWidthMm = 0;
    const a = buildTrayPlaceholderValues(first).values,
      b = buildTrayPlaceholderValues(second).values;
    expect(TRAY_REPORT_PLACEHOLDERS['tray-details:width']).toBe('{{TRAYWIDTH}}');
    expect(a['tray-details:width']).toBe('600 mm');
    expect(b['tray-details:width']).toBe('300 mm');
    expect(a['tray-details:free-width']).toBe('*****');
    expect(b['tray-details:free-width']).toBe('0');
  });
  it('binds group B to one drawing and only the accepted automatic length', () => {
    const ctx = createContext();
    ctx.tray.lengthSource = 'auto';
    ctx.tray.lengthCalculation = {
      lengthMm: 10000,
      elementCount: 4,
      calculatedAt: '2026-10-01T08:00:00Z',
      modelVersionId: 'm',
      geometryRevision: '2',
      aggregateId: 'a',
      traceId: 't',
    };
    const clamp = TREFOIL_CLAMPS[0];
    const cables = [1, 2, 3].map((n) => ({ id: String(n), cableId: n, diameterMm: 12 }));
    ctx.drawing = {
      snapshot: {
        drawingInputRevision: '77',
        layoutAlgorithmVersion: 'wfc-tray-placement-v4',
        state: 'ready',
        diagnostics: [],
      },
      summary: {
        spacingMm: 5,
        totalCableWidthMm: 36,
        occupiedWidthWithBundleSpacingMm: 45,
        occupiedWidthWithoutBundleSpacingMm: 36,
        bundleSpacingContributionMm: 9,
        segmentCount: 2,
        hasBottomRow: true,
        overflowMm: 0,
      },
      useTrefoilClamps: true,
      trefoilClampSpacingMm: 500,
      clamps: calculateTrefoilClampWeight([{ clamp, cables }], 10000, 500),
    };
    const result = buildTrayPlaceholderValues(ctx);
    expect(result.values).toMatchObject({
      'tray-details:occupied-width-with-spacing': '45',
      'tray-details:bundle-spacing-contribution': '9',
      'tray-details:layout-overflow': '0',
      'tray-details:length-element-count': '4',
      'tray-details:length-origin': 'published-geometry',
      'tray-details:drawing-revision': '77',
      'tray-details:trefoil-clamp-count': '21',
    });
    expect(result.tables['tray-details:trefoil-clamps-table'].rows).toEqual([
      [clamp.model, '1', '21', '5.796'],
    ]);
    ctx.tray.lengthMm = 9000;
    ctx.drawing.snapshot.state = 'blocked';
    ctx.drawing.snapshot.diagnostics = [
      { code: 'CHECK', message: 'Check dimensions', cableIds: [] },
    ];
    const blocked = buildTrayPlaceholderValues(ctx);
    expect(blocked.values).toMatchObject({
      'tray-details:occupied-width-with-spacing': '*****',
      'tray-details:length-origin': '*****',
      'tray-details:drawing-diagnostics': 'CHECK - Check dimensions',
    });
    expect(blocked.tables['tray-details:trefoil-clamps-table']).toBeUndefined();
  });
  it('resolves every non-document placeholder through the report generator', () => {
    const bundle = buildTrayPlaceholderValues(createContext());
    for (const field of definitions().filter((row) => row.source !== 'Document')) {
      expect(
        bundle.values[field.id] ?? bundle.tables[field.id] ?? bundle.images[field.id],
        field.id,
      ).toBeDefined();
    }
  });
  const pilot = process.env.P14_TEMPLATE_DIR;
  const variants = ['LV', 'MV', 'Space'].map((voltage) => ({
    voltage,
    directory: 'Template files',
    legacy: false,
  }));
  if (pilot)
    for (const voltage of ['LV', 'MV']) variants.push({ voltage, directory: pilot, legacy: true });
  it.each(variants)(
    'generates the $directory $voltage template through Reports Variables, including images and cable table',
    async ({ voltage, directory, legacy }) => {
      const context = createContext();
      const bundle = buildTrayPlaceholderValues(context);
      const replacements: Record<string, string> = {},
        tables: Record<string, (typeof bundle.tables)[string]> = {},
        images: Record<
          string,
          {
            data: Uint8Array;
            widthEmu: number;
            heightEmu: number;
            fileName: string;
            contentType: string;
          }
        > = {};
      // A valid transparent PNG is enough to test OOXML image packaging.
      const png = Uint8Array.from(
        Buffer.from(
          'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==',
          'base64',
        ),
      );
      for (const [rowId, token] of Object.entries(TRAY_REPORT_PLACEHOLDERS)) {
        if (bundle.tables[rowId]) tables[token] = bundle.tables[rowId];
        else if (bundle.images[rowId])
          images[token] = {
            data: png,
            widthEmu: 914400,
            heightEmu: 457200,
            fileName: rowId.replace(/:/g, '-'),
            contentType: 'image/png',
          };
        else replacements[token] = bundle.values[rowId];
      }
      const templateBytes = Uint8Array.from(
        readFileSync(`${directory}/ReportMacroTemplate_${voltage}.docx`),
      );
      const check = await checkReportTemplate(templateBytes, definitions());
      expect(check.errors).toEqual([]);
      if (legacy) expect(check.occurrences).toHaveLength(voltage === 'MV' ? 42 : 45);
      else
        expect(new Set(check.occurrences.map((hit) => hit.token)).size).toBe(
          voltage === 'Space' ? 31 : voltage === 'MV' ? 60 : 59,
        );
      for (const field of definitions())
        for (const alias of field.aliases) {
          if (tables[field.token]) tables[alias] = tables[field.token];
          else if (images[field.token]) images[alias] = images[field.token];
          else
            replacements[alias] =
              field.source === 'Document' ? 'DOC-001' : replacements[field.token];
        }
      if (legacy)
        for (const field of definitions()) {
          if (field.source === 'Document') replacements[field.token] = 'DOC-001';
        }
      const template = new Blob([templateBytes]);
      const output = await replaceDocxPlaceholders(template, replacements, { tables, images });
      const bytes = await blobBytes(output);
      const zip = await JSZip.loadAsync(bytes);
      const xml = await zip.file('word/document.xml')!.async('string');
      expect(xml).not.toMatch(/\{\{[A-Z]+\}\}/);
      if (!legacy && voltage !== 'Space') expect(xml).toContain('PASS - Design load');
      expect(xml).toContain('LV-C001');
      expect(xml).toContain('w:tblHeader');
      if (legacy) expect((xml.match(/<w:drawing>/g) ?? []).length).toBeGreaterThanOrEqual(3);
      else if (voltage !== 'Space')
        expect(xml.match(/<w:drawing>/g)).toHaveLength(voltage === 'MV' ? 5 : 3);
      if (!legacy && voltage === 'MV') {
        expect(xml).toContain(
          'The minimum distance of cable bundle/trefoil is 2x outer cable diameter (2d).',
        );
        expect(xml).toContain('A maximum cable length difference of 3% can be accepted');
        expect(xml).toContain('No free space is considered.');
        expect(xml.indexOf('Picture 3  Trefoil cables formation')).toBeLessThan(
          xml.lastIndexOf('Assessment results'),
        );
        expect(xml.indexOf('Picture 4  Minimum distance')).toBeLessThan(
          xml.lastIndexOf('Assessment results'),
        );
        expect(xml).toContain('Picture 5  MV cable distribution');
      }
      expect(xml).toContain('w:tblGrid');
      const drawingIds: string[] = [];
      for (const name of Object.keys(zip.files).filter((name) => /^word\/.*\.xml$/.test(name))) {
        const part = await zip.file(name)!.async('string');
        expect(part).not.toMatch(/\{\{[A-Z]+\}\}/);
        if (legacy || voltage === 'Space')
          for (const hit of check.occurrences) expect(part).not.toContain(hit.token);
        const doc = new DOMParser().parseFromString(part, 'application/xml');
        for (const node of Array.from(
          doc.getElementsByTagNameNS(
            'http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing',
            'docPr',
          ),
        ))
          drawingIds.push(node.getAttribute('id')!);
      }
      expect(new Set(drawingIds).size).toBe(drawingIds.length);
      expect(await zip.file('[Content_Types].xml')!.async('string')).toContain('image/png');
      if (process.env.REPORT_QA) {
        mkdirSync('.data/report-qa', { recursive: true });
        const exampleName = legacy
          ? 'pilot-' + voltage
          : voltage === 'LV'
            ? 'filled-example'
            : 'filled-example-' + voltage;
        writeFileSync(`.data/report-qa/${exampleName}.docx`, Buffer.from(bytes));
      }
    },
  );
});
