import type { Edge, Node } from '@xyflow/react';
import { Check, Copy, GitCompare, Github, History, Package, Search, X } from 'lucide-react';
import { useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { ComparisonInput, type ComparisonSpec } from './components/ComparisonInput';
import { ComparisonView } from './components/ComparisonView';
import { GraphView } from './components/GraphView';
import { Legend } from './components/Legend';
import { LoadingOverlay } from './components/LoadingOverlay';
import { SidebarInfo } from './components/SidebarInfo';
import { TimelineView } from './components/TimelineView';
import { WarningTogglesPanel, type WarningToggles } from './components/WarningTogglesPanel';
import { ViewportContext } from './components/viewportContext';
import { useGraphResolution, type ResolutionResult } from './hooks/useGraphResolution';
import { useViewMode } from './hooks/useViewMode';
import { buildPackageIdentifier, buildURL, parsePackageVersion, parseURLState, updateURL, type CompareState } from './utils/urlState';

import { loadEcosystem } from './graph/ecosystems';
import { computeHighlightedGraph } from './graph/highlight';
import { fetchPackage, packageSystemFor } from './api/depsdev';
import { detectManifestFileName, detectManifestUrl, parseManifestContent } from './utils/fetchManifest';
import type { GraphNodeData, ResolvedGraph } from './graph/resolver';
import { MICROPACKAGE_SIZE_THRESHOLD } from './graph/resolver';
import { buildTimelineFromDepsDev } from './graph/timeline';

type NodeRelationship = 'selected' | 'upstream' | 'downstream' | 'dedicated' | 'both' | 'dimmed';
type AppGraphNode = Node<Record<string, unknown> & GraphNodeData & { relationship?: NodeRelationship; searchMatch?: boolean; }>;
type AppGraphEdge = Edge;

function App() {
  // View mode state machine + per-mode state (comparison sides, timeline)
  const viewMode = useViewMode();
  // Single-graph resolution lifecycle (abort, progress, loading overlay)
  const resolution = useGraphResolution();
  const { isLoading, progress, loadingLabel } = resolution;

  const [searchInput, setSearchInput] = useState('');
  const [selectedNode, setSelectedNode] = useState<string | null>(null);
  const [errorLine, setErrorLine] = useState<string | null>(null);
  const [warningLine, setWarningLine] = useState<string | null>(null);
  const [isDragging, setIsDragging] = useState(false);
  const [notFoundPackage, setNotFoundPackage] = useState<string | null>(null);
  const [fitViewSignal, setFitViewSignal] = useState(0);
  const [showPeerDeps, setShowPeerDeps] = useState(false);
  const [lastSearchedInput, setLastSearchedInput] = useState('');
  const [lastSearchedVersion, setLastSearchedVersion] = useState<string | undefined>(undefined);
  const [lastSearchedRegistry, setLastSearchedRegistry] = useState<'npm' | 'pypi' | 'crates' | 'go' | 'nuget'>('npm');
  const [searchRegistry, setSearchRegistry] = useState<'npm' | 'pypi' | 'crates' | 'go' | 'nuget'>('npm');
  const [manifestUrl, setManifestUrl] = useState<string | null>(null);
  const [timelineLoading, setTimelineLoading] = useState(false);
  const viewportContext = useContext(ViewportContext);
  const [copied, setCopied] = useState(false);

  const [warningToggles, setWarningToggles] = useState<WarningToggles>({
    maxDependencies: { enabled: false, value: 10 },
    singleMaintainer: false,
    prerelease: false,
    esmOnly: false,
    cjsOnly: false,
    // New visual highlights
    noRecentUpdates: { enabled: false, months: 24 },
    hasAvailableUpdates: false,
    unstableVersion: false,
    suspiciousVersion: false,
    nonOsiLicense: { enabled: false, licenses: '' },
    staleTopLevel: false
  });
  const [micropackageThreshold, setMicropackageThreshold] = useState(MICROPACKAGE_SIZE_THRESHOLD);

  // Graph search state
  const [graphSearchQuery, setGraphSearchQuery] = useState('');
  const [graphSearchInput, setGraphSearchInput] = useState('');

  const [graphData, setGraphData] = useState<{ nodes: AppGraphNode[], edges: AppGraphEdge[]; }>({
    nodes: [],
    edges: []
  });

  /** Surface non-fatal resolution issues (errors → console, cycles → warning line). */
  const reportGraphIssues = useCallback((tree: ResolvedGraph) => {
    if (tree.errors.length > 0) {
      console.warn('Dependency resolution had errors:', tree.errors);
    }
    if (tree.cycles.length > 0) {
      console.warn('Dependency cycles detected:', tree.cycles);
      setWarningLine(`Detected ${tree.cycles.length} dependency cycle${tree.cycles.length === 1 ? '' : 's'}.`);
    }
  }, []);

  /** Publish a resolution result to the single-graph view + error surfaces. */
  const applyResolutionResult = useCallback((result: ResolutionResult, rootLabel: string) => {
    switch (result.status) {
      case 'ok':
        setGraphData({ nodes: result.graph.nodes, edges: result.graph.edges });
        setSelectedNode(null);
        setFitViewSignal(s => s + 1);
        break;
      case 'not-found':
        setNotFoundPackage(rootLabel);
        break;
      case 'error':
        setErrorLine(result.message);
        break;
      // 'aborted' — a newer job owns the view, nothing to do
    }
  }, []);

  const handleCompare = async () => {
    const { leftSpec, rightSpec } = viewMode;
    if (!leftSpec || !rightSpec) return;

    // Update URL with comparison state
    const compareState: CompareState = {
      ecosystem: leftSpec.source,
      oldPackage: leftSpec.name || '',
      oldVersion: leftSpec.version,
      newPackage: rightSpec.name || '',
      newVersion: rightSpec.version
    };
    updateURL({
      ecosystem: leftSpec.source,
      pkg: leftSpec.name || '',
      filters: warningToggles,
      showPeerDeps,
      version: leftSpec.version,
      compare: compareState,
      micropackageThreshold
    });

    await viewMode.compare(leftSpec, rightSpec, showPeerDeps);
  };

  // Restore state from URL — runs on mount and on hashchange (back/forward nav)
  function restoreFromUrl() {
    const urlState = parseURLState();
    if (urlState) {
      // Check for comparison mode first
      if (urlState.compare) {
        viewMode.enterCompare();
        setSearchRegistry(urlState.compare.ecosystem);
        setLastSearchedRegistry(urlState.compare.ecosystem);

        // Set up left spec
        const leftSpec: ComparisonSpec = {
          type: 'package',
          source: urlState.compare.ecosystem,
          name: urlState.compare.oldPackage,
          version: urlState.compare.oldVersion
        };
        viewMode.setLeftSpec(leftSpec);

        // Set up right spec
        const rightSpec: ComparisonSpec = {
          type: 'package',
          source: urlState.compare.ecosystem,
          name: urlState.compare.newPackage,
          version: urlState.compare.newVersion
        };
        viewMode.setRightSpec(rightSpec);

        // Apply filters if present
        if (urlState.filters) {
          setWarningToggles(urlState.filters);
        }
        if (typeof urlState.showPeerDeps === 'boolean') {
          setShowPeerDeps(urlState.showPeerDeps);
        }
        if (urlState.micropackageThreshold) {
          setMicropackageThreshold(urlState.micropackageThreshold);
        }

        // Trigger comparison after a brief delay to let React set state
        setTimeout(() => {
          // Use the local specs directly since state updates are batched
          // and the spec state might not be updated yet
          const compareState = {
            ecosystem: leftSpec.source,
            oldPackage: leftSpec.name || '',
            oldVersion: leftSpec.version,
            newPackage: rightSpec.name || '',
            newVersion: rightSpec.version
          };
          updateURL({
            ecosystem: leftSpec.source,
            pkg: leftSpec.name || '',
            filters: urlState.filters,
            showPeerDeps: urlState.showPeerDeps,
            version: leftSpec.version,
            compare: compareState,
            micropackageThreshold: urlState.micropackageThreshold
          });

          // Generate both graphs using local specs, not state — and the
          // URL-decoded showPeerDeps rather than the stale default
          viewMode.compare(leftSpec, rightSpec, urlState.showPeerDeps ?? false);
        }, 100);

        return;
      }

      if (urlState.ecosystem) {
        setSearchRegistry(urlState.ecosystem);
        setLastSearchedRegistry(urlState.ecosystem);
      }
      if (urlState.manifestUrl) {
        // Restore from manifest URL - store it for later processing
        setManifestUrl(urlState.manifestUrl);
        // Defer fetching to avoid calling function before declaration
        setTimeout(() => {
          fetchAndGraphManifest(urlState.manifestUrl!, urlState.ecosystem ?? 'npm');
        }, 0);
      } else if (urlState.package) {
        const identifier = buildPackageIdentifier(urlState.package, urlState.version);
        setSearchInput(identifier);
        setLastSearchedInput(urlState.package);
        setLastSearchedVersion(urlState.version);
      }
      if (urlState.filters) {
        setWarningToggles(urlState.filters);
      }
      if (typeof urlState.showPeerDeps === 'boolean') {
        setShowPeerDeps(urlState.showPeerDeps);
      }
      if (urlState.micropackageThreshold) {
        setMicropackageThreshold(urlState.micropackageThreshold);
      }
      // Generate graph for restored package (if not from manifest)
      if (urlState.ecosystem && urlState.package && !urlState.manifestUrl) {
        generateGraph(urlState.package, urlState.ecosystem, urlState.version, urlState.showPeerDeps);
      }
    }
  }

  useEffect(() => {
    restoreFromUrl();
    // history.replaceState doesn't fire hashchange, so this only runs
    // on real back/forward navigation or manual hash edits
    window.addEventListener('hashchange', restoreFromUrl);
    return () => window.removeEventListener('hashchange', restoreFromUrl);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Update URL when ecosystem/package/filters change
  useEffect(() => {
    // Don't update URL during comparison mode - comparison has its own URL format
    if (viewMode.isCompare) return;

    if (lastSearchedInput && lastSearchedRegistry) {
      const viewport = viewportContext?.getViewport();
      updateURL({
        ecosystem: lastSearchedRegistry,
        pkg: lastSearchedInput,
        filters: warningToggles,
        viewport: viewport ? { x: viewport.x, y: viewport.y, zoom: viewport.zoom } : undefined,
        showPeerDeps,
        version: lastSearchedVersion,
        manifestUrl: manifestUrl || undefined,
        micropackageThreshold
      });
    }
  }, [lastSearchedInput, lastSearchedRegistry, lastSearchedVersion, warningToggles, viewportContext, showPeerDeps, manifestUrl, viewMode.isCompare, micropackageThreshold]);

  // Throttled viewport updates to URL
  useEffect(() => {
    if (!viewportContext || !lastSearchedInput || viewMode.isCompare) return;

    const interval = setInterval(() => {
      const viewport = viewportContext.getViewport();
      const url = buildURL({
        ecosystem: lastSearchedRegistry,
        pkg: lastSearchedInput,
        filters: warningToggles,
        viewport: { x: viewport.x, y: viewport.y, zoom: viewport.zoom },
        showPeerDeps,
        version: lastSearchedVersion,
        manifestUrl: manifestUrl || undefined,
        micropackageThreshold
      });
      // Skip the replaceState when the encoded state hasn't changed —
      // avoids a history write every 500ms while the viewport is idle
      if (window.location.hash !== url) {
        window.history.replaceState(null, '', url);
      }
    }, 500); // Update every 500ms

    return () => clearInterval(interval);
  }, [viewportContext, lastSearchedInput, lastSearchedRegistry, lastSearchedVersion, warningToggles, showPeerDeps, manifestUrl, viewMode.isCompare, micropackageThreshold]);

  const generateGraph = async (identifier: string, registry: 'npm' | 'pypi' | 'crates' | 'go' | 'nuget' = 'npm', version?: string, overrideShowPeerDeps?: boolean) => {
    setErrorLine(null);
    setWarningLine(null);
    setNotFoundPackage(null);
    // Resolving a package always means graph mode — leaving timeline/compare
    // active would render the new package against stale mode state
    viewMode.exitToGraph();

    const result = await resolution.run(
      { kind: 'package', ecosystem: registry, name: identifier, version },
      { showPeerDeps: overrideShowPeerDeps ?? showPeerDeps, onGraphIssues: reportGraphIssues }
    );
    applyResolutionResult(result, identifier);
  };

  const handleSearch = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!searchInput.trim()) return;

    const trimmed = searchInput.trim();

    // Exit comparison mode if active (generateGraph exits timeline too)
    if (viewMode.isCompare) {
      viewMode.resetComparison();
      // Clear the URL hash
      window.history.replaceState(null, '', '#');
    }

    // Check if input is a URL to a manifest file
    const detectedManifest = detectManifestUrl(trimmed);
    if (detectedManifest) {
      await fetchAndGraphManifest(detectedManifest.url, detectedManifest.type);
      return;
    }

    // Clear manifest URL when doing a regular package search
    setManifestUrl(null);

    const { name, version } = parsePackageVersion(trimmed);
    setLastSearchedInput(name);
    setLastSearchedVersion(version);
    setLastSearchedRegistry(searchRegistry);
    await generateGraph(name, searchRegistry, version);
  };

  const fetchAndGraphManifest = async (url: string, type: 'npm' | 'pypi' | 'crates' | 'go' | 'nuget') => {
    setErrorLine(null);
    setWarningLine(null);
    setManifestUrl(url);
    viewMode.exitToGraph();

    const result = await resolution.run(
      { kind: 'manifestUrl', ecosystem: type, url },
      { showPeerDeps, onGraphIssues: reportGraphIssues }
    );

    if (result.status === 'ok' && result.graph.manifest) {
      const manifest = result.graph.manifest;
      setLastSearchedRegistry(manifest.type);
      setSearchInput(manifest.type === 'npm'
        ? buildPackageIdentifier(manifest.data.name, manifest.data.version)
        : manifest.data.name);
      setLastSearchedInput(manifest.data.name);
      // requirements.txt manifests carry a synthetic 'remote' version, not a real one
      setLastSearchedVersion(manifest.type === 'pypi' ? undefined : manifest.data.version);
      applyResolutionResult(result, url);
    } else if (result.status !== 'aborted') {
      // Manifest paths can't hit the not-found dialog — always the error line
      setErrorLine(result.status === 'error' ? result.message : 'Failed to fetch or parse manifest.');
    }
  };

  const handleCopyView = async () => {
    if (!lastSearchedInput) return;
    const viewport = viewportContext?.getViewport();
    const url = buildURL({
      ecosystem: lastSearchedRegistry,
      pkg: lastSearchedInput,
      filters: warningToggles,
      viewport: viewport ? { x: viewport.x, y: viewport.y, zoom: viewport.zoom } : undefined,
      showPeerDeps,
      version: lastSearchedVersion,
      manifestUrl: manifestUrl || undefined,
      micropackageThreshold
    });
    const fullUrl = window.location.origin + url;
    try {
      await navigator.clipboard.writeText(fullUrl);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch (err) {
      console.error('Failed to copy:', err);
    }
  };

  const handleNodeClick = useCallback((nodeId: string | null) => {
    setSelectedNode(nodeId);
  }, []);

  useEffect(() => {
    const onDragOver = (e: DragEvent) => {
      if (e.dataTransfer?.types.includes('Files')) {
        e.preventDefault();
        setIsDragging(true);
      }
    };

    const onDragLeave = (e: DragEvent) => {
      if (e.relatedTarget === null) {
        setIsDragging(false);
      }
    };

    const onDrop = async (e: DragEvent) => {
      e.preventDefault();
      setIsDragging(false);

      // Exit comparison mode if active
      if (viewMode.isCompare) {
        viewMode.resetComparison();
        // Clear the URL hash
        window.history.replaceState(null, '', '#');
      }

      const file = e.dataTransfer?.files?.[0];
      const fileType = file ? detectManifestFileName(file.name) : null;
      if (file && fileType) {
        try {
          const text = await file.text();
          const manifest = parseManifestContent(text, fileType, file.name);
          if (!manifest) {
            throw new Error(`Failed to parse ${file.name}`);
          }

          setLastSearchedRegistry(fileType);
          setSearchInput(fileType === 'npm'
            ? buildPackageIdentifier(manifest.data.name, manifest.data.version)
            : manifest.data.name);
          setLastSearchedInput(manifest.data.name);
          // requirements.txt manifests carry a synthetic 'remote' version, not a real one
          setLastSearchedVersion(fileType === 'pypi' ? undefined : manifest.data.version);
          setErrorLine(null);
          setWarningLine(null);
          viewMode.exitToGraph();

          const result = await resolution.run(
            { kind: 'manifest', manifest },
            { showPeerDeps, onGraphIssues: reportGraphIssues }
          );
          if (result.status === 'ok') {
            // Clear URL so refresh doesn't reload
            window.history.replaceState(null, '', '#');
            applyResolutionResult(result, manifest.data.name);
          } else if (result.status === 'error') {
            setErrorLine(result.message);
          }
        } catch (err) {
          const message = err instanceof Error ? err.message : `Failed to parse ${file.name}.`;
          setErrorLine(message);
          setWarningLine(null);
        }
      } else if (file) {
        setErrorLine('Please drop a valid package.json, requirements.txt, Cargo.toml, go.mod, or .csproj file.');
        setWarningLine(null);
      }
    };

    window.addEventListener('dragover', onDragOver);
    window.addEventListener('dragleave', onDragLeave);
    window.addEventListener('drop', onDrop);

    return () => {
      window.removeEventListener('dragover', onDragOver);
      window.removeEventListener('dragleave', onDragLeave);
      window.removeEventListener('drop', onDrop);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [viewMode.isCompare]);


  // Make sure we pass the full node data to Sidebar
  const selectedNodeData = graphData.nodes.find(n => n.id === selectedNode)?.data || null;

  const highlightedGraphData = useMemo(
    () => computeHighlightedGraph({
      nodes: graphData.nodes,
      edges: graphData.edges,
      selectedNode,
      warningToggles,
      graphSearchQuery,
      micropackageThreshold
    }),
    [graphData, selectedNode, warningToggles, graphSearchQuery, micropackageThreshold]
  );

  return (
    <div className="app-container">
      {/* Drop overlay */}
      {isDragging && (
        <div style={{
          position: 'absolute', top: 0, left: 0, right: 0, bottom: 0,
          backgroundColor: 'rgba(59, 130, 246, 0.2)',
          backdropFilter: 'blur(4px)', zIndex: 9999,
          display: 'flex', alignItems: 'center', justifyContent: 'center',
          border: '4px dashed var(--accent-blue)', borderRadius: '16px', margin: '16px'
        }}>
          <h2 style={{ color: 'white', textShadow: '0 2px 10px rgba(0,0,0,0.5)' }}>Drop package.json, requirements.txt, Cargo.toml, go.mod, or .csproj here</h2>
        </div>
      )}

      {/* Header Area */}
      <header className="app-header glass-panel">
        <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
          <Package size={28} color="var(--accent-blue)" />
          <h1 className="gradient-text" style={{ fontSize: '20px', margin: 0 }}>Undergrowth</h1>
        </div>

        <form onSubmit={handleSearch} style={{ display: 'flex', gap: '8px', flex: 1, maxWidth: '800px', margin: '0 24px', flexDirection: 'column', position: 'relative' }}>
          <div style={{ display: 'flex', gap: '8px', width: '100%' }}>
            <div style={{ position: 'relative', width: '100%' }}>
              <div style={{ position: 'absolute', left: '12px', top: '50%', transform: 'translateY(-50%)', color: 'var(--text-muted)' }}>
                <Search size={18} />
              </div>
              <input
                type="text"
                className="glass-input"
                style={{ paddingLeft: '40px' }}
                placeholder="Package (react@18.2.0) or manifest URL (package.json, requirements.txt, Cargo.toml, go.mod, .csproj)..."
                value={searchInput}
                onChange={(e) => setSearchInput(e.target.value)}
              />
            </div>
            <button type="submit" className="primary" disabled={isLoading}>
              {isLoading ? 'Loading...' : 'Graph It'}
            </button>
            <select
              value={searchRegistry}
              onChange={e => setSearchRegistry(e.target.value as 'npm' | 'pypi' | 'crates' | 'go' | 'nuget')}
              disabled={isLoading}
              style={{
                background: 'var(--glass-bg)',
                border: '1px solid var(--glass-border)',
                borderRadius: '8px',
                padding: '8px 28px 8px 12px',
                color: 'var(--text-primary)',
                fontSize: '13px',
                cursor: 'pointer',
                appearance: 'none',
                WebkitAppearance: 'none',
                MozAppearance: 'none',
                minWidth: '100px'
              }}
            >
              <option value="npm" style={{ background: '#1e293b', color: '#f8fafc' }}>
                npm
              </option>
              <option value="pypi" style={{ background: '#1e293b', color: '#22d3ee' }}>
                PyPI
              </option>
              <option value="crates" style={{ background: '#1e293b', color: '#fbbf24' }}>
                Rust
              </option>
              <option value="go" style={{ background: '#1e293b', color: '#53ceec' }}>
                Go
              </option>
              <option value="nuget" style={{ background: '#1e293b', color: '#a389ff' }}>
                NuGet
              </option>
            </select>
            <label style={{
              display: 'flex', alignItems: 'center', gap: '6px',
              fontSize: '13px', color: 'var(--text-secondary)',
              cursor: 'pointer', userSelect: 'none', whiteSpace: 'nowrap' }}>
              <input
                type="checkbox"
                checked={showPeerDeps}
                onChange={async e => {
                  const checked = e.target.checked;
                  setShowPeerDeps(checked);
                  if (searchInput.trim() && searchInput.trim() === buildPackageIdentifier(lastSearchedInput, lastSearchedVersion)) {
                    if (lastSearchedRegistry === 'npm' || lastSearchedRegistry === 'crates') {
                      await generateGraph(lastSearchedInput, lastSearchedRegistry, lastSearchedVersion, checked);
                    }
                  }
                }}
                style={{ accentColor: 'var(--accent-purple)', width: '14px', height: '14px', cursor: 'pointer' }}
              />
              Optional deps
            </label>
            <button
              type="button"
              onClick={() => {
                if (viewMode.isCompare) {
                  viewMode.exitToGraph();
                } else {
                  viewMode.enterCompare();
                }
              }}
              title={viewMode.isCompare ? 'Exit comparison mode' : 'Compare versions'}
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: '6px',
                padding: '6px 12px',
                background: viewMode.isCompare ? 'var(--accent-blue)' : 'var(--glass-bg)',
                border: '1px solid var(--glass-border)',
                borderRadius: '6px',
                color: viewMode.isCompare ? 'white' : 'var(--text-secondary)',
                fontSize: '13px',
                cursor: 'pointer',
                transition: 'all 0.15s ease',
                whiteSpace: 'nowrap'
              }}
            >
              <GitCompare size={16} />
              Compare
            </button>
            <button
              type="button"
              onClick={async () => {
                if (!lastSearchedInput) return;
                const system = packageSystemFor(lastSearchedRegistry);
                if (!system) {
                  setErrorLine(`Timeline mode does not support ${lastSearchedRegistry}`);
                  return;
                }
                try {
                  setTimelineLoading(true);
                  const pkg = await fetchPackage(system, lastSearchedInput);
                  const timeline = buildTimelineFromDepsDev(pkg.versions);
                  if (timeline.length === 0) {
                    setErrorLine('No version history found for this package');
                    return;
                  }
                  viewMode.enterTimeline(timeline);
                  setErrorLine(null);
                } catch (err) {
                  setErrorLine(err instanceof Error ? err.message : 'Failed to fetch package history');
                } finally {
                  setTimelineLoading(false);
                }
              }}
              disabled={!lastSearchedInput || isLoading}
              title="View historical timeline"
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: '6px',
                padding: '6px 12px',
                background: viewMode.isTimeline ? 'var(--accent-purple)' : 'var(--glass-bg)',
                border: '1px solid var(--glass-border)',
                borderRadius: '6px',
                color: viewMode.isTimeline ? 'white' : 'var(--text-secondary)',
                fontSize: '13px',
                cursor: (!lastSearchedInput || isLoading) ? 'not-allowed' : 'pointer',
                opacity: !lastSearchedInput ? 0.5 : 1,
                transition: 'all 0.2s',
                whiteSpace: 'nowrap'
              }}
            >
              <History size={16} />
              Timeline
            </button>
          </div>
          {errorLine && (
            <div style={{ position: 'absolute', top: '100%', left: 0, color: 'var(--accent-rose)', fontSize: '12px', marginTop: '4px' }}>
              {errorLine}
            </div>
          )}
          {!errorLine && warningLine && (
            <div style={{ position: 'absolute', top: '100%', left: 0, color: 'var(--accent-amber)', fontSize: '12px', marginTop: '4px' }}>
              {warningLine}
            </div>
          )}
        </form>

        <div style={{ display: 'flex', alignItems: 'center', gap: '16px' }}>
          <button
            onClick={handleCopyView}
            disabled={!lastSearchedInput}
            title="Copy view URL"
            style={{
              background: 'none',
              border: 'none',
              cursor: lastSearchedInput ? 'pointer' : 'not-allowed',
              color: copied ? 'var(--accent-emerald)' : 'var(--text-muted)',
              display: 'flex',
              padding: '4px',
              transition: 'color 150ms ease' }}
          >
            {copied ? <Check size={22} /> : <Copy size={22} />}
          </button>
          <a href="https://github.com/knackstedt/undergrowth" target="_blank" rel="noreferrer" style={{ color: 'var(--text-muted)', display: 'flex' }}>
            <Github size={24} />
          </a>
        </div>
      </header>

      {/* Main Content Area */}
      <main className="app-main">
        {viewMode.isTimeline ? (
          <TimelineView
            packageName={lastSearchedInput}
            registry={lastSearchedRegistry}
            versions={viewMode.timelineVersions}
            fetchGraphForVersion={async (version) => {
              const cached = viewMode.timelineGraphCacheRef.current.get(version);
              if (cached) return cached;
              const driver = await loadEcosystem(lastSearchedRegistry);
              const graph = await driver.resolveTree(lastSearchedInput, version, { showPeerDeps });
              viewMode.timelineGraphCacheRef.current.set(version, graph);
              return graph;
            }}
            onClose={() => viewMode.exitToGraph()}
          />
        ) : viewMode.isCompare ? (
          <div style={{ width: '100%', height: '100%', display: 'flex', flexDirection: 'column' }}>
            {!viewMode.leftData.nodes.length && !viewMode.rightData.nodes.length ? (
              <div style={{
                flex: 1,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                padding: '40px'
              }}>
                <div style={{ maxWidth: '800px', width: '100%' }}>
                  <ComparisonInput
                    left={viewMode.leftSpec}
                    right={viewMode.rightSpec}
                    onLeftChange={viewMode.setLeftSpec}
                    onRightChange={viewMode.setRightSpec}
                    onCompare={handleCompare}
                    isLoading={viewMode.leftData.isLoading || viewMode.rightData.isLoading}
                  />
                </div>
              </div>
            ) : (
              <div style={{ flex: 1, position: 'relative' }}>
                <ComparisonView
                  left={viewMode.leftData}
                  right={viewMode.rightData}
                  fitViewSignalLeft={viewMode.fitLeft}
                  fitViewSignalRight={viewMode.fitRight}
                />
                <button
                  onClick={() => {
                    viewMode.resetComparison();
                    // Clear the URL hash
                    window.history.replaceState(null, '', '#');
                  }}
                  style={{
                    position: 'absolute',
                    top: '36px',
                    left: '50%',
                    transform: 'translateX(-50%)',
                    zIndex: 100,
                    padding: '8px 16px',
                    background: '#181a1d78',
                    border: '0',
                    borderRadius: '6px',
                    color: 'var(--text-primary)',
                    fontSize: '13px',
                    cursor: 'pointer',
                    backdropFilter: 'blur(10px)'
                  }}
                >
                  Compare Different Versions
                </button>
              </div>
            )}
          </div>
        ) : (
          <div className="app-graph-area">
            <GraphView
              nodes={highlightedGraphData.nodes}
              edges={highlightedGraphData.edges}
              onNodeClick={handleNodeClick}
              fitViewSignal={fitViewSignal}
            />
            <LoadingOverlay
              isVisible={isLoading || timelineLoading}
              resolved={progress.resolved}
              total={progress.total}
              label={timelineLoading ? 'Fetching package history…' : loadingLabel}
            />
            <Legend />
            {/* Graph Search Input */}
            {graphData.nodes.length > 0 && (
              <div style={{
                position: 'absolute',
                top: '24px',
                right: '88px',
                zIndex: 50,
                display: 'flex',
                alignItems: 'center',
                gap: '8px' }}>
                <div style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: '8px',
                  background: 'var(--glass-bg)',
                  border: '1px solid var(--glass-border)',
                  borderRadius: '8px',
                  padding: '8px 12px' }}>
                  <Search size={16} color="var(--text-muted)" />
                  <input
                    type="text"
                    placeholder="Find in graph..."
                    value={graphSearchInput}
                    onChange={(e) => {
                      setGraphSearchInput(e.target.value);
                      setGraphSearchQuery(e.target.value);
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Escape') {
                        setGraphSearchInput('');
                        setGraphSearchQuery('');
                      }
                    }}
                    style={{
                      background: 'transparent',
                      border: 'none',
                      outline: 'none',
                      color: 'var(--text-primary)',
                      fontSize: '13px',
                      width: '140px' }}
                  />
                  {graphSearchInput && (
                    <button
                      onClick={() => {
                        setGraphSearchInput('');
                        setGraphSearchQuery('');
                      }}
                      style={{
                        background: 'none',
                        border: 'none',
                        cursor: 'pointer',
                        color: 'var(--text-muted)',
                        display: 'flex',
                        padding: '2px' }}
                    >
                      <X size={14} />
                    </button>
                  )}
                </div>
                {graphSearchQuery && (
                  <span style={{
                    fontSize: '12px',
                    color: 'var(--text-muted)' }}>
                    {graphData.nodes.filter(n => n.data.pkgName.toLowerCase().includes(graphSearchQuery.toLowerCase())).length} matches
                  </span>
                )}
              </div>
            )}
            <WarningTogglesPanel
              toggles={warningToggles}
              onToggleChange={setWarningToggles}
              micropackageThreshold={micropackageThreshold}
              onMicropackageThresholdChange={setMicropackageThreshold}
            />
          </div>
        )}

        {/* Sidebar overlay - only show in single view mode */}
        {viewMode.mode === 'graph' && (
          <SidebarInfo
            nodeId={selectedNode}
            nodeData={selectedNodeData}
            micropackageThreshold={micropackageThreshold}
            isOpen={!!selectedNode}
            onClose={() => setSelectedNode(null)}
          />
        )}
      </main>

      {/* Package not found dialog */}
      {notFoundPackage && (
        <div style={{
          position: 'fixed', inset: 0, zIndex: 1000,
          background: 'rgba(0,0,0,0.6)', backdropFilter: 'blur(4px)',
          display: 'flex', alignItems: 'center', justifyContent: 'center' }}
          onClick={() => setNotFoundPackage(null)}
        >
          <div
            className="glass-panel"
            onClick={e => e.stopPropagation()}
            style={{
              padding: '32px', borderRadius: '16px', maxWidth: '420px', width: '90%',
              border: '1px solid var(--accent-rose)', position: 'relative' }}
          >
            <button
              onClick={() => setNotFoundPackage(null)}
              style={{
                position: 'absolute', top: '16px', right: '16px',
                background: 'none', border: 'none', cursor: 'pointer',
                color: 'var(--text-muted)', display: 'flex', padding: '4px' }}
            >
              <X size={18} />
            </button>
            <div style={{ display: 'flex', alignItems: 'center', gap: '12px', marginBottom: '16px' }}>
              <Package size={28} color="var(--accent-rose)" />
              <div>
                <div style={{ fontWeight: 700, fontSize: '18px', color: 'var(--text-primary)' }}>Package not found</div>
                <div style={{ fontSize: '13px', color: 'var(--text-muted)', marginTop: '2px' }}>{lastSearchedRegistry} registry returned 404</div>
              </div>
            </div>
            <div style={{
              padding: '12px 16px', borderRadius: '8px',
              background: 'rgba(244,63,94,0.08)', border: '1px solid rgba(244,63,94,0.2)',
              fontFamily: 'monospace', fontSize: '14px', color: 'var(--accent-rose)',
              marginBottom: '20px' }}>
              {notFoundPackage}
            </div>
            <p style={{ fontSize: '13px', color: 'var(--text-secondary)', margin: 0 }}>
              Check the spelling and try again. Private or scoped packages may require authentication.
            </p>
          </div>
        </div>
      )}
    </div>
  );
}

export default App;
