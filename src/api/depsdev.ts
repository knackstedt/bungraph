import { LIVE_TTL, PersistentCache } from '../utils/cache';
import { withRetry, PermanentError } from '../utils/retry';

export type PackageSystem = 'GO' | 'RUBYGEMS' | 'NPM' | 'CARGO' | 'MAVEN' | 'PYPI' | 'NUGET';

export const ECOSYSTEM_SYSTEMS = {
    npm: 'NPM',
    pypi: 'PYPI',
    crates: 'CARGO',
    go: 'GO',
    nuget: 'NUGET'
} as const;

export type EcosystemKey = keyof typeof ECOSYSTEM_SYSTEMS;

export function packageSystemFor(ecosystem: string): PackageSystem | null {
    return (ECOSYSTEM_SYSTEMS as Record<string, PackageSystem>)[ecosystem] ?? null;
}

export interface DepsDevVersionKey {
    system: PackageSystem;
    name: string;
    version: string;
}

export interface DepsDevPackageKey {
    system: PackageSystem;
    name: string;
}

export interface DepsDevVersion {
    versionKey: DepsDevVersionKey;
    publishedAt?: string;
    isDefault?: boolean;
    isDeprecated?: boolean;
    deprecationReason?: string;
}

export interface DepsDevPackage {
    packageKey: DepsDevPackageKey;
    versions: DepsDevVersion[];
}

export interface DepsDevLink {
    label: string;
    url: string;
}

export interface DepsDevAdvisory {
    id: string;
}

export interface DepsDevVersionInfo {
    versionKey: DepsDevVersionKey;
    publishedAt?: string;
    isDefault?: boolean;
    isDeprecated?: boolean;
    deprecationReason?: string;
    licenses?: string[];
    /** The deps.dev API field is `advisoryKeys`, not `advisories`. */
    advisoryKeys?: DepsDevAdvisory[];
    links?: DepsDevLink[];
}

function systemToString(system: PackageSystem): string {
    return system.toLowerCase();
}

export async function fetchPackage(system: PackageSystem, name: string, signal?: AbortSignal): Promise<DepsDevPackage> {
    const cacheKey = `depsdev:package:${system}:${name}`;

    const fetchAndCache = async (): Promise<DepsDevPackage> => {
        return await withRetry(async () => {
            // deps.dev expects single-encoded names — %40scope%2Fname works,
            // %252F (double-encoded) 404s
            const encodedName = encodeURIComponent(name);
            const systemStr = systemToString(system);
            const url = `https://api.deps.dev/v3/systems/${systemStr}/packages/${encodedName}`;

            const res = await fetch(url, { signal });
            
            if (res.status >= 400 && res.status < 500) {
                throw new PermanentError(`Package "${name}" not found in deps.dev (${res.status})`);
            }
            
            if (!res.ok) {
                throw new Error(`Failed to fetch package from deps.dev: ${res.statusText} (${res.status})`);
            }
            
            const data = await res.json() as DepsDevPackage;

            return data;
        }, 5, 2500, signal);
    };

    // Package-level data (version list, default version) changes on publish
    return PersistentCache.getOrComputeRegistry(cacheKey, fetchAndCache, LIVE_TTL);
}

export async function fetchVersionInfo(
    system: PackageSystem,
    name: string,
    version: string,
    signal?: AbortSignal
): Promise<DepsDevVersionInfo> {
    const cacheKey = `depsdev:version:${system}:${name}:${version}`;

    const fetchAndCache = async (): Promise<DepsDevVersionInfo> => {
        return await withRetry(async () => {
            const encodedName = encodeURIComponent(name);
            const encodedVersion = encodeURIComponent(version);
            const systemStr = systemToString(system);
            const url = `https://api.deps.dev/v3/systems/${systemStr}/packages/${encodedName}/versions/${encodedVersion}`;

            const res = await fetch(url, { signal });
            
            if (res.status >= 400 && res.status < 500) {
                throw new PermanentError(`Version "${version}" of package "${name}" not found in deps.dev (${res.status})`);
            }
            
            if (!res.ok) {
                throw new Error(`Failed to fetch version from deps.dev: ${res.statusText} (${res.status})`);
            }
            
            const data = await res.json() as DepsDevVersionInfo;

            return data;
        }, 5, 2500, signal);
    };

    return PersistentCache.getOrComputeRegistry(cacheKey, fetchAndCache);
}

export function getSecurityAdvisories(versionInfo: DepsDevVersionInfo): string[] {
    return versionInfo.advisoryKeys?.map(a => a.id) || [];
}

export function getSPDXLicenses(versionInfo: DepsDevVersionInfo): string[] {
    return versionInfo.licenses || [];
}
