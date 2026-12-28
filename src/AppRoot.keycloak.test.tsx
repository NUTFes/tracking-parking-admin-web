import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AppRoot } from "./AppRoot";
import { api } from "./api/client";
import { getAccessToken, setAccessToken } from "./api/authToken";

// The whole console in Keycloak mode. auth/keycloak.ts (which talks to
// keycloak-js) is replaced; auth/keycloak.test.ts covers it on its own.
const keycloak = vi.hoisted(() => ({
  restore: vi.fn(),
  renewIdToken: vi.fn(),
  onSessionEnd: vi.fn(),
  isLoggedIn: vi.fn(),
  login: vi.fn(),
  logout: vi.fn(),
}));
vi.mock("./auth/keycloak", () => ({ keycloakLogin: keycloak }));

vi.mock("@react-oauth/google", () => ({
  GoogleOAuthProvider: ({ children }: { children: ReactNode }) => <div data-testid="google-provider">{children}</div>,
  GoogleLogin: () => <div>mock-google-login</div>,
}));

const ADMIN = { id: 1, email: "25.m.kitano.nutfes@gmail.com" };

function respond(status: number, body: unknown): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
    text: async () => JSON.stringify(body),
  } as unknown as Response;
}

// Stands in for the API: `accepts` is the token it currently takes.
const server = { accepts: "", allowed: true };
const fetchMock = vi.fn(async (url: string, init: RequestInit) => {
  const path = url.replace("http://localhost:8000/api/v1", "");
  const { Authorization } = init.headers as Record<string, string>;
  if (Authorization !== `Bearer ${server.accepts}`) return respond(401, { detail: "invalid Keycloak ID token" });
  if (!server.allowed) return respond(403, { detail: "このアカウントは管理者として許可されていません" });
  return respond(200, path === "/auth/me" ? ADMIN : path === "/health" ? { status: "ok", database: "ok" } : []);
});

function requestedPaths(): string[] {
  return fetchMock.mock.calls.map(([url]) => url.replace("http://localhost:8000/api/v1", ""));
}

beforeEach(() => {
  Object.assign(server, { accepts: "id-token", allowed: true });
  keycloak.restore.mockResolvedValue(null);
  keycloak.isLoggedIn.mockReturnValue(false);
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
  fetchMock.mockClear();
  Object.values(keycloak).forEach((fn) => fn.mockReset());
  setAccessToken(null);
});

async function renderLoggedIn() {
  keycloak.restore.mockResolvedValue("id-token");
  render(<AppRoot />);
  await screen.findByText("駐車場管理");
}

describe("共通認証（Keycloak）でのログイン", () => {
  it("未ログインの場合、ログインボタンからKeycloakへ移動し、Googleのボタンは使わないことを確認する", async () => {
    render(<AppRoot />);

    await userEvent.click(await screen.findByRole("button", { name: "ログイン" }));

    expect(keycloak.login).toHaveBeenCalledTimes(1);
    expect(screen.queryByText("mock-google-login")).not.toBeInTheDocument();
    expect(screen.queryByTestId("google-provider")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "別のアカウントを使う" })).not.toBeInTheDocument();
  });

  it("ログイン済みの場合、KeycloakのIDトークンでそのまま管理コンソールを使えることを確認する", async () => {
    await renderLoggedIn();

    expect(await screen.findByText(ADMIN.email)).toBeInTheDocument();
    expect(requestedPaths()).toContain("/devices");
    expect(requestedPaths()).not.toContain("/auth/google");
    expect(requestedPaths()).not.toContain("/auth/refresh");
  });

  it("許可リストにないアカウントの場合、コンソールを出さずに理由を表示し、別のアカウントに切り替えられることを確認する", async () => {
    server.allowed = false;
    keycloak.restore.mockResolvedValue("id-token");
    keycloak.isLoggedIn.mockReturnValue(true);
    render(<AppRoot />);

    expect(await screen.findByText("このアカウントは管理者として許可されていません")).toBeInTheDocument();
    expect(screen.queryByText("駐車場管理")).not.toBeInTheDocument();
    expect(requestedPaths()).not.toContain("/devices");
    expect(getAccessToken()).toBeNull();

    await userEvent.click(screen.getByRole("button", { name: "別のアカウントを使う" }));
    expect(keycloak.logout).toHaveBeenCalledTimes(1);
  });

  it("Keycloakに届かない場合、その旨を表示し、ログインをやり直せることを確認する", async () => {
    keycloak.restore.mockRejectedValue(new Error("共通認証（Keycloak）でログインできませんでした"));

    render(<AppRoot />);

    expect(await screen.findByText("共通認証（Keycloak）でログインできませんでした")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "ログイン" })).toBeInTheDocument();
  });

  it("トークンの期限が切れたら、Keycloakで更新して同じリクエストをやり直すことを確認する", async () => {
    await renderLoggedIn();
    server.accepts = "renewed-id-token";
    keycloak.renewIdToken.mockResolvedValue("renewed-id-token");

    await expect(api.listDevices()).resolves.toEqual([]);

    expect(keycloak.renewIdToken).toHaveBeenCalled();
    expect(getAccessToken()).toBe("renewed-id-token");
    expect(requestedPaths()).not.toContain("/auth/refresh");
  });

  it("更新のときにKeycloakに届かない場合、その旨を伝え、ログインしたままであることを確認する", async () => {
    await renderLoggedIn();
    server.accepts = "renewed-id-token";
    keycloak.renewIdToken.mockRejectedValue(new Error("共通認証（Keycloak）に接続できませんでした"));

    await expect(api.listDevices()).rejects.toThrow("共通認証（Keycloak）に接続できませんでした");

    expect(getAccessToken()).toBe("id-token");
    expect(screen.getByText("駐車場管理")).toBeInTheDocument();
  });

  it("Keycloakのセッションが終わった場合、ログイン画面に戻ることを確認する", async () => {
    await renderLoggedIn();
    const sessionEnded = keycloak.onSessionEnd.mock.calls[0][0] as () => void;

    act(() => sessionEnded());

    expect(await screen.findByRole("button", { name: "ログイン" })).toBeInTheDocument();
    expect(getAccessToken()).toBeNull();
    expect(keycloak.logout).not.toHaveBeenCalled();
  });

  it("ログアウトを押すと、Keycloakからもログアウトすることを確認する", async () => {
    await renderLoggedIn();

    await userEvent.click(screen.getByRole("button", { name: "ログアウト" }));

    await waitFor(() => expect(keycloak.logout).toHaveBeenCalledTimes(1));
    expect(getAccessToken()).toBeNull();
    expect(requestedPaths()).not.toContain("/auth/logout");
  });
});
