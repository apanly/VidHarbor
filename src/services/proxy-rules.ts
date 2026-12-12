import type { DatabaseConnection } from '../db/client.js';
import { BusinessError } from '../errors.js';

interface ProxyRule {
  id: number;
  proxyId: number | null;
  domains: string[];
}

// Match DNS labels only. Never treat a URL, wildcard or IP address as a suffix.
const domainPattern =
  /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

function parseDomain(value: unknown): string {
  if (typeof value !== 'string' || value.length > 253 || !domainPattern.test(value.toLowerCase())) {
    throw new BusinessError('VALIDATION_ERROR', 'invalid domain');
  }
  return value.toLowerCase();
}

export function listProxyRules(db: DatabaseConnection): ProxyRule[] {
  const rows = db
    .prepare('SELECT id, proxy_id AS proxyId, domains FROM proxy_rules ORDER BY id')
    .all() as Array<{ id: number; proxyId: number | null; domains: string }>;
  return rows.map((row) => ({ ...row, domains: JSON.parse(row.domains) }));
}

export function saveProxyRule(db: DatabaseConnection, input: unknown, id?: number): ProxyRule {
  if (
    !input ||
    typeof input !== 'object' ||
    Object.keys(input).length !== 2 ||
    !('domains' in input) ||
    !Array.isArray(input.domains) ||
    !input.domains.length ||
    !('proxyId' in input) ||
    (input.proxyId !== null &&
      (typeof input.proxyId !== 'number' ||
        !Number.isSafeInteger(input.proxyId) ||
        input.proxyId < 1))
  ) {
    throw new BusinessError('VALIDATION_ERROR', 'invalid routing rule');
  }
  const { proxyId } = input;
  const domains = input.domains.map(parseDomain);
  if (proxyId !== null && !db.prepare('SELECT 1 FROM proxies WHERE id = ?').get(proxyId)) {
    throw new BusinessError('PROXY_NOT_FOUND', 'proxy not found');
  }
  const used = new Set(
    listProxyRules(db)
      .filter((rule) => rule.id !== id)
      .flatMap((rule) => rule.domains),
  );
  for (const domain of domains) {
    if (used.has(domain)) throw new BusinessError('PROXY_DOMAIN_EXISTS', domain);
    used.add(domain);
  }
  const json = JSON.stringify(domains);
  if (id === undefined) {
    const result = db
      .prepare('INSERT INTO proxy_rules (domains, proxy_id) VALUES (?, ?)')
      .run(json, proxyId);
    return { id: Number(result.lastInsertRowid), domains, proxyId };
  }
  if (
    !db
      .prepare('UPDATE proxy_rules SET domains = ?, proxy_id = ? WHERE id = ?')
      .run(json, proxyId, id).changes
  ) {
    throw new BusinessError('PROXY_RULE_NOT_FOUND', 'routing rule not found');
  }
  return { id, domains, proxyId };
}

export function deleteProxyRule(db: DatabaseConnection, id: number): void {
  if (!db.prepare('DELETE FROM proxy_rules WHERE id = ?').run(id).changes) {
    throw new BusinessError('PROXY_RULE_NOT_FOUND', 'routing rule not found');
  }
}

export function matchProxyRule(db: DatabaseConnection, url: string): number | null {
  const host = new URL(url).hostname.replace(/\.$/, '');
  let longest = 0;
  let proxyId: number | null = null;
  for (const rule of listProxyRules(db)) {
    for (const domain of rule.domains) {
      if (domain.length > longest && (host === domain || host.endsWith('.' + domain))) {
        longest = domain.length;
        proxyId = rule.proxyId;
      }
    }
  }
  return proxyId;
}
