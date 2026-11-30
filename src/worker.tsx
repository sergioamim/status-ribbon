import { z } from "zod";
import type { PublicStatusSnapshot } from "./contracts";
import {
  advanceTemporalState,
  cancelMaintenance,
  createComponent,
  createIncident,
  createMaintenance,
  createOverride,
  expireOverride,
  ingestAlertObservation,
  loadAdminBootstrap,
  loadAdminIncident,
  loadAuditLog,
  loadSnapshot,
  reorderComponent,
  retainRawObservations,
  rollupCurrentDay,
  runScheduledProbes,
  StatusValidationError,
  testComponentProbe,
  transitionIncident,
  unknownSnapshot,
  updateComponent,
  updateIncidentDetails,
  withFreshness,
  type Env,
} from "./runtime";
import { underRateLimit, validHmac, validPreviewAccess } from "./security";
import {
  adminAccountExists, adminCsrfCookie, adminCsrfValid, allowsLocalBootstrap, createFirstAdmin, enableAdminTotp,
  loginAdmin, prepareTotpEnrollment, readAdminSession, revokeAdminSession,
} from "./admin-auth";
import { loginCredentials, setupCredentials } from "./admin-credentials";
import { renderAuthPage } from "./admin-auth-page";
import { AdminPage, PublicPage, renderPage } from "./view";
import { matchPublicApi, matchPublicPage, publicApiPayload, resolvePublicPage, sanitizePublicSnapshot } from "./public-model";
import { parseStatusConfig, readSiteSettings, seedStatusConfig, serializeStatusConfig, siteSettingsStatement, statusAppearanceSchema } from "./core/config";
import { publicationAudit, seedIncidentFiles, serializeIncidentFile, setPostmortem, slugSchema } from "./admin-content";
import { PROBE_TIMEOUT_MIN_MS, PROBE_TIMEOUT_MAX_MS, isSafeProbe } from "./probes";
import { confirmSignalCoverage, ingestAlertOccurrence } from "./signal-store";
import { cloudflareScheduler } from "./adapters/cloudflare/bindings";
import { pendingPublication, queuePublicSnapshot, reconcilePublicSnapshot } from "./snapshot-publication";
import { handlePushEndpoint } from "./push-subscriptions";
import { getPushVapid } from "./web-push";

export { StatusPublication } from "./snapshot-publication";

