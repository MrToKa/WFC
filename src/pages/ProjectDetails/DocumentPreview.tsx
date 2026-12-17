import { useEffect, useState } from 'react';
import { Button, Spinner } from '@fluentui/react-components';
import { downloadProjectFile, type ProjectFile } from '@/api/client';
import type JSZip from 'jszip';

const previewLimit = 16 * 1024 * 1024;
const textLimit = 8000;

async function readPart(zip: JSZip, name: string, signal: AbortSignal) {
  const entry = zip.file(name);
  if (!entry) throw Error('Missing document part');
  // Limit inflated content as well as the compressed download.
  const xml = await new Promise<string>((resolve, reject) => {
    // JSZip exposes internalStream at runtime but omits it from JSZipObject's typings.
    const stream = (
      entry as JSZip.JSZipObject & {
        internalStream(type: 'string'): JSZip.JSZipStreamHelper<string>;
      }
    ).internalStream('string');
    let text = '';
    stream
      .on('data', (chunk) => {
        if (signal.aborted || text.length + chunk.length > 2 * 1024 * 1024) {
          stream.pause();
          reject(Error('Preview limit'));
        } else text += chunk;
      })
      .on('error', reject)
      .on('end', () => resolve(text))
      .resume();
  });
  if (/<!DOCTYPE/i.test(xml)) throw Error('Unexpected XML declaration');
  const doc = new DOMParser().parseFromString(xml, 'application/xml');
  if (doc.querySelector('parsererror')) throw Error('Invalid XML');
  return doc;
}

export async function officeExcerpt(bytes: ArrayBuffer, word: boolean, signal: AbortSignal) {
  const { default: Zip } = await import('jszip');
  const zip = await Zip.loadAsync(bytes);
  const elements = (root: Document | Element, tag: string) =>
    Array.from(root.getElementsByTagNameNS('*', tag));
  const text = (node: Element) =>
    elements(node, 't')
      .map((t) => t.textContent)
      .join('');
  if (word) {
    const doc = await readPart(zip, 'word/document.xml', signal);
    return elements(doc, 'p').slice(0, 100).map(text).join('\n').slice(0, textLimit);
  }
  const sheet = await readPart(zip, 'xl/worksheets/sheet1.xml', signal);
  const strings = zip.file('xl/sharedStrings.xml')
    ? elements(await readPart(zip, 'xl/sharedStrings.xml', signal), 'si').map(text)
    : [];
  return elements(sheet, 'row')
    .slice(0, 30)
    .map((row) =>
      elements(row, 'c')
        .slice(0, 12)
        .map((cell) => {
          const value = elements(cell, 'v')[0]?.textContent ?? '';
          return cell.getAttribute('t') === 's'
            ? (strings[Number(value)]?.slice(0, 200) ?? '')
            : (value || text(cell)).slice(0, 200);
        })
        .join('\t'),
    )
    .join('\n')
    .slice(0, textLimit);
}

type Preview = { text: string } | { url: string; pdf: boolean };
export function DocumentPreview({ file, token }: { file: ProjectFile; token: string | null }) {
  const [active, setActive] = useState(false);
  const [result, setResult] = useState<Preview | null>(null);
  const extension = file.fileName.toLowerCase().split('.').pop() ?? '';
  useEffect(() => {
    if (!active || !token) return;
    const controller = new AbortController();
    const { signal } = controller;
    let url: string | undefined;
    async function load(key: string) {
      const { blob } = await downloadProjectFile(key, file.projectId, file.id, signal);
      if (signal.aborted) return;
      if (blob.size > previewLimit) throw Error('Preview limit');
      if (['csv', 'docx', 'xlsx'].includes(extension)) {
        const text =
          extension === 'csv'
            ? await blob.slice(0, textLimit).text()
            : await officeExcerpt(await blob.arrayBuffer(), extension === 'docx', signal);
        if (!signal.aborted) setResult({ text: text.trim() || 'No text to display.' });
        return;
      }
      const pdf = extension === 'pdf';
      const type = pdf ? 'application/pdf' : extension === 'png' ? 'image/png' : 'image/jpeg';
      // Never pass an uploaded MIME type through to a navigable blob URL.
      const bytes = new Uint8Array(await blob.slice(0, 5).arrayBuffer());
      const magic = pdf
        ? [37, 80, 68, 70, 45]
        : extension === 'png'
          ? [137, 80, 78, 71]
          : [255, 216, 255];
      if (!magic.every((b, i) => bytes[i] === b)) throw Error('Unexpected file content');
      if (signal.aborted) return;
      url = URL.createObjectURL(blob.slice(0, blob.size, type));
      setResult({ url, pdf });
    }
    void load(token).catch(() => {
      if (!signal.aborted)
        setResult({ text: 'Preview unavailable. Download the file or refresh the list.' });
    });
    return () => {
      controller.abort();
      if (url) URL.revokeObjectURL(url);
    };
  }, [active, token, file.projectId, file.id, extension]);
  if (!token) return null;
  if (
    file.sizeBytes > previewLimit ||
    !['csv', 'docx', 'xlsx', 'pdf', 'jpg', 'jpeg', 'png'].includes(extension)
  )
    return (
      <p>
        Download to view this file. Preview supports PDF, pictures, CSV, DOCX and XLSX up to 16 MB.
      </p>
    );
  if (!active) return <Button onClick={() => setActive(true)}>Preview file</Button>;
  if (!result) return <Spinner label="Loading preview" />;
  if ('text' in result)
    return (
      <>
        <h4>Text excerpt</h4>
        <pre style={{ whiteSpace: 'pre-wrap', overflow: 'auto', maxHeight: 320 }}>
          {result.text}
        </pre>
      </>
    );
  return result.pdf ? (
    <p>
      <a href={result.url} target="_blank" rel="noopener noreferrer">
        Open PDF in a new tab
      </a>
    </p>
  ) : (
    <img style={{ maxWidth: '100%' }} src={result.url} alt={file.fileName} />
  );
}
