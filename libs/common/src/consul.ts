type ConsulService = {
  Node?: { Address?: string };
  Service?: { Address?: string; Port?: number };
};

const cursors = new Map<string, number>();

export async function registerWithConsul(name: string, port: number): Promise<void> {
  const consul = process.env.CONSUL_HTTP_ADDR;
  if (!consul) return;
  const id = `${name}-${process.env.HOSTNAME ?? 'local'}`;
  let lastError: unknown;
  for (let attempt = 0; attempt < 10; attempt++) {
    try {
      const response = await fetch(`${consul}/v1/agent/service/register`, {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          ID: id,
          Name: name,
          Address: name,
          Port: port,
          Check: { TCP: `${name}:${port}`, Interval: '10s', Timeout: '2s', DeregisterCriticalServiceAfter: '1m' },
        }),
        signal: AbortSignal.timeout(5_000),
      });
      if (response.ok) return;
      lastError = new Error(`Consul registration failed for ${name}: HTTP ${response.status}`);
    } catch (error) { lastError = error; }
    await new Promise((resolve) => setTimeout(resolve, 1_000));
  }
  throw lastError instanceof Error ? lastError : new Error(`Consul registration failed for ${name}`);
}

export async function discoverService(name: string, fallbackUrl: string): Promise<string> {
  const consul = process.env.CONSUL_HTTP_ADDR;
  if (!consul) return fallbackUrl;
  try {
    const response = await fetch(`${consul}/v1/health/service/${encodeURIComponent(name)}`, { signal: AbortSignal.timeout(2_000) });
    if (!response.ok) return fallbackUrl;
    const entries = await response.json() as ConsulService[];
    const usable = entries.filter((entry) => (entry.Service?.Address || entry.Node?.Address) && entry.Service?.Port);
    if (!usable.length) return fallbackUrl;
    const cursor = cursors.get(name) ?? 0;
    cursors.set(name, cursor + 1);
    const selected = usable[cursor % usable.length];
    const address = selected.Service?.Address || selected.Node?.Address;
    return `http://${address}:${selected.Service!.Port}`;
  } catch {
    return fallbackUrl;
  }
}
