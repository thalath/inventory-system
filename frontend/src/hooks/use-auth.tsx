"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";

import {
  clearAccessToken,
  loginRequest,
  logoutRequest,
  refreshSessionRequest,
  setSessionExpiredListener,
  type ApiResult,
  type AuthTokenResponse,
  type UserMeResponse,
} from "@/lib/api/client";

export type AuthStatus = "loading" | "authenticated" | "unauthenticated";

export interface AuthContextValue {
  status: AuthStatus;
  user: UserMeResponse | null;
  canManageStock: boolean;
  login: (email: string, password: string) => Promise<ApiResult<AuthTokenResponse>>;
  logout: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

interface AuthProviderProps {
  children: ReactNode;
}

export function AuthProvider({ children }: AuthProviderProps) {
  const [status, setStatus] = useState<AuthStatus>("loading");
  const [user, setUser] = useState<UserMeResponse | null>(null);

  useEffect(() => {
    let active = true;

    setSessionExpiredListener(() => {
      if (!active) {
        return;
      }
      setUser(null);
      setStatus("unauthenticated");
    });

    async function bootstrapSession() {
      const result = await refreshSessionRequest();
      if (!active) {
        return;
      }
      if (result.ok) {
        setUser(result.data.user);
        setStatus("authenticated");
      } else {
        clearAccessToken();
        setUser(null);
        setStatus("unauthenticated");
      }
    }

    void bootstrapSession();

    return () => {
      active = false;
      setSessionExpiredListener(null);
    };
  }, []);

  const login = useCallback(
    async (email: string, password: string): Promise<ApiResult<AuthTokenResponse>> => {
      const result = await loginRequest(email, password);
      if (result.ok) {
        setUser(result.data.user);
        setStatus("authenticated");
      }
      return result;
    },
    [],
  );

  const logout = useCallback(async (): Promise<void> => {
    await logoutRequest();
    setUser(null);
    setStatus("unauthenticated");
  }, []);

  const value = useMemo<AuthContextValue>(
    () => ({
      status,
      user,
      canManageStock: user?.role === "ADMIN" || user?.role === "MANAGER",
      login,
      logout,
    }),
    [status, user, login, logout],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error("useAuth must be used within an AuthProvider.");
  }
  return context;
}
