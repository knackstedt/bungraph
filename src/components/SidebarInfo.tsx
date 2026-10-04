import { Archive, Binary, Cpu, Download, ExternalLink, GitCommit, GitFork, Link as LinkIcon, ShieldAlert, Star, Terminal, Users, X } from 'lucide-react';
import { NATIVE_KIND_LABELS } from '../graph/native';
import { useCallback, useEffect, useRef, useState } from 'react';
import { getDownloads } from '../api/npm';
import type { DependencySource, GraphNodeData } from '../graph/resolver';
import { MICROPACKAGE_SIZE_THRESHOLD } from '../graph/resolver';
import { formatBytes, formatVersion } from '../utils/format';

import ReactMarkdown from 'react-markdown';
import rehypeSanitize from 'rehype-sanitize';
import remarkGfm from 'remark-gfm';

function getDepsDevEcosystem(source?: DependencySource): string {
    switch (source) {
        case 'pypi': return 'pypi';
        case 'crates': return 'cargo';
        case 'nuget': return 'nuget';
        case 'go': return 'go';
        case 'npm':
        default: return 'npm';
    }
}

const SEVERITY_COLORS: Record<string, string> = {
    CRITICAL: 'var(--accent-rose)',
    HIGH: 'var(--accent-rose)',
    MODERATE: 'var(--accent-amber)',
    MEDIUM: 'var(--accent-amber)',
    LOW: 'var(--accent-blue)'
};

export interface SidebarInfoProps {
    nodeId: string | null;
    nodeData?: GraphNodeData | null;
    micropackageThreshold?: number;
    isOpen: boolean;
    onClose: () => void;
}

const MIN_SIDEBAR_WIDTH = 350;
const DEFAULT_SIDEBAR_WIDTH = 480;
const MAX_SIDEBAR_WIDTH = 800;

