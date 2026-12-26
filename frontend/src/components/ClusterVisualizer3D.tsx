import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import {
  Box,
  Cpu,
  ExternalLink,
  Flame,
  HardDrive,
  Layers,
  Maximize2,
  Minimize2,
  Monitor,
  Network as NetworkIcon,
  Play,
  RefreshCw,
  RotateCcw,
  RotateCw,
  Search,
  Server,
  Sparkles,
  Square,
  Terminal,
  X,
} from 'lucide-react';
import { api, formatBytes } from '../api';
import type { HostSnapshot, Instance, LatestInstanceMetric, Role, WorkloadKind } from '../types';

interface ClusterVisualizer3DProps {
  snapshots: HostSnapshot[];
  initialHostId?: string;
  userRole: Role;
  onRefresh: () => void;
  onOpenInstance: (hostId: string, inst: Instance, tab?: 'summary' | 'console') => void;
}

type ColorMode = 'cpu' | 'memory' | 'network' | 'vlan';
type KindFilter = 'all' | WorkloadKind;
type StatusFilter = 'all' | 'running' | 'stopped';

interface EnrichedWorkload {
  key: string;
  inst: Instance;
  member: string;
  cpuPct: number;
  memUsed: number;
  memLimit: number;
  memPct: number;
  netRxBps: number;
  netTxBps: number;
  netTotalBps: number;
  diskReadBps: number;
  diskWriteBps: number;
  primaryIP: string;
  networkLabel: string;
  isRunning: boolean;
}

interface MemberNodeLayout {
  name: string;
  isLeader: boolean;
  status: string;
  cpuTotal: number;
  memUsed: number;
  memTotal: number;
  storageUsed: number;
  storageTotal: number;
  center: THREE.Vector3;
  yaw: number;
  width: number;
  depth: number;
  workloads: EnrichedWorkload[];
}

interface HoverInfo {
  workload: EnrichedWorkload;
  x: number;
  y: number;
}

function formatBps(bps: number): string {
  if (!Number.isFinite(bps) || bps <= 0) return '0 B/s';
  if (bps < 1024) return `${Math.round(bps)} B/s`;
  if (bps < 1024 * 1024) return `${(bps / 1024).toFixed(1)} KB/s`;
  if (bps < 1024 * 1024 * 1024) return `${(bps / (1024 * 1024)).toFixed(2)} MB/s`;
  return `${(bps / (1024 * 1024 * 1024)).toFixed(2)} GB/s`;
}

function extractPrimaryIP(inst: Instance): string {
  const nets = inst.state?.network;
  if (!nets) return '';
  for (const [iface, info] of Object.entries(nets)) {
    if (iface === 'lo') continue;
    for (const addr of info.addresses || []) {
      if (addr.family === 'inet' && addr.scope === 'global') {
        return addr.address;
      }
    }
  }
  return '';
}

function extractNetworkLabel(inst: Instance): string {
  const devs = inst.expanded_devices || inst.devices || {};
  for (const dev of Object.values(devs)) {
    if (dev.type === 'nic') {
      const parent = dev.network || dev.parent || '';
      const vlan = dev.vlan ? `vlan${dev.vlan}` : '';
      if (parent && vlan) return `${parent}/${vlan}`;
      if (parent) return parent;
    }
  }
  return 'default';
}

function thermalColorForCPU(cpuPct: number, running: boolean): THREE.Color {
  if (!running) return new THREE.Color('#24303C');
  const t = Math.max(0, Math.min(1, cpuPct / 25));
  const c = new THREE.Color();
  if (t < 0.25) {
    c.lerpColors(new THREE.Color('#0EA5E9'), new THREE.Color('#22D3EE'), t / 0.25);
  } else if (t < 0.6) {
    c.lerpColors(new THREE.Color('#22D3EE'), new THREE.Color('#FFC45C'), (t - 0.25) / 0.35);
  } else {
    c.lerpColors(new THREE.Color('#FFC45C'), new THREE.Color('#FF4D0A'), (t - 0.6) / 0.4);
  }
  return c;
}

function colorForMemory(memUsed: number, memPct: number, running: boolean): THREE.Color {
  if (!running) return new THREE.Color('#24303C');
  const norm = memPct > 0 ? Math.min(1, memPct / 100) : Math.min(1, Math.log10(Math.max(1, memUsed / (1024 * 1024))) / 3.6);
  const c = new THREE.Color();
  if (norm < 0.45) {
    c.lerpColors(new THREE.Color('#1D4ED8'), new THREE.Color('#22D3EE'), norm / 0.45);
  } else if (norm < 0.78) {
    c.lerpColors(new THREE.Color('#22D3EE'), new THREE.Color('#FBBF24'), (norm - 0.45) / 0.33);
  } else {
    c.lerpColors(new THREE.Color('#FBBF24'), new THREE.Color('#FF5A0F'), (norm - 0.78) / 0.22);
  }
  return c;
}

function colorForNetwork(netTotalBps: number, running: boolean): THREE.Color {
  if (!running) return new THREE.Color('#24303C');
  if (netTotalBps <= 200) return new THREE.Color('#1E3A4C');
  const norm = Math.min(1, Math.log10(Math.max(1, netTotalBps / 1024)) / 4.2);
  const c = new THREE.Color();
  if (norm < 0.5) {
    c.lerpColors(new THREE.Color('#0891B2'), new THREE.Color('#22D3EE'), norm / 0.5);
  } else {
    c.lerpColors(new THREE.Color('#22D3EE'), new THREE.Color('#FF7A1A'), (norm - 0.5) / 0.5);
  }
  return c;
}

const VLAN_PALETTE = ['#22D3EE', '#FF7A1A', '#FFC45C', '#38BDF8', '#34D399', '#A78BFA', '#FB7185'];

function colorForVLAN(label: string, running: boolean, vlanIndexMap: Map<string, number>): THREE.Color {
  if (!running) return new THREE.Color('#24303C');
  const idx = vlanIndexMap.get(label) ?? 0;
  return new THREE.Color(VLAN_PALETTE[idx % VLAN_PALETTE.length]);
}

function createPlaqueTexture(
  title: string,
  subtitle: string,
  statsLine: string,
  isLeader: boolean,
  isOnline: boolean
): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 144;
  const ctx = canvas.getContext('2d')!;

  ctx.clearRect(0, 0, canvas.width, canvas.height);

  // Frosted obsidian plate
  ctx.fillStyle = 'rgba(11, 15, 20, 0.86)';
  ctx.beginPath();
  ctx.roundRect(6, 6, 500, 132, 16);
  ctx.fill();

  // Copper bar top accent
  const grad = ctx.createLinearGradient(16, 0, 496, 0);
  if (isLeader) {
    grad.addColorStop(0, '#D93E0A');
    grad.addColorStop(0.45, '#FF961F');
    grad.addColorStop(1, '#22D3EE');
  } else {
    grad.addColorStop(0, '#0891B2');
    grad.addColorStop(0.55, '#22D3EE');
    grad.addColorStop(1, '#FF7A1A');
  }
  ctx.fillStyle = grad;
  ctx.fillRect(20, 10, 472, 4);

  // Subtle steel border
  ctx.strokeStyle = isLeader ? 'rgba(255, 138, 38, 0.45)' : 'rgba(34, 211, 238, 0.35)';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.roundRect(6, 6, 500, 132, 16);
  ctx.stroke();

  // Status dot
  ctx.fillStyle = isOnline ? '#22D3EE' : '#F87171';
  ctx.beginPath();
  ctx.arc(34, 48, 7, 0, Math.PI * 2);
  ctx.fill();

  // Title
  ctx.fillStyle = '#F4F7FA';
  ctx.font = '700 30px "Inter Tight", Inter, system-ui, sans-serif';
  ctx.fillText(title, 54, 58);

  // Role / badge
  if (subtitle) {
    ctx.fillStyle = isLeader ? '#FFA23A' : '#22D3EE';
    ctx.font = '600 17px "IBM Plex Mono", monospace';
    ctx.fillText(subtitle, 54, 88);
  }

  // Stats line
  ctx.fillStyle = '#94B4C4';
  ctx.font = '500 18px "IBM Plex Mono", monospace';
  ctx.fillText(statsLine, 26, 120);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

function createHubTexture(label: string, sub: string): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 384;
  canvas.height = 96;
  const ctx = canvas.getContext('2d')!;
  ctx.clearRect(0, 0, 384, 96);
  ctx.fillStyle = 'rgba(11, 15, 20, 0.78)';
  ctx.beginPath();
  ctx.roundRect(4, 4, 376, 88, 12);
  ctx.fill();
  ctx.strokeStyle = 'rgba(34, 211, 238, 0.35)';
  ctx.lineWidth = 2;
  ctx.stroke();
  ctx.fillStyle = '#22D3EE';
  ctx.font = '700 22px "IBM Plex Mono", monospace';
  ctx.textAlign = 'center';
  ctx.fillText(label, 192, 42);
  ctx.fillStyle = '#94B4C4';
  ctx.font = '500 16px "IBM Plex Mono", monospace';
  ctx.fillText(sub, 192, 70);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

