import type { ReactNode } from "react";
import type { PublicHistoryEvent, PublicIncident, PublicMaintenance, PublicStatusSnapshot, StatusState } from "./contracts";
import { Postmortem } from "./core/postmortem";
import { copy, formatDuration, formatTime, stateLabel, type Locale } from "./core/presentation";
import { affectedPublicComponents, incidentDuration, maintenanceDuration, publicEventPath, publicIncident, publicMaintenance } from "./public-model";

export type Presentation = { locale: Locale; timeZone: string };

export const statusClass = (state: StatusState | null) => state ? `status-${state.toLowerCase()}` : "status-unknown";

export function StateBadge({ state, locale }: { state: StatusState | null; locale: Locale }) {
  return <span className={`badge status-light ${statusClass(state)}`}>{state ? stateLabel(state, locale) : copy(locale).hiddenCoverage}</span>;
}

export function PublicTime({ value, presentation }: { value: string; presentation: Presentation }) {
  return <time dateTime={value}>{formatTime(value, presentation.locale, presentation.timeZone)}</time>;
}

function componentNames(snapshot: PublicStatusSnapshot, slugs: string[]): string[] {
  return affectedPublicComponents(snapshot, slugs).map(({ name }) => name);
}

function affectedChips(snapshot: PublicStatusSnapshot, slugs: string[], locale: Locale) {
  const names = componentNames(snapshot, slugs);
  const t = copy(locale);
  return names.length ? <ul className="chip-list" role="list" aria-label={t.affectedComponents}>{names.map((name, index) => <li key={`${name}-${index}`}>{t.affected} · {name}</li>)}</ul> : null;
}

export function EventList({ events, snapshot, presentation }: { events: PublicHistoryEvent[]; snapshot: PublicStatusSnapshot; presentation: Presentation }) {
  const { locale } = presentation;
  const t = copy(locale);
  return <div className="event-list">{events.map((event) => {
    const incident = event.kind === "INCIDENT" ? publicIncident(snapshot, event.id) : undefined;
    const maintenance = event.kind === "MAINTENANCE" ? publicMaintenance(snapshot, event.id) : undefined;
    const affected = componentNames(snapshot, event.componentSlugs);
    const type = event.kind === "INCIDENT" ? t.incident : t.maintenance;
    const title = incident || maintenance ? <a href={publicEventPath(event.kind, event.id)}>{event.title}</a> : event.title;
    const duration = incident ? incidentDuration(snapshot, incident) : maintenance ? maintenanceDuration(maintenance) : null;
    return <article key={`${event.kind}-${event.id}`} className="event">
      <div className="event-title"><h3>{title}</h3><span className="meta"><PublicTime value={event.occurredAt} presentation={presentation} /></span></div>
      <p>{type} · {stateLabel(event.state, locale)}{incident ? ` · ${stateLabel(incident.impact, locale)}` : ""}</p>
      <dl className="event-data">
        {duration != null ? <div><dt>{t.duration}</dt><dd>{formatDuration(duration, locale)}</dd></div> : null}
        {affected.length ? <div><dt>{t.affectedComponents}</dt><dd>{affected.join(", ")}</dd></div> : null}
      </dl>
    </article>;
  })}</div>;
}

const eventsPerGroup = 5;

export function MonthlyEvents({ events, snapshot, presentation }: { events: PublicHistoryEvent[]; snapshot: PublicStatusSnapshot; presentation: Presentation }) {
  const t = copy(presentation.locale);
  const [visible, rest] = [events.slice(0, eventsPerGroup), events.slice(eventsPerGroup)];
  return <><EventList events={visible} snapshot={snapshot} presentation={presentation} />{rest.length ? <details className="load-more">
    <summary><span className="show-more">{t.loadMore}</span><span className="show-less">{t.showLess}</span></summary>
    <div className="load-more-events"><MonthlyEvents events={rest} snapshot={snapshot} presentation={presentation} /></div>
  </details> : null}</>;
}

function EventHeading({ kind, title, state, impact, presentation }: { kind: "incident" | "maintenance"; title: string; state: PublicIncident["state"] | PublicMaintenance["state"]; impact?: StatusState; presentation: Presentation }) {
  const t = copy(presentation.locale);
  return <header className="page-heading">
    <a className="crumb" href="/history/1">{t.showHistory}</a>
    <p className="meta">{t[kind]}</p><h1>{title}</h1>
    <span className="badge">{stateLabel(state, presentation.locale)}</span>
    {impact ? <StateBadge state={impact} locale={presentation.locale} /> : null}
  </header>;
}

