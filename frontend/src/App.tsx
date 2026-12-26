import React, { Suspense, lazy, useEffect, useMemo, useRef, useState } from 'react';
import {
  Server,
  Layers,
  HardDrive,
  Network as NetworkIcon,
  Search,
  LogOut,
  LayoutDashboard,
  Users,
  FileText,
  Settings,
  Box,
  Monitor,
  ChevronRight,
  ChevronDown,
  RefreshCw,
  GitBranch,
  Bell,
  Tag,
  Activity,
  Plug,
  Moon,
  Sun,
  Shield,
  Building2,
  PanelLeftClose,
  PanelLeftOpen,
  Sparkles,
} from 'lucide-react';
import { api, formatBytes, formatRelativeTime, UNAUTHORIZED_EVENT } from './api';
import type { AlertEvent, HostSnapshot, Instance, TaskRecord, User } from './types';
import { AuthScreen } from './components/AuthScreen';
import { TasksDock, type LiveIncusEvent } from './components/TasksDock';
import { TotpSettingsModal } from './components/TotpSettingsModal';
import { CommandPalette } from './components/CommandPalette';
import { McBrosBrand } from './components/McBrosBrand';

const HostDetail = lazy(() => import('./components/HostDetail').then((m) => ({ default: m.HostDetail })));
const InstanceDetail = lazy(() => import('./components/InstanceDetail').then((m) => ({ default: m.InstanceDetail })));
const AdminViews = lazy(() => import('./components/AdminViews').then((m) => ({ default: m.AdminViews })));
const TopologyView = lazy(() => import('./components/TopologyView').then((m) => ({ default: m.TopologyView })));
const ClusterVisualizer3D = lazy(() =>
  import('./components/ClusterVisualizer3D').then((m) => ({ default: m.ClusterVisualizer3D }))
);
const ArchitectureDiagram = lazy(() =>
  import('./components/ArchitectureDiagram').then((m) => ({ default: m.ArchitectureDiagram }))
);
const OCIAppsView = lazy(() => import('./components/OCIAppsView').then((m) => ({ default: m.OCIAppsView })));
const AlertsView = lazy(() => import('./components/AlertsView').then((m) => ({ default: m.AlertsView })));
const ReplicationView = lazy(() => import('./components/ReplicationView').then((m) => ({ default: m.ReplicationView })));
const TagsView = lazy(() => import('./components/TagsView').then((m) => ({ default: m.TagsView })));
const OpsCenterView = lazy(() => import('./components/OpsCenterView').then((m) => ({ default: m.OpsCenterView })));
const IntegrationsView = lazy(() => import('./components/IntegrationsView').then((m) => ({ default: m.IntegrationsView })));
const TenantsAdminView = lazy(() => import('./components/TenantsAdminView').then((m) => ({ default: m.TenantsAdminView })));
const TenantSelfServicePortal = lazy(() =>
  import('./components/TenantSelfServicePortal').then((m) => ({ default: m.TenantSelfServicePortal }))
);

type SidebarView = 'hosts' | 'workloads' | 'storage' | 'networks';
type InstanceTab = 'summary' | 'monitor' | 'snapshots' | 'console' | 'files' | 'configure';
type MainRoute =
  | { kind: 'overview' }
  | { kind: 'architecture'; hostId?: string }
  | { kind: 'visualizer'; hostId?: string }
  | { kind: 'topology'; hostId?: string }
  | { kind: 'oci' }
  | { kind: 'replication' }
  | { kind: 'tags' }
  | { kind: 'ops' }
  | { kind: 'integrations' }
  | { kind: 'alerts'; tab?: 'alerts' | 'notifications' }
  | { kind: 'host'; hostId: string }
  | { kind: 'instance'; hostId: string; project: string; name: string; tab?: InstanceTab }
  | { kind: 'tenants' }
  | { kind: 'admin'; section: 'hosts' | 'users' | 'audit' };