// Custom GLSL obsidian forge floor with perspective steel grid + copper-bar horizon glow
const FLOOR_VS = `
  varying vec3 vWorldPos;
  void main() {
    vec4 wp = modelMatrix * vec4(position, 1.0);
    vWorldPos = wp.xyz;
    gl_Position = projectionMatrix * viewMatrix * wp;
  }
`;

const FLOOR_FS = `
  precision mediump float;
  uniform float uTime;
  varying vec3 vWorldPos;
  void main() {
    vec2 coord = vWorldPos.xz * 0.5;
    vec2 grid = abs(fract(coord - 0.5) - 0.5) / fwidth(coord);
    float minor = 1.0 - min(min(grid.x, grid.y), 1.0);

    vec2 majorCoord = vWorldPos.xz * 0.1;
    vec2 mGrid = abs(fract(majorCoord - 0.5) - 0.5) / fwidth(majorCoord);
    float major = 1.0 - min(min(mGrid.x, mGrid.y), 1.0);

    float dist = length(vWorldPos.xz);
    float fade = 1.0 - smoothstep(14.0, 56.0, dist);

    // Subtle McBros copper-bar gradient left (forge orange) -> right (electric cyan)
    float side = clamp((vWorldPos.x + 24.0) / 48.0, 0.0, 1.0);
    vec3 orange = vec3(1.0, 0.48, 0.10);
    vec3 cyan   = vec3(0.13, 0.83, 0.93);
    vec3 tint = mix(orange, cyan, side);

    // Gentle expanding radar pulse from center fabric hub
    float pulseWave = exp(-pow(abs(dist - mod(uTime * 4.5, 42.0)) * 0.55, 2.0)) * 0.28;

    vec3 baseCol = vec3(0.028, 0.036, 0.048);
    vec3 col = baseCol;
    col += mix(vec3(0.16, 0.25, 0.32), tint, 0.22) * minor * 0.16 * fade;
    col += mix(vec3(0.24, 0.38, 0.48), tint, 0.50) * major * 0.34 * fade;
    col += tint * pulseWave * (0.25 + 0.75 * major) * fade;

    gl_FragColor = vec4(col, fade * 0.96);
  }
`;

// Additive glowing circular particle shader (used for both traffic packets & ambient embers)
const PARTICLE_VS = `
  attribute float aSize;
  attribute vec3 aColor;
  varying vec3 vColor;
  void main() {
    vColor = aColor;
    vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
    gl_PointSize = clamp(aSize * (280.0 / max(1.0, -mvPos.z)), 2.0, 28.0);
    gl_Position = projectionMatrix * mvPos;
  }
`;

const PARTICLE_FS = `
  precision mediump float;
  varying vec3 vColor;
  void main() {
    vec2 p = gl_PointCoord * 2.0 - 1.0;
    float r2 = dot(p, p);
    if (r2 > 1.0) discard;
    float halo = pow(1.0 - r2, 2.0);
    float core = pow(max(0.0, 1.0 - r2 * 4.2), 2.5);
    float a = halo * 0.45 + core * 0.95;
    gl_FragColor = vec4(vColor * a, a);
  }
`;

