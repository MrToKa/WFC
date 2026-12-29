// @vitest-environment node
import { mkdtempSync, rmSync, writeFileSync, symlinkSync, chmodSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { describe, expect, it, afterEach } from 'vitest';
import { pilotSecret, privateFile } from './secrets.js';

const key = 'WFC_PILOT_ENTRA_SECRET';
const dirs: string[] = [];
function fixture(text: string) {
  const dir = mkdtempSync(join(tmpdir(), 'wfc-secret-'));
  dirs.push(dir);
  const path = join(dir, 'private');
  writeFileSync(path, text, { mode: 0o600 });
  return path;
}
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('pilot credential sources', () => {
  it('supports direct values and a single file newline', () => {
    expect(pilotSecret(key, {})).toBeUndefined();
    expect(pilotSecret(key, { [key]: 'example' })).toBe('example');
    expect(pilotSecret(key, { [key + '_FILE']: fixture('example\r\n') })).toBe('example');
  });
  it.each(['', ' ', 'line\nnext', '\n\n', 'bad\0value', 'x'.repeat(65537)])(
    'rejects invalid file %#',
    (value) => {
      expect(() => pilotSecret(key, { [key + '_FILE']: fixture(value) })).toThrow(/pilot secret/i);
    },
  );
  it('rejects simultaneous sources without echoing either', () => {
    expect(() => pilotSecret(key, { [key]: 'sentinel', [key + '_FILE']: 'hidden' })).toThrow(
      'Ambiguous pilot secret source: ' + key,
    );
  });
  it('omits paths from read errors', () => {
    expect(() => privateFile('/unavailable/hidden-key')).toThrow(
      /^Pilot secret file is missing, invalid or insufficiently protected$/,
    );
  });
  it.skipIf(process.platform === 'win32')('rejects a shared file and a symbolic link', () => {
    const path = fixture('example');
    symlinkSync(path, path + '.link');
    expect(() => privateFile(path + '.link')).toThrow();
    chmodSync(path, 0o640);
    expect(() => privateFile(path)).toThrow();
  });
});
