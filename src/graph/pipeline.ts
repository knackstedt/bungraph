import type { Edge, Node } from '@xyflow/react';
import { enrichGraph, loadEcosystem, type Ecosystem } from './ecosystems';
import { layoutGraph } from './layout';
import type { GraphNodeData, ProgressCallback, ResolvedGraph } from './resolver';
import { fetchManifestFromUrl, type FetchedManifest } from '../utils/fetchManifest';

export type AppGraphNode = Node<Record<string, unknown> & GraphNodeData>;
export type AppGraphEdge = Edge;

/**
 * What to graph:
 * - `package`:     a registry package name + optional version
 * - `manifest`:    an already-parsed manifest (dropped file, pasted content)
 * - `manifestUrl`: a URL to fetch and parse as a manifest
 */
export type GraphSpec =
    | { kind: 'package'; ecosystem: Ecosystem; name: string; version?: string }
    | { kind: 'manifest'; manifest: NonNullable<FetchedManifest> }
    | { kind: 'manifestUrl'; ecosystem: Ecosystem; url: string };

export interface GraphBuildEvents {
    signal?: AbortSignal;
    showPeerDeps?: boolean;
    onProgress?: ProgressCallback;
    /** Stage label updates for the loading overlay */
    onStage?: (label: string) => void;
    /** Non-fatal graph issues (resolution errors, cycles) after resolve */
    onGraphIssues?: (graph: ResolvedGraph) => void;
}

export interface BuiltGraph {
    nodes: AppGraphNode[];
    edges: AppGraphEdge[];
    tree: ResolvedGraph;
    /** The parsed manifest, for manifest/manifestUrl specs */
    manifest?: NonNullable<FetchedManifest>;
}

/** Display name for a spec, used in loading labels. */
export function specLabel(spec: GraphSpec): string {
    switch (spec.kind) {
        case 'package': return spec.name;
        case 'manifest': return spec.manifest.data.name;
        case 'manifestUrl': return spec.url;
    }
}

/**
 * Shared resolution pipeline: load the ecosystem driver, resolve the
 * dependency tree (package or manifest), run all enrichment passes, and
 * compute the ELK layout. Every graph-producing path — search, manifest
 * URL, drag-and-drop, comparison sides — funnels through here.
 */
export async function buildGraph(spec: GraphSpec, events: GraphBuildEvents = {}): Promise<BuiltGraph> {
    const { signal, showPeerDeps, onProgress, onStage, onGraphIssues } = events;
    // Parsed manifests carry their own ecosystem tag
    const ecosystem = spec.kind === 'manifest' ? spec.manifest.type : spec.ecosystem;
    const driver = await loadEcosystem(ecosystem);

    let manifest: NonNullable<FetchedManifest> | undefined;
    let tree: ResolvedGraph;

    switch (spec.kind) {
        case 'manifestUrl': {
            onStage?.(`Fetching manifest from ${spec.ecosystem}...`);
            const fetched = await fetchManifestFromUrl(spec.url, spec.ecosystem, signal);
            if (!fetched) {
                throw new Error('Failed to parse manifest');
            }
            manifest = fetched;
            break;
        }
        case 'manifest':
            manifest = spec.manifest;
            break;
    }

    if (manifest) {
        onStage?.(`Resolving ${manifest.data.name}...`);
        tree = await driver.resolveManifest(manifest, { showPeerDeps, signal }, onProgress);
    } else if (spec.kind === 'package') {
        tree = await driver.resolveTree(spec.name, spec.version, { showPeerDeps, signal }, onProgress);
    } else {
        throw new Error('Invalid spec: no package name or manifest');
    }

    onGraphIssues?.(tree);

    onStage?.('Enriching with deps.dev metadata…');
    await enrichGraph(driver, tree, signal);

    onStage?.('Computing layout…');
    const { nodes, edges } = await layoutGraph(tree);
    return { nodes, edges, tree, manifest };
}