const componentInput = z.object({ slug: z.string().regex(/^[a-z0-9-]+$/), name: z.string().trim().min(2).max(80), description: z.string().trim().min(8).max(280), order: z.number().int().positive(), signalMode: z.enum(["SYNTHETIC", "ALERTMANAGER", "MANUAL", "COMPOSITE"]) });
const componentUpdateInput = componentInput.omit({ slug: true, order: true }).extend({ active: z.boolean(), visible: z.boolean() });
const reorderInput = z.object({ order: z.number().int().positive() });
const alertInput = z.object({ alertId: z.string().regex(/^[A-Za-z0-9_.:-]+$/).max(120), state: z.enum(["OPERATIONAL", "DEGRADED", "PARTIAL_OUTAGE", "MAJOR_OUTAGE"]), fingerprint: z.string().min(8).max(200), startsAt: z.string().datetime() });
const signedEventInput = alertInput.extend({
  occurrenceId: z.string().min(1).max(256).optional(),
  observedAt: z.string().datetime().optional(),
  transition: z.enum(["firing", "resolved"]).optional(),
  sourceKey: z.string().regex(/^[A-Za-z0-9_.:-]+$/).max(120).optional(),
});
const coverageInput = z.object({ alertId: z.string().max(120), confirmedAt: z.string().datetime() });
const overrideInput = z.object({ componentSlug: z.string().regex(/^[a-z0-9-]+$/), state: z.enum(["OPERATIONAL", "DEGRADED", "PARTIAL_OUTAGE", "MAJOR_OUTAGE"]), reason: z.string().trim().min(8).max(280), expiresAt: z.string().datetime() });
const incidentInput = z.object({ title: z.string().trim().min(4).max(160), impact: z.enum(["DEGRADED", "PARTIAL_OUTAGE", "MAJOR_OUTAGE"]), startedAt: z.string().datetime(), componentSlugs: z.array(z.string().regex(/^[a-z0-9-]+$/)).min(1), message: z.string().trim().min(8).max(1000) });
const incidentUpdateInput = incidentInput.pick({ title: true, impact: true, componentSlugs: true });
const incidentTransitionInput = z.object({ state: z.enum(["IDENTIFIED", "MONITORING", "RESOLVED", "INVESTIGATING"]), message: z.string().trim().min(8).max(1000), occurredAt: z.string().datetime() });
const groupInput = z.object({ slug: slugSchema, name: z.string().trim().min(1).max(100), description: z.string().trim().max(280), order: z.number().int().min(1), visible: z.boolean() });
const monitorInput = z.object({
  url: z.string().max(2_048).nullable(), timeoutMs: z.number().int().min(PROBE_TIMEOUT_MIN_MS).max(PROBE_TIMEOUT_MAX_MS),
  degradedThresholdMs: z.number().int().positive().nullable(), groupSlug: slugSchema.nullable(),
  failureThreshold: z.number().int().min(1).max(20), recoveryThreshold: z.number().int().min(1).max(20),
}).refine(input => input.degradedThresholdMs == null || input.degradedThresholdMs < input.timeoutMs, { path: ["degradedThresholdMs"], message: "Use um limiar menor que o timeout." });
const fileInput = z.object({ contents: z.string().min(1).max(64_000) });
const maintenanceInput = z.object({ title: z.string().trim().min(4).max(160), description: z.string().trim().min(8).max(1000), startsAt: z.string().datetime(), endsAt: z.string().datetime(), componentSlugs: z.array(z.string().regex(/^[a-z0-9-]+$/)).min(1) });
const MAX_BODY_BYTES = 16 * 1024;
const correlationId = () => crypto.randomUUID();
const logOperation = (correlation: string, operation: string, result: "ok" | "error" | "rejected", startedAt: number, details: Record<string, string | number | boolean | null> = {}) => {
  console.log(JSON.stringify({ correlationId: correlation, operation, result, durationMs: Math.max(0, Date.now() - startedAt), ...details }));
};
const isStaticAsset = (pathname: string) => pathname === "/status-client.js" || pathname.startsWith("/brand/") || /\.(?:avif|css|gif|ico|jpe?g|js|png|svg|webmanifest|webp)$/i.test(pathname);
const SECURITY_HEADERS = { "Content-Security-Policy": "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self'; img-src 'self' https:; base-uri 'none'; frame-ancestors 'none'", "Referrer-Policy": "strict-origin-when-cross-origin", "X-Content-Type-Options": "nosniff", "X-Frame-Options": "DENY", "Permissions-Policy": "geolocation=(), microphone=(), camera=()" };
const json = (body: unknown, status = 200, headers: HeadersInit = {}) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...headers } });
const error = (id: string, status: number, code: string, message: string, fieldErrors?: Record<string, string>) => json({ error: message, code, fieldErrors, correlationId: id }, status, { ...SECURITY_HEADERS, "X-Request-Id": id });
const headersFor = (request: Request, noindex: boolean): HeadersInit => ({ ...SECURITY_HEADERS, "X-Request-Id": request.headers.get("X-Request-Id") ?? correlationId(), ...(noindex ? { "X-Robots-Tag": "noindex, nofollow" } : {}) });
const ifNoneMatchMatches = (value: string | null, etag: string): boolean => value?.split(",").some((candidate) => {
  const tag = candidate.trim();
  return tag === "*" || tag.replace(/^W\//i, "") === etag;
}) ?? false;
async function boundedBytes(request: Request, limit = MAX_BODY_BYTES): Promise<Uint8Array<ArrayBuffer> | null> {
  if (Number(request.headers.get("Content-Length") ?? "0") > limit) return null;
  if (!request.body) return new Uint8Array();
  const reader = request.body.getReader();
  const chunks = [];
  let size = 0;
  try {
    for (;;) {
      const next = await reader.read();
      if (next.done) break;
      size += next.value.byteLength;
      if (size > limit) {
        void reader.cancel().catch(() => undefined);
        return null;
      }
      chunks.push(next.value);
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}
async function boundedBody(request: Request, limit = MAX_BODY_BYTES): Promise<string | null> {
  const bytes = await boundedBytes(request, limit);
  return bytes == null ? null : new TextDecoder().decode(bytes);
}
async function parseJsonBody(request: Request, limit = MAX_BODY_BYTES): Promise<{ value: unknown } | { error: "BODY_TOO_LARGE" | "INVALID_JSON" }> {
  const text = await boundedBody(request, limit);
  if (text === null) return { error: "BODY_TOO_LARGE" };
  try { return { value: JSON.parse(text) as unknown }; } catch { return { error: "INVALID_JSON" }; }
}

async function currentSnapshot(env: Env, correlation: string): Promise<{ snapshot: PublicStatusSnapshot; source: "kv" | "unknown" }> {
  const configuredStaleness = Number(env.STATUS_STALENESS_SECONDS ?? "900");
  const staleness = Number.isFinite(configuredStaleness) ? Math.max(60, configuredStaleness) : 900;
  try {
    const fromKv = await loadSnapshot(env);
    return fromKv ? { snapshot: sanitizePublicSnapshot(withFreshness(fromKv, staleness)), source: "kv" } : { snapshot: unknownSnapshot(new Date(Math.floor(Date.now() / 60_000) * 60_000).toISOString()), source: "unknown" };
  } catch {
    console.error(JSON.stringify({ correlationId: correlation, operation: "kv.snapshot_read", result: "error" }));
    throw new Error("snapshot_read_failed");
  }
}
function attemptPublication(env: Env, requestId: string, ctx?: ExecutionContext) {
  const job = reconcilePublicSnapshot(env).catch(() => {
    console.error(JSON.stringify({ correlationId: requestId, operation: "snapshot.publish", result: "pending" }));
  });
  if (ctx) ctx.waitUntil(job);
  return job;
}
function configuredProbeTargets(env: Env) {
  if (Array.isArray(env.STATUS_PROBE_ALLOWLIST)) return env.STATUS_PROBE_ALLOWLIST;
  if (typeof env.STATUS_PROBE_ALLOWLIST === "string") {
    try {
      const parsed: unknown = JSON.parse(env.STATUS_PROBE_ALLOWLIST);
      return Array.isArray(parsed) && parsed.every(value => typeof value === "string") ? parsed as string[] : [];
    } catch { return []; }
  }
  return env.STATUS_CONFIG ? parseStatusConfig(env.STATUS_CONFIG).probeAllowlist : [];
}

export function resolveAlertComponent(env: Env, alertId: string): string | null {
  try {
    const mapping = JSON.parse(env.STATUS_ALERT_COMPONENT_MAP ?? "{}") as Record<string, unknown>;
    const component = mapping[alertId];
    return typeof component === "string" && /^[a-z0-9-]+$/.test(component) ? component : null;
  } catch { return null; }
}

function fieldErrors(result: z.ZodSafeParseError<unknown>): Record<string, string> {
  return Object.fromEntries(result.error.issues.map((issue) => [String(issue.path[0] ?? "form"), issue.message]));
}

const noStore = "no-store";
const adminRedirect = (request: Request, pathname: string, cookie?: string) => {
  const headers = new Headers(headersFor(request, true));
  headers.set("Location", pathname);
  headers.set("Cache-Control", noStore);
  if (cookie) headers.append("Set-Cookie", cookie);
  return new Response(null, { status: 303, headers });
};

async function handleAdminEntry(request: Request, url: URL, env: Env, requestId: string) {
  const setup = url.pathname === "/admin/setup";
  const initialized = await adminAccountExists(env.STATUS_DB);
  const tokenRequired = Boolean(env.STATUS_BOOTSTRAP_TOKEN);
  const setupEnabled = tokenRequired || allowsLocalBootstrap(request, env);
  if (setup && (initialized || !setupEnabled)) return error(requestId, 404, "SETUP_UNAVAILABLE", "A inicialização administrativa está indisponível.");
  if (!setup && !initialized && setupEnabled) return adminRedirect(request, "/admin/setup");
  const html = (status = 200, message?: string, errors?: Record<string, string>) =>
    new Response(renderAuthPage({ setup, tokenRequired, message, fieldErrors: errors }), {
      status, headers: { ...headersFor(request, true), "Cache-Control": noStore, "Content-Type": "text/html; charset=utf-8" },
    });
  if (request.method === "GET") return html();
  if (request.method !== "POST") return error(requestId, 405, "METHOD_NOT_ALLOWED", "Método não permitido.");
  if (request.headers.get("Origin") !== url.origin) return error(requestId, 403, "ORIGIN_INVALID", "Origem da solicitação inválida.");
  if (!request.headers.get("Content-Type")?.startsWith("application/x-www-form-urlencoded")) return html(415, "Formato de formulário inválido.");
  const text = await boundedBody(request);
  if (text === null) return html(413, "O formulário excede o limite permitido.");
  const input = Object.fromEntries(new URLSearchParams(text));
  if (setup) {
    const parsed = setupCredentials.safeParse(input);
    if (!parsed.success) return html(400, "Confira os campos do formulário.", fieldErrors(parsed));
    const result = await createFirstAdmin(request, env, parsed.data);
    if (result === "closed") return error(requestId, 404, "SETUP_UNAVAILABLE", "A inicialização administrativa está indisponível.");
    if (result === "denied") return html(403, "Não foi possível inicializar o administrador.");
    return adminRedirect(request, "/admin/login");
  }
  const parsed = loginCredentials.safeParse(input);
  if (!parsed.success) return html(400, "Confira os campos do formulário.", fieldErrors(parsed));
  const authenticated = await loginAdmin(request, env, parsed.data);
  if (authenticated.outcome === "authenticated") return adminRedirect(request, "/admin", authenticated.cookie);
  return authenticated.outcome === "limited"
    ? html(429, "Muitas tentativas. Aguarde e tente novamente.")
    : html(401, "Credenciais inválidas.");
}

async function handleAdmin(request: Request, url: URL, env: Env, requestId: string): Promise<Response> {
  if (url.pathname === "/admin/setup" || url.pathname === "/admin/login") return handleAdminEntry(request, url, env, requestId);
  const operator = await readAdminSession(request, env.STATUS_DB);
  if (!operator) {
    if (url.pathname === "/admin" && request.method === "GET") {
      const canInitialize = (env.STATUS_BOOTSTRAP_TOKEN || allowsLocalBootstrap(request, env)) && !await adminAccountExists(env.STATUS_DB);
      return adminRedirect(request, canInitialize ? "/admin/setup" : "/admin/login");
    }
    return error(requestId, 401, "ACCESS_DENIED", "Acesso administrativo negado.");
  }
  if (url.pathname === "/admin" && request.method === "GET") {
    return new Response(renderPage(<AdminPage email={operator.email} csrf={operator.csrf} />), {
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": noStore,
        "Set-Cookie": adminCsrfCookie(operator.csrf),
        ...headersFor(request, true),
      },
    });
  }
  if (url.pathname === "/admin/api/bootstrap" && request.method === "GET") {
    const bootstrap = await loadAdminBootstrap(env.STATUS_DB, env.STATUS_UPTIME_POLICY === "v1" ? "v1" : "v2");
    const settings = await readSiteSettings(env.STATUS_DB, parseStatusConfig(env.STATUS_CONFIG));
    const { brand, palette, locale, timezone, defaultTheme } = settings;
    return json({ ...bootstrap, appearance: { brand, palette, locale, timezone, defaultTheme }, publicationPending: !!await pendingPublication(env) }, 200, headersFor(request, true));
  }
  if (url.pathname === "/admin/api/audit" && request.method === "GET") {
    const entityType = url.searchParams.get("entityType") ?? undefined;
    const action = url.searchParams.get("action") ?? undefined;
    const requestedLimit = Number(url.searchParams.get("limit") ?? "50");
    return json(await loadAuditLog(env.STATUS_DB, { entityType, action, limit: Number.isFinite(requestedLimit) ? requestedLimit : 50 }), 200, headersFor(request, true));
  }
  if (url.pathname === "/admin/api/git/config" && request.method === "GET") {
    const config = await readSiteSettings(env.STATUS_DB, parseStatusConfig(env.STATUS_CONFIG));
    const { components: currentComponents, groups: currentGroups } = await loadAdminBootstrap(env.STATUS_DB);
    const probeAllowlist = [...new Set(configuredProbeTargets(env) ?? [])].filter(url => {
      try { return isSafeProbe({ url, timeoutMs: 5_000 }, [url]); } catch { return false; }
    });
    const groups = currentGroups.map(({ slug, name, description, visible }) => ({ slug, name, description, visible }));
    const components: typeof config.components = [];
    for (const row of currentComponents) {
      const url = row.url && isSafeProbe({ url: row.url, timeoutMs: row.timeoutMs }, probeAllowlist) ? row.url : undefined;
      if (row.signalMode === "SYNTHETIC" && !url) return error(requestId, 409, "MISSING_PROBE", "Configure um probe autorizado para todos os componentes sintéticos antes de exportar.");
      const probe = url ? { url, timeoutMs: row.timeoutMs, expectedContent: row.expectedContent ?? undefined, degradedThresholdMs: row.degradedThresholdMs ?? undefined } : undefined;
      components.push({
        slug: row.slug, name: row.name, description: row.description, active: row.active, visible: row.visible,
        group: row.groupSlug ?? undefined, signalMode: row.signalMode, cooldownSeconds: row.cooldownSeconds,
        failureThreshold: row.failureThreshold, recoveryThreshold: row.recoveryThreshold, probe,
      });
    }
    return new Response(serializeStatusConfig({ ...config, groups, components, probeAllowlist }), {
      headers: { ...headersFor(request, true), "Content-Type": "text/yaml; charset=utf-8", "Content-Disposition": 'attachment; filename="status.config.yaml"', "Cache-Control": noStore },
    });
  }
  const exportIncident = url.pathname.match(/^\/admin\/api\/git\/incidents\/([A-Za-z0-9-]+)$/);
  if (exportIncident && request.method === "GET") {
    const entry = await loadAdminIncident(env.STATUS_DB, exportIncident[1]);
    if (!entry) return error(requestId, 404, "NOT_FOUND", "Incidente não encontrado.");
    return new Response(serializeIncidentFile(entry), {
      headers: { ...headersFor(request, true), "Content-Type": "text/markdown; charset=utf-8", "Content-Disposition": 'attachment; filename="' + entry.id + '.md"', "Cache-Control": noStore },
    });
  }
  if (!["POST", "PATCH", "PUT", "DELETE"].includes(request.method)) return error(requestId, 404, "NOT_FOUND", "Rota administrativa não encontrada.");
  if (!adminCsrfValid(request, operator.csrf)) return error(requestId, 403, "CSRF_INVALID", "Proteção CSRF inválida.");
  if (url.pathname === "/admin/api/logout" && request.method === "POST") {
    const headers = new Headers(headersFor(request, true));
    for (const cookie of await revokeAdminSession(env.STATUS_DB, operator.sessionId)) headers.append("Set-Cookie", cookie);
    headers.set("Cache-Control", noStore);
    return new Response(null, { status: 204, headers });
  }
  if (url.pathname === "/admin/api/totp/enrollment" && request.method === "POST") {
    const result = await prepareTotpEnrollment(env, operator.userId);
    return result ? json(result, 200, headersFor(request, true)) : error(requestId, 409, "TOTP_UNAVAILABLE", "Autenticação em duas etapas indisponível.");
  }
  try {
    const maintenanceCancelMatch = url.pathname.match(/^\/admin\/api\/maintenances\/([A-Za-z0-9-]+)\/cancel$/);
    if (maintenanceCancelMatch && request.method === "POST") {
      await cancelMaintenance(env.STATUS_DB, operator.email, maintenanceCancelMatch[1]);
      return json({ ok: true, publication: "pending", correlationId: requestId }, 200, headersFor(request, true));
    }
    const overrideExpireMatch = url.pathname.match(/^\/admin\/api\/overrides\/([A-Za-z0-9-]+)\/expire$/);
    if (overrideExpireMatch && request.method === "POST") {
      await expireOverride(env.STATUS_DB, operator.email, overrideExpireMatch[1]);
      return json({ ok: true, publication: "pending", correlationId: requestId }, 200, headersFor(request, true));
    }
    const body = await parseJsonBody(request, url.pathname.startsWith("/admin/api/git/") ? 128_000 : MAX_BODY_BYTES);
    if ("error" in body) return error(requestId, body.error === "BODY_TOO_LARGE" ? 413 : 400, body.error, body.error === "BODY_TOO_LARGE" ? "A solicitação excede o limite permitido." : "JSON inválido.");
    const studio = await handleStudioMutation(request, url, env, requestId, operator.email, body.value);
    if (studio) return studio;
    if (url.pathname === "/admin/api/totp" && request.method === "POST") {
      const parsed = z.object({ enrollment: z.string().max(128), code: z.string().regex(/^\d{6}$/) }).safeParse(body.value);
      if (!parsed.success) return error(requestId, 400, "INVALID_TOTP", "Código inválido.", fieldErrors(parsed));
      if (!await enableAdminTotp(env, operator.userId, parsed.data.enrollment, parsed.data.code)) return error(requestId, 400, "INVALID_TOTP", "Não foi possível ativar a autenticação em duas etapas.");
      return json({ ok: true }, 200, headersFor(request, true));
    }
    if (url.pathname === "/admin/api/components" && request.method === "POST") {
      const parsed = componentInput.safeParse(body.value);
      if (!parsed.success) return error(requestId, 400, "INVALID_COMPONENT", "Dados do componente inválidos.", fieldErrors(parsed));
      await createComponent(env.STATUS_DB, operator.email, parsed.data);
      return json({ ok: true, publication: "pending", correlationId: requestId }, 201, headersFor(request, true));
    }
    const componentMatch = url.pathname.match(/^\/admin\/api\/components\/([a-z0-9-]+)$/);
    if (componentMatch && request.method === "PATCH") {
      const parsed = componentUpdateInput.safeParse(body.value);
      if (!parsed.success) return error(requestId, 400, "INVALID_COMPONENT", "Dados do componente inválidos.", fieldErrors(parsed));
      await updateComponent(env.STATUS_DB, operator.email, componentMatch[1], parsed.data);
      return json({ ok: true, publication: "pending", correlationId: requestId }, 200, headersFor(request, true));
    }
    const reorderMatch = url.pathname.match(/^\/admin\/api\/components\/([a-z0-9-]+)\/order$/);
    if (reorderMatch && request.method === "POST") {
      const parsed = reorderInput.safeParse(body.value);
      if (!parsed.success) return error(requestId, 400, "INVALID_ORDER", "Ordem inválida.", fieldErrors(parsed));
      await reorderComponent(env.STATUS_DB, operator.email, reorderMatch[1], parsed.data.order);
      return json({ ok: true, publication: "pending", correlationId: requestId }, 200, headersFor(request, true));
    }
    if (url.pathname === "/admin/api/incidents" && request.method === "POST") {
      const parsed = incidentInput.safeParse(body.value);
      if (!parsed.success) return error(requestId, 400, "INVALID_INCIDENT", "Dados do incidente inválidos.", fieldErrors(parsed));
      await createIncident(env.STATUS_DB, operator.email, parsed.data);
      return json({ ok: true, publication: "pending", correlationId: requestId }, 201, headersFor(request, true));
    }
    const incidentMatch = url.pathname.match(/^\/admin\/api\/incidents\/([A-Za-z0-9-]+)$/);
    if (incidentMatch && request.method === "PATCH") {
      const parsed = incidentUpdateInput.safeParse(body.value);
      if (!parsed.success) return error(requestId, 400, "INVALID_INCIDENT", "Dados do incidente inválidos.", fieldErrors(parsed));
      await updateIncidentDetails(env.STATUS_DB, operator.email, incidentMatch[1], parsed.data);
      return json({ ok: true, publication: "pending", correlationId: requestId }, 200, headersFor(request, true));
    }
    const transitionMatch = url.pathname.match(/^\/admin\/api\/incidents\/([A-Za-z0-9-]+)\/transitions$/);
    if (transitionMatch && request.method === "POST") {
      const parsed = incidentTransitionInput.safeParse(body.value);
      if (!parsed.success) return error(requestId, 400, "INVALID_INCIDENT_TRANSITION", "Atualização de incidente inválida.", fieldErrors(parsed));
      await transitionIncident(env.STATUS_DB, operator.email, transitionMatch[1], parsed.data.state, parsed.data.message, parsed.data.occurredAt);
      return json({ ok: true, publication: "pending", correlationId: requestId }, 200, headersFor(request, true));
    }
    if (url.pathname === "/admin/api/maintenances" && request.method === "POST") {
      const parsed = maintenanceInput.safeParse(body.value);
      if (!parsed.success) return error(requestId, 400, "INVALID_MAINTENANCE", "Dados da manutenção inválidos.", fieldErrors(parsed));
      await createMaintenance(env.STATUS_DB, operator.email, parsed.data);
      return json({ ok: true, publication: "pending", correlationId: requestId }, 201, headersFor(request, true));
    }
    if (url.pathname === "/admin/api/overrides" && request.method === "POST") {
      const parsed = overrideInput.safeParse(body.value);
      if (!parsed.success) return error(requestId, 400, "INVALID_OVERRIDE", "Dados do override inválidos.", fieldErrors(parsed));
      if (!await createOverride(env.STATUS_DB, operator.email, parsed.data)) return error(requestId, 400, "INVALID_OVERRIDE", "Componente ou expiração inválidos.", { expiresAt: "Informe uma expiração futura para um componente ativo." });
      return json({ ok: true, publication: "pending", correlationId: requestId }, 201, headersFor(request, true));
    }
  } catch (caught) {
    if (caught instanceof StatusValidationError) return error(requestId, 400, caught.code, caught.message, caught.fieldErrors);
    throw caught;
  }
  return error(requestId, 404, "NOT_FOUND", "Rota administrativa não encontrada.");
}

async function handleStudioMutation(request: Request, url: URL, env: Env, requestId: string, actor: string, value: unknown): Promise<Response | undefined> {
  const db = env.STATUS_DB;
  const at = new Date().toISOString();
  const mutation = (status = 200) => json({ ok: true, publication: "pending" }, status, headersFor(request, true));
  if (url.pathname === "/admin/api/appearance" && request.method === "PUT") {
    const parsed = statusAppearanceSchema.safeParse(value);
    if (!parsed.success) return error(requestId, 400, "INVALID_APPEARANCE", "Aparência inválida.", fieldErrors(parsed));
    await db.batch([siteSettingsStatement(db, parsed.data, at, true), publicationAudit(db, actor, "appearance.updated", "site_settings", "1", at)]);
    return mutation();
  }
  if (url.pathname === "/admin/api/groups" && request.method === "PUT") {
    const parsed = groupInput.safeParse(value);
    if (!parsed.success) return error(requestId, 400, "INVALID_GROUP", "Grupo inválido.", fieldErrors(parsed));
    const group = parsed.data;
    await db.batch([
      db.prepare("INSERT INTO status_component_groups (id, slug, name, description, display_order, visible, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(slug) DO UPDATE SET name = excluded.name, description = excluded.description, display_order = excluded.display_order, visible = excluded.visible, updated_at = excluded.updated_at")
        .bind(crypto.randomUUID(), group.slug, group.name, group.description, group.order, Number(group.visible), at, at),
      publicationAudit(db, actor, "group.saved", "component_group", group.slug, at),
    ]);
    return mutation();
  }
  const postmortem = url.pathname.match(/^\/admin\/api\/incidents\/([A-Za-z0-9-]+)\/postmortem$/);
  if (postmortem && request.method === "PUT") {
    const parsed = z.object({ markdown: z.string().trim().min(1).max(12_000) }).safeParse(value);
    if (!parsed.success) return error(requestId, 400, "INVALID_POSTMORTEM", "Texto inválido.", fieldErrors(parsed));
    await setPostmortem(db, postmortem[1], parsed.data.markdown, actor);
    return mutation();
  }
  const monitor = url.pathname.match(/^\/admin\/api\/components\/([a-z0-9-]+)\/(monitor|probe-test|manual-coverage)$/);
  if (monitor) {
    if (monitor[2] === "probe-test" && request.method === "POST") {
      const result = await testComponentProbe(db, monitor[1], env.STATUS_PROBE_FETCH, configuredProbeTargets(env));
      return result ? json(result, 200, headersFor(request, true)) : error(requestId, 404, "NOT_FOUND", "Probe não encontrado.");
    }
    if (monitor[2] === "manual-coverage" && request.method === "POST") {
      const parsed = z.object({ minutes: z.number().int().min(1).max(1440) }).safeParse(value);
      if (!parsed.success) return error(requestId, 400, "INVALID_COVERAGE", "Vigência inválida.", fieldErrors(parsed));
      const validUntil = new Date(Date.parse(at) + parsed.data.minutes * 60_000).toISOString();
      if (!await confirmSignalCoverage(db, { componentSlug: monitor[1], source: "MANUAL", confirmedAt: at, validUntil },
        publicationAudit(db, actor, "component.coverage_confirmed", "component", monitor[1], at))) {
        return error(requestId, 400, "INVALID_COMPONENT", "O componente não aceita confirmação manual.");
      }
      return mutation();
    }
    if (monitor[2] === "monitor" && request.method === "PUT") {
      const parsed = monitorInput.safeParse(value);
      if (!parsed.success) return error(requestId, 400, "INVALID_MONITOR", "Configuração inválida.", fieldErrors(parsed));
      const settings = parsed.data;
      if (settings.url && !isSafeProbe({ url: settings.url, timeoutMs: settings.timeoutMs }, configuredProbeTargets(env))) {
        return error(requestId, 400, "INVALID_TARGET", "Destino fora da allowlist.", { url: "Use uma URL HTTPS autorizada." });
      }
      const existing = await db.prepare("SELECT id, signal_mode AS signalMode FROM status_components WHERE slug = ?")
        .bind(monitor[1]).first<{ id: string; signalMode: string }>();
      if (!existing) return error(requestId, 404, "NOT_FOUND", "Componente não encontrado.");
      if (existing.signalMode === "SYNTHETIC" && !settings.url) return error(requestId, 400, "INVALID_TARGET", "Um componente sintético exige probe.", { url: "Informe a URL." });
      const group = settings.groupSlug ? await db.prepare("SELECT id FROM status_component_groups WHERE slug = ?").bind(settings.groupSlug).first<{ id: string }>() : null;
      if (settings.groupSlug && !group) return error(requestId, 400, "INVALID_GROUP", "Grupo não encontrado.", { groupSlug: "Escolha um grupo existente." });
      await db.batch([
        db.prepare("UPDATE status_components SET probe_url = ?, timeout_ms = ?, degraded_threshold_ms = ?, group_id = ?, failure_threshold = ?, recovery_threshold = ?, updated_at = ? WHERE id = ?")
          .bind(settings.url, settings.timeoutMs, settings.degradedThresholdMs, group?.id ?? null, settings.failureThreshold, settings.recoveryThreshold, at, existing.id),
        publicationAudit(db, actor, "component.monitor_updated", "component", existing.id, at),
      ]);
      return mutation();
    }
  }
  if (request.method === "POST" && (url.pathname === "/admin/api/git/config" || url.pathname === "/admin/api/git/incidents")) {
    const parsed = fileInput.safeParse(value);
    if (!parsed.success) return error(requestId, 400, "INVALID_IMPORT", "Arquivo inválido.", fieldErrors(parsed));
    if (url.pathname.endsWith("/incidents")) {
      await seedIncidentFiles(db, [parsed.data], actor, false);
    } else {
      let config: ReturnType<typeof parseStatusConfig>;
      try { config = parseStatusConfig(parsed.data.contents); } catch { return error(requestId, 400, "INVALID_IMPORT", "Verifique o conteúdo do YAML."); }
      if (config.components.some(component => component.probe && !isSafeProbe(component.probe, configuredProbeTargets(env)))) {
        return error(requestId, 400, "INVALID_TARGET", "O arquivo contém probes fora da allowlist.");
      }
      await seedStatusConfig(db, config, new Date(at), publicationAudit(db, actor, "config.imported", "seed", "config", at));
    }
    return mutation(201);
  }
  return undefined;
}

const statusWorker = {
  async fetch(request: Request, env: Env, ctx?: ExecutionContext): Promise<Response> {
    const requestId = correlationId(); const startedAt = Date.now(); const url = new URL(request.url); const noindex = env.STATUS_PUBLIC_INDEXING !== "index";
    try {
      if (["POST", "PUT", "PATCH"].includes(request.method) && !url.pathname.startsWith("/admin/api/git/") && Number(request.headers.get("Content-Length") ?? "0") > MAX_BODY_BYTES) return error(requestId, 413, "BODY_TOO_LARGE", "A solicitação excede o limite permitido.");
      if (isStaticAsset(url.pathname)) {
        const asset = await env.ASSETS.fetch(request);
        if (asset.status !== 404) {
          if (url.pathname !== "/status-sw.js") return asset;
          const headers = new Headers(asset.headers);
          headers.set("Cache-Control", "no-cache");
          headers.delete("Expires");
          return new Response(asset.body, { status: asset.status, headers });
        }
      }
      if (url.pathname.startsWith("/api/v1/push/")) {
        const response = await handlePushEndpoint(request, env);
        const headers = new Headers(response.headers);
        new Headers(headersFor(request, true)).forEach((value, key) => headers.set(key, value));
        headers.set("Cache-Control", "no-store");
        return new Response(response.body, { status: response.status, headers });
      }
      const clientIp = request.headers.get("CF-Connecting-IP") ?? "anonymous";
      const api = request.method === "GET" ? matchPublicApi(url.pathname) : null;
      if (api) {
        if (!await underRateLimit(env, `public:${clientIp}`, 120)) return error(requestId, 429, "RATE_LIMITED", "Limite de requisições excedido.");
        const current = await currentSnapshot(env, requestId);
        const snapshot = current.snapshot;
        const payload = publicApiPayload(snapshot, api);
        if (!payload) return error(requestId, 404, "NOT_FOUND", "Recurso público não encontrado.");
        const etag = '"' + encodeURIComponent(url.pathname + ":" + snapshot.version + ":" + snapshot.freshness + (snapshot.version === "unknown" ? ":" + snapshot.generatedAt : "")) + '"';
        const headers = { ETag: etag, "Cache-Control": "public, max-age=30, stale-while-revalidate=60", ...headersFor(request, noindex) };
        const status = ifNoneMatchMatches(request.headers.get("If-None-Match"), etag) ? 304 : 200;
        logOperation(requestId, "status.api", "ok", startedAt, { status, freshness: snapshot.freshness, snapshotSource: current.source });
        return status === 304 ? new Response(null, { status, headers }) : json(payload, status, headers);
      }
      if (request.method === "POST" && ["/api/v1/ingest/alertmanager", "/api/v1/ingest/events", "/api/v1/ingest/coverage"].includes(url.pathname)) {
        if (!await underRateLimit(env, `ingest:${clientIp}`, 30)) return error(requestId, 429, "RATE_LIMITED", "Limite de ingestão excedido.");
        const bytes = await boundedBytes(request);
        if (bytes === null) return error(requestId, 413, "BODY_TOO_LARGE", "A solicitação excede o limite permitido.");
        if (!await validHmac(request, env.STATUS_INGESTION_SECRET, bytes)) {
          return error(requestId, 401, "INVALID_SIGNATURE", "Assinatura inválida.");
        }
        let value: unknown;
        try { value = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)); } catch { return error(requestId, 400, "INVALID_JSON", "JSON inválido."); }
        if (url.pathname.endsWith("/coverage")) {
          const parsed = coverageInput.safeParse(value);
          if (!parsed.success) return error(requestId, 400, "INVALID_COVERAGE", "Confirmação inválida.", fieldErrors(parsed));
          const componentSlug = resolveAlertComponent(env, parsed.data.alertId);
          const sameWindow = Math.abs(Date.now() - Date.parse(parsed.data.confirmedAt)) <= 5 * 60_000;
          if (!componentSlug || !sameWindow) return error(requestId, 400, "INVALID_COVERAGE", "Confirmação fora da janela ou sem mapeamento.");
          const validUntil = new Date(Date.parse(parsed.data.confirmedAt) + 15 * 60_000).toISOString();
          const accepted = await confirmSignalCoverage(env.STATUS_DB, { componentSlug, source: "ALERTMANAGER", confirmedAt: parsed.data.confirmedAt, validUntil });
          if (!accepted) return error(requestId, 404, "UNKNOWN_COMPONENT", "Componente de alerta não encontrado.");
          await queuePublicSnapshot(env);
          const job = attemptPublication(env, requestId, ctx);
          if (!ctx) await job;
          return json({ accepted }, 202, headersFor(request, true));
        }
        const parsed = signedEventInput.safeParse(value);
        if (!parsed.success) return error(requestId, 400, "INVALID_ALERT", "Evento inválido.", fieldErrors(parsed));
        const data = parsed.data;
        const legacy = env.STATUS_UPTIME_POLICY === "v1" && url.pathname.endsWith("/alertmanager");
        const componentSlug = resolveAlertComponent(env, data.alertId);
        if (!componentSlug) return error(requestId, 400, "UNMAPPED_ALERT", "Alerta não mapeado para componente público.");
        const generic = url.pathname.endsWith("/events");
        if (generic && (!data.occurrenceId || !data.observedAt || !data.transition)) return error(requestId, 400, "INVALID_OCCURRENCE", "Informe a ocorrência, a transição e a sua data.");
        if (!legacy && (data.transition === "resolved" || data.state === "OPERATIONAL") && !data.observedAt) {
          return error(requestId, 400, "INVALID_OCCURRENCE", "Informe a data da resolução.");
        }
        const ingested = legacy
          ? await ingestAlertObservation(env.STATUS_DB, { componentSlug, state: data.state, observedAt: data.observedAt ?? data.startsAt, fingerprint: data.fingerprint, startsAt: data.startsAt })
          : await ingestAlertOccurrence(env.STATUS_DB, {
            componentSlug, state: data.state, sourceKey: data.sourceKey ?? "alertmanager",
            occurrenceId: data.occurrenceId ?? data.fingerprint + ":" + new Date(data.startsAt).toISOString(),
            fingerprint: data.fingerprint, startedAt: data.startsAt, observedAt: data.observedAt ?? data.startsAt,
            transition: data.transition ?? (data.state === "OPERATIONAL" ? "resolved" : "firing"),
          });
        if (!ingested.accepted) return error(requestId, 404, "UNKNOWN_COMPONENT", "Componente público ou ocorrência inválidos.");
        if (!ingested.duplicate) {
          await queuePublicSnapshot(env);
          const job = attemptPublication(env, requestId, ctx);
          if (!ctx) await job;
        }
        logOperation(requestId, "ingestion.alertmanager", "ok", startedAt, { duplicate: ingested.duplicate, automaticStateChanged: ingested.automaticStateChanged });
        return json({ accepted: true, duplicate: ingested.duplicate, correlationId: requestId }, 202, headersFor(request, true));
      }
      if (url.pathname === "/admin" || url.pathname.startsWith("/admin/")) {
        const response = await handleAdmin(request, url, env, requestId);
        if (response.ok && request.method !== "GET" && url.pathname.startsWith("/admin/api/")) {
          const job = attemptPublication(env, requestId, ctx);
          if (!ctx) await job;
        }
        logOperation(requestId, "admin", response.ok ? "ok" : "rejected", startedAt, { status: response.status });
        return response;
      }
      if (url.pathname === "/healthz") {
        logOperation(requestId, "healthz", "ok", startedAt, {});
        return json({ status: "ok", correlationId: requestId }, 200, headersFor(request, true));
      }
      if (request.method !== "GET" || url.pathname.startsWith("/api/")) return error(requestId, 404, "NOT_FOUND", "Rota não encontrada.");
      if (!await underRateLimit(env, `public:${clientIp}`, 120)) return error(requestId, 429, "RATE_LIMITED", "Limite de requisições excedido.");
      const current = await currentSnapshot(env, requestId);
      const route = resolvePublicPage(current.snapshot, matchPublicPage(url.pathname));
      logOperation(requestId, "status.ssr", "ok", startedAt, { freshness: current.snapshot.freshness, snapshotSource: current.source });
      const pushEnabled = route.kind === "home" && getPushVapid(env) !== null;
      return new Response(renderPage(<PublicPage snapshot={current.snapshot} noindex={noindex || route.kind === "not-found"} route={route} pushEnabled={pushEnabled} />), {
        status: route.kind === "not-found" ? 404 : 200,
        headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "public, max-age=30, stale-while-revalidate=60", ...headersFor(request, noindex) },
      });
    } catch {
      console.error(JSON.stringify({ correlationId: requestId, operation: "fetch", result: "error" }));
      return error(requestId, 500, "INTERNAL_ERROR", "Não foi possível processar a solicitação.");
    }
  },
  async scheduled(_event: ScheduledEvent, env: Env, ctx: ExecutionContext): Promise<void> {
    const correlation = correlationId(); const startedAt = Date.now();
    ctx.waitUntil(cloudflareScheduler.dispatch(_event.scheduledTime, async scheduledAt => {
      try {
        const at = new Date(scheduledAt);
        const policy = env.STATUS_UPTIME_POLICY === "v1" ? "v1" : "v2";
        const config = parseStatusConfig(env.STATUS_CONFIG);
        if (env.STATUS_CONFIG) await seedStatusConfig(env.STATUS_DB, config, at);
        await runScheduledProbes(env.STATUS_DB, env.STATUS_PROBE_FETCH, at.toISOString(), {
          policy, allowedTargets: configuredProbeTargets(env), sampleTime: () => new Date(),
        });
        const finishedAt = new Date();
        await advanceTemporalState(env.STATUS_DB, finishedAt);
        await rollupCurrentDay(env.STATUS_DB, finishedAt, { policy });
        await retainRawObservations(env.STATUS_DB, Math.max(1, Number(env.STATUS_RAW_RETENTION_DAYS ?? "14")));
        await queuePublicSnapshot(env, at);
        await reconcilePublicSnapshot(env);
        const pending = await pendingPublication(env);
        if (pending && Date.now() - Date.parse(pending.createdAt) > Number(env.STATUS_PROPAGATION_TARGET_SECONDS ?? 120) * 1000) {
          console.warn(JSON.stringify({ correlationId: correlation, operation: "snapshot.publish", result: "delayed", revision: pending.revision }));
        }
        logOperation(correlation, "cron.reconcile", "ok", startedAt, {});
      } catch {
        console.error(JSON.stringify({ correlationId: correlation, operation: "cron.reconcile", result: "error" }));
        throw new Error("scheduled_reconcile_failed");
      }
    }));
  },
} satisfies ExportedHandler<Env>;


export default {
  async fetch(request: Request, env: Env, ctx?: ExecutionContext): Promise<Response> {
    const token = env.STATUS_PREVIEW_ACCESS_TOKEN;
    if (!token) return statusWorker.fetch(request, env, ctx);
    if (!await validPreviewAccess(request, token)) {
      return new Response("Autenticação necessária para acessar o Status experimental.", {
        status: 401,
        headers: { "WWW-Authenticate": 'Basic realm="Status experimental", charset="UTF-8"', "Cache-Control": "private, no-store",
          "Content-Type": "text/plain; charset=utf-8", "X-Robots-Tag": "noindex, nofollow" },
      });
    }
    const response = await statusWorker.fetch(request, env, ctx);
    const headers = new Headers(response.headers);
    headers.set("Cache-Control", "private, no-store");
    headers.set("X-Robots-Tag", "noindex, nofollow");
    return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
  },
  scheduled: statusWorker.scheduled,
} satisfies ExportedHandler<Env>;
