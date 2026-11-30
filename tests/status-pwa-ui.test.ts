import { Window } from "happy-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { enhancePublicPush } from "../src/public-push";

const storageKey = "status-ribbon.push-device.v1";
const endpoint = "https://web.push.apple.com/fixture";
const mockKey = (seed: number) => Buffer.from([4, ...Array<number>(64).fill(seed)]).toString("base64url");
const mockKeys = { p256dh: "provider-key", auth: "provider-auth" };
const browsers: Window[] = [];

interface SetupOptions {
  installed?: boolean;
  userAgent?: string;
  permission?: NotificationPermission;
  nextPermission?: NotificationPermission;
  device?: string;
  registered?: boolean;
  subscribed?: boolean;
  pushEnabled?: boolean;
}

function setup(options: SetupOptions = {}) {
  const testWindow = new Window({ url: "https://status.example/" });
  browsers.push(testWindow);
  const browser = testWindow as unknown as NonNullable<Document["defaultView"]>;
  const { document } = browser;
  document.documentElement.lang = "pt-BR";
  document.body.innerHTML = `<section data-status-pwa data-push-enabled="${options.pushEnabled ?? true}">
    <p data-pwa-message role="status">Instalação</p><button data-pwa-action hidden>Ativar avisos</button></section>`;
  const button = document.querySelector<HTMLButtonElement>("[data-pwa-action]")!;
  const message = document.querySelector<HTMLParagraphElement>("[data-pwa-message]")!;
  const state = {
    online: true, installed: options.installed ?? true, permission: options.permission ?? "default",
    publicKey: mockKey(1), putReachable: true, registered: options.registered ?? false,
  };
  const consentGesture = vi.fn<(settings: PushSubscriptionOptionsInit, storedDevice: string | null) => void>();
  const manager = {
    getSubscription: vi.fn(async () => subscription),
    subscribe: vi.fn(async (settings: PushSubscriptionOptionsInit) => {
      consentGesture(settings, browser.localStorage.getItem(storageKey));
      state.permission = options.nextPermission ?? "granted";
      if (state.permission !== "granted") throw new browser.DOMException("Permission not granted", "NotAllowedError");
      subscription = deviceSubscription;
      return deviceSubscription;
    }),
  };
  const deviceSubscription = {
    endpoint,
    options: { applicationServerKey: null },
    toJSON: () => ({ endpoint, keys: mockKeys }),
    unsubscribe: vi.fn(async () => { subscription = null; return true; }),
  };
  let subscription: typeof deviceSubscription | null = options.subscribed ? deviceSubscription : null;
  const registration = { active: {}, pushManager: manager };
  const serviceWorker = { register: vi.fn(async () => registration), ready: Promise.resolve(registration) };
  const prompt = vi.fn();

  const fetch = vi.fn(async (url: string, init: RequestInit) => {
    if (url === "/api/v1/push/config") return Response.json({ enabled: options.pushEnabled ?? true, publicKey: state.publicKey });
    if (init.method === "PUT") {
      if (!state.putReachable) throw new Error("Network request failed");
      state.registered = true;
    }
    if (init.method === "DELETE") state.registered = false;
    return Response.json({ registered: state.registered });
  });
  Object.defineProperties(browser, {
    fetch: { value: fetch },
    isSecureContext: { value: true },
    matchMedia: { value: () => ({ get matches() { return state.installed; }, addEventListener() {} }) },
    Notification: { value: { get permission() { return state.permission; }, requestPermission: prompt } },
    PushManager: { value: class {} },
  });
  Object.defineProperties(browser.navigator, {
    onLine: { get: () => state.online },
    userAgent: { value: options.userAgent ?? "Mozilla/5.0 (Android)" },
    serviceWorker: { value: serviceWorker },
  });
  if (options.device) browser.localStorage.setItem(storageKey, options.device);
  enhancePublicPush(document);

  const request = (method: string) => fetch.mock.calls.find((call) => call[1].method === method)?.[1];
  const persisted = () => JSON.parse(browser.localStorage.getItem(storageKey) ?? "null");
  return { browser, button, message, serviceWorker, fetch, manager, state, prompt, request, persisted, deviceSubscription, consentGesture };
}

afterEach(async () => {
  await Promise.all(browsers.splice(0).map((browser) => browser.close()));
});

