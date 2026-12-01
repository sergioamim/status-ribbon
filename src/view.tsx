/* eslint-disable @next/next/no-img-element, @next/next/no-head-element -- The standalone Worker renders the document and logo through React DOM. */
import { renderToStaticMarkup } from "react-dom/server";
import type { CSSProperties, ReactElement, ReactNode } from "react";
import type { PublicBrand, PublicStatusSnapshot, StatusComponent, StatusState } from "./contracts";
import { copy, formatMonth, formatTime, safeTimeZone, stateLabel, type Locale } from "./core/presentation";
import { pwaCopy } from "./core/pwa-copy";
import { statusCss } from "./core/status-style";
import { PublicApiDocumentation } from "./public-api-view";
import { AvailabilityChart } from "./public-chart";
import { EventList, IncidentDetails, MaintenanceDetails, MonthlyEvents, StateBadge, type Presentation } from "./public-events";
import { historyEvents, historyMonth, historyWindow, publicComponentState, publicIncident, publicLogo, publicMaintenance, recentNotices, sanitizePublicSnapshot, snapshotPolicy, type HistoryWindow, type PublicPageRoute } from "./public-model";

const defaultBrand: PublicBrand = { name: "StatusRibbon", subtitle: "", locale: "pt-BR", timezone: "UTC", defaultTheme: "system", palette: {} };
const publicColorKeys = ["operational", "degraded", "outage", "maintenance", "unknown", "accent"] as const;

function Header({ brand, route, adminEmail }: { brand: PublicBrand; route: PublicPageRoute; adminEmail?: string }) {
  const t = copy(brand.locale);
  const themeAction = brand.defaultTheme === "dark" ? t.light : t.dark;
  const alternate = publicLogo(brand.logoDark);
  const logo = publicLogo(brand.logoLight) ?? alternate;
  const distinctAlternate = alternate !== logo ? alternate : undefined;
  return <header className="site-header"><div className="shell header">
    <a className="brand" href="/">
      {logo ? <span className={distinctAlternate ? "brand-alternate" : undefined}><img className="brand-mark brand-light" src={logo} alt={brand.name} referrerPolicy="no-referrer" />
        {distinctAlternate ? <img className="brand-mark brand-dark" src={distinctAlternate} alt={brand.name} referrerPolicy="no-referrer" /> : null}</span> : <span>{brand.name}</span>}
      {brand.subtitle ? <small>{brand.subtitle}</small> : null}
    </a>
    <div className="header-actions">
      {adminEmail ? <span className="admin-link">{adminEmail}</span> : <nav className="nav" aria-label={t.navigation}>
        <a href="/" aria-current={route.kind === "home" ? "page" : undefined}>{t.home}</a>
        <a href="/history" aria-current={route.kind === "history" || route.kind === "history-month" ? "page" : undefined}>{t.history}</a>
      </nav>}
      <button id="status-theme-toggle" type="button" className="theme-toggle" aria-label={themeAction} title={themeAction}
        data-theme-dark-label={t.dark} data-theme-light-label={t.light} hidden>
        <span data-theme-icon="dark" aria-hidden="true">☾</span>
        <span data-theme-icon="light" aria-hidden="true">☀︎</span>
      </button>
    </div>
  </div></header>;
}

