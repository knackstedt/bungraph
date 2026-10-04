import { useCallback, useRef, useState } from 'react';
import type { ComparisonSpec } from '../components/ComparisonInput';
import type { ComparisonSide } from '../components/ComparisonView';
import { buildGraph, type GraphSpec } from '../graph/pipeline';
import type { ResolvedGraph } from '../graph/resolver';
import type { TimelineVersion } from '../graph/timeline';
import { isAbortError } from '../utils/retry';
import { parseManifestContent } from '../utils/fetchManifest';

export type ViewMode = 'graph' | 'compare' | 'timeline';

const emptyComparisonSide = (): ComparisonSide => ({
    title: '',
    nodes: [],
    edges: [],
    isLoading: false,
    progress: { resolved: 0, total: 0 },
    loadingLabel: '',
    error: null
});

function toGraphSpec(spec: ComparisonSpec): GraphSpec {
    if (spec.type === 'file' && spec.fileContent) {
        const manifest = parseManifestContent(spec.fileContent, spec.source, spec.name || 'manifest');
        if (!manifest) {
            throw new Error(`Unsupported registry: ${spec.source}`);
        }
        return { kind: 'manifest', manifest };
    }
    if (spec.name) {
        return { kind: 'package', ecosystem: spec.source, name: spec.name, version: spec.version };
    }
    throw new Error('Invalid spec: no name or file content');
}

/**
 * The app's three views as a single mode union — 'graph', 'compare' and
 * 'timeline' are mutually exclusive, so one field replaces the pair of
 * booleans that could drift out of sync. Also owns all mode-specific
 * state (comparison specs/sides, timeline versions) and the per-side
 * resolution lifecycle for comparison mode.
 */
export function useViewMode() {
    const [mode, setMode] = useState<ViewMode>('graph');

    // --- compare ---
    const [leftSpec, setLeftSpec] = useState<ComparisonSpec | null>(null);
    const [rightSpec, setRightSpec] = useState<ComparisonSpec | null>(null);
    const [leftData, setLeftData] = useState<ComparisonSide>(emptyComparisonSide);
    const [rightData, setRightData] = useState<ComparisonSide>(emptyComparisonSide);
    const [fitLeft, setFitLeft] = useState(0);
    const [fitRight, setFitRight] = useState(0);
    const comparisonAbortRef = useRef<Partial<Record<'left' | 'right', AbortController>>>({});

    // --- timeline ---
    const [timelineVersions, setTimelineVersions] = useState<TimelineVersion[]>([]);
    const timelineGraphCacheRef = useRef<Map<string, ResolvedGraph>>(new Map());

    const generateSide = useCallback(async (
        spec: ComparisonSpec,
        side: 'left' | 'right',
        showPeerDeps: boolean
    ) => {
        comparisonAbortRef.current[side]?.abort();
        const controller = new AbortController();
        comparisonAbortRef.current[side] = controller;
        const setSideData = side === 'left' ? setLeftData : setRightData;

        setSideData(prev => ({
            ...prev,
            isLoading: true,
            error: null,
            loadingLabel: `Resolving ${spec.name || 'dependencies'}...`,
            progress: { resolved: 0, total: 1 }
        }));

        let lastProgress = { resolved: 0, total: 0 };

        try {
            const built = await buildGraph(toGraphSpec(spec), {
                signal: controller.signal,
                showPeerDeps,
                onProgress: (resolved, total) => {
                    lastProgress = { resolved, total };
                    setSideData(prev => ({ ...prev, progress: { resolved, total } }));
                },
                onStage: label => setSideData(prev => ({ ...prev, loadingLabel: label }))
            });

            setSideData({
                title: spec.name || 'Unknown',
                subtitle: spec.version ? `v${spec.version}` : undefined,
                nodes: built.nodes,
                edges: built.edges,
                isLoading: false,
                progress: lastProgress,
                loadingLabel: '',
                error: null
            });

            (side === 'left' ? setFitLeft : setFitRight)(s => s + 1);
        } catch (err: unknown) {
            if (isAbortError(err)) {
                return;
            }
            const message = err instanceof Error ? err.message : 'Failed to generate graph';
            setSideData(prev => ({ ...prev, isLoading: false, error: message }));
        }
    }, []);

    const compare = useCallback(async (
        left: ComparisonSpec,
        right: ComparisonSpec,
        showPeerDeps: boolean
    ) => {
        await Promise.all([
            generateSide(left, 'left', showPeerDeps),
            generateSide(right, 'right', showPeerDeps)
        ]);
    }, [generateSide]);

    const enterCompare = useCallback(() => setMode('compare'), []);

    const enterTimeline = useCallback((versions: TimelineVersion[]) => {
        comparisonAbortRef.current.left?.abort();
        comparisonAbortRef.current.right?.abort();
        timelineGraphCacheRef.current.clear();
        setTimelineVersions(versions);
        setMode('timeline');
    }, []);

    /** Leave whichever mode is active and return to the single graph. */
    const exitToGraph = useCallback(() => {
        comparisonAbortRef.current.left?.abort();
        comparisonAbortRef.current.right?.abort();
        setMode('graph');
    }, []);

    /** "Compare Different Versions" — clear inputs and results, stay in compare. */
    const resetComparison = useCallback(() => {
        comparisonAbortRef.current.left?.abort();
        comparisonAbortRef.current.right?.abort();
        setLeftSpec(null);
        setRightSpec(null);
        setLeftData(emptyComparisonSide());
        setRightData(emptyComparisonSide());
    }, []);

    return {
        mode,
        isCompare: mode === 'compare',
        isTimeline: mode === 'timeline',
        enterCompare,
        enterTimeline,
        exitToGraph,
        // compare
        leftSpec, rightSpec, setLeftSpec, setRightSpec,
        leftData, rightData, setLeftData, setRightData,
        fitLeft, fitRight,
        compare, generateSide, resetComparison,
        // timeline
        timelineVersions,
        timelineGraphCacheRef
    };
}
