import { copy, type Locale } from "./core/presentation";

const demo = { version: "v-2026-07-21T12:00:00.000Z", generatedAt: "2026-07-21T12:00:00.000Z", freshness: "fresh" };
const component = { slug: "api", name: "API", description: "Public API", order: 1, state: "OPERATIONAL", groupId: null };

export function PublicApiDocumentation({ locale }: { locale: Locale }) {
  const t = copy(locale);
  const endpoints = [
    { path: "/api/v1/status", sample: { ...demo, globalState: "OPERATIONAL", components: [], rollups: [], activeIncidents: [], maintenances: [], history: [] } },
    { path: "/api/v1/summary.json", sample: { ...demo, globalState: "OPERATIONAL", activeIncidents: [], recentNotices: [] } },
    { path: "/api/v1/components.json", sample: { ...demo, components: [component], groups: [] } },
    { path: "/api/v1/history/:page.json", hint: t.historyApi, sample: { ...demo, page: 1, previousPage: 2, nextPage: null, months: [
      { month: "2026-05", days: ["2026-05-01", "2026-05-02"] }, { month: "2026-06", days: ["2026-06-01"] }, { month: "2026-07", days: ["2026-07-01"] },
    ], components: [{ ...component, months: [{ month: "2026-07", availability: 100, observedSeconds: 7200, gapSeconds: 79_200, daily: [
      { day: "2026-07-01", severity: "OPERATIONAL", availability: 100, impactSeconds: 0, observedSeconds: 7200, gapSeconds: 79_200, legacy: false },
    ] }] }], rollups: [], events: [] } },
    { path: "/api/v1/incidents/:id.json", hint: t.incidentApi, sample: { ...demo, incident: {
      id: "incident-1", title: locale === "en" ? "API intermittent errors" : "Erros intermitentes na API", impact: "PARTIAL_OUTAGE", state: "RESOLVED",
      startedAt: "2026-07-21T11:00:00.000Z", resolvedAt: "2026-07-21T11:20:00.000Z", componentSlugs: ["api"], updates: [],
      durationSeconds: 1200, affectedComponents: [{ slug: "api", name: "API" }],
    } } },
  ];
  return <><header className="page-heading"><h1>{t.api}</h1><p>{t.apiText}</p><p className="meta">{t.httpCache}</p></header>
    <section aria-labelledby="api-routes"><h2 id="api-routes">{t.routeName}</h2>{endpoints.map(({ path, hint, sample }, index) => {
      const id = `api-example-${index}`;
      return <details className="api-endpoint" key={path} open={index === 0}>
        <summary><code>GET {path}</code></summary>
        {hint ? <p className="meta">{hint}</p> : null}
        <div className="api-example">
          <div className="api-example-head"><h3 id={`${id}-title`}>{t.demo}</h3><button type="button" className="copy-button" hidden data-copy-target={id}
            data-copied={t.copied} data-copy-error={t.copyError} aria-label={`${t.copy} · ${path}`}>{t.copy}</button></div>
          <pre tabIndex={0} aria-labelledby={`${id}-title`}><code id={id}>{JSON.stringify(sample, null, 2)}</code></pre>
          <p className="copy-feedback" id={`${id}-feedback`} role="status"></p>
        </div>
      </details>;
    })}</section>
  </>;
}