export function StatusDocument({ brand = defaultBrand, route, title, noindex, children, revision, adminEmail, publicOverview, installable }: {
  brand?: PublicBrand; route: PublicPageRoute; title: string; noindex: boolean; children: ReactNode; revision?: string; adminEmail?: string; publicOverview?: boolean; installable?: boolean;
}) {
  const t = copy(brand.locale);
  const colors = Object.fromEntries(publicColorKeys.flatMap((key) => {
    const color = brand.palette?.[key];
    return color && /^#[\da-f]{6}$/i.test(color) ? [[`--public-${key}`, color]] : [];
  })) as CSSProperties;
  const preference = brand.defaultTheme === "light" || brand.defaultTheme === "dark" ? brand.defaultTheme : undefined;
  return <html lang={brand.locale} data-status-theme={preference} style={colors}>
    <head><meta charSet="utf-8" /><meta name="viewport" content="width=device-width, initial-scale=1" />
      <link rel="icon" href="/brand/statusok/favicon/favicon.ico" sizes="32x32" /><link rel="icon" href="/brand/statusok/favicon/favicon.svg" type="image/svg+xml" /><link rel="apple-touch-icon" href="/brand/statusok/favicon/apple-touch-icon.png" />
      {noindex ? <meta name="robots" content="noindex, nofollow" /> : null}
      {revision ? <meta name="status-revision" content={revision} /> : null}
      {installable ? <><link rel="manifest" href="/status.webmanifest" />
        <link rel="apple-touch-icon" href="/brand/status-pwa-180.png" sizes="180x180" /></> : null}
      <title>{`${title} | ${brand.name}`}</title><style>{statusCss}</style>
    </head>
    <body className={publicOverview ? "status-overview" : undefined}><a className="skip-link" href="#status-main">{t.skip}</a><Header brand={brand} route={route} adminEmail={adminEmail} />
      <main id="status-main" className="shell main-content">{children}</main>
      {adminEmail === undefined && <footer className="shell site-footer">
        <a className="site-footer-project" href="https://github.com/sergioamim/statusok" aria-label={t.projectLink}>
          <span className="brand-alternate">
            <img className="brand-light" src="/brand/statusok/svg/statusok-footer-light.svg" alt="" width={278} height={50} loading="lazy" />
            <img className="brand-dark" src="/brand/statusok/svg/statusok-footer-dark.svg" alt="" width={278} height={50} loading="lazy" />
          </span>
          <span>
            <svg aria-hidden="true" viewBox="0 0 16 16" width="16" height="16" fill="currentColor">
              <path d="M6.766 11.328c-2.063-.25-3.516-1.734-3.516-3.656 0-.781.281-1.625.75-2.188-.203-.515-.172-1.609.063-2.062.625-.078 1.468.25 1.968.703.594-.187 1.219-.281 1.985-.281.765 0 1.39.094 1.953.265.484-.437 1.344-.765 1.969-.687.218.422.25 1.515.046 2.047.5.593.766 1.39.766 2.203 0 1.922-1.453 3.375-3.547 3.64.531.344.89 1.094.89 1.954v1.625c0 .468.391.734.86.547C13.781 14.359 16 11.53 16 8.03 16 3.61 12.406 0 7.984 0 3.563 0 0 3.61 0 8.031a7.88 7.88 0 0 0 5.172 7.422c.422.156.828-.125.828-.547v-1.25c-.219.094-.5.156-.75.156-1.031 0-1.64-.562-2.078-1.609-.172-.422-.36-.672-.719-.719-.187-.015-.25-.093-.25-.187 0-.188.313-.328.625-.328.453 0 .844.281 1.25.86.313.452.64.655 1.031.655s.641-.14 1-.5c.266-.265.47-.5.657-.656" />
            </svg>
            GitHub
          </span>
        </a>
      </footer>}
      <script type="module" src="/status-client.js"></script>
    </body>
  </html>;
}

function ComponentChart({ component, snapshot, quarter, locale, home = false }: {
  component: StatusComponent; snapshot: PublicStatusSnapshot; quarter: HistoryWindow; locale: Locale; home?: boolean;
}) {
  const title = copy(locale).quarterAvailability;
  return <article className={home ? "component" : "component quarter-component"}>
    <AvailabilityChart id={home ? `home-${component.slug}` : `history-${component.slug}-quarter-${quarter.page}`}
      label={`${component.name} · ${title}`} title={component.name} days={quarter.months.flatMap(({ days }) => days)}
      state={publicComponentState(component)} description={home ? component.description : undefined}
      rollups={snapshot.rollups.filter((rollup) => rollup.componentSlug === component.slug)}
      incidents={(snapshot.incidents ?? snapshot.activeIncidents).filter((incident) => incident.componentSlugs.includes(component.slug))}
      generatedAt={snapshot.generatedAt} locale={locale} policy={snapshotPolicy(snapshot)} quarter={quarter} />
  </article>;
}

const groupPriority: (StatusState | null)[] = ["MAJOR_OUTAGE", "PARTIAL_OUTAGE", "DEGRADED", "MAINTENANCE", null, "OPERATIONAL"];

