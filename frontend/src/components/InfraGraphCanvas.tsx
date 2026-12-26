import React, { useMemo, useState } from 'react';
import {
  ReactFlow,
  Background,
  Controls,
  MiniMap,
  Handle,
  Position,
  MarkerType,
  type Node,
  type Edge,
  type NodeProps,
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
      className={`px-3.5 py-2 rounded-xl border bg-[#0E1319] shadow-lg transition-opacity ${
        d.dimmed ? 'opacity-20' : 'opacity-100'
      }`}
      style={{
        borderColor: d.active ? '#FFC45C' : d.accent,
        boxShadow: d.active ? `0 0 18px ${d.accent}55` : `0 4px 16px rgba(0,0,0,0.5)`,
        width: 220,
      }}
    >
      <div className="flex items-center gap-2">
        <Globe className="w-4 h-4 shrink-0" style={{ color: d.accent }} />
        <div className="min-w-0">
          <div className="text-xs font-bold text-white truncate">{d.label}</div>
          <div className="text-[10px] font-mono text-slate-400 truncate">{d.sub}</div>
        </div>
      </div>
      <Handle type="source" position={Position.Bottom} className="!w-2 !h-2 !bg-[#22D3EE] !border-0" />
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
      className={`px-3 py-2 rounded-lg border-2 bg-[#11171E] transition-opacity ${
        d.dimmed ? 'opacity-20' : 'opacity-100'
      }`}
      style={{
        borderColor: d.active ? '#FFC45C' : d.accent,
        boxShadow: d.active ? `0 0 18px ${d.accent}55` : '0 4px 14px rgba(0,0,0,0.45)',
        width: 210,
      }}
    >
      <Handle type="target" position={Position.Top} className="!w-2 !h-2 !bg-slate-400 !border-0" />
      <div className="flex items-center justify-between gap-1.5">
        <span className="flex items-center gap-1.5 font-mono text-[11px] font-bold text-white truncate">
          <NetworkIcon className="w-3.5 h-3.5 shrink-0" style={{ color: d.accent }} />
          {d.label}
        </span>
        <span className="text-[9px] font-mono uppercase px-1.5 py-0.5 rounded bg-[#080B0F] text-slate-300 border border-slate-700/70">
          {d.kind}
        </span>
      </div>
      <div className="flex items-center justify-between mt-1 text-[10px] font-mono text-slate-400">
        <span className="truncate">{d.cidr || 'L2 segment'}</span>
        <span style={{ color: d.accent }} className="font-semibold shrink-0">
          {d.count} ports
        </span>
      </div>
      <Handle type="source" position={Position.Bottom} className="!w-2 !h-2 !bg-[#22D3EE] !border-0" />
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
      className={`w-full h-full rounded-2xl border-2 border-dashed bg-[#0D1218]/78 transition-opacity ${
        d.dimmed ? 'opacity-25' : 'opacity-100'
      }`}
      style={{
        borderColor: d.active ? '#FFC45C' : `${d.accent}88`,
        boxShadow: d.active ? `0 0 26px ${d.accent}35` : '0 10px 30px rgba(0,0,0,0.45)',
      }}
    >
      <Handle type="target" position={Position.Top} className="!w-2.5 !h-2.5 !bg-[#22D3EE] !border-0" />
      <div
        className="px-3.5 py-2 rounded-t-[14px] flex items-center justify-between gap-2 border-b"
        style={{
          background: `linear-gradient(90deg, ${d.accent}26 0%, rgba(13,18,24,0.92) 70%)`,
          borderColor: `${d.accent}44`,
        }}
      >
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <span className="w-2.5 h-2.5 rounded-sm shrink-0" style={{ backgroundColor: d.accent }} />
            <span className="font-bold text-xs uppercase tracking-wider text-white truncate">{d.title}</span>
            <span className="text-[10px] font-mono px-1.5 py-0.25 rounded bg-[#090D12] text-slate-200 border border-slate-700/70">
              {d.runningCount}/{d.totalCount}
            </span>
          </div>
          <div className="text-[10px] text-slate-400 truncate mt-0.5">{d.subtitle}</div>
        </div>
        <div className="text-right font-mono text-[10px] shrink-0">
          <div className="text-[#22D3EE] font-semibold">{formatBytes(d.totalRam)}</div>
          <div className="text-[#FFA23A]">{d.totalCpu.toFixed(1)}%</div>
        </div>
      </div>
      <Handle type="source" position={Position.Bottom} className="!w-2.5 !h-2.5 !bg-[#FF7A1A] !border-0" />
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
      className={`px-2.5 py-2 rounded-lg border bg-[#141B23] transition-opacity ${
        d.dimmed ? 'opacity-20' : 'opacity-100'
      }`}
      style={{
        width: 204,
        borderColor: d.selected ? '#FFC45C' : w.isRunning ? 'rgba(148,184,204,0.28)' : 'rgba(71,85,105,0.45)',
        boxShadow: d.selected ? '0 0 14px rgba(255,196,92,0.45)' : '0 2px 6px rgba(0,0,0,0.4)',
      }}
    >
      <Handle type="target" position={Position.Top} id="t" className="!w-1.5 !h-1.5 !bg-[#22D3EE] !border-0" />
      <Handle type="target" position={Position.Left} id="l" className="!w-1.5 !h-1.5 !bg-[#FFA23A] !border-0" />
      <div className="flex items-center justify-between gap-1">
        <span className="flex items-center gap-1.5 min-w-0">
          <span
            className={`w-2 h-2 rounded-full shrink-0 ${
              w.isRunning ? 'bg-[#22D3EE] shadow-[0_0_5px_#22D3EE]' : 'bg-slate-600'
            }`}
          />
          {w.kind === 'vm' ? (
            <Monitor className="w-3 h-3 text-[#FF7A1A] shrink-0" />
          ) : w.kind === 'oci' ? (
            <Box className="w-3 h-3 text-[#22D3EE] shrink-0" />
          ) : (
            <Layers className="w-3 h-3 text-slate-400 shrink-0" />
          )}
          <span className="font-semibold text-[11px] text-white truncate">{w.name}</span>
        </span>
        <span className="text-[9px] font-mono px-1 rounded bg-[#0B0F14] text-[#22D3EE] border border-slate-700/60 shrink-0">
          {memberShort(w.member)}
        </span>
      </div>
      <div className="flex items-center justify-between mt-1 text-[9.5px] font-mono">
        <span className="text-slate-400 truncate">{w.primaryIP || (w.isRunning ? w.nics[0]?.fabricId : 'stopped')}</span>
        {w.isRunning && (
          <span className="shrink-0">
            <span className="text-[#FFA23A]">{w.cpuPct.toFixed(1)}%</span>
            <span className="text-slate-600">·</span>
            <span className="text-[#22D3EE]">{formatBytes(w.memUsed)}</span>
          </span>
        )}
      </div>
      {w.proxies.length > 0 && (
        <div className="flex flex-wrap gap-1 mt-1">
          {w.proxies.slice(0, 2).map((p) => (
            <span
              key={p.name}
              className="text-[8.5px] font-mono px-1 rounded bg-[#FF7A1A]/15 text-[#FFA23A] border border-[#FF7A1A]/35 flex items-center gap-0.5"
            >
              <Shield className="w-2.5 h-2.5" />
              {p.shortLabel}
            </span>
          ))}
          {w.proxies.length > 2 && <span className="text-[8.5px] font-mono text-slate-400">+{w.proxies.length - 2}</span>}
        </div>
      )}
      <Handle type="source" position={Position.Right} id="r" className="!w-1.5 !h-1.5 !bg-[#FFA23A] !border-0" />
      <Handle type="source" position={Position.Bottom} id="b" className="!w-1.5 !h-1.5 !bg-[#FF7A1A] !border-0" />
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
      className={`p-3 rounded-xl border-2 bg-[#11171E] transition-opacity ${
        d.dimmed ? 'opacity-20' : 'opacity-100'
      }`}
      style={{
        width: 280,
        borderColor: d.active ? '#FFC45C' : accent,
        boxShadow: d.active ? `0 0 22px ${accent}55` : '0 8px 22px rgba(0,0,0,0.55)',
      }}
    >
      <Handle type="target" position={Position.Top} id="t" className="!w-2.5 !h-2.5 !bg-[#FF7A1A] !border-0" />
      <Handle type="target" position={Position.Left} id="l" className="!w-2 !h-2 !bg-amber-400 !border-0" />
      <div className="flex items-center justify-between gap-2">
        <span className="flex items-center gap-1.5 font-bold text-xs text-white">
          <Server className="w-4 h-4" style={{ color: accent }} />
          {m.name}
        </span>
        {m.isLeader ? (
          <span className="text-[9px] font-mono px-1.5 py-0.5 rounded bg-[#FF7A1A]/15 text-[#FFA23A] border border-[#FF7A1A]/40">
            ★ DQLITE LEADER
          </span>
        ) : (
          <span className="text-[9px] font-mono px-1.5 py-0.5 rounded bg-[#22D3EE]/12 text-[#22D3EE] border border-[#22D3EE]/30">
            MEMBER
          </span>
        )}
      </div>
      <div className="flex items-center justify-between text-[10px] font-mono text-slate-400 mt-1">
        <span>{m.url.replace(/^https?:\/\//, '')}</span>
        <span>
          {m.cpuTotal}c · <strong className="text-[#22D3EE]">{m.runningCount}/{m.workloadCount}</strong>
        </span>
      </div>
      <div className="mt-2 space-y-1.5 text-[9.5px] font-mono">
        <div>
          <div className="flex justify-between text-slate-300">
            <span>RAM</span>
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
            <span>ZFS Pool</span>
            <span>
              {formatBytes(m.storageUsed)} / {formatBytes(m.storageTotal)}
            </span>
          </div>
          <div className="h-1.5 rounded-full bg-slate-800 overflow-hidden mt-0.5">
            <div className="h-full bg-[#FF7A1A]" style={{ width: `${zfsPct}%` }} />
          </div>
        </div>
      </div>
      <Handle type="source" position={Position.Right} id="r" className="!w-2 !h-2 !bg-amber-400 !border-0" />
    </div>
  );
};

const NODE_TYPES = {
  ingressNode: IngressNode,
  fabricNode: FabricNode,
  stackFrame: StackFrameNode,
  workloadBox: WorkloadBoxNode,
  hostChassis: HostChassisNode,
};

export const InfraGraphCanvas: React.FC<InfraGraphCanvasProps> = ({
  fabrics,
  groups,
  members,
  selectedWorkloadKey,
  onSelectWorkload,
}) => {
  const [edgeDensity, setEdgeDensity] = useState<EdgeDensity>('trunks');
  const [focusedNodeId, setFocusedNodeId] = useState<string | null>(null);

  const { nodes, edges } = useMemo(() => {
    const outNodes: Node[] = [];
    const outEdges: Edge[] = [];

    // Index all workloads by IPv4 so we can auto-detect inter-container proxy peer connections!
    const ipToWorkload = new Map<string, DiagramWorkload>();
    const allWorkloads: DiagramWorkload[] = [];
    for (const g of groups) {
      for (const w of g.workloads) {
        allWorkloads.push(w);
        for (const ip of w.allIPs) ipToWorkload.set(ip, w);
      }
    }

    // ---- Layout Math (zero overlap, centered tiers) ----
    // Calculate Stack Group Frame dimensions first
    const CARD_W = 204;
    const CARD_H = 74;
    const PAD_X = 16;
    const PAD_TOP = 64;
    const PAD_BOT = 16;
    const GAP_X = 12;
    const GAP_Y = 10;
    const GROUP_GAP_X = 36;
    const GROUP_GAP_Y = 44;

    interface GroupBoxLayout {
      group: DiagramGroup;
      cols: number;
      rows: number;
      w: number;
      h: number;
      x: number;
      y: number;
    }

    // Arrange groups into 2 clean horizontal bands if > 4 groups, so aspect ratio stays widescreen & readable!
    const boxDims = groups.map((g) => {
      const cols = g.workloads.length <= 2 ? 1 : g.workloads.length <= 8 ? 2 : 3;
      const rows = Math.max(1, Math.ceil(g.workloads.length / cols));
      const w = PAD_X * 2 + cols * CARD_W + (cols - 1) * GAP_X;
      const h = PAD_TOP + PAD_BOT + rows * CARD_H + (rows - 1) * GAP_Y;
      return { group: g, cols, rows, w, h, x: 0, y: 0 };
    });

    const splitIdx = boxDims.length > 4 ? Math.ceil(boxDims.length / 2) : boxDims.length;
    const row1 = boxDims.slice(0, splitIdx);
    const row2 = boxDims.slice(splitIdx);

    const rowWidth = (arr: GroupBoxLayout[]) =>
      arr.reduce((sum, b) => sum + b.w, 0) + Math.max(0, arr.length - 1) * GROUP_GAP_X;

    const r1W = rowWidth(row1);
    const r2W = rowWidth(row2);
    const maxCanvasW = Math.max(r1W, r2W, fabrics.length * 234, members.length * 340, 1200);

    // Tier 0: External / LAN / Tailscale Ingress (y = 0)
    const ingressDefs = [
      { id: 'ing:lan', label: 'LAN / Trunk Uplink', sub: '192.168.6.0/24 · VLAN 20/30', accent: '#FF7A1A' },
      { id: 'ing:ovn', label: 'OVN UPLINK (VLAN 20)', sub: 'HA Virtual Router & LB', accent: '#22D3EE' },
      { id: 'ing:ts', label: 'Tailscale Mesh', sub: '100.x.y.z · Remote Ingress', accent: '#38BDF8' },
    ];
    const ingTotalW = ingressDefs.length * 220 + (ingressDefs.length - 1) * 80;
    const ingStartX = (maxCanvasW - ingTotalW) / 2;
    ingressDefs.forEach((ing, i) => {
      outNodes.push({
        id: ing.id,
        type: 'ingressNode',
        position: { x: ingStartX + i * 300, y: 0 },
        data: { label: ing.label, sub: ing.sub, accent: ing.accent },
      });
    });

    // Tier 1: Network Switches / Bridges / VLANs (y = 140)
    const fabGap = 28;
    const fabTotalW = fabrics.length * 210 + Math.max(0, fabrics.length - 1) * fabGap;
    const fabStartX = (maxCanvasW - fabTotalW) / 2;
    fabrics.forEach((f, i) => {
      const fid = `fab:${f.id}`;
      outNodes.push({
        id: fid,
        type: 'fabricNode',
        position: { x: fabStartX + i * (210 + fabGap), y: 145 },
        data: {
          label: f.label,
          kind: f.kind,
          cidr: f.cidr,
          count: f.workloadKeys.length,
          accent: f.accent,
        },
      });

      // Connect Ingress -> Fabrics cleanly
      if (f.kind === 'ovn') {
        outEdges.push({
          id: `e:ing-ovn:${fid}`,
          source: 'ing:ovn',
          target: fid,
          type: 'smoothstep',
          animated: true,
          label: 'OVN Uplink',
          style: { stroke: '#22D3EE', strokeWidth: 2 },
          labelStyle: { fill: '#22D3EE', fontSize: 10, fontFamily: 'IBM Plex Mono, monospace' },
          labelBgStyle: { fill: '#0B0F14', fillOpacity: 0.9 },
          markerEnd: { type: MarkerType.ArrowClosed, color: '#22D3EE' },
        });
      } else if (f.kind === 'vlan' || f.kind === 'physical' || f.id === 'incusbr0') {
        outEdges.push({
          id: `e:ing-lan:${fid}`,
          source: 'ing:lan',
          target: fid,
          type: 'smoothstep',
          style: { stroke: f.accent, strokeWidth: 1.75, opacity: 0.75 },
          markerEnd: { type: MarkerType.ArrowClosed, color: f.accent },
        });
      }
    });

    // Tier 2: Nested Project / Workload Stack Frames (y = 310)
    const TIER2_Y = 315;
    let curX = (maxCanvasW - r1W) / 2;
    let r1MaxH = 0;
    for (const b of row1) {
      b.x = curX;
      b.y = TIER2_Y;
      curX += b.w + GROUP_GAP_X;
      if (b.h > r1MaxH) r1MaxH = b.h;
    }

    const r2Y = TIER2_Y + r1MaxH + GROUP_GAP_Y;
    let r2MaxH = 0;
    curX = (maxCanvasW - r2W) / 2;
    for (const b of row2) {
      b.x = curX;
      b.y = r2Y;
      curX += b.w + GROUP_GAP_X;
      if (b.h > r2MaxH) r2MaxH = b.h;
    }

    const tier2Bottom = row2.length > 0 ? r2Y + r2MaxH : TIER2_Y + r1MaxH;

    // Emit Group Frame Nodes FIRST, then Child Workload Nodes inside each frame
    for (const b of boxDims) {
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

    // Tier 3: Physical Cluster Members + Horizontal Dqlite Raft Quorum Bus
    const TIER3_Y = tier2Bottom + 105;
    const hostGap = 84;
    const hostTotalW = members.length * 280 + Math.max(0, members.length - 1) * hostGap;
    const hostStartX = (maxCanvasW - hostTotalW) / 2;
    members.forEach((m, i) => {
      outNodes.push({
        id: `host:${m.name}`,
        type: 'hostChassis',
        position: { x: hostStartX + i * (280 + hostGap), y: TIER3_Y },
        data: { member: m },
      });
      if (i > 0) {
        outEdges.push({
          id: `e:dqlite:${members[i - 1].name}:${m.name}`,
          source: `host:${members[i - 1].name}`,
          sourceHandle: 'r',
          target: `host:${m.name}`,
          targetHandle: 'l',
          type: 'straight',
          animated: true,
          label: 'Dqlite 7.8 Raft Quorum',
          style: { stroke: '#FBBF24', strokeWidth: 2, strokeDasharray: '5 4' },
          labelStyle: { fill: '#FBBF24', fontSize: 9.5, fontFamily: 'IBM Plex Mono, monospace' },
          labelBgStyle: { fill: '#0B0F14', fillOpacity: 0.92 },
        });
      }
    });

    // ---- Build Relationship Edges ----
    const fabricById = new Map(fabrics.map((f) => [f.id, f]));

    if (edgeDensity === 'trunks') {
      // Clean Architecture Trunks: Fabric -> Stack Group, Stack Group -> Physical Host
      for (const b of boxDims) {
        const grpNodeId = `grp:${b.group.id}`;
        // Fabric -> Group edges
        for (const fid of b.group.fabrics) {
          const fab = fabricById.get(fid);
          const countInGroup = b.group.workloads.filter((w) => w.nics.some((n) => n.fabricId === fid)).length;
          const color = fab?.accent || '#38BDF8';
          outEdges.push({
            id: `e:fab:${fid}->${grpNodeId}`,
            source: `fab:${fid}`,
            target: grpNodeId,
            type: 'smoothstep',
            label: countInGroup > 1 ? `${fid} (${countInGroup})` : fid,
            style: { stroke: color, strokeWidth: countInGroup >= 4 ? 2.2 : 1.6, opacity: 0.8 },
            labelStyle: { fill: color, fontSize: 9.5, fontFamily: 'IBM Plex Mono, monospace' },
            labelBgStyle: { fill: '#0B0F14', fillOpacity: 0.88 },
            markerEnd: { type: MarkerType.ArrowClosed, color },
          });
        }

        // Group -> Physical Host placement edges
        for (const mName of b.group.members) {
          const countOnHost = b.group.workloads.filter((w) => w.member === mName).length;
          const isLeader = members.find((m) => m.name === mName)?.isLeader;
          const color = isLeader ? '#FF7A1A' : '#22D3EE';
          outEdges.push({
            id: `e:place:${grpNodeId}->host:${mName}`,
            source: grpNodeId,
            target: `host:${mName}`,
            targetHandle: 't',
            type: 'smoothstep',
            label: `${countOnHost} ${countOnHost === 1 ? 'guest' : 'guests'}`,
            style: { stroke: color, strokeWidth: 1.8, strokeDasharray: '4 3', opacity: 0.78 },
            labelStyle: { fill: '#CBD8E0', fontSize: 9.5, fontFamily: 'IBM Plex Mono, monospace' },
            labelBgStyle: { fill: '#0B0F14', fillOpacity: 0.88 },
            markerEnd: { type: MarkerType.ArrowClosed, color },
          });
        }
      }
    } else {
      // Detailed Mode: Per-workload NIC -> Fabric and Workload -> Host wires
      for (const w of allWorkloads) {
        const wid = `w:${w.key}`;
        for (const nic of w.nics) {
          const fab = fabricById.get(nic.fabricId);
          const color = fab?.accent || '#38BDF8';
          outEdges.push({
            id: `e:nic:${nic.fabricId}->${wid}:${nic.iface}`,
            source: `fab:${nic.fabricId}`,
            target: wid,
            targetHandle: 't',
            type: 'smoothstep',
            style: { stroke: color, strokeWidth: 1.25, opacity: w.isRunning ? 0.65 : 0.2 },
            markerEnd: { type: MarkerType.ArrowClosed, color },
          });
        }
        outEdges.push({
          id: `e:host:${wid}->${w.member}`,
          source: wid,
          sourceHandle: 'b',
          target: `host:${w.member}`,
          targetHandle: 't',
          type: 'smoothstep',
          style: { stroke: '#64748B', strokeWidth: 1, strokeDasharray: '3 3', opacity: w.isRunning ? 0.5 : 0.18 },
        });
      }
    }

    // Auto-detected Inter-Service Proxy Peer Links & Tailscale Connections (ALWAYS shown — high architectural value!)
    for (const w of allWorkloads) {
      const srcId = `w:${w.key}`;
      // Tailscale mesh links (instances with 100.x.y.z IP or proxy on 100.x.y.z)
      const hasTs =
        w.allIPs.some((ip) => ip.startsWith('100.')) || w.proxies.some((p) => p.listen.includes('100.'));
      if (hasTs) {
        outEdges.push({
          id: `e:ts:${srcId}`,
          source: 'ing:ts',
          target: srcId,
          targetHandle: 't',
          type: 'smoothstep',
          animated: true,
          label: 'Tailscale',
          style: { stroke: '#38BDF8', strokeWidth: 1.6, strokeDasharray: '4 2' },
          labelStyle: { fill: '#38BDF8', fontSize: 9, fontFamily: 'IBM Plex Mono, monospace' },
          labelBgStyle: { fill: '#0B0F14', fillOpacity: 0.9 },
          markerEnd: { type: MarkerType.ArrowClosed, color: '#38BDF8' },
        });
      }

      // Auto-detected proxy connect -> peer instance IP links (e.g., horizon-sna-router -> horizon-sna-hub)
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
            style: { stroke: '#FFC45C', strokeWidth: 2.2 },
            labelStyle: { fill: '#FFC45C', fontSize: 9.5, fontFamily: 'IBM Plex Mono, monospace', fontWeight: 700 },
            labelBgStyle: { fill: '#0B0F14', fillOpacity: 0.94 },
            markerEnd: { type: MarkerType.ArrowClosed, color: '#FFC45C' },
            zIndex: 20,
          });
        }
      }
    }

    // ---- Focus / Dependency Path Highlighting ----
    const activeId = focusedNodeId || (selectedWorkloadKey ? `w:${selectedWorkloadKey}` : null);
    if (!activeId) {
      return { nodes: outNodes, edges: outEdges };
    }

    // Collect connected node IDs & edge IDs (including parent group of a focused workload, or children of a focused group)
    const connectedNodes = new Set<string>([activeId]);
    const connectedEdges = new Set<string>();

    // If activeId is a workload, include its parent group, its attached fabrics, and its host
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

    // Expand one hop along actual edges from activeId / connectedNodes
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
          opacity: isHit ? 1 : 0.08,
          strokeWidth: isHit ? Math.max(2.2, Number(e.style?.strokeWidth || 1.5)) : 1,
        },
        labelStyle: {
          ...e.labelStyle,
          opacity: isHit ? 1 : 0.1,
        },
      };
    });

    return { nodes: styledNodes, edges: styledEdges };
  }, [fabrics, groups, members, edgeDensity, focusedNodeId, selectedWorkloadKey]);

  return (
    <div className="relative h-[calc(100vh-14.5rem)] min-h-[600px] rounded-xl overflow-hidden border border-slate-700/60 bg-[#070A0E]">
      {/* Canvas Floating Controls */}
      <div className="absolute top-3 left-3 z-20 flex flex-wrap items-center gap-2 text-[11px] font-mono">
        <div className="flex items-center bg-[#0E1216]/90 backdrop-blur border border-slate-700/70 rounded-lg p-0.5 shadow-lg">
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

        {focusedNodeId && (
          <button
            onClick={() => setFocusedNodeId(null)}
            className="px-2.5 py-1 rounded-lg bg-[#FF7A1A]/20 border border-[#FF7A1A]/50 text-[#FFA23A] hover:bg-[#FF7A1A]/30 cursor-pointer"
          >
            Clear Focus ({focusedNodeId.replace(/^(fab:|grp:|host:|w:|ing:)/, '')}) ×
          </button>
        )}
      </div>

      {/* Bottom Legend */}
      <div className="absolute bottom-3 left-14 z-20 px-3 py-1.5 rounded-lg bg-[#0B0F14]/88 backdrop-blur border border-slate-700/60 text-[10px] font-mono text-slate-300 flex flex-wrap items-center gap-3 pointer-events-none">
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
        <span className="text-slate-500">· Click any node to trace connections · Click pane to reset</span>
      </div>

      <ReactFlow
        nodes={nodes}
        edges={edges}
        nodeTypes={NODE_TYPES}
        fitView
        fitViewOptions={{ padding: 0.12 }}
        minZoom={0.2}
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
        <Background color="rgba(148, 184, 204, 0.12)" gap={24} size={1} />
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
