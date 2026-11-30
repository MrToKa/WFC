import { getApiBaseUrl } from './http';

const endpoint = () => new URL(getApiBaseUrl() + '/api/users/me/openai-key', window.location.href);
const secure = (url: URL) =>
  url.protocol === 'https:' ||
  (url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname));

export const canManageApiKey = () => secure(new URL(window.location.href)) && secure(endpoint());

export async function accountKeyStatus(token: string, signal?: AbortSignal) {
  return keyRequest(token, 'GET', undefined, signal);
}

export async function keyRequest(
  token: string,
  method: 'GET' | 'PUT' | 'DELETE',
  apiKey?: string,
  signal?: AbortSignal,
) {
  if (!canManageApiKey()) throw Error('Open WFC over HTTPS or localhost to manage your API key.');
  const response = await fetch(endpoint().href, {
    method,
    signal,
    cache: 'no-store',
    redirect: 'error',
    referrerPolicy: 'no-referrer',
    headers: {
      Authorization: 'Bearer ' + token,
      ...(method === 'PUT' && { 'Content-Type': 'application/json' }),
    },
    body: method === 'PUT' ? JSON.stringify({ apiKey }) : undefined,
  });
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
