import { useCallback, useRef, useState } from 'react';
import { isAbortError, PermanentError } from '../utils/retry';
import { buildGraph, specLabel, type BuiltGraph, type GraphSpec } from '../graph/pipeline';
import type { ResolvedGraph } from '../graph/resolver';

export type ResolutionResult =
    | { status: 'ok'; graph: BuiltGraph }
    | { status: 'aborted' }
    /** Registry returned a permanent 404 for the root package */
    | { status: 'not-found' }
    | { status: 'error'; message: string };

export interface ResolutionControls {
    showPeerDeps?: boolean;
    onGraphIssues?: (graph: ResolvedGraph) => void;
}

/**
 * Owns the loading/abort lifecycle for the single-graph view: one
 * in-flight resolution at a time, progress + stage labels for the
 * loading overlay, and aborts that supersede rather than cancel blindly.
 * Comparison mode manages its own per-side lifecycles (see useViewMode).
 */
export function useGraphResolution() {
    const [isLoading, setIsLoading] = useState(false);
    const [progress, setProgress] = useState<{ resolved: number; total: number; }>({ resolved: 0, total: 0 });
    const [loadingLabel, setLoadingLabel] = useState('');
    const abortControllerRef = useRef<AbortController | null>(null);

    const run = useCallback(async (spec: GraphSpec, controls: ResolutionControls = {}): Promise<ResolutionResult> => {
        // Cancel any in-flight resolution — the new job owns the overlay
        abortControllerRef.current?.abort();
        const controller = new AbortController();
        abortControllerRef.current = controller;

        setIsLoading(true);
        setLoadingLabel(`Resolving ${specLabel(spec)}...`);
        setProgress({ resolved: 0, total: 1 });

        try {
            const graph = await buildGraph(spec, {
                signal: controller.signal,
                showPeerDeps: controls.showPeerDeps,
                onProgress: (resolved, total) => setProgress({ resolved, total }),
                onStage: setLoadingLabel,
                onGraphIssues: controls.onGraphIssues
            });
            return { status: 'ok', graph };
        } catch (err) {
            if (isAbortError(err) || controller.signal.aborted) {
                return { status: 'aborted' };
            }
            if (err instanceof PermanentError) {
                return { status: 'not-found' };
            }
            console.error(err);
            const message = err instanceof Error ? err.message : 'Failed to generate graph. Check console.';
            return { status: 'error', message };
        } finally {
            // Only clear loading if this job is still the current one — a
            // superseded job must not hide the newer one's progress
            if (abortControllerRef.current === controller) {
                setIsLoading(false);
            }
        }
    }, []);

    /** Abort the in-flight job without starting a new one (drag-and-drop). */
    const abort = useCallback(() => {
        abortControllerRef.current?.abort();
    }, []);

    return { run, abort, isLoading, progress, loadingLabel };
}
