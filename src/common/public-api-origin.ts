/** Keep generated media and payment links on the restored production backend. */
export function publicApiOrigin(value?: string): string {
  return (value ?? '')
    .trim()
    .replace(/\/+$/, '')
    .replace(/\/api$/i, '')
    .replace(
      /^https?:\/\/propertyloop-backend\.up\.railway\.app$/i,
      'https://propertyloopbackend-production.up.railway.app',
    );
}
