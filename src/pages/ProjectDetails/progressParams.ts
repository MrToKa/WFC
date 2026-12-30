import { useSearchParams } from 'react-router-dom';

export function useProgressParams(prefix: 'cable' | 'equipment' | 'report') {
  const [params, setParams] = useSearchParams();
  const values = Object.fromEntries(
    [...params]
      .filter(([key]) => key.startsWith(prefix + '.'))
      .map(([key, value]) => [key.slice(prefix.length + 1), value]),
  );
  function select(selection: Record<string, string | number | undefined>) {
    const next = new URLSearchParams(params);
    for (const key of Object.keys(values)) next.delete(prefix + '.' + key);
    for (const [key, value] of Object.entries(selection)) {
      if (value !== undefined && key !== 'asOf' && !(key === 'page' && value === 1))
        next.set(prefix + '.' + key, String(value));
    }
    setParams(next, { replace: true });
  }
  return { values, select };
}
