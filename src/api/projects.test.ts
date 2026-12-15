import { afterEach, describe, expect, it, vi } from 'vitest';
import { fetchProject, updateProject } from './projects';

afterEach(() => vi.unstubAllGlobals());

describe('project request scope', () => {
  it('only requests compact project data when asked and forwards the cancellation signal', async () => {
    const fetch = vi.fn(async (_url: string, _options: RequestInit) => Response.json({ project: {} }));
    vi.stubGlobal('fetch', fetch);
    const { signal } = new AbortController();
    await fetchProject('one', 'session', { compact: true, signal });
    await fetchProject('one', 'session');
    expect(fetch.mock.calls.map(([url]) => new URL(url).search)).toEqual(['?compact=1', '']);
    expect(fetch.mock.calls[0][1].signal).toBe(signal);
    expect(fetch.mock.calls[1][1].signal).toBeUndefined();
  });

  it('preserves a cancellation raised while reading the project response', async () => {
    const response = Response.json({});
    const controller = new AbortController();
    const cancelled = new DOMException('Aborted', 'AbortError');
    vi.spyOn(response, 'json').mockImplementation(async () => {
      controller.abort();
      throw cancelled;
    });
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response));
    await expect(fetchProject('one', 'session', { signal: controller.signal })).rejects.toBe(cancelled);
  });

  it('forwards cancellation for a settings edit without changing the saved fields', async () => {
    const fetch = vi.fn(async (_url: string, _options: RequestInit) => Response.json({ project: {} }));
    vi.stubGlobal('fetch', fetch);
    const controller = new AbortController();
    await updateProject('session', 'one', { connectionGap: 1.125 }, controller.signal);
    const [url, options] = fetch.mock.calls[0];
    expect(new URL(url).pathname).toBe('/api/projects/one');
    expect(options.method).toBe('PATCH');
    expect(options.body).toBe('{"connectionGap":1.125}');
    expect(options.signal).toBe(controller.signal);
    controller.abort();
    expect(options.signal?.aborted).toBe(true);
  });
});
