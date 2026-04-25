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

interface AuthCtx {
  user: User | null;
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
  const [loading, setLoading] = useState(true);

  const refresh = useCallback(async () => {
    try {
      const data = await api.me();
      const userObj = data.user;
      const storedPrivKey = await keyStore.get('privateKey');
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
        await keyStore.clear();
        // Clear all cached data on logout
        queryCache.clear();
      }
    }
  }, []);

  useEffect(() => {
    refresh().finally(() => setLoading(false));
  }, [refresh]);

  const login = async (userObj: User) => {
    if (userObj.privateKey) {
      await keyStore.set('privateKey', userObj.privateKey);
    }
    setUser(userObj);
    queryCache.set(queryKeys.user(userObj.id), userObj);
  };

  const logout = async () => {
    try {
      await api.logout();
    } finally {
      await keyStore.clear();
      setUser(null);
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
