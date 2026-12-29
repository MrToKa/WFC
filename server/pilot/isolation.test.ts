// @vitest-environment node
import { randomUUID } from 'node:crypto';
import type { EntraSettings } from '../authorization/pilot.js';
import { describe, expect, it, vi } from 'vitest';
import { assertIsolatedEnvironment } from './isolation.js';
import { accessHttp, entraHttp } from './identityHttp.js';

const settings: EntraSettings = {
  mode: 'entra',
  tenantId: randomUUID(),
  clientId: randomUUID(),
  groupId: randomUUID(),
  origin: 'https://pilot.example.test',
  authContext: 'c1',
  access: {
    team: 'test-team',
    audience: 'a'.repeat(64),
    bindings: [{ subject: randomUUID(), userId: randomUUID() }],
  },
};
const secret = randomUUID();
const certs = 'https://test-team.cloudflareaccess.com/cdn-cgi/access/certs';
const base = 'https://login.microsoftonline.com/' + settings.tenantId;
const token = base + '/oauth2/v2.0/token';
const keys = base + '/discovery/v2.0/keys';
const signal = new AbortController().signal;
const headers = { authorization: 'test', cookie: 'test', referer: 'test' };
const get = { method: 'GET', signal, headers, body: undefined, redirect: 'manual' } as const;
const accessGet = { ...get, headers: new Headers(headers) };
const post = (body: URLSearchParams) => ({ ...get, method: 'POST', body });
const fields = {
  client_id: settings.clientId,
  client_secret: secret,
  grant_type: 'authorization_code',
  redirect_uri: settings.origin + '/api/auth/callback',
  code: randomUUID(),
  code_verifier: randomUUID(),
};

describe('pilot isolation', () => {
  it.each([
    'WFC_ASSISTANT_URL',
    'WFC_ASSISTANT_API_URL',
    'WFC_ACCOUNT_KEY_FILE',
    'WFC_ACCOUNT_KEY_HTTP_ORIGIN',
    'OPENAI_API_KEY',
    'AZURE_OPENAI_ENDPOINT',
    'WFC_PILOT_AI_TOKEN',
    'wfc_mcp_server',
    'WAREHOUSE_URL',
    'WFC_REVIT_TOKEN',
  ])('blocks even an empty %s setting', (name) => {
    expect(() => assertIsolatedEnvironment({ [name]: '' })).toThrow(/Remove assistant/);
  });
  it('accepts pilot identity and storage settings', () => {
    expect(() =>
      assertIsolatedEnvironment({
        WFC_PILOT_ENTRA_SECRET_FILE: 'test',
        WFC_PILOT_DATABASE_URL_FILE: 'test',
        WFC_PILOT_TLS_KEY: 'test',
      }),
    ).not.toThrow();
  });
  it('allows only key downloads and the code exchange, without forwarding unrelated headers', async () => {
    const send = vi.fn(async (_url: string, _options: unknown) => Response.json({}));
    const entra = entraHttp(settings, secret, send);
    await accessHttp(settings.access, send)(certs, accessGet);
    await entra(keys, get);
    await entra(token, post(new URLSearchParams(fields)));
    expect(send.mock.calls).toEqual([
      [
        certs,
        {
          method: 'GET',
          signal,
          redirect: 'manual',
          headers: new Headers({ accept: 'application/json' }),
        },
      ],
      [keys, { ...get, headers: { accept: 'application/json, application/jwk-set+json' } }],
      [
        token,
        {
          ...post(new URLSearchParams(fields)),
          headers: {
            accept: 'application/json',
            'content-type': 'application/x-www-form-urlencoded;charset=UTF-8',
          },
        },
      ],
    ]);
    expect(Array.from((send.mock.calls[0][1] as typeof accessGet).headers.keys())).toEqual([
      'accept',
    ]);
  });
  it('rejects other teams, tenants, query strings, methods and grant fields before transport', async () => {
    const send = vi.fn(async () => Response.json({}));
    const entra = entraHttp(settings, secret, send);
    const access = accessHttp(settings.access, send);
    for (const url of [certs + '?q=test', certs.replace('test-team', 'other'), keys])
      await expect(access(url, accessGet)).rejects.toThrow(/rejected/);
    for (const url of [token, certs, keys + '?q=test', keys.replace(settings.tenantId, 'common')])
      await expect(entra(url, get)).rejects.toThrow(/rejected/);
    for (const url of [
      keys,
      token + '?q=test',
      token.replace('https:', 'http:'),
      token.replace(settings.tenantId, 'common'),
    ])
      await expect(entra(url, post(new URLSearchParams(fields)))).rejects.toThrow(/rejected/);
    for (const field of Object.keys(fields)) {
      const params = new URLSearchParams(fields);
      params.set(field, field.startsWith('code') ? '' : 'other');
      await expect(entra(token, post(params))).rejects.toThrow(/rejected/);
    }
    for (const extra of ['code', 'prompt']) {
      const params = new URLSearchParams(fields);
      params.append(extra, 'test');
      await expect(entra(token, post(params))).rejects.toThrow(/rejected/);
    }
    expect(send).not.toHaveBeenCalled();
  });
  it.each([302, 307, 401, 503])('fails closed on HTTP %i', async (status) => {
    const send = vi.fn(
      async () => new Response(null, { status, headers: { location: 'https://other.invalid' } }),
    );
    await expect(
      entraHttp(settings, secret, send)(token, post(new URLSearchParams(fields))),
    ).rejects.toThrow(/rejected/);
    await expect(accessHttp(settings.access, send)(certs, accessGet)).rejects.toThrow(/rejected/);
    expect(send).toHaveBeenCalledTimes(2);
  });
});