export const ClusterVisualizer3D: React.FC<ClusterVisualizer3DProps> = ({
  snapshots,
  initialHostId,
  userRole,
  onRefresh,
  onOpenInstance,
}) => {
  const [selectedHostId, setSelectedHostId] = useState<string>(initialHostId || snapshots[0]?.host.id || '');
  const [colorMode, setColorMode] = useState<ColorMode>('cpu');
  const [kindFilter, setKindFilter] = useState<KindFilter>('all');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [searchTerm, setSearchTerm] = useState('');
  const [showArcs, setShowArcs] = useState(true);
  const [showLabels, setShowLabels] = useState(true);
  const [showEmbers, setShowEmbers] = useState(true);
  const [autoOrbit, setAutoOrbit] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);

  const [latestMetrics, setLatestMetrics] = useState<{
    hostId: string;
    map: Record<string, LatestInstanceMetric>;
  }>({ hostId: '', map: {} });
  const [metricsUpdatedAt, setMetricsUpdatedAt] = useState<Date | null>(null);
  const [hoverInfo, setHoverInfo] = useState<HoverInfo | null>(null);
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [actionBusy, setActionBusy] = useState(false);
  const [actionError, setActionError] = useState<{ hostId: string; key: string; message: string } | null>(null);

  const containerRef = useRef<HTMLDivElement | null>(null);
  const mountRef = useRef<HTMLDivElement | null>(null);
  const cameraGoalRef = useRef<{ pos: THREE.Vector3; target: THREE.Vector3 } | null>(null);
  const savedCameraRef = useRef<{ hostId: string; pos: THREE.Vector3; target: THREE.Vector3 } | null>(null);
  const autoOrbitRef = useRef(autoOrbit);
  autoOrbitRef.current = autoOrbit;

  const canOperate = userRole === 'admin' || userRole === 'operator';
  const snapshot = snapshots.find((s) => s.host.id === selectedHostId) || snapshots[0];
  const currentHostId = snapshot?.host.id || '';
  const activeHostIdRef = useRef(currentHostId);
  activeHostIdRef.current = currentHostId;
  const metricsReqIdRef = useRef(0);
  const metricsAppliedReqIdRef = useRef(0);

  // Poll bulk latest instance metrics every 8 seconds (scoped strictly to currentHostId)
  const fetchLiveMetrics = useCallback(async () => {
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
      setMetricsUpdatedAt(new Date());
    } catch {
      // Keep last known metrics only if they belong to the currently selected host
    }
  }, [currentHostId]);

  useEffect(() => {
    fetchLiveMetrics();
    const id = window.setInterval(fetchLiveMetrics, 8000);
    return () => window.clearInterval(id);
  }, [fetchLiveMetrics]);

  // Track browser fullscreen changes
  useEffect(() => {
    const onFs = () => setIsFullscreen(Boolean(document.fullscreenElement));
    document.addEventListener('fullscreenchange', onFs);
    return () => document.removeEventListener('fullscreenchange', onFs);
  }, []);

  const toggleFullscreen = () => {
    const el = containerRef.current;
    if (!el) return;
    if (!document.fullscreenElement) {
      el.requestFullscreen?.().catch(() => {});
    } else {
      document.exitFullscreen?.().catch(() => {});
    }
  };

  // Build enriched workloads + member node layouts
  const { members, workloadMap, vlanIndexMap, summaryStats } = useMemo(() => {
    const wMap = new Map<string, EnrichedWorkload>();
    const vMap = new Map<string, number>();
    if (!snapshot) {
      return {
        members: [] as MemberNodeLayout[],
        workloadMap: wMap,
        vlanIndexMap: vMap,
        summaryStats: { running: 0, total: 0, vms: 0, totalNetBps: 0, hottest: null as EnrichedWorkload | null },
      };
    }

    const activeMetricsMap = latestMetrics.hostId === snapshot.host.id ? latestMetrics.map : {};
    const q = searchTerm.trim().toLowerCase();
    const allWorkloads: EnrichedWorkload[] = [];

    for (const inst of snapshot.instances || []) {
      const key = `${inst.project}/${inst.name}`;
      const m = activeMetricsMap[key];
      const isRunning = inst.status === 'Running';
      const memUsed = m?.mem_used_bytes ?? inst.state?.memory?.usage ?? 0;
      const memLimit = m?.mem_limit_bytes ?? inst.state?.memory?.total ?? 0;
      const memPct = memLimit > 0 ? Math.min(100, (memUsed / memLimit) * 100) : 0;
      const cpuPct = m?.cpu_pct ?? 0;
      const netRxBps = m?.net_rx_bps ?? 0;
      const netTxBps = m?.net_tx_bps ?? 0;
      const netLabel = extractNetworkLabel(inst);
      if (!vMap.has(netLabel)) vMap.set(netLabel, vMap.size);

      const enriched: EnrichedWorkload = {
        key,
        inst,
        member: inst.location || snapshot.server_info?.environment?.server_name || snapshot.host.name,
        cpuPct,
        memUsed,
        memLimit,
        memPct,
        netRxBps,
        netTxBps,
        netTotalBps: netRxBps + netTxBps,
        diskReadBps: m?.disk_read_bps ?? 0,
        diskWriteBps: m?.disk_write_bps ?? 0,
        primaryIP: extractPrimaryIP(inst),
        networkLabel: netLabel,
        isRunning,
      };
      wMap.set(key, enriched);
      allWorkloads.push(enriched);
    }

    const filtered = allWorkloads.filter((w) => {
      if (kindFilter !== 'all' && w.inst.workload_kind !== kindFilter) return false;
      if (statusFilter === 'running' && !w.isRunning) return false;
      if (statusFilter === 'stopped' && w.isRunning) return false;
      if (q) {
        const hay = `${w.inst.name} ${w.member} ${w.primaryIP} ${w.networkLabel}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    // Determine ordered physical members
    const memberInfoByName = new Map<string, { isLeader: boolean; status: string }>();
    for (const cm of snapshot.cluster_members || []) {
      memberInfoByName.set(cm.server_name, {
        isLeader: (cm.roles || []).includes('database-leader'),
        status: cm.status || 'Online',
      });
    }
    const memberNames =
      memberInfoByName.size > 0
        ? Array.from(memberInfoByName.keys()).sort((a, b) => {
            const la = memberInfoByName.get(a)?.isLeader ? 0 : 1;
            const lb = memberInfoByName.get(b)?.isLeader ? 0 : 1;
            if (la !== lb) return la - lb;
            return a.localeCompare(b);
          })
        : Array.from(new Set(allWorkloads.map((w) => w.member))).sort();

    if (memberNames.length === 0) {
      memberNames.push(snapshot.host.name);
    }

    // Group workloads per member (sort: VMs first, then running, then RAM desc)
    const grouped = new Map<string, EnrichedWorkload[]>();
    for (const name of memberNames) grouped.set(name, []);
    for (const w of filtered) {
      if (!grouped.has(w.member)) grouped.set(w.member, []);
      grouped.get(w.member)!.push(w);
    }
    for (const list of grouped.values()) {
      list.sort((a, b) => {
        if (a.inst.workload_kind === 'vm' && b.inst.workload_kind !== 'vm') return -1;
        if (b.inst.workload_kind === 'vm' && a.inst.workload_kind !== 'vm') return 1;
        if (a.isRunning !== b.isRunning) return a.isRunning ? -1 : 1;
        return b.memUsed - a.memUsed || a.inst.name.localeCompare(b.inst.name);
      });
    }

    // Amphitheater arc layout so all nodes face the central fabric hub cleanly
    const count = memberNames.length;
    const radius = count === 1 ? 0 : count === 2 ? 9.5 : 13.5;
    const arcSpan = count === 1 ? 0 : count === 2 ? Math.PI * 0.55 : Math.PI * 0.78;
    const layouts: MemberNodeLayout[] = memberNames.map((name, idx) => {
      const list = grouped.get(name) || [];
      const cols = Math.max(3, Math.min(6, Math.ceil(Math.sqrt(Math.max(1, list.length) * 1.35))));
      const rows = Math.max(2, Math.ceil(Math.max(1, list.length) / cols));
      const width = Math.max(7.2, cols * 1.45 + 1.6);
      const depth = Math.max(5.2, rows * 1.45 + 1.8);

      let x = 0;
      let z = 0;
      let yaw = 0;
      if (count > 1) {
        const frac = idx / (count - 1);
        const angle = -arcSpan / 2 + frac * arcSpan;
        x = Math.sin(angle) * radius;
        z = -Math.cos(angle) * radius + 3.5;
        yaw = -angle * 0.65;
      }

      const res = snapshot.member_resources?.[name] || (count === 1 ? snapshot.resources : undefined);
      const pools = snapshot.member_storage_pools?.[name] || (count === 1 ? snapshot.storage_pools : []);
      let storageUsed = 0;
      let storageTotal = 0;
      for (const p of pools || []) {
        storageUsed += p.space_used_bytes || 0;
        storageTotal += p.space_total_bytes || 0;
      }
      const info = memberInfoByName.get(name);
      return {
        name,
        isLeader: info?.isLeader ?? false,
        status: info?.status ?? (snapshot.host.status === 'online' ? 'Online' : 'Offline'),
        cpuTotal: res?.cpu?.total ?? 0,
        memUsed: res?.memory?.used ?? 0,
        memTotal: res?.memory?.total ?? 0,
        storageUsed,
        storageTotal,
        center: new THREE.Vector3(x, 0, z),
        yaw,
        width,
        depth,
        workloads: list,
      };
    });

    let running = 0;
    let vms = 0;
    let totalNetBps = 0;
    let hottest: EnrichedWorkload | null = null;
    for (const w of allWorkloads) {
      if (w.isRunning) running++;
      if (w.inst.workload_kind === 'vm') vms++;
      totalNetBps += w.netTotalBps;
      if (w.isRunning && (!hottest || w.cpuPct > hottest.cpuPct)) {
        hottest = w;
      }
    }

    return {
      members: layouts,
      workloadMap: wMap,
      vlanIndexMap: vMap,
      summaryStats: { running, total: allWorkloads.length, vms, totalNetBps, hottest },
    };
  }, [snapshot, latestMetrics, kindFilter, statusFilter, searchTerm]);

  const selectedWorkload = selectedKey ? workloadMap.get(selectedKey) || null : null;

  // Camera presets
  const flyToOverview = useCallback(() => {
    setAutoOrbit(false);
    cameraGoalRef.current = {
      pos: new THREE.Vector3(0, 18.5, 25.5),
      target: new THREE.Vector3(0, 1.4, -1.5),
    };
  }, []);

  const flyToTopDown = useCallback(() => {
    setAutoOrbit(false);
    cameraGoalRef.current = {
      pos: new THREE.Vector3(0, 34, 4.5),
      target: new THREE.Vector3(0, 0, -2.5),
    };
  }, []);

  const flyToMember = useCallback((m: MemberNodeLayout) => {
    setAutoOrbit(false);
    const offset = new THREE.Vector3(0, 8.8, 12.2).applyAxisAngle(new THREE.Vector3(0, 1, 0), m.yaw);
    cameraGoalRef.current = {
      pos: m.center.clone().add(offset),
      target: m.center.clone().add(new THREE.Vector3(0, 1.3, 0)),
    };
  }, []);

  // Build & animate the Three.js WebGL scene
  useEffect(() => {
    const mount = mountRef.current;
    if (!mount) return;

    const width = Math.max(1, mount.clientWidth);
    const height = Math.max(1, mount.clientHeight);

    const scene = new THREE.Scene();
    scene.background = new THREE.Color('#06080C');
    scene.fog = new THREE.FogExp2('#06080C', 0.0145);

    const camera = new THREE.PerspectiveCamera(44, width / height, 0.1, 200);
    const savedCam = savedCameraRef.current;
    if (savedCam && savedCam.hostId === currentHostId) {
      camera.position.copy(savedCam.pos);
    } else {
      camera.position.set(0, 18.5, 25.5);
    }

    const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setSize(width, height);
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.18;
    mount.innerHTML = '';
    mount.appendChild(renderer.domElement);

    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    controls.dampingFactor = 0.065;
    controls.maxPolarAngle = Math.PI * 0.475;
    controls.minDistance = 5;
    controls.maxDistance = 68;
    if (savedCam && savedCam.hostId === currentHostId) {
      controls.target.copy(savedCam.target);
    } else {
      controls.target.set(0, 1.4, -1.5);
    }
    controls.update();

    const saveCameraState = () => {
      savedCameraRef.current = {
        hostId: currentHostId,
        pos: camera.position.clone(),
        target: controls.target.clone(),
      };
    };
    const cancelFlyOnInteract = () => {
      cameraGoalRef.current = null;
    };
    controls.addEventListener('start', cancelFlyOnInteract);
    controls.addEventListener('change', saveCameraState);

    // Lighting — McBros forge warm key on left + quenched electric cyan rim on right
    const ambient = new THREE.AmbientLight('#89A8BC', 0.65);
    scene.add(ambient);

    const forgeLight = new THREE.DirectionalLight('#FF8833', 1.55);
    forgeLight.position.set(-22, 24, 14);
    scene.add(forgeLight);

    const cyanRim = new THREE.DirectionalLight('#22D3EE', 1.35);
    cyanRim.position.set(22, 18, -10);
    scene.add(cyanRim);

    const overhead = new THREE.PointLight('#E2F1FA', 1.1, 75, 1.4);
    overhead.position.set(0, 22, 4);
    scene.add(overhead);

    // Track disposable resources
    const geometries: THREE.BufferGeometry[] = [];
    const materials: THREE.Material[] = [];
    const textures: THREE.Texture[] = [];
    const trackGeo = <T extends THREE.BufferGeometry>(g: T): T => {
      geometries.push(g);
      return g;
    };
    const trackMat = <T extends THREE.Material>(m: T): T => {
      materials.push(m);
      return m;
    };
    const trackTex = <T extends THREE.Texture>(t: T): T => {
      textures.push(t);
      return t;
    };

    // 1. Custom GLSL Forge Grid Floor
    const floorGeo = trackGeo(new THREE.PlaneGeometry(140, 140));
    const floorMat = trackMat(
      new THREE.ShaderMaterial({
        vertexShader: FLOOR_VS,
        fragmentShader: FLOOR_FS,
        uniforms: { uTime: { value: 0 } },
        transparent: true,
        depthWrite: false,
      })
    );
    const floorMesh = new THREE.Mesh(floorGeo, floorMat);
    floorMesh.rotation.x = -Math.PI / 2;
    floorMesh.position.y = -0.02;
    scene.add(floorMesh);

    // 2. Central Network Fabric Hub (foreground at 0, 1.2, 6.2)
    const hubPos = new THREE.Vector3(0, 1.4, 6.5);
    const hubGroup = new THREE.Group();
    hubGroup.position.copy(hubPos);
    scene.add(hubGroup);

    const outerRing = new THREE.Mesh(
      trackGeo(new THREE.TorusGeometry(2.15, 0.05, 12, 64)),
      trackMat(
        new THREE.MeshBasicMaterial({
          color: '#22D3EE',
          transparent: true,
          opacity: 0.72,
        })
      )
    );
    outerRing.rotation.x = Math.PI / 2;
    hubGroup.add(outerRing);

    const innerRing = new THREE.Mesh(
      trackGeo(new THREE.TorusGeometry(1.45, 0.045, 12, 48)),
      trackMat(
        new THREE.MeshBasicMaterial({
          color: '#FF7A1A',
          transparent: true,
          opacity: 0.78,
        })
      )
    );
    innerRing.rotation.x = Math.PI / 2;
    hubGroup.add(innerRing);

    const coreCrystal = new THREE.Mesh(
      trackGeo(new THREE.OctahedronGeometry(0.55, 0)),
      trackMat(
        new THREE.MeshStandardMaterial({
          color: '#22D3EE',
          emissive: '#0891B2',
          emissiveIntensity: 1.4,
          metalness: 0.5,
          roughness: 0.2,
          wireframe: false,
        })
      )
    );
    hubGroup.add(coreCrystal);

    if (showLabels) {
      const hubTex = trackTex(
        createHubTexture(
          'CLUSTER FABRIC',
          `${snapshot?.networks?.length || 0} BRIDGES · ${formatBps(summaryStats.totalNetBps)}`
        )
      );
      const hubSprite = new THREE.Sprite(
        trackMat(new THREE.SpriteMaterial({ map: hubTex, transparent: true, depthTest: false }))
      );
      hubSprite.scale.set(4.8, 1.2, 1);
      hubSprite.position.set(0, 1.8, 0);
      hubGroup.add(hubSprite);
    }

    // 3. Build Physical Member Monoliths + 47 Interactive 3D Workloads
    const pickables: THREE.Object3D[] = [];
    const workloadPositions = new Map<string, THREE.Vector3>();
    const pulseTargets: Array<{ mat: THREE.MeshStandardMaterial; baseIntensity: number; speed: number; phase: number }> = [];
    const vmRings: THREE.Mesh[] = [];
    const selectionGroup = new THREE.Group();
    selectionGroup.visible = false;
    const selRingMesh = new THREE.Mesh(
      trackGeo(new THREE.RingGeometry(0.56, 0.72, 32)),
      trackMat(
        new THREE.MeshBasicMaterial({
          color: '#FFC45C',
          side: THREE.DoubleSide,
          transparent: true,
          opacity: 0.92,
        })
      )
    );
    selRingMesh.rotation.x = -Math.PI / 2;
    selectionGroup.add(selRingMesh);
    scene.add(selectionGroup);

    // Shared geometries for containers & VMs
    const containerGeo = trackGeo(new THREE.BoxGeometry(0.82, 1.0, 0.82));
    const vmCoreGeo = trackGeo(new THREE.OctahedronGeometry(0.52, 0));
    const vmPadGeo = trackGeo(new THREE.CylinderGeometry(0.52, 0.58, 0.16, 6));
    const vmOrbitGeo = trackGeo(new THREE.TorusGeometry(0.68, 0.025, 8, 32));
    const slabMatBase = trackMat(
      new THREE.MeshStandardMaterial({
        color: '#131A22',
        metalness: 0.72,
        roughness: 0.34,
      })
    );

    interface ArcDef {
      curve: THREE.QuadraticBezierCurve3;
      netBps: number;
      isTxHeavy: boolean;
    }
    const arcs: ArcDef[] = [];

    for (const m of members) {
      const mGroup = new THREE.Group();
      mGroup.position.copy(m.center);
      mGroup.rotation.y = m.yaw;
      scene.add(mGroup);

      // Machined gunmetal pedestal slab
      const slabGeo = trackGeo(new THREE.BoxGeometry(m.width, 0.72, m.depth));
      const slab = new THREE.Mesh(slabGeo, slabMatBase);
      slab.position.y = 0.36;
      mGroup.add(slab);

      // Edge wireframe accent (molten orange for leader, cyan for member)
      const edgeGeo = trackGeo(new THREE.EdgesGeometry(slabGeo));
      const edgeMat = trackMat(
        new THREE.LineBasicMaterial({
          color: m.status.toLowerCase() !== 'online' ? '#F87171' : m.isLeader ? '#FF7A1A' : '#22D3EE',
          transparent: true,
          opacity: 0.75,
        })
      );
      const edgeLines = new THREE.LineSegments(edgeGeo, edgeMat);
      edgeLines.position.y = 0.36;
      mGroup.add(edgeLines);

      // Front RAM & ZFS telemetry bars built right onto the monolith face
      const barWidth = m.width - 1.2;
      const ramFrac = m.memTotal > 0 ? Math.max(0.03, Math.min(1, m.memUsed / m.memTotal)) : 0.05;
      const zfsFrac = m.storageTotal > 0 ? Math.max(0.03, Math.min(1, m.storageUsed / m.storageTotal)) : 0.05;

      const trackBarGeo = trackGeo(new THREE.BoxGeometry(barWidth, 0.09, 0.05));
      const trackBarMat = trackMat(new THREE.MeshBasicMaterial({ color: '#1E293B' }));
      const ramBg = new THREE.Mesh(trackBarGeo, trackBarMat);
      ramBg.position.set(0, 0.50, m.depth / 2 + 0.03);
      mGroup.add(ramBg);

      const ramFill = new THREE.Mesh(
        trackGeo(new THREE.BoxGeometry(barWidth * ramFrac, 0.095, 0.06)),
        trackMat(new THREE.MeshBasicMaterial({ color: '#22D3EE' }))
      );
      ramFill.position.set(-barWidth / 2 + (barWidth * ramFrac) / 2, 0.50, m.depth / 2 + 0.035);
      mGroup.add(ramFill);

      const zfsBg = new THREE.Mesh(trackBarGeo, trackBarMat);
      zfsBg.position.set(0, 0.28, m.depth / 2 + 0.03);
      mGroup.add(zfsBg);

      const zfsFill = new THREE.Mesh(
        trackGeo(new THREE.BoxGeometry(barWidth * zfsFrac, 0.095, 0.06)),
        trackMat(new THREE.MeshBasicMaterial({ color: '#FF7A1A' }))
      );
      zfsFill.position.set(-barWidth / 2 + (barWidth * zfsFrac) / 2, 0.28, m.depth / 2 + 0.035);
      mGroup.add(zfsFill);

      // Floating Node Plaque
      if (showLabels) {
        const runningOnMember = m.workloads.filter((w) => w.isRunning).length;
        const statsText = `${m.cpuTotal || '?'}c · ${
          m.memTotal > 0 ? `${Math.round(m.memUsed / 1073741824)}/${Math.round(m.memTotal / 1073741824)}G` : 'RAM n/a'
        } · ${runningOnMember}/${m.workloads.length} UP`;
        const tex = trackTex(
          createPlaqueTexture(
            m.name.toUpperCase(),
            m.isLeader ? '★ DQLITE LEADER' : 'CLUSTER MEMBER',
            statsText,
            m.isLeader,
            m.status.toLowerCase() === 'online'
          )
        );
        const sprite = new THREE.Sprite(
          trackMat(new THREE.SpriteMaterial({ map: tex, transparent: true, depthTest: false }))
        );
        sprite.scale.set(6.4, 1.8, 1);
        sprite.position.set(0, 5.2, -m.depth / 2 - 0.6);
        mGroup.add(sprite);
      }

      // Arrange workloads in a clean rack grid atop the pedestal
      const cols = Math.max(3, Math.min(6, Math.ceil(Math.sqrt(Math.max(1, m.workloads.length) * 1.35))));
      const rows = Math.max(1, Math.ceil(Math.max(1, m.workloads.length) / cols));
      const spacingX = (m.width - 1.6) / Math.max(1, cols);
      const spacingZ = (m.depth - 1.6) / Math.max(1, rows);

      m.workloads.forEach((w, idx) => {
        const col = idx % cols;
        const row = Math.floor(idx / cols);
        const lx = -((cols - 1) * spacingX) / 2 + col * spacingX;
        const lz = -((rows - 1) * spacingZ) / 2 + row * spacingZ;

        // Pick color according to selected colorMode
        let accent: THREE.Color;
        if (colorMode === 'cpu') accent = thermalColorForCPU(w.cpuPct, w.isRunning);
        else if (colorMode === 'memory') accent = colorForMemory(w.memUsed, w.memPct, w.isRunning);
        else if (colorMode === 'network') accent = colorForNetwork(w.netTotalBps, w.isRunning);
        else accent = colorForVLAN(w.networkLabel, w.isRunning, vlanIndexMap);

        // Log-scaled tower height from RAM used (min 0.45 for stopped, up to 3.4 for heavy workloads)
        const memMB = Math.max(1, w.memUsed / (1024 * 1024));
        const towerH = w.isRunning ? Math.max(0.65, Math.min(3.5, 0.45 + Math.log10(memMB) * 0.82)) : 0.34;
        const baseIntensity = w.isRunning ? 0.55 + Math.min(1.4, w.cpuPct / 14) : 0.08;

        const mat = trackMat(
          new THREE.MeshStandardMaterial({
            color: accent,
            emissive: accent,
            emissiveIntensity: baseIntensity,
            metalness: 0.35,
            roughness: 0.28,
            transparent: !w.isRunning,
            opacity: w.isRunning ? 0.96 : 0.45,
          })
        );

        let topWorldPos: THREE.Vector3;

        if (w.inst.workload_kind === 'vm') {
          // KVM Virtual Machine: elevated octagonal crystal + orbiting telemetry ring
          const vmGroup = new THREE.Group();
          vmGroup.position.set(lx, 0.72, lz);
          mGroup.add(vmGroup);

          const pad = new THREE.Mesh(
            vmPadGeo,
            trackMat(new THREE.MeshStandardMaterial({ color: '#1B2430', metalness: 0.8, roughness: 0.3 }))
          );
          pad.position.y = 0.08;
          vmGroup.add(pad);

          const crystal = new THREE.Mesh(vmCoreGeo, mat);
          crystal.position.y = 1.15;
          crystal.userData = { workloadKey: w.key };
          vmGroup.add(crystal);
          pickables.push(crystal);

          const ring = new THREE.Mesh(
            vmOrbitGeo,
            trackMat(
              new THREE.MeshBasicMaterial({
                color: w.isRunning ? '#FF961F' : '#475569',
                transparent: true,
                opacity: w.isRunning ? 0.85 : 0.3,
              })
            )
          );
          ring.position.y = 1.15;
          ring.rotation.x = Math.PI * 0.38;
          vmGroup.add(ring);
          vmRings.push(ring);

          topWorldPos = new THREE.Vector3(lx, 0.72 + 1.55, lz);
          mGroup.localToWorld(topWorldPos);
        } else {
          // Container / OCI: sleek precision monolith tower
          const mesh = new THREE.Mesh(containerGeo, mat);
          mesh.scale.set(1, towerH, 1);
          mesh.position.set(lx, 0.72 + towerH / 2, lz);
          mesh.userData = { workloadKey: w.key };
          mGroup.add(mesh);
          pickables.push(mesh);

          // Crisp glowing wireframe cap outline on running containers
          if (w.isRunning) {
            const capMat = trackMat(
              new THREE.MeshBasicMaterial({
                color: '#F8FAFC',
                transparent: true,
                opacity: 0.45,
              })
            );
            const cap = new THREE.Mesh(trackGeo(new THREE.PlaneGeometry(0.74, 0.74)), capMat);
            cap.rotation.x = -Math.PI / 2;
            cap.position.set(lx, 0.72 + towerH + 0.015, lz);
            mGroup.add(cap);
          }

          topWorldPos = new THREE.Vector3(lx, 0.72 + towerH, lz);
          mGroup.localToWorld(topWorldPos);
        }

        const baseWorldPos = new THREE.Vector3(lx, 0.76, lz);
        mGroup.localToWorld(baseWorldPos);
        workloadPositions.set(w.key, baseWorldPos);

        if (w.isRunning) {
          pulseTargets.push({
            mat,
            baseIntensity,
            speed: 1.4 + Math.min(5.0, w.cpuPct * 0.25),
            phase: (idx * 0.73) % (Math.PI * 2),
          });
        }

        // Traffic arc to central network fabric hub for running instances
        if (showArcs && w.isRunning) {
          const mid = topWorldPos.clone().lerp(hubPos, 0.5);
          mid.y += 2.6 + (idx % 4) * 0.55;
          const curve = new THREE.QuadraticBezierCurve3(topWorldPos, mid, hubPos.clone());
          const pts = curve.getPoints(22);
          const lineGeo = trackGeo(new THREE.BufferGeometry().setFromPoints(pts));
          const isHotNet = w.netTotalBps > 50 * 1024;
          const lineMat = trackMat(
            new THREE.LineBasicMaterial({
              color: isHotNet ? '#FF7A1A' : '#22D3EE',
              transparent: true,
              opacity: isHotNet ? 0.34 : 0.13,
            })
          );
          scene.add(new THREE.Line(lineGeo, lineMat));
          arcs.push({
            curve,
            netBps: w.netTotalBps,
            isTxHeavy: w.netTxBps > w.netRxBps,
          });
        }
      });
    }

    // 4. Animated GPU Traffic Photon Packets streaming along Bézier arcs
    const PACKETS_PER_ARC = 2;
    const totalPackets = arcs.length * PACKETS_PER_ARC;
    let packetGeo: THREE.BufferGeometry | null = null;
    const packetPosArr = new Float32Array(Math.max(1, totalPackets) * 3);
    const packetColArr = new Float32Array(Math.max(1, totalPackets) * 3);
    const packetSizeArr = new Float32Array(Math.max(1, totalPackets));
    const packetSeeds: Array<{ arcIdx: number; offset: number; speed: number; reverse: boolean }> = [];

    if (totalPackets > 0) {
      const txCol = new THREE.Color('#FF8C2E');
      const rxCol = new THREE.Color('#22D3EE');
      for (let i = 0; i < arcs.length; i++) {
        const a = arcs[i];
        const speedBoost = 0.16 + Math.min(0.65, Math.log10(Math.max(1, a.netBps / 512)) * 0.16);
        for (let p = 0; p < PACKETS_PER_ARC; p++) {
          const idx = i * PACKETS_PER_ARC + p;
          const isTx = p % 2 === 0;
          const col = isTx ? txCol : rxCol;
          packetColArr[idx * 3] = col.r;
          packetColArr[idx * 3 + 1] = col.g;
          packetColArr[idx * 3 + 2] = col.b;
          packetSizeArr[idx] = a.netBps > 20 * 1024 ? 1.55 : 1.05;
          packetSeeds.push({
            arcIdx: i,
            offset: (i * 0.19 + p * 0.5) % 1,
            speed: speedBoost * (isTx ? 1.0 : 0.85),
            reverse: !isTx,
          });
        }
      }
      packetGeo = trackGeo(new THREE.BufferGeometry());
      packetGeo.setAttribute('position', new THREE.BufferAttribute(packetPosArr, 3));
      packetGeo.setAttribute('aColor', new THREE.BufferAttribute(packetColArr, 3));
      packetGeo.setAttribute('aSize', new THREE.BufferAttribute(packetSizeArr, 1));
      const packetMat = trackMat(
        new THREE.ShaderMaterial({
          vertexShader: PARTICLE_VS,
          fragmentShader: PARTICLE_FS,
          transparent: true,
          depthWrite: false,
          blending: THREE.AdditiveBlending,
        })
      );
      scene.add(new THREE.Points(packetGeo, packetMat));
    }

    // 5. Ambient Rising Forge Ember Dust (McBros signature perimeter atmosphere)
    const EMBER_COUNT = showEmbers ? 140 : 0;
    let emberGeo: THREE.BufferGeometry | null = null;
    const emberPosArr = new Float32Array(Math.max(1, EMBER_COUNT) * 3);
    const emberMeta: Array<{ r: number; angle: number; speed: number; phase: number }> = [];
    if (EMBER_COUNT > 0) {
      const emberColArr = new Float32Array(EMBER_COUNT * 3);
      const emberSizeArr = new Float32Array(EMBER_COUNT);
      const cOrange = new THREE.Color('#FF6A14');
      const cAmber = new THREE.Color('#FFC45C');
      const cCyan = new THREE.Color('#22D3EE');
      for (let i = 0; i < EMBER_COUNT; i++) {
        const angle = (i / EMBER_COUNT) * Math.PI * 2 + (i % 7) * 0.13;
        const r = 17 + (i % 19) * 1.15;
        emberMeta.push({ r, angle, speed: 0.45 + (i % 11) * 0.12, phase: (i * 0.37) % 1 });
        const col = i % 5 === 0 ? cCyan : i % 2 === 0 ? cOrange : cAmber;
        emberColArr[i * 3] = col.r;
        emberColArr[i * 3 + 1] = col.g;
        emberColArr[i * 3 + 2] = col.b;
        emberSizeArr[i] = 0.8 + (i % 5) * 0.35;
      }
      emberGeo = trackGeo(new THREE.BufferGeometry());
      emberGeo.setAttribute('position', new THREE.BufferAttribute(emberPosArr, 3));
      emberGeo.setAttribute('aColor', new THREE.BufferAttribute(emberColArr, 3));
      emberGeo.setAttribute('aSize', new THREE.BufferAttribute(emberSizeArr, 1));
      const emberMat = trackMat(
        new THREE.ShaderMaterial({
          vertexShader: PARTICLE_VS,
          fragmentShader: PARTICLE_FS,
          transparent: true,
          depthWrite: false,
          blending: THREE.AdditiveBlending,
        })
      );
      scene.add(new THREE.Points(emberGeo, emberMat));
    }

    // Raycaster for hover tooltip & click-to-inspect
    const raycaster = new THREE.Raycaster();
    const pointer = new THREE.Vector2();
    let pointerDownPos = { x: 0, y: 0 };

    const getHitWorkloadKey = (clientX: number, clientY: number): string | null => {
      const rect = renderer.domElement.getBoundingClientRect();
      pointer.x = ((clientX - rect.left) / rect.width) * 2 - 1;
      pointer.y = -((clientY - rect.top) / rect.height) * 2 + 1;
      raycaster.setFromCamera(pointer, camera);
      const hits = raycaster.intersectObjects(pickables, false);
      if (hits.length > 0) {
        return (hits[0].object.userData?.workloadKey as string) || null;
      }
      return null;
    };

    const onPointerMove = (e: PointerEvent) => {
      const key = getHitWorkloadKey(e.clientX, e.clientY);
      if (key) {
        const w = workloadMap.get(key);
        if (w) {
          renderer.domElement.style.cursor = 'pointer';
          const rect = mount.getBoundingClientRect();
          setHoverInfo({ workload: w, x: e.clientX - rect.left, y: e.clientY - rect.top });
          return;
        }
      }
      renderer.domElement.style.cursor = 'grab';
      setHoverInfo(null);
    };

    const onPointerDown = (e: PointerEvent) => {
      pointerDownPos = { x: e.clientX, y: e.clientY };
    };

    const onPointerUp = (e: PointerEvent) => {
      const dx = e.clientX - pointerDownPos.x;
      const dy = e.clientY - pointerDownPos.y;
      if (Math.hypot(dx, dy) > 6) return; // drag orbit, not click
      const key = getHitWorkloadKey(e.clientX, e.clientY);
      if (key) {
        setSelectedKey(key);
        const pos = workloadPositions.get(key);
        if (pos) {
          setAutoOrbit(false);
          cameraGoalRef.current = {
            pos: pos.clone().add(new THREE.Vector3(3.8, 4.4, 5.8)),
            target: pos.clone().add(new THREE.Vector3(0, 0.9, 0)),
          };
        }
      }
    };

    renderer.domElement.addEventListener('pointermove', onPointerMove);
    renderer.domElement.addEventListener('pointerdown', onPointerDown);
    renderer.domElement.addEventListener('pointerup', onPointerUp);

    // ResizeObserver for crisp layout transitions (sidebar collapse, fullscreen, window resize)
    const ro = new ResizeObserver(() => {
      const w = Math.max(1, mount.clientWidth);
      const h = Math.max(1, mount.clientHeight);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      renderer.setSize(w, h);
    });
    ro.observe(mount);

    // Animation loop
    let raf = 0;
    const clock = new THREE.Clock();
    const tmpVec = new THREE.Vector3();

    const animate = () => {
      raf = requestAnimationFrame(animate);
      const elapsed = clock.getElapsedTime();

      floorMat.uniforms.uTime.value = elapsed;

      // Rotate central fabric hub
      outerRing.rotation.z = elapsed * 0.25;
      innerRing.rotation.z = -elapsed * 0.42;
      coreCrystal.rotation.y = elapsed * 0.7;
      coreCrystal.rotation.x = Math.sin(elapsed * 0.6) * 0.25;

      // Rotate VM orbital telemetry rings
      for (const ring of vmRings) {
        ring.rotation.z = elapsed * 1.1;
      }

      // Subtle thermal pulse on active workloads
      for (const p of pulseTargets) {
        p.mat.emissiveIntensity = p.baseIntensity + Math.sin(elapsed * p.speed + p.phase) * 0.16;
      }

      // Update selection reticle
      if (selectedKey && workloadPositions.has(selectedKey)) {
        const sp = workloadPositions.get(selectedKey)!;
        selectionGroup.visible = true;
        selectionGroup.position.set(sp.x, sp.y + 0.03, sp.z);
        const s = 1 + Math.sin(elapsed * 4.2) * 0.1;
        selectionGroup.scale.set(s, 1, s);
      } else {
        selectionGroup.visible = false;
      }

      // Advance traffic packets along Bézier arcs
      if (packetGeo && totalPackets > 0) {
        for (let i = 0; i < packetSeeds.length; i++) {
          const ps = packetSeeds[i];
          let u = (elapsed * ps.speed + ps.offset) % 1;
          if (ps.reverse) u = 1 - u;
          arcs[ps.arcIdx].curve.getPoint(u, tmpVec);
          packetPosArr[i * 3] = tmpVec.x;
          packetPosArr[i * 3 + 1] = tmpVec.y;
          packetPosArr[i * 3 + 2] = tmpVec.z;
        }
        (packetGeo.attributes.position as THREE.BufferAttribute).needsUpdate = true;
      }

      // Advance ambient perimeter embers
      if (emberGeo && EMBER_COUNT > 0) {
        for (let i = 0; i < emberMeta.length; i++) {
          const em = emberMeta[i];
          const life = (elapsed * em.speed * 0.08 + em.phase) % 1;
          const a = em.angle + Math.sin(elapsed * 0.35 + i) * 0.08;
          emberPosArr[i * 3] = Math.cos(a) * em.r;
          emberPosArr[i * 3 + 1] = 0.2 + life * 16.5;
          emberPosArr[i * 3 + 2] = Math.sin(a) * em.r - 1.5;
        }
        (emberGeo.attributes.position as THREE.BufferAttribute).needsUpdate = true;
      }

      // Smooth camera fly-to goal
      if (cameraGoalRef.current) {
        camera.position.lerp(cameraGoalRef.current.pos, 0.085);
        controls.target.lerp(cameraGoalRef.current.target, 0.085);
        if (
          camera.position.distanceTo(cameraGoalRef.current.pos) < 0.08 &&
          controls.target.distanceTo(cameraGoalRef.current.target) < 0.08
        ) {
          cameraGoalRef.current = null;
        }
      }

      controls.autoRotate = autoOrbitRef.current;
      controls.autoRotateSpeed = 0.55;
      controls.update();

      renderer.render(scene, camera);
    };

    animate();

    return () => {
      saveCameraState();
      cancelAnimationFrame(raf);
      ro.disconnect();
      controls.removeEventListener('start', cancelFlyOnInteract);
      controls.removeEventListener('change', saveCameraState);
      controls.dispose();
      renderer.domElement.removeEventListener('pointermove', onPointerMove);
      renderer.domElement.removeEventListener('pointerdown', onPointerDown);
      renderer.domElement.removeEventListener('pointerup', onPointerUp);
      for (const g of geometries) g.dispose();
      for (const m of materials) m.dispose();
      for (const t of textures) t.dispose();
      renderer.dispose();
      if (renderer.domElement.parentNode === mount) {
        mount.removeChild(renderer.domElement);
      }
    };
  }, [currentHostId, members, workloadMap, vlanIndexMap, colorMode, showArcs, showLabels, showEmbers, selectedKey, snapshot?.networks?.length, summaryStats.totalNetBps]);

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
      setTimeout(fetchLiveMetrics, 1500);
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

  if (!snapshot) {
    return (
      <div className="bg-white border border-slate-200 rounded-lg p-8 text-center text-sm text-slate-500">
        No hosts registered yet. Add an Incus host to launch the 3D Cluster Forge visualizer.
      </div>
    );
  }

  return (
    <div
      ref={containerRef}
      className={`relative flex flex-col rounded-xl overflow-hidden border border-slate-700/60 bg-[#06080C] ${
        isFullscreen ? 'h-screen w-screen rounded-none border-0' : 'h-[calc(100vh-8.25rem)] min-h-[560px]'
      }`}
    >
      {/* Top HUD Control Bar */}
      <div className="relative z-20 flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5 bg-[#0B0F14]/90 backdrop-blur-md border-b border-slate-700/50 text-xs">
        <div className="mb-copper-bar absolute bottom-0 left-0 right-0 h-[2px]" />

        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-1.5 font-mono text-[11px] uppercase tracking-wider text-[#22D3EE] font-semibold pr-2 border-r border-slate-700/70">
            <Sparkles className="w-3.5 h-3.5 text-[#FF7A1A]" />
            <span>3D Cluster Forge</span>
          </div>

          {snapshots.length > 1 && (
            <select
              value={snapshot.host.id}
              onChange={(e) => {
                savedCameraRef.current = null;
                cameraGoalRef.current = null;
                setSelectedHostId(e.target.value);
                setSelectedKey(null);
                setMetricsUpdatedAt(null);
              }}
              className="px-2 py-1 text-xs rounded bg-[#13181D] border border-slate-700 text-slate-100"
            >
              {snapshots.map((s) => (
                <option key={s.host.id} value={s.host.id}>
                  {s.host.name}
                </option>
              ))}
            </select>
          )}

          {/* Color Mode Switcher */}
          <div className="flex items-center bg-[#13181D] border border-slate-700/70 rounded-lg p-0.5">
            {(
              [
                ['cpu', 'Thermal CPU'],
                ['memory', 'Memory'],
                ['network', 'Net I/O'],
                ['vlan', 'VLAN / Net'],
              ] as Array<[ColorMode, string]>
            ).map(([mode, label]) => (
              <button
                key={mode}
                onClick={() => setColorMode(mode)}
                className={`px-2 py-0.5 rounded text-[11px] font-medium transition cursor-pointer ${
                  colorMode === mode
                    ? 'bg-[#FF7A1A] text-[#0B0D10] font-semibold'
                    : 'text-slate-300 hover:text-white'
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          {/* Kind & Status Filters */}
          <select
            value={kindFilter}
            onChange={(e) => setKindFilter(e.target.value as KindFilter)}
            className="px-2 py-1 text-[11px] rounded bg-[#13181D] border border-slate-700/70 text-slate-200"
          >
            <option value="all">All Types</option>
            <option value="vm">VMs only</option>
            <option value="container">LXC only</option>
            <option value="oci">OCI only</option>
          </select>

          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value as StatusFilter)}
            className="px-2 py-1 text-[11px] rounded bg-[#13181D] border border-slate-700/70 text-slate-200"
          >
            <option value="all">All States</option>
            <option value="running">Running</option>
            <option value="stopped">Stopped</option>
          </select>

          <div className="relative">
            <Search className="w-3 h-3 text-slate-400 absolute left-2 top-2" />
            <input
              type="search"
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              placeholder="Filter workload / IP..."
              className="w-36 pl-6 pr-2 py-1 text-[11px] rounded bg-[#13181D] border border-slate-700/70 text-slate-100 placeholder-slate-500"
            />
          </div>
        </div>

        {/* Right Controls: Toggles & Fullscreen */}
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            onClick={() => setShowArcs((v) => !v)}
            className={`px-2 py-1 rounded text-[11px] border transition cursor-pointer ${
              showArcs
                ? 'bg-[#22D3EE]/15 text-[#22D3EE] border-[#22D3EE]/40'
                : 'bg-[#13181D] text-slate-400 border-slate-700/70'
            }`}
            title="Toggle animated network traffic arcs"
          >
            Arcs
          </button>
          <button
            onClick={() => setShowLabels((v) => !v)}
            className={`px-2 py-1 rounded text-[11px] border transition cursor-pointer ${
              showLabels
                ? 'bg-[#22D3EE]/15 text-[#22D3EE] border-[#22D3EE]/40'
                : 'bg-[#13181D] text-slate-400 border-slate-700/70'
            }`}
            title="Toggle floating node plaques"
          >
            Labels
          </button>
          <button
            onClick={() => setShowEmbers((v) => !v)}
            className={`px-2 py-1 rounded text-[11px] border flex items-center gap-1 transition cursor-pointer ${
              showEmbers
                ? 'bg-[#FF7A1A]/15 text-[#FFA23A] border-[#FF7A1A]/40'
                : 'bg-[#13181D] text-slate-400 border-slate-700/70'
            }`}
            title="Toggle ambient forge embers"
          >
            <Flame className="w-3 h-3" /> Embers
          </button>
          <button
            onClick={() => setAutoOrbit((v) => !v)}
            className={`px-2 py-1 rounded text-[11px] border flex items-center gap-1 transition cursor-pointer ${
              autoOrbit
                ? 'bg-[#FF7A1A]/20 text-[#FFA23A] border-[#FF7A1A]/50'
                : 'bg-[#13181D] text-slate-300 border-slate-700/70 hover:text-white'
            }`}
            title="Slow NOC orbit camera"
          >
            <RotateCw className="w-3 h-3" /> Orbit
          </button>
          <button
            onClick={() => {
              onRefresh();
              fetchLiveMetrics();
            }}
            className="p-1.5 rounded bg-[#13181D] border border-slate-700/70 text-slate-300 hover:text-white cursor-pointer"
            title="Refresh live telemetry"
          >
            <RefreshCw className="w-3.5 h-3.5" />
          </button>
          <button
            onClick={toggleFullscreen}
            className="p-1.5 rounded bg-[#13181D] border border-slate-700/70 text-slate-300 hover:text-[#22D3EE] cursor-pointer"
            title={isFullscreen ? 'Exit NOC Fullscreen' : 'NOC Fullscreen Mode'}
          >
            {isFullscreen ? <Minimize2 className="w-3.5 h-3.5" /> : <Maximize2 className="w-3.5 h-3.5" />}
          </button>
        </div>
      </div>

      {/* Main 3D WebGL Viewport */}
      <div className="relative flex-1 min-h-0">
        <div ref={mountRef} className="w-full h-full" />

        {/* Top-left Camera Presets + Live Fleet Summary Pills */}
        <div className="absolute top-3 left-3 z-10 flex flex-col gap-2 pointer-events-none">
          <div className="flex flex-wrap items-center gap-1.5 pointer-events-auto">
            <button
              onClick={flyToOverview}
              className="px-2.5 py-1 rounded-lg text-[11px] font-mono bg-[#0E1216]/85 backdrop-blur border border-slate-600/50 text-slate-200 hover:border-[#22D3EE] hover:text-white flex items-center gap-1 cursor-pointer"
            >
              <RotateCcw className="w-3 h-3 text-[#22D3EE]" /> Overview
            </button>
            <button
              onClick={flyToTopDown}
              className="px-2.5 py-1 rounded-lg text-[11px] font-mono bg-[#0E1216]/85 backdrop-blur border border-slate-600/50 text-slate-200 hover:border-[#22D3EE] hover:text-white cursor-pointer"
            >
              Top-Down
            </button>
            {members.map((m) => (
              <button
                key={m.name}
                onClick={() => flyToMember(m)}
                className="px-2.5 py-1 rounded-lg text-[11px] font-mono bg-[#0E1216]/85 backdrop-blur border border-slate-600/50 text-slate-200 hover:border-[#FF7A1A] hover:text-white flex items-center gap-1 cursor-pointer"
              >
                <Server className={`w-3 h-3 ${m.isLeader ? 'text-[#FF7A1A]' : 'text-[#22D3EE]'}`} />
                {m.name}
              </button>
            ))}
          </div>

          <div className="inline-flex flex-wrap items-center gap-3 px-3 py-1.5 rounded-lg bg-[#0B0F14]/80 backdrop-blur border border-slate-700/50 text-[11px] font-mono text-slate-300">
            <span>
              <strong className="text-[#22D3EE]">{summaryStats.running}</strong>/{summaryStats.total} UP
            </span>
            <span className="text-slate-600">·</span>
            <span>
              <strong className="text-[#FF7A1A]">{summaryStats.vms}</strong> VM
            </span>
            <span className="text-slate-600">·</span>
            <span>
              FABRIC <strong className="text-slate-100">{formatBps(summaryStats.totalNetBps)}</strong>
            </span>
            {summaryStats.hottest && (
              <>
                <span className="text-slate-600">·</span>
                <span>
                  HOTTEST{' '}
                  <strong className="text-[#FFA23A]">
                    {summaryStats.hottest.inst.name} ({summaryStats.hottest.cpuPct.toFixed(1)}%)
                  </strong>
                </span>
              </>
            )}
          </div>
        </div>

        {/* Bottom-left Legend */}
        <div className="absolute bottom-3 left-3 z-10 px-3 py-2 rounded-lg bg-[#0B0F14]/82 backdrop-blur border border-slate-700/50 text-[10px] font-mono text-slate-300 flex flex-wrap items-center gap-3 pointer-events-none">
          <span className="text-slate-400">HEIGHT = RAM</span>
          <span className="text-slate-600">|</span>
          {colorMode === 'cpu' && (
            <span className="flex items-center gap-1.5">
              <span>CPU:</span>
              <span className="w-2.5 h-2.5 rounded-sm bg-[#22D3EE]" /> Idle
              <span className="w-2.5 h-2.5 rounded-sm bg-[#FFC45C]" /> Warm
              <span className="w-2.5 h-2.5 rounded-sm bg-[#FF4D0A]" /> Hot
            </span>
          )}
          {colorMode === 'memory' && (
            <span className="flex items-center gap-1.5">
              <span>RAM:</span>
              <span className="w-2.5 h-2.5 rounded-sm bg-[#1D4ED8]" /> Low
              <span className="w-2.5 h-2.5 rounded-sm bg-[#22D3EE]" /> Mid
              <span className="w-2.5 h-2.5 rounded-sm bg-[#FF5A0F]" /> Heavy
            </span>
          )}
          {colorMode === 'network' && (
            <span className="flex items-center gap-1.5">
              <span>NET:</span>
              <span className="w-2.5 h-2.5 rounded-sm bg-[#22D3EE]" /> RX/Active
              <span className="w-2.5 h-2.5 rounded-sm bg-[#FF7A1A]" /> TX/Heavy
            </span>
          )}
          {colorMode === 'vlan' && (
            <span className="flex items-center gap-2">
              {Array.from(vlanIndexMap.entries())
                .slice(0, 5)
                .map(([label, idx]) => (
                  <span key={label} className="inline-flex items-center gap-1">
                    <span
                      className="w-2.5 h-2.5 rounded-sm"
                      style={{ backgroundColor: VLAN_PALETTE[idx % VLAN_PALETTE.length] }}
                    />
                    {label}
                  </span>
                ))}
            </span>
          )}
          <span className="text-slate-600">|</span>
          <span>DRAG ORBIT · SCROLL ZOOM · CLICK INSPECT</span>
          {metricsUpdatedAt && (
            <span className="text-slate-500">· LIVE {metricsUpdatedAt.toLocaleTimeString()}</span>
          )}
        </div>

        {/* Floating Cursor Hover Tooltip */}
        {hoverInfo && (!selectedWorkload || selectedWorkload.key !== hoverInfo.workload.key) && (
          <div
            className="absolute z-30 pointer-events-none px-3 py-2 rounded-lg bg-[#0B0F14]/92 backdrop-blur-md border border-[#22D3EE]/40 shadow-2xl text-xs min-w-[210px]"
            style={{
              left: Math.min(hoverInfo.x + 16, (mountRef.current?.clientWidth || 600) - 240),
              top: Math.max(12, hoverInfo.y - 12),
            }}
          >
            <div className="flex items-center justify-between gap-2 font-semibold text-white">
              <span className="flex items-center gap-1.5">
                {hoverInfo.workload.inst.workload_kind === 'vm' ? (
                  <Monitor className="w-3.5 h-3.5 text-[#FF7A1A]" />
                ) : hoverInfo.workload.inst.workload_kind === 'oci' ? (
                  <Box className="w-3.5 h-3.5 text-[#22D3EE]" />
                ) : (
                  <Layers className="w-3.5 h-3.5 text-[#22D3EE]" />
                )}
                {hoverInfo.workload.inst.name}
              </span>
              <span
                className={`text-[10px] font-mono px-1.5 py-0.5 rounded ${
                  hoverInfo.workload.isRunning ? 'bg-[#22D3EE]/20 text-[#22D3EE]' : 'bg-slate-700 text-slate-300'
                }`}
              >
                {hoverInfo.workload.inst.status}
              </span>
            </div>
            <div className="text-[10px] font-mono text-slate-400 mt-0.5">
              {hoverInfo.workload.member} · {hoverInfo.workload.primaryIP || hoverInfo.workload.networkLabel}
            </div>
            <div className="grid grid-cols-3 gap-2 mt-2 pt-1.5 border-t border-slate-700/60 font-mono text-[10px]">
              <div>
                <div className="text-slate-500">CPU</div>
                <div className="text-[#FFA23A] font-semibold">{hoverInfo.workload.cpuPct.toFixed(1)}%</div>
              </div>
              <div>
                <div className="text-slate-500">RAM</div>
                <div className="text-[#22D3EE] font-semibold">{formatBytes(hoverInfo.workload.memUsed)}</div>
              </div>
              <div>
                <div className="text-slate-500">NET</div>
                <div className="text-slate-200 font-semibold">{formatBps(hoverInfo.workload.netTotalBps)}</div>
              </div>
            </div>
          </div>
        )}

        {/* Right Frosted-Glass Click-to-Inspect Drawer */}
        {selectedWorkload && (
          <div className="absolute top-3 right-3 bottom-3 z-20 w-80 max-w-[calc(100%-1.5rem)] rounded-xl bg-[#0B0F14]/90 backdrop-blur-xl border border-slate-600/50 shadow-2xl flex flex-col overflow-hidden">
            <div className="relative px-4 py-3 bg-[#0E1216]/90 border-b border-slate-700/60 flex items-start justify-between gap-2">
              <div className="mb-copper-bar absolute bottom-0 left-0 right-0 h-[2px]" />
              <div className="min-w-0">
                <div className="flex items-center gap-1.5">
                  {selectedWorkload.inst.workload_kind === 'vm' ? (
                    <Monitor className="w-4 h-4 text-[#FF7A1A] shrink-0" />
                  ) : selectedWorkload.inst.workload_kind === 'oci' ? (
                    <Box className="w-4 h-4 text-[#22D3EE] shrink-0" />
                  ) : (
                    <Layers className="w-4 h-4 text-[#22D3EE] shrink-0" />
                  )}
                  <h3 className="font-bold text-sm text-white truncate">{selectedWorkload.inst.name}</h3>
                </div>
                <div className="text-[11px] font-mono text-slate-400 mt-0.5 flex items-center gap-1.5">
                  <span className="text-[#22D3EE]">{selectedWorkload.member}</span>
                  <span>·</span>
                  <span>{selectedWorkload.inst.workload_kind.toUpperCase()}</span>
                  <span>·</span>
                  <span>{selectedWorkload.inst.project}</span>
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
              {/* Live Telemetry Cards */}
              <div className="grid grid-cols-2 gap-2 font-mono">
                <div className="p-2.5 rounded-lg bg-[#13181D] border border-slate-700/60">
                  <div className="text-[10px] text-slate-400 flex items-center gap-1">
                    <Cpu className="w-3 h-3 text-[#FF7A1A]" /> LIVE CPU
                  </div>
                  <div className="text-lg font-bold text-[#FFA23A] mt-0.5">
                    {selectedWorkload.cpuPct.toFixed(2)}%
                  </div>
                </div>
                <div className="p-2.5 rounded-lg bg-[#13181D] border border-slate-700/60">
                  <div className="text-[10px] text-slate-400 flex items-center gap-1">
                    <HardDrive className="w-3 h-3 text-[#22D3EE]" /> MEMORY
                  </div>
                  <div className="text-lg font-bold text-[#22D3EE] mt-0.5">
                    {formatBytes(selectedWorkload.memUsed)}
                  </div>
                  {selectedWorkload.memLimit > 0 && (
                    <div className="text-[10px] text-slate-500">
                      of {formatBytes(selectedWorkload.memLimit)} ({selectedWorkload.memPct.toFixed(0)}%)
                    </div>
                  )}
                </div>
                <div className="p-2.5 rounded-lg bg-[#13181D] border border-slate-700/60">
                  <div className="text-[10px] text-slate-400 flex items-center gap-1">
                    <NetworkIcon className="w-3 h-3 text-[#22D3EE]" /> NET RX / TX
                  </div>
                  <div className="text-[11px] font-semibold text-[#22D3EE] mt-1">
                    ↓ {formatBps(selectedWorkload.netRxBps)}
                  </div>
                  <div className="text-[11px] font-semibold text-[#FFA23A]">
                    ↑ {formatBps(selectedWorkload.netTxBps)}
                  </div>
                </div>
                <div className="p-2.5 rounded-lg bg-[#13181D] border border-slate-700/60">
                  <div className="text-[10px] text-slate-400 flex items-center gap-1">
                    <HardDrive className="w-3 h-3 text-slate-400" /> DISK I/O
                  </div>
                  <div className="text-[11px] font-semibold text-slate-200 mt-1">
                    R {formatBps(selectedWorkload.diskReadBps)}
                  </div>
                  <div className="text-[11px] font-semibold text-slate-300">
                    W {formatBps(selectedWorkload.diskWriteBps)}
                  </div>
                </div>
              </div>

              {/* Metadata */}
              <div className="space-y-1.5 text-[11px] bg-[#13181D]/80 border border-slate-700/50 rounded-lg p-3">
                <div className="flex justify-between">
                  <span className="text-slate-400">Status</span>
                  <span
                    className={`font-mono font-semibold ${
                      selectedWorkload.isRunning ? 'text-[#22D3EE]' : 'text-slate-400'
                    }`}
                  >
                    {selectedWorkload.inst.status}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-400">Primary IP</span>
                  <span className="font-mono text-slate-200">{selectedWorkload.primaryIP || '—'}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-400">Bridge / VLAN</span>
                  <span className="font-mono text-slate-200">{selectedWorkload.networkLabel}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-400">Architecture</span>
                  <span className="font-mono text-slate-200">{selectedWorkload.inst.architecture || 'x86_64'}</span>
                </div>
                {selectedWorkload.inst.state?.processes ? (
                  <div className="flex justify-between">
                    <span className="text-slate-400">Processes</span>
                    <span className="font-mono text-slate-200">{selectedWorkload.inst.state.processes}</span>
                  </div>
                ) : null}
              </div>

              {/* Direct Console & Details Actions */}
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
                <div className="pt-2 border-t border-slate-700/60 space-y-2">
                  <div className="text-[10px] font-mono uppercase tracking-wider text-slate-400">
                    Power Controls
                  </div>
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
    </div>
  );
};