function HomeComponents({ snapshot, locale }: { snapshot: PublicStatusSnapshot; locale: Locale }) {
  const t = copy(locale);
  const quarter = historyWindow(snapshot.generatedAt, 1);
  const allGroups = [...snapshot.groups ?? []].sort((first, second) => first.order - second.order);
  const groupIds = new Set(allGroups.map(({ id }) => id));
  const components = [...snapshot.components].sort((first, second) => first.order - second.order);
  const componentChart = (component: StatusComponent) => quarter ? <ComponentChart key={component.id} component={component} snapshot={snapshot} quarter={quarter} locale={locale} home /> : null;
  return <section className="section-block" aria-labelledby="status-components-title">
    <div className="section-title"><h2 id="status-components-title">{t.service}</h2>
      <a className="period-link" href="/history">{t.browseMonths} <span aria-hidden="true">→</span></a>
    </div>
    {components.length ? <div className="components">
      {allGroups.map((group) => {
        const members = components.filter((component) => component.groupId === group.id);
        if (!members.length) return null;
        const states = new Set(members.map(publicComponentState));
        const summary = groupPriority.find((state) => states.has(state)) ?? null;
        return <details className="component-group" key={group.id} open data-collapse-on-client={group.collapsedByDefault || undefined}>
          <summary className="group-heading"><span className="group-name">{group.name}</span><StateBadge state={summary} locale={locale}/></summary>
          <div className="group-components">{group.description ? <p className="meta">{group.description}</p> : null}{members.map(componentChart)}</div>
        </details>;
      })}
      {components.filter((component) => !component.groupId || !groupIds.has(component.groupId)).map(componentChart)}
    </div> : <p className="meta">{t.noComponents}</p>}
  </section>;
}

function StatusOverview({ snapshot, presentation }: { snapshot: PublicStatusSnapshot; presentation: Presentation }) {
  const { locale, timeZone } = presentation;
  const t = copy(locale);
  const global = snapshot.globalState;
  const title = global === "OPERATIONAL" ? t.operational : global ? `Status · ${stateLabel(global, locale)}` : t.unknown;
  return <section className="summary" aria-labelledby="status-summary-title" data-overview-state={global ?? "UNKNOWN"}>
      <div className="overview-lead">
        <span className="overview-icon" aria-hidden="true">{global === "OPERATIONAL" ? "✓" : global == null ? "?" : "!"}</span>
        <h1 id="status-summary-title">{title}</h1>
      </div>
      {global == null && snapshot.freshness === "fresh" ? <p className="meta">{t.insufficientCoverage}</p> : null}
      {snapshot.freshness === "stale" ? <p>{t.stale}</p> : snapshot.freshness === "unknown" ? <p>{t.missing}</p> : null}
      <small className="snapshot-meta">{t.snapshotAt} · <time dateTime={snapshot.generatedAt}>{formatTime(snapshot.generatedAt, locale, timeZone)}</time></small>
    </section>;
}

function AppUpdates({ locale, pushEnabled }: { locale: Locale; pushEnabled: boolean }) {
  const t = pwaCopy(locale);
  return <section className="status-pwa" data-status-pwa data-push-enabled={pushEnabled} aria-labelledby="status-pwa-title">
    <div><h2 id="status-pwa-title">{t.label}</h2>
      <p className="meta" id="status-pwa-message" data-pwa-message role="status" tabIndex={-1}>{t.installOther}</p></div>
    <button type="button" className="pwa-action" data-pwa-action aria-describedby="status-pwa-message" hidden>{t.activate}</button>
  </section>;
}