function parseHashRoute(hash: string): MainRoute {
  const clean = hash.replace(/^#\/?/, '');
  if (!clean || clean === 'overview') return { kind: 'overview' };
  const [pathPart, queryPart] = clean.split('?');
  const segs = pathPart.split('/').map((s) => decodeURIComponent(s));
  const qs = new URLSearchParams(queryPart || '');
  switch (segs[0]) {
    case 'architecture':
      return { kind: 'architecture', hostId: segs[1] || undefined };
    case 'visualizer':
      return { kind: 'visualizer', hostId: segs[1] || undefined };
    case 'topology':
      return { kind: 'topology', hostId: segs[1] || undefined };
    case 'oci':
      return { kind: 'oci' };
    case 'replication':
      return { kind: 'replication' };
    case 'tags':
      return { kind: 'tags' };
    case 'ops':
      return { kind: 'ops' };
    case 'integrations':
      return { kind: 'integrations' };
    case 'alerts':
      return { kind: 'alerts', tab: qs.get('tab') === 'notifications' ? 'notifications' : 'alerts' };
    case 'tenants':
      return { kind: 'tenants' };
    case 'host':
      return segs[1] ? { kind: 'host', hostId: segs[1] } : { kind: 'overview' };
    case 'instance':
      if (segs[1] && segs[2] && segs[3]) {
        const t = qs.get('tab') as InstanceTab | null;
        return { kind: 'instance', hostId: segs[1], project: segs[2], name: segs[3], tab: t || undefined };
      }
      return { kind: 'overview' };
    case 'admin':
      if (segs[1] === 'users' || segs[1] === 'audit' || segs[1] === 'hosts') {
        return { kind: 'admin', section: segs[1] };
      }
      return { kind: 'admin', section: 'hosts' };
    default:
      return { kind: 'overview' };
  }
}

function encodeHashRoute(r: MainRoute): string {
  switch (r.kind) {
    case 'overview':
      return '#/overview';
    case 'architecture':
      return r.hostId ? `#/architecture/${encodeURIComponent(r.hostId)}` : '#/architecture';
    case 'visualizer':
      return r.hostId ? `#/visualizer/${encodeURIComponent(r.hostId)}` : '#/visualizer';
    case 'topology':
      return r.hostId ? `#/topology/${encodeURIComponent(r.hostId)}` : '#/topology';
    case 'oci':
      return '#/oci';
    case 'replication':
      return '#/replication';
    case 'tags':
      return '#/tags';
    case 'ops':
      return '#/ops';
    case 'integrations':
      return '#/integrations';
    case 'alerts':
      return r.tab === 'notifications' ? '#/alerts?tab=notifications' : '#/alerts';
    case 'tenants':
      return '#/tenants';
    case 'host':
      return `#/host/${encodeURIComponent(r.hostId)}`;
    case 'instance':
      return `#/instance/${encodeURIComponent(r.hostId)}/${encodeURIComponent(r.project || 'default')}/${encodeURIComponent(r.name)}${r.tab ? `?tab=${encodeURIComponent(r.tab)}` : ''}`;
    case 'admin':
      return `#/admin/${r.section}`;
  }
}

const ViewFallback: React.FC = () => (
  <div className="bg-white border border-slate-200 rounded-lg p-8 text-center text-xs font-mono text-slate-500">
    Loading view...
  </div>
);

export function App() {
  const [authReady, setAuthReady] = useState(false);
  const [setupRequired, setSetupRequired] = useState(false);
  const [oidcEnabled, setOidcEnabled] = useState(false);
  const [oidcProviderName, setOidcProviderName] = useState('');
  const [user, setUser] = useState<User | null>(null);
  const [darkMode, setDarkMode] = useState<boolean>(() => {
    try {
      const saved = localStorage.getItem('incuscenter_theme');
      return saved ? saved === 'dark' : true;
    } catch {
      return true;
    }
  });

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', darkMode ? 'dark' : 'light');
    try {
      localStorage.setItem('incuscenter_theme', darkMode ? 'dark' : 'light');
    } catch {
      /* ignore */
    }
  }, [darkMode]);

  const [snapshots, setSnapshots] = useState<HostSnapshot[]>([]);
  const [tasks, setTasks] = useState<TaskRecord[]>([]);
  const [alertEvents, setAlertEvents] = useState<AlertEvent[]>([]);
  const [generatedAt, setGeneratedAt] = useState<string>('');
  const [sidebarView, setSidebarView] = useState<SidebarView>('hosts');
  const [sidebarCollapsed, setSidebarCollapsed] = useState<boolean>(() => {
    try {
      return localStorage.getItem('incuscenter_sidebar_collapsed') === '1';
    } catch {
      return false;
    }
  });
  const [route, setRoute] = useState<MainRoute>(() => parseHashRoute(window.location.hash));
  const [search, setSearch] = useState('');
  const [expandedHosts, setExpandedHosts] = useState<Record<string, boolean>>({});
  const [cmdOpen, setCmdOpen] = useState(false);
  const [totpOpen, setTotpOpen] = useState(false);
  const [unreadNotifs, setUnreadNotifs] = useState(0);
  const [bellOpen, setBellOpen] = useState(false);
  const bellRef = useRef<HTMLDivElement>(null);
  const [pollError, setPollError] = useState('');
  const [sseConnected, setSseConnected] = useState(false);
  const [liveEvents, setLiveEvents] = useState<LiveIncusEvent[]>([]);
  const [recentNotifs, setRecentNotifs] = useState<
    Array<{ id: string; severity: string; title: string; message: string; is_read: boolean; created_at: string }>
  >([]);

  // Persist URL hash routing so page refreshes preserve the active host/instance/view
  useEffect(() => {
    const nextHash = encodeHashRoute(route);
    if (window.location.hash !== nextHash) {
      window.history.replaceState(null, '', nextHash);
    }
  }, [route]);

  useEffect(() => {
    const onHashChange = () => setRoute(parseHashRoute(window.location.hash));
    window.addEventListener('hashchange', onHashChange);
    return () => window.removeEventListener('hashchange', onHashChange);
  }, []);

  useEffect(() => {
    try {
      localStorage.setItem('incuscenter_sidebar_collapsed', sidebarCollapsed ? '1' : '0');
    } catch {
      /* ignore */
    }
  }, [sidebarCollapsed]);

  // Close notification bell dropdown on outside click or Escape key
  useEffect(() => {
    if (!bellOpen) return;
    const onMouseDown = (e: MouseEvent) => {
      if (bellRef.current && !bellRef.current.contains(e.target as Node)) {
        setBellOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setBellOpen(false);
    };
    document.addEventListener('mousedown', onMouseDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onMouseDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [bellOpen]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setCmdOpen((o) => !o);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const loadAuth = async () => {
    try {
      const st = await api.authStatus();
      setSetupRequired(st.setup_required);
      setOidcEnabled(Boolean(st.oidc_enabled));
      setOidcProviderName(st.oidc_provider_name || '');
      setUser(st.authenticated && st.user ? st.user : null);
    } finally {
      setAuthReady(true);
    }
  };

  const loadData = async () => {
    try {
      const [inv, tRes, aRes, nRes] = await Promise.all([
        api.inventory(),
        api.tasks(40),
        api.alertEvents(),
        api.notificationInbox({ limit: 6 }).catch(() => ({ notifications: [], unread_count: 0 })),
      ]);
      setSnapshots(inv.hosts || []);
      setGeneratedAt(inv.generated_at);
      setTasks(tRes.tasks || []);
      setAlertEvents(aRes.events || []);
      setUnreadNotifs(nRes.unread_count || 0);
      setRecentNotifs(nRes.notifications || []);
      setExpandedHosts((prev) => {
        const next = { ...prev };
        for (const s of inv.hosts || []) {
          if (next[s.host.id] === undefined) next[s.host.id] = true;
        }
        return next;
      });
      setPollError('');
    } catch (err) {
      setPollError(err instanceof Error ? err.message : 'Failed to refresh inventory');
    }
  };

  useEffect(() => {
    loadAuth();
  }, []);

  useEffect(() => {
    const onUnauthorized = () => {
      setUser(null);
      setSseConnected(false);
    };
    window.addEventListener(UNAUTHORIZED_EVENT, onUnauthorized);
    return () => window.removeEventListener(UNAUTHORIZED_EVENT, onUnauthorized);
  }, []);

  useEffect(() => {
    if (!user) return;
    if (user.role === 'tenant_admin' || user.role === 'tenant_user') return;
    loadData();
    const timer = setInterval(loadData, 15000);

    // Unified realtime SSE stream (named events: 'connected' and 'incus') shared with TasksDock
    let es: EventSource | null = null;
    let debounceTimer: ReturnType<typeof setTimeout> | null = null;
    try {
      es = new EventSource('/api/v1/events/stream', { withCredentials: true });
      es.addEventListener('connected', () => setSseConnected(true));
      es.addEventListener('incus', (msg) => {
        try {
          const ev = JSON.parse((msg as MessageEvent).data || '{}');
          const meta = ev.metadata || {};
          const entry: LiveIncusEvent = {
            id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
            ts: ev.timestamp || new Date().toISOString(),
            host_name: ev.host_name || ev.host_id || 'host',
            type: ev.type || 'event',
            action: meta.action || meta.class || meta.description || ev.type || 'update',
            source:
              meta.source ||
              (Array.isArray(meta.resources?.instances) ? meta.resources.instances[0] : '') ||
              ev.project ||
              '—',
          };
          setLiveEvents((prev) => [entry, ...prev].slice(0, 100));
        } catch {
          /* ignore malformed event */
        }
        if (debounceTimer) clearTimeout(debounceTimer);
        debounceTimer = setTimeout(() => {
          loadData();
        }, 1500);
      });
      es.onerror = () => setSseConnected(false);
    } catch {
      /* ignore if SSE unsupported */
    }

    return () => {
      clearInterval(timer);
      if (debounceTimer) clearTimeout(debounceTimer);
      setSseConnected(false);
      es?.close();
    };
  }, [user]);

  const query = search.trim().toLowerCase();

  const totals = useMemo(() => {
    let hostsOnline = 0;
    let totalInstances = 0;
    let runningInstances = 0;
    let vms = 0;
    let lxcs = 0;
    let ocis = 0;
    let totalCPUs = 0;
    let memUsed = 0;
    let memTotal = 0;
    let storageUsed = 0;
    let storageTotal = 0;

    for (const s of snapshots) {
      if (s.host.status === 'online') hostsOnline++;
      totalCPUs += s.resources?.cpu.total || 0;
      memUsed += s.resources?.memory.used || 0;
      memTotal += s.resources?.memory.total || 0;
      for (const p of s.storage_pools) {
        storageUsed += p.space_used_bytes || 0;
        storageTotal += p.space_total_bytes || 0;
      }
      for (const inst of s.instances) {
        totalInstances++;
        if (inst.status === 'Running') runningInstances++;
        if (inst.workload_kind === 'vm') vms++;
        else if (inst.workload_kind === 'oci') ocis++;
        else lxcs++;
      }
    }
    return {
      hostsOnline,
      totalHosts: snapshots.length,
      totalInstances,
      runningInstances,
      vms,
      lxcs,
      ocis,
      totalCPUs,
      memUsed,
      memTotal,
      storageUsed,
      storageTotal,
    };
  }, [snapshots]);

  const filteredInstances = useMemo(() => {
    const list: Array<{ snapshot: HostSnapshot; inst: Instance }> = [];
    for (const s of snapshots) {
      for (const inst of s.instances) {
        if (!query) {
          list.push({ snapshot: s, inst });
          continue;
        }
        const ips = Object.values(inst.state?.network ?? {})
          .flatMap((n) => n.addresses || [])
          .map((a) => a.address)
          .join(' ');
        const hay = `${s.host.name} ${inst.name} ${inst.location || ''} ${inst.project} ${inst.workload_kind} ${inst.description} ${ips}`.toLowerCase();
        if (hay.includes(query)) list.push({ snapshot: s, inst });
      }
    }
    return list;
  }, [snapshots, query]);

  if (!authReady) {
    return (
      <div className="min-h-screen bg-[#1B1B1B] text-[#eeeeee] flex items-center justify-center text-sm font-mono">
        Initializing IncusCenter...
      </div>
    );
  }

  if (!user) {
    return (
      <AuthScreen
        setupRequired={setupRequired}
        oidcEnabled={oidcEnabled}
        oidcProviderName={oidcProviderName}
        onAuthenticated={(u) => {
          setUser(u);
          setSetupRequired(false);
        }}
      />
    );
  }

  if (user.role === 'tenant_admin' || user.role === 'tenant_user') {
    return (
      <Suspense fallback={<ViewFallback />}>
        <TenantSelfServicePortal
          user={user}
          darkMode={darkMode}
          onToggleDarkMode={() => setDarkMode((d) => !d)}
          onUserUpdated={(u) => setUser(u)}
          onLogout={async () => {
            await api.logout();
            setUser(null);
          }}
        />
      </Suspense>
    );
  }

  const activeHostSnap =
    route.kind === 'host' || route.kind === 'instance'
      ? snapshots.find((s) => s.host.id === route.hostId)
      : undefined;

  const activeInstance =
    route.kind === 'instance' && activeHostSnap
      ? activeHostSnap.instances.find((i) => i.name === route.name && i.project === route.project)
      : undefined;

  return (
    <div className="h-screen flex flex-col overflow-hidden bg-slate-100">
      {/* Topbar (McBros Forged-Steel & Copper-Bar Control Plane Chrome) */}
      <header className="relative h-12 bg-[#0E1216] text-[#F4F7FA] px-4 flex items-center justify-between shrink-0 border-b border-slate-500/20">
        <div className="mb-copper-bar absolute bottom-0 left-0 right-0 h-[2px]" />
        <div className="flex items-center gap-3">
          <button
            onClick={() => setSidebarCollapsed((c) => !c)}
            title={sidebarCollapsed ? 'Expand inventory sidebar' : 'Collapse inventory sidebar'}
            className="p-1.5 rounded-lg hover:bg-[#1B2229] text-slate-300 hover:text-white transition cursor-pointer"
          >
            {sidebarCollapsed ? <PanelLeftOpen className="w-4 h-4" /> : <PanelLeftClose className="w-4 h-4" />}
          </button>
          <button
            onClick={() => setRoute({ kind: 'overview' })}
            className="flex items-center gap-2.5 font-semibold tracking-tight text-sm hover:opacity-90 transition cursor-pointer"
          >
            <McBrosBrand height={22} subtitle="iCenter" />
          </button>

          <div className="relative w-64 md:w-80">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-2" />
            <input
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search hosts, instances, IPs, OCI..."
              className="w-full pl-8 pr-14 py-1 text-xs bg-[#13181D] border border-slate-500/25 rounded-lg text-[#F4F7FA] placeholder-slate-400 focus:outline-none focus:border-[#22D3EE]"
            />
            <button
              type="button"
              onClick={() => setCmdOpen(true)}
              title="Open Command Palette (Ctrl+K)"
              className="absolute right-1.5 top-1 px-1.5 py-0.5 text-[10px] font-mono bg-[#0B0D10] border border-slate-500/25 rounded text-slate-300 hover:text-white hover:border-[#22D3EE] cursor-pointer"
            >
              Ctrl K
            </button>
          </div>
        </div>

        <div className="flex items-center gap-3 text-xs">
          <span className="hidden md:inline text-slate-400 font-mono text-[11px]">
            Inventory: {formatRelativeTime(generatedAt)}
          </span>
          <div className="relative" ref={bellRef}>
            <button
              onClick={() => setBellOpen((b) => !b)}
              title="Notifications Inbox"
              className="relative p-1.5 rounded-lg hover:bg-[#1B2229] text-slate-300 hover:text-white transition cursor-pointer"
            >
              <Bell className="w-3.5 h-3.5" />
              {unreadNotifs > 0 && (
                <span className="absolute -top-0.5 -right-0.5 px-1 min-w-[14px] h-[14px] text-[9px] font-bold bg-[#FF7A1A] text-[#0B0D10] rounded-full flex items-center justify-center">
                  {unreadNotifs > 99 ? '99+' : unreadNotifs}
                </span>
              )}
            </button>
            {bellOpen && (
              <div className="absolute right-0 mt-2 w-80 bg-white border border-slate-200 rounded-xl shadow-2xl z-50 overflow-hidden text-slate-800">
                <div className="px-3 py-2 bg-slate-50 border-b border-slate-200 flex items-center justify-between">
                  <span className="font-bold text-xs">Notifications ({unreadNotifs} unread)</span>
                  <button
                    type="button"
                    onClick={async () => {
                      await api.markAllNotificationsRead();
                      setUnreadNotifs(0);
                      setRecentNotifs((prev) => prev.map((x) => ({ ...x, is_read: true })));
                    }}
                    className="text-[11px] text-teal-700 hover:underline cursor-pointer"
                  >
                    Mark all read
                  </button>
                </div>
                <div className="max-h-64 overflow-y-auto divide-y divide-slate-100">
                  {recentNotifs.length === 0 ? (
                    <div className="p-4 text-center text-xs text-slate-400">No notifications yet.</div>
                  ) : (
                    recentNotifs.map((n) => (
                      <div key={n.id} className={`px-3 py-2 text-xs ${!n.is_read ? 'bg-teal-50/40' : ''}`}>
                        <div className="font-semibold text-slate-900 truncate">{n.title}</div>
                        <div className="text-[11px] text-slate-600 line-clamp-2">{n.message}</div>
                        <div className="text-[10px] text-slate-400 mt-0.5">{formatRelativeTime(n.created_at)}</div>
                      </div>
                    ))
                  )}
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setBellOpen(false);
                    setRoute({ kind: 'alerts', tab: 'notifications' });
                  }}
                  className="w-full py-2 text-center text-xs font-semibold text-teal-700 bg-slate-50 hover:bg-slate-100 border-t border-slate-200 cursor-pointer"
                >
                  Open Full Inbox & Delivery Channels →
                </button>
              </div>
            )}
          </div>
          <button
            onClick={() => setDarkMode((d) => !d)}
            title={darkMode ? 'Switch to Light Mode' : 'Switch to Dark Mode'}
            className="p-1.5 rounded-lg hover:bg-[#1B2229] text-slate-300 hover:text-white transition cursor-pointer"
          >
            {darkMode ? <Sun className="w-3.5 h-3.5 text-[#FF7A1A]" /> : <Moon className="w-3.5 h-3.5" />}
          </button>
          <button
            onClick={loadData}
            title="Refresh inventory"
            className="p-1.5 rounded-lg hover:bg-[#1B2229] text-slate-300 hover:text-white transition cursor-pointer"
          >
            <RefreshCw className="w-3.5 h-3.5" />
          </button>
          <div className="flex items-center gap-2 pl-2 border-l border-slate-500/25">
            <span className="font-semibold text-[#FF7A1A]">{user.username}</span>
            <span className="px-2 py-0.5 text-[10px] font-mono uppercase rounded-full bg-[#1B2229] text-[#CBD8E0] border border-slate-500/25">
              {user.role}
            </span>
            <button
              onClick={() => setTotpOpen(true)}
              title={user.totp_enabled ? 'Two-Factor Authentication (Enabled)' : 'Configure Two-Factor Authentication (2FA)'}
              className={`px-2 py-0.5 text-[10px] font-mono rounded-full border flex items-center gap-1 transition cursor-pointer ${
                user.totp_enabled
                  ? 'bg-[#22D3EE]/15 text-[#22D3EE] border-[#22D3EE]/40 hover:bg-[#22D3EE]/25'
                  : 'bg-[#1B2229] text-slate-300 border-slate-500/25 hover:text-white hover:border-[#22D3EE]'
              }`}
            >
              <Shield className="w-3 h-3" />
              2FA
            </button>
            <button
              onClick={async () => {
                await api.logout();
                setUser(null);
              }}
              title="Sign out"
              className="p-1.5 rounded-lg hover:bg-[#1B2229] text-slate-300 hover:text-[#F87171] transition cursor-pointer"
            >
              <LogOut className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      </header>

      {/* Main split workspace */}
      <div className="flex-1 flex min-h-0 overflow-hidden">
        {/* Left Inventory Sidebar with 4 vSphere Views (IN01–IN04) */}
        {!sidebarCollapsed && (
        <aside className="w-72 bg-white border-r border-slate-200 flex flex-col shrink-0">
          {/* 4-view switcher icons */}
          <div className="grid grid-cols-4 border-b border-slate-200 bg-slate-50">
            {[
              { id: 'hosts', label: 'Hosts', Icon: Server },
              { id: 'workloads', label: 'Workloads', Icon: Layers },
              { id: 'storage', label: 'Storage', Icon: HardDrive },
              { id: 'networks', label: 'Networks', Icon: NetworkIcon },
            ].map(({ id, label, Icon }) => (
              <button
                key={id}
                onClick={() => setSidebarView(id as SidebarView)}
                title={label}
                className={`py-2.5 flex flex-col items-center gap-0.5 text-[10px] font-semibold border-b-2 transition cursor-pointer ${
                  sidebarView === id
                    ? 'border-teal-600 text-teal-800 bg-white'
                    : 'border-transparent text-slate-500 hover:text-slate-800'
                }`}
              >
                <Icon className="w-4 h-4" />
                <span>{label}</span>
              </button>
            ))}
          </div>

          {/* Tree content */}
          <div className="flex-1 overflow-y-auto p-2 text-xs space-y-1">
            <button
              onClick={() => setRoute({ kind: 'overview' })}
              className={`w-full flex items-center gap-2 px-2.5 py-1.5 rounded font-semibold cursor-pointer ${
                route.kind === 'overview' ? 'bg-teal-50 text-teal-900' : 'text-slate-700 hover:bg-slate-100'
              }`}
            >
              <LayoutDashboard className="w-3.5 h-3.5 text-teal-600" />
              <span>Datacenter Overview</span>
            </button>
            <button
              onClick={() => setRoute({ kind: 'architecture' })}
              className={`w-full flex items-center justify-between px-2.5 py-1.5 rounded font-semibold cursor-pointer ${
                route.kind === 'architecture' ? 'bg-teal-50 text-teal-900' : 'text-slate-700 hover:bg-slate-100'
              }`}
            >
              <span className="flex items-center gap-2">
                <NetworkIcon className="w-3.5 h-3.5 text-teal-600" />
                <span>Infrastructure Map</span>
              </span>
              <span className="text-[9px] font-mono uppercase px-1.5 py-0.5 rounded bg-[#FF7A1A]/15 text-[#FFA23A] border border-[#FF7A1A]/30">
                STACKS
              </span>
            </button>
            <button
              onClick={() => setRoute({ kind: 'visualizer' })}
              className={`w-full flex items-center justify-between px-2.5 py-1.5 rounded font-semibold cursor-pointer ${
                route.kind === 'visualizer' ? 'bg-teal-50 text-teal-900' : 'text-slate-700 hover:bg-slate-100'
              }`}
            >
              <span className="flex items-center gap-2">
                <Sparkles className="w-3.5 h-3.5 text-teal-600" />
                <span>3D Cluster Forge</span>
              </span>
              <span className="text-[9px] font-mono uppercase px-1.5 py-0.5 rounded bg-[#22D3EE]/15 text-[#22D3EE] border border-[#22D3EE]/30">
                3D
              </span>
            </button>
            <button
              onClick={() => setRoute({ kind: 'topology' })}
              className={`w-full flex items-center gap-2 px-2.5 py-1.5 rounded font-semibold cursor-pointer ${
                route.kind === 'topology' ? 'bg-teal-50 text-teal-900' : 'text-slate-700 hover:bg-slate-100'
              }`}
            >
              <GitBranch className="w-3.5 h-3.5 text-teal-600" />
              <span>Visual Topology</span>
            </button>
            <button
              onClick={() => setRoute({ kind: 'oci' })}
              className={`w-full flex items-center gap-2 px-2.5 py-1.5 rounded font-semibold cursor-pointer ${
                route.kind === 'oci' ? 'bg-cyan-50 text-cyan-900' : 'text-slate-700 hover:bg-slate-100'
              }`}
            >
              <Box className="w-3.5 h-3.5 text-cyan-600" />
              <span>OCI / Docker & Compose</span>
            </button>
            <button
              onClick={() => setRoute({ kind: 'replication' })}
              className={`w-full flex items-center gap-2 px-2.5 py-1.5 rounded font-semibold cursor-pointer ${
                route.kind === 'replication' ? 'bg-teal-50 text-teal-900' : 'text-slate-700 hover:bg-slate-100'
              }`}
            >
              <RefreshCw className="w-3.5 h-3.5 text-teal-600" />
              <span>Backups & Replication</span>
            </button>
            <button
              onClick={() => setRoute({ kind: 'tags' })}
              className={`w-full flex items-center gap-2 px-2.5 py-1.5 rounded font-semibold cursor-pointer ${
                route.kind === 'tags' ? 'bg-teal-50 text-teal-900' : 'text-slate-700 hover:bg-slate-100'
              }`}
            >
              <Tag className="w-3.5 h-3.5 text-teal-600" />
              <span>Tags & Categories</span>
            </button>
            <button
              onClick={() => setRoute({ kind: 'ops' })}
              className={`w-full flex items-center gap-2 px-2.5 py-1.5 rounded font-semibold cursor-pointer ${
                route.kind === 'ops' ? 'bg-teal-50 text-teal-900' : 'text-slate-700 hover:bg-slate-100'
              }`}
            >
              <Activity className="w-3.5 h-3.5 text-teal-600" />
              <span>Operations & Reports</span>
            </button>
            <button
              onClick={() => setRoute({ kind: 'integrations' })}
              className={`w-full flex items-center gap-2 px-2.5 py-1.5 rounded font-semibold cursor-pointer ${
                route.kind === 'integrations' ? 'bg-teal-50 text-teal-900' : 'text-slate-700 hover:bg-slate-100'
              }`}
            >
              <Plug className="w-3.5 h-3.5 text-teal-600" />
              <span>Enterprise Integrations</span>
            </button>
            <button
              onClick={() => setRoute({ kind: 'alerts' })}
              className={`w-full flex items-center justify-between px-2.5 py-1.5 rounded font-semibold cursor-pointer ${
                route.kind === 'alerts' ? 'bg-amber-50 text-amber-900' : 'text-slate-700 hover:bg-slate-100'
              }`}
            >
              <span className="flex items-center gap-2">
                <Bell className="w-3.5 h-3.5 text-amber-600" />
                <span>Alerts & Rules</span>
              </span>
              {alertEvents.filter((e) => e.status === 'firing').length > 0 && (
                <span className="px-1.5 py-0.5 text-[10px] rounded-full bg-red-600 text-white">
                  {alertEvents.filter((e) => e.status === 'firing').length}
                </span>
              )}
            </button>

            {sidebarView === 'hosts' && (
              <div className="pt-1 space-y-1">
                {snapshots.map((snap) => {
                  const isExp = !!expandedHosts[snap.host.id];
                  const matchingInsts = snap.instances.filter((i) => {
                    if (!query) return true;
                    const ips = Object.values(i.state?.network ?? {})
                      .flatMap((n) => n.addresses || [])
                      .map((a) => a.address)
                      .join(' ');
                    return `${snap.host.name} ${i.name} ${i.location || ''} ${i.project} ${ips}`
                      .toLowerCase()
                      .includes(query);
                  });
                  return (
                    <div key={snap.host.id}>
                      <div className="flex items-center">
                        <button
                          onClick={() => setExpandedHosts((p) => ({ ...p, [snap.host.id]: !p[snap.host.id] }))}
                          className="p-1 text-slate-400 hover:text-slate-700 cursor-pointer"
                        >
                          {isExp ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
                        </button>
                        <button
                          onClick={() => setRoute({ kind: 'host', hostId: snap.host.id })}
                          className={`flex-1 flex items-center justify-between px-2 py-1.5 rounded text-left cursor-pointer ${
                            route.kind === 'host' && route.hostId === snap.host.id
                              ? 'bg-teal-50 text-teal-900 font-semibold'
                              : 'text-slate-800 hover:bg-slate-100 font-medium'
                          }`}
                        >
                          <span className="flex items-center gap-1.5 truncate">
                            <span
                              className={`w-2 h-2 rounded-full shrink-0 ${
                                snap.host.status === 'online' ? 'bg-emerald-500' : 'bg-red-500'
                              }`}
                            />
                            <span className="truncate">{snap.host.name}</span>
                          </span>
                          <span className="text-[10px] text-slate-400 ml-1">{snap.instances.length}</span>
                        </button>
                      </div>

                      {isExp && (
                        <div className="pl-6 space-y-0.5 mt-0.5">
                          {matchingInsts.map((inst) => (
                            <button
                              key={`${inst.project}/${inst.name}`}
                              onClick={() =>
                                setRoute({
                                  kind: 'instance',
                                  hostId: snap.host.id,
                                  project: inst.project,
                                  name: inst.name,
                                })
                              }
                              className={`w-full flex items-center justify-between px-2 py-1 rounded text-left cursor-pointer ${
                                route.kind === 'instance' &&
                                route.hostId === snap.host.id &&
                                route.name === inst.name
                                  ? 'bg-teal-100 text-teal-900 font-semibold'
                                  : 'text-slate-600 hover:bg-slate-100'
                              }`}
                            >
                              <span className="flex items-center gap-1.5 truncate">
                                {inst.workload_kind === 'vm' ? (
                                  <Monitor className="w-3 h-3 text-indigo-500 shrink-0" />
                                ) : inst.workload_kind === 'oci' ? (
                                  <Box className="w-3 h-3 text-cyan-600 shrink-0" />
                                ) : (
                                  <Layers className="w-3 h-3 text-teal-600 shrink-0" />
                                )}
                                <span className="truncate">{inst.name}</span>
                              </span>
                              <span className="flex items-center gap-1.5 shrink-0">
                                {inst.location && (snap.cluster_members?.length ?? 0) > 1 && (
                                  <span className="text-[9px] font-mono text-slate-400 max-w-[64px] truncate" title={`Member: ${inst.location}`}>
                                    {inst.location}
                                  </span>
                                )}
                                <span
                                  className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                                    inst.status === 'Running' ? 'bg-emerald-500' : 'bg-slate-300'
                                  }`}
                                />
                              </span>
                            </button>
                          ))}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}

            {sidebarView === 'workloads' && (
              <div className="pt-1 space-y-0.5">
                {filteredInstances.map(({ snapshot, inst }) => (
                  <button
                    key={`${snapshot.host.id}/${inst.project}/${inst.name}`}
                    onClick={() =>
                      setRoute({ kind: 'instance', hostId: snapshot.host.id, project: inst.project, name: inst.name })
                    }
                    className={`w-full flex items-center justify-between px-2.5 py-1.5 rounded text-left cursor-pointer ${
                      route.kind === 'instance' &&
                      route.hostId === snapshot.host.id &&
                      route.name === inst.name
                        ? 'bg-teal-100 text-teal-900 font-semibold'
                        : 'text-slate-700 hover:bg-slate-100'
                    }`}
                  >
                    <div className="truncate">
                      <div className="font-medium truncate">{inst.name}</div>
                      <div className="text-[10px] text-slate-400">
                        {snapshot.host.name} · {inst.workload_kind.toUpperCase()}
                      </div>
                    </div>
                    <span
                      className={`w-2 h-2 rounded-full shrink-0 ${
                        inst.status === 'Running' ? 'bg-emerald-500' : 'bg-slate-300'
                      }`}
                    />
                  </button>
                ))}
              </div>
            )}

            {sidebarView === 'storage' && (
              <div className="pt-1 space-y-2">
                {snapshots.map((snap) => (
                  <div key={snap.host.id} className="space-y-0.5">
                    <div className="px-2 text-[10px] font-bold uppercase text-slate-400">{snap.host.name}</div>
                    {snap.volumes.map((v) => (
                      <button
                        key={`${snap.host.id}/${v.pool}/${v.name}`}
                        onClick={() => setRoute({ kind: 'host', hostId: snap.host.id })}
                        className="w-full flex items-center justify-between px-2.5 py-1 rounded text-left text-slate-700 hover:bg-slate-100 cursor-pointer"
                      >
                        <span className="truncate">{v.name}</span>
                        <span className="text-[10px] text-slate-400 shrink-0 ml-1">{formatBytes(v.usage_bytes)}</span>
                      </button>
                    ))}
                  </div>
                ))}
              </div>
            )}

            {sidebarView === 'networks' && (
              <div className="pt-1 space-y-2">
                {snapshots.map((snap) => (
                  <div key={snap.host.id} className="space-y-0.5">
                    <div className="px-2 text-[10px] font-bold uppercase text-slate-400">{snap.host.name}</div>
                    {snap.networks.map((n) => (
                      <button
                        key={`${snap.host.id}/${n.name}`}
                        onClick={() => setRoute({ kind: 'host', hostId: snap.host.id })}
                        className="w-full flex items-center justify-between px-2.5 py-1 rounded text-left text-slate-700 hover:bg-slate-100 cursor-pointer"
                      >
                        <span className="truncate">{n.name}</span>
                        <span className="text-[10px] font-mono text-slate-400">{n.config['ipv4.address'] || n.type}</span>
                      </button>
                    ))}
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Administration footer links */}
          <div className="border-t border-slate-200 p-2 bg-slate-50 space-y-0.5 text-xs">
            <div className="px-2 pb-1 text-[10px] font-bold uppercase tracking-wider text-slate-400">
              Administration
            </div>
            <button
              onClick={() => setRoute({ kind: 'admin', section: 'hosts' })}
              className={`w-full flex items-center gap-2 px-2.5 py-1.5 rounded cursor-pointer ${
                route.kind === 'admin' && route.section === 'hosts'
                  ? 'bg-teal-100 text-teal-900 font-semibold'
                  : 'text-slate-700 hover:bg-slate-200/70'
              }`}
            >
              <Settings className="w-3.5 h-3.5 text-slate-500" /> Hosts & Connectors
            </button>
            {user.role === 'admin' && (
              <>
                <button
                  onClick={() => setRoute({ kind: 'tenants' })}
                  className={`w-full flex items-center gap-2 px-2.5 py-1.5 rounded cursor-pointer ${
                    route.kind === 'tenants'
                      ? 'bg-teal-100 text-teal-900 font-semibold'
                      : 'text-slate-700 hover:bg-slate-200/70'
                  }`}
                >
                  <Building2 className="w-3.5 h-3.5 text-teal-600" /> Tenants &amp; Catalog
                </button>
                <button
                  onClick={() => setRoute({ kind: 'admin', section: 'users' })}
                  className={`w-full flex items-center gap-2 px-2.5 py-1.5 rounded cursor-pointer ${
                    route.kind === 'admin' && route.section === 'users'
                      ? 'bg-teal-100 text-teal-900 font-semibold'
                      : 'text-slate-700 hover:bg-slate-200/70'
                  }`}
                >
                  <Users className="w-3.5 h-3.5 text-slate-500" /> Users, RBAC & Sessions
                </button>
              </>
            )}
            <button
              onClick={() => setRoute({ kind: 'admin', section: 'audit' })}
              className={`w-full flex items-center gap-2 px-2.5 py-1.5 rounded cursor-pointer ${
                route.kind === 'admin' && route.section === 'audit'
                  ? 'bg-teal-100 text-teal-900 font-semibold'
                  : 'text-slate-700 hover:bg-slate-200/70'
              }`}
            >
              <FileText className="w-3.5 h-3.5 text-slate-500" /> Audit Trail
            </button>
          </div>
        </aside>
        )}

        {/* Main Content Canvas */}
        <main className="flex-1 overflow-y-auto p-5">
          {pollError && (
            <div className="mb-4 px-3.5 py-2 rounded-lg bg-amber-50 border border-amber-300 text-amber-900 text-xs flex items-center justify-between gap-3">
              <span>Inventory refresh warning: {pollError}</span>
              <div className="flex items-center gap-2 shrink-0">
                <button onClick={() => loadData()} className="underline font-semibold cursor-pointer">
                  Retry
                </button>
                <button onClick={() => setPollError('')} className="text-amber-700 hover:text-amber-950 cursor-pointer">
                  Dismiss
                </button>
              </div>
            </div>
          )}
          {route.kind === 'overview' && (
            <div className="space-y-5">
              <div>
                <h1 className="text-xl font-bold text-slate-900">Datacenter Overview</h1>
                <p className="text-xs text-slate-500">
                  Unified multi-host inventory across standalone Incus 7.x hosts · Last refresh {formatRelativeTime(generatedAt)}
                </p>
              </div>

              <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
                <KPI
                  label="Hosts Online"
                  value={`${totals.hostsOnline} / ${totals.totalHosts}`}
                  sub={`${totals.totalCPUs} total CPU threads`}
                />
                <KPI
                  label="Workloads Running"
                  value={`${totals.runningInstances} / ${totals.totalInstances}`}
                  sub={`${totals.lxcs} LXC · ${totals.ocis} OCI · ${totals.vms} VM`}
                />
                <KPI
                  label="Aggregate Memory"
                  value={formatBytes(totals.memUsed)}
                  sub={`of ${formatBytes(totals.memTotal)} physical RAM`}
                />
                <KPI
                  label="Aggregate ZFS Storage"
                  value={formatBytes(totals.storageUsed)}
                  sub={`of ${formatBytes(totals.storageTotal)} pool quota`}
                />
              </div>

              {/* Host Cards */}
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                {snapshots.map((snap) => {
                  const pool = snap.storage_pools[0];
                  const zfsPct =
                    pool?.space_used_bytes != null && pool.space_total_bytes
                      ? Math.round((pool.space_used_bytes / pool.space_total_bytes) * 100)
                      : null;
                  const ramPct =
                    snap.resources?.memory.total
                      ? Math.round((snap.resources.memory.used / snap.resources.memory.total) * 100)
                      : null;

                  return (
                    <div
                      key={snap.host.id}
                      onClick={() => setRoute({ kind: 'host', hostId: snap.host.id })}
                      className="bg-white border border-slate-200 hover:border-teal-400 rounded-lg p-4 cursor-pointer transition shadow-xs space-y-3"
                    >
                      <div className="flex items-start justify-between">
                        <div>
                          <div className="text-[11px] uppercase tracking-wide text-slate-400 font-semibold">
                            {snap.host.location} · {snap.host.environment_tag}
                          </div>
                          <div className="text-base font-bold text-slate-900 mt-0.5 flex items-center gap-2">
                            <Server className="w-4 h-4 text-teal-600" />
                            {snap.host.name}
                          </div>
                        </div>
                        <span
                          className={`px-2 py-0.5 text-xs font-semibold rounded-full ${
                            snap.host.status === 'online'
                              ? 'bg-emerald-100 text-emerald-800'
                              : 'bg-red-100 text-red-800'
                          }`}
                        >
                          {snap.host.status}
                        </span>
                      </div>

                      <div className="grid grid-cols-3 gap-3 text-xs pt-1">
                        <div>
                          <div className="text-slate-500">Workloads</div>
                          <div className="font-bold text-slate-800">
                            {snap.instances.filter((i) => i.status === 'Running').length}/{snap.instances.length} running
                          </div>
                        </div>
                        <div>
                          <div className="text-slate-500">RAM</div>
                          <div className="font-bold text-slate-800">{ramPct !== null ? `${ramPct}%` : 'Unknown'}</div>
                        </div>
                        <div>
                          <div className="text-slate-500">ZFS Pool</div>
                          <div className="font-bold text-slate-800">{zfsPct !== null ? `${zfsPct}%` : 'Unknown'}</div>
                        </div>
                      </div>

                      <div className="flex items-center justify-between text-[11px] text-slate-500 pt-2 border-t border-slate-100">
                        <span className="font-mono">
                          Incus {snap.host.incus_version || '?'} · {snap.host.transport_type}
                        </span>
                        <span>Synced {formatRelativeTime(snap.host.last_seen_at)}</span>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          <Suspense fallback={<ViewFallback />}>
          {route.kind === 'architecture' && (
            <ArchitectureDiagram
              snapshots={snapshots}
              initialHostId={route.hostId}
              userRole={user.role}
              onRefresh={loadData}
              onOpenInstance={(hostId, inst, tab) =>
                setRoute({ kind: 'instance', hostId, project: inst.project, name: inst.name, tab })
              }
            />
          )}

          {route.kind === 'visualizer' && (
            <ClusterVisualizer3D
              snapshots={snapshots}
              initialHostId={route.hostId}
              userRole={user.role}
              onRefresh={loadData}
              onOpenInstance={(hostId, inst, tab) =>
                setRoute({ kind: 'instance', hostId, project: inst.project, name: inst.name, tab })
              }
            />
          )}

          {route.kind === 'topology' && (
            <TopologyView
              snapshots={snapshots}
              initialHostId={route.hostId}
              userRole={user.role}
              onRefresh={loadData}
              onOpenInstance={(hostId, inst) =>
                setRoute({ kind: 'instance', hostId, project: inst.project, name: inst.name })
              }
            />
          )}

          {route.kind === 'oci' && (
            <OCIAppsView
              snapshots={snapshots}
              userRole={user.role}
              onRefreshInventory={loadData}
              onOpenInstance={(hostId, inst) =>
                setRoute({ kind: 'instance', hostId, project: inst.project, name: inst.name })
              }
            />
          )}

          {route.kind === 'replication' && (
            <ReplicationView snapshots={snapshots} userRole={user.role} onRefreshTasks={loadData} />
          )}

          {route.kind === 'tags' && <TagsView userRole={user.role} />}

          {route.kind === 'ops' && <OpsCenterView snapshots={snapshots} userRole={user.role} onRefreshTasks={loadData} />}

          {route.kind === 'integrations' && <IntegrationsView snapshots={snapshots} userRole={user.role} />}

          {route.kind === 'alerts' && (
            <AlertsView
              userRole={user.role}
              initialTab={route.tab || 'alerts'}
              onUnreadChanged={(c) => setUnreadNotifs(c)}
            />
          )}

          {route.kind === 'host' && activeHostSnap && (
            <HostDetail
              snapshot={activeHostSnap}
              allSnapshots={snapshots}
              userRole={user.role}
              canSync={user.role === 'admin' || user.role === 'operator'}
              onSync={async () => {
                await api.syncHost(activeHostSnap.host.id);
                loadData();
              }}
              onSelectInstance={(inst) =>
                setRoute({
                  kind: 'instance',
                  hostId: activeHostSnap.host.id,
                  project: inst.project,
                  name: inst.name,
                })
              }
            />
          )}

          {route.kind === 'host' && !activeHostSnap && (
            <div className="bg-white border border-slate-200 rounded-lg p-6 text-sm space-y-3">
              <div className="font-semibold text-slate-900">Host not found or no longer registered</div>
              <p className="text-xs text-slate-500">
                The selected host may have been removed or is still loading from inventory.
              </p>
              <button
                onClick={() => setRoute({ kind: 'overview' })}
                className="px-3 py-1.5 text-xs font-semibold rounded bg-[#087363] text-white cursor-pointer"
              >
                Back to Overview
              </button>
            </div>
          )}

          {route.kind === 'instance' && activeHostSnap && activeInstance && (
            <InstanceDetail
              snapshot={activeHostSnap}
              allSnapshots={snapshots}
              instance={activeInstance}
              userRole={user.role}
              initialTab={route.tab}
              onRefresh={loadData}
              onBackToHost={() => setRoute({ kind: 'host', hostId: activeHostSnap.host.id })}
              onSelectInstance={(nextInst) =>
                setRoute({
                  kind: 'instance',
                  hostId: activeHostSnap.host.id,
                  project: nextInst.project,
                  name: nextInst.name,
                })
              }
            />
          )}

          {route.kind === 'instance' && (!activeHostSnap || !activeInstance) && (
            <div className="bg-white border border-slate-200 rounded-lg p-6 text-sm space-y-3">
              <div className="font-semibold text-slate-900">
                Instance "{route.name}" is no longer present on this host
              </div>
              <p className="text-xs text-slate-500">
                It may have been deleted, renamed, or migrated to another host.
              </p>
              <div className="flex gap-2">
                {activeHostSnap && (
                  <button
                    onClick={() => setRoute({ kind: 'host', hostId: activeHostSnap.host.id })}
                    className="px-3 py-1.5 text-xs font-semibold rounded bg-[#087363] text-white cursor-pointer"
                  >
                    Back to {activeHostSnap.host.name}
                  </button>
                )}
                <button
                  onClick={() => setRoute({ kind: 'overview' })}
                  className="px-3 py-1.5 text-xs font-semibold rounded border border-slate-300 bg-white text-slate-700 cursor-pointer"
                >
                  Overview
                </button>
              </div>
            </div>
          )}

          {route.kind === 'tenants' && user.role === 'admin' && <TenantsAdminView snapshots={snapshots} />}

          {route.kind === 'admin' && (
            <AdminViews
              section={route.section}
              userRole={user.role}
              snapshots={snapshots}
              onRefreshInventory={loadData}
            />
          )}
          </Suspense>
        </main>
      </div>

      {/* Bottom vSphere-style Recent Tasks Dock (OB01 / OB02) */}
      <TasksDock tasks={tasks} sseConnected={sseConnected} liveEvents={liveEvents} />

      <CommandPalette
        open={cmdOpen}
        onClose={() => setCmdOpen(false)}
        snapshots={snapshots}
        userRole={user.role}
        darkMode={darkMode}
        onToggleDarkMode={() => setDarkMode((d) => !d)}
        onOpenTotp={() => setTotpOpen(true)}
        onRefresh={loadData}
        onNavigate={(next) => setRoute(next)}
      />

      {totpOpen && (
        <TotpSettingsModal
          username={user.username}
          onClose={() => setTotpOpen(false)}
          onStatusChanged={(enabled) => setUser((prev) => (prev ? { ...prev, totp_enabled: enabled } : prev))}
        />
      )}
    </div>
  );
}

const KPI: React.FC<{ label: string; value: string; sub: string }> = ({ label, value, sub }) => (
  <div className="bg-white border border-slate-200 rounded-lg p-4">
    <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">{label}</div>
    <div className="text-2xl font-bold text-slate-900 mt-1 tabular-nums">{value}</div>
    <div className="text-xs text-slate-500 mt-0.5">{sub}</div>
  </div>
);
