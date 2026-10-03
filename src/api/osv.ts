import { LIVE_TTL, PersistentCache } from '../utils/cache';

/**
 * osv.dev — human-readable details for a vulnerability ID (GHSA-xxxx,
 * CVE-xxxx, ...). deps.dev only hands us bare advisory IDs; this feed
 * adds the summary and severity label needed to rank them.
 *
 * CORS-enabled, no key required. Best-effort: failures return null.
 */

export interface OsvVulnDetail {
    id: string;
    summary?: string;
    /** Normalized severity label: CRITICAL | HIGH | MEDIUM | LOW | UNKNOWN */
    severity?: string;
    /** CVSS vector string, when the advisory carries one */
    cvss?: string;
    /** CWE ids, e.g. CWE-295 */
    cwes?: string[];
}

interface OsvVulnResponse {
    id?: string;
    summary?: string;
    details?: string;
    severity?: Array<{ type?: string; score?: string }>;
    database_specific?: { severity?: string; cwe_ids?: string[] };
}

/** GitHub-style labels → normalized uppercase; unrecognized labels pass through. */
function normalizeSeverity(raw: unknown): string | undefined {
    if (typeof raw !== 'string' || !raw) return undefined;
    return raw.toUpperCase();
}

export async function fetchOsvVuln(id: string, signal?: AbortSignal): Promise<OsvVulnDetail | null> {
    return PersistentCache.getOrComputeRegistry(`osv:${id}`, async () => {
        try {
            const res = await fetch(`https://api.osv.dev/v1/vulns/${encodeURIComponent(id)}`, { signal });
            if (!res.ok) return null;
            const data = await res.json() as OsvVulnResponse;
            return {
                id,
                summary: data.summary || undefined,
                severity: normalizeSeverity(data.database_specific?.severity),
                cvss: data.severity?.find(s => s.type === 'CVSS_V3' || s.type === 'CVSS_V4')?.score || undefined,
                cwes: data.database_specific?.cwe_ids
            };
        } catch {
            return null;
        }
    }, LIVE_TTL); // advisory severity/details do get re-analyzed
}