function Home({ snapshot, presentation, pushEnabled }: { snapshot: PublicStatusSnapshot; presentation: Presentation; pushEnabled: boolean }) {
  const { locale } = presentation;
  const t = copy(locale);
  const notices = recentNotices(snapshot);
  const active = snapshot.activeIncidents.map(({ id, title, state, startedAt, componentSlugs }) => ({ kind: "INCIDENT" as const, id, title, state, occurredAt: startedAt, componentSlugs }));
  const upcoming = snapshot.maintenances.map(({ id, title, state, startsAt, componentSlugs }) => ({ kind: "MAINTENANCE" as const, id, title, state, occurredAt: startsAt, componentSlugs }));
  return <>
    <StatusOverview snapshot={snapshot} presentation={presentation} />
    <AppUpdates locale={locale} pushEnabled={pushEnabled} />
    {active.length ? <section className="section-block" aria-labelledby="active-incidents"><h2 id="active-incidents">{t.incidents}</h2><EventList events={active} snapshot={snapshot} presentation={presentation} /></section> : null}
    <HomeComponents snapshot={snapshot} locale={locale} />
    {upcoming.length ? <section className="section-block" aria-labelledby="scheduled-maintenance"><h2 id="scheduled-maintenance">{t.upcoming}</h2><EventList events={upcoming} snapshot={snapshot} presentation={presentation} /></section> : null}
    <section className="section-block" aria-labelledby="recent-notices"><div className="section-title"><h2 id="recent-notices">{t.notices}</h2><small>{t.period}</small></div>
      {notices.length ? <EventList events={notices} snapshot={snapshot} presentation={presentation} /> : <p className="meta">{t.noNotices}</p>}
      <a className="history-link" href="/history">{t.showHistory}</a>
    </section>
  </>;
}

function MonthlyHistory({ snapshot, presentation, period }: {
  snapshot: PublicStatusSnapshot; presentation: Presentation; period: NonNullable<ReturnType<typeof historyMonth>>;
}) {
  const { locale } = presentation;
  const t = copy(locale);
  const { month, days, previous, next } = period;
  const monthLabel = formatMonth(month, locale);
  const events = historyEvents(snapshot, { months: [period] });
  const incidents = snapshot.incidents ?? snapshot.activeIncidents;
  return <>
    <StatusOverview snapshot={snapshot} presentation={presentation} />
    <nav className="month-pager" aria-label={t.monthNavigation}>
      {previous ? <a href={`/history/month/${previous}`} rel="prev"><span aria-hidden="true">‹</span>{t.previousMonth}</a>
        : <span aria-disabled="true">{t.previousMonth}</span>}
      <h2>{monthLabel}</h2>
      {next ? <a href={`/history/month/${next}`} rel="next">{t.nextMonth}<span aria-hidden="true">›</span></a>
        : <span aria-disabled="true">{t.nextMonth}</span>}
    </nav>
    <section className="monthly-components" aria-label={t.service}>
      {snapshot.components.map((component) =>
        <AvailabilityChart key={component.id} id={`history-${component.slug}-${month}`}
          label={`${component.name} · ${monthLabel}`} title={component.name} state={publicComponentState(component)} days={days}
          rollups={snapshot.rollups.filter((row) => row.componentSlug === component.slug)}
          incidents={incidents.filter((incident) => incident.componentSlugs.includes(component.slug))}
          generatedAt={snapshot.generatedAt} locale={locale} policy={snapshotPolicy(snapshot)} />)}
      {snapshot.components.length ? null : <p className="meta">{t.noComponents}</p>}
    </section>
    <section className="section-block" aria-labelledby="monthly-events">
      <h2 id="monthly-events">{t.monthly}</h2>
      {events.length ? <MonthlyEvents events={events} snapshot={snapshot} presentation={presentation} /> : <p className="meta">{t.noHistory}</p>}
    </section>
  </>;
}

function History({ snapshot, presentation, window }: { snapshot: PublicStatusSnapshot; presentation: Presentation; window: NonNullable<ReturnType<typeof historyWindow>> }) {
  const { locale } = presentation;
  const t = copy(locale);
  const { months, page, previousPage, nextPage } = window;
  const events = historyEvents(snapshot, window);
  const oldest = months[0].month;
  const newest = months[months.length - 1].month;
  return <>
    <StatusOverview snapshot={snapshot} presentation={presentation} />
    <h2>{t.history}</h2>
    <nav className="pager" aria-label={t.quarter}>
      {previousPage ? <a href={`/history/${previousPage}`} rel="prev">{t.older}</a> : <span aria-disabled="true">{t.older}</span>}
      <span className="page-index" title={`${t.page} ${page}`}>{formatMonth(oldest, locale)} – {formatMonth(newest, locale)}</span>
      {nextPage ? <a href={`/history/${nextPage}`} rel="next">{t.newer}</a> : <span aria-disabled="true">{t.newer}</span>}
    </nav>
    <section aria-label={t.service}>
      {snapshot.components.map((component) => <ComponentChart key={component.id} component={component} snapshot={snapshot} quarter={window} locale={locale} />)}
      {snapshot.components.length ? null : <p className="meta">{t.noComponents}</p>}
    </section>
    <section className="section-block" aria-labelledby="monthly-events"><h2 id="monthly-events">{t.monthly}</h2>
      {[...months].reverse().map(({ month }) => {
        const inMonth = events.filter((event) => new Date(event.occurredAt).toISOString().startsWith(month));
        return <section className="month-log" key={month}><h3>{formatMonth(month, locale)}</h3>
          {inMonth.length ? <MonthlyEvents events={inMonth} snapshot={snapshot} presentation={presentation} /> : <p className="meta">{t.noHistory}</p>}
        </section>;
      })}
    </section>
  </>;
}

