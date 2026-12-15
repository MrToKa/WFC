// Only retain IDs. Names, permissions and model status always come from the current project list.
export const projectHistoryKey = (accountId: string, list: 'recent' | 'favorites') =>
  `wfc.projects.${list}.v1.${accountId}`;

export function readProjectIds(key: string): string[] {
  try {
    const values: unknown = JSON.parse(localStorage.getItem(key) ?? '[]');
    return Array.isArray(values) ? [...new Set(values.filter((id) => typeof id === 'string'))] : [];
  } catch {
    return [];
  }
}

export function saveProjectIds(key: string, ids: string[]): boolean {
  try {
    localStorage.setItem(key, JSON.stringify(ids));
    return true;
  } catch {
    return false;
  }
}

export function recordProjectOpen(accountId: string, projectId: string) {
  if (!accountId || !projectId) return;
  const key = projectHistoryKey(accountId, 'recent');
  const ids = readProjectIds(key);
  if (ids[0] !== projectId) {
    saveProjectIds(key, [projectId, ...ids.filter((id) => id !== projectId)].slice(0, 20));
  }
}
