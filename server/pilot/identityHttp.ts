import type { FetchImplementation } from 'jose';
import type { CustomFetch } from 'openid-client';
import type { AccessSettings, EntraSettings } from '../authorization/pilot.js';

// Rebuild requests rather than forwarding caller headers, cookies, or referrers.
// Only these three exact HTTPS destinations are needed by the two libraries.
const json = 'application/json';
const form = 'application/x-www-form-urlencoded;charset=UTF-8';
const deny = (): never => {
  throw Error('Pilot identity request rejected');
};

async function checked(response: Response) {
  if (response.redirected || response.status !== 200) {
    await response.body?.cancel();
    return deny();
  }
  return response;
}

export function accessHttp(
  settings: AccessSettings,
  send: FetchImplementation = fetch,
): FetchImplementation {
  const certs = 'https://' + settings.team + '.cloudflareaccess.com/cdn-cgi/access/certs';
  return async (url, options) => {
    if (url !== certs || options.method !== 'GET') return deny();
    return checked(
      await send(certs, {
        method: 'GET',
        headers: new Headers({ accept: json }),
        signal: options.signal,
        redirect: 'manual',
      }),
    );
  };
}

export function entraHttp(
  settings: EntraSettings,
  secret: string,
  transport?: CustomFetch,
): CustomFetch {
  const send = transport ?? fetch;
  const base = 'https://login.microsoftonline.com/' + settings.tenantId;
  const keys = base + '/discovery/v2.0/keys';
  const token = base + '/oauth2/v2.0/token';
  return async (url, { method, signal, body }) => {
    if (url === keys && method === 'GET' && body === undefined) {
      return checked(
        await send(keys, {
          method,
          signal,
          redirect: 'manual',
          body: undefined,
          headers: { accept: json + ', application/jwk-set+json' },
        }),
      );
    }
    if (url !== token || method !== 'POST' || !(body instanceof URLSearchParams)) return deny();
    const expected = {
      client_id: settings.clientId,
      client_secret: secret,
      grant_type: 'authorization_code',
      redirect_uri: settings.origin + '/api/auth/callback',
    };
    const code = body.get('code'),
      verifier = body.get('code_verifier');
    if (
      !code ||
      !verifier ||
      body.size !== 6 ||
      Object.entries(expected).some(([field, value]) => body.get(field) !== value)
    )
      return deny();
    const request = new URLSearchParams({ ...expected, code, code_verifier: verifier });
    return checked(
      await send(token, {
        method,
        signal,
        redirect: 'manual',
        body: request,
        headers: { accept: json, 'content-type': form },
      }),
    );
  };
}
