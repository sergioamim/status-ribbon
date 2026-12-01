import { createElement } from "react";
import { describe, expect, it } from "vitest";
import { AdminPage, PublicPage, renderPage } from "../src/view";
import type { PublicIncident, PublicStatusSnapshot } from "../src/contracts";
import { chartValues, historyMonth, historyWindow, matchPublicApi, matchPublicPage, publicApiPayload, resolvePublicPage, sanitizePublicSnapshot, type PublicPageRoute } from "../src/public-model";
import { sanitizePostmortemMarkdown } from "../src/core/markdown";

describe("monthly Status history", () => {
  it("uses the configured current month and bounds navigation to stored calendar days", () => {
    const snapshot = "2026-12-01T01:30:00.000Z";
    const timezone = "America/Sao_Paulo";
    const current = historyMonth(snapshot, undefined, timezone);
    expect(current).toMatchObject({ month: "2026-11", previous: "2026-10", next: null });
    expect(current?.days).toHaveLength(30);
    expect(historyMonth(snapshot, "2026-10", timezone)).toMatchObject({ previous: "2026-09", next: "2026-11" });
    expect(historyMonth(snapshot, "2026-12", timezone)).toBeNull();
    expect(historyMonth(snapshot, "2025-10", timezone)).toBeNull();
    expect(matchPublicPage("/history/month/2026-13")).toEqual({ kind: "not-found" });
  });
});

const postmortem = `## Causa raiz

**Correção publicada.** [Leia o relato](https://example.test/relato).

<script>maliciousScript()</script>

<img src=x onerror="maliciousImage()">

[execute](jav&#x61;script:alert%281%29) [data](data:text/html;base64,AAAA)

<img src="https://example.test/visitor-tracker.png">`;

const resolvedIncident: PublicIncident = {
  id: "incident-1", externalSlug: "instabilidade-api", title: "Instabilidade na API", impact: "PARTIAL_OUTAGE", state: "RESOLVED", startedAt: "2026-07-20T11:00:00.000Z",
  resolvedAt: "2026-07-20T11:30:00.000Z", componentSlugs: ["api", "private-db"], postmortemMarkdown: postmortem,
  updates: [
    { stage: "RESOLVED", message: "Segunda atualização.", occurredAt: "2026-07-20T11:30:00.000Z" },
    { stage: "INVESTIGATING", message: "Primeira atualização.", occurredAt: "2026-07-20T11:00:00.000Z" },
  ],
};
const activeIncident: PublicIncident = { ...resolvedIncident, id: "active", externalSlug: null, title: "Interrupção em investigação", state: "INVESTIGATING", startedAt: "2026-07-21T11:00:00.000Z", resolvedAt: null };
const maintenance = { id: "maintenance-1", title: "Manutenção concluída", description: "Atualização planejada.", state: "COMPLETED" as const, startsAt: "2026-07-19T10:00:00.000Z", endsAt: "2026-07-19T11:00:00.000Z", componentSlugs: ["api"] };
const completedIncident = { id: resolvedIncident.id, title: resolvedIncident.title, kind: "INCIDENT" as const, state: "RESOLVED" as const, occurredAt: resolvedIncident.resolvedAt!, componentSlugs: resolvedIncident.componentSlugs };
const snapshot: PublicStatusSnapshot = {
  version: "v-2026-07-21", generatedAt: "2026-07-21T12:00:00.000Z", freshness: "stale", globalState: "PARTIAL_OUTAGE",
  components: [{ id: "api", slug: "api", name: "API com nome extenso para tela móvel", description: "Serviços de dados usados pela plataforma.", order: 1, signalMode: "SYNTHETIC", automaticState: "PARTIAL_OUTAGE", effectiveState: "PARTIAL_OUTAGE", active: true, visible: true, groupId: "services" }],
  rollups: [{ componentSlug: "api", day: "2026-07-20", operationalSeconds: 7_100, degradedSeconds: 0, outageSeconds: 100, maintenanceSeconds: 0, unknownSeconds: 79_200, uptimePercent: 98.61, policyVersion: "v2" }],
  groups: [{ id: "services", slug: "services", name: "Serviços principais", description: "Serviços de uso diário.", order: 1, collapsedByDefault: true }],
  activeIncidents: [activeIncident], incidents: [resolvedIncident, activeIncident], maintenances: [], maintenanceDetails: [maintenance],
  history: [completedIncident, { id: maintenance.id, title: maintenance.title, kind: "MAINTENANCE", occurredAt: maintenance.endsAt, state: "COMPLETED", componentSlugs: ["api"] },
    { ...completedIncident, id: "old", title: "Aviso fora dos últimos 7 dias", occurredAt: "2026-06-20T12:00:00.000Z" }],
};

