import React, { useEffect, useMemo, useState } from 'react';
import {
  ReactFlow,
  ReactFlowProvider,
  Background,
  Controls,
  MiniMap,
  Handle,
  Position,
  MarkerType,
  BaseEdge,
  EdgeLabelRenderer,
  getSmoothStepPath,
  useReactFlow,
  type Node,
  type Edge,
  type NodeProps,
  type EdgeProps,
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import {
  Box,
  Globe,
  Layers,
  Monitor,
  Network as NetworkIcon,
  Server,
  Shield,
} from 'lucide-react';
import { formatBytes } from '../api';

export type BoundaryMode = 'network' | 'profile' | 'member' | 'project';

export interface DiagramProxy {
  name: string;
  listen: string;
  connect: string;
  shortLabel: string;
}

export interface DiagramNic {
  iface: string;
  fabricId: string;
  fabricLabel: string;
  vlan?: string;
  ipv4?: string;
}

export interface DiagramWorkload {
  key: string;
  name: string;
  kind: 'vm' | 'container' | 'oci';
  status: string;
  isRunning: boolean;
  member: string;
  project: string;
  profiles: string[];
  primaryFabricId: string;
  overlayIfaces: string[];
  primaryIP: string;
  allIPs: string[];
  nics: DiagramNic[];
  proxies: DiagramProxy[];
  cpuPct: number;
  memUsed: number;
}

export interface DiagramFabric {
  id: string;
  label: string;
  kind: 'ovn' | 'vlan' | 'bridge' | 'physical';
  cidr: string;
  accent: string;
  workloadKeys: string[];
}

export interface DiagramGroup {
  id: string;
  /** Real logical entity ID: fabricId in network mode, profile name in profile mode, host name in member mode, project name in project mode */
  entityId: string;
  title: string;
  subtitle: string;
  kindBadge?: string;
  accent: string;
  workloads: DiagramWorkload[];
  fabrics: string[];
  members: string[];
  runningCount: number;
  totalRam: number;
  totalCpu: number;
  /** Optional physical host telemetry when boundaryMode === 'member' */
  memberMeta?: DiagramMember;
}

export interface DiagramMember {
  name: string;
  isLeader: boolean;
  status: string;
  url: string;
  cpuTotal: number;
  memUsed: number;
  memTotal: number;
  storageUsed: number;
  storageTotal: number;
  workloadCount: number;
  runningCount: number;
}

interface InfraGraphCanvasProps {
  boundaryMode: BoundaryMode;
  fabrics: DiagramFabric[];
  groups: DiagramGroup[];
  members: DiagramMember[];
  selectedWorkloadKey: string | null;
  onSelectWorkload: (key: string) => void;
}

type EdgeDensity = 'trunks' | 'detailed';

function compactHostLabel(name: string): string {
  if (name.length <= 14) return name;
  return `${name.slice(0, 12)}…`;
}

/** True strictly for RFC 6598 Shared Address Space (100.64.0.0/10). */
function isRfc6598CgnatIPv4(ip: string): boolean {
  const m = ip.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (!m) return false;
  const a = Number(m[1]);
  const b = Number(m[2]);
  const c = Number(m[3]);
  const d = Number(m[4]);
  return a === 100 && b >= 64 && b <= 127 && c >= 0 && c <= 255 && d >= 0 && d <= 255;
}

interface OverlayEvidence {
  kind: 'tailscale' | 'overlay-iface' | 'cgnat';
  hasCgnatAddress: boolean;
}

/**
 * Classify whether a workload participates in an overlay/mesh network:
 * - explicit `tailscale*` interface -> 'tailscale'
 * - other explicit overlay interface (`wg*` / `zt*`) -> 'overlay-iface'
 * - RFC 6598 100.64.0.0/10 address on an IP or proxy listener -> 'cgnat'
 * Also tracks whether actual 100.64.0.0/10 address evidence exists so we never invent a CGNAT subnet from an interface name.
 */
function classifyOverlayIngress(w: DiagramWorkload): OverlayEvidence | null {
  let hasCgnatAddress = w.allIPs.some(isRfc6598CgnatIPv4);
  if (!hasCgnatAddress) {
    for (const p of w.proxies) {
      const match = p.listen.match(/(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})/);
      if (match && isRfc6598CgnatIPv4(match[1])) {
        hasCgnatAddress = true;
        break;
      }
    }
  }
  if (w.overlayIfaces.some((i) => /^tailscale\d*$/i.test(i))) {
    return { kind: 'tailscale', hasCgnatAddress };
  }
  if (w.overlayIfaces.length > 0) {
    return { kind: 'overlay-iface', hasCgnatAddress };
  }
  if (hasCgnatAddress) {
    return { kind: 'cgnat', hasCgnatAddress: true };
  }
  return null;
}

// =========================================================================
// Custom Architecture Diagram Node Components
// =========================================================================

const IngressNode: React.FC<NodeProps> = ({ data }) => {
  const d = data as { label: string; sub: string; accent: string; dimmed?: boolean; active?: boolean };
  return (
    <div
      className={`px-4 py-3 rounded-xl border-2 bg-[#0E1319] shadow-xl transition-opacity ${
        d.dimmed ? 'opacity-20' : 'opacity-100'
      }`}
      style={{
        borderColor: d.active ? '#FFC45C' : d.accent,
        boxShadow: d.active ? `0 0 22px ${d.accent}66` : '0 6px 20px rgba(0,0,0,0.55)',
        width: 268,
      }}
    >
      <div className="flex items-center gap-2.5">
        <Globe className="w-5 h-5 shrink-0" style={{ color: d.accent }} />
        <div className="min-w-0">
          <div className="text-sm font-bold text-white truncate">{d.label}</div>
          <div className="text-[11px] font-mono text-slate-400 truncate mt-0.5">{d.sub}</div>
        </div>
      </div>
      <Handle type="source" position={Position.Bottom} className="!w-2.5 !h-2.5 !bg-[#22D3EE] !border-0" />
    </div>
  );
};

const FabricNode: React.FC<NodeProps> = ({ data }) => {
  const d = data as {
    label: string;
    kind: string;
    cidr: string;
    count: number;
    accent: string;
    dimmed?: boolean;
    active?: boolean;
  };
  return (
    <div
      className={`px-3.5 py-2.5 rounded-xl border-2 bg-[#11171E] transition-opacity ${
        d.dimmed ? 'opacity-20' : 'opacity-100'
      }`}
      style={{
        borderColor: d.active ? '#FFC45C' : d.accent,
        boxShadow: d.active ? `0 0 22px ${d.accent}66` : '0 6px 18px rgba(0,0,0,0.5)',
        width: 244,
      }}
    >
      <Handle type="target" position={Position.Top} className="!w-2.5 !h-2.5 !bg-slate-400 !border-0" />
      <div className="flex items-center justify-between gap-2">
        <span className="flex items-center gap-1.5 font-mono text-xs font-bold text-white truncate">
          <NetworkIcon className="w-4 h-4 shrink-0" style={{ color: d.accent }} />
          {d.label}
        </span>
        <span className="text-[9.5px] font-mono uppercase px-1.5 py-0.5 rounded bg-[#080B0F] text-slate-300 border border-slate-700/70">
          {d.kind}
        </span>
      </div>
      <div className="flex items-center justify-between mt-1.5 text-[10.5px] font-mono text-slate-400">
        <span className="truncate">{d.cidr || 'L2 segment'}</span>
        <span style={{ color: d.accent }} className="font-semibold shrink-0">
          {d.count} ports
        </span>
      </div>
      <Handle type="source" position={Position.Bottom} className="!w-2.5 !h-2.5 !bg-[#22D3EE] !border-0" />
    </div>
  );
};

