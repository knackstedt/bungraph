import { extractGithubRepo, fetchBundleSize, fetchEcosysteMsInfo, fetchLibrariesIoInfo, fetchPackageFileList, fetchRepoStats, isLibrariesIoEnabled } from '../api/external';
import { detectNativeFromFileList, mergeNativeDetections } from '../graph/native';
import type { GraphNodeData } from '../graph/resolver';

const ENRICHMENT_CONCURRENCY = 6;

/**
 * Best-effort external metadata feeds for rendered nodes: bundlephobia
 * bundle sizes (npm), ungh repository stats (GitHub-backed projects),
 * ecosyste.ms package metrics (all ecosystems), and libraries.io metrics
 * when an API key is configured. Runs over a bounded worker pool;
 * individual feed failures are swallowed so enrichment never blocks the
 * graph.
 */
export async function enrichWithExternalMetadata(
    nodes: Map<string, GraphNodeData>,
    signal?: AbortSignal
): Promise<void> {
    const entries = Array.from(nodes.values()).filter(n => !n.isNotFound);
    const useLibrariesIo = isLibrariesIoEnabled();
    let cursor = 0;

    const worker = async () => {
        while (cursor < entries.length && !signal?.aborted) {
            const node = entries[cursor++];

            const tasks: Promise<void>[] = [];

            tasks.push(fetchEcosysteMsInfo(node.source ?? 'npm', node.pkgName, signal).then(info => {
                if (!info) return;
                node.ecosystemsMs = info;
                // ecosyste.ms knows the repo URL for ecosystems whose
                // registries don't report one
                if (!node.repoUrl && info.repoUrl) node.repoUrl = info.repoUrl;
            }));

            if (node.source === 'npm') {
                tasks.push(fetchBundleSize(node.pkgName, node.version, signal).then(size => {
                    if (size) node.bundleSize = size;
                }));
                // File-listing pass catches .wasm/.node payloads that leave
                // no trace in registry metadata (e.g. @dqbd/tiktoken)
                tasks.push(fetchPackageFileList(node.pkgName, node.version, signal).then(listing => {
                    if (!listing) return;
                    const detected = detectNativeFromFileList(listing.paths);
                    if (detected.kinds.length === 0) return;
                    const merged = mergeNativeDetections(
                        { kinds: node.nativeKinds || [], details: node.nativeDetails || [] },
                        detected
                    );
                    node.nativeKinds = merged.kinds;
                    node.nativeDetails = merged.details;
                    node.nativeArtifacts = {
                        wasm: listing.paths.filter(p => /\.wasm$/i.test(p)).slice(0, 20),
                        addons: listing.paths.filter(p => /\.node$/i.test(p)).slice(0, 20),
                        other: listing.paths.filter(p => /\.(so|dylib|dll)$/i.test(p) || /(^|\/)binding\.gyp$/i.test(p)).slice(0, 20)
                    };
                }));
            }

            if (useLibrariesIo && node.source) {
                tasks.push(fetchLibrariesIoInfo(node.source, node.pkgName, signal).then(info => {
                    if (info) node.librariesIo = info;
                }));
            }

            await Promise.all(tasks);

            // Repo stats: deps.dev SOURCE_REPO link when the registry itself
            // didn't report a repository URL. ungh (GitHub) is primary;
            // ecosyste.ms repo_metadata fills in for other hosts or on failure.
            let repoUrl = node.repoUrl;
            if (!repoUrl && node.externalLinks) {
                repoUrl = node.externalLinks
                    .find(l => /github\.com|gitlab\.com|bitbucket\.org/.test(l.url))?.url;
                if (repoUrl) node.repoUrl = repoUrl;
            }

            const gh = extractGithubRepo(repoUrl);
            if (gh) {
                const stats = await fetchRepoStats(gh.owner, gh.repo, signal);
                if (stats) node.repoStats = stats;
            }
            if (!node.repoStats && node.ecosystemsMs?.repoStats) {
                node.repoStats = node.ecosystemsMs.repoStats;
            }
        }
    };

    await Promise.all(
        Array.from({ length: Math.min(ENRICHMENT_CONCURRENCY, entries.length) }, () => worker())
    );
}