const render = (route: PublicPageRoute = { kind: "home" }, source = snapshot) => renderPage(createElement(PublicPage, { snapshot: source, noindex: true, route }));

describe("public status SSR", () => {
  it("renders a single strip for three months, coverage and incident links without JavaScript", () => {
    const html = render();
    expect(html).toContain("Status · Indisponibilidade parcial");
    expect(html).toContain("Mostrando a última atualização válida");
    expect(html).toContain('<details class="component-group" open="" data-collapse-on-client="true">');
    expect(html).toContain("Serviços principais");
    expect(html).toContain("API com nome extenso para tela móvel");
    expect(html.match(/data-status-day="true"/g)).toHaveLength(82);
    expect(html.match(/class="availability availability-quarter"/g)).toHaveLength(1);
    expect(html).toMatch(/class="quarter-axis"[^>]*><time dateTime="2026-05"[^>]*>mai 2026<\/time><time dateTime="2026-06"[^>]*>jun<\/time><time dateTime="2026-07"[^>]*>jul<\/time>/i);
    expect(html).toContain('class="day-button day-operational_with_notice"');
    expect(html).toMatch(/popovertarget="home-api-2026-07-20"/i);
    expect(html).toContain("98,61%");
    expect(html).toContain("Tempo de impacto equivalente");
    expect(html).toContain("Cobertura observada");
    expect(html).toContain("Lacuna de coleta");
    expect(html).toContain('href="/incidents/incident-1"');
    expect(html).toContain("Avisos recentes");
    expect(html).toContain("Interrupção em investigação");
    expect(html).toContain("Manutenção concluída");
    expect(html).not.toContain("Aviso fora dos últimos 7 dias");
    expect(html).toContain('href="/history">Mostrar histórico de avisos');
    const footer = html.match(/<\/main>(<footer\b.*?<\/footer>)/s)?.[1];
    expect(footer).toContain('href="https://github.com/sergioamim/statusok" aria-label="StatusOK no GitHub"');
    expect(footer).toContain('class="brand-light" src="/brand/statusok/svg/statusok-footer-light.svg"');
    expect(footer).toContain('class="brand-dark" src="/brand/statusok/svg/statusok-footer-dark.svg"');
    expect(footer).toContain('<svg aria-hidden="true" viewBox="0 0 16 16"');
    expect(html).toContain('<link rel="icon" href="/brand/statusok/favicon/favicon.svg" type="image/svg+xml"/>');
    expect(html).toContain('<link rel="apple-touch-icon" href="/brand/statusok/favicon/apple-touch-icon.png"/>');
  });

  it("shows the overall health above the charts and keeps missing coverage unconfirmed", () => {
    const components = snapshot.components.map((component) => ({ ...component, effectiveState: "OPERATIONAL" as const }));
    const operational = { ...snapshot, components, globalState: "OPERATIONAL" as const, freshness: "fresh" as const };
    const healthy = render({ kind: "home" }, operational);
    expect(healthy).toMatch(/data-overview-state="OPERATIONAL".*<h1 id="status-summary-title">Todos os sistemas operacionais<\/h1>/s);
    expect(healthy.indexOf('id="status-summary-title"')).toBeLessThan(healthy.indexOf('class="availability availability-quarter"'));
    expect(healthy).toMatch(/class="service-state-icon status-operational"[^>]*title="Estado atual · Operacional">✓<\/span><div><h3>API com nome extenso para tela móvel/);
    const unconfirmed = render({ kind: "home" }, { ...operational, components: components.map((component) => ({ ...component, coverageMissing: true })) });
    expect(unconfirmed).toContain('<h1 id="status-summary-title">Estado atual não confirmado</h1>');
    expect(unconfirmed).toMatch(/class="service-state-icon status-unknown"[^>]*>\?<\/span>/);
    expect(unconfirmed).not.toContain('class="service-state-icon status-operational"');
    const archived = render({ kind: "history", page: 2 }, operational);
    expect(archived).toMatch(/class="service-state-icon status-operational"[^>]*title="Estado atual · Operacional">✓<\/span>/);
    const monthly = render({ kind: "history-month" });
    expect(monthly).toMatch(/class="service-state-icon status-partial_outage"[^>]*title="Estado atual · Indisponibilidade parcial">!<\/span>/);
  });

  it("keeps a missing observation neutral and flags v1 without including it in v2", () => {
    const html = render({ kind: "home" }, { ...snapshot, rollups: [{ ...snapshot.rollups[0], policyVersion: "v1" }] });
    expect(html).toContain("Sem dados");
    expect(html).toContain('class="day-button day-unknown"');
    expect(html).toContain("Dados anteriores à política v2");
    expect(html).not.toContain("98,61%");
  });

  it("renders calendar months, weighted uptime, ordered monthly events and working page links", () => {
    const multiple = Array.from({ length: 7 }, (_value, index) => ({ ...completedIncident, id: `extra-${index}`, title: `Aviso ${index}`, occurredAt: `2026-07-1${index}T12:00:00.000Z` }));
    const html = render({ kind: "history", page: 1 }, { ...snapshot, history: [...snapshot.history, ...multiple] });
    expect(html).toContain("maio de 2026");
    expect(html).toContain("junho de 2026");
    expect(html).toContain("julho de 2026");
    expect(html).toContain("98,61%");
    expect(html).toContain('href="/history/2" rel="prev">Meses anteriores');
    expect(html).toContain('aria-disabled="true">Próximos meses');
    expect(html).toContain("Carregue mais");
    expect(html).toContain("Mostrando a última atualização válida");
    expect(html.indexOf("Aviso 6")).toBeLessThan(html.indexOf("Aviso 0"));
    const older = render({ kind: "history", page: 2 });
    expect(older).toContain('href="/history/1" rel="next">Próximos meses');
    expect(older).not.toContain("Instabilidade na API");
  });

  it("resolves incident aliases, sorts timeline, formats elapsed duration and strips active Post-mortem", () => {
    const resolved = render({ kind: "incident", id: "instabilidade-api" });
    expect(resolved).toContain("Instabilidade na API");
    expect(resolved).toContain("Mostrando a última atualização válida");
    expect(resolved).toContain("Resolvido");
    expect(resolved).toContain("30min");
    expect(resolved).toContain("Afetado · API com nome extenso para tela móvel");
    expect(resolved).not.toContain("private-db");
    expect(resolved).toContain("<h2>Causa raiz</h2>");
    expect(resolved).toContain("<strong>Correção publicada.</strong>");
    expect(resolved).toContain('href="https://example.test/relato"');
    expect(resolved.indexOf("Primeira atualização.")).toBeLessThan(resolved.indexOf("Segunda atualização."));
    expect(resolved).not.toMatch(/malicious|onerror=|javascript:|data:text\/html|visitor-tracker/i);
    const active = render({ kind: "incident", id: "active" });
    expect(active).toContain("1h · em andamento");
    expect(active).not.toContain("Post-mortem");
  });

  it("renders a completed maintenance and its timeline from the retained snapshot", () => {
    const html = render({ kind: "maintenance", id: "maintenance-1" });
    expect(html).toContain("Manutenção concluída");
    expect(html).toContain("Atualização planejada.");
    expect(html).toContain("Linha do tempo");
    expect(html).toContain("<dd>1h</dd>");
    expect(html).toMatch(/datetime="2026-07-19T10:00:00.000Z"/i);
    expect(html).toMatch(/datetime="2026-07-19T11:00:00.000Z"/i);
  });

  it("keeps a published incident link when its only affected component has been retired publicly", () => {
    const source: PublicStatusSnapshot = { ...snapshot, components: [], historicalComponents: [{ slug: "api", name: "API histórica" }] };
    const retained = sanitizePublicSnapshot(source);
    expect(resolvePublicPage(retained, { kind: "incident", id: "incident-1" })).toEqual({ kind: "incident", id: "incident-1" });
    expect(render({ kind: "incident", id: "incident-1" }, source)).toContain("Afetado · API histórica");
    expect(publicApiPayload(retained, { kind: "incident", id: "incident-1" })).toHaveProperty("incident.affectedComponents", [{ slug: "api", name: "API histórica" }]);
    expect(publicApiPayload(retained, { kind: "components" })).toHaveProperty("components", []);
    expect(publicApiPayload(retained, { kind: "status" })).toHaveProperty("history", []);
  });

  it("documents the GET routes and keeps all public routes free of subscription flows", () => {
    const html = render({ kind: "api" });
    for (const endpoint of ["status", "summary.json", "components.json", "history/:page.json", "incidents/:id.json"]) expect(html).toContain(`GET /api/v1/${endpoint}`);
    expect(html).toContain("If-None-Match");
    expect(html).toContain("Copiar JSON");
    expect(html).toContain('role="status"');
    for (const route of [{ kind: "home" }, { kind: "history", page: 1 }, { kind: "incident", id: "incident-1" }, { kind: "maintenance", id: "maintenance-1" }, { kind: "api" }] as PublicPageRoute[]) {
      expect(render(route)).not.toMatch(/\b<form\b|type="email"|Obter atualizações|href="\/admin"/);
    }
  });

  it("renders localized branding and timestamps deterministically across server timezone changes", () => {
    const source: PublicStatusSnapshot = { ...snapshot, brand: { name: "Northern Observatory", subtitle: "Service reliability", logoLight: "https://assets.example.test/northern.svg", logoDark: "/brand/northern-dark.svg", defaultTheme: "dark", locale: "en", timezone: "America/Sao_Paulo", palette: { operational: "#298050" } } };
    expect(render({ kind: "history-month" }, source)).toContain('href="https://github.com/sergioamim/statusok" aria-label="StatusOK on GitHub"');
    const originalTimezone = process.env.TZ;
    try {
      process.env.TZ = "Pacific/Honolulu";
      const brazil = render({ kind: "home" }, source);
      process.env.TZ = "Asia/Tokyo";
      expect(render({ kind: "home" }, source)).toBe(brazil);
      expect(brazil).toContain('lang="en" data-status-theme="dark"');
      expect(brazil).toContain('title>Service status | Northern Observatory');
      expect(brazil).toContain("Recent notices");
      expect(brazil).toContain('src="https://assets.example.test/northern.svg"');
      expect(brazil).toContain("/brand/northern-dark.svg");
      expect(brazil).toContain("09:00");
      expect(brazil).toContain("--public-operational:#298050");
    } finally {
      if (originalTimezone) process.env.TZ = originalTimezone; else delete process.env.TZ;
    }
  });

  it("drops cached logo configuration with credentials or protocol-relative URLs in SSR and JSON", () => {
    const source: PublicStatusSnapshot = { ...snapshot, brand: { name: "Safer branding", subtitle: "", logoLight: "https://user:password@assets.example.test/logo.svg", logoDark: "//assets.example.test/logo.svg", defaultTheme: "system", locale: "en", timezone: "UTC", palette: {} } };
    expect(render({ kind: "home" }, source)).not.toMatch(/password|assets\.example\.test/);
    expect(JSON.stringify(publicApiPayload(sanitizePublicSnapshot(source), { kind: "summary" }))).not.toMatch(/password|assets\.example\.test/);
  });

  it("renders the protected shell with a native theme action and reduced motion styling", () => {
    const html = renderPage(createElement(AdminPage, { email: "operator@status.example", csrf: "csrf-token" }));
    expect(html).not.toContain('href="https://github.com/sergioamim/statusok"');
    expect(html).toContain("Operação protegida");
    expect(html).toContain('data-csrf="csrf-token"');
    expect(html).toContain('id="status-theme-toggle"');
    expect(html).toContain("@media(prefers-reduced-motion:reduce)");
  });
});

