import { useState, useEffect, useCallback, useRef } from 'react';
import { api } from '../api/client';
import { 
  ShieldAlert, Search, 
  User as UserIcon, LayoutGrid, Terminal, 
  Eye, ShieldCheck, 
  Download, Activity,
  Key, Globe, Briefcase,
  Monitor,
  LogIn,
  Power,
  Smartphone,
  Globe2
} from 'lucide-react';
import { Card } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useAuth } from '../context/AuthContext';
import { useOrg } from '../context/OrgContext';
import { Pagination, usePagination } from '../components/Pagination';

export default function AuditLogsPage() {
  const { user } = useAuth();
  const { currentOrg, isOrgAdmin } = useOrg();
  const [activeTab, setActiveTab] = useState('audit');
  
  // Audit logs state
  const [logs, setLogs] = useState<any[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [stats, setAuditStats] = useState<any>(null);
  
  const [filters, setFilters] = useState({
    projectId: '',
    userId: '',
    action: '',
    search: ''
  });

  const [projects, setProjects] = useState<any[]>([]);
  const [orgMembers, setOrgMembers] = useState<any[]>([]);

  const { page, pageSize, setPage, setPageSize, reset } = usePagination({ initialPageSize: 50 });

  // Session logs state
  const [sessionLogs, setSessionLogs] = useState<any[]>([]);
  const [sessionLogsTotal, setSessionLogsTotal] = useState(0);
  const [sessionLogsLoading, setSessionLogsLoading] = useState(false);
  const [sessionStats, setSessionStats] = useState<any>(null);
  const [sessionFilters, setSessionFilters] = useState({
    userId: '',
    action: '',
    search: ''
  });
  const { 
    page: sessionPage, 
    pageSize: sessionPageSize, 
    setPage: setSessionPage, 
    setPageSize: setSessionPageSize, 
    reset: resetSession 
  } = usePagination({ initialPageSize: 50 });

  // Active sessions state
  const [activeSessions, setActiveSessions] = useState<any[]>([]);
  const [activeSessionsLoading, setActiveSessionsLoading] = useState(false);
  const [terminatingSession, setTerminatingSession] = useState<string | null>(null);

  useEffect(() => {
    loadInitialData();
    loadStats();
  }, [currentOrg?.id, isOrgAdmin]);

  const loadInitialData = async () => {
    if (!currentOrg?.id || !isOrgAdmin) return;
    
    try {
      // Load org details which includes projects and members
      const orgData = await api.getOrg(currentOrg.id);
      
      // Filter projects by current org - use the org's projects from the response
      setProjects(orgData.projects || []);
      
      // Get org members for user filter
      setOrgMembers(orgData.members || []);
    } catch (err) {
      console.error('Failed to load org data:', err);
    }
  };

  // Track in-flight requests to prevent duplicates
  const isFetchingRef = useRef(false);
  const abortControllerRef = useRef<AbortController | null>(null);

  const loadLogs = useCallback(async () => {
    // Prevent duplicate concurrent requests
    if (isFetchingRef.current) {
      return;
    }
    isFetchingRef.current = true;
    
    // Don't load if user is not an admin
    if (!isOrgAdmin) {
      setLogs([]);
      setTotal(0);
      setLoading(false);
      isFetchingRef.current = false;
      return;
    }
    
    // Cancel previous request
    if (abortControllerRef.current) {
      abortControllerRef.current.abort();
    }
    abortControllerRef.current = new AbortController();
    
    setLoading(true);
    try {
      const query = new URLSearchParams();
      if (filters.projectId && filters.projectId !== 'all') query.append('projectId', filters.projectId);
      if (filters.userId && filters.userId !== 'all') query.append('userId', filters.userId);
      if (filters.action && filters.action !== 'all') query.append('action', filters.action);
      // Server-side search
      if (filters.search && filters.search.trim()) query.append('search', filters.search.trim());
      // Server uses offset/limit, not page/limit
      query.append('offset', String((page - 1) * pageSize));
      query.append('limit', String(pageSize));
      
      const data = await api.request('GET', `/audit-logs?${query.toString()}`);
      setLogs(data.logs || []);
      setTotal(data.total ?? (data.logs?.length ?? 0));
    } catch (err: any) {
      if (err.name !== 'AbortError') {
        console.error(err);
        if (err?.status === 403) {
          setLogs([]);
          setTotal(0);
        }
      }
    } finally {
      setLoading(false);
      isFetchingRef.current = false;
    }
  }, [filters.projectId, filters.userId, filters.action, filters.search, page, pageSize, isOrgAdmin]);

  const loadStats = useCallback(async () => {
    if (!isOrgAdmin) {
      setAuditStats(null);
      return;
    }
    
    try {
      const data = await api.request('GET', '/audit-logs/stats');
      setAuditStats(data.stats);
    } catch (err: any) {
      console.error(err);
      if (err?.status === 403) {
        setAuditStats(null);
      }
    }
  }, [isOrgAdmin]);

  // Session logs functions
  const loadSessionLogs = useCallback(async () => {
    if (!isOrgAdmin || activeTab !== 'sessions') return;
    
    setSessionLogsLoading(true);
    try {
      const query = new URLSearchParams();
      if (sessionFilters.userId && sessionFilters.userId !== 'all') query.append('userId', sessionFilters.userId);
      if (sessionFilters.action && sessionFilters.action !== 'all') query.append('action', sessionFilters.action);
      if (sessionFilters.search && sessionFilters.search.trim()) query.append('search', sessionFilters.search.trim());
      query.append('offset', String((sessionPage - 1) * sessionPageSize));
      query.append('limit', String(sessionPageSize));
      
      const data = await api.request('GET', `/session-logs?${query.toString()}`);
      setSessionLogs(data.logs || []);
      setSessionLogsTotal(data.total ?? 0);
    } catch (err: any) {
      console.error('Failed to load session logs:', err);
      if (err?.status === 403) {
        setSessionLogs([]);
        setSessionLogsTotal(0);
      }
    } finally {
      setSessionLogsLoading(false);
    }
  }, [sessionFilters.userId, sessionFilters.action, sessionFilters.search, sessionPage, sessionPageSize, isOrgAdmin, activeTab]);

  const loadSessionStats = useCallback(async () => {
    if (!isOrgAdmin) return;
    
    try {
      const data = await api.request('GET', '/session-logs/stats');
      setSessionStats(data.stats);
    } catch (err: any) {
      console.error('Failed to load session stats:', err);
    }
  }, [isOrgAdmin]);

  const loadActiveSessions = useCallback(async () => {
    if (!isOrgAdmin || activeTab !== 'active') return;
    
    setActiveSessionsLoading(true);
    try {
      const data = await api.request('GET', '/session-logs/active');
      setActiveSessions(data.sessions || []);
    } catch (err: any) {
      console.error('Failed to load active sessions:', err);
      setActiveSessions([]);
    } finally {
      setActiveSessionsLoading(false);
    }
  }, [isOrgAdmin, activeTab]);

  const terminateSession = async (sessionId: string) => {
    try {
      setTerminatingSession(sessionId);
      await api.request('POST', `/session-logs/${sessionId}/terminate`);
      // Refresh the list
      await loadActiveSessions();
    } catch (err: any) {
      console.error('Failed to terminate session:', err);
      alert('Failed to terminate session: ' + (err.message || 'Unknown error'));
    } finally {
      setTerminatingSession(null);
    }
  };

  // Combined effect for all filter changes including page
  useEffect(() => {
    loadLogs();
    
    return () => {
      if (abortControllerRef.current) {
        abortControllerRef.current.abort();
      }
    };
  }, [loadLogs]);

  // Session logs effect
  useEffect(() => {
    loadSessionLogs();
  }, [loadSessionLogs]);

  // Session stats effect
  useEffect(() => {
    loadSessionStats();
  }, [loadSessionStats]);

  // Active sessions effect with auto-refresh
  useEffect(() => {
    loadActiveSessions();
    
    // Auto-refresh active sessions every 30 seconds
    if (activeTab === 'active') {
      const interval = setInterval(() => {
        loadActiveSessions();
      }, 30000);
      return () => clearInterval(interval);
    }
  }, [loadActiveSessions, activeTab]);

  // Reset to page 1 when non-search filters change (no direct loadLogs call)
  const prevFiltersRef = useRef(filters);
  useEffect(() => {
    const filtersChanged = 
      prevFiltersRef.current.projectId !== filters.projectId ||
      prevFiltersRef.current.userId !== filters.userId ||
      prevFiltersRef.current.action !== filters.action;
    
    if (filtersChanged) {
      reset();
      prevFiltersRef.current = { ...filters };
    }
  }, [filters.projectId, filters.userId, filters.action, reset]);
  
  // Debounced search effect - only resets page, loadLogs handles the fetch
  const searchTimeoutRef = useRef<NodeJS.Timeout | null>(null);
  useEffect(() => {
    if (searchTimeoutRef.current) {
      clearTimeout(searchTimeoutRef.current);
    }
    searchTimeoutRef.current = setTimeout(() => {
      setPage(1);
    }, 300);
    
    return () => {
      if (searchTimeoutRef.current) {
        clearTimeout(searchTimeoutRef.current);
      }
    };
  }, [filters.search, setPage]);

  // Session filters reset
  const prevSessionFiltersRef = useRef(sessionFilters);
  useEffect(() => {
    const filtersChanged = 
      prevSessionFiltersRef.current.userId !== sessionFilters.userId ||
      prevSessionFiltersRef.current.action !== sessionFilters.action;
    
    if (filtersChanged) {
      resetSession();
      prevSessionFiltersRef.current = { ...sessionFilters };
    }
  }, [sessionFilters.userId, sessionFilters.action, resetSession]);

  // Debounced session search effect
  const sessionSearchTimeoutRef = useRef<NodeJS.Timeout | null>(null);
  useEffect(() => {
    if (sessionSearchTimeoutRef.current) {
      clearTimeout(sessionSearchTimeoutRef.current);
    }
    sessionSearchTimeoutRef.current = setTimeout(() => {
      setSessionPage(1);
    }, 300);
    
    return () => {
      if (sessionSearchTimeoutRef.current) {
        clearTimeout(sessionSearchTimeoutRef.current);
      }
    };
  }, [sessionFilters.search, setSessionPage]);

  // No client-side filtering - all filtering is server-side
  const filteredLogs = logs;

  const getActionIcon = (action: string) => {
    if (action.includes('read')) return <Eye className="size-4 text-amber-500" />;
    if (action.includes('write')) return <ShieldCheck className="size-4 text-emerald-500" />;
    if (action.includes('delete')) return <ShieldAlert className="size-4 text-rose-500" />;
    return <Terminal className="size-4 text-primary" />;
  };

  const getSessionActionIcon = (action: string) => {
    switch (action) {
      case 'session_created': return <LogIn className="size-4 text-emerald-500" />;
      case 'session_terminated': return <Power className="size-4 text-rose-500" />;
      case 'session_expired': return <ShieldAlert className="size-4 text-amber-500" />;
      case 'session_revoked': return <ShieldAlert className="size-4 text-red-500" />;
      case 'session_extended': return <Activity className="size-4 text-blue-500" />;
      default: return <LogIn className="size-4 text-primary" />;
    }
  };

  const getSessionActionColor = (action: string) => {
    switch (action) {
      case 'session_created': return 'text-emerald-500';
      case 'session_terminated': return 'text-rose-500';
      case 'session_expired': return 'text-amber-500';
      case 'session_revoked': return 'text-red-500';
      case 'session_extended': return 'text-blue-500';
      default: return 'text-primary';
    }
  };

  const formatDuration = (minutes: number) => {
    if (minutes < 1) return '< 1 min';
    if (minutes < 60) return `${Math.floor(minutes)} min`;
    const hours = Math.floor(minutes / 60);
    const mins = Math.floor(minutes % 60);
    if (hours < 24) return `${hours}h ${mins}m`;
    const days = Math.floor(hours / 24);
    return `${days}d ${hours % 24}h`;
  };

  return (
    <div className="space-y-6 pb-12">
      <div className="flex flex-col md:flex-row md:items-end justify-between gap-4">
        <div>
           <div className="flex items-center gap-2 text-primary font-bold uppercase tracking-widest text-xs mb-1.5">
             <Activity className="size-3" />
             Security Monitoring
           </div>
           <h2 className="text-2xl font-bold tracking-tight text-foreground">Audit & Session Logs</h2>
        </div>
        <div className="flex gap-3">
           <Button variant="outline" className="rounded-lg h-9 px-4 text-sm font-bold border-border hover:bg-muted/80">
              <Download className="mr-1.5 size-4" /> Export CSV
           </Button>
        </div>
      </div>

      <Tabs value={activeTab} onValueChange={setActiveTab} className="space-y-6">
        <TabsList className="grid w-full md:w-auto md:inline-grid grid-cols-3 md:grid-cols-3 h-auto p-1 bg-muted rounded-xl">
          <TabsTrigger value="audit" className="rounded-lg text-xs font-bold uppercase tracking-wider data-[state=active]:bg-background data-[state=active]:shadow-sm py-2 px-4">
            <Terminal className="mr-2 size-4" /> Audit Logs
          </TabsTrigger>
          <TabsTrigger value="sessions" className="rounded-lg text-xs font-bold uppercase tracking-wider data-[state=active]:bg-background data-[state=active]:shadow-sm py-2 px-4">
            <LogIn className="mr-2 size-4" /> Session Logs
          </TabsTrigger>
          <TabsTrigger value="active" className="rounded-lg text-xs font-bold uppercase tracking-wider data-[state=active]:bg-background data-[state=active]:shadow-sm py-2 px-4">
            <Monitor className="mr-2 size-4" /> Active Sessions
          </TabsTrigger>
        </TabsList>

        {/* Audit Logs Tab */}
        <TabsContent value="audit" className="space-y-6 mt-0">
      <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
         <Card className="p-5 rounded-xl bg-card border-border shadow-sm">
            <p className="text-xs uppercase tracking-widest text-muted-foreground font-bold mb-1">Total Events</p>
            <h4 className="text-xl font-bold tracking-tight">{stats?.total || 0}</h4>
         </Card>
         <Card className="p-5 rounded-xl bg-card border-border shadow-sm">
            <p className="text-xs uppercase tracking-widest text-muted-foreground font-bold mb-1">Secrets Access Events</p>
            <h4 className="text-xl font-bold tracking-tight text-amber-500">{stats?.reads || 0}</h4>
         </Card>
         <Card className="p-5 rounded-xl bg-card border-border shadow-sm">
            <p className="text-xs uppercase tracking-widest text-muted-foreground font-bold mb-1">Secrets Update Events</p>
            <h4 className="text-xl font-bold tracking-tight text-emerald-500">{stats?.writes || 0}</h4>
         </Card>
         <Card className="p-5 rounded-xl bg-card border-border shadow-sm">
            <p className="text-xs uppercase tracking-widest text-muted-foreground font-bold mb-1">Last 24 Hours</p>
            <h4 className="text-xl font-bold tracking-tight text-blue-500">{stats?.last24h || 0}</h4>
         </Card>
      </div>

      <Card className="p-3 rounded-xl bg-muted/10 border-border flex flex-wrap items-center gap-3">
         <div className="relative flex-1 min-w-75 group">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 size-4 text-muted-foreground/40 group-focus-within:text-primary transition-colors" />
            <Input 
               placeholder="Search by key, user, or action..." 
               className="pl-9 h-9 rounded-lg bg-background border-border text-xs"
               value={filters.search}
               onChange={e => setFilters({...filters, search: e.target.value})}
            />
         </div>
         
         <Select value={filters.projectId} onValueChange={v => setFilters({...filters, projectId: v})}>
            <SelectTrigger className="w-45 h-9 rounded-lg bg-background border-border font-bold text-sm uppercase tracking-widest">
               <div className="flex items-center gap-2"><LayoutGrid size={13} /> <SelectValue placeholder="Projects" /></div>
            </SelectTrigger>
            <SelectContent className="rounded-xl border-border shadow-xl">
               <SelectItem value="all" className="font-bold text-sm uppercase">All Projects</SelectItem>
               {projects.map(p => <SelectItem key={p.id} value={p.id} className="font-bold text-xs">{p.name}</SelectItem>)}
            </SelectContent>
         </Select>

         <Select value={filters.userId} onValueChange={v => setFilters({...filters, userId: v})}>
            <SelectTrigger className="w-45 h-9 rounded-lg bg-background border-border font-bold text-sm uppercase tracking-widest">
               <div className="flex items-center gap-2"><UserIcon size={13} /> <SelectValue placeholder="Users" /></div>
            </SelectTrigger>
            <SelectContent className="rounded-xl border-border shadow-xl">
               <SelectItem value="all" className="font-bold text-sm uppercase">All Users</SelectItem>
               {orgMembers.map(u => <SelectItem key={u.id} value={u.id} className="font-bold text-xs">{u.name}</SelectItem>)}
            </SelectContent>
         </Select>

         <Select value={filters.action} onValueChange={v => setFilters({...filters, action: v})}>
            <SelectTrigger className="w-50 h-9 rounded-lg bg-background border-border font-bold text-sm uppercase tracking-widest">
               <div className="flex items-center gap-2"><Terminal size={13} /> <SelectValue placeholder="Actions" /></div>
            </SelectTrigger>
            <SelectContent className="rounded-xl border-border shadow-xl max-h-96 overflow-y-auto">
               <SelectItem value="all" className="font-bold text-sm uppercase">All Actions</SelectItem>
               
               <div className="px-2 py-1 text-[10px] uppercase tracking-wider text-muted-foreground font-bold">Authentication</div>
               <SelectItem value="login" className="font-bold text-xs">Login</SelectItem>
               <SelectItem value="login_mfa" className="font-bold text-xs">Login (MFA)</SelectItem>
               <SelectItem value="user_register" className="font-bold text-xs">User Register</SelectItem>
               <SelectItem value="mfa_enabled" className="font-bold text-xs">MFA Enabled</SelectItem>
               <SelectItem value="mfa_disabled" className="font-bold text-xs">MFA Disabled</SelectItem>
               <SelectItem value="mfa_setup_initiated" className="font-bold text-xs">MFA Setup</SelectItem>
               <SelectItem value="password_change" className="font-bold text-xs">Password Change</SelectItem>
               <SelectItem value="admin_password_reset" className="font-bold text-xs">Admin Password Reset</SelectItem>
               <SelectItem value="onboarding_complete" className="font-bold text-xs">Onboarding Complete</SelectItem>
               
               <div className="px-2 py-1 text-[10px] uppercase tracking-wider text-muted-foreground font-bold mt-2">Secrets</div>
               <SelectItem value="secret_read" className="font-bold text-xs">Secret Access (Read)</SelectItem>
               <SelectItem value="secret_write" className="font-bold text-xs">Secret Update (Write)</SelectItem>
               <SelectItem value="secret_delete" className="font-bold text-xs">Secret Delete</SelectItem>
               <SelectItem value="secret_sync" className="font-bold text-xs">Secret Sync</SelectItem>
               <SelectItem value="secret_rollback" className="font-bold text-xs">Secret Rollback</SelectItem>
               <SelectItem value="secret_expiration_set" className="font-bold text-xs">Secret Expiration Set</SelectItem>
               <SelectItem value="secret_bulk_write" className="font-bold text-xs">Secret Bulk Write</SelectItem>
               <SelectItem value="secret_visibility_change" className="font-bold text-xs">Secret Visibility Change</SelectItem>
               <SelectItem value="secret_access_request" className="font-bold text-xs">Secret Access Request</SelectItem>
               <SelectItem value="secret_access_approve" className="font-bold text-xs">Secret Access Approve</SelectItem>
               <SelectItem value="secret_access_deny" className="font-bold text-xs">Secret Access Deny</SelectItem>
               
               <div className="px-2 py-1 text-[10px] uppercase tracking-wider text-muted-foreground font-bold mt-2">Projects</div>
               <SelectItem value="project_create" className="font-bold text-xs">Project Create</SelectItem>
               <SelectItem value="project_update" className="font-bold text-xs">Project Update</SelectItem>
               <SelectItem value="project_delete" className="font-bold text-xs">Project Delete</SelectItem>
               <SelectItem value="member_added" className="font-bold text-xs">Member Added</SelectItem>
               <SelectItem value="member_remove" className="font-bold text-xs">Member Remove</SelectItem>
               
               <div className="px-2 py-1 text-[10px] uppercase tracking-wider text-muted-foreground font-bold mt-2">Organizations</div>
               <SelectItem value="org_create" className="font-bold text-xs">Org Create</SelectItem>
               <SelectItem value="org_delete" className="font-bold text-xs">Org Delete</SelectItem>
               <SelectItem value="org_member_add" className="font-bold text-xs">Org Member Add</SelectItem>
               <SelectItem value="org_member_remove" className="font-bold text-xs">Org Member Remove</SelectItem>
               <SelectItem value="org_ownership_transfer" className="font-bold text-xs">Org Ownership Transfer</SelectItem>
               
               <div className="px-2 py-1 text-[10px] uppercase tracking-wider text-muted-foreground font-bold mt-2">Users</div>
               <SelectItem value="user_create" className="font-bold text-xs">User Create</SelectItem>
               <SelectItem value="user_delete" className="font-bold text-xs">User Delete</SelectItem>
               <SelectItem value="user_global_revoke" className="font-bold text-xs">User Global Revoke</SelectItem>
               
               <div className="px-2 py-1 text-[10px] uppercase tracking-wider text-muted-foreground font-bold mt-2">Invitations</div>
               <SelectItem value="invitation_send" className="font-bold text-xs">Invitation Send</SelectItem>
               <SelectItem value="invitation_cancel" className="font-bold text-xs">Invitation Cancel</SelectItem>
               <SelectItem value="invitation_accept" className="font-bold text-xs">Invitation Accept</SelectItem>
               
               <div className="px-2 py-1 text-[10px] uppercase tracking-wider text-muted-foreground font-bold mt-2">Access Reviews</div>
               <SelectItem value="access_review_create" className="font-bold text-xs">Access Review Create</SelectItem>
               <SelectItem value="access_review_complete" className="font-bold text-xs">Access Review Complete</SelectItem>
               <SelectItem value="jit_access_revoke" className="font-bold text-xs">JIT Access Revoke</SelectItem>
               
               <div className="px-2 py-1 text-[10px] uppercase tracking-wider text-muted-foreground font-bold mt-2">Assets & Other</div>
               <SelectItem value="user_asset_access" className="font-bold text-xs">User Asset Access</SelectItem>
               <SelectItem value="user_asset_issue" className="font-bold text-xs">User Asset Issue</SelectItem>
               <SelectItem value="user_asset_revoke" className="font-bold text-xs">User Asset Revoke</SelectItem>
               <SelectItem value="session_terminated_by_admin" className="font-bold text-xs">Session Terminated by Admin</SelectItem>
            </SelectContent>
         </Select>
      </Card>

      <Card className="rounded-xl bg-card border-border shadow-sm overflow-hidden relative">
        <div className="overflow-x-auto">
          <div className="min-w-full inline-block align-middle">
            <div className="border-b border-border bg-muted/10 px-6 py-4 grid grid-cols-12 gap-4 text-xs font-bold uppercase tracking-widest text-muted-foreground/50">
               <div className="col-span-1">Op</div>
               <div className="col-span-3">Entity</div>
               <div className="col-span-5">Audit Details</div>
               <div className="col-span-3 text-right">Timestamp</div>
            </div>

            <div className="divide-y divide-border max-h-200 overflow-y-auto">
               {loading ? (
                  [1,2,3,4,5].map(i => (
                     <div key={i} className="px-6 py-4 grid grid-cols-12 gap-4 animate-pulse">
                        <div className="col-span-1 h-8 w-8 bg-muted/40 rounded-lg" />
                        <div className="col-span-3 h-8 w-40 bg-muted/40 rounded-lg" />
                        <div className="col-span-5 h-8 w-full bg-muted/40 rounded-lg" />
                        <div className="col-span-3 h-8 w-24 bg-muted/40 rounded-lg ml-auto" />
                     </div>
                  ))
               ) : filteredLogs.length === 0 ? (
                  <div className="py-20 text-center opacity-30">
                     <ShieldAlert size={48} className="mx-auto mb-4 text-primary" />
                     <p className="font-bold text-xl tracking-tight italic">No logs found.</p>
                  </div>
               ) : filteredLogs.map((log) => (
                  <div key={log.id} className="px-6 py-4 grid grid-cols-12 gap-4 hover:bg-muted/5 transition-colors group">
                     <div className="col-span-1">
                        <div className="h-9 w-9 rounded-lg bg-background border border-border flex items-center justify-center shadow-sm">
                           {getActionIcon(log.action)}
                        </div>
                     </div>
                     
                     <div className="col-span-3">
                        <div className="flex flex-col">
                           <div className="flex items-center gap-1.5">
                              <span className="font-bold text-foreground text-xs">{log.actorName || 'System'}</span>
                              <Badge className="text-[7px] px-1 py-0 font-bold h-3.5 uppercase bg-primary/5 text-primary border-primary/10">{log.projectName || 'System'}</Badge>
                           </div>
                           <div className="text-xs font-mono text-muted-foreground/40 mt-0.5 truncate">
                              {log.actorEmail || 'internal'}
                           </div>
                        </div>
                     </div>

                     <div className="col-span-5">
                        <div className="flex flex-col gap-2">
                           <div className="text-xs font-bold tracking-tight text-foreground uppercase">
                              {log.action.replace(/_/g, ' ')}
                           </div>
                           {log.details && (
                              <div className="text-xs text-muted-foreground/80 font-medium truncate">
                                {log.details}
                              </div>
                           )}
                           {(log.metadata || log.targetUserName || log.assetName) && (
                              <div className="flex flex-wrap gap-1.5">
                                 {log.metadata?.key && (
                                    <div className="flex items-center gap-1.5 bg-primary/5 text-primary border border-primary/10 px-2 py-0.5 rounded text-xs font-bold uppercase tracking-widest">
                                       <Key size={10} /> {log.metadata.key}
                                    </div>
                                 )}
                                 {log.metadata?.env && (
                                    <div className="flex items-center gap-1.5 bg-muted/30 text-muted-foreground border border-border px-2 py-0.5 rounded text-xs font-bold uppercase tracking-widest leading-none">
                                       <Globe size={10} /> {log.metadata.env}
                                    </div>
                                 )}
                                 {log.metadata?.name && (
                                    <div className="flex items-center gap-1.5 bg-emerald-500/10 text-emerald-600 border border-emerald-500/20 px-2 py-0.5 rounded text-xs font-bold uppercase tracking-widest">
                                       <Briefcase size={10} /> {log.metadata.name}
                                    </div>
                                 )}
                                 {log.targetUserName && (
                                    <div className="flex items-center gap-1.5 bg-violet-500/10 text-violet-600 border border-violet-500/20 px-2 py-0.5 rounded text-xs font-bold uppercase tracking-widest">
                                       <UserIcon size={10} /> → {log.targetUserName}
                                    </div>
                                 )}
                              </div>
                           )}
                        </div>
                     </div>

                     <div className="col-span-3 text-right">
                        <div className="flex flex-col">
                           <div className="text-[11px] font-bold text-foreground">
                              {new Date(log.createdAt).toLocaleDateString()}
                           </div>
                           <div className="text-xs font-mono text-muted-foreground/30">
                              {new Date(log.createdAt).toLocaleTimeString()}
                           </div>
                        </div>
                     </div>
                  </div>
               ))}
            </div>
          </div>
        </div>
        
        {/* Pagination */}
        {total > 0 && (
          <div className="px-6 py-3 border-t border-border bg-muted/5">
            <Pagination
              page={page}
              total={total}
              pageSize={pageSize}
              onPageChange={setPage}
              onPageSizeChange={setPageSize}
              pageSizeOptions={[25, 50, 100, 200]}
              loading={loading}
            />
          </div>
        )}

        <div className="p-5 bg-muted/5 flex justify-center border-t border-border">
           <div className="flex items-center gap-3 text-xs font-bold text-muted-foreground/20 uppercase tracking-widest">
              Secured Lifecycle // Immutable
           </div>
        </div>
      </Card>
        </TabsContent>

        {/* Session Logs Tab */}
        <TabsContent value="sessions" className="space-y-6 mt-0">
          <div className="grid grid-cols-1 md:grid-cols-5 gap-4">
            <Card className="p-5 rounded-xl bg-card border-border shadow-sm">
              <p className="text-xs uppercase tracking-widest text-muted-foreground font-bold mb-1">Total Sessions</p>
              <h4 className="text-xl font-bold tracking-tight">{sessionStats?.totalSessions || 0}</h4>
            </Card>
            <Card className="p-5 rounded-xl bg-card border-border shadow-sm">
              <p className="text-xs uppercase tracking-widest text-muted-foreground font-bold mb-1">Created</p>
              <h4 className="text-xl font-bold tracking-tight text-emerald-500">{sessionStats?.created || 0}</h4>
            </Card>
            <Card className="p-5 rounded-xl bg-card border-border shadow-sm">
              <p className="text-xs uppercase tracking-widest text-muted-foreground font-bold mb-1">Terminated</p>
              <h4 className="text-xl font-bold tracking-tight text-rose-500">{sessionStats?.terminated || 0}</h4>
            </Card>
            <Card className="p-5 rounded-xl bg-card border-border shadow-sm">
              <p className="text-xs uppercase tracking-widest text-muted-foreground font-bold mb-1">Expired</p>
              <h4 className="text-xl font-bold tracking-tight text-amber-500">{sessionStats?.expired || 0}</h4>
            </Card>
            <Card className="p-5 rounded-xl bg-card border-border shadow-sm">
              <p className="text-xs uppercase tracking-widest text-muted-foreground font-bold mb-1">Revoked</p>
              <h4 className="text-xl font-bold tracking-tight text-red-500">{sessionStats?.revoked || 0}</h4>
            </Card>
          </div>

          <Card className="p-3 rounded-xl bg-muted/10 border-border flex flex-wrap items-center gap-3">
            <div className="relative flex-1 min-w-75 group">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 size-4 text-muted-foreground/40 group-focus-within:text-primary transition-colors" />
              <Input 
                placeholder="Search by user, IP, or device..." 
                className="pl-9 h-9 rounded-lg bg-background border-border text-xs"
                value={sessionFilters.search}
                onChange={e => setSessionFilters({...sessionFilters, search: e.target.value})}
              />
            </div>
            
            <Select value={sessionFilters.userId} onValueChange={v => setSessionFilters({...sessionFilters, userId: v})}>
              <SelectTrigger className="w-45 h-9 rounded-lg bg-background border-border font-bold text-sm uppercase tracking-widest">
                <div className="flex items-center gap-2"><UserIcon size={13} /> <SelectValue placeholder="Users" /></div>
              </SelectTrigger>
              <SelectContent className="rounded-xl border-border shadow-xl">
                <SelectItem value="all" className="font-bold text-sm uppercase">All Users</SelectItem>
                {orgMembers.map(u => <SelectItem key={u.id} value={u.id} className="font-bold text-xs">{u.name}</SelectItem>)}
              </SelectContent>
            </Select>

            <Select value={sessionFilters.action} onValueChange={v => setSessionFilters({...sessionFilters, action: v})}>
              <SelectTrigger className="w-50 h-9 rounded-lg bg-background border-border font-bold text-sm uppercase tracking-widest">
                <div className="flex items-center gap-2"><Terminal size={13} /> <SelectValue placeholder="Actions" /></div>
              </SelectTrigger>
              <SelectContent className="rounded-xl border-border shadow-xl">
                <SelectItem value="all" className="font-bold text-sm uppercase">All Actions</SelectItem>
                <SelectItem value="session_created" className="font-bold text-xs">Session Created</SelectItem>
                <SelectItem value="session_terminated" className="font-bold text-xs">Session Terminated</SelectItem>
                <SelectItem value="session_expired" className="font-bold text-xs">Session Expired</SelectItem>
                <SelectItem value="session_revoked" className="font-bold text-xs">Session Revoked</SelectItem>
                <SelectItem value="session_extended" className="font-bold text-xs">Session Extended</SelectItem>
              </SelectContent>
            </Select>
          </Card>

          <Card className="rounded-xl bg-card border-border shadow-sm overflow-hidden relative">
            <div className="overflow-x-auto">
              <div className="min-w-full inline-block align-middle">
                <div className="border-b border-border bg-muted/10 px-6 py-4 grid grid-cols-12 gap-4 text-xs font-bold uppercase tracking-widest text-muted-foreground/50">
                  <div className="col-span-1">Action</div>
                  <div className="col-span-3">User</div>
                  <div className="col-span-4">Device / IP</div>
                  <div className="col-span-2">Location</div>
                  <div className="col-span-2 text-right">Timestamp</div>
                </div>

                <div className="divide-y divide-border max-h-200 overflow-y-auto">
                  {sessionLogsLoading ? (
                    [1,2,3,4,5].map(i => (
                      <div key={i} className="px-6 py-4 grid grid-cols-12 gap-4 animate-pulse">
                        <div className="col-span-1 h-8 w-8 bg-muted/40 rounded-lg" />
                        <div className="col-span-3 h-8 w-40 bg-muted/40 rounded-lg" />
                        <div className="col-span-4 h-8 w-full bg-muted/40 rounded-lg" />
                        <div className="col-span-2 h-8 w-24 bg-muted/40 rounded-lg" />
                        <div className="col-span-2 h-8 w-24 bg-muted/40 rounded-lg ml-auto" />
                      </div>
                    ))
                  ) : sessionLogs.length === 0 ? (
                    <div className="py-20 text-center opacity-30">
                      <LogIn size={48} className="mx-auto mb-4 text-primary" />
                      <p className="font-bold text-xl tracking-tight italic">No session logs found.</p>
                    </div>
                  ) : sessionLogs.map((log) => (
                    <div key={log.id} className="px-6 py-4 grid grid-cols-12 gap-4 hover:bg-muted/5 transition-colors group">
                      <div className="col-span-1">
                        <div className="h-9 w-9 rounded-lg bg-background border border-border flex items-center justify-center shadow-sm">
                          {getSessionActionIcon(log.action)}
                        </div>
                      </div>
                      
                      <div className="col-span-3">
                        <div className="flex flex-col">
                          <span className="font-bold text-foreground text-xs">{log.userName || 'Unknown'}</span>
                          <span className="text-xs font-mono text-muted-foreground/40 mt-0.5 truncate">
                            {log.userId?.slice(0, 8)}...
                          </span>
                        </div>
                      </div>

                      <div className="col-span-4">
                        <div className="flex flex-col gap-1">
                          <div className="flex items-center gap-2">
                            <Smartphone className="size-3 text-muted-foreground" />
                            <span className="text-xs font-medium">{log.metadata?.device?.browser || 'Unknown'} / {log.metadata?.device?.os || 'Unknown'}</span>
                          </div>
                          <div className="flex items-center gap-2">
                            <Globe2 className="size-3 text-muted-foreground" />
                            <span className="text-xs font-mono text-muted-foreground/60">{log.ipAddress || 'Unknown IP'}</span>
                          </div>
                        </div>
                      </div>

                      <div className="col-span-2">
                        <div className="flex flex-col">
                          <span className={`text-xs font-bold uppercase ${getSessionActionColor(log.action)}`}>
                            {log.action.replace(/_/g, ' ')}
                          </span>
                          {log.metadata?.location_city && (
                            <span className="text-xs text-muted-foreground/60">
                              {log.metadata.location_city}, {log.metadata.location_country}
                            </span>
                          )}
                        </div>
                      </div>

                      <div className="col-span-2 text-right">
                        <div className="flex flex-col">
                          <div className="text-[11px] font-bold text-foreground">
                            {new Date(log.createdAt).toLocaleDateString()}
                          </div>
                          <div className="text-xs font-mono text-muted-foreground/30">
                            {new Date(log.createdAt).toLocaleTimeString()}
                          </div>
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            </div>
            
            {sessionLogsTotal > 0 && (
              <div className="px-6 py-3 border-t border-border bg-muted/5">
                <Pagination
                  page={sessionPage}
                  total={sessionLogsTotal}
                  pageSize={sessionPageSize}
                  onPageChange={setSessionPage}
                  onPageSizeChange={setSessionPageSize}
                  pageSizeOptions={[25, 50, 100, 200]}
                  loading={sessionLogsLoading}
                />
              </div>
            )}

            <div className="p-5 bg-muted/5 flex justify-center border-t border-border">
              <div className="flex items-center gap-3 text-xs font-bold text-muted-foreground/20 uppercase tracking-widest">
                Session Monitoring // Real-time
              </div>
            </div>
          </Card>
        </TabsContent>

        {/* Active Sessions Tab */}
        <TabsContent value="active" className="space-y-6 mt-0">
          <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
            <Card className="p-5 rounded-xl bg-card border-border shadow-sm">
              <p className="text-xs uppercase tracking-widest text-muted-foreground font-bold mb-1">Active Sessions</p>
              <h4 className="text-xl font-bold tracking-tight text-emerald-500">{activeSessions.filter(s => s.minutesRemaining > 0).length}</h4>
            </Card>
            <Card className="p-5 rounded-xl bg-card border-border shadow-sm">
              <p className="text-xs uppercase tracking-widest text-muted-foreground font-bold mb-1">Unique Users</p>
              <h4 className="text-xl font-bold tracking-tight text-blue-500">{new Set(activeSessions.map(s => s.userId)).size}</h4>
            </Card>
            <Card className="p-5 rounded-xl bg-card border-border shadow-sm">
              <p className="text-xs uppercase tracking-widest text-muted-foreground font-bold mb-1">Unique IPs</p>
              <h4 className="text-xl font-bold tracking-tight text-amber-500">{new Set(activeSessions.map(s => s.ipAddress).filter(Boolean)).size}</h4>
            </Card>
            <Card className="p-5 rounded-xl bg-card border-border shadow-sm">
              <p className="text-xs uppercase tracking-widest text-muted-foreground font-bold mb-1">Total Devices</p>
              <h4 className="text-xl font-bold tracking-tight">{activeSessions.length}</h4>
            </Card>
          </div>

          <Card className="rounded-xl bg-card border-border shadow-sm overflow-hidden relative">
            <div className="overflow-x-auto">
              <div className="min-w-full inline-block align-middle">
                <div className="border-b border-border bg-muted/10 px-6 py-4 grid grid-cols-12 gap-4 text-xs font-bold uppercase tracking-widest text-muted-foreground/50">
                  <div className="col-span-3">User</div>
                  <div className="col-span-3">Device / IP</div>
                  <div className="col-span-2">Time Remaining</div>
                  <div className="col-span-2">Last Activity</div>
                  <div className="col-span-2 text-right">Actions</div>
                </div>

                <div className="divide-y divide-border max-h-200 overflow-y-auto">
                  {activeSessionsLoading ? (
                    [1,2,3,4,5].map(i => (
                      <div key={i} className="px-6 py-4 grid grid-cols-12 gap-4 animate-pulse">
                        <div className="col-span-3 h-8 w-40 bg-muted/40 rounded-lg" />
                        <div className="col-span-3 h-8 w-full bg-muted/40 rounded-lg" />
                        <div className="col-span-2 h-8 w-24 bg-muted/40 rounded-lg" />
                        <div className="col-span-2 h-8 w-24 bg-muted/40 rounded-lg" />
                        <div className="col-span-2 h-8 w-20 bg-muted/40 rounded-lg ml-auto" />
                      </div>
                    ))
                  ) : activeSessions.length === 0 ? (
                    <div className="py-20 text-center opacity-30">
                      <Monitor size={48} className="mx-auto mb-4 text-primary" />
                      <p className="font-bold text-xl tracking-tight italic">No active sessions found.</p>
                    </div>
                  ) : activeSessions.map((session) => (
                    <div key={session.sessionId} className="px-6 py-4 grid grid-cols-12 gap-4 hover:bg-muted/5 transition-colors group items-center">
                      <div className="col-span-3">
                        <div className="flex flex-col">
                          <span className="font-bold text-foreground text-xs">{session.userName || 'Unknown'}</span>
                          <span className="text-xs font-mono text-muted-foreground/40 mt-0.5 truncate">
                            {session.userEmail || session.userId?.slice(0, 8) + '...'}
                          </span>
                          {session.orgName && (
                            <Badge className="text-[7px] px-1 py-0 font-bold h-3.5 uppercase bg-primary/5 text-primary border-primary/10 mt-1 w-fit">
                              {session.orgName}
                            </Badge>
                          )}
                        </div>
                      </div>

                      <div className="col-span-3">
                        <div className="flex flex-col gap-1">
                          <div className="flex items-center gap-2">
                            <Smartphone className="size-3 text-muted-foreground" />
                            <span className="text-xs font-medium">{session.device?.browser || 'Unknown'} / {session.device?.os || 'Unknown'}</span>
                          </div>
                          <div className="flex items-center gap-2">
                            <Globe2 className="size-3 text-muted-foreground" />
                            <span className="text-xs font-mono text-muted-foreground/60">{session.ipAddress || 'Unknown IP'}</span>
                          </div>
                        </div>
                      </div>

                      <div className="col-span-2">
                        <div className="flex flex-col">
                          <span className={`text-xs font-bold ${session.minutesRemaining < 60 ? 'text-amber-500' : 'text-emerald-500'}`}>
                            {formatDuration(session.minutesRemaining)}
                          </span>
                          <span className="text-xs text-muted-foreground/60">
                            Expires {new Date(session.expiresAt).toLocaleTimeString()}
                          </span>
                        </div>
                      </div>

                      <div className="col-span-2">
                        <div className="flex flex-col">
                          <span className="text-xs font-medium text-foreground">
                            {session.lastActivityAt 
                              ? new Date(session.lastActivityAt).toLocaleTimeString()
                              : 'Unknown'}
                          </span>
                          <span className="text-xs text-muted-foreground/60">
                            {session.lastActivityAt 
                              ? new Date(session.lastActivityAt).toLocaleDateString()
                              : ''}
                          </span>
                        </div>
                      </div>

                      <div className="col-span-2 text-right">
                        <Button
                          variant="outline"
                          size="sm"
                          className="h-8 px-3 text-xs font-bold text-rose-500 border-rose-500/20 hover:bg-rose-500/10 hover:text-rose-600"
                          onClick={() => terminateSession(session.sessionId)}
                          disabled={terminatingSession === session.sessionId || session.userId === user?.id}
                        >
                          {terminatingSession === session.sessionId ? (
                            <Activity className="mr-1.5 size-3 animate-spin" />
                          ) : (
                            <Power className="mr-1.5 size-3" />
                          )}
                          Terminate
                        </Button>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            </div>

            <div className="p-5 bg-muted/5 flex justify-between items-center border-t border-border">
              <div className="flex items-center gap-3 text-xs font-bold text-muted-foreground/20 uppercase tracking-widest">
                <Monitor className="size-4" /> Live Session Monitor
              </div>
              <div className="flex items-center gap-2">
                <span className="relative flex h-3 w-3">
                  <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-75"></span>
                  <span className="relative inline-flex rounded-full h-3 w-3 bg-emerald-500"></span>
                </span>
                <span className="text-xs font-bold text-emerald-500 uppercase tracking-wider">Auto-refresh Active</span>
              </div>
            </div>
          </Card>
        </TabsContent>
      </Tabs>
    </div>
  );
}
