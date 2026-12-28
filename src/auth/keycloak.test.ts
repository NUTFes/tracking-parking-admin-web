import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { KeycloakLogin } from "./keycloak";

// Stands in for keycloak-js itself, so this file tests how keycloak.ts drives
// it. The real library against a real Keycloak needs a browser.
const fake = vi.hoisted(() => ({
  constructedWith: [] as unknown[],
  instance: {
    authenticated: false,
    idToken: undefined as string | undefined,
    onAuthLogout: undefined as (() => void) | undefined,
    init: vi.fn(),
    updateToken: vi.fn(),
    login: vi.fn(),
    logout: vi.fn(),
  },
}));

vi.mock("keycloak-js", () => ({
  default: function Keycloak(config: unknown) {
    fake.constructedWith.push(config);
    return fake.instance;
  },
}));

const APP_URL = `${window.location.origin}/`;

// keycloak.ts reads the env var once, when it's first imported.
async function load(url: string): Promise<KeycloakLogin | null> {
  vi.stubEnv("VITE_KC_PUBLIC_URL", url);
  vi.resetModules();
  return (await import("./keycloak")).keycloakLogin;
}

beforeEach(() => {
  fake.constructedWith.length = 0;
  Object.assign(fake.instance, { authenticated: false, idToken: undefined, onAuthLogout: undefined });
  for (const fn of [fake.instance.init, fake.instance.updateToken, fake.instance.login, fake.instance.logout]) {
    fn.mockReset();
  }
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

describe("keycloakLogin", () => {
  it("VITE_KC_PUBLIC_URLが未設定（空文字）の場合、nullのままKeycloakを作らないことを確認する", async () => {
    expect(await load("")).toBeNull();
    expect(fake.constructedWith).toEqual([]);
  });

  it("設定した場合、realm・client・登録済みのURLでKeycloakを使うことを確認する", async () => {
    const login = (await load("https://auth.example.org"))!;
    fake.instance.init.mockResolvedValue(false);

    await login.restore();
    login.login();
    login.logout();

    expect(fake.constructedWith).toEqual([
      { url: "https://auth.example.org", realm: "nutfes", clientId: "trapa-admin" },
    ]);
    expect(fake.instance.init).toHaveBeenCalledWith({
      onLoad: "check-sso",
      silentCheckSsoRedirectUri: `${APP_URL}silent-check-sso.html`,
      redirectUri: APP_URL,
      checkLoginIframe: false,
    });
    expect(fake.instance.login).toHaveBeenCalledWith({ redirectUri: APP_URL, prompt: "select_account" });
    expect(fake.instance.logout).toHaveBeenCalledWith({ redirectUri: APP_URL });
  });
});

describe("restore()", () => {
  it("ログイン済みの場合、IDトークンを返すことを確認する", async () => {
    const login = (await load("https://auth.example.org"))!;
    fake.instance.init.mockImplementation(async () => {
      fake.instance.idToken = "id-token";
      return true;
    });

    await expect(login.restore()).resolves.toBe("id-token");
  });

  it("未ログインの場合、nullを返すことを確認する", async () => {
    const login = (await load("https://auth.example.org"))!;
    fake.instance.init.mockResolvedValue(false);

    await expect(login.restore()).resolves.toBeNull();
  });

  it("何度呼んでも初期化は1回だけであることを確認する（keycloak-jsは2回初期化できない）", async () => {
    const login = (await load("https://auth.example.org"))!;
    fake.instance.init.mockResolvedValue(false);

    await Promise.all([login.restore(), login.restore()]);

    expect(fake.instance.init).toHaveBeenCalledTimes(1);
  });

  it("Keycloakに届かない場合、画面に出せるメッセージで失敗することを確認する", async () => {
    const login = (await load("https://auth.example.org"))!;
    fake.instance.init.mockRejectedValue(new Error("Timeout when waiting for 3rd party check iframe message."));

    await expect(login.restore()).rejects.toThrow("共通認証（Keycloak）でログインできませんでした");
  });

  it("Keycloakから応答がないままの場合、待ち続けずに失敗することを確認する", async () => {
    vi.useFakeTimers();
    const login = (await load("https://auth.example.org"))!;
    fake.instance.init.mockReturnValue(new Promise(() => {}));

    const restored = expect(login.restore()).rejects.toThrow("共通認証（Keycloak）でログインできませんでした");
    await vi.advanceTimersByTimeAsync(15_000);
    await restored;
  });
});

describe("renewIdToken()", () => {
  it("期限が残っていても必ず更新し、新しいIDトークンを返すことを確認する", async () => {
    const login = (await load("https://auth.example.org"))!;
    fake.instance.idToken = "old-id-token";
    fake.instance.updateToken.mockImplementation(async () => {
      fake.instance.idToken = "new-id-token";
      return true;
    });

    await expect(login.renewIdToken()).resolves.toBe("new-id-token");
    expect(fake.instance.updateToken).toHaveBeenCalledWith(-1);
  });

  it("更新できなかった場合、画面に出せるメッセージで失敗することを確認する", async () => {
    const login = (await load("https://auth.example.org"))!;
    fake.instance.updateToken.mockRejectedValue(new TypeError("Failed to fetch"));

    await expect(login.renewIdToken()).rejects.toThrow("共通認証（Keycloak）に接続できませんでした");
  });
});

describe("isLoggedIn()", () => {
  it("Keycloakにログイン済みかどうかを返すことを確認する", async () => {
    const login = (await load("https://auth.example.org"))!;
    expect(login.isLoggedIn()).toBe(false);

    fake.instance.authenticated = true;
    expect(login.isLoggedIn()).toBe(true);
  });
});

describe("onSessionEnd()", () => {
  it("Keycloakがセッションの終了を知らせたときに呼ばれることを確認する", async () => {
    const login = (await load("https://auth.example.org"))!;
    const ended = vi.fn();
    login.onSessionEnd(ended);

    fake.instance.onAuthLogout?.();

    expect(ended).toHaveBeenCalledTimes(1);
  });
});