describe("public status projections", () => {
  it("retains the calendar cutoff and rejects invalid history and detail paths", () => {
    const newest = historyWindow(snapshot.generatedAt, 1);
    expect(newest?.months.map(({ month }) => month)).toEqual(["2026-05", "2026-06", "2026-07"]);
    expect(newest?.months.map(({ days }) => days.length)).toEqual([31, 30, 21]);
    expect(historyWindow(snapshot.generatedAt, 5)?.months[2]?.days[0]).toBe("2025-07-22");
    for (const path of ["/history/0", "/history/abc", "/history/6", "/incidents/%2Fprivate", "/maintenances/nonexistent"]) {
      expect(resolvePublicPage(snapshot, matchPublicPage(path))).toEqual({ kind: "not-found" });
    }
    expect(matchPublicApi("/api/v1/history/0.json")).toEqual({ kind: "history", page: 0 });
    expect(publicApiPayload(snapshot, { kind: "history", page: 6 })).toBeNull();
  });

  it("renders the stored v1 percentages and bars when the instance runs the v1 policy", () => {
    const v1 = { ...snapshot, uptimePolicy: "v1" as const, rollups: [
      { ...snapshot.rollups[0], policyVersion: "v1" as const },
      { ...snapshot.rollups[0], day: "2026-07-19", uptimePercent: 99, policyVersion: undefined, outageSeconds: 0, operationalSeconds: 7200 },
      { ...snapshot.rollups[0], day: "2026-07-18", uptimePercent: 12, policyVersion: "v2" as const },
    ] };
    const html = render({ kind: "home" }, v1);
    expect(html).toContain("98,61%");
    expect(html).toMatch(/popovertarget="home-api-2026-07-20"[^>]*aria-label="[^"]*98,61%/i);
    expect(html).toContain("98,81%");
    expect(html).not.toContain("12,00%");
    expect(html).not.toContain("Dados anteriores à política v2");
    expect(html).not.toMatch(/class="day-button day-unknown"[^>]*aria-label="[^"]*20 de julho/);
    const values = chartValues(["2026-07-20", "2026-07-19", "2026-07-18"], v1.rollups, v1.generatedAt, "v1");
    expect(values.availability).toBeCloseTo(98.805, 3);
    expect(values.daily.map(({ severity }) => severity)).toEqual(["MAJOR_OUTAGE", "OPERATIONAL", "UNKNOWN"]);
    const history = publicApiPayload(v1, { kind: "history", page: 1 }) as { components: Array<{ months: Array<{ availability: number | null }> }> };
    expect(history.components[0].months.some(({ availability }) => availability != null)).toBe(true);
    expect(sanitizePublicSnapshot(v1).uptimePolicy).toBe("v1");
  });

  it("colours a v1 day like the pre-v2 page and counts a null percentage as zero in the total", () => {
    const base = { ...snapshot.rollups[0], policyVersion: "v1" as const, operationalSeconds: 7200, outageSeconds: 0, degradedSeconds: 0, maintenanceSeconds: 0, unknownSeconds: 79_200 };
    const days = ["2026-07-15", "2026-07-16", "2026-07-17", "2026-07-18", "2026-07-19"];
    const rows = [
      { ...base, day: days[0], outageSeconds: 300, uptimePercent: 95 },
      { ...base, day: days[1], degradedSeconds: 60, uptimePercent: 99 },
      { ...base, day: days[2], maintenanceSeconds: 60, outageSeconds: 60, uptimePercent: 100 },
      { ...base, day: days[3], uptimePercent: null },
      { ...base, day: days[4], operationalSeconds: 0, uptimePercent: null },
    ];
    const v1 = chartValues(days, rows, snapshot.generatedAt, "v1");
    expect(v1.daily.map(({ severity }) => severity)).toEqual(["MAJOR_OUTAGE", "OPERATIONAL_WITH_NOTICE", "MAINTENANCE", "OPERATIONAL", "UNKNOWN"]);
    expect(v1.availability).toBe((95 + 99 + 100 + 0) / 4);
    expect(chartValues([days[4]], [rows[4]], snapshot.generatedAt, "v1").availability).toBeNull();
    const v2 = chartValues(days.slice(0, 1), [{ ...rows[0], policyVersion: "v2" as const }], snapshot.generatedAt, "v2");
    expect(v2.daily[0].severity).toBe("OPERATIONAL_WITH_NOTICE");
    const html = render({ kind: "home" }, { ...snapshot, uptimePolicy: "v1" as const, rollups: [{ ...rows[0], day: "2026-07-20" }] });
    expect(html).toContain('class="day-button day-major_outage"');
  });

  it("keeps the v2 reading when the policy is v2 or absent from an older snapshot", () => {
    const mixed = [{ ...snapshot.rollups[0], day: "2026-07-19", policyVersion: "v1" as const, uptimePercent: 12 }, snapshot.rollups[0]];
    for (const source of [{ ...snapshot, uptimePolicy: "v2" as const, rollups: mixed }, { ...snapshot, rollups: mixed }]) {
      const html = render({ kind: "home" }, source);
      expect(html).toContain("98,61%");
      expect(html).not.toContain("12,00%");
    }
    expect(sanitizePublicSnapshot(snapshot)).not.toHaveProperty("uptimePolicy");
  });

  it("weights seconds and reports unobserved time for legacy/missing rows", () => {
    const times = ["2026-07-01", "2026-07-02", "2026-07-03"];
    const day = { ...snapshot.rollups[0], operationalSeconds: 7200, outageSeconds: 0, unknownSeconds: 79_200 };
    const values = chartValues(times, [
      { ...day, day: times[0] },
      { ...day, day: times[1], outageSeconds: 300, operationalSeconds: 0, unknownSeconds: 86_100 },
      { ...day, day: times[2], policyVersion: "v1" },
    ], snapshot.generatedAt);
    expect(values.availability).toBe(96);
    expect(values.observedSeconds).toBe(7500);
    expect(values.daily.map(({ severity }) => severity)).toEqual(["OPERATIONAL", "MAJOR_OUTAGE", "UNKNOWN"]);
    expect(values.daily[2]).toMatchObject({ legacy: true, observedSeconds: 0, gapSeconds: 86_400 });
  });

  it("allowlists new API fields, filters private data and normalizes Markdown in the JSON contract", () => {
    const clean = sanitizePublicSnapshot({ ...snapshot, components: [...snapshot.components, { ...snapshot.components[0], slug: "private-db", name: "Internal DB", visible: false }], incidents: [{ ...resolvedIncident, adminSecret: "private" } as PublicIncident, activeIncident] });
    const incident = JSON.stringify(publicApiPayload(clean, { kind: "incident", id: "incident-1" }));
    expect(incident).toContain("https://example.test/relato");
    expect(incident).toContain('"durationSeconds":1800');
    expect(incident).not.toMatch(/private-db|Internal DB|adminSecret|onerror=|javascript:|<script|malicious/);
    const components = JSON.stringify(publicApiPayload(clean, { kind: "components" }));
    expect(components).not.toMatch(/signalMode|automaticState|Internal DB/);
    const legacy = publicApiPayload(clean, { kind: "status" });
    expect(legacy).toHaveProperty("components.0.signalMode", "SYNTHETIC");
    expect(legacy).toHaveProperty("rollups.0.uptimePercent", 98.61);
    expect(legacy).not.toHaveProperty("incidents");
  });

  it("removes inline scripts and event handlers but keeps inert code and Markdown semantics", () => {
    const markdown = sanitizePostmortemMarkdown("Before <script>execute()</script> after **bold** and `<script>`\n\n[good](/history/1) [bad](JAVASCRIPT:alert)");
    expect(markdown).toContain("**bold**");
    expect(markdown).toContain("`<script>`");
    expect(markdown).toContain("[good](/history/1)");
    expect(markdown).not.toMatch(/execute\(\)|javascript\s*:/i);
  });
});