function EventDuration({ duration, underway, start, end, endLabel, presentation }: { duration: number | null; underway?: boolean; start: string; end: string | null; endLabel?: string; presentation: Presentation }) {
  const t = copy(presentation.locale);
  return <dl className="detail-data">
    <div><dt>{t.duration}</dt><dd>{formatDuration(duration, presentation.locale)}{underway ? ` · ${t.underway}` : ""}</dd></div>
    <div><dt>{t.start}</dt><dd><PublicTime value={start} presentation={presentation} /></dd></div>
    {end ? <div><dt>{endLabel ?? t.end}</dt><dd><PublicTime value={end} presentation={presentation} /></dd></div> : null}
  </dl>;
}

function Timeline({ presentation, children }: { presentation: Presentation; children?: ReactNode }) {
  const t = copy(presentation.locale);
  return <section className="section-block" aria-labelledby="timeline-title"><h2 id="timeline-title">{t.timeline}</h2>
    {children ? <ol className="incident-timeline">{children}</ol> : <p>{t.noUpdates}</p>}
  </section>;
}

export function IncidentDetails({ incident, snapshot, presentation }: { incident: PublicIncident; snapshot: PublicStatusSnapshot; presentation: Presentation }) {
  const { locale } = presentation;
  const t = copy(locale);
  const markdown = incident.state === "RESOLVED" ? incident.postmortemMarkdown : null;
  return <>
    <EventHeading kind="incident" title={incident.title} state={incident.state} impact={incident.impact} presentation={presentation} />
    <section className="detail-card" aria-label={t.incident}>
      <EventDuration duration={incidentDuration(snapshot, incident)} underway={incident.state !== "RESOLVED"} start={incident.startedAt} end={incident.resolvedAt} presentation={presentation} />
      {affectedChips(snapshot, incident.componentSlugs, locale)}
    </section>
    {markdown ? <section className="detail-card section-block" aria-labelledby="postmortem-title"><h2 id="postmortem-title">{t.postmortem}</h2><Postmortem markdown={markdown} sanitized /></section> : null}
    <Timeline presentation={presentation}>{incident.updates.length ? incident.updates.map((update, index) => <li key={`${update.occurredAt}-${index}`}>
      <strong>{stateLabel(update.stage, locale)}</strong><span className="meta"><PublicTime value={update.occurredAt} presentation={presentation} /></span><p>{update.message}</p>
    </li>) : null}</Timeline>
  </>;
}

export function MaintenanceDetails({ maintenance, snapshot, presentation }: { maintenance: PublicMaintenance; snapshot: PublicStatusSnapshot; presentation: Presentation }) {
  const { locale } = presentation;
  const t = copy(locale);
  const inProgress = maintenance.state === "IN_PROGRESS";
  const duration = inProgress ? maintenanceDuration({ ...maintenance, endsAt: snapshot.generatedAt }) : maintenanceDuration(maintenance);
  const state = stateLabel(maintenance.state, locale);
  return <>
    <EventHeading kind="maintenance" title={maintenance.title} state={maintenance.state} presentation={presentation} />
    <section className="detail-card" aria-label={t.maintenance}>
      <p>{maintenance.description}</p>
      <EventDuration duration={duration} underway={inProgress} start={maintenance.startsAt} end={maintenance.endsAt} endLabel={maintenance.state === "COMPLETED" ? t.end : t.maintenanceEnd} presentation={presentation} />
      {affectedChips(snapshot, maintenance.componentSlugs, locale)}
    </section>
    <Timeline presentation={presentation}>
      <li><strong>{maintenance.state === "COMPLETED" || inProgress ? t.start : `${t.start} · ${state}`}</strong><span className="meta"><PublicTime value={maintenance.startsAt} presentation={presentation} /></span></li>
      <li><strong>{maintenance.state === "COMPLETED" ? t.end : t.maintenanceEnd}</strong><span className="meta"><PublicTime value={maintenance.endsAt} presentation={presentation} /></span></li>
    </Timeline>
  </>;
}
