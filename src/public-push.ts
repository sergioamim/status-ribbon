import { pwaCopy } from "./core/pwa-copy";

const deviceStorageKey = "status-ribbon.push-device.v1";
const subscriptionPath = "/api/v1/push/subscription";
type Browser = NonNullable<Document["defaultView"]>;
type Device = { deviceToken: string; endpoint?: string; publicKey?: string; revoking?: boolean };
type Action = "install" | "activate" | "deactivate" | "retry";
type InstallPrompt = Event & { prompt(): Promise<unknown> };

function readDevice(browser: Browser): Device | null {
  try {
    const raw: unknown = JSON.parse(browser.localStorage.getItem(deviceStorageKey) ?? "null");
    if (raw == null || typeof raw !== "object") return null;
    const { deviceToken, endpoint, publicKey, revoking } = raw as Partial<Device>;
    if (typeof deviceToken !== "string" || !/^[\w-]{43}$/.test(deviceToken)) return null;
    return {
      deviceToken,
      endpoint: typeof endpoint === "string" ? endpoint : undefined,
      publicKey: typeof publicKey === "string" ? publicKey : undefined,
      revoking: revoking === true,
    };
  } catch { return null; }
}

function encodeBase64url(browser: Browser, bytes: Uint8Array): string {
  return browser.btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function decodeVapidKey(browser: Browser, key: string): Uint8Array<ArrayBuffer> {
  if (!/^[\w-]{87}$/.test(key)) throw new Error("Invalid public Push key");
  const bytes = Uint8Array.from(browser.atob(key.replace(/-/g, "+").replace(/_/g, "/") + "="), (byte) => byte.charCodeAt(0));
  if (bytes.length !== 65 || bytes[0] !== 4) throw new Error("Invalid public Push key");
  return bytes;
}

function saveDevice(browser: Browser, device: Device) {
  browser.localStorage.setItem(deviceStorageKey, JSON.stringify(device));
}

async function jsonFrom(browser: Browser, path: string, method: string, body?: unknown): Promise<Record<string, unknown>> {
  const abort = new browser.AbortController();
  const deadline = browser.setTimeout(() => abort.abort(), 8_000);
  try {
    const response = await browser.fetch(path, {
      method,
      body: body === undefined ? undefined : JSON.stringify(body),
      headers: body === undefined ? undefined : { "Content-Type": "application/json" },
      mode: "same-origin",
      credentials: "omit",
      cache: "no-store",
      signal: abort.signal,
    });
    if (!response.ok) throw new Error("Push request failed");
    const json: unknown = await response.json();
    if (json == null || typeof json !== "object" || Array.isArray(json)) throw new Error("Invalid Push response");
    return json as Record<string, unknown>;
  } finally { browser.clearTimeout(deadline); }
}

async function serverRegistration(browser: Browser, method: "PUT" | "POST" | "DELETE", device: Device, subscription?: PushSubscription): Promise<boolean> {
  const { deviceToken, endpoint } = device;
  if (!endpoint) throw new Error("Missing Push endpoint");
  const keys = subscription?.toJSON().keys;
  if (method === "PUT" && (!keys?.p256dh || !keys.auth)) throw new Error("Missing Push device keys");
  const body = method === "PUT" ? { deviceToken, subscription: { endpoint, keys: { p256dh: keys?.p256dh, auth: keys?.auth } } } : { deviceToken, endpoint };
  const response = await jsonFrom(browser, method === "POST" ? `${subscriptionPath}/status` : subscriptionPath, method, body);
  if (typeof response.registered !== "boolean") throw new Error("Invalid Push registration response");
  return response.registered;
}

function withDeadline<T>(browser: Browser, promise: Promise<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = browser.setTimeout(() => reject(new Error("Push worker activation timed out")), 8_000);
    promise.then(resolve, reject).finally(() => browser.clearTimeout(timer));
  });
}

