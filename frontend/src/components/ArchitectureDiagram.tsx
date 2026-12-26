import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Box,
  Check,
  Copy,
  Cpu,
  Download,
  ExternalLink,
  GitFork,
  HardDrive,
  LayoutGrid,
  Layers,
  Monitor,
  Network as NetworkIcon,
  Play,
  RefreshCw,
  RotateCw,
  Search,
  Server,
  Shield,
  Square,
  Terminal,
  X,
} from 'lucide-react';
import { api, formatBytes } from '../api';
import type { HostSnapshot, Instance, LatestInstanceMetric, Role } from '../types';
import {
  InfraGraphCanvas,
  type BoundaryMode,
  type DiagramFabric,
  type DiagramGroup,
  type DiagramMember,
} from './InfraGraphCanvas';

interface ArchitectureDiagramProps {
  snapshots: HostSnapshot[];
  initialHostId?: string;
  userRole: Role;
  onRefresh: () => void;
  onOpenInstance: (hostId: string, inst: Instance, tab?: 'summary' | 'console') => void;
}

type StatusFilter = 'all' | 'running' | 'stopped';
type ViewMode = 'diagram' | 'cards';

interface ProxyEndpoint {
  name: string;
  listen: string;
  connect: string;
  shortLabel: string;
}

interface NicAttachment {
  iface: string;
  fabricId: string;
  fabricLabel: string;
  vlan?: string;
  ipv4?: string;
}

interface WorkloadNode {
  key: string;
  inst: Instance;
  member: string;
  project: string;
  profiles: string[];
  primaryProfile: string;
  primaryFabricId: string;
  overlayIfaces: string[];
  isRunning: boolean;
  primaryIP: string;
  allIPs: string[];
  nics: NicAttachment[];
  proxies: ProxyEndpoint[];
  cpuPct: number;
  memUsed: number;
  memLimit: number;
  netBps: number;
}

interface FabricSummary {
  id: string;
  label: string;
  kind: 'ovn' | 'vlan' | 'bridge' | 'physical';
  cidr: string;
  accent: string;
  workloads: WorkloadNode[];
}

interface MemberSummary {
  name: string;
  isLeader: boolean;
  status: string;
  url: string;
  cpuTotal: number;
  memUsed: number;
  memTotal: number;
  storageUsed: number;
  storageTotal: number;
  workloads: WorkloadNode[];
}

interface LogicalBoundaryGroup {
  id: string;
  entityId: string;
  title: string;
  subtitle: string;
  kindBadge?: string;
  accent: string;
  workloads: WorkloadNode[];
  fabrics: string[];
  members: string[];
  totalRam: number;
  totalCpu: number;
  runningCount: number;
  memberMeta?: MemberSummary;
}

const PROFILE_PALETTE = [
  '#FF7A1A',
  '#22D3EE',
  '#F59E0B',
  '#A78BFA',
  '#34D399',
  '#38BDF8',
  '#FB7185',
  '#FBBF24',
];

function deterministicAccent(key: string): string {
  if (key === 'default') return '#64748B';
  let h = 0;
  for (let i = 0; i < key.length; i++) {
    h = (h * 31 + key.charCodeAt(i)) >>> 0;
  }
  return PROFILE_PALETTE[h % PROFILE_PALETTE.length];
}

function extractIPs(inst: Instance): string[] {
  const out: string[] = [];
  const nets = inst.state?.network;
  if (!nets) return out;
  for (const [iface, info] of Object.entries(nets)) {
    if (iface === 'lo' || iface === 'docker0' || iface === 'podman0') continue;
    for (const a of info.addresses || []) {
      if (a.family === 'inet' && a.scope === 'global') {
        out.push(a.address);
      }
    }
  }
  return out;
}

function extractIfaceIPv4(inst: Instance, iface: string): string | undefined {
  const info = inst.state?.network?.[iface];
  if (!info) return undefined;
  for (const a of info.addresses || []) {
    if (a.family === 'inet' && a.scope === 'global') return a.address;
  }
  return undefined;
}

const UNATTACHED_FABRIC_ID = '__unattached__';

function extractOverlayIfaces(inst: Instance): string[] {
  const nets = inst.state?.network;
  if (!nets) return [];
  const out: string[] = [];
  for (const iface of Object.keys(nets)) {
    if (/^(tailscale\d*|wg\d*|zt[a-z0-9]+)$/i.test(iface)) {
      out.push(iface);
    }
  }
  return out;
}

function extractNics(inst: Instance): NicAttachment[] {
  const devs = inst.expanded_devices || inst.devices || {};
  const out: NicAttachment[] = [];
  for (const [iface, dev] of Object.entries(devs)) {
    if (dev.type !== 'nic') continue;
    const parent = dev.network || dev.parent || 'unmanaged';
    const vlan = dev.vlan || '';
    const fabricId = vlan ? `${parent}/vlan${vlan}` : parent;
    const fabricLabel = vlan ? `${parent} · VLAN ${vlan}` : parent;
    out.push({
      iface,
      fabricId,
      fabricLabel,
      vlan: vlan || undefined,
      ipv4: extractIfaceIPv4(inst, iface),
    });
  }
  return out;
}

function extractProxies(inst: Instance): ProxyEndpoint[] {
  const devs = inst.expanded_devices || inst.devices || {};
  const out: ProxyEndpoint[] = [];
  for (const [name, dev] of Object.entries(devs)) {
    if (dev.type !== 'proxy') continue;
    const listen = dev.listen || '';
    const connect = dev.connect || '';
    const portMatch = listen.match(/:(\d+)$/);
    const port = portMatch ? portMatch[1] : listen;
    const shortLabel = name.startsWith('tn') ? `${name.toUpperCase()}:${port}` : `${name}:${port}`;
    out.push({ name, listen, connect, shortLabel });
  }
  return out;
}

function fabricKindAndAccent(fabricId: string, managedType?: string): { kind: FabricSummary['kind']; accent: string } {
  const f = fabricId.toLowerCase();
  if (f.includes('ovn') || managedType === 'ovn') return { kind: 'ovn', accent: '#22D3EE' };
  if (f.includes('/vlan')) {
    const vlanNum = Number(f.split('/vlan')[1] || 0);
    return { kind: 'vlan', accent: vlanNum % 20 === 0 ? '#FF7A1A' : '#FBBF24' };
  }
  if (f.startsWith('enp') || f.startsWith('eno') || f.startsWith('ens') || f.startsWith('eth') || managedType === 'physical') {
    return { kind: 'physical', accent: '#34D399' };
  }
  if (f === 'incusbr0') return { kind: 'bridge', accent: '#38BDF8' };
  return { kind: 'bridge', accent: deterministicAccent(fabricId) };
}

/**
 * Pick an instance's primary L2/L3 network isolation boundary when it has multiple NICs:
 * OVN overlay > VLAN segment > dedicated managed bridge > physical NIC > default bridge (incusbr0).
 * Secondary NICs remain attached and render as real cross-domain bridge wires!
 */
function pickPrimaryFabricId(nics: NicAttachment[], netTypes: Map<string, string>): string {
  if (nics.length === 0) return '';
  const rank = (nic: NicAttachment): number => {
    const base = nic.fabricId.split('/')[0];
    const kind = fabricKindAndAccent(nic.fabricId, netTypes.get(base)).kind;
    if (kind === 'ovn') return 0;
    if (kind === 'vlan') return 1;
    if (kind === 'bridge' && nic.fabricId !== 'incusbr0') return 2;
    if (kind === 'physical') return 3;
    return 4;
  };
  const sorted = [...nics].sort((a, b) => rank(a) - rank(b) || a.iface.localeCompare(b.iface));
  return sorted[0]?.fabricId || '';
}

/**
 * Dynamically infer a `/24` subnet string from live IPv4 addresses observed on a given fabric
 * when Incus has no managed `ipv4.address` config (e.g., unmanaged VLAN trunks or macvlan NICs).
 */