describe("StatusRibbon public install and push consent", () => {
  it.each([
    ["iPhone", "Safari", "Adicionar à Tela de Início"],
    ["Android", "Chrome", "Instalar app"],
  ])("displays contextual %s installation instructions without requesting permission", async (userAgent, browserName, instructions) => {
    const app = setup({ installed: false, userAgent });
    expect(app.message.textContent).toContain(browserName);
    expect(app.message.textContent).toContain(instructions);
    expect(app.button.hidden).toBe(true);
    expect(app.prompt).not.toHaveBeenCalled();
    expect(app.manager.subscribe).not.toHaveBeenCalled();
    expect(app.fetch).not.toHaveBeenCalled();
    expect(app.serviceWorker.register).toHaveBeenCalledExactlyOnceWith("/status-sw.js", { scope: "/", updateViaCache: "none" });
    const prompt = vi.fn(async () => {});
    const install = Object.assign(new app.browser.Event("beforeinstallprompt", { cancelable: true }), { prompt });
    app.browser.dispatchEvent(install);
    expect(install.defaultPrevented).toBe(true);
    expect(app.button.textContent).toBe("Instalar aplicativo");
    app.button.click();
    expect(prompt).toHaveBeenCalledTimes(1);
    expect(app.prompt).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(app.button.hidden).toBe(true));
  });

  it("starts PushManager.subscribe inside the button gesture with proof already stored, and revalidates after reload and foreground", async () => {
    const app = setup({ userAgent: "iPhone" });
    await vi.waitFor(() => expect(app.button.hidden).toBe(false));
    expect(app.button.textContent).toBe("Ativar avisos");
    expect(app.prompt).not.toHaveBeenCalled();
    expect(app.manager.subscribe).not.toHaveBeenCalled();
    app.button.click();
    expect(app.manager.subscribe).toHaveBeenCalledExactlyOnceWith({ userVisibleOnly: true, applicationServerKey: Uint8Array.from([4, ...Array<number>(64).fill(1)]) });
    const savedBeforeSubscribe = JSON.parse(app.consentGesture.mock.calls[0][1] ?? "null");
    expect(Buffer.from(savedBeforeSubscribe.deviceToken, "base64url")).toHaveLength(32);
    expect(app.prompt).not.toHaveBeenCalled();
    app.button.click();
    await vi.waitFor(() => expect(app.message.textContent).toBe("Avisos ativos neste aparelho."));
    expect(app.manager.subscribe).toHaveBeenCalledTimes(1);
    expect(app.request("PUT")).toMatchObject({ credentials: "omit", cache: "no-store" });
    expect(JSON.parse(String(app.request("PUT")?.body))).toEqual({
      deviceToken: app.persisted().deviceToken,
      subscription: { endpoint, keys: mockKeys },
    });
    expect(app.persisted().keys).toBeUndefined();

    const reopened = setup({ permission: "granted", device: JSON.stringify(app.persisted()), subscribed: true, registered: true });
    await vi.waitFor(() => expect(reopened.message.textContent).toContain("Avisos ativos"));
    expect(JSON.parse(String(reopened.request("POST")?.body))).toEqual({ deviceToken: app.persisted().deviceToken, endpoint });
    expect(reopened.prompt).not.toHaveBeenCalled();
    expect(reopened.manager.subscribe).not.toHaveBeenCalled();
    reopened.state.registered = false;
    reopened.browser.document.dispatchEvent(new reopened.browser.Event("visibilitychange"));
    await vi.waitFor(() => expect(reopened.button.textContent).toBe("Ativar avisos"));
    expect(reopened.request("PUT")).toBeUndefined();
  });

  it("shows a denied permission without creating an enrollment and supports an unavailable channel", async () => {
    const app = setup({ nextPermission: "denied" });
    await vi.waitFor(() => expect(app.button.hidden).toBe(false));
    app.button.click();
    await vi.waitFor(() => expect(app.message.textContent).toContain("A permissão está bloqueada"));
    expect(app.button.hidden).toBe(true);
    expect(app.manager.subscribe).toHaveBeenCalledTimes(1);
    expect(app.prompt).not.toHaveBeenCalled();
    expect(app.request("PUT")).toBeUndefined();
    const disabled = setup({ pushEnabled: false });
    expect(disabled.message.textContent).toContain("Os avisos estão indisponíveis");
    expect(disabled.button.hidden).toBe(true);
    expect(disabled.prompt).not.toHaveBeenCalled();
  });

  it("lets the visitor try again after the Push API rejects with permission still at default", async () => {
    const app = setup({ nextPermission: "default" });
    await vi.waitFor(() => expect(app.button.hidden).toBe(false));
    app.button.click();
    await vi.waitFor(() => expect(app.message.textContent).toContain("Permita as notificações para ativar"));
    expect(app.button.textContent).toBe("Ativar avisos");
    expect(app.manager.subscribe).toHaveBeenCalledTimes(1);
    expect(app.prompt).not.toHaveBeenCalled();
    expect(app.request("PUT")).toBeUndefined();
  });

  it("never claims success after an unsuccessful PUT or retries enrollment without a user gesture", async () => {
    const app = setup();
    app.state.putReachable = false;
    await vi.waitFor(() => expect(app.button.hidden).toBe(false));
    app.button.click();
    await vi.waitFor(() => expect(app.message.textContent).toContain("Não foi possível confirmar a ativação"));
    expect(app.persisted().endpoint).toBe(endpoint);
    expect(app.state.registered).toBe(false);
    app.browser.dispatchEvent(new app.browser.Event("online"));
    await vi.waitFor(() => expect(app.button.textContent).toBe("Ativar avisos"));
    expect(app.fetch.mock.calls.filter((call) => call[1].method === "PUT")).toHaveLength(1);
    app.state.putReachable = true;
    app.button.click();
    await vi.waitFor(() => expect(app.message.textContent).toBe("Avisos ativos neste aparelho."));
    expect(app.manager.subscribe).toHaveBeenCalledTimes(1);
  });

  it("retains an offline opt-out across reload and revokes the same endpoint and proof upon reconnection", async () => {
    const deviceToken = Buffer.alloc(32, 9).toString("base64url");
    const device = JSON.stringify({ deviceToken, endpoint, publicKey: mockKey(1) });
    const app = setup({ device, permission: "granted", registered: true, subscribed: true });
    await vi.waitFor(() => expect(app.button.textContent).toBe("Desativar avisos"));
    app.state.online = false;
    app.button.click();
    await vi.waitFor(() => expect(app.message.textContent).toContain("Desativação pendente"));
    expect(app.deviceSubscription.unsubscribe).toHaveBeenCalledTimes(1);
    expect(app.persisted()).toMatchObject({ endpoint, revoking: true, deviceToken });
    expect(app.request("DELETE")).toBeUndefined();

    const reopened = setup({ device: JSON.stringify(app.persisted()), permission: "granted", registered: true });
    reopened.state.online = false;
    await vi.waitFor(() => expect(reopened.message.textContent).toContain("Desativação pendente"));
    reopened.state.online = true;
    reopened.browser.dispatchEvent(new reopened.browser.Event("online"));
    await vi.waitFor(() => expect(reopened.message.textContent).toBe("Avisos desativados neste aparelho."));
    expect(JSON.parse(String(reopened.request("DELETE")?.body))).toEqual({ deviceToken, endpoint });
    expect(reopened.persisted()).toEqual({ deviceToken });
    expect(reopened.request("PUT")).toBeUndefined();
  });

  it("requires fresh opt-in when the VAPID key rotates instead of silently restoring enrollment", async () => {
    const deviceToken = Buffer.alloc(32, 8).toString("base64url");
    const app = setup({ permission: "granted", registered: true, subscribed: true, device: JSON.stringify({ deviceToken, endpoint, publicKey: mockKey(1) }) });
    app.state.publicKey = mockKey(2);
    await vi.waitFor(() => expect(app.message.textContent).toContain("O serviço atualizou as chaves"));
    expect(app.request("DELETE")).toBeDefined();
    expect(app.deviceSubscription.unsubscribe).toHaveBeenCalledTimes(1);
    expect(app.request("PUT")).toBeUndefined();
    expect(app.button.textContent).toBe("Ativar avisos");
    app.button.click();
    await vi.waitFor(() => expect(app.message.textContent).toBe("Avisos ativos neste aparelho."));
    expect(app.manager.subscribe.mock.calls).toHaveLength(1);
    expect(app.persisted().publicKey).toBe(mockKey(2));
  });
});
