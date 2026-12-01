// Accept only a canonical HTTP origin on an RFC 1918 IPv4 address.
export function isPrivateAccountKeyOrigin(origin: string): boolean {
  let url: URL;
  try {
    url = new URL(origin);
  } catch {
    return false;
  }
  if (url.protocol !== 'http:' || origin !== url.origin) return false;
  if (!/^\d+\.\d+\.\d+\.\d+$/.test(url.hostname)) return false;
  const [first, second] = url.hostname.split('.').map(Number);
  return (
    first === 10 ||
    (first === 192 && second === 168) ||
    (first === 172 && second >= 16 && second <= 31)
  );
}