const BoundaryFrameNode: React.FC<NodeProps> = ({ data }) => {
  const d = data as {
    title: string;
    subtitle: string;
    kindBadge?: string;
    accent: string;
    runningCount: number;
    totalCount: number;
    totalRam: number;
    totalCpu: number;
    memberMeta?: DiagramMember;
    dimmed?: boolean;
    active?: boolean;
  };
  const m = d.memberMeta;
  const ramPct = m && m.memTotal > 0 ? Math.min(100, (m.memUsed / m.memTotal) * 100) : 0;
  const zfsPct = m && m.storageTotal > 0 ? Math.min(100, (m.storageUsed / m.storageTotal) * 100) : 0;

  return (
    <div
      className={`w-full h-full rounded-2xl border-2 border-dashed bg-[#0D1218]/84 transition-opacity ${
        d.dimmed ? 'opacity-22' : 'opacity-100'
      }`}
      style={{
        borderColor: d.active ? '#FFC45C' : `${d.accent}AA`,
        boxShadow: d.active ? `0 0 32px ${d.accent}44` : '0 14px 36px rgba(0,0,0,0.55)',
      }}
    >
      <Handle type="target" position={Position.Top} id="t" style={{ left: '42%' }} className="!w-3 !h-3 !bg-[#22D3EE] !border-0" />
      <Handle type="source" position={Position.Top} id="ts" style={{ left: '58%' }} className="!w-2.5 !h-2.5 !bg-[#34D399] !border-0" />
      <Handle type="target" position={Position.Left} id="l" className="!w-2.5 !h-2.5 !bg-amber-400 !border-0" />
      <div
        className="px-4 py-3 rounded-t-[14px] border-b"
        style={{
          background: `linear-gradient(90deg, ${d.accent}2B 0%, rgba(13,18,24,0.96) 78%)`,
          borderColor: `${d.accent}55`,
        }}
      >
        <div className="flex items-center justify-between gap-3">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <span className="w-3 h-3 rounded-sm shrink-0" style={{ backgroundColor: d.accent }} />
              <span className="font-bold text-sm tracking-wide text-white truncate font-mono">{d.title}</span>
              {d.kindBadge && (
                <span className="text-[9.5px] font-mono uppercase px-1.5 py-0.5 rounded bg-[#090D12] text-slate-200 border border-slate-600/70 shrink-0">
                  {d.kindBadge}
                </span>
              )}
              <span className="text-[10.5px] font-mono px-2 py-0.5 rounded bg-[#090D12] text-[#22D3EE] border border-slate-700/70 shrink-0">
                {d.runningCount}/{d.totalCount}
              </span>
            </div>
            <div className="text-[11px] font-mono text-slate-400 truncate mt-0.5">{d.subtitle}</div>
          </div>
          <div className="text-right font-mono text-[11px] shrink-0">
            <div className="text-[#22D3EE] font-semibold">{formatBytes(d.totalRam)}</div>
            <div className="text-[#FFA23A]">{d.totalCpu.toFixed(1)}%</div>
          </div>
        </div>
        {m && (
          <div className="grid grid-cols-2 gap-3 mt-2.5 pt-2 border-t border-slate-800/80 text-[10px] font-mono">
            <div>
              <div className="flex justify-between text-slate-300">
                <span>Host RAM ({m.cpuTotal}c)</span>
                <span>
                  {formatBytes(m.memUsed)} / {formatBytes(m.memTotal)}
                </span>
              </div>
              <div className="h-1.5 rounded-full bg-slate-800 overflow-hidden mt-0.5">
                <div className="h-full bg-[#22D3EE]" style={{ width: `${ramPct}%` }} />
              </div>
            </div>
            <div>
              <div className="flex justify-between text-slate-300">
                <span>Local ZFS</span>
                <span>
                  {formatBytes(m.storageUsed)} / {formatBytes(m.storageTotal)}
                </span>
              </div>
              <div className="h-1.5 rounded-full bg-slate-800 overflow-hidden mt-0.5">
                <div className="h-full bg-[#FF7A1A]" style={{ width: `${zfsPct}%` }} />
              </div>
            </div>
          </div>
        )}
      </div>
      <Handle type="source" position={Position.Right} id="r" className="!w-2.5 !h-2.5 !bg-amber-400 !border-0" />
      <Handle type="source" position={Position.Bottom} id="b" className="!w-3 !h-3 !bg-[#FF7A1A] !border-0" />
    </div>
  );
};

const WorkloadBoxNode: React.FC<NodeProps> = ({ data }) => {
  const d = data as {
    workload: DiagramWorkload;
    boundaryMode: BoundaryMode;
    selected?: boolean;
    dimmed?: boolean;
  };
  const w = d.workload;
  const secondaryNics = w.nics.filter((n) => n.fabricId !== w.primaryFabricId);
  const nonDefaultProfiles = w.profiles.filter((p) => p !== 'default');

  return (
    <div
      className={`px-3 py-2.5 rounded-xl border bg-[#141C25] transition-opacity ${
        d.dimmed ? 'opacity-20' : 'opacity-100'
      }`}
      style={{
        width: 232,
        borderColor: d.selected ? '#FFC45C' : w.isRunning ? 'rgba(148,184,204,0.32)' : 'rgba(71,85,105,0.45)',
        boxShadow: d.selected ? '0 0 18px rgba(255,196,92,0.5)' : '0 3px 8px rgba(0,0,0,0.45)',
      }}
    >
      <Handle type="target" position={Position.Top} id="t" className="!w-2 !h-2 !bg-[#22D3EE] !border-0" />
      <Handle type="target" position={Position.Left} id="l" className="!w-2 !h-2 !bg-[#FFA23A] !border-0" />
      <div className="flex items-center justify-between gap-1.5">
        <span className="flex items-center gap-1.5 min-w-0">
          <span
            className={`w-2 h-2 rounded-full shrink-0 ${
              w.isRunning ? 'bg-[#22D3EE] shadow-[0_0_6px_#22D3EE]' : 'bg-slate-600'
            }`}
          />
          {w.kind === 'vm' ? (
            <Monitor className="w-3.5 h-3.5 text-[#FF7A1A] shrink-0" />
          ) : w.kind === 'oci' ? (
            <Box className="w-3.5 h-3.5 text-[#22D3EE] shrink-0" />
          ) : (
            <Layers className="w-3.5 h-3.5 text-slate-400 shrink-0" />
          )}
          <span className="font-semibold text-xs text-white truncate">{w.name}</span>
        </span>
        {d.boundaryMode !== 'member' && (
          <span className="text-[9px] font-mono px-1.5 py-0.5 rounded bg-[#0B0F14] text-[#22D3EE] border border-slate-700/60 shrink-0">
            {compactHostLabel(w.member)}
          </span>
        )}
      </div>
      <div className="flex items-center justify-between mt-1.5 text-[10px] font-mono">
        <span className="text-slate-400 truncate">
          {w.primaryIP || (w.isRunning ? w.nics[0]?.fabricId || 'no nic' : 'stopped')}
        </span>
        {w.isRunning && (
          <span className="shrink-0">
            <span className="text-[#FFA23A]">{w.cpuPct.toFixed(1)}%</span>
            <span className="text-slate-600"> · </span>
            <span className="text-[#22D3EE]">{formatBytes(w.memUsed)}</span>
          </span>
        )}
      </div>

      {/* Show real secondary NIC bridges, proxies, or profile tags */}
      {(w.proxies.length > 0 || (d.boundaryMode === 'network' && secondaryNics.length > 0) || (d.boundaryMode === 'profile' && nonDefaultProfiles.length > 1)) && (
        <div className="flex flex-wrap gap-1 mt-1.5">
          {d.boundaryMode === 'network' &&
            secondaryNics.slice(0, 2).map((sn) => (
              <span
                key={sn.iface}
                className="text-[9px] font-mono px-1.5 py-0.25 rounded bg-[#34D399]/14 text-[#34D399] border border-[#34D399]/35"
              >
                +{sn.iface}:{sn.fabricId}
              </span>
            ))}
          {d.boundaryMode === 'profile' &&
            nonDefaultProfiles.slice(0, 1).map((p) => (
              <span
                key={p}
                className="text-[9px] font-mono px-1.5 py-0.25 rounded bg-[#A78BFA]/14 text-[#C4B5FD] border border-[#A78BFA]/35 truncate max-w-[120px]"
              >
                {nonDefaultProfiles.length} profiles
              </span>
            ))}
          {w.proxies.slice(0, 2).map((p) => (
            <span
              key={p.name}
              className="text-[9px] font-mono px-1.5 py-0.25 rounded bg-[#FF7A1A]/15 text-[#FFA23A] border border-[#FF7A1A]/35 flex items-center gap-0.5"
            >
              <Shield className="w-2.5 h-2.5" />
              {p.shortLabel}
            </span>
          ))}
          {w.proxies.length > 2 && <span className="text-[9px] font-mono text-slate-400">+{w.proxies.length - 2}</span>}
        </div>
      )}

      <Handle type="source" position={Position.Right} id="r" className="!w-2 !h-2 !bg-[#FFA23A] !border-0" />
      <Handle type="source" position={Position.Bottom} id="b" className="!w-2 !h-2 !bg-[#FF7A1A] !border-0" />
    </div>
  );
};

