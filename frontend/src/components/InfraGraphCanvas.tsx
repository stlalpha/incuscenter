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
}

export interface DiagramWorkload {
  key: string;
  name: string;
  kind: 'vm' | 'container' | 'oci';
  status: string;
  isRunning: boolean;
  member: string;
  stackId: string;
  stackName: string;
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
  title: string;
  subtitle: string;
  accent: string;
  workloads: DiagramWorkload[];
  fabrics: string[];
  members: string[];
  runningCount: number;
  totalRam: number;
  totalCpu: number;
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
  fabrics: DiagramFabric[];
  groups: DiagramGroup[];
  members: DiagramMember[];
  selectedWorkloadKey: string | null;
  onSelectWorkload: (key: string) => void;
}

type EdgeDensity = 'trunks' | 'detailed';

function memberShort(name: string): string {
  if (name === 'inkydinkydoo') return 'inky1';
  if (name === 'inkdinkytoo') return 'inky2';
  if (name === 'inkydinkythree') return 'inky3';
  return name.length > 10 ? name.slice(0, 10) : name;
}

// =========================================================================
// Custom Architecture Diagram Node Components (Lucidchart / Eraser style)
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
        width: 260,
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
        width: 240,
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

const StackFrameNode: React.FC<NodeProps> = ({ data }) => {
  const d = data as {
    title: string;
    subtitle: string;
    accent: string;
    runningCount: number;
    totalCount: number;
    totalRam: number;
    totalCpu: number;
    dimmed?: boolean;
    active?: boolean;
  };
  return (
    <div
      className={`w-full h-full rounded-2xl border-2 border-dashed bg-[#0D1218]/82 transition-opacity ${
        d.dimmed ? 'opacity-22' : 'opacity-100'
      }`}
      style={{
        borderColor: d.active ? '#FFC45C' : `${d.accent}99`,
        boxShadow: d.active ? `0 0 32px ${d.accent}44` : '0 14px 36px rgba(0,0,0,0.55)',
      }}
    >
      <Handle type="target" position={Position.Top} className="!w-3 !h-3 !bg-[#22D3EE] !border-0" />
      <div
        className="px-4 py-3 rounded-t-[14px] flex items-center justify-between gap-3 border-b"
        style={{
          background: `linear-gradient(90deg, ${d.accent}2B 0%, rgba(13,18,24,0.95) 75%)`,
          borderColor: `${d.accent}55`,
        }}
      >
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <span className="w-3 h-3 rounded-sm shrink-0" style={{ backgroundColor: d.accent }} />
            <span className="font-bold text-sm uppercase tracking-wider text-white truncate">{d.title}</span>
            <span className="text-[10.5px] font-mono px-2 py-0.5 rounded bg-[#090D12] text-slate-200 border border-slate-700/70">
              {d.runningCount}/{d.totalCount}
            </span>
          </div>
          <div className="text-[11px] text-slate-400 truncate mt-0.5">{d.subtitle}</div>
        </div>
        <div className="text-right font-mono text-[11px] shrink-0">
          <div className="text-[#22D3EE] font-semibold">{formatBytes(d.totalRam)}</div>
          <div className="text-[#FFA23A]">{d.totalCpu.toFixed(1)}%</div>
        </div>
      </div>
      <Handle type="source" position={Position.Bottom} className="!w-3 !h-3 !bg-[#FF7A1A] !border-0" />
    </div>
  );
};

