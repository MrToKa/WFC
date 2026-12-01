import { getApiBaseUrl } from './http';
import { isPrivateAccountKeyOrigin } from '../../shared/accountKeyTransport';

const endpoint = () => new URL(getApiBaseUrl() + '/api/users/me/openai-key', window.location.href);
const secure = (url: URL) =>
  url.protocol === 'https:' ||
  (url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname));

export function accountKeyTransport() {
  const page = new URL(window.location.href);
  const api = endpoint();
  if (secure(page) && secure(api)) return 'secure';
  return api.origin === page.origin && isPrivateAccountKeyOrigin(page.origin)
    ? 'lan-http'
    : 'blocked';
}

export const accountKeyTransportHint =
  'Open WFC over HTTPS or localhost, or ask your administrator to enable this LAN address.';
export class AccountKeyTransportError extends Error {
  constructor() {
    super(accountKeyTransportHint);
  }
}

export async function accountKeyStatus(token: string, signal?: AbortSignal) {
  return keyRequest(token, 'GET', undefined, signal);
}

export async function keyRequest(
  token: string,
  method: 'GET' | 'PUT' | 'DELETE',
  apiKey?: string,
  signal?: AbortSignal,
) {
  const transport = accountKeyTransport();
  if (transport === 'blocked') throw new AccountKeyTransportError();
  const response = await fetch(endpoint().href, {
    method,
    signal,
    cache: 'no-store',
    redirect: 'error',
    referrerPolicy: transport === 'lan-http' ? 'same-origin' : 'no-referrer',
    headers: {
      Authorization: 'Bearer ' + token,
      ...(method === 'PUT' && { 'Content-Type': 'application/json' }),
    },
    body: method === 'PUT' ? JSON.stringify({ apiKey }) : undefined,
  });
  if (
    transport === 'lan-http' &&
    (response.status === 403 ||
      (response.ok && response.headers.get('WFC-Account-Key-Transport') !== 'lan-http'))
  ) {
    throw new AccountKeyTransportError();
  }
  if (!response.ok) {
    if (method === 'PUT' && response.status === 400) throw Error('Enter a valid OpenAI API key.');
    if (method === 'PUT' && response.status === 503)
      throw Error('Secure key storage is unavailable. Contact your administrator.');
    throw Error('Unable to access your API key settings.');
  }
  const data = await response.json();
  if (typeof data?.configured !== 'boolean') throw Error('Could not verify API key status.');
  return data.configured as boolean;
}