function inferSubnetFromWorkloads(fabricId: string, workloads: WorkloadNode[]): string {
  const counts = new Map<string, number>();
  for (const w of workloads) {
    for (const nic of w.nics) {
      if (nic.fabricId !== fabricId || !nic.ipv4) continue;
      const parts = nic.ipv4.split('.');
      if (parts.length === 4) {
        const prefix = `${parts[0]}.${parts[1]}.${parts[2]}.0/24`;
        counts.set(prefix, (counts.get(prefix) || 0) + 1);
      }
    }
  }
  let best = '';
  let bestCnt = 0;
  for (const [prefix, cnt] of counts.entries()) {
    if (cnt > bestCnt) {
      best = prefix;
      bestCnt = cnt;
    }
  }
  return best;
}

function compactHostLabel(name: string): string {
  if (name.length <= 14) return name;
  return `${name.slice(0, 12)}…`;
}

function sanitizeMermaidId(raw: string): string {
  return 'n_' + raw.replace(/[^a-zA-Z0-9_]/g, '_');
}

function buildMermaidExport(
  boundaryMode: BoundaryMode,
  fabrics: FabricSummary[],
  groups: LogicalBoundaryGroup[],
  members: MemberSummary[],
  hostName: string
): string {
  const lines: string[] = [
    `%% Infrastructure Architecture Diagram — ${hostName} (Boundaries: ${boundaryMode})`,
    `%% Generated live from Incus logical constructs by MCBROS iCenter`,
    'flowchart TB',
    '',
  ];

  if (boundaryMode !== 'network') {
    lines.push('  subgraph FABRICS["Network Fabrics & VLANs"]');
    for (const f of fabrics) {
      const id = sanitizeMermaidId(`fab_${f.id}`);
      const cidr = f.cidr ? ` (${f.cidr})` : '';
      lines.push(`    ${id}["${f.label}${cidr} — ${f.workloads.length} ports"]`);
    }
    lines.push('  end', '');
  }

  for (const g of groups) {
    const sgId = sanitizeMermaidId(`grp_${g.id}`);
    lines.push(`  subgraph ${sgId}["${g.title} (${g.runningCount}/${g.workloads.length} up)"]`);
    if (g.workloads.length === 0) {
      lines.push(`    ${sanitizeMermaidId(`empty_${g.id}`)}["(no primary workloads)"]`);
    } else {
      for (const w of g.workloads) {
        const wid = sanitizeMermaidId(`w_${w.key}`);
        const kind = w.inst.workload_kind === 'vm' ? 'VM' : 'LXC';
        const ip = w.primaryIP ? ` · ${w.primaryIP}` : '';
        const st = w.isRunning ? '●' : '○';
        lines.push(`    ${wid}["${st} ${w.inst.name} (${kind}${ip}) [${compactHostLabel(w.member)}]"]`);
      }
    }
    lines.push('  end', '');
  }

  if (boundaryMode !== 'member') {
    lines.push('  subgraph NODES["Physical Cluster Members"]');
    for (const m of members) {
      const mid = sanitizeMermaidId(`node_${m.name}`);
      const role = m.isLeader ? ' ★ LEADER' : '';
      const memStr = m.memTotal > 0 ? ` · ${Math.round(m.memTotal / 1073741824)} GiB` : '';
      lines.push(`    ${mid}["${m.name}${role} (${m.cpuTotal}c${memStr})"]`);
    }
    lines.push('  end', '');
  }

  for (const g of groups) {
    const sgId = sanitizeMermaidId(`grp_${g.id}`);
    if (boundaryMode !== 'network') {
      for (const fid of g.fabrics) {
        lines.push(`  ${sanitizeMermaidId(`fab_${fid}`)} --> ${sgId}`);
      }
    }
    if (boundaryMode !== 'member') {
      for (const mname of g.members) {
        lines.push(`  ${sgId} --> ${sanitizeMermaidId(`node_${mname}`)}`);
      }
    }
  }
  return lines.join('\n');
}

const BOUNDARY_META: Record<BoundaryMode, { label: string; desc: string }> = {
  network: {
    label: 'Network / VLANs',
    desc: 'Boundaries = actual L2/L3 network domains, VLANs, OVN overlays & bridges (dashed green wires = multi-homed dual-NIC bridges)',
  },
  profile: {
    label: 'Incus Profiles',
    desc: 'Boundaries = actual highest-precedence Incus profile applied to each instance (real config/device policy groups)',
  },
  member: {
    label: 'Physical Hosts',
    desc: 'Boundaries = actual physical cluster members / ZFS failure domains connected by the Dqlite 7.8 Raft quorum bus',
  },
  project: {
    label: 'Incus Projects',
    desc: 'Boundaries = actual Incus multi-tenant project namespaces',
  },
};

