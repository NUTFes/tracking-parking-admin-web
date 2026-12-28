import { createContext, useContext, useEffect, useState } from "react";
import type { ReactNode } from "react";
import { authApi } from "../api/client";
import { getAccessToken, onAccessTokenChange, setAccessToken } from "../api/authToken";
import type { AuthUser } from "../api/types";
import { keycloakLogin } from "./keycloak";

type AuthContextValue = {
  isAuthenticated: boolean;
  isBootstrapping: boolean;
  // Keycloak only: why the login found (or not found) on page load wasn't usable.
  bootstrapError: string | null;
  user: AuthUser | null;
  loginWithGoogle: (idToken: string) => Promise<void>;
  logout: () => Promise<void>;
};

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [isAuthenticated, setIsAuthenticated] = useState(!!getAccessToken());
  const [isBootstrapping, setIsBootstrapping] = useState(true);
  const [bootstrapError, setBootstrapError] = useState<string | null>(null);
  const [user, setUser] = useState<AuthUser | null>(null);

  useEffect(() => {
    const unsubscribe = onAccessTokenChange((token) => {
      setIsAuthenticated(!!token);
      if (!token) setUser(null);
    });
    keycloakLogin?.onSessionEnd(() => setAccessToken(null));
    // Re-establish the session from the HttpOnly refresh cookie (or Keycloak's
    // session), if any — the access token itself doesn't survive a page reload.
    authApi
      .bootstrap()
      .catch((err) => setBootstrapError((err as Error).message))
      .finally(() => setIsBootstrapping(false));
    return unsubscribe;
  }, []);

  useEffect(() => {
    if (isAuthenticated && !user) {
      authApi.me().then(setUser).catch(() => {});
    }
  }, [isAuthenticated, user]);

  const loginWithGoogle = async (idToken: string) => {
    await authApi.loginWithGoogle(idToken);
  };

  const logout = async () => {
    await authApi.logout();
  };

  return (
    <AuthContext.Provider value={{ isAuthenticated, isBootstrapping, bootstrapError, user, loginWithGoogle, logout }}>
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error("useAuth must be used within AuthProvider");
  return ctx;
}
