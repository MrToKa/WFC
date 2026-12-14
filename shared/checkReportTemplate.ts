import JSZip from 'jszip';
import type { Definition } from './reportVariables.js';

export type TemplateCheck = {
  occurrences: { token: string; id: string; location: string; inlineUnit: boolean }[];
  errors: string[];
};

function browserParagraphs(xml: string): string[] {
  if (/<!DOCTYPE/i.test(xml)) throw new Error('Unsupported document type.');
  const document = new DOMParser().parseFromString(xml, 'application/xml');
  if (document.querySelector('parsererror')) throw new Error('Invalid Word XML.');
  return Array.from(document.getElementsByTagNameNS('*', 'p'), (p) =>
    Array.from(p.getElementsByTagNameNS('*', 't'), (node) => node.textContent ?? '').join(''),
  );
}

// Word can split even a single token across several formatted runs.
export async function checkReportTemplate(
  bytes: Uint8Array,
  fields: Definition[],
  paragraphs: (xml: string) => string[] = browserParagraphs,
): Promise<TemplateCheck> {
  if (bytes.length > 25 * 1024 * 1024) throw new Error('Template exceeds 25 MB.');
  const zip = await JSZip.loadAsync(bytes);
  if (!zip.file('word/document.xml')) throw new Error('Select a DOCX template.');
  const index = new Map(
    fields.flatMap((row) => [row.token, ...row.aliases].map((token) => [token, row] as const)),
  );
  const result: TemplateCheck = { occurrences: [], errors: [] };
  let remaining = 32 * 1024 * 1024;
  for (const entry of zip.file(
    /^word\/(?:document|header\d*|footer\d*|footnotes|endnotes)\.xml$/,
  )) {
    const data = await new Promise<string>((resolve, reject) => {
      const stream = (
        entry as JSZip.JSZipObject & {
          internalStream(type: 'string'): JSZip.JSZipStreamHelper<string>;
        }
      ).internalStream('string');
      let xml = '';
      stream
        .on('data', (chunk) => {
          remaining -= chunk.length;
          if (remaining < 0) {
            stream.pause();
            reject(new Error('Template XML exceeds the size limit.'));
            return;
          }
          xml += chunk;
        })
        .on('error', reject)
        .on('end', () => resolve(xml))
        .resume();
    });
    let paragraph = 0;
    for (const text of paragraphs(data)) {
      const location = entry.name + ' · paragraph ' + ++paragraph;
      for (const match of text.matchAll(/\{\{[^{}\n]+\}\}|\{[^{}\n]+\}/g)) {
        const token = match[0],
          row = index.get(token);
        if (!row) {
          result.errors.push(location + ' — unknown placeholder ' + token);
          continue;
        }
        const body = entry.name === 'word/document.xml';
        if (
          /notes\.xml$/.test(entry.name) ||
          (['Image', 'Table'].includes(row.kind) && (!body || text.trim() !== token))
        ) {
          result.errors.push(location + ' — put ' + token + ' in its own body paragraph.');
        }
        const tail = text.slice(match.index + token.length);
        const inlineUnit = /^\s*(?:\[\s*)?(?:mm\b|m\b|kg\b|kN\b|%)/i.test(tail);
        result.occurrences.push({ token, id: row.id, location, inlineUnit });
      }
      if (/[{}]/.test(text.replace(/\{\{[^{}\n]+\}\}|\{[^{}\n]+\}/g, '')))
        result.errors.push(location + ' — unmatched braces.');
    }
  }
  if (!result.occurrences.length) result.errors.push('No recognized report placeholders.');
  return result;
}
