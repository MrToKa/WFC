import { SaxesParser } from 'saxes';
export function wordParagraphs(xml: string): string[] {
  const result: string[] = [];
  const parser = new SaxesParser({ xmlns: true });
  const paragraphs: string[] = [];
  let inText = false;

  parser.on('doctype', () => {
    throw new Error('Document type declarations are unsupported.');
  });
  parser.on('opentag', (tag) => {
    if (tag.local === 'p') paragraphs.push('');
    if (tag.local === 't') inText = true;
    if (['br', 'tab'].includes(tag.local) && paragraphs.length)
      paragraphs[paragraphs.length - 1] += ' ';
  });
  parser.on('text', (value) => {
    if (inText && paragraphs.length) paragraphs[paragraphs.length - 1] += value;
  });
  parser.on('closetag', (tag) => {
    if (tag.local === 't') inText = false;
    if (tag.local !== 'p') return;
    const text = paragraphs.pop() ?? '';

    result.push(text);
  });
  parser.write(xml).close();
  return result;
}