export function enhancePublicPush(doc: Document) {
  const browser = doc.defaultView;
  const panel = doc.querySelector<HTMLElement>("[data-status-pwa]");
  const message = panel?.querySelector<HTMLElement>("[data-pwa-message]");
  const button = panel?.querySelector<HTMLButtonElement>("[data-pwa-action]");
  if (!browser || !panel || !message || !button) return;

  const t = pwaCopy(doc.documentElement.lang === "en" ? "en" : "pt-BR");
  const { navigator } = browser;
  const displayMode = browser.matchMedia("(display-mode: standalone)");
  const ios = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  const android = /Android/.test(navigator.userAgent);
  const installed = () => displayMode.matches || (navigator as Navigator & { standalone?: boolean }).standalone === true;
  const serviceWorker = browser.isSecureContext ? navigator.serviceWorker : undefined;
  let worker: Promise<ServiceWorkerRegistration> | undefined;
  let installPrompt: InstallPrompt | undefined;
  let action: Action | undefined;
  let busy = false;
  let manager: PushManager | undefined;
  let live: PushSubscription | null = null;
  let activeKey: { text: string; bytes: Uint8Array<ArrayBuffer> } | undefined;
  const manageDevice = async <T>(operation: () => Promise<T>): Promise<T> => navigator.locks ? await navigator.locks.request(deviceStorageKey, operation) : operation();

  const show = (text: string, next?: Action, label?: string, pending = false) => {
    action = next;
    if (message.textContent !== text) message.textContent = text;
    button.hidden = !label;
    if (label && button.textContent !== label) button.textContent = label;
    if (pending) button.setAttribute("aria-disabled", "true"); else button.removeAttribute("aria-disabled");
  };
  const installState = () => show(ios ? t.installIOS : android ? t.installAndroid : t.installOther, installPrompt ? "install" : undefined, installPrompt ? t.install : undefined);
  const getWorker = () => {
    if (!serviceWorker) return undefined;
    worker ??= withDeadline(browser, serviceWorker.register("/status-sw.js", { scope: "/", updateViaCache: "none" }).then((registration) =>
      registration.active ? registration : serviceWorker.ready)).catch((error) => {
      worker = undefined;
      throw error;
    });
    return worker;
  };

  const revoke = (device: Device): Promise<boolean> => manageDevice(async () => {
    const current = readDevice(browser);
    if (device.deviceToken !== current?.deviceToken || device.endpoint !== current.endpoint) return true;
    saveDevice(browser, { ...device, revoking: true });
    const serverRevoked = navigator.onLine ? serverRegistration(browser, "DELETE", device).then((registered) => !registered, () => false) : Promise.resolve(false);
    if (live?.endpoint === device.endpoint) {
      try {
        if (live) await withDeadline(browser, live.unsubscribe());
        if (manager) live = await withDeadline(browser, manager.getSubscription());
      } catch { /* Keep the endpoint until browser cleanup can be verified. */ }
    }
    if (!await serverRevoked || (live && live.endpoint === device.endpoint)) return false;
    saveDevice(browser, { deviceToken: device.deviceToken });
    return true;
  });

  const pendingRevocation = () => show(t.pending, "retry", t.retry);
  const failedCheck = (text: string, device: Device | null) => show(text, device?.endpoint ? "deactivate" : "retry", device?.endpoint ? t.deactivate : t.retry);

  const refresh = async () => {
    if (busy) return;
    if (!installed()) { installState(); return; }
    let device = readDevice(browser);
    if (panel.dataset.pushEnabled !== "true" && !device?.endpoint) { show(t.unavailable); return; }
    if (!serviceWorker || !browser.Notification || !browser.PushManager) { show(t.noSupport); return; }

    busy = true;
    activeKey = undefined;
    if (!button.hidden) show(t.checking, undefined, button.textContent ?? t.retry, true);
    else show(t.checking);
    try {
      manager = (await getWorker())?.pushManager;
      if (!manager) { show(t.noSupport); return; }
      live = await manager.getSubscription();
      let completedRevocation = false;
      if (device?.endpoint && (device.revoking || browser.Notification.permission === "denied" || live?.endpoint !== device.endpoint)) {
        if (!await revoke(device)) { pendingRevocation(); return; }
        completedRevocation = device.revoking === true;
        device = readDevice(browser);
      }
      if (browser.Notification.permission === "denied") { show(t.denied); return; }
      if (!navigator.onLine) { failedCheck(t.noConnection, device); return; }

      const config = await jsonFrom(browser, "/api/v1/push/config", "GET");
      if (config.enabled !== true || typeof config.publicKey !== "string") {
        const canDeactivate = device?.endpoint && live;
        show(completedRevocation ? t.deactivated : t.unavailable, canDeactivate ? "deactivate" : undefined, canDeactivate ? t.deactivate : undefined);
        return;
      }
      activeKey = { text: config.publicKey, bytes: decodeVapidKey(browser, config.publicKey) };
      if (live && !device?.endpoint) {
        await live.unsubscribe();
        live = await manager.getSubscription();
        if (live) throw new Error("Unable to reset an unverified browser subscription");
      }
      if (device?.endpoint && live?.endpoint === device.endpoint) {
        const browserKey = live.options.applicationServerKey;
        const subscriptionKey = browserKey ? encodeBase64url(browser, new Uint8Array(browserKey)) : device.publicKey;
        if (subscriptionKey !== activeKey.text) {
          if (await revoke(device)) show(t.reenable, "activate", t.activate);
          else pendingRevocation();
          return;
        }
        if (await serverRegistration(browser, "POST", device)) { show(t.active, "deactivate", t.deactivate); return; }
      }
      show(completedRevocation ? t.deactivated : t.inactive, "activate", t.activate);
    } catch {
      const saved = readDevice(browser);
      if (saved?.revoking) pendingRevocation();
      else failedCheck(navigator.onLine ? t.failed : t.noConnection, saved);
    } finally { busy = false; }
  };

  const activate = async () => {
    if (!activeKey || !manager || !navigator.onLine) { show(t.noConnection, "retry", t.retry); return; }
    const key = activeKey;
    const pushManager = manager;
    busy = true;
    show(t.activating, undefined, t.activating, true);
    try {
      const device = readDevice(browser) ?? { deviceToken: encodeBase64url(browser, browser.crypto.getRandomValues(new Uint8Array(32))) };
      if (device.revoking) { pendingRevocation(); return; }
      saveDevice(browser, device);
      let subscription: PushSubscription;
      try {
        // Safari requires subscribe() to start within the gesture that prompts for permission.
        subscription = live && browser.Notification.permission === "granted"
          ? live
          : await pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key.bytes });
      } catch (error) {
        if (!(error instanceof browser.DOMException) || error.name !== "NotAllowedError") throw error;
        const permission = browser.Notification.permission;
        if (permission === "denied") { show(t.denied); message.focus(); return; }
        if (permission === "default") { show(t.dismissed, "activate", t.activate); return; }
        throw error;
      }
      live = subscription;
      await manageDevice(async () => {
        const current = readDevice(browser);
        if (current?.revoking || current?.deviceToken !== device.deviceToken) throw new Error("Push preference changed during activation");
        const selected = { deviceToken: device.deviceToken, endpoint: subscription.endpoint, publicKey: key.text };
        saveDevice(browser, selected);
        if (!await serverRegistration(browser, "PUT", selected, subscription)) throw new Error("Push registration was not confirmed");
      });
      show(t.active, "deactivate", t.deactivate);
    } catch { show(navigator.onLine ? t.failed : t.noConnection, "retry", t.retry); }
    finally { busy = false; }
  };

  const deactivate = async () => {
    const device = readDevice(browser);
    if (!device?.endpoint) { await refresh(); return; }
    busy = true;
    show(t.deactivating, undefined, t.deactivating, true);
    try {
      if (await revoke(device)) show(t.deactivated, activeKey ? "activate" : "retry", activeKey ? t.activate : t.retry);
      else pendingRevocation();
    } catch { pendingRevocation(); }
    finally { busy = false; }
  };

  button.addEventListener("click", () => {
    if (busy) return;
    if (action === "install" && installPrompt) {
      const prompt = installPrompt;
      installPrompt = undefined;
      void prompt.prompt().catch(() => {}).finally(() => { void refresh(); });
    } else if (action === "activate") void activate();
    else if (action === "deactivate") void deactivate();
    else if (action === "retry") void refresh();
  });
  browser.addEventListener("beforeinstallprompt", (event) => {
    if ("prompt" in event && typeof event.prompt === "function") {
      event.preventDefault();
      installPrompt = event as InstallPrompt;
      if (!installed()) installState();
    }
  });
  doc.addEventListener("visibilitychange", () => { if (doc.visibilityState === "visible") void refresh(); });
  browser.addEventListener("pageshow", () => { void refresh(); });
  browser.addEventListener("online", () => { void refresh(); });
  browser.addEventListener("storage", (event) => { if (event.key === deviceStorageKey) void refresh(); });
  displayMode.addEventListener("change", () => { void refresh(); });
  void getWorker()?.catch(() => { /* The public page remains available. */ });
  void refresh();
}
