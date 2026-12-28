import { keycloakLogin } from "../auth/keycloak";
import { getAccessToken, setAccessToken } from "./authToken";
import type {
  AdminUser,
  AuthUser,
  CommandType,
  Device,
  DeviceCommand,
  DeviceCreated,
  HealthStatus,
  ParkingActivity,
  ParkingLot,
  ResetTarget,
  TokenResponse,
} from "./types";

const BASE_URL = `${import.meta.env.VITE_API_BASE_URL ?? "http://localhost:8000"}/api/v1`;

let refreshInFlight: Promise<boolean> | null = null;

// Exchanges the HttpOnly refresh-token cookie (sent automatically by the
// browser via credentials:"include") for a new access token. Deduplicated so
// concurrent 401s from several in-flight requests trigger only one call.
async function performRefresh(): Promise<boolean> {
  if (keycloakLogin) {
    // No session of ours here: the access token is Keycloak's ID token. If
    // Keycloak refuses to renew it, onSessionEnd (see AuthContext) logs out;
    // if it just can't be reached, this throws and only the request fails.
    setAccessToken(await keycloakLogin.renewIdToken());
    return true;
  }

  if (!refreshInFlight) {
    refreshInFlight = fetch(`${BASE_URL}/auth/refresh`, { method: "POST", credentials: "include" })
      .then(async (res) => {
        if (!res.ok) {
          setAccessToken(null);
          return false;
        }
        const data = (await res.json()) as TokenResponse;
        setAccessToken(data.access_token);
        return true;
      })
      .catch(() => {
        setAccessToken(null);
        return false;
      })
      .finally(() => {
        refreshInFlight = null;
      });
  }
  return refreshInFlight;
}

// Server errors come back as {"detail": "..."} (our handlers) or, for request
// validation failures, {"detail": [{msg: "...", ...}, ...]} (FastAPI/Pydantic
// default). Either way we want just the human-readable sentence(s), not the
// raw JSON envelope, in messages shown to the admin.
async function extractErrorMessage(response: Response): Promise<string> {
  const body = await response.text();
  try {
    const detail = JSON.parse(body).detail;
    if (typeof detail === "string") return detail;
    if (Array.isArray(detail)) {
      const messages = detail.map((e: { msg?: string }) => e.msg).filter(Boolean);
      if (messages.length > 0) return messages.join(" / ");
    }
  } catch {
    // Body wasn't JSON — fall through to a generic message below.
  }
  return body || `エラーが発生しました（${response.status}）`;
}

// Authenticated fetch that returns the raw Response once it's known to be
// OK — shared by request<T> (JSON) and file downloads (Blob).
async function send(path: string, init: RequestInit = {}, allowRetry = true): Promise<Response> {
  const token = getAccessToken();
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    ...(init.headers as Record<string, string> | undefined),
  };
  if (token) headers.Authorization = `Bearer ${token}`;

  const response = await fetch(`${BASE_URL}${path}`, { ...init, headers, credentials: "include" });

  // Access token expired mid-session: refresh once from the cookie and retry.
  // Never applies to /auth/* itself, to avoid recursing into the refresh flow.
  if (response.status === 401 && allowRetry && !path.startsWith("/auth/")) {
    const refreshed = await performRefresh();
    if (refreshed) return send(path, init, false);
  }

  if (!response.ok) {
    throw new Error(await extractErrorMessage(response));
  }
  return response;
}

async function request<T>(path: string, init: RequestInit = {}, allowRetry = true): Promise<T> {
  const response = await send(path, init, allowRetry);
  if (response.status === 204) return undefined as T;
  return response.json() as Promise<T>;
}

