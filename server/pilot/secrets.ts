import { closeSync, constants, fstatSync, openSync, readFileSync } from 'node:fs';
import { isAbsolute } from 'node:path';

type Name = 'WFC_PILOT_OWNER_URL' | 'WFC_PILOT_DATABASE_URL' | 'WFC_PILOT_ENTRA_SECRET';

// Read the checked descriptor, never re-open the pathname after checking it.
// The Windows host must enforce a service-specific ACL at provisioning time.
export function privateFile(path: string): Buffer {
  try {
    if (!isAbsolute(path)) throw Error();
    const fd = openSync(
      path,
      constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0),
    );
    try {
      const stat = fstatSync(fd);
      if (
        !stat.isFile() ||
        stat.size < 1 ||
        stat.size > 65536 ||
        (process.platform !== 'win32' &&
          ((stat.mode & 0o077) !== 0 || ![0, process.getuid?.()].includes(stat.uid)))
      )
        throw Error();
      const bytes = readFileSync(fd);
      if (bytes.length !== stat.size) throw Error();
      return bytes;
    } finally {
      closeSync(fd);
    }
  } catch {
    throw Error('Pilot secret file is missing, invalid or insufficiently protected');
  }
}

export function pilotSecret(name: Name, env: NodeJS.ProcessEnv = process.env) {
  const direct = env[name],
    path = env[name + '_FILE'];
  if (direct === undefined && path === undefined) return undefined;
  if (direct !== undefined && path !== undefined)
    throw Error('Ambiguous pilot secret source: ' + name);
  const value =
    path === undefined
      ? direct
      : privateFile(path)
          .toString('utf8')
          .replace(/\r?\n$/, '');
  if (!value?.trim() || /[\p{Cc}\uFFFD]/u.test(value)) throw Error('Invalid pilot secret: ' + name);
  return value;
}
