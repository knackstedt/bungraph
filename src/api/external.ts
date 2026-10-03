import { LIVE_TTL, PersistentCache } from '../utils/cache';

/**
 * Optional third-party metadata feeds for rendered graph nodes.
 *
 * - bundlephobia: minified/gzip size for npm packages
 * - ungh.cc:      GitHub repository stats (stars, forks, last push)
 * - ecosyste.ms:  dependents/downloads/rank + repo metadata, all ecosystems
 * - libraries.io: dependents/rank (requires VITE_LIBRARIES_IO_KEY)
 * - osv.dev:      advisory details (see api/osv.ts)
 *
 * (repology was dropped: its API has no CORS support.)
 *
 * Every fetch is best-effort: failures return null/empty rather than
 * throwing, since these feeds are additive metadata, never blocking.
 */

export interface BundleSize {
    size: number;
    gzip: number;
}

export interface RepoStats {
    stars: number;
    forks: number;
    pushedAt?: string;
    /** Repo is archived/read-only — a strong abandonment signal */
    archived?: boolean;
    openIssues?: number;
    language?: string;
}

export interface LibrariesIoInfo {
    dependents?: number;
    stars?: number;
    rank?: number;
}

/**
 * Extract a GitHub `owner/repo` pair from common repository URL shapes:
 * `https://github.com/o/r`, `git+https://github.com/o/r.git`,
 * `git://github.com/o/r`, `github:o/r`.
 */