export const ArchitectureDiagram: React.FC<ArchitectureDiagramProps> = ({
  snapshots,
  initialHostId,
  userRole,
  onRefresh,
  onOpenInstance,
}) => {
  const [selectedHostId, setSelectedHostId] = useState<string>(initialHostId || snapshots[0]?.host.id || '');
  const [viewMode, setViewMode] = useState<ViewMode>('diagram');
  const [boundaryMode, setBoundaryMode] = useState<BoundaryMode>('network');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [searchTerm, setSearchTerm] = useState('');
  const [latestMetrics, setLatestMetrics] = useState<{
    hostId: string;
    map: Record<string, LatestInstanceMetric>;
  }>({ hostId: '', map: {} });

  // Interactive cross-tier focus filter (Cards view)
  const [focusFabric, setFocusFabric] = useState<string | null>(null);
  const [focusMember, setFocusMember] = useState<string | null>(null);
  const [focusBoundary, setFocusBoundary] = useState<string | null>(null);
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [copiedMermaid, setCopiedMermaid] = useState(false);
  const [actionBusy, setActionBusy] = useState(false);
  const [actionError, setActionError] = useState<{ hostId: string; key: string; message: string } | null>(null);

  const canOperate = userRole === 'admin' || userRole === 'operator';
  const snapshot = snapshots.find((s) => s.host.id === selectedHostId) || snapshots[0];
  const currentHostId = snapshot?.host.id || '';
  const activeHostIdRef = React.useRef(currentHostId);
  activeHostIdRef.current = currentHostId;
  const metricsReqIdRef = React.useRef(0);
  const metricsAppliedReqIdRef = React.useRef(0);

  const fetchMetrics = useCallback(async () => {
    const reqHostId = currentHostId;
    if (!reqHostId) return;
    const reqId = ++metricsReqIdRef.current;
    try {
      const res = await api.latestInstanceMetrics(reqHostId);
      if (activeHostIdRef.current !== reqHostId || reqId < metricsAppliedReqIdRef.current) return;
      metricsAppliedReqIdRef.current = reqId;
      const map: Record<string, LatestInstanceMetric> = {};
      for (const m of res.instances || []) {
        map[`${m.project}/${m.instance_name}`] = m;
      }
      setLatestMetrics({ hostId: reqHostId, map });
    } catch {
      // Keep last metrics only if they belong to the currently selected host
    }
  }, [currentHostId]);

  useEffect(() => {
    fetchMetrics();
    const id = window.setInterval(fetchMetrics, 10000);
    return () => window.clearInterval(id);
  }, [fetchMetrics]);

  const { workloads, workloadMap, fabrics, members, groups } = useMemo(() => {
    const wMap = new Map<string, WorkloadNode>();
    if (!snapshot) {
      return {
        workloads: [] as WorkloadNode[],
        workloadMap: wMap,
        fabrics: [] as FabricSummary[],
        members: [] as MemberSummary[],
        groups: [] as LogicalBoundaryGroup[],
      };
    }

    const netMetaByName = new Map(
      (snapshot.networks || []).map((n) => [
        n.name,
        {
          type: n.type,
          description: n.description || '',
          cidr: n.config?.['ipv4.address'] && n.config['ipv4.address'] !== 'none' ? n.config['ipv4.address'] : '',
        },
      ])
    );
    const netTypeByName = new Map((snapshot.networks || []).map((n) => [n.name, n.type]));
    const profileDescByName = new Map((snapshot.profiles || []).map((p) => [p.name, p.description || '']));
    const projectDescByName = new Map((snapshot.projects || []).map((p) => [p.name, p.description || '']));

    const activeMetricsMap = latestMetrics.hostId === snapshot.host.id ? latestMetrics.map : {};
    const q = searchTerm.trim().toLowerCase();
    const list: WorkloadNode[] = [];

    for (const inst of snapshot.instances || []) {
      const key = `${inst.project}/${inst.name}`;
      const m = activeMetricsMap[key];
      const isRunning = inst.status === 'Running';
      const nics = extractNics(inst);
      const proxies = extractProxies(inst);
      const ips = extractIPs(inst);
      const overlayIfaces = extractOverlayIfaces(inst);
      const member = inst.location || snapshot.server_info?.environment?.server_name || snapshot.host.name;
      const profiles = inst.profiles && inst.profiles.length > 0 ? inst.profiles : ['default'];
      // In Incus, profiles are applied in order — the last profile in the stack has highest precedence
      const primaryProfile = profiles[profiles.length - 1] || 'default';
      const primaryFabricId = pickPrimaryFabricId(nics, netTypeByName);

      const node: WorkloadNode = {
        key,
        inst,
        member,
        project: inst.project || 'default',
        profiles,
        primaryProfile,
        primaryFabricId,
        overlayIfaces,
        isRunning,
        primaryIP: ips[0] || '',
        allIPs: ips,
        nics,
        proxies,
        cpuPct: m?.cpu_pct ?? 0,
        memUsed: m?.mem_used_bytes ?? inst.state?.memory?.usage ?? 0,
        memLimit: m?.mem_limit_bytes ?? inst.state?.memory?.total ?? 0,
        netBps: (m?.net_rx_bps ?? 0) + (m?.net_tx_bps ?? 0),
      };
      wMap.set(key, node);

      if (statusFilter === 'running' && !isRunning) continue;
      if (statusFilter === 'stopped' && isRunning) continue;
      if (q) {
        const hay = `${inst.name} ${member} ${inst.project} ${profiles.join(' ')} ${ips.join(' ')} ${nics
          .map((n) => n.fabricLabel)
          .join(' ')} ${proxies.map((p) => p.shortLabel).join(' ')}`.toLowerCase();
        if (!hay.includes(q)) continue;
      }
      list.push(node);
    }

    // Build Real Network Fabrics from actual NIC attachments + Incus network metadata
    const fabMap = new Map<string, FabricSummary>();
    for (const w of list) {
      for (const nic of w.nics) {
        if (!fabMap.has(nic.fabricId)) {
          const baseName = nic.fabricId.split('/')[0];
          const netMeta = netMetaByName.get(baseName);
          const { kind, accent } = fabricKindAndAccent(nic.fabricId, netMeta?.type);
          const cidr = netMeta?.cidr || inferSubnetFromWorkloads(nic.fabricId, list);
          fabMap.set(nic.fabricId, {
            id: nic.fabricId,
            label: nic.fabricLabel,
            kind,
            cidr,
            accent,
            workloads: [],
          });
        }
        const fab = fabMap.get(nic.fabricId)!;
        if (!fab.workloads.some((x) => x.key === w.key)) {
          fab.workloads.push(w);
        }
      }
    }
    const fabList = Array.from(fabMap.values()).sort(
      (a, b) => b.workloads.length - a.workloads.length || a.label.localeCompare(b.label)
    );

    // Build Real Physical Cluster Members
    const memInfoMap = new Map<string, { isLeader: boolean; status: string; url: string }>();
    for (const cm of snapshot.cluster_members || []) {
      memInfoMap.set(cm.server_name, {
        isLeader: (cm.roles || []).includes('database-leader'),
        status: cm.status || 'Online',
        url: cm.url || '',
      });
    }
    const memberNames =
      memInfoMap.size > 0
        ? Array.from(memInfoMap.keys()).sort((a, b) => {
            const la = memInfoMap.get(a)?.isLeader ? 0 : 1;
            const lb = memInfoMap.get(b)?.isLeader ? 0 : 1;
            return la - lb || a.localeCompare(b);
          })
        : Array.from(new Set(list.map((w) => w.member))).sort();

    const memList: MemberSummary[] = memberNames.map((name) => {
      const mWorkloads = list.filter((w) => w.member === name);
      const res = snapshot.member_resources?.[name] || (memberNames.length === 1 ? snapshot.resources : undefined);
      const pools = snapshot.member_storage_pools?.[name] || (memberNames.length === 1 ? snapshot.storage_pools : []);
      let storageUsed = 0;
      let storageTotal = 0;
      for (const p of pools || []) {
        storageUsed += p.space_used_bytes || 0;
        storageTotal += p.space_total_bytes || 0;
      }
      const info = memInfoMap.get(name);
      return {
        name,
        isLeader: info?.isLeader ?? false,
        status: info?.status ?? (snapshot.host.status === 'online' ? 'Online' : 'Offline'),
        url: info?.url ?? snapshot.host.endpoint,
        cpuTotal: res?.cpu?.total ?? 0,
        memUsed: res?.memory?.used ?? 0,
        memTotal: res?.memory?.total ?? 0,
        storageUsed,
        storageTotal,
        workloads: mWorkloads,
      };
    });
    const memByName = new Map(memList.map((m) => [m.name, m]));

    // Build Real Logical Boundary Groups — ZERO topical heuristics!
    const grpMap = new Map<string, LogicalBoundaryGroup>();
    const addToGroup = (
      id: string,
      entityId: string,
      title: string,
      subtitle: string,
      accent: string,
      w: WorkloadNode,
      kindBadge?: string,
      memberMeta?: MemberSummary
    ) => {
      if (!grpMap.has(id)) {
        grpMap.set(id, {
          id,
          entityId,
          title,
          subtitle,
          kindBadge,
          accent,
          workloads: [],
          fabrics: [],
          members: [],
          totalRam: 0,
          totalCpu: 0,
          runningCount: 0,
          memberMeta,
        });
      }
      const g = grpMap.get(id)!;
      if (!g.workloads.some((x) => x.key === w.key)) {
        g.workloads.push(w);
        g.totalRam += w.memUsed;
        g.totalCpu += w.cpuPct;
        if (w.isRunning) g.runningCount++;
      }
      for (const nic of w.nics) {
        if (!g.fabrics.includes(nic.fabricId)) g.fabrics.push(nic.fabricId);
      }
      if (!g.members.includes(w.member)) g.members.push(w.member);
    };

    // Pre-initialize all physical cluster members in `member` mode so idle nodes with 0 workloads stay visible
    if (boundaryMode === 'member') {
      for (const mInfo of memList) {
        grpMap.set(`member:${mInfo.name}`, {
          id: `member:${mInfo.name}`,
          entityId: mInfo.name,
          title: mInfo.name,
          subtitle: `${mInfo.url.replace(/^https?:\/\//, '')} · ${mInfo.cpuTotal} CPU threads`,
          kindBadge: mInfo.isLeader ? '★ LEADER' : 'MEMBER',
          accent: mInfo.isLeader ? '#FF7A1A' : '#22D3EE',
          workloads: [],
          fabrics: [],
          members: [mInfo.name],
          totalRam: 0,
          totalCpu: 0,
          runningCount: 0,
          memberMeta: mInfo,
        });
      }
    }

    for (const w of list) {
      if (boundaryMode === 'network') {
        if (!w.primaryFabricId) {
          addToGroup(
            `net:${UNATTACHED_FABRIC_ID}`,
            UNATTACHED_FABRIC_ID,
            'Unattached (No NIC)',
            'Instances with no configured network devices',
            '#64748B',
            w,
            'ISOLATED'
          );
        } else {
          const fab = fabMap.get(w.primaryFabricId);
          const baseName = w.primaryFabricId.split('/')[0];
          const netDesc = netMetaByName.get(baseName)?.description;
          const subtitle = fab?.cidr
            ? `${fab.cidr}${netDesc ? ` · ${netDesc}` : ''}`
            : netDesc || (fab?.kind === 'physical' ? 'Direct physical L2 interface' : 'Isolated L2 bridge segment');
          addToGroup(
            `net:${w.primaryFabricId}`,
            w.primaryFabricId,
            fab?.label || w.primaryFabricId,
            subtitle,
            fab?.accent || '#38BDF8',
            w,
            fab?.kind?.toUpperCase() || 'BRIDGE'
          );
        }
      } else if (boundaryMode === 'profile') {
        const pName = w.primaryProfile;
        const pDesc = profileDescByName.get(pName);
        addToGroup(
          `prof:${pName}`,
          pName,
          pName,
          pDesc || (pName === 'default' ? 'Base default Incus profile only' : 'Incus profile boundary'),
          deterministicAccent(pName),
          w,
          'PROFILE'
        );
      } else if (boundaryMode === 'member') {
        const mInfo = memByName.get(w.member);
        addToGroup(
          `member:${w.member}`,
          w.member,
          w.member,
          mInfo ? `${mInfo.url.replace(/^https?:\/\//, '')} · ${mInfo.cpuTotal} CPU threads` : 'Cluster host',
          mInfo?.isLeader ? '#FF7A1A' : '#22D3EE',
          w,
          mInfo?.isLeader ? '★ LEADER' : 'MEMBER',
          mInfo
        );
      } else {
        const proj = w.project;
        const pDesc = projectDescByName.get(proj);
        addToGroup(
          `proj:${proj}`,
          proj,
          `project: ${proj}`,
          pDesc || (proj === 'default' ? 'Default Incus project namespace' : 'Incus project namespace'),
          proj === 'default' ? '#22D3EE' : deterministicAccent(proj),
          w,
          'PROJECT'
        );
      }
    }

    // In `network` mode, include secondary-only non-physical fabrics (bridges/OVN/VLANs that no guest has as primary)
    // so dual-NIC bridge wires terminate on the real network boundary instead of being misrouted to LAN!
    if (boundaryMode === 'network') {
      for (const fab of fabList) {
        if (fab.kind === 'physical') continue;
        const gId = `net:${fab.id}`;
        if (!grpMap.has(gId)) {
          const baseName = fab.id.split('/')[0];
          const netDesc = netMetaByName.get(baseName)?.description;
          const subtitle = fab.cidr
            ? `${fab.cidr} · secondary-attached (${fab.workloads.length} ports)`
            : netDesc
              ? `${netDesc} · secondary-attached`
              : `Secondary-attached L2 segment (${fab.workloads.length} ports)`;
          grpMap.set(gId, {
            id: gId,
            entityId: fab.id,
            title: fab.label,
            subtitle,
            kindBadge: fab.kind.toUpperCase(),
            accent: fab.accent,
            workloads: [],
            fabrics: [fab.id],
            members: Array.from(new Set(fab.workloads.map((w) => w.member))),
            totalRam: 0,
            totalCpu: 0,
            runningCount: 0,
          });
        }
      }
    }

    const grpList = Array.from(grpMap.values()).sort((a, b) => {
      if (boundaryMode === 'network') {
        const rank = (badge?: string, title?: string) => {
          if (badge === 'VLAN') return 0;
          if (badge === 'OVN') return 1;
          if (badge === 'BRIDGE' && title !== 'incusbr0') return 2;
          if (badge === 'PHYSICAL') return 3;
          return 4;
        };
        const rd = rank(a.kindBadge, a.title) - rank(b.kindBadge, b.title);
        if (rd !== 0) return rd;
      }
      if (boundaryMode === 'profile') {
        if (a.entityId === 'default' && b.entityId !== 'default') return 1;
        if (b.entityId === 'default' && a.entityId !== 'default') return -1;
      }
      return b.runningCount - a.runningCount || a.title.localeCompare(b.title);
    });

    for (const g of grpList) {
      g.workloads.sort((a, b) => {
        if (a.isRunning !== b.isRunning) return a.isRunning ? -1 : 1;
        if (a.inst.workload_kind === 'vm' && b.inst.workload_kind !== 'vm') return -1;
        if (b.inst.workload_kind === 'vm' && a.inst.workload_kind !== 'vm') return 1;
        return a.inst.name.localeCompare(b.inst.name);
      });
    }

    return { workloads: list, workloadMap: wMap, fabrics: fabList, members: memList, groups: grpList };
  }, [snapshot, latestMetrics, boundaryMode, statusFilter, searchTerm]);

  const selectedWorkload = selectedKey ? workloadMap.get(selectedKey) || null : null;

  const hasAnyFocus = Boolean(focusFabric || focusMember || focusBoundary);
  const clearFocus = () => {
    setFocusFabric(null);
    setFocusMember(null);
    setFocusBoundary(null);
  };

  const isWorkloadHighlighted = (w: WorkloadNode): boolean => {
    if (!hasAnyFocus) return true;
    if (focusFabric && !w.nics.some((n) => n.fabricId === focusFabric)) return false;
    if (focusMember && w.member !== focusMember) return false;
    if (focusBoundary) {
      if (focusBoundary === `net:${UNATTACHED_FABRIC_ID}`) return w.nics.length === 0;
      if (focusBoundary.startsWith('net:') && !w.nics.some((n) => n.fabricId === focusBoundary.slice(4))) return false;
      if (focusBoundary.startsWith('prof:') && !w.profiles.includes(focusBoundary.slice(5))) return false;
      if (focusBoundary.startsWith('member:') && w.member !== focusBoundary.slice(7)) return false;
      if (focusBoundary.startsWith('proj:') && w.project !== focusBoundary.slice(5)) return false;
    }
    return true;
  };

  const isGroupHighlighted = (g: LogicalBoundaryGroup): boolean => {
    if (!hasAnyFocus) return true;
    if (focusBoundary && g.id !== focusBoundary) return false;
    return g.workloads.some(isWorkloadHighlighted);
  };

  const isFabricHighlighted = (f: FabricSummary): boolean => {
    if (!hasAnyFocus) return true;
    if (focusFabric) return f.id === focusFabric;
    return f.workloads.some(isWorkloadHighlighted);
  };

  const isMemberHighlighted = (m: MemberSummary): boolean => {
    if (!hasAnyFocus) return true;
    if (focusMember) return m.name === focusMember;
    return m.workloads.some(isWorkloadHighlighted);
  };

  const handleCopyMermaid = async () => {
    if (!snapshot) return;
    const mmd = buildMermaidExport(boundaryMode, fabrics, groups, members, snapshot.host.name);
    await navigator.clipboard.writeText(mmd);
    setCopiedMermaid(true);
    setTimeout(() => setCopiedMermaid(false), 2000);
  };

  const handleDownloadMermaid = () => {
    if (!snapshot) return;
    const mmd = buildMermaidExport(boundaryMode, fabrics, groups, members, snapshot.host.name);
    const blob = new Blob([mmd], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${snapshot.host.name}-${boundaryMode}-diagram.mmd`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const runAction = async (action: 'start' | 'stop' | 'restart') => {
    if (!snapshot || !selectedWorkload) return;
    const reqHostId = snapshot.host.id;
    const reqWorkloadKey = selectedWorkload.key;
    const reqWorkloadName = selectedWorkload.inst.name;
    setActionBusy(true);
    setActionError((prev) => (prev && prev.hostId === reqHostId && prev.key === reqWorkloadKey ? null : prev));
    try {
      await api.instanceState(reqHostId, reqWorkloadName, selectedWorkload.inst.project, action, false);
      onRefresh();
      setTimeout(fetchMetrics, 1500);
    } catch (err) {
      setActionError({
        hostId: reqHostId,
        key: reqWorkloadKey,
        message: err instanceof Error ? err.message : `Failed to ${action} ${reqWorkloadName}`,
      });
    } finally {
      setActionBusy(false);
    }
  };

  // Must run unconditionally before any early return (React Rules of Hooks)
  const diagramProps = useMemo(() => {
    const dFabrics: DiagramFabric[] = fabrics.map((f) => ({
      id: f.id,
      label: f.label,
      kind: f.kind,
      cidr: f.cidr,
      accent: f.accent,
      workloadKeys: f.workloads.map((w) => w.key),
    }));
    const dMembers: DiagramMember[] = members.map((m) => ({
      name: m.name,
      isLeader: m.isLeader,
      status: m.status,
      url: m.url,
      cpuTotal: m.cpuTotal,
      memUsed: m.memUsed,
      memTotal: m.memTotal,
      storageUsed: m.storageUsed,
      storageTotal: m.storageTotal,
      workloadCount: m.workloads.length,
      runningCount: m.workloads.filter((w) => w.isRunning).length,
    }));
    const dMemberByName = new Map(dMembers.map((m) => [m.name, m]));
    const dGroups: DiagramGroup[] = groups.map((g) => ({
      id: g.id,
      entityId: g.entityId,
      title: g.title,
      subtitle: g.subtitle,
      kindBadge: g.kindBadge,
      accent: g.accent,
      fabrics: g.fabrics,
      members: g.members,
      runningCount: g.runningCount,
      totalRam: g.totalRam,
      totalCpu: g.totalCpu,
      memberMeta: g.memberMeta ? dMemberByName.get(g.memberMeta.name) : undefined,
      workloads: g.workloads.map((w) => ({
        key: w.key,
        name: w.inst.name,
        kind: w.inst.workload_kind,
        status: w.inst.status,
        isRunning: w.isRunning,
        member: w.member,
        project: w.project,
        profiles: w.profiles,
        primaryFabricId: w.primaryFabricId,
        overlayIfaces: w.overlayIfaces,
        primaryIP: w.primaryIP,
        allIPs: w.allIPs,
        nics: w.nics,
        proxies: w.proxies,
        cpuPct: w.cpuPct,
        memUsed: w.memUsed,
      })),
    }));
    return { fabrics: dFabrics, groups: dGroups, members: dMembers };
  }, [fabrics, groups, members]);

  if (!snapshot) {
    return (
      <div className="bg-white border border-slate-200 rounded-lg p-8 text-center text-sm text-slate-500">
        No hosts registered yet.
      </div>
    );
  }

  const runningTotal = workloads.filter((w) => w.isRunning).length;

  return (
    <div className="relative space-y-4">
      {/* Header & Controls Bar */}
      <div className="relative bg-[#0E1216] border border-slate-700/60 rounded-xl px-4 py-3 overflow-hidden">
        <div className="mb-copper-bar absolute bottom-0 left-0 right-0 h-[2px]" />
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <div className="flex items-center gap-2">
              <NetworkIcon className="w-4 h-4 text-[#22D3EE]" />
              <h2 className="text-base font-bold text-white tracking-tight">
                Infrastructure Architecture Diagram
              </h2>
              <span className="text-[11px] font-mono px-2 py-0.5 rounded-full bg-[#1B2229] border border-slate-600/50 text-[#22D3EE]">
                {runningTotal}/{workloads.length} UP · {groups.length} {BOUNDARY_META[boundaryMode].label.toUpperCase()} · {members.length} NODES
              </span>
            </div>
            <p className="text-[11px] text-slate-400 mt-0.5">
              {BOUNDARY_META[boundaryMode].desc}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2 text-xs">
            {snapshots.length > 1 && (
              <select
                value={snapshot.host.id}
                onChange={(e) => {
                  setSelectedHostId(e.target.value);
                  clearFocus();
                  setSelectedKey(null);
                }}
                className="px-2 py-1 rounded bg-[#13181D] border border-slate-700 text-slate-100 text-xs"
              >
                {snapshots.map((s) => (
                  <option key={s.host.id} value={s.host.id}>
                    {s.host.name}
                  </option>
                ))}
              </select>
            )}

            {/* Diagram vs Cards Switcher */}
            <div className="flex items-center bg-[#13181D] border border-slate-700/70 rounded-lg p-0.5">
              <button
                onClick={() => setViewMode('diagram')}
                className={`px-2.5 py-1 rounded text-[11px] font-medium flex items-center gap-1 transition cursor-pointer ${
                  viewMode === 'diagram'
                    ? 'bg-[#22D3EE] text-[#061318] font-bold'
                    : 'text-slate-300 hover:text-white'
                }`}
              >
                <GitFork className="w-3 h-3" /> Diagram
              </button>
              <button
                onClick={() => setViewMode('cards')}
                className={`px-2.5 py-1 rounded text-[11px] font-medium flex items-center gap-1 transition cursor-pointer ${
                  viewMode === 'cards'
                    ? 'bg-[#22D3EE] text-[#061318] font-bold'
                    : 'text-slate-300 hover:text-white'
                }`}
              >
                <LayoutGrid className="w-3 h-3" /> Cards
              </button>
            </div>

            {/* Real Logical Boundary Switcher */}
            <div className="flex items-center bg-[#13181D] border border-slate-700/70 rounded-lg p-0.5">
              <span className="px-2 text-[10px] font-mono uppercase text-slate-500 select-none">Boundaries:</span>
              {(['network', 'profile', 'member', 'project'] as BoundaryMode[]).map((mode) => (
                <button
                  key={mode}
                  onClick={() => {
                    setBoundaryMode(mode);
                    setFocusBoundary(null);
                  }}
                  className={`px-2.5 py-1 rounded text-[11px] font-medium transition cursor-pointer ${
                    boundaryMode === mode
                      ? 'bg-[#FF7A1A] text-[#0B0D10] font-semibold'
                      : 'text-slate-300 hover:text-white'
                  }`}
                >
                  {BOUNDARY_META[mode].label}
                </button>
              ))}
            </div>

            <select
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value as StatusFilter)}
              className="px-2 py-1 rounded bg-[#13181D] border border-slate-700/70 text-slate-200 text-[11px]"
            >
              <option value="all">All States</option>
              <option value="running">Running only</option>
              <option value="stopped">Stopped only</option>
            </select>

            <div className="relative">
              <Search className="w-3 h-3 text-slate-400 absolute left-2 top-2" />
              <input
                type="search"
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                placeholder="Search service, IP, profile..."
                className="w-40 pl-6 pr-2 py-1 rounded bg-[#13181D] border border-slate-700/70 text-slate-100 placeholder-slate-500 text-[11px]"
              />
            </div>

            <button
              onClick={handleCopyMermaid}
              className="px-2.5 py-1 rounded bg-[#1B2229] hover:bg-[#232C35] border border-slate-600/50 text-slate-200 text-[11px] font-mono flex items-center gap-1 cursor-pointer"
              title="Copy live diagram as Mermaid flowchart"
            >
              {copiedMermaid ? <Check className="w-3 h-3 text-[#22D3EE]" /> : <Copy className="w-3 h-3 text-[#22D3EE]" />}
              {copiedMermaid ? 'Copied .mmd' : 'Mermaid'}
            </button>
            <button
              onClick={handleDownloadMermaid}
              className="p-1.5 rounded bg-[#1B2229] hover:bg-[#232C35] border border-slate-600/50 text-slate-300 hover:text-white cursor-pointer"
              title="Download Mermaid (.mmd) diagram file"
            >
              <Download className="w-3.5 h-3.5" />
            </button>
            <button
              onClick={() => {
                onRefresh();
                fetchMetrics();
              }}
              className="p-1.5 rounded bg-[#1B2229] hover:bg-[#232C35] border border-slate-600/50 text-slate-300 hover:text-white cursor-pointer"
              title="Refresh live diagram"
            >
              <RefreshCw className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>

        {/* Active Focus Banner (Cards View) */}
        {viewMode === 'cards' && hasAnyFocus && (
          <div className="mt-2.5 pt-2 border-t border-slate-700/50 flex items-center justify-between text-[11px] font-mono">
            <div className="flex items-center gap-2 text-[#22D3EE]">
              <span>TRACING DEPENDENCIES:</span>
              {focusFabric && (
                <span className="px-2 py-0.5 rounded bg-[#22D3EE]/15 border border-[#22D3EE]/40">
                  Network: {focusFabric}
                </span>
              )}
              {focusBoundary && (
                <span className="px-2 py-0.5 rounded bg-[#FF7A1A]/15 border border-[#FF7A1A]/40 text-[#FFA23A]">
                  Boundary: {groups.find((g) => g.id === focusBoundary)?.title || focusBoundary}
                </span>
              )}
              {focusMember && (
                <span className="px-2 py-0.5 rounded bg-[#38BDF8]/15 border border-[#38BDF8]/40 text-[#38BDF8]">
                  Host: {focusMember}
                </span>
              )}
            </div>
            <button
              onClick={clearFocus}
              className="text-slate-300 hover:text-white underline cursor-pointer"
            >
              Clear trace filter
            </button>
          </div>
        )}
      </div>

      {viewMode === 'diagram' ? (
        <InfraGraphCanvas
          boundaryMode={boundaryMode}
          fabrics={diagramProps.fabrics}
          groups={diagramProps.groups}
          members={diagramProps.members}
          selectedWorkloadKey={selectedKey}
          onSelectWorkload={(k) => setSelectedKey(k)}
        />
      ) : (
        <>
          {/* TIER 1: NETWORK FABRICS (omitted when boundaries already ARE Network / VLANs) */}
          {boundaryMode !== 'network' && (
            <>
              <section className="space-y-2">
                <div className="flex items-center gap-2 text-[11px] font-mono uppercase tracking-[0.14em] text-slate-400">
                  <span className="px-1.5 py-0.5 rounded bg-[#1B2229] text-[#22D3EE] border border-slate-700/70">NETWORKS</span>
                  <span>L2/L3 Fabrics, VLANs & Overlays</span>
                  <div className="flex-1 h-px bg-slate-800" />
                </div>
                <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 gap-2.5">
                  {fabrics.map((fab) => {
                    const active = focusFabric === fab.id;
                    const highlighted = isFabricHighlighted(fab);
                    return (
                      <button
                        key={fab.id}
                        onClick={() => setFocusFabric((prev) => (prev === fab.id ? null : fab.id))}
                        className={`text-left p-3 rounded-xl border transition cursor-pointer ${
                          active
                            ? 'bg-[#1B2229] border-[#22D3EE] ring-1 ring-[#22D3EE]/40'
                            : 'bg-[#13181D] border-slate-700/60 hover:border-slate-500/70'
                        } ${highlighted ? 'opacity-100' : 'opacity-30'}`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="flex items-center gap-1.5 font-mono text-xs font-bold text-white truncate">
                            <span className="w-2 h-2 rounded-full shrink-0" style={{ backgroundColor: fab.accent }} />
                            {fab.label}
                          </span>
                          <span className="text-[9px] font-mono uppercase px-1.5 py-0.5 rounded bg-[#0B0D10] text-slate-300 border border-slate-700/60">
                            {fab.kind}
                          </span>
                        </div>
                        <div className="flex items-center justify-between mt-1.5 text-[10px] font-mono text-slate-400">
                          <span className="truncate">{fab.cidr || 'L2 isolated'}</span>
                          <span className="text-[#22D3EE] font-semibold shrink-0">{fab.workloads.length} ports</span>
                        </div>
                      </button>
                    );
                  })}
                </div>
              </section>
              <div className="flex items-center justify-center gap-3 text-[10px] font-mono text-slate-500 select-none">
                <div className="h-px flex-1 bg-gradient-to-r from-transparent via-slate-700/70 to-transparent" />
                <span>▼ NIC / VLAN / PROXY ATTACHMENTS ▼</span>
                <div className="h-px flex-1 bg-gradient-to-r from-transparent via-slate-700/70 to-transparent" />
              </div>
            </>
          )}

          {/* MAIN BOUNDARY CARDS: REAL INCUS LOGICAL CONSTRUCTS */}
          <section className="space-y-2">
            <div className="flex items-center gap-2 text-[11px] font-mono uppercase tracking-[0.14em] text-slate-400">
              <span className="px-1.5 py-0.5 rounded bg-[#1B2229] text-[#FF7A1A] border border-slate-700/70">BOUNDARIES</span>
              <span>Logical Construct — {BOUNDARY_META[boundaryMode].label}</span>
              <div className="flex-1 h-px bg-slate-800" />
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-2 2xl:grid-cols-3 gap-3.5">
              {groups.map((grp) => {
                const grpActive = focusBoundary === grp.id;
                const grpHighlighted = isGroupHighlighted(grp);
                return (
                  <div
                    key={grp.id}
                    className={`rounded-xl bg-[#13181D] border transition overflow-hidden flex flex-col ${
                      grpActive
                        ? 'border-[#FF7A1A] ring-1 ring-[#FF7A1A]/40'
                        : 'border-slate-700/60'
                    } ${grpHighlighted ? 'opacity-100' : 'opacity-30'}`}
                  >
                    <button
                      onClick={() => setFocusBoundary((prev) => (prev === grp.id ? null : grp.id))}
                      className="w-full text-left px-3.5 py-2.5 bg-[#0E1216] border-b border-slate-700/60 flex items-start justify-between gap-2 hover:bg-[#161D24] transition cursor-pointer"
                      style={{ borderTop: `3px solid ${grp.accent}` }}
                    >
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <span className="font-bold font-mono text-sm text-white truncate">{grp.title}</span>
                          {grp.kindBadge && (
                            <span className="text-[9px] font-mono uppercase px-1.5 py-0.5 rounded bg-[#0B0D10] text-slate-300 border border-slate-700/70 shrink-0">
                              {grp.kindBadge}
                            </span>
                          )}
                          <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-[#1B2229] text-[#22D3EE] border border-slate-700/60 shrink-0">
                            {grp.runningCount}/{grp.workloads.length} UP
                          </span>
                        </div>
                        <div className="text-[11px] font-mono text-slate-400 truncate mt-0.5">{grp.subtitle}</div>
                      </div>
                      <div className="text-right font-mono text-[10px] shrink-0">
                        <div className="text-[#22D3EE] font-semibold">{formatBytes(grp.totalRam)}</div>
                        <div className="text-[#FFA23A]">{grp.totalCpu.toFixed(1)}% CPU</div>
                      </div>
                    </button>

                    <div className="px-3.5 py-1.5 bg-[#10151B] border-b border-slate-800 flex flex-wrap items-center justify-between gap-1.5 text-[10px] font-mono">
                      <div className="flex flex-wrap items-center gap-1">
                        {grp.fabrics.slice(0, 4).map((fid) => (
                          <span
                            key={fid}
                            className="px-1.5 py-0.5 rounded bg-[#1B2229] text-slate-300 border border-slate-700/50"
                          >
                            {fid}
                          </span>
                        ))}
                      </div>
                      <div className="flex items-center gap-1">
                        {grp.members.map((mn) => (
                          <span
                            key={mn}
                            className="px-1.5 py-0.5 rounded bg-[#22D3EE]/10 text-[#22D3EE] border border-[#22D3EE]/30"
                          >
                            {compactHostLabel(mn)}
                          </span>
                        ))}
                      </div>
                    </div>

                    <div className="p-2.5 grid grid-cols-1 sm:grid-cols-2 gap-1.5">
                      {grp.workloads.length === 0 && (
                        <div className="col-span-full px-3 py-3 rounded-lg bg-[#0E1216]/60 border border-dashed border-slate-800 text-[11px] font-mono text-slate-500 text-center">
                          No primary workloads in this boundary
                        </div>
                      )}
                      {grp.workloads.map((w) => {
                        const hi = isWorkloadHighlighted(w);
                        const isSel = selectedKey === w.key;
                        return (
                          <button
                            key={w.key}
                            onClick={() => setSelectedKey(w.key)}
                            className={`text-left px-2.5 py-2 rounded-lg border transition cursor-pointer ${
                              isSel
                                ? 'bg-[#1F2934] border-[#FFC45C] ring-1 ring-[#FFC45C]/40'
                                : 'bg-[#0E1216]/90 border-slate-800 hover:border-slate-600 hover:bg-[#182028]'
                            } ${hi ? 'opacity-100' : 'opacity-25'}`}
                          >
                            <div className="flex items-center justify-between gap-1.5">
                              <span className="flex items-center gap-1.5 min-w-0">
                                <span
                                  className={`w-2 h-2 rounded-full shrink-0 ${
                                    w.isRunning ? 'bg-[#22D3EE] shadow-[0_0_6px_#22D3EE]' : 'bg-slate-600'
                                  }`}
                                />
                                {w.inst.workload_kind === 'vm' ? (
                                  <Monitor className="w-3 h-3 text-[#FF7A1A] shrink-0" />
                                ) : w.inst.workload_kind === 'oci' ? (
                                  <Box className="w-3 h-3 text-[#22D3EE] shrink-0" />
                                ) : (
                                  <Layers className="w-3 h-3 text-slate-400 shrink-0" />
                                )}
                                <span className="font-semibold text-xs text-slate-100 truncate">{w.inst.name}</span>
                              </span>
                              <span className="text-[9px] font-mono text-slate-400 shrink-0">
                                {compactHostLabel(w.member)}
                              </span>
                            </div>

                            <div className="flex items-center justify-between gap-1 mt-1 text-[10px] font-mono">
                              <span className="text-slate-400 truncate">
                                {w.primaryIP || (w.isRunning ? w.nics[0]?.fabricId || 'no nic' : 'stopped')}
                              </span>
                              {w.isRunning && (
                                <span className="shrink-0 text-slate-300">
                                  <span className="text-[#FFA23A]">{w.cpuPct.toFixed(1)}%</span> ·{' '}
                                  <span className="text-[#22D3EE]">{formatBytes(w.memUsed)}</span>
                                </span>
                              )}
                            </div>

                            {w.proxies.length > 0 && (
                              <div className="flex flex-wrap gap-1 mt-1">
                                {w.proxies.slice(0, 2).map((p) => (
                                  <span
                                    key={p.name}
                                    className="text-[9px] font-mono px-1 py-0.25 rounded bg-[#FF7A1A]/12 text-[#FFA23A] border border-[#FF7A1A]/30"
                                  >
                                    {p.shortLabel}
                                  </span>
                                ))}
                                {w.proxies.length > 2 && (
                                  <span className="text-[9px] font-mono text-slate-400">+{w.proxies.length - 2}</span>
                                )}
                              </div>
                            )}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                );
              })}
            </div>
          </section>

          {/* PHYSICAL CLUSTER MEMBERS (omitted when boundaries already ARE Physical Hosts) */}
          {boundaryMode !== 'member' && (
            <>
              <div className="flex items-center justify-center gap-3 text-[10px] font-mono text-slate-500 select-none">
                <div className="h-px flex-1 bg-gradient-to-r from-transparent via-slate-700/70 to-transparent" />
                <span>▼ CLUSTER PLACEMENT & LOCAL ZFS STORAGE ▼</span>
                <div className="h-px flex-1 bg-gradient-to-r from-transparent via-slate-700/70 to-transparent" />
              </div>

              <section className="space-y-2">
                <div className="flex items-center gap-2 text-[11px] font-mono uppercase tracking-[0.14em] text-slate-400">
                  <span className="px-1.5 py-0.5 rounded bg-[#1B2229] text-[#34D399] border border-slate-700/70">HOSTS</span>
                  <span>Physical Incus Cluster Members & Local ZFS Pools</span>
                  <div className="flex-1 h-px bg-slate-800" />
                </div>
                <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                  {members.map((m) => {
                    const active = focusMember === m.name;
                    const highlighted = isMemberHighlighted(m);
                    const ramPct = m.memTotal > 0 ? Math.min(100, (m.memUsed / m.memTotal) * 100) : 0;
                    const zfsPct = m.storageTotal > 0 ? Math.min(100, (m.storageUsed / m.storageTotal) * 100) : 0;
                    const upCount = m.workloads.filter((w) => w.isRunning).length;

                    return (
                      <button
                        key={m.name}
                        onClick={() => setFocusMember((prev) => (prev === m.name ? null : m.name))}
                        className={`text-left p-4 rounded-xl border transition cursor-pointer ${
                          active
                            ? 'bg-[#1B2229] border-[#FF7A1A] ring-1 ring-[#FF7A1A]/40'
                            : 'bg-[#13181D] border-slate-700/60 hover:border-slate-500/70'
                        } ${highlighted ? 'opacity-100' : 'opacity-30'}`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex items-center gap-2">
                            <Server className={`w-4 h-4 ${m.isLeader ? 'text-[#FF7A1A]' : 'text-[#22D3EE]'}`} />
                            <span className="font-bold text-sm text-white">{m.name}</span>
                            {m.isLeader && (
                              <span className="text-[9px] font-mono uppercase px-1.5 py-0.5 rounded bg-[#FF7A1A]/15 text-[#FFA23A] border border-[#FF7A1A]/40">
                                ★ Leader
                              </span>
                            )}
                          </div>
                          <span className="text-[10px] font-mono text-[#22D3EE] font-semibold">
                            {upCount}/{m.workloads.length} UP
                          </span>
                        </div>

                        <div className="text-[10px] font-mono text-slate-400 mt-1 flex items-center justify-between">
                          <span>{m.url.replace(/^https?:\/\//, '')}</span>
                          <span>{m.cpuTotal} CPU threads</span>
                        </div>

                        <div className="mt-3 space-y-2 text-[10px] font-mono">
                          <div>
                            <div className="flex justify-between text-slate-300 mb-0.5">
                              <span>RAM</span>
                              <span>
                                {formatBytes(m.memUsed)} / {formatBytes(m.memTotal)} ({ramPct.toFixed(0)}%)
                              </span>
                            </div>
                            <div className="h-1.5 rounded-full bg-slate-800 overflow-hidden">
                              <div className="h-full bg-[#22D3EE]" style={{ width: `${ramPct}%` }} />
                            </div>
                          </div>
                          <div>
                            <div className="flex justify-between text-slate-300 mb-0.5">
                              <span>ZFS Pool</span>
                              <span>
                                {formatBytes(m.storageUsed)} / {formatBytes(m.storageTotal)} ({zfsPct.toFixed(0)}%)
                              </span>
                            </div>
                            <div className="h-1.5 rounded-full bg-slate-800 overflow-hidden">
                              <div className="h-full bg-[#FF7A1A]" style={{ width: `${zfsPct}%` }} />
                            </div>
                          </div>
                        </div>
                      </button>
                    );
                  })}
                </div>
              </section>
            </>
          )}
        </>
      )}

      {/* Workload Inspector Drawer */}
      {selectedWorkload && (
        <div className="fixed inset-y-14 right-4 z-40 w-88 max-w-[calc(100vw-2rem)] rounded-xl bg-[#0B0F14]/95 backdrop-blur-xl border border-slate-600/60 shadow-2xl flex flex-col overflow-hidden">
          <div className="relative px-4 py-3 bg-[#0E1216] border-b border-slate-700/60 flex items-start justify-between gap-2">
            <div className="mb-copper-bar absolute bottom-0 left-0 right-0 h-[2px]" />
            <div className="min-w-0">
              <div className="flex items-center gap-1.5">
                {selectedWorkload.inst.workload_kind === 'vm' ? (
                  <Monitor className="w-4 h-4 text-[#FF7A1A]" />
                ) : (
                  <Layers className="w-4 h-4 text-[#22D3EE]" />
                )}
                <h3 className="font-bold text-sm text-white truncate">{selectedWorkload.inst.name}</h3>
              </div>
              <div className="text-[11px] font-mono text-slate-400 mt-0.5">
                project:{selectedWorkload.project} · <span className="text-[#22D3EE]">{selectedWorkload.member}</span>
              </div>
            </div>
            <button
              onClick={() => setSelectedKey(null)}
              className="p-1 rounded hover:bg-slate-800 text-slate-400 hover:text-white cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          <div className="flex-1 overflow-y-auto p-4 space-y-3.5 text-xs">
            <div className="grid grid-cols-2 gap-2 font-mono">
              <div className="p-2.5 rounded-lg bg-[#13181D] border border-slate-700/60">
                <div className="text-[10px] text-slate-400 flex items-center gap-1">
                  <Cpu className="w-3 h-3 text-[#FF7A1A]" /> CPU
                </div>
                <div className="text-base font-bold text-[#FFA23A] mt-0.5">
                  {selectedWorkload.cpuPct.toFixed(2)}%
                </div>
              </div>
              <div className="p-2.5 rounded-lg bg-[#13181D] border border-slate-700/60">
                <div className="text-[10px] text-slate-400 flex items-center gap-1">
                  <HardDrive className="w-3 h-3 text-[#22D3EE]" /> MEMORY
                </div>
                <div className="text-base font-bold text-[#22D3EE] mt-0.5">
                  {formatBytes(selectedWorkload.memUsed)}
                </div>
              </div>
            </div>

            {/* Real Incus Profiles Stack */}
            <div className="p-3 rounded-lg bg-[#13181D] border border-slate-700/50 space-y-1.5 text-[11px]">
              <div className="text-[10px] font-mono uppercase tracking-wider text-slate-400">
                Applied Incus Profiles (Precedence Order)
              </div>
              <div className="flex flex-wrap gap-1">
                {selectedWorkload.profiles.map((p, i) => (
                  <span
                    key={p}
                    className={`px-2 py-0.5 rounded font-mono text-[10px] border ${
                      i === selectedWorkload.profiles.length - 1
                        ? 'bg-[#FF7A1A]/15 text-[#FFA23A] border-[#FF7A1A]/40 font-semibold'
                        : 'bg-[#0B0D10] text-slate-300 border-slate-700/70'
                    }`}
                  >
                    {p}
                  </span>
                ))}
              </div>
            </div>

            {/* Real Network Attachments */}
            <div className="p-3 rounded-lg bg-[#13181D] border border-slate-700/50 space-y-1.5 text-[11px]">
              <div className="text-[10px] font-mono uppercase tracking-wider text-slate-400 mb-1">
                Network Attachments
              </div>
              {selectedWorkload.nics.length === 0 ? (
                <div className="font-mono text-slate-500">No NIC devices attached</div>
              ) : (
                selectedWorkload.nics.map((n) => (
                  <div key={n.iface} className="flex justify-between gap-2 font-mono">
                    <span className="text-slate-400">{n.iface}</span>
                    <span className="text-right">
                      <span className="text-[#22D3EE]">{n.fabricLabel}</span>
                      {n.ipv4 && <span className="text-slate-400 ml-1.5">({n.ipv4})</span>}
                    </span>
                  </div>
                ))
              )}
              {selectedWorkload.allIPs.length > 0 && (
                <div className="flex justify-between font-mono pt-1 border-t border-slate-800">
                  <span className="text-slate-400">All IPv4</span>
                  <span className="text-slate-100 text-right">{selectedWorkload.allIPs.join(', ')}</span>
                </div>
              )}
            </div>

            {selectedWorkload.proxies.length > 0 && (
              <div className="p-3 rounded-lg bg-[#13181D] border border-slate-700/50 space-y-1.5 text-[11px]">
                <div className="text-[10px] font-mono uppercase tracking-wider text-slate-400 flex items-center gap-1">
                  <Shield className="w-3 h-3 text-[#FF7A1A]" /> Exposed Proxy Devices
                </div>
                {selectedWorkload.proxies.map((p) => (
                  <div key={p.name} className="font-mono text-[10px] bg-[#0B0D10] px-2 py-1 rounded border border-slate-800">
                    <div className="text-[#FFA23A] font-semibold">{p.name}</div>
                    <div className="text-slate-400 break-all">
                      {p.listen} → {p.connect}
                    </div>
                  </div>
                ))}
              </div>
            )}

            <div className="grid grid-cols-2 gap-2">
              <button
                onClick={() => onOpenInstance(snapshot.host.id, selectedWorkload.inst, 'console')}
                disabled={!selectedWorkload.isRunning}
                className="mb-btn-primary py-2 px-3 rounded-lg text-xs font-semibold flex items-center justify-center gap-1.5 disabled:opacity-40 cursor-pointer"
              >
                <Terminal className="w-3.5 h-3.5" /> Open Console
              </button>
              <button
                onClick={() => onOpenInstance(snapshot.host.id, selectedWorkload.inst, 'summary')}
                className="py-2 px-3 rounded-lg text-xs font-semibold bg-[#1B2229] hover:bg-[#232C35] border border-slate-600/50 text-slate-100 flex items-center justify-center gap-1.5 cursor-pointer"
              >
                <ExternalLink className="w-3.5 h-3.5 text-[#22D3EE]" /> Full Details
              </button>
            </div>

            {canOperate && (
              <div className="space-y-2 pt-2 border-t border-slate-700/60">
                {actionError && actionError.hostId === snapshot.host.id && actionError.key === selectedWorkload.key && (
                  <div className="px-2.5 py-1.5 rounded bg-red-500/15 border border-red-500/40 text-red-300 text-[11px] font-mono break-words">
                    {actionError.message}
                  </div>
                )}
                <div className="grid grid-cols-3 gap-1.5">
                  <button
                    disabled={actionBusy || selectedWorkload.isRunning}
                    onClick={() => runAction('start')}
                    className="py-1.5 rounded bg-[#22D3EE]/15 hover:bg-[#22D3EE]/25 border border-[#22D3EE]/40 text-[#22D3EE] font-semibold flex items-center justify-center gap-1 disabled:opacity-35 cursor-pointer"
                  >
                    <Play className="w-3 h-3" /> Start
                  </button>
                  <button
                    disabled={actionBusy || !selectedWorkload.isRunning}
                    onClick={() => runAction('restart')}
                    className="py-1.5 rounded bg-amber-500/15 hover:bg-amber-500/25 border border-amber-500/40 text-amber-300 font-semibold flex items-center justify-center gap-1 disabled:opacity-35 cursor-pointer"
                  >
                    <RotateCw className="w-3 h-3" /> Restart
                  </button>
                  <button
                    disabled={actionBusy || !selectedWorkload.isRunning}
                    onClick={() => runAction('stop')}
                    className="py-1.5 rounded bg-red-500/15 hover:bg-red-500/25 border border-red-500/40 text-red-300 font-semibold flex items-center justify-center gap-1 disabled:opacity-35 cursor-pointer"
                  >
                    <Square className="w-3 h-3" /> Stop
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
