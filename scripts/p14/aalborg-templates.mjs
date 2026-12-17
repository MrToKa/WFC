// Offline conversion of the two reviewed Aalborg originals. Never update a project assignment.
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import JSZip from 'jszip';
import { checkReportTemplate } from '../../shared/checkReportTemplate.ts';
import { definitions } from '../../shared/reportVariables.ts';
import { wordParagraphs } from '../../server/services/wordParagraphs.ts';

const approved = {
  LV: 'f77e496d11b38f6ba52df5309d8483da5f880c242dabf5f39f36586ab41bd3b7',
  MV: 'fd0f9ec344568b13b7a0da04baece07a5dba72d2bcd414298fcdd936dbaadc53',
};
const names = {
  TRAYWEIGHT: 'TRAYMATERIALWEIGHTPERMETER',
  CURRENTUSER: 'PREPAREDBY',
  TODAYDATE: 'REPORTDATE',
  PROJNAME: 'PROJECTNAME',
  DocPart: 'DOCPART',
  RevNo: 'REVNO',
};
const labels = new Set([
  'ISSUED',
  'RELEASED',
  'DATE',
  'SHEET',
  'PROJECT',
  'DOC',
  'TYPE',
  'PART',
  'REV',
]);
const fields = definitions();
const [input, output] = process.argv.slice(2);
assert(input && output, 'Supply a source and a new output directory');
const results = [];
for (const [type, sha] of Object.entries(approved)) {
  const name = 'ReportMacroTemplate_' + type + '.docx';
  const original = await readFile(join(input, name));
  assert.equal(
    createHash('sha256').update(original).digest('hex'),
    sha,
    'Unreviewed source revision',
  );
  const zip = await JSZip.loadAsync(original, { checkCRC32: true });
  let count = 0;
  const legacy = /\b(?:[A-Z][A-Z_0-9]{2,}|DocPart|RevNo)\b/g;
  for (const part of zip.file(/^word\/(?:document|header\d+|footer\d+)\.xml$/)) {
    const xml = await part.async('string');
    const expected = wordParagraphs(xml).map((text) =>
      text.replace(legacy, (key) => {
        if (labels.has(key)) return key;
        const token = '{{' + (names[key] ?? key) + '}}';
        assert(
          fields.some((f) => f.token === token),
          'Unmapped field ' + key,
        );
        count++;
        return token;
      }),
    );
    const converted = xml.replace(
      /(<w:t(?:\s[^>]*)?>)([^<]*)(<\/w:t>)/g,
      (_, start, text, end) =>
        start +
        text.replace(legacy, (key) => (labels.has(key) ? key : '{{' + (names[key] ?? key) + '}}')) +
        end,
    );
    assert.deepEqual(wordParagraphs(converted), expected, 'Unexpected split run');
    zip.file(part.name, converted);
  }
  const bytes = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
  const check = await checkReportTemplate(bytes, fields, wordParagraphs);
  assert.deepEqual(check.errors, []);
  assert.equal(check.occurrences.length, count);
  assert(count > 0);
  results.push({ name, bytes, count });
}
await mkdir(output);
for (const { name, bytes, count } of results) {
  await writeFile(join(output, name), bytes, { flag: 'wx' });
  console.log(name, count, 'fields converted', createHash('sha256').update(bytes).digest('hex'));
}
