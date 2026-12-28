// Use the public identity issuer for both the browser and server-side TLS requests.
export function ffaTransport(value) {
  const url = new URL(value);
  if (url.origin !== 'https://ffahub.net' || url.username || url.password) {
    throw new TypeError('Unexpected FFAHub authorization origin');
  }
  return url.href;
}
