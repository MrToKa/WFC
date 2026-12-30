import { z } from 'zod';

// P01 has no project time-zone column. Only expose the requesting project's zone.
const zones = z
  .record(z.string().uuid(), z.string().min(1))
  .parse(JSON.parse(process.env.WFC_PROGRESS_TIME_ZONES || '{}'));
const projectZones = new Map(
  Object.entries(zones).map(([id, zone]) => [
    id.toLowerCase(),
    new Intl.DateTimeFormat('en', { timeZone: zone }).resolvedOptions().timeZone,
  ]),
);
export function progressTimeZone(projectId: string) {
  return projectZones.get(projectId.toLowerCase()) ?? 'Europe/Sofia';
}
