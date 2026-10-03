import {
    fetchVersionInfo,
    getSecurityAdvisories,
    getSPDXLicenses,
    type PackageSystem,
    type DepsDevVersionInfo
} from '../api/depsdev';
import { fetchOsvVuln } from '../api/osv';
import type { DependencySource, GraphNodeData } from '../graph/resolver';

const ENRICHMENT_CONCURRENCY = 8;

/** Cap OSV lookups per node — packages like node-forge carry 8+ advisories. */
const MAX_ADVISORY_LOOKUPS = 8;

function sourceToPackageSystem(source?: DependencySource): PackageSystem | null {
    switch (source) {
        case 'npm': return 'NPM';
        case 'pypi': return 'PYPI';
        case 'crates': return 'CARGO';
        case 'go': return 'GO';
        case 'nuget': return 'NUGET';
        default: return null;
    }
}

/**
 * Fetch OSV details for the advisory ids deps.dev reported. Runs in the
 * same worker slot right after the deps.dev call so the two stay ordered
 * (external metadata enrichment runs concurrently and can't see them).
 */
async function fetchAdvisoryDetails(ids: string[], signal?: AbortSignal): Promise<GraphNodeData['advisories']> {
    const details = await Promise.all(
        ids.slice(0, MAX_ADVISORY_LOOKUPS).map(id => fetchOsvVuln(id, signal))
    );
    const found = details.filter((d): d is NonNullable<typeof d> => d !== null);
    // OSV can miss ids deps.dev knows — keep a bare-id entry so it still links out
    const covered = new Set(found.map(d => d.id));
    const missing = ids.filter(id => !covered.has(id)).map(id => ({ id }));
    return [...found, ...missing];
}

function applyVersionInfo(nodeData: Partial<GraphNodeData>, versionInfo: DepsDevVersionInfo): void {
    nodeData.spdxLicenses = getSPDXLicenses(versionInfo);
    nodeData.externalLinks = versionInfo.links || [];
}

export async function enrichWithDepsDevData(
    nodeData: Partial<GraphNodeData>,
    packageName: string,
    version: string,
    source?: DependencySource,
    signal?: AbortSignal
): Promise<Partial<GraphNodeData>> {
    const system = sourceToPackageSystem(source);

    if (!system) {
        return nodeData;
    }

    try {
        const versionInfo = await fetchVersionInfo(system, packageName, version, signal);
        applyVersionInfo(nodeData, versionInfo);
        const advisoryIds = getSecurityAdvisories(versionInfo);
        if (advisoryIds.length > 0) {
            nodeData.advisories = await fetchAdvisoryDetails(advisoryIds, signal);
        }
        return nodeData;
    } catch (error) {
        if (signal?.aborted) return nodeData;
        console.warn(`[deps.dev] Failed to enrich ${packageName}@${version}:`, error);
        return nodeData;
    }
}

export async function enrichBulkWithDepsDevData(
    nodes: Map<string, GraphNodeData>,
    source?: DependencySource,
    signal?: AbortSignal
): Promise<void> {
    const system = sourceToPackageSystem(source);

    if (!system) {
        return;
    }

    // Process with a bounded worker pool — firing one request per node at once
    // would hammer api.deps.dev and trigger rate limiting + retries
    const entries = Array.from(nodes.values());
    let cursor = 0;

    const worker = async () => {
        while (cursor < entries.length && !signal?.aborted) {
            const nodeData = entries[cursor++];
            try {
                const versionInfo = await fetchVersionInfo(system, nodeData.pkgName, nodeData.version, signal);
                applyVersionInfo(nodeData, versionInfo);
                const advisoryIds = getSecurityAdvisories(versionInfo);
                if (advisoryIds.length > 0) {
                    nodeData.advisories = await fetchAdvisoryDetails(advisoryIds, signal);
                }
            } catch (error) {
                if (signal?.aborted) return;
                console.warn(`[deps.dev] Failed to enrich ${nodeData.pkgName}@${nodeData.version}:`, error);
            }
        }
    };

    await Promise.all(
        Array.from({ length: Math.min(ENRICHMENT_CONCURRENCY, entries.length) }, () => worker())
    );
}

export function getDepsDevVersionInfo(
    system: PackageSystem,
    packageName: string,
    version: string,
    signal?: AbortSignal
): Promise<DepsDevVersionInfo> {
    return fetchVersionInfo(system, packageName, version, signal);
}
