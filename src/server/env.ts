export function env(name: string): string {
  return process.env[name] ?? '';
}

export function requiredEnv(name: string): string {
  const value = env(name);
  if (!value) throw new Error(`${name} is not set`);
  return value;
}

export function webhookBaseUrl(): string {
  const url = new URL(requiredEnv('WEBHOOK_BASE_URL'));
  if (url.protocol !== 'https:' || url.username || url.password) {
    throw new Error('WEBHOOK_BASE_URL must be an HTTPS origin');
  }
  return url.origin;
}