export const authApi = {
  loginWithGoogle: async (idToken: string): Promise<void> => {
    const data = await request<TokenResponse>(
      "/auth/google",
      { method: "POST", body: JSON.stringify({ id_token: idToken }) },
      false,
    );
    setAccessToken(data.access_token);
  },

  logout: async (): Promise<void> => {
    if (keycloakLogin) {
      setAccessToken(null);
      return keycloakLogin.logout();
    }
    try {
      await request("/auth/logout", { method: "POST" }, false);
    } finally {
      setAccessToken(null);
    }
  },

  me: () => request<AuthUser>("/auth/me"),

  // Attempts to re-establish a session from the HttpOnly refresh cookie on
  // page load — the access token itself never survives a reload (authToken.ts).
  // With Keycloak, from its session instead; rejects if that fails or if the
  // API refuses the account.
  bootstrap: async (): Promise<boolean> => {
    if (!keycloakLogin) return performRefresh();

    const idToken = await keycloakLogin.restore();
    if (!idToken) return false;
    setAccessToken(idToken);
    try {
      // Anyone in the executive committee can log in to Keycloak. Whether this
      // account is on the allow-list is only known by asking the API.
      await authApi.me();
    } catch (err) {
      setAccessToken(null);
      throw err;
    }
    return true;
  },
};

export const api = {
  health: () => request<HealthStatus>("/health"),

  listParkingLots: () => request<ParkingLot[]>("/parking-lots"),
  createParkingLot: (input: { name: string; capacity: number }) =>
    request<ParkingLot>("/parking-lots", { method: "POST", body: JSON.stringify(input) }),
  updateParkingLot: (
    lotId: number,
    input: { name?: string; capacity?: number; x_percent?: number; y_percent?: number },
  ) =>
    request<ParkingLot>(`/parking-lots/${lotId}`, { method: "PATCH", body: JSON.stringify(input) }),
  deleteParkingLot: (lotId: number) => request<void>(`/parking-lots/${lotId}`, { method: "DELETE" }),
  resetParkingLot: (lotId: number, input: { count: number; target: ResetTarget; note?: string }) =>
    request<ParkingLot>(`/parking-lots/${lotId}/reset`, { method: "POST", body: JSON.stringify(input) }),
  resetAllParkingLots: (input: { target: ResetTarget; note?: string }) =>
    request<ParkingLot[]>("/parking-lots/reset-all", { method: "POST", body: JSON.stringify(input) }),
  listAllActivities: () => request<ParkingActivity[]>("/parking-lots/activities"),
  // Dates are YYYY-MM-DD (JST calendar days, both inclusive); an empty one
  // leaves that side of the range open.
  exportActivitiesCsv: async (range: { startDate: string; endDate: string }): Promise<Blob> => {
    const params = new URLSearchParams();
    if (range.startDate) params.set("start_date", range.startDate);
    if (range.endDate) params.set("end_date", range.endDate);
    const query = params.toString();
    const response = await send(`/parking-lots/activities/export${query ? `?${query}` : ""}`);
    return response.blob();
  },

  listDevices: () => request<Device[]>("/devices"),
  createDevice: (input: { device_code: string; name?: string; parking_lot_id: number }) =>
    request<DeviceCreated>("/devices", { method: "POST", body: JSON.stringify(input) }),
  updateDevice: (deviceId: number, input: { device_code?: string; name?: string; parking_lot_id?: number }) =>
    request<Device>(`/devices/${deviceId}`, { method: "PATCH", body: JSON.stringify(input) }),
  deleteDevice: (deviceId: number) => request<void>(`/devices/${deviceId}`, { method: "DELETE" }),

  queueCommand: (deviceId: number, commandType: CommandType, requestedBy: string) =>
    request<DeviceCommand>(`/devices/${deviceId}/commands`, {
      method: "POST",
      body: JSON.stringify({ command_type: commandType, requested_by: requestedBy }),
    }),
  listCommands: (deviceId: number) => request<DeviceCommand[]>(`/devices/${deviceId}/commands`),

  listAdminUsers: () => request<AdminUser[]>("/admin-users"),
  createAdminUser: (input: { email: string }) =>
    request<AdminUser>("/admin-users", { method: "POST", body: JSON.stringify(input) }),
  deleteAdminUser: (userId: number) => request<void>(`/admin-users/${userId}`, { method: "DELETE" }),
};
