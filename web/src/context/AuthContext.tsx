import { createContext, useContext, useEffect, useState, useCallback, type ReactNode } from 'react';
import { api } from '../api/client';
import { queryCache, queryKeys } from '../lib/queryClient';

export interface User {
  id: string;
  email: string;
  name: string;
  isAdmin: boolean;
  mfaEnabled: boolean;
  isNewUser: boolean;
  publicKey?: string;
  privateKey?: CryptoKey;
}

export interface PendingInvitation {
  id: string;
  orgId: string;
  orgName: string;
  role: string;
  token: string;
}

interface AuthCtx {
  user: User | null;
  pendingInvitation: PendingInvitation | null;
  setPendingInvitation: (invite: PendingInvitation | null) => void;
  loading: boolean;
  login: (user: User) => Promise<void>;
  logout: () => Promise<void>;
  refresh: () => Promise<void>;
  // Role helpers
  isPlatformAdmin: boolean;
  isOrgAdmin: boolean;
  isProjectMember: boolean;
}

import { keyStore } from '../lib/keyStore';

const Ctx = createContext<AuthCtx>(null!);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [pendingInvitation, setPendingInvitationState] = useState<PendingInvitation | null>(null);
  const [loading, setLoading] = useState(true);

  const setPendingInvitation = useCallback((invite: PendingInvitation | null) => {
    setPendingInvitationState(invite);
  }, []);

  const refresh = useCallback(async () => {
    try {
      const data = await api.me();
      const userObj = data.user;
      // Use user-scoped key to prevent key collisions between users
      const storedPrivKey = await keyStore.get(`privateKey:${userObj.id}`);
      if (storedPrivKey) {
        userObj.privateKey = storedPrivKey;
      }
      setUser(userObj);
      // Update cache
      queryCache.set(queryKeys.user(userObj.id), userObj);
    } catch (err: any) {
      const isAuthError =
        err?.message?.includes('401') ||
        err?.message?.toLowerCase().includes('not authenticated') ||
        err?.message?.toLowerCase().includes('session expired');
      if (isAuthError) {
        setUser(null);
        // Only clear the specific user's key, not all keys
        // This allows multiple users on the same system
        queryCache.clear();
      }
    }
  }, []);

  useEffect(() => {
    refresh().finally(() => setLoading(false));
  }, [refresh]);

  const login = async (userObj: User) => {
    if (userObj.privateKey && userObj.id) {
      // Use user-scoped key to prevent collisions between multiple users
      await keyStore.set(`privateKey:${userObj.id}`, userObj.privateKey);
    }
    setUser(userObj);
    queryCache.set(queryKeys.user(userObj.id), userObj);
  };

  const logout = async () => {
    const userId = user?.id;
    try {
      await api.logout();
    } finally {
      // Only delete the current user's key, not all keys
      // This allows multiple users to use the same system
      if (userId) {
        await keyStore.delete(`privateKey:${userId}`);
      }
      setUser(null);
      setPendingInvitationState(null);
      // Clear all cached data on logout
      queryCache.clear();
    }
  };

  // Role helpers - these can be enhanced with actual org/project role checks
  const isPlatformAdmin = user?.isAdmin ?? false;
  const isOrgAdmin = false; // Will be set by OrgContext
  const isProjectMember = false; // Will be set by ProjectContext

  return (
    <Ctx.Provider value={{ 
      user, 
      pendingInvitation,
      setPendingInvitation,
      loading, 
      login, 
      logout, 
      refresh,
      isPlatformAdmin,
      isOrgAdmin,
      isProjectMember,
    }}>
      {children}
    </Ctx.Provider>
  );
}

export const useAuth = () => useContext(Ctx);