export function extractGithubRepo(url: string | undefined): { owner: string; repo: string; } | null {
    if (!url) return null;

    const shortHand = url.match(/^github:([^/\s]+)\/([^/\s]+)$/);
    if (shortHand) {
        return { owner: shortHand[1], repo: shortHand[2].replace(/\.git$/, '') };
    }

    const match = url.match(/github\.com[/:]([^/\s]+)\/([^/\s#?]+)/);
    if (!match) return null;

    return { owner: match[1], repo: match[2].replace(/\.git$/, '') };
}

/** bundlephobia — published bundle size for an npm package. */
export async function fetchBundleSize(name: string, version: string, signal?: AbortSignal): Promise<BundleSize | null> {
    return PersistentCache.getOrComputeRegistry(`bundlephobia:${name}@${version}`, async () => {
        try {
            const res = await fetch(`https://bundlephobia.com/api/size?package=${encodeURIComponent(name)}@${encodeURIComponent(version)}`, { signal });
            if (!res.ok) return null;
            const data = await res.json();
            if (typeof data?.size !== 'number' || typeof data?.gzip !== 'number') return null;
            return { size: data.size, gzip: data.gzip };
        } catch {
            return null;
        }
    });
}

export interface NpmFileArtifacts {
    /** Every file path in the published tarball (capped) */
    paths: string[];
}

interface UnpkgMetaEntry {
    path: string;
    /** MIME type for files (e.g. "application/wasm") — directories appear via nested `files` */
    type?: string;
    files?: UnpkgMetaEntry[];
}

const UNPKG_PATH_CAP = 4000;

/**
 * unpkg `?meta` — file listing for a published npm version.
 * Used to detect `.wasm` / `.node` / `binding.gyp` payloads that leave
 * no trace in registry metadata. npm package names are URL-safe, so the
 * scoped `@a/b` form is embedded verbatim (unpkg expects the slash).
 *
 * Response shape: { files: [{ path, type: "<mime>" }] } — flat for most
 * packages; a nested `files` array is handled defensively.
 */
export async function fetchPackageFileList(name: string, version: string, signal?: AbortSignal): Promise<NpmFileArtifacts | null> {
    return PersistentCache.getOrComputeRegistry(`unpkg-meta:${name}@${version}`, async () => {
        try {
            const res = await fetch(`https://unpkg.com/${name}@${encodeURIComponent(version)}/?meta`, { signal });
            if (!res.ok) return null;
            const data = await res.json() as { files?: UnpkgMetaEntry[] };
            const paths: string[] = [];
            const walk = (entries: UnpkgMetaEntry[] | undefined) => {
                for (const entry of entries || []) {
                    if (paths.length >= UNPKG_PATH_CAP) return;
                    if (entry.files) walk(entry.files);
                    else if (entry.path) paths.push(entry.path);
                }
            };
            walk(data.files);
            return { paths };
        } catch {
            return null;
        }
    });
}

/** ungh.cc — GitHub repo stats without requiring a token. */
export async function fetchRepoStats(owner: string, repo: string, signal?: AbortSignal): Promise<RepoStats | null> {
    return PersistentCache.getOrComputeRegistry(`ungh:${owner}/${repo}`, async () => {
        try {
            const res = await fetch(`https://ungh.cc/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`, { signal });
            if (!res.ok) return null;
            const data = await res.json();
            const r = data?.repo;
            if (!r || typeof r.stars !== 'number') return null;
            return { stars: r.stars, forks: r.forks ?? 0, pushedAt: r.pushedAt || undefined };
        } catch {
            return null;
        }
    }, LIVE_TTL);
}

/**
 * ecosyste.ms — free, CORS-enabled package index covering all five
 * ecosystems. Replaces repology (no CORS) and covers the libraries.io
 * use case without an API key.
 */
export const ECOSYSTE_REGISTRIES: Record<string, string> = {
    npm: 'npmjs.org',
    pypi: 'pypi.org',
    crates: 'crates.io',
    go: 'proxy.golang.org',
    nuget: 'nuget.org'
};

export interface EcosysteMsInfo {
    /** Packages that depend on this package */
    dependents?: number;
    /** Repos that depend on this package */
    dependentRepos?: number;
    /** Registry download count over `downloadsPeriod` */
    downloads?: number;
    downloadsPeriod?: string;
    /** rankings.average — percentile-ish 0–100 popularity score */
    rank?: number;
    /** First release timestamp — package age signal */
    firstPublish?: string;
    /** Repo metadata, when the package links a known repo */
    repoStats?: RepoStats;
    repoUrl?: string;
}

interface EcosysteRepoMeta {
    stargazers_count?: number;
    forks_count?: number;
    pushed_at?: string;
    archived?: boolean;
    open_issues_count?: number;
    language?: string;
}

interface EcosystePackageResponse {
    dependent_packages_count?: number;
    dependent_repos_count?: number;
    downloads?: number;
    downloads_period?: string;
    rankings?: { average?: number };
    first_release_published_at?: string;
    repository_url?: string;
    repo_metadata?: EcosysteRepoMeta | null;
}

export async function fetchEcosysteMsInfo(source: string, name: string, signal?: AbortSignal): Promise<EcosysteMsInfo | null> {
    const registry = ECOSYSTE_REGISTRIES[source];
    if (!registry) return null;

    return PersistentCache.getOrComputeRegistry(`ecosystems:${source}:${name}`, async () => {
        try {
            const res = await fetch(
                `https://packages.ecosyste.ms/api/v1/registries/${registry}/packages/${encodeURIComponent(name)}`,
                { signal }
            );
            if (!res.ok) return null;
            const data = await res.json() as EcosystePackageResponse;
            if (!data || typeof data !== 'object') return null;

            const rm = data.repo_metadata;
            return {
                dependents: data.dependent_packages_count,
                dependentRepos: data.dependent_repos_count,
                downloads: data.downloads,
                downloadsPeriod: data.downloads_period,
                rank: typeof data.rankings?.average === 'number' ? data.rankings.average : undefined,
                firstPublish: data.first_release_published_at || undefined,
                repoUrl: data.repository_url || undefined,
                repoStats: rm && typeof rm.stargazers_count === 'number' ? {
                    stars: rm.stargazers_count,
                    forks: rm.forks_count ?? 0,
                    pushedAt: rm.pushed_at || undefined,
                    archived: rm.archived,
                    openIssues: rm.open_issues_count,
                    language: rm.language || undefined
                } : undefined
            };
        } catch {
            return null;
        }
    }, LIVE_TTL);
}

const LIBRARIES_IO_PLATFORMS: Record<string, string> = {
    npm: 'npm',
    pypi: 'pypi',
    crates: 'cargo',
    go: 'go',
    nuget: 'nuget'
};

const librariesIoKey = (import.meta.env?.VITE_LIBRARIES_IO_KEY as string | undefined) || '';

export function isLibrariesIoEnabled(): boolean {
    return librariesIoKey.length > 0;
}

/** libraries.io — dependents/rank. Disabled unless an API key is configured. */
export async function fetchLibrariesIoInfo(source: string, name: string, signal?: AbortSignal): Promise<LibrariesIoInfo | null> {
    const platform = LIBRARIES_IO_PLATFORMS[source];
    if (!platform || !librariesIoKey) return null;

    return PersistentCache.getOrComputeRegistry(`librariesio:${platform}:${name}`, async () => {
        try {
            const res = await fetch(
                `https://libraries.io/api/${platform}/${encodeURIComponent(name)}?api_key=${encodeURIComponent(librariesIoKey)}`,
                { signal }
            );
            if (!res.ok) return null;
            const data = await res.json();
            if (!data || typeof data !== 'object') return null;
            return {
                dependents: typeof data.dependents_count === 'number' ? data.dependents_count : undefined,
                stars: typeof data.stars === 'number' ? data.stars : undefined,
                rank: typeof data.rank === 'number' ? data.rank : undefined
            };
        } catch {
            return null;
        }
    }, LIVE_TTL);
}