export function PublicPage({ snapshot: incoming, noindex, route = { kind: "home" }, pushEnabled = false }: { snapshot: PublicStatusSnapshot; noindex: boolean; route?: PublicPageRoute; pushEnabled?: boolean }) {
  const snapshot = sanitizePublicSnapshot(incoming);
  const brand = snapshot.brand ?? defaultBrand;
  const presentation = { locale: brand.locale, timeZone: safeTimeZone(brand.timezone) };
  const t = copy(brand.locale);
  let title = t.notFound;
  let content: ReactNode = <header className="page-heading"><h1>{title}</h1><p>{t.notFoundText}</p><a className="crumb" href="/">{t.back}</a></header>;
  if (route.kind === "home") {
    title = t.status;
    content = <Home snapshot={snapshot} presentation={presentation} pushEnabled={pushEnabled} />;
  } else if (route.kind === "history-month") {
    const period = historyMonth(snapshot.generatedAt, route.month, presentation.timeZone);
    if (period) {
      title = `${t.history} · ${formatMonth(period.month, brand.locale)}`;
      content = <MonthlyHistory snapshot={snapshot} presentation={presentation} period={period} />;
    }
  } else if (route.kind === "history") {
    const window = historyWindow(snapshot.generatedAt, route.page);
    if (window) { title = t.history; content = <History snapshot={snapshot} presentation={presentation} window={window} />; }
  } else if (route.kind === "incident") {
    const incident = publicIncident(snapshot, route.id);
    if (incident) { title = incident.title; content = <IncidentDetails snapshot={snapshot} incident={incident} presentation={presentation} />; }
  } else if (route.kind === "maintenance") {
    const maintenance = publicMaintenance(snapshot, route.id);
    if (maintenance) { title = maintenance.title; content = <MaintenanceDetails snapshot={snapshot} maintenance={maintenance} presentation={presentation} />; }
  } else if (route.kind === "api") {
    title = t.api;
    content = <PublicApiDocumentation locale={brand.locale} />;
  }
  const historicalRoute = route.kind === "history" || route.kind === "history-month" || route.kind === "incident" || route.kind === "maintenance";
  return <StatusDocument brand={brand} route={route} title={title} noindex={noindex} revision={snapshot.version} installable={route.kind !== "not-found"} publicOverview={route.kind === "home" || route.kind === "history" || route.kind === "history-month"}>
    {historicalRoute && route.kind !== "history-month" && snapshot.freshness === "stale" ? <aside className="freshness-notice" aria-label={t.snapshotAt}>
      <p>{t.stale}</p><time dateTime={snapshot.generatedAt}>{formatTime(snapshot.generatedAt, brand.locale, presentation.timeZone)}</time>
    </aside> : null}
    {content}
  </StatusDocument>;
}

export function AdminPage({ email, csrf }: { email: string; csrf: string }) {
  return <StatusDocument route={{ kind: "not-found" }} title="Administração de Status" noindex adminEmail={email}>
    <section className="summary"><p className="meta">Operação protegida</p><h1>Administração de Status</h1><p>As mudanças são auditadas e publicadas no próximo snapshot válido.</p></section>
    <div id="status-admin" data-csrf={csrf}><p role="status">Carregando administração…</p></div>
  </StatusDocument>;
}

export function renderPage(element: ReactElement): string {
  return `<!doctype html>${renderToStaticMarkup(element)}`;
}
