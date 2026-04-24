import { createContext, useContext, useEffect, useState, useCallback, type ReactNode } from 'react';
import { api } from '../api/client';
import { useAuth } from './AuthContext';
import { queryCache, queryKeys } from '../lib/queryClient';

export interface Organization {
  id: string;
  name: string;
  created_by: string;
  created_at: string;
}

export interface OrgMember {
  id: string;
  email: string;
  name: string;
  global_role: string;
  org_role: 'owner' | 'admin' | 'member';
}

interface OrgCtx {
  orgs: Organization[];
  currentOrg: Organization | null;
  currentOrgRole: 'owner' | 'admin' | 'member' | null;
  loading: boolean;
  setCurrentOrgById: (id: string) => void;
  refreshOrgs: () => Promise<void>;
  // Role helpers
  isOrgOwner: boolean;
  isOrgAdmin: boolean;
  canManageOrg: boolean;
}

const Ctx = createContext<OrgCtx>(null!);

export function OrgProvider({ children }: { children: ReactNode }) {
  const { user } = useAuth();
  const [orgs, setOrgs] = useState<Organization[]>([]);
  const [currentOrg, setCurrentOrg] = useState<Organization | null>(null);
  const [currentOrgRole, setCurrentOrgRole] = useState<'owner' | 'admin' | 'member' | null>(null);
  const [loading, setLoading] = useState(true);

  const refreshOrgs = useCallback(async () => {
    if (!user) {
      setOrgs([]);
      setCurrentOrg(null);
      setCurrentOrgRole(null);
      return;
    }

    try {
      // Check cache first
      const cached = queryCache.get<Organization[]>(queryKeys.orgs);
      if (cached) {
        setOrgs(cached);
        if (cached.length > 0 && (!currentOrg || !cached.find(o => o.id === currentOrg.id))) {
          setCurrentOrg(cached[0]);
        }
        setLoading(false);
        return;
      }

      const data = await api.listOrgs();
      const fetchedOrgs = data.orgs || [];
      setOrgs(fetchedOrgs);
      queryCache.set(queryKeys.orgs, fetchedOrgs);

      // Default to first org if none selected or current is gone
      if (fetchedOrgs.length > 0 && (!currentOrg || !fetchedOrgs.find((o: Organization) => o.id === currentOrg.id))) {
        setCurrentOrg(fetchedOrgs[0]);
      }
    } catch (err) {
      console.error('Failed to load organizations', err);
    } finally {
      setLoading(false);
    }
  }, [user, currentOrg]);

  const fetchRole = useCallback(async (orgId: string) => {
    if (!user) {
      setCurrentOrgRole(null);
      return;
    }

    try {
      // Check cache first
      const cacheKey = queryKeys.orgMembers(orgId);
      const cached = queryCache.get<OrgMember[]>(cacheKey);
      
      if (cached) {
        const me = cached.find(m => m.id === user.id);
        setCurrentOrgRole(me ? me.org_role : null);
        return;
      }

      const data = await api.getOrg(orgId);
      const members = data.members || [];
      queryCache.set(cacheKey, members);
      
      const me = members.find((m: OrgMember) => m.id === user.id);
      setCurrentOrgRole(me ? me.org_role : null);
    } catch (err) {
      console.error('Failed to fetch org role', err);
      setCurrentOrgRole(null);
    }
  }, [user]);

  useEffect(() => {
    refreshOrgs();
  }, [refreshOrgs]);

  useEffect(() => {
    if (currentOrg) {
      fetchRole(currentOrg.id);
    } else {
      setCurrentOrgRole(null);
    }
  }, [currentOrg, fetchRole]);

  const setCurrentOrgById = useCallback((id: string) => {
    const org = orgs.find(o => o.id === id);
    if (org) {
      setCurrentOrg(org);
      // Invalidate project cache when org changes
      queryCache.invalidatePrefix('projects:');
    }
  }, [orgs]);

  // Role helpers
  const isOrgOwner = currentOrgRole === 'owner';
  const isOrgAdmin = currentOrgRole === 'owner' || currentOrgRole === 'admin';
  const canManageOrg = isOrgAdmin;

  return (
    <Ctx.Provider value={{ 
      orgs, 
      currentOrg, 
      currentOrgRole, 
      loading, 
      setCurrentOrgById, 
      refreshOrgs,
      isOrgOwner,
      isOrgAdmin,
      canManageOrg,
    }}>
      {children}
    </Ctx.Provider>
  );
}

export const useOrg = () => useContext(Ctx);