export function SidebarInfo({ nodeData, micropackageThreshold = MICROPACKAGE_SIZE_THRESHOLD, isOpen, onClose }: SidebarInfoProps) {
    const [downloads, setDownloads] = useState<number | null>(null);
    const [width, setWidth] = useState(DEFAULT_SIDEBAR_WIDTH);
    const isResizing = useRef(false);
    const startX = useRef(0);
    const startWidth = useRef(DEFAULT_SIDEBAR_WIDTH);

    useEffect(() => {
        if (isOpen && nodeData) {
            // Reset downloads when node changes - this is intentional and not a bug
            // eslint-disable-next-line react-hooks/set-state-in-effect
            setDownloads(null);
            // Download counts are only available from the npm API — other
            // ecosystems would just 404 and leave the card loading forever
            if (!nodeData.source || nodeData.source === 'npm') {
                getDownloads(nodeData.pkgName).then((d: number | null) => setDownloads(d));
            }
        }
    }, [isOpen, nodeData]);

    const handleResizeStart = useCallback((e: React.MouseEvent) => {
        isResizing.current = true;
        startX.current = e.clientX;
        startWidth.current = width;
        document.body.style.cursor = 'col-resize';
        document.body.style.userSelect = 'none';
    }, [width]);

    useEffect(() => {
        const handleMouseMove = (e: MouseEvent) => {
            if (!isResizing.current) return;
            const delta = startX.current - e.clientX;
            const newWidth = Math.min(MAX_SIDEBAR_WIDTH, Math.max(MIN_SIDEBAR_WIDTH, startWidth.current + delta));
            setWidth(newWidth);
        };
        const handleMouseUp = () => {
            isResizing.current = false;
            document.body.style.cursor = '';
            document.body.style.userSelect = '';
        };
        window.addEventListener('mousemove', handleMouseMove);
        window.addEventListener('mouseup', handleMouseUp);
        return () => {
            window.removeEventListener('mousemove', handleMouseMove);
            window.removeEventListener('mouseup', handleMouseUp);
        };
    }, []);

    if (!isOpen) {
        return (
            <div className={`app-sidebar glass-panel-interactive`}></div>
        );
    }

    const downloadsStr = downloads !== null
        ? new Intl.NumberFormat('en-US').format(downloads)
        : (nodeData?.source && nodeData.source !== 'npm' ? 'N/A' : 'Loading...');

    const depsCount = Object.keys(nodeData?.dependencies || {}).length;

    const sizeStr = nodeData?.size !== undefined ? formatBytes(nodeData.size) : 'Unknown';

    return (
        <div className={`app-sidebar glass-panel-interactive open`} style={{ width }}>
            {/* Resize handle */}
            <div
                onMouseDown={handleResizeStart}
                style={{
                    position: 'absolute',
                    left: 0,
                    top: 0,
                    bottom: 0,
                    width: '6px',
                    cursor: 'col-resize',
                    zIndex: 20,
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center' }}
            >
                <div style={{
                    width: '2px',
                    height: '32px',
                    borderRadius: '2px',
                    background: 'var(--text-muted)',
                    opacity: 0.4 }} />
            </div>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '16px 16px 16px 22px', borderBottom: '1px solid var(--border-color)' }}>
                <h2 style={{ fontSize: '18px', margin: 0 }}>Package Details</h2>
                <button
                    onClick={onClose}
                    style={{ background: 'transparent', border: 'none', color: 'var(--text-muted)', cursor: 'pointer' }}
                >
                    <X size={20} />
                </button>
            </div>

            <div style={{ padding: '24px', flex: 1, overflowY: 'auto' }}>
                {nodeData ? (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '24px' }}>
                        <div>
                            <div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '8px' }}>
                                <h3 className="gradient-text" style={{ fontSize: '24px', margin: 0 }}>{nodeData.pkgName}</h3>
                                <span style={{ padding: '2px 8px', background: 'rgba(59, 130, 246, 0.2)', color: 'var(--accent-blue)', borderRadius: '12px', fontSize: '12px', fontWeight: 600 }}>
                                    {formatVersion(nodeData.version)}
                                </span>
                            </div>

                            <div className="markdown-body" style={{ color: 'var(--text-secondary)', fontSize: '14px', lineHeight: 1.5, margin: 0 }}>
                                {nodeData.description ? (
                                    <ReactMarkdown remarkPlugins={[remarkGfm]} rehypePlugins={[rehypeSanitize]}>
                                        {nodeData.description}
                                    </ReactMarkdown>
                                ) : (
                                    <p>No description provided.</p>
                                )}
                            </div>
                        </div>

                        <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                            {nodeData.source === 'npm' && (
                                <>
                                    <a href={`https://npmjs.com/package/${nodeData.pkgName}`} target="_blank" rel="noreferrer" className="glass-panel" style={{ textDecoration: 'none', padding: '6px 12px', borderRadius: '4px', fontSize: '12px', color: 'var(--text-primary)', display: 'flex', alignItems: 'center', gap: '6px' }}>
                                        <ExternalLink size={14} /> npm
                                    </a>
                                    <a href={`https://bundlephobia.com/package/${nodeData.pkgName}@${nodeData.version}`} target="_blank" rel="noreferrer" className="glass-panel" style={{ textDecoration: 'none', padding: '6px 12px', borderRadius: '4px', fontSize: '12px', color: 'var(--text-primary)', display: 'flex', alignItems: 'center', gap: '6px' }}>
                                        <ExternalLink size={14} /> bundle
                                    </a>
                                </>
                            )}
                            <a href={`https://deps.dev/${getDepsDevEcosystem(nodeData.source)}/${nodeData.pkgName}/${nodeData.version}`} target="_blank" rel="noreferrer" className="glass-panel" style={{ textDecoration: 'none', padding: '6px 12px', borderRadius: '4px', fontSize: '12px', color: 'var(--text-primary)', display: 'flex', alignItems: 'center', gap: '6px' }}>
                                <ExternalLink size={14} /> deps.dev
                            </a>
                        </div>

                        {(nodeData.cliCommands?.length || nodeData.nativeKinds?.length) && (
                            <div className="glass-panel" style={{ padding: '16px', borderRadius: '8px' }}>
                                <h4 style={{ margin: '0 0 12px 0', fontSize: '16px', color: 'var(--text-primary)', borderBottom: '1px solid var(--border-color)', paddingBottom: '8px' }}>Package Traits</h4>
                                <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
                                    {nodeData.cliCommands && nodeData.cliCommands.length > 0 && (
                                        <div>
                                            <div style={{ fontSize: '12px', color: 'var(--text-muted)', marginBottom: '4px', display: 'flex', alignItems: 'center', gap: '6px' }}>
                                                <Terminal size={13} /> CLI Commands
                                            </div>
                                            <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
                                                {nodeData.cliCommands.map((cmd, idx) => (
                                                    <span key={idx} style={{ padding: '3px 8px', background: 'rgba(6, 182, 212, 0.15)', color: 'var(--accent-cyan)', borderRadius: '4px', fontSize: '12px', fontFamily: 'monospace' }}>
                                                        {cmd}
                                                    </span>
                                                ))}
                                            </div>
                                        </div>
                                    )}
                                    {nodeData.nativeKinds && nodeData.nativeKinds.length > 0 && (
                                        <div>
                                            <div style={{ fontSize: '12px', color: 'var(--text-muted)', marginBottom: '4px', display: 'flex', alignItems: 'center', gap: '6px' }}>
                                                {nodeData.nativeKinds.includes('wasm') ? <Binary size={13} /> : <Cpu size={13} />} Native / WASM
                                            </div>
                                            <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap', marginBottom: nodeData.nativeDetails?.length ? '6px' : 0 }}>
                                                {nodeData.nativeKinds.map((kind, idx) => (
                                                    <span key={idx} style={{ padding: '3px 8px', background: 'rgba(245, 158, 11, 0.15)', color: 'var(--accent-amber)', borderRadius: '4px', fontSize: '12px' }}>
                                                        {NATIVE_KIND_LABELS[kind]}
                                                    </span>
                                                ))}
                                            </div>
                                            {nodeData.nativeDetails && nodeData.nativeDetails.length > 0 && (
                                                <div style={{ fontSize: '12px', color: 'var(--text-secondary)', lineHeight: 1.5 }}>
                                                    {nodeData.nativeDetails.map((d, idx) => (
                                                        <div key={idx}>• {d}</div>
                                                    ))}
                                                </div>
                                            )}
                                            {nodeData.nativeArtifacts && (nodeData.nativeArtifacts.wasm.length > 0 || nodeData.nativeArtifacts.addons.length > 0 || nodeData.nativeArtifacts.other.length > 0) && (
                                                <div style={{ marginTop: '6px' }}>
                                                    <div style={{ fontSize: '12px', color: 'var(--text-muted)', marginBottom: '4px' }}>Binary files in tarball</div>
                                                    <div style={{ display: 'flex', flexDirection: 'column', gap: '2px' }}>
                                                        {[...nodeData.nativeArtifacts.wasm, ...nodeData.nativeArtifacts.addons, ...nodeData.nativeArtifacts.other].map((p, idx) => (
                                                            <span key={idx} style={{ fontSize: '11px', fontFamily: 'monospace', color: 'var(--text-secondary)', wordBreak: 'break-all' }}>{p}</span>
                                                        ))}
                                                    </div>
                                                </div>
                                            )}
                                        </div>
                                    )}
                                </div>
                            </div>
                        )}

                        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '12px' }}>
                            <div className="glass-panel" style={{ padding: '12px', borderRadius: '8px' }}>
                                <div style={{ display: 'flex', alignItems: 'center', gap: '6px', color: 'var(--text-muted)', fontSize: '12px', marginBottom: '4px' }}>
                                    <Download size={14} /> Weekly DLs
                                </div>
                                <div style={{ color: 'white', fontWeight: 600, fontSize: '16px' }}>{downloadsStr}</div>
                            </div>
                            <div className="glass-panel" style={{ padding: '12px', borderRadius: '8px' }}>
                                <div style={{ display: 'flex', alignItems: 'center', gap: '6px', color: 'var(--text-muted)', fontSize: '12px', marginBottom: '4px' }}>
                                    <LinkIcon size={14} /> Dependencies
                                </div>
                                <div style={{ color: 'white', fontWeight: 600, fontSize: '16px' }}>{depsCount}</div>
                            </div>
                            <div className="glass-panel" style={{ padding: '12px', borderRadius: '8px' }}>
                                <div style={{ display: 'flex', alignItems: 'center', gap: '6px', color: 'var(--text-muted)', fontSize: '12px', marginBottom: '4px' }}>
                                    <Users size={14} /> Maintainers
                                </div>
                                <div style={{ color: 'white', fontWeight: 600, fontSize: '16px' }}>{nodeData.maintainers}</div>
                            </div>
                            <div className="glass-panel" style={{ padding: '12px', borderRadius: '8px' }}>
                                <div style={{ display: 'flex', alignItems: 'center', gap: '6px', color: 'var(--text-muted)', fontSize: '12px', marginBottom: '4px' }}>
                                    <GitCommit size={14} /> Last Update
                                </div>
                                <div style={{ color: 'white', fontWeight: 600, fontSize: '14px', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                                    {nodeData.lastPublish.split('T')[0]}
                                </div>
                            </div>
                            {nodeData.source !== 'nuget' && (
                                <div className="glass-panel" style={{ padding: '12px', borderRadius: '8px' }}>
                                    <div style={{ display: 'flex', alignItems: 'center', gap: '6px', color: 'var(--text-muted)', fontSize: '12px', marginBottom: '4px' }}>
                                        <Archive size={14} /> Size
                                    </div>
                                    <div style={{ color: 'white', fontWeight: 600, fontSize: '16px', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                                        {sizeStr}
                                    </div>
                                    {nodeData.size !== undefined && nodeData.size > 0 && nodeData.size < micropackageThreshold && (
                                        <div style={{ fontSize: '10px', color: 'var(--accent-amber)', marginTop: '4px' }}>
                                            Micro-package
                                        </div>
                                    )}
                                </div>
                            )}
                        </div>

                        {(nodeData.isOutdated || nodeData.isPrereleaseAvailable) && (
                            <div className="glass-panel" style={{ padding: '16px', borderRadius: '8px' }}>
                                <h4 style={{ margin: '0 0 12px 0', fontSize: '16px', color: 'var(--text-primary)', borderBottom: '1px solid var(--border-color)', paddingBottom: '8px' }}>Available Versions</h4>
                                <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                                    {nodeData.latestVersion && (
                                        <div>
                                            <div style={{ fontSize: '12px', color: 'var(--text-muted)', marginBottom: '4px' }}>Latest Stable</div>
                                            <span style={{ padding: '4px 8px', background: 'rgba(234, 179, 8, 0.2)', color: 'var(--accent-amber)', borderRadius: '4px', fontSize: '13px', fontWeight: 600 }}>
                                                {formatVersion(nodeData.latestVersion)}
                                            </span>
                                        </div>
                                    )}
                                    {nodeData.newerVersions && nodeData.newerVersions.length > 0 && (
                                        <div>
                                            <div style={{ fontSize: '12px', color: 'var(--text-muted)', marginBottom: '4px' }}>Newer Versions</div>
                                            <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
                                                {nodeData.newerVersions.map((v, idx) => (
                                                    <span key={idx} style={{ padding: '3px 8px', background: 'rgba(59, 130, 246, 0.15)', color: 'var(--accent-blue)', borderRadius: '4px', fontSize: '12px' }}>
                                                        {formatVersion(v)}
                                                    </span>
                                                ))}
                                            </div>
                                        </div>
                                    )}
                                    {nodeData.prereleaseVersions && nodeData.prereleaseVersions.length > 0 && (
                                        <div>
                                            <div style={{ fontSize: '12px', color: 'var(--text-muted)', marginBottom: '4px' }}>Prerelease Versions</div>
                                            <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
                                                {nodeData.prereleaseVersions.map((v, idx) => (
                                                    <span key={idx} style={{ padding: '3px 8px', background: 'rgba(139, 92, 246, 0.15)', color: 'var(--accent-violet)', borderRadius: '4px', fontSize: '12px' }}>
                                                        {formatVersion(v)}
                                                    </span>
                                                ))}
                                            </div>
                                        </div>
                                    )}
                                </div>
                            </div>
                        )}

                        {(nodeData.spdxLicenses || nodeData.advisories || nodeData.externalLinks) && (
                            <div className="glass-panel" style={{ padding: '16px', borderRadius: '8px' }}>
                                <h4 style={{ margin: '0 0 12px 0', fontSize: '16px', color: 'var(--text-primary)', borderBottom: '1px solid var(--border-color)', paddingBottom: '8px' }}>deps.dev Metadata</h4>
                                <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
                                    {nodeData.spdxLicenses && nodeData.spdxLicenses.length > 0 && (
                                        <div>
                                            <div style={{ fontSize: '12px', color: 'var(--text-muted)', marginBottom: '4px' }}>SPDX Licenses</div>
                                            <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
                                                {nodeData.spdxLicenses.map((license, idx) => (
                                                    <span key={idx} style={{ padding: '4px 8px', background: 'rgba(59, 130, 246, 0.2)', color: 'var(--accent-blue)', borderRadius: '4px', fontSize: '12px' }}>
                                                        {license}
                                                    </span>
                                                ))}
                                            </div>
                                        </div>
                                    )}
                                    {nodeData.advisories && nodeData.advisories.length > 0 && (
                                        <div>
                                            <div style={{ fontSize: '12px', color: 'var(--text-muted)', marginBottom: '4px' }}>Security Advisories</div>
                                            <div style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
                                                {nodeData.advisories.map((advisory, idx) => {
                                                    const sevColor = advisory.severity ? SEVERITY_COLORS[advisory.severity] || 'var(--accent-amber)' : 'var(--accent-rose)';
                                                    return (
                                                        <a
                                                            key={idx}
                                                            href={`https://osv.dev/vulnerability/${advisory.id}`}
                                                            target="_blank"
                                                            rel="noopener noreferrer"
                                                            style={{
                                                                padding: '6px 10px',
                                                                background: 'rgba(244, 63, 94, 0.1)',
                                                                border: '1px solid rgba(244, 63, 94, 0.3)',
                                                                borderRadius: '4px',
                                                                fontSize: '12px',
                                                                textDecoration: 'none',
                                                                display: 'flex',
                                                                flexDirection: 'column',
                                                                gap: '3px'
                                                            }}
                                                        >
                                                            <span style={{ display: 'flex', alignItems: 'center', gap: '6px', color: 'var(--accent-rose)' }}>
                                                                <ShieldAlert size={12} />
                                                                {advisory.id}
                                                                {advisory.severity && (
                                                                    <span style={{
                                                                        marginLeft: 'auto',
                                                                        padding: '1px 6px',
                                                                        borderRadius: '8px',
                                                                        fontSize: '10px',
                                                                        fontWeight: 700,
                                                                        background: `color-mix(in srgb, ${sevColor} 20%, transparent)`,
                                                                        color: sevColor
                                                                    }}>
                                                                        {advisory.severity}
                                                                    </span>
                                                                )}
                                                            </span>
                                                            {advisory.summary && (
                                                                <span style={{ color: 'var(--text-secondary)', lineHeight: 1.4 }}>
                                                                    {advisory.summary}
                                                                </span>
                                                            )}
                                                        </a>
                                                    );
                                                })}
                                            </div>
                                        </div>
                                    )}
                                    {nodeData.externalLinks && nodeData.externalLinks.length > 0 && (
                                        <div>
                                            <div style={{ fontSize: '12px', color: 'var(--text-muted)', marginBottom: '4px' }}>External Links</div>
                                            <div style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
                                                {nodeData.externalLinks.map((link, idx) => (
                                                    <a
                                                        key={idx}
                                                        href={link.url}
                                                        target="_blank"
                                                        rel="noopener noreferrer"
                                                        style={{
                                                            color: 'var(--accent-blue)',
                                                            fontSize: '13px',
                                                            textDecoration: 'none',
                                                            display: 'flex',
                                                            alignItems: 'center',
                                                            gap: '6px'
                                                        }}
                                                    >
                                                        <ExternalLink size={12} />
                                                        {link.label}
                                                    </a>
                                                ))}
                                            </div>
                                        </div>
                                    )}
                                </div>
                            </div>
                        )}

                        {(nodeData.bundleSize || nodeData.repoStats || nodeData.repoUrl || nodeData.ecosystemsMs || nodeData.librariesIo) && (
                            <div className="glass-panel" style={{ padding: '16px', borderRadius: '8px' }}>
                                <h4 style={{ margin: '0 0 12px 0', fontSize: '16px', color: 'var(--text-primary)', borderBottom: '1px solid var(--border-color)', paddingBottom: '8px' }}>External Metadata</h4>
                                <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
                                    {nodeData.repoUrl && (
                                        <a href={nodeData.repoUrl} target="_blank" rel="noopener noreferrer" style={{ color: 'var(--accent-blue)', fontSize: '13px', textDecoration: 'none', display: 'flex', alignItems: 'center', gap: '6px', wordBreak: 'break-all' }}>
                                            <ExternalLink size={12} /> {nodeData.repoUrl.replace(/^(git\+|https?:\/\/)/, '').replace(/\.git$/, '')}
                                        </a>
                                    )}
                                    {nodeData.repoStats && (
                                        <div style={{ display: 'flex', gap: '16px', fontSize: '13px', color: 'var(--text-secondary)', flexWrap: 'wrap', alignItems: 'center' }}>
                                            <span style={{ display: 'flex', alignItems: 'center', gap: '4px' }}>
                                                <Star size={13} color="var(--accent-amber)" /> {new Intl.NumberFormat('en-US').format(nodeData.repoStats.stars)}
                                            </span>
                                            <span style={{ display: 'flex', alignItems: 'center', gap: '4px' }}>
                                                <GitFork size={13} color="var(--text-muted)" /> {new Intl.NumberFormat('en-US').format(nodeData.repoStats.forks)}
                                            </span>
                                            {nodeData.repoStats.pushedAt && (
                                                <span style={{ color: 'var(--text-muted)' }}>
                                                    pushed {nodeData.repoStats.pushedAt.split('T')[0]}
                                                </span>
                                            )}
                                            {nodeData.repoStats.archived && (
                                                <span style={{ padding: '2px 6px', borderRadius: '4px', fontSize: '11px', fontWeight: 600, background: 'rgba(244,63,94,0.15)', color: 'var(--accent-rose)' }}>
                                                    archived
                                                </span>
                                            )}
                                        </div>
                                    )}
                                    {nodeData.bundleSize && (
                                        <div>
                                            <div style={{ fontSize: '12px', color: 'var(--text-muted)', marginBottom: '4px' }}>Bundle Size (bundlephobia)</div>
                                            <div style={{ fontSize: '13px', color: 'var(--text-primary)' }}>
                                                {formatBytes(nodeData.bundleSize.size)} minified · {formatBytes(nodeData.bundleSize.gzip)} gzipped
                                            </div>
                                        </div>
                                    )}
                                    {nodeData.ecosystemsMs && (
                                        <div>
                                            <div style={{ fontSize: '12px', color: 'var(--text-muted)', marginBottom: '4px' }}>ecosyste.ms</div>
                                            <div style={{ display: 'flex', gap: '12px', flexWrap: 'wrap', fontSize: '13px', color: 'var(--text-secondary)' }}>
                                                {nodeData.ecosystemsMs.dependents !== undefined && (
                                                    <span>{new Intl.NumberFormat('en-US').format(nodeData.ecosystemsMs.dependents)} dependent pkgs</span>
                                                )}
                                                {nodeData.ecosystemsMs.dependentRepos !== undefined && (
                                                    <span>{new Intl.NumberFormat('en-US').format(nodeData.ecosystemsMs.dependentRepos)} dependent repos</span>
                                                )}
                                                {nodeData.ecosystemsMs.downloads !== undefined && (
                                                    <span>{new Intl.NumberFormat('en-US').format(nodeData.ecosystemsMs.downloads)} downloads/mo</span>
                                                )}
                                                {nodeData.ecosystemsMs.rank !== undefined && (
                                                    <span>rank {nodeData.ecosystemsMs.rank.toFixed(1)}%</span>
                                                )}
                                                {nodeData.ecosystemsMs.firstPublish && (
                                                    <span>first released {nodeData.ecosystemsMs.firstPublish.split('T')[0]}</span>
                                                )}
                                            </div>
                                        </div>
                                    )}
                                    {nodeData.librariesIo && (
                                        <div style={{ fontSize: '13px', color: 'var(--text-secondary)', display: 'flex', gap: '16px' }}>
                                            {nodeData.librariesIo.dependents !== undefined && (
                                                <span>{new Intl.NumberFormat('en-US').format(nodeData.librariesIo.dependents)} dependents</span>
                                            )}
                                            {nodeData.librariesIo.stars !== undefined && (
                                                <span>{new Intl.NumberFormat('en-US').format(nodeData.librariesIo.stars)} source rank stars</span>
                                            )}
                                        </div>
                                    )}
                                </div>
                            </div>
                        )}

                        {nodeData.readme && (
                            <div className="glass-panel" style={{ padding: '16px', borderRadius: '8px' }}>
                                <h4 style={{ margin: '0 0 12px 0', fontSize: '16px', color: 'var(--text-primary)', borderBottom: '1px solid var(--border-color)', paddingBottom: '8px' }}>Readme</h4>
                                <div className="markdown-body" style={{ color: 'var(--text-secondary)', fontSize: '14px', lineHeight: 1.6, maxHeight: '500px', overflowY: 'auto' }}>
                                    <ReactMarkdown remarkPlugins={[remarkGfm]} rehypePlugins={[rehypeSanitize]}>
                                        {nodeData.readme}
                                    </ReactMarkdown>
                                </div>
                            </div>
                        )}
                    </div>
                ) : (
                    <div style={{ color: 'var(--text-muted)', textAlign: 'center', padding: '40px 0', fontSize: '14px' }}>
                        Select a node in the graph to view details.
                    </div>
                )}
            </div>
        </div>
    );
}
