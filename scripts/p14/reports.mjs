// From the repository root: node --import tsx scripts/p14/reports.mjs [additional DOCX files...]
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { basename } from 'node:path';
import { checkReportTemplate } from '../../shared/checkReportTemplate.ts';
import { definitions, resolverRevision } from '../../shared/reportVariables.ts';
import { wordParagraphs } from '../../server/services/wordParagraphs.ts';

const shipped = ['LV', 'MV', 'Space'].map(
  (name) => 'Template files/ReportMacroTemplate_' + name + '.docx',
);
const fields = definitions();
for (const path of [...shipped, ...process.argv.slice(2)]) {
  try {
    const bytes = await readFile(path);
    const { occurrences, errors } = await checkReportTemplate(bytes, fields, wordParagraphs);
    const summary = {
      source: shipped.includes(path) ? 'shipped' : 'additional',
      template: basename(path),
      sha256: createHash('sha256').update(bytes).digest('hex'),
      resolverRevision,
      markers: new Set(occurrences.map((hit) => hit.token)).size,
      occurrences: occurrences.length,
      inlineUnits: occurrences.filter((hit) => hit.inlineUnit).length,
      parts: [...new Set(occurrences.map((hit) => hit.location.split(' ')[0]))],
      errors: errors.length,
    };
    console.log(JSON.stringify(summary));
    if (errors.length) process.exitCode = 1;
  } catch {
    console.error('Unable to inspect ' + basename(path));
    process.exitCode = 1;
  }
}
