import { z } from 'zod';

const projectId = z.string().uuid().toLowerCase();

// Only the view and its endpoints are optional. The scope triggers always run.
export function progressEnabled(id: string, setting = process.env.WFC_PROGRESS_PROJECTS) {
  if (!setting?.trim()) return projectId.safeParse(id).success;
  const list = z.array(projectId).safeParse(setting.split(',').map((s) => s.trim()));
  return list.success && list.data.includes(id.toLowerCase());
}