const HostChassisNode: React.FC<NodeProps> = ({ data }) => {
  const d = data as { member: DiagramMember; dimmed?: boolean; active?: boolean };
  const m = d.member;
  const ramPct = m.memTotal > 0 ? Math.min(100, (m.memUsed / m.memTotal) * 100) : 0;
  const zfsPct = m.storageTotal > 0 ? Math.min(100, (m.storageUsed / m.storageTotal) * 100) : 0;
  const accent = m.isLeader ? '#FF7A1A' : '#22D3EE';
  return (
    <div
      className={`p-4 rounded-xl border-2 bg-[#11171E] transition-opacity ${
        d.dimmed ? 'opacity-20' : 'opacity-100'
      }`}
      style={{
        width: 340,
        borderColor: d.active ? '#FFC45C' : accent,
        boxShadow: d.active ? `0 0 26px ${accent}60` : '0 10px 28px rgba(0,0,0,0.6)',
      }}
    >
      <Handle type="target" position={Position.Top} id="t" className="!w-3 !h-3 !bg-[#FF7A1A] !border-0" />
      <Handle type="target" position={Position.Left} id="l" className="!w-2.5 !h-2.5 !bg-amber-400 !border-0" />
      <div className="flex items-center justify-between gap-2">
        <span className="flex items-center gap-2 font-bold text-sm text-white">
          <Server className="w-4 h-4" style={{ color: accent }} />
          {m.name}
        </span>
        {m.isLeader ? (
          <span className="text-[9.5px] font-mono px-2 py-0.5 rounded bg-[#FF7A1A]/15 text-[#FFA23A] border border-[#FF7A1A]/40">
            ★ DQLITE LEADER
          </span>
        ) : (
          <span className="text-[9.5px] font-mono px-2 py-0.5 rounded bg-[#22D3EE]/12 text-[#22D3EE] border border-[#22D3EE]/30">
            MEMBER
          </span>
        )}
      </div>
      <div className="flex items-center justify-between text-[11px] font-mono text-slate-400 mt-1.5">
        <span>{m.url.replace(/^https?:\/\//, '')}</span>
        <span>
          {m.cpuTotal}c · <strong className="text-[#22D3EE]">{m.runningCount}/{m.workloadCount}</strong> UP
        </span>
      </div>
      <div className="mt-3 space-y-2 text-[10.5px] font-mono">
        <div>
          <div className="flex justify-between text-slate-300">
            <span>RAM</span>
            <span>
              {formatBytes(m.memUsed)} / {formatBytes(m.memTotal)}
            </span>
          </div>
          <div className="h-2 rounded-full bg-slate-800 overflow-hidden mt-0.5">
            <div className="h-full bg-[#22D3EE]" style={{ width: `${ramPct}%` }} />
          </div>
        </div>
        <div>
          <div className="flex justify-between text-slate-300">
            <span>ZFS Pool</span>
            <span>
              {formatBytes(m.storageUsed)} / {formatBytes(m.storageTotal)}
            </span>
          </div>
          <div className="h-2 rounded-full bg-slate-800 overflow-hidden mt-0.5">
            <div className="h-full bg-[#FF7A1A]" style={{ width: `${zfsPct}%` }} />
          </div>
        </div>
      </div>
      <Handle type="source" position={Position.Right} id="r" className="!w-2.5 !h-2.5 !bg-amber-400 !border-0" />
    </div>
  );
};

const BusEdge: React.FC<EdgeProps> = ({
  id,
  sourceX,
  sourceY,
  targetX,
  targetY,
  sourcePosition,
  targetPosition,
  style,
  markerEnd,
  label,
  labelStyle,
  data,
}) => {
  const laneDelta = (data as { laneDelta?: number } | undefined)?.laneDelta ?? 0;
  const radius = (data as { borderRadius?: number } | undefined)?.borderRadius ?? 16;
  const midY = (sourceY + targetY) / 2 + laneDelta;
  const [edgePath, labelX, labelY] = getSmoothStepPath({
    sourceX,
    sourceY,
    sourcePosition,
    targetX,
    targetY,
    targetPosition,
    borderRadius: radius,
    centerY: midY,
  });

  return (
    <>
      <BaseEdge id={id} path={edgePath} markerEnd={markerEnd} style={style} />
      {label && (
        <EdgeLabelRenderer>
          <div
            style={{
              position: 'absolute',
              transform: `translate(-50%, -50%) translate(${labelX}px,${labelY}px)`,
              pointerEvents: 'none',
              opacity: Number(labelStyle?.opacity ?? 1),
              color: (labelStyle?.fill as string) || '#CBD8E0',
            }}
            className="px-1.5 py-0.5 rounded bg-[#0B0F14]/92 border border-slate-800 text-[9.5px] font-mono whitespace-nowrap"
          >
            {label}
          </div>
        </EdgeLabelRenderer>
      )}
    </>
  );
};

const NODE_TYPES = {
  ingressNode: IngressNode,
  fabricNode: FabricNode,
  boundaryFrame: BoundaryFrameNode,
  workloadBox: WorkloadBoxNode,
  hostChassis: HostChassisNode,
};

const EDGE_TYPES = {
  bus: BusEdge,
};

const AutoFitOnFilter: React.FC<{ triggerKey: string }> = ({ triggerKey }) => {
  const { fitView } = useReactFlow();
  useEffect(() => {
    const id = window.setTimeout(() => {
      fitView({ padding: 0.12, duration: 350 });
    }, 45);
    return () => window.clearTimeout(id);
  }, [triggerKey, fitView]);
  return null;
};

const InfraGraphInner: React.FC<InfraGraphCanvasProps> = ({
  boundaryMode,
  fabrics,
  groups,
  members,
  selectedWorkloadKey,
  onSelectWorkload,
}) => {
  const [edgeDensity, setEdgeDensity] = useState<EdgeDensity>('trunks');
  const [showEdgeLabels, setShowEdgeLabels] = useState(true);
  const [isolateGroupId, setIsolateGroupId] = useState<string>('all');
  const [focusedNodeId, setFocusedNodeId] = useState<string | null>(null);

  // Reset isolation pill whenever boundary mode switches so we never isolate a stale ID
  useEffect(() => {
    setIsolateGroupId('all');
    setFocusedNodeId(null);
  }, [boundaryMode]);

  const { nodes, edges } = useMemo(() => {
    const outNodes: Node[] = [];
    const outEdges: Edge[] = [];

    // Avoid redundant duplicate tiers:
    // - In `network` mode, the dashed frames ARE the Network/VLAN domains (no duplicate Fabric switch row above!)
    // - In `member` mode, the dashed frames ARE the Physical Cluster Members (no duplicate Host Chassis row below!)
    const showFabricTier = boundaryMode !== 'network';
    const showHostTier = boundaryMode !== 'member';

    const visibleGroups =
      isolateGroupId === 'all' ? groups : groups.filter((g) => g.id === isolateGroupId);

    const visibleFabricSet = new Set<string>();
    const visibleMemberSet = new Set<string>();
    for (const g of visibleGroups) {
      for (const f of g.fabrics) visibleFabricSet.add(f);
      for (const m of g.members) visibleMemberSet.add(m);
    }

    const activeFabrics =
      isolateGroupId === 'all' ? fabrics : fabrics.filter((f) => visibleFabricSet.has(f.id));
    const activeMembers =
      isolateGroupId === 'all' ? members : members.filter((m) => visibleMemberSet.has(m.name));

    // Index visible workloads by IPv4 for real inter-service proxy peer links
    const ipToWorkload = new Map<string, DiagramWorkload>();
    const allWorkloads: DiagramWorkload[] = [];
    for (const g of visibleGroups) {
      for (const w of g.workloads) {
        allWorkloads.push(w);
        for (const ip of w.allIPs) ipToWorkload.set(ip, w);
      }
    }

    // ---- Generous Architecture Spacing ----
    const CARD_W = 232;
    const CARD_H = 88;
    const PAD_X = 24;
    const PAD_TOP = boundaryMode === 'member' ? 124 : 78;
    const PAD_BOT = 24;
    const GAP_X = 20;
    const GAP_Y = 18;
    const GROUP_GAP_X = 128;

    // Order boundary frames by physical host affinity so vertical lines drop cleanly straight down
    const memberIndexMap = new Map(members.map((m, idx) => [m.name, idx]));
    const hostAffinityScore = (g: DiagramGroup): number => {
      if (g.workloads.length === 0) return 0;
      let sum = 0;
      for (const w of g.workloads) {
        sum += memberIndexMap.get(w.member) ?? 0;
      }
      return sum / g.workloads.length;
    };

    const orderedGroups = [...visibleGroups].sort((a, b) => {
      if (boundaryMode === 'member') {
        return (memberIndexMap.get(a.entityId) ?? 0) - (memberIndexMap.get(b.entityId) ?? 0);
      }
      const diff = hostAffinityScore(a) - hostAffinityScore(b);
      if (Math.abs(diff) > 0.15) return diff;
      return b.workloads.length - a.workloads.length;
    });

    const boxLayouts = orderedGroups.map((g) => {
      const cols = g.workloads.length <= 3 ? 1 : g.workloads.length <= 10 ? 2 : 3;
      const rows = Math.max(1, Math.ceil(g.workloads.length / cols));
      const minW = boundaryMode === 'member' ? 420 : 280;
      const w = Math.max(minW, PAD_X * 2 + cols * CARD_W + (cols - 1) * GAP_X);
      const h = PAD_TOP + PAD_BOT + rows * CARD_H + (rows - 1) * GAP_Y;
      return { group: g, cols, rows, w, h, x: 0, y: 0, cx: 0 };
    });

    const totalGroupsW =
      boxLayouts.reduce((s, b) => s + b.w, 0) + Math.max(0, boxLayouts.length - 1) * GROUP_GAP_X;
    const fabGap = 100;
    const totalFabsW = showFabricTier
      ? activeFabrics.length * 244 + Math.max(0, activeFabrics.length - 1) * fabGap
      : 0;
    const hostGap = 280;
    const totalHostsW = showHostTier
      ? activeMembers.length * 340 + Math.max(0, activeMembers.length - 1) * hostGap
      : 0;

    const canvasW = Math.max(totalGroupsW, totalFabsW, totalHostsW, 1400);

    // Vertical layout coordinates
    const TIER0_Y = 0;
    const TIER1_FAB_Y = 220;
    const BOUNDARY_Y = showFabricTier ? 510 : 310;

    // Position Boundary Frames in 1 clean horizontal swimlane row
    let curX = (canvasW - totalGroupsW) / 2;
    let maxGroupH = 0;
    const boundaryIdByEntity = new Map<string, string>();
    for (const b of boxLayouts) {
      b.x = curX;
      b.y = BOUNDARY_Y;
      b.cx = curX + b.w / 2;
      boundaryIdByEntity.set(b.group.entityId, `grp:${b.group.id}`);
      curX += b.w + GROUP_GAP_X;
      if (b.h > maxGroupH) maxGroupH = b.h;
    }

    // Barycenter-order Fabrics above Boundary Frames
    const fabricBarycenter = (f: DiagramFabric): number => {
      let sum = 0;
      let count = 0;
      for (const b of boxLayouts) {
        if (b.group.fabrics.includes(f.id)) {
          sum += b.cx;
          count++;
        }
      }
      return count > 0 ? sum / count : canvasW / 2;
    };
    const orderedFabrics = [...activeFabrics].sort((a, b) => fabricBarycenter(a) - fabricBarycenter(b));

    // Barycenter-order Physical Hosts below Boundary Frames
    const memberBarycenter = (m: DiagramMember): number => {
      let sum = 0;
      let weight = 0;
      for (const b of boxLayouts) {
        const cnt = b.group.workloads.filter((w) => w.member === m.name).length;
        if (cnt > 0) {
          sum += b.cx * cnt;
          weight += cnt;
        }
      }
      return weight > 0 ? sum / weight : canvasW / 2;
    };
    const orderedMembers = [...activeMembers].sort((a, b) => memberBarycenter(a) - memberBarycenter(b));

    // ---- Tier 0: External Uplinks & Ingress Gateways ----
    const hasOvn = fabrics.some((f) => f.kind === 'ovn');
    const overlayEvidences = allWorkloads.map(classifyOverlayIngress).filter(Boolean) as OverlayEvidence[];
    const hasOverlay = overlayEvidences.length > 0;
    const hasExplicitTailscale = overlayEvidences.some((e) => e.kind === 'tailscale');
    const hasCgnatEvidence = overlayEvidences.some((e) => e.hasCgnatAddress);
    const ingressDefs: Array<{ id: string; label: string; sub: string; accent: string }> = [
      { id: 'ing:lan', label: 'Physical LAN / VLAN Trunk', sub: 'Host uplinks, bridges & VLAN tags', accent: '#FF7A1A' },
    ];
    if (hasOvn) {
      ingressDefs.push({ id: 'ing:ovn', label: 'OVN Uplink Router', sub: 'Managed virtual overlay gateway', accent: '#22D3EE' });
    }
    if (hasOverlay) {
      const overlayLabel = hasExplicitTailscale
        ? 'Tailscale / Overlay Mesh'
        : hasCgnatEvidence
          ? 'Overlay / CGNAT Mesh'
          : 'Overlay Mesh';
      const overlaySub = hasExplicitTailscale
        ? hasCgnatEvidence
          ? 'tailscale interface · 100.64.0.0/10 ingress'
          : 'Explicit tailscale overlay interface'
        : hasCgnatEvidence
          ? '100.64.0.0/10 · Inferred CGNAT overlay'
          : 'Detected overlay tunnel interface';
      ingressDefs.push({
        id: 'ing:overlay',
        label: overlayLabel,
        sub: overlaySub,
        accent: '#38BDF8',
      });
    }

    const ingGap = 240;
    const ingTotalW = ingressDefs.length * 268 + (ingressDefs.length - 1) * ingGap;
    const ingStartX = (canvasW - ingTotalW) / 2;
    ingressDefs.forEach((ing, i) => {
      outNodes.push({
        id: ing.id,
        type: 'ingressNode',
        position: { x: ingStartX + i * (268 + ingGap), y: TIER0_Y },
        data: { label: ing.label, sub: ing.sub, accent: ing.accent },
      });
    });

    // ---- Optional Tier 1: Network Switches / Fabrics (when boundaryMode !== 'network') ----
    const fabricById = new Map(orderedFabrics.map((f) => [f.id, f]));
    if (showFabricTier) {
      const fabStartX = (canvasW - totalFabsW) / 2;
      orderedFabrics.forEach((f, i) => {
        const fid = `fab:${f.id}`;
        outNodes.push({
          id: fid,
          type: 'fabricNode',
          position: { x: fabStartX + i * (244 + fabGap), y: TIER1_FAB_Y },
          data: {
            label: f.label,
            kind: f.kind,
            cidr: f.cidr,
            count: f.workloadKeys.length,
            accent: f.accent,
          },
        });

        const laneDelta = ((i % 5) - 2) * 18;
        if (f.kind === 'ovn' && hasOvn) {
          outEdges.push({
            id: `e:ing-ovn:${fid}`,
            source: 'ing:ovn',
            target: fid,
            type: 'bus',
            data: { laneDelta, borderRadius: 16 },
            animated: true,
            label: showEdgeLabels ? 'OVN Uplink' : undefined,
            style: { stroke: '#22D3EE', strokeWidth: 2.2 },
            labelStyle: { fill: '#22D3EE' },
            markerEnd: { type: MarkerType.ArrowClosed, color: '#22D3EE' },
          });
        } else if (f.kind === 'vlan' || f.kind === 'physical' || f.id === 'incusbr0') {
          outEdges.push({
            id: `e:ing-lan:${fid}`,
            source: 'ing:lan',
            target: fid,
            type: 'bus',
            data: { laneDelta, borderRadius: 16 },
            style: { stroke: f.accent, strokeWidth: 1.8, opacity: 0.78 },
            markerEnd: { type: MarkerType.ArrowClosed, color: f.accent },
          });
        }
      });
    }

    // ---- Main Boundary Tier: Real Incus Logical Constructs + Child Workloads ----
    boxLayouts.forEach((b, idx) => {
      const grpNodeId = `grp:${b.group.id}`;
      outNodes.push({
        id: grpNodeId,
        type: 'boundaryFrame',
        position: { x: b.x, y: b.y },
        style: { width: b.w, height: b.h },
        data: {
          title: b.group.title,
          subtitle: b.group.subtitle,
          kindBadge: b.group.kindBadge,
          accent: b.group.accent,
          runningCount: b.group.runningCount,
          totalCount: b.group.workloads.length,
          totalRam: b.group.totalRam,
          totalCpu: b.group.totalCpu,
          memberMeta: b.group.memberMeta,
        },
      });

      b.group.workloads.forEach((w, wIdx) => {
        const col = wIdx % b.cols;
        const row = Math.floor(wIdx / b.cols);
        outNodes.push({
          id: `w:${w.key}`,
          type: 'workloadBox',
          parentId: grpNodeId,
          extent: 'parent',
          position: {
            x: PAD_X + col * (CARD_W + GAP_X),
            y: PAD_TOP + row * (CARD_H + GAP_Y),
          },
          data: {
            workload: w,
            boundaryMode,
            selected: selectedWorkloadKey === w.key,
          },
        });
      });

      // In `network` mode, wire External Uplinks directly into the Network Domain Boundary Frames!
      if (boundaryMode === 'network') {
        const fab = fabrics.find((f) => f.id === b.group.entityId);
        const laneDelta = ((idx % 5) - 2) * 22;
        if (fab?.kind === 'ovn' && hasOvn) {
          outEdges.push({
            id: `e:ing-ovn:${grpNodeId}`,
            source: 'ing:ovn',
            target: grpNodeId,
            targetHandle: 't',
            type: 'bus',
            data: { laneDelta, borderRadius: 18 },
            animated: true,
            label: showEdgeLabels ? 'OVN Uplink' : undefined,
            style: { stroke: '#22D3EE', strokeWidth: 2.3 },
            labelStyle: { fill: '#22D3EE' },
            markerEnd: { type: MarkerType.ArrowClosed, color: '#22D3EE' },
          });
        } else if (fab && (fab.kind === 'vlan' || fab.kind === 'physical' || fab.id === 'incusbr0')) {
          outEdges.push({
            id: `e:ing-lan:${grpNodeId}`,
            source: 'ing:lan',
            target: grpNodeId,
            targetHandle: 't',
            type: 'bus',
            data: { laneDelta, borderRadius: 18 },
            label: showEdgeLabels ? (fab.kind === 'vlan' ? `VLAN ${fab.id.split('vlan')[1] || ''}` : fab.kind === 'physical' ? 'Direct L2' : 'NAT / Bridge') : undefined,
            style: { stroke: fab.accent, strokeWidth: 2, opacity: 0.85 },
            labelStyle: { fill: fab.accent },
            markerEnd: { type: MarkerType.ArrowClosed, color: fab.accent },
          });
        }
      }

      // In `member` mode, wire the horizontal Dqlite 7.8 Raft Quorum Bus directly between the Host Boundary Frames!
      if (boundaryMode === 'member' && idx > 0) {
        const prevGrpId = `grp:${boxLayouts[idx - 1].group.id}`;
        outEdges.push({
          id: `e:dqlite-frame:${boxLayouts[idx - 1].group.entityId}:${b.group.entityId}`,
          source: prevGrpId,
          sourceHandle: 'r',
          target: grpNodeId,
          targetHandle: 'l',
          type: 'straight',
          animated: true,
          label: 'Dqlite 7.8 Raft Quorum',
          style: { stroke: '#FBBF24', strokeWidth: 2.6, strokeDasharray: '6 5' },
          labelStyle: { fill: '#FBBF24', fontSize: 11, fontFamily: 'IBM Plex Mono, monospace', fontWeight: 700 },
          labelBgStyle: { fill: '#0B0F14', fillOpacity: 0.94 },
        });
      }
    });

    // ---- Cross-Domain Multi-Homed NIC Bridge Wires (in `network` mode) ----
    if (boundaryMode === 'network') {
      const allFabricsById = new Map(fabrics.map((f) => [f.id, f]));
      if (edgeDensity === 'trunks') {
        // Aggregate secondary-NIC attachments from Domain A -> Domain B
        // Only connect directly to `ing:lan` when the secondary fabric is genuinely a physical NIC with no own frame!
        const bridgeCounts = new Map<string, { srcGrp: string; dstNode: string; dstLabel: string; count: number }>();
        for (const b of boxLayouts) {
          const srcGrpId = `grp:${b.group.id}`;
          for (const w of b.group.workloads) {
            for (const nic of w.nics) {
              if (nic.fabricId === b.group.entityId) continue;
              const targetBoundary = boundaryIdByEntity.get(nic.fabricId);
              const targetFabric = allFabricsById.get(nic.fabricId);
              const dstNode = targetBoundary || (targetFabric?.kind === 'physical' ? 'ing:lan' : '');
              if (!dstNode || dstNode === srcGrpId) continue;
              const key = `${srcGrpId}->${dstNode}`;
              const existing = bridgeCounts.get(key);
              if (existing) {
                existing.count++;
              } else {
                bridgeCounts.set(key, {
                  srcGrp: srcGrpId,
                  dstNode,
                  dstLabel: targetBoundary ? nic.fabricLabel : `${nic.fabricId} (physical)`,
                  count: 1,
                });
              }
            }
          }
        }
        let bridgeIdx = 0;
        for (const [k, info] of bridgeCounts.entries()) {
          if (info.dstNode === 'ing:lan') {
            outEdges.push({
              id: `e:multihome:${k}`,
              source: 'ing:lan',
              target: info.srcGrp,
              targetHandle: 't',
              type: 'bus',
              data: { laneDelta: -18 - (bridgeIdx++ % 3) * 18, borderRadius: 18 },
              label: showEdgeLabels ? `${info.count}× dual-NIC (${info.dstLabel})` : undefined,
              style: { stroke: '#34D399', strokeWidth: 2, strokeDasharray: '6 4', opacity: 0.88 },
              labelStyle: { fill: '#34D399' },
              markerEnd: { type: MarkerType.ArrowClosed, color: '#34D399' },
            });
          } else {
            const laneDelta = -58 - (bridgeIdx++ % 5) * 26;
            outEdges.push({
              id: `e:multihome:${k}`,
              source: info.srcGrp,
              sourceHandle: 'ts',
              target: info.dstNode,
              targetHandle: 't',
              type: 'bus',
              data: { laneDelta, borderRadius: 18 },
              label: showEdgeLabels ? `${info.count}× dual-NIC → ${info.dstLabel}` : undefined,
              style: { stroke: '#34D399', strokeWidth: 2, strokeDasharray: '6 4', opacity: 0.88 },
              labelStyle: { fill: '#34D399' },
              markerEnd: { type: MarkerType.ArrowClosed, color: '#34D399' },
            });
          }
        }
      } else {
        // Detailed mode: draw each multi-homed guest's secondary NIC wire directly to its peer network boundary
        // Only connect to `ing:lan` when the secondary fabric is genuinely `kind === 'physical'`
        let bIdx = 0;
        for (const b of boxLayouts) {
          for (const w of b.group.workloads) {
            for (const nic of w.nics) {
              if (nic.fabricId === b.group.entityId) continue;
              const targetBoundary = boundaryIdByEntity.get(nic.fabricId);
              const targetFabric = allFabricsById.get(nic.fabricId);
              if (targetBoundary) {
                outEdges.push({
                  id: `e:secnic:${w.key}:${nic.iface}->${targetBoundary}`,
                  source: `w:${w.key}`,
                  sourceHandle: 'r',
                  target: targetBoundary,
                  targetHandle: 't',
                  type: 'bus',
                  data: { laneDelta: -55 - (bIdx++ % 5) * 18, borderRadius: 14 },
                  label: showEdgeLabels ? `${nic.iface}:${nic.fabricId}` : undefined,
                  style: { stroke: '#34D399', strokeWidth: 1.5, strokeDasharray: '4 3', opacity: w.isRunning ? 0.78 : 0.25 },
                  labelStyle: { fill: '#34D399' },
                  markerEnd: { type: MarkerType.ArrowClosed, color: '#34D399' },
                });
              } else if (targetFabric?.kind === 'physical') {
                outEdges.push({
                  id: `e:secnic:${w.key}:${nic.iface}->lan`,
                  source: 'ing:lan',
                  target: `w:${w.key}`,
                  targetHandle: 't',
                  type: 'bus',
                  data: { laneDelta: -20 - (bIdx++ % 4) * 18, borderRadius: 14 },
                  label: showEdgeLabels ? `${nic.iface}:${nic.fabricId}` : undefined,
                  style: { stroke: '#34D399', strokeWidth: 1.5, strokeDasharray: '4 3', opacity: w.isRunning ? 0.78 : 0.25 },
                  labelStyle: { fill: '#34D399' },
                  markerEnd: { type: MarkerType.ArrowClosed, color: '#34D399' },
                });
              }
            }
          }
        }
      }
    }

    // ---- Bottom Tier: Physical Cluster Members + Dqlite Raft Quorum Bus (when boundaryMode !== 'member') ----
    if (showHostTier) {
      const TIER_HOST_Y = BOUNDARY_Y + maxGroupH + 250;
      const hostStartX = (canvasW - totalHostsW) / 2;
      orderedMembers.forEach((m, i) => {
        outNodes.push({
          id: `host:${m.name}`,
          type: 'hostChassis',
          position: { x: hostStartX + i * (340 + hostGap), y: TIER_HOST_Y },
          data: { member: m },
        });
        if (i > 0) {
          outEdges.push({
            id: `e:dqlite:${orderedMembers[i - 1].name}:${m.name}`,
            source: `host:${orderedMembers[i - 1].name}`,
            sourceHandle: 'r',
            target: `host:${m.name}`,
            targetHandle: 'l',
            type: 'straight',
            animated: true,
            label: 'Dqlite 7.8 Raft Quorum',
            style: { stroke: '#FBBF24', strokeWidth: 2.4, strokeDasharray: '6 5' },
            labelStyle: { fill: '#FBBF24', fontSize: 11, fontFamily: 'IBM Plex Mono, monospace', fontWeight: 600 },
            labelBgStyle: { fill: '#0B0F14', fillOpacity: 0.94 },
          });
        }
      });
    }

    // ---- Tier-to-Tier Relationship Edges with Staggered Orthogonal Bus Lanes ----
    if (edgeDensity === 'trunks') {
      let topLane = 0;
      let botLane = 0;
      for (const b of boxLayouts) {
        const grpNodeId = `grp:${b.group.id}`;

        // Tier 1 (Fabrics) -> Boundary Frame (when Fabric tier is visible)
        if (showFabricTier) {
          for (const fid of b.group.fabrics) {
            const fab = fabricById.get(fid);
            const countInGroup = b.group.workloads.filter((w) => w.nics.some((n) => n.fabricId === fid)).length;
            const color = fab?.accent || '#38BDF8';
            const laneDelta = ((topLane % 7) - 3) * 22;
            topLane++;
            outEdges.push({
              id: `e:fab:${fid}->${grpNodeId}`,
              source: `fab:${fid}`,
              target: grpNodeId,
              targetHandle: 't',
              type: 'bus',
              data: { laneDelta, borderRadius: 18 },
              label: showEdgeLabels ? (countInGroup > 1 ? `${fid} (${countInGroup})` : fid) : undefined,
              style: { stroke: color, strokeWidth: countInGroup >= 4 ? 2.4 : 1.75, opacity: 0.85 },
              labelStyle: { fill: color },
              markerEnd: { type: MarkerType.ArrowClosed, color },
            });
          }
        }

        // Boundary Frame -> Physical Host Placement (when Host tier is visible)
        if (showHostTier) {
          for (const mName of b.group.members) {
            const countOnHost = b.group.workloads.filter((w) => w.member === mName).length;
            const isLeader = orderedMembers.find((m) => m.name === mName)?.isLeader;
            const color = isLeader ? '#FF7A1A' : '#22D3EE';
            const laneDelta = ((botLane % 7) - 3) * 24;
            botLane++;
            outEdges.push({
              id: `e:place:${grpNodeId}->host:${mName}`,
              source: grpNodeId,
              sourceHandle: 'b',
              target: `host:${mName}`,
              targetHandle: 't',
              type: 'bus',
              data: { laneDelta, borderRadius: 18 },
              label: showEdgeLabels ? `${countOnHost} ${countOnHost === 1 ? 'guest' : 'guests'}` : undefined,
              style: { stroke: color, strokeWidth: 2, strokeDasharray: '5 4', opacity: 0.82 },
              labelStyle: { fill: '#CBD8E0' },
              markerEnd: { type: MarkerType.ArrowClosed, color },
            });
          }
        }
      }
    } else {
      // Detailed Per-Guest Wires
      let lane = 0;
      for (const w of allWorkloads) {
        const wid = `w:${w.key}`;
        if (showFabricTier) {
          for (const nic of w.nics) {
            const fab = fabricById.get(nic.fabricId);
            const color = fab?.accent || '#38BDF8';
            const laneDelta = ((lane++ % 9) - 4) * 16;
            outEdges.push({
              id: `e:nic:${nic.fabricId}->${wid}:${nic.iface}`,
              source: `fab:${nic.fabricId}`,
              target: wid,
              targetHandle: 't',
              type: 'bus',
              data: { laneDelta, borderRadius: 14 },
              style: { stroke: color, strokeWidth: 1.35, opacity: w.isRunning ? 0.7 : 0.2 },
              markerEnd: { type: MarkerType.ArrowClosed, color },
            });
          }
        }
        if (showHostTier) {
          outEdges.push({
            id: `e:host:${wid}->${w.member}`,
            source: wid,
            sourceHandle: 'b',
            target: `host:${w.member}`,
            targetHandle: 't',
            type: 'bus',
            data: { laneDelta: ((lane++ % 9) - 4) * 16, borderRadius: 14 },
            style: { stroke: '#64748B', strokeWidth: 1.1, strokeDasharray: '3 3', opacity: w.isRunning ? 0.55 : 0.18 },
          });
        }
      }
    }

    // ---- Auto-Detected Inter-Service Proxy Peer Links & Overlay/CGNAT Ingress ----
    for (const w of allWorkloads) {
      const srcId = `w:${w.key}`;
      const overlayEv = classifyOverlayIngress(w);
      if (overlayEv && hasOverlay) {
        outEdges.push({
          id: `e:overlay:${srcId}`,
          source: 'ing:overlay',
          target: srcId,
          targetHandle: 't',
          type: 'bus',
          data: { laneDelta: -60, borderRadius: 18 },
          animated: true,
          label: showEdgeLabels ? (overlayEv.kind === 'tailscale' ? 'tailscale' : 'overlay') : undefined,
          style: { stroke: '#38BDF8', strokeWidth: 1.8, strokeDasharray: '5 3' },
          labelStyle: { fill: '#38BDF8' },
          markerEnd: { type: MarkerType.ArrowClosed, color: '#38BDF8' },
        });
      }

      for (const p of w.proxies) {
        const ipMatch = p.connect.match(/(\d+\.\d+\.\d+\.\d+):(\d+)/);
        if (!ipMatch) continue;
        const targetIP = ipMatch[1];
        const targetPort = ipMatch[2];
        const peer = ipToWorkload.get(targetIP);
        if (peer && peer.key !== w.key) {
          outEdges.push({
            id: `e:peer:${w.key}->${peer.key}:${p.name}`,
            source: srcId,
            sourceHandle: 'r',
            target: `w:${peer.key}`,
            targetHandle: 'l',
            type: 'smoothstep',
            animated: true,
            label: `${p.name} :${targetPort}`,
            style: { stroke: '#FFC45C', strokeWidth: 2.5 },
            labelStyle: { fill: '#FFC45C', fontSize: 10, fontFamily: 'IBM Plex Mono, monospace', fontWeight: 700 },
            labelBgStyle: { fill: '#0B0F14', fillOpacity: 0.95 },
            markerEnd: { type: MarkerType.ArrowClosed, color: '#FFC45C' },
            zIndex: 25,
          });
        }
      }
    }

    // ---- Focus / Dependency Path Highlighting ----
    const activeId = focusedNodeId || (selectedWorkloadKey ? `w:${selectedWorkloadKey}` : null);
    if (!activeId) {
      return { nodes: outNodes, edges: outEdges };
    }

    const connectedNodes = new Set<string>([activeId]);
    const connectedEdges = new Set<string>();

    if (activeId.startsWith('w:')) {
      const wKey = activeId.slice(2);
      const w = allWorkloads.find((x) => x.key === wKey);
      if (w) {
        const parentGrp = outNodes.find((n) => n.id === activeId)?.parentId;
        if (parentGrp) connectedNodes.add(parentGrp);
        if (showHostTier) connectedNodes.add(`host:${w.member}`);
        for (const nic of w.nics) {
          if (showFabricTier) connectedNodes.add(`fab:${nic.fabricId}`);
          else {
            const targetBoundary = boundaryIdByEntity.get(nic.fabricId);
            if (targetBoundary) connectedNodes.add(targetBoundary);
          }
        }
      }
    } else if (activeId.startsWith('grp:')) {
      for (const n of outNodes) {
        if (n.parentId === activeId) connectedNodes.add(n.id);
      }
    } else if (activeId.startsWith('host:')) {
      const mName = activeId.slice(5);
      for (const w of allWorkloads) {
        if (w.member === mName) {
          connectedNodes.add(`w:${w.key}`);
          const parentGrp = outNodes.find((n) => n.id === `w:${w.key}`)?.parentId;
          if (parentGrp) connectedNodes.add(parentGrp);
          if (showFabricTier) {
            for (const nic of w.nics) connectedNodes.add(`fab:${nic.fabricId}`);
          }
        }
      }
    } else if (activeId.startsWith('fab:')) {
      const fid = activeId.slice(4);
      for (const w of allWorkloads) {
        if (w.nics.some((n) => n.fabricId === fid)) {
          connectedNodes.add(`w:${w.key}`);
          const parentGrp = outNodes.find((n) => n.id === `w:${w.key}`)?.parentId;
          if (parentGrp) connectedNodes.add(parentGrp);
          if (showHostTier) connectedNodes.add(`host:${w.member}`);
        }
      }
    }

    for (const e of outEdges) {
      if (
        e.source === activeId ||
        e.target === activeId ||
        (connectedNodes.has(e.source) && connectedNodes.has(e.target))
      ) {
        connectedEdges.add(e.id);
        connectedNodes.add(e.source);
        connectedNodes.add(e.target);
      }
    }

    const styledNodes = outNodes.map((n) => {
      const isHit = connectedNodes.has(n.id);
      return {
        ...n,
        data: {
          ...n.data,
          dimmed: !isHit,
          active: n.id === activeId,
        },
      };
    });

    const styledEdges = outEdges.map((e) => {
      const isHit = connectedEdges.has(e.id);
      return {
        ...e,
        animated: isHit ? true : e.animated,
        style: {
          ...e.style,
          opacity: isHit ? 1 : 0.06,
          strokeWidth: isHit ? Math.max(2.5, Number(e.style?.strokeWidth || 1.8)) : 1,
        },
        labelStyle: {
          ...e.labelStyle,
          opacity: isHit ? 1 : 0.08,
        },
      };
    });

    return { nodes: styledNodes, edges: styledEdges };
  }, [boundaryMode, fabrics, groups, members, edgeDensity, showEdgeLabels, isolateGroupId, focusedNodeId, selectedWorkloadKey]);

  const boundaryNoun =
    boundaryMode === 'network'
      ? 'network'
      : boundaryMode === 'profile'
        ? 'profile'
        : boundaryMode === 'member'
          ? 'host'
          : 'project';

  return (
    <div className="relative h-[calc(100vh-14.25rem)] min-h-[640px] rounded-xl overflow-hidden border border-slate-700/60 bg-[#070A0E]">
      {/* Canvas Floating Controls + Boundary Isolation Pills */}
      <div className="absolute top-3 left-3 right-3 z-20 flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono pointer-events-none">
        <div className="flex flex-wrap items-center gap-2 pointer-events-auto">
          <div className="flex items-center bg-[#0E1216]/92 backdrop-blur border border-slate-700/70 rounded-lg p-0.5 shadow-lg">
            <button
              onClick={() => setEdgeDensity('trunks')}
              className={`px-2.5 py-1 rounded transition cursor-pointer ${
                edgeDensity === 'trunks'
                  ? 'bg-[#22D3EE] text-[#061318] font-bold'
                  : 'text-slate-300 hover:text-white'
              }`}
            >
              Clean Trunks
            </button>
            <button
              onClick={() => setEdgeDensity('detailed')}
              className={`px-2.5 py-1 rounded transition cursor-pointer ${
                edgeDensity === 'detailed'
                  ? 'bg-[#22D3EE] text-[#061318] font-bold'
                  : 'text-slate-300 hover:text-white'
              }`}
            >
              All Per-Guest Wires
            </button>
          </div>

          <button
            onClick={() => setShowEdgeLabels((v) => !v)}
            className={`px-2.5 py-1 rounded-lg border backdrop-blur transition cursor-pointer ${
              showEdgeLabels
                ? 'bg-[#0E1216]/92 text-[#22D3EE] border-[#22D3EE]/40'
                : 'bg-[#0E1216]/85 text-slate-400 border-slate-700/70'
            }`}
          >
            Labels: {showEdgeLabels ? 'ON' : 'OFF'}
          </button>

          {focusedNodeId && (
            <button
              onClick={() => setFocusedNodeId(null)}
              className="px-2.5 py-1 rounded-lg bg-[#FF7A1A]/20 border border-[#FF7A1A]/50 text-[#FFA23A] hover:bg-[#FF7A1A]/30 cursor-pointer"
            >
              Clear Focus ({focusedNodeId.replace(/^(fab:|grp:|host:|w:|ing:)/, '')}) ×
            </button>
          )}
        </div>

        {/* 1-Click Isolate Single Real Logical Boundary */}
        <div className="flex flex-wrap items-center gap-1 bg-[#0E1216]/92 backdrop-blur border border-slate-700/70 rounded-lg p-1 shadow-lg pointer-events-auto">
          <button
            onClick={() => {
              setIsolateGroupId('all');
              setFocusedNodeId(null);
            }}
            className={`px-2 py-0.5 rounded text-[10.5px] transition cursor-pointer ${
              isolateGroupId === 'all'
                ? 'bg-[#FF7A1A] text-[#0B0D10] font-bold'
                : 'text-slate-300 hover:text-white'
            }`}
          >
            All ({groups.length})
          </button>
          {groups.map((g) => (
            <button
              key={g.id}
              onClick={() => {
                setIsolateGroupId((prev) => (prev === g.id ? 'all' : g.id));
                setFocusedNodeId(null);
              }}
              className={`px-2 py-0.5 rounded text-[10.5px] flex items-center gap-1 transition cursor-pointer ${
                isolateGroupId === g.id
                  ? 'bg-[#FF7A1A] text-[#0B0D10] font-bold'
                  : 'text-slate-300 hover:text-white hover:bg-slate-800/80'
              }`}
            >
              <span
                className="w-2 h-2 rounded-full shrink-0"
                style={{ backgroundColor: isolateGroupId === g.id ? '#0B0D10' : g.accent }}
              />
              {g.title}
            </button>
          ))}
        </div>
      </div>

      {/* Bottom Legend */}
      <div className="absolute bottom-3 left-14 z-20 px-3 py-1.5 rounded-lg bg-[#0B0F14]/90 backdrop-blur border border-slate-700/60 text-[10px] font-mono text-slate-300 flex flex-wrap items-center gap-3 pointer-events-none">
        <span className="flex items-center gap-1">
          <span className="w-4 h-0.5 bg-[#22D3EE]" /> OVN / Bridge
        </span>
        <span className="flex items-center gap-1">
          <span className="w-4 h-0.5 bg-[#FF7A1A]" /> VLAN / Leader
        </span>
        <span className="flex items-center gap-1">
          <span className="w-4 h-0.5 border-t-2 border-dashed border-[#34D399]" /> Dual-NIC Bridge
        </span>
        <span className="flex items-center gap-1">
          <span className="w-4 h-0.5 bg-[#FFC45C]" /> Peer Proxy Link
        </span>
        <span className="flex items-center gap-1">
          <span className="w-4 h-0.5 border-t-2 border-dashed border-[#FBBF24]" /> Dqlite Quorum
        </span>
        <span className="text-slate-500">· Scroll to zoom · Click any box to trace · Top-right pills isolate one {boundaryNoun}</span>
      </div>

      <ReactFlow
        nodes={nodes}
        edges={edges}
        nodeTypes={NODE_TYPES}
        edgeTypes={EDGE_TYPES}
        fitView
        fitViewOptions={{ padding: 0.12 }}
        minZoom={0.08}
        maxZoom={1.8}
        proOptions={{ hideAttribution: true }}
        onNodeClick={(_, node) => {
          if (node.id.startsWith('w:')) {
            onSelectWorkload(node.id.slice(2));
            setFocusedNodeId(node.id);
          } else {
            setFocusedNodeId((prev) => (prev === node.id ? null : node.id));
          }
        }}
        onPaneClick={() => setFocusedNodeId(null)}
      >
        <AutoFitOnFilter triggerKey={`${boundaryMode}:${isolateGroupId}:${groups.length}:${edgeDensity}`} />
        <Background color="rgba(148, 184, 204, 0.11)" gap={28} size={1} />
        <Controls />
        <MiniMap
          nodeColor={(n) => {
            if (n.type === 'hostChassis') return '#FF7A1A';
            if (n.type === 'fabricNode') return '#22D3EE';
            if (n.type === 'boundaryFrame') return '#1E293B';
            return '#38BDF8';
          }}
          maskColor="rgba(7, 10, 14, 0.78)"
        />
      </ReactFlow>
    </div>
  );
};

export const InfraGraphCanvas: React.FC<InfraGraphCanvasProps> = (props) => (
  <ReactFlowProvider>
    <InfraGraphInner {...props} />
  </ReactFlowProvider>
);