const WorkloadBoxNode: React.FC<NodeProps> = ({ data }) => {
  const d = data as {
    workload: DiagramWorkload;
    selected?: boolean;
    dimmed?: boolean;
  };
  const w = d.workload;
  return (
    <div
      className={`px-3 py-2.5 rounded-xl border bg-[#141C25] transition-opacity ${
        d.dimmed ? 'opacity-20' : 'opacity-100'
      }`}
      style={{
        width: 224,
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
        <span className="text-[9.5px] font-mono px-1.5 py-0.5 rounded bg-[#0B0F14] text-[#22D3EE] border border-slate-700/60 shrink-0">
          {memberShort(w.member)}
        </span>
      </div>
      <div className="flex items-center justify-between mt-1.5 text-[10px] font-mono">
        <span className="text-slate-400 truncate">{w.primaryIP || (w.isRunning ? w.nics[0]?.fabricId : 'stopped')}</span>
        {w.isRunning && (
          <span className="shrink-0">
            <span className="text-[#FFA23A]">{w.cpuPct.toFixed(1)}%</span>
            <span className="text-slate-600"> · </span>
            <span className="text-[#22D3EE]">{formatBytes(w.memUsed)}</span>
          </span>
        )}
      </div>
      {w.proxies.length > 0 && (
        <div className="flex flex-wrap gap-1 mt-1.5">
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
  stackFrame: StackFrameNode,
  workloadBox: WorkloadBoxNode,
  hostChassis: HostChassisNode,
};

const EDGE_TYPES = {
  bus: BusEdge,
};

// Re-fits viewport cleanly whenever the user filters to a single stack or resets to All
const AutoFitOnFilter: React.FC<{ triggerKey: string }> = ({ triggerKey }) => {
  const { fitView } = useReactFlow();
  useEffect(() => {
    const id = window.setTimeout(() => {
      fitView({ padding: 0.14, duration: 350 });
    }, 40);
    return () => window.clearTimeout(id);
  }, [triggerKey, fitView]);
  return null;
};

const InfraGraphInner: React.FC<InfraGraphCanvasProps> = ({
  fabrics,
  groups,
  members,
  selectedWorkloadKey,
  onSelectWorkload,
}) => {
  const [edgeDensity, setEdgeDensity] = useState<EdgeDensity>('trunks');
  const [showEdgeLabels, setShowEdgeLabels] = useState(true);
  const [isolateStackId, setIsolateStackId] = useState<string>('all');
  const [focusedNodeId, setFocusedNodeId] = useState<string | null>(null);

  const { nodes, edges } = useMemo(() => {
    const outNodes: Node[] = [];
    const outEdges: Edge[] = [];

    // Filter down cleanly when isolating a single project/stack
    const visibleGroups =
      isolateStackId === 'all' ? groups : groups.filter((g) => g.id === isolateStackId);

    const visibleFabricSet = new Set<string>();
    const visibleMemberSet = new Set<string>();
    for (const g of visibleGroups) {
      for (const f of g.fabrics) visibleFabricSet.add(f);
      for (const m of g.members) visibleMemberSet.add(m);
    }

    const activeFabrics =
      isolateStackId === 'all' ? fabrics : fabrics.filter((f) => visibleFabricSet.has(f.id));
    const activeMembers =
      isolateStackId === 'all' ? members : members.filter((m) => visibleMemberSet.has(m.name));

    // Index all visible workloads by IPv4 for auto-detected inter-service proxy peer links
    const ipToWorkload = new Map<string, DiagramWorkload>();
    const allWorkloads: DiagramWorkload[] = [];
    for (const g of visibleGroups) {
      for (const w of g.workloads) {
        allWorkloads.push(w);
        for (const ip of w.allIPs) ipToWorkload.set(ip, w);
      }
    }

    // ---- Generous Architecture Spacing (zero boxes crossing routing highways!) ----
    const CARD_W = 224;
    const CARD_H = 86;
    const PAD_X = 24;
    const PAD_TOP = 76;
    const PAD_BOT = 24;
    const GAP_X = 20;
    const GAP_Y = 18;
    const GROUP_GAP_X = 120;

    // Order Stack Groups by their primary physical host cluster affinity so lines drop straight down!
    // Put inkydinkythree stacks (Phoenix, Control) on the LEFT, inkdinkytoo (OVN Edge, Workstation, Backups) CENTER,
    // inkydinkydoo (Horizon, AS/400, Mainframe) on the RIGHT!
    const hostAffinityScore = (g: DiagramGroup): number => {
      if (g.members.length === 0) return 1;
      let sum = 0;
      for (const w of g.workloads) {
        if (w.member === 'inkydinkythree') sum += 0;
        else if (w.member === 'inkdinkytoo') sum += 1;
        else sum += 2;
      }
      return sum / Math.max(1, g.workloads.length);
    };

    const orderedGroups = [...visibleGroups].sort((a, b) => {
      const diff = hostAffinityScore(a) - hostAffinityScore(b);
      if (Math.abs(diff) > 0.15) return diff;
      return b.workloads.length - a.workloads.length;
    });

    // Compute exact dimensions for each Stack Frame (SINGLE clean horizontal swimlane row -> zero cross-box wires!)
    const boxLayouts = orderedGroups.map((g) => {
      const cols = g.workloads.length <= 3 ? 1 : g.workloads.length <= 10 ? 2 : 3;
      const rows = Math.max(1, Math.ceil(g.workloads.length / cols));
      const w = PAD_X * 2 + cols * CARD_W + (cols - 1) * GAP_X;
      const h = PAD_TOP + PAD_BOT + rows * CARD_H + (rows - 1) * GAP_Y;
      return { group: g, cols, rows, w, h, x: 0, y: 0, cx: 0 };
    });

    const totalGroupsW =
      boxLayouts.reduce((s, b) => s + b.w, 0) + Math.max(0, boxLayouts.length - 1) * GROUP_GAP_X;
    const fabGap = 100;
    const totalFabsW = activeFabrics.length * 240 + Math.max(0, activeFabrics.length - 1) * fabGap;
    const hostGap = 280;
    const totalHostsW = activeMembers.length * 340 + Math.max(0, activeMembers.length - 1) * hostGap;

    const canvasW = Math.max(totalGroupsW, totalFabsW, totalHostsW, 1400);

    // Position Tier 2 (Stack Frames) first so Tier 1 (Fabrics) and Tier 3 (Hosts) can barycenter-align directly above/below!
    const TIER2_Y = 500;
    let curX = (canvasW - totalGroupsW) / 2;
    let maxGroupH = 0;
    const groupCenterById = new Map<string, number>();
    for (const b of boxLayouts) {
      b.x = curX;
      b.y = TIER2_Y;
      b.cx = curX + b.w / 2;
      groupCenterById.set(b.group.id, b.cx);
      curX += b.w + GROUP_GAP_X;
      if (b.h > maxGroupH) maxGroupH = b.h;
    }

    // Barycenter-order Tier 1 (Fabrics) to align directly above the Stack Groups they serve!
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

    // Barycenter-order Tier 3 (Physical Hosts) to align directly below the Stack Groups running on them!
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

    // ---- Tier 0: Ingress / Uplinks (y = 0) ----
    const ingressDefs = [
      { id: 'ing:lan', label: 'LAN / Trunk Uplink', sub: '192.168.6.0/24 · VLAN 20/30', accent: '#FF7A1A' },
      { id: 'ing:ovn', label: 'OVN UPLINK (VLAN 20)', sub: 'HA Virtual Router & LB', accent: '#22D3EE' },
      { id: 'ing:ts', label: 'Tailscale Mesh', sub: '100.x.y.z · Remote Ingress', accent: '#38BDF8' },
    ];
    const ingGap = 220;
    const ingTotalW = ingressDefs.length * 260 + (ingressDefs.length - 1) * ingGap;
    const ingStartX = (canvasW - ingTotalW) / 2;
    ingressDefs.forEach((ing, i) => {
      outNodes.push({
        id: ing.id,
        type: 'ingressNode',
        position: { x: ingStartX + i * (260 + ingGap), y: 0 },
        data: { label: ing.label, sub: ing.sub, accent: ing.accent },
      });
    });

    // ---- Tier 1: Network Switches / Bridges / VLANs (y = 220) ----
    const TIER1_Y = 220;
    const fabStartX = (canvasW - totalFabsW) / 2;
    orderedFabrics.forEach((f, i) => {
      const fid = `fab:${f.id}`;
      outNodes.push({
        id: fid,
        type: 'fabricNode',
        position: { x: fabStartX + i * (240 + fabGap), y: TIER1_Y },
        data: {
          label: f.label,
          kind: f.kind,
          cidr: f.cidr,
          count: f.workloadKeys.length,
          accent: f.accent,
        },
      });

      const laneDelta = ((i % 5) - 2) * 18;
      if (f.kind === 'ovn') {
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

    // ---- Tier 2: Nested Project / Stack Frames + Child Workload Nodes (y = 500) ----
    for (const b of boxLayouts) {
      const grpNodeId = `grp:${b.group.id}`;
      outNodes.push({
        id: grpNodeId,
        type: 'stackFrame',
        position: { x: b.x, y: b.y },
        style: { width: b.w, height: b.h },
        data: {
          title: b.group.title,
          subtitle: b.group.subtitle,
          accent: b.group.accent,
          runningCount: b.group.runningCount,
          totalCount: b.group.workloads.length,
          totalRam: b.group.totalRam,
          totalCpu: b.group.totalCpu,
        },
      });

      b.group.workloads.forEach((w, idx) => {
        const col = idx % b.cols;
        const row = Math.floor(idx / b.cols);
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
            selected: selectedWorkloadKey === w.key,
          },
        });
      });
    }

    // ---- Tier 3: Physical Cluster Members + Horizontal Dqlite Raft Quorum Bus ----
    const TIER3_Y = TIER2_Y + maxGroupH + 250;
    const hostStartX = (canvasW - totalHostsW) / 2;
    orderedMembers.forEach((m, i) => {
      outNodes.push({
        id: `host:${m.name}`,
        type: 'hostChassis',
        position: { x: hostStartX + i * (340 + hostGap), y: TIER3_Y },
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

    // ---- Relationship Edges with Staggered Orthogonal Bus Lanes ----
    const fabricById = new Map(orderedFabrics.map((f) => [f.id, f]));

    if (edgeDensity === 'trunks') {
      let topLane = 0;
      let botLane = 0;
      for (const b of boxLayouts) {
        const grpNodeId = `grp:${b.group.id}`;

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
            type: 'bus',
            data: { laneDelta, borderRadius: 18 },
            label: showEdgeLabels ? (countInGroup > 1 ? `${fid} (${countInGroup})` : fid) : undefined,
            style: { stroke: color, strokeWidth: countInGroup >= 4 ? 2.4 : 1.75, opacity: 0.85 },
            labelStyle: { fill: color },
            markerEnd: { type: MarkerType.ArrowClosed, color },
          });
        }

        for (const mName of b.group.members) {
          const countOnHost = b.group.workloads.filter((w) => w.member === mName).length;
          const isLeader = orderedMembers.find((m) => m.name === mName)?.isLeader;
          const color = isLeader ? '#FF7A1A' : '#22D3EE';
          const laneDelta = ((botLane % 7) - 3) * 24;
          botLane++;
          outEdges.push({
            id: `e:place:${grpNodeId}->host:${mName}`,
            source: grpNodeId,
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
    } else {
      let lane = 0;
      for (const w of allWorkloads) {
        const wid = `w:${w.key}`;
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

    // Auto-detected Inter-Service Proxy Peer Links & Tailscale Connections
    for (const w of allWorkloads) {
      const srcId = `w:${w.key}`;
      const hasTs =
        w.allIPs.some((ip) => ip.startsWith('100.')) || w.proxies.some((p) => p.listen.includes('100.'));
      if (hasTs) {
        outEdges.push({
          id: `e:ts:${srcId}`,
          source: 'ing:ts',
          target: srcId,
          targetHandle: 't',
          type: 'bus',
          data: { laneDelta: -60, borderRadius: 18 },
          animated: true,
          label: showEdgeLabels ? 'Tailscale' : undefined,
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
        connectedNodes.add(`host:${w.member}`);
        for (const nic of w.nics) connectedNodes.add(`fab:${nic.fabricId}`);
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
          for (const nic of w.nics) connectedNodes.add(`fab:${nic.fabricId}`);
        }
      }
    } else if (activeId.startsWith('fab:')) {
      const fid = activeId.slice(4);
      for (const w of allWorkloads) {
        if (w.nics.some((n) => n.fabricId === fid)) {
          connectedNodes.add(`w:${w.key}`);
          const parentGrp = outNodes.find((n) => n.id === `w:${w.key}`)?.parentId;
          if (parentGrp) connectedNodes.add(parentGrp);
          connectedNodes.add(`host:${w.member}`);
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
  }, [fabrics, groups, members, edgeDensity, showEdgeLabels, isolateStackId, focusedNodeId, selectedWorkloadKey]);

  return (
    <div className="relative h-[calc(100vh-14.25rem)] min-h-[640px] rounded-xl overflow-hidden border border-slate-700/60 bg-[#070A0E]">
      {/* Canvas Floating Controls + Stack Isolation Pills */}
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

        {/* 1-Click Isolate Project / Stack Pills */}
        <div className="flex flex-wrap items-center gap-1 bg-[#0E1216]/92 backdrop-blur border border-slate-700/70 rounded-lg p-1 shadow-lg pointer-events-auto">
          <button
            onClick={() => {
              setIsolateStackId('all');
              setFocusedNodeId(null);
            }}
            className={`px-2 py-0.5 rounded text-[10.5px] transition cursor-pointer ${
              isolateStackId === 'all'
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
                setIsolateStackId((prev) => (prev === g.id ? 'all' : g.id));
                setFocusedNodeId(null);
              }}
              className={`px-2 py-0.5 rounded text-[10.5px] flex items-center gap-1 transition cursor-pointer ${
                isolateStackId === g.id
                  ? 'bg-[#FF7A1A] text-[#0B0D10] font-bold'
                  : 'text-slate-300 hover:text-white hover:bg-slate-800/80'
              }`}
            >
              <span
                className="w-2 h-2 rounded-full shrink-0"
                style={{ backgroundColor: isolateStackId === g.id ? '#0B0D10' : g.accent }}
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
          <span className="w-4 h-0.5 bg-[#FF7A1A]" /> VLAN 20 / Leader
        </span>
        <span className="flex items-center gap-1">
          <span className="w-4 h-0.5 bg-[#FFC45C]" /> Peer Proxy Link
        </span>
        <span className="flex items-center gap-1">
          <span className="w-4 h-0.5 border-t-2 border-dashed border-[#FBBF24]" /> Dqlite Quorum
        </span>
        <span className="text-slate-500">· Scroll to zoom · Click any box to trace · Top-right pills isolate one stack</span>
      </div>

      <ReactFlow
        nodes={nodes}
        edges={edges}
        nodeTypes={NODE_TYPES}
        edgeTypes={EDGE_TYPES}
        fitView
        fitViewOptions={{ padding: 0.14 }}
        minZoom={0.1}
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
        <AutoFitOnFilter triggerKey={`${isolateStackId}:${groups.length}:${edgeDensity}`} />
        <Background color="rgba(148, 184, 204, 0.11)" gap={28} size={1} />
        <Controls />
        <MiniMap
          nodeColor={(n) => {
            if (n.type === 'hostChassis') return '#FF7A1A';
            if (n.type === 'fabricNode') return '#22D3EE';
            if (n.type === 'stackFrame') return '#1E293B';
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
