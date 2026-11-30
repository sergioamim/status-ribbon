import type { CSSProperties } from "react";
import type { DailyRollup, PublicIncident, StatusState } from "./contracts";
import { copy, formatDay, formatDuration, formatMonth, formatPercentage, stateLabel, type Locale } from "./core/presentation";
import type { UptimePolicy } from "./metrics";
import { statusClass } from "./public-events";
import { chartValues, publicEventPath, type HistoryWindow } from "./public-model";

const daysOfWeek = 7;
const dayMs = 86_400_000;
const barHeight = 26;

interface AvailabilityChartProps {
  id: string;
  label: string;
  title: string;
  state: StatusState | null;
  description?: string;
  days: string[];
  rollups: DailyRollup[];
  incidents: PublicIncident[];
  generatedAt: string;
  locale: Locale;
  policy: UptimePolicy;
  quarter?: HistoryWindow;
}

const serviceStateMarks: Record<StatusState | "UNKNOWN", string> = {
  OPERATIONAL: "✓",
  DEGRADED: "!",
  PARTIAL_OUTAGE: "!",
  MAJOR_OUTAGE: "×",
  MAINTENANCE: "–",
  UNKNOWN: "?",
};

function incidentsByDay(incidents: PublicIncident[], days: string[]) {
  return new Map(days.map((day) => {
    const first = Date.parse(day);
    const last = first + dayMs;
    return [day, incidents.filter((incident) => Date.parse(incident.startedAt) < last && (incident.resolvedAt == null || Date.parse(incident.resolvedAt) >= first))];
  }));
}

function coverageOf(known: number, gap: number): number | null {
  return known + gap > 0 ? 100 * known / (known + gap) : null;
}

function QuarterArrow({ page, direction, label, service }: {
  page: number | null; direction: "prev" | "next"; label: string; service: string;
}) {
  if (page == null) return <span className="quarter-arrow-space" />;
  return <a className="quarter-arrow" href={`/history/${page}`} rel={direction} title={label} aria-label={`${label} · ${service}`}>
    <span aria-hidden="true">{direction === "prev" ? "‹" : "›"}</span>
  </a>;
}

function QuarterAxis({ quarter, locale, service }: { quarter: HistoryWindow; locale: Locale; service: string }) {
  const t = copy(locale);
  const months = quarter.months.filter(({ days }) => days.length);
  const shortMonth = new Intl.DateTimeFormat(locale, { timeZone: "UTC", month: "short" });
  return <>
    <div className="quarter-axis" style={{ gridTemplateColumns: months.map(({ days }) => `minmax(0,${days.length}fr)`).join(" ") }}>
      {months.map(({ month }, index) => {
        const year = month.slice(0, 4);
        const showYear = index === 0 || year !== months[index - 1].month.slice(0, 4);
        return <time key={month} dateTime={month} title={formatMonth(month, locale)}>
          {shortMonth.format(Date.parse(`${month}-01`)).replace(/\.$/, "")}{showYear ? ` ${year}` : ""}
        </time>;
      })}
    </div>
    <nav className="quarter-arrows" aria-label={`${t.quarter} · ${service}`}>
      <QuarterArrow page={quarter.previousPage} direction="prev" label={t.older} service={service} />
      <QuarterArrow page={quarter.nextPage} direction="next" label={t.newer} service={service} />
    </nav>
  </>;
}

export function AvailabilityChart({ id, label, title, state, description, days, rollups, incidents, generatedAt, locale, policy, quarter }: AvailabilityChartProps) {
  const t = copy(locale);
  const currentStatus = `${t.currentState} · ${state ? stateLabel(state, locale) : t.hiddenCoverage}`;
  const chart = chartValues(days, rollups, generatedAt, policy);
  const events = incidentsByDay(incidents, days);
  const axisStart = days[0];
  const axisEnd = days[days.length - 1];
  return <section className={quarter ? "availability availability-quarter" : "availability"} aria-label={label}>
    <div className="availability-head">
      <div className="service-heading">
        <span className={`service-state-icon ${statusClass(state)}`} aria-hidden="true" title={currentStatus}>
          {serviceStateMarks[state ?? "UNKNOWN"]}
        </span>
        <div>
          <h3>{title}</h3>
          <p className={state === "OPERATIONAL" ? "sr-only" : "service-status-label"}>{currentStatus}</p>
          {description ? <p className="service-description">{description}</p> : null}
        </div>
      </div>
      <strong title={t.availability}>{formatPercentage(chart.availability, locale)}</strong>
    </div>
    {chart.observedSeconds > 0 ? <p className="meta">{t.observed} · {formatPercentage(coverageOf(chart.observedSeconds, chart.gapSeconds), locale)}</p> : null}
    <div className="availability-track" style={{ "--bars": days.length } as CSSProperties}>
      {days.length ? <ul className="availability-days" role="list" data-status-bars style={{ "--bars-narrow": Math.min(days.length, daysOfWeek * 2), "--bars-small": Math.min(days.length, 10), "--bars-tiny": Math.min(days.length, 8) } as CSSProperties}>
        {chart.daily.map((row) => {
          const popoverId = `${id}-${row.day}`;
          const date = formatDay(row.day, locale);
          const availability = formatPercentage(row.availability, locale);
          const severity = row.severity === "UNKNOWN" ? t.noData : row.severity === "OPERATIONAL_WITH_NOTICE" ? t.notice : stateLabel(row.severity, locale);
          const elapsed = row.observedSeconds + row.gapSeconds;
          const impactHeight = row.impactSeconds && elapsed ? Math.max(3, barHeight * row.impactSeconds / elapsed) : 0;
          const fillHeight = row.severity === "MAINTENANCE" ? 5 : Math.min(barHeight, impactHeight);
          const related = events.get(row.day) ?? [];
          return <li key={row.day}>
            <button type="button" className={`day-button day-${row.severity.toLowerCase()}`} data-status-day popoverTarget={popoverId}
              aria-label={`${date} · ${severity} · ${t.availability} ${availability}`} aria-controls={popoverId}>
              <svg viewBox="0 0 18 26" preserveAspectRatio="none" aria-hidden="true" focusable="false">
                <rect className="day-base" width="18" height={barHeight} rx="2" />
                {fillHeight ? <rect className="day-impact" y={barHeight - fillHeight} width="18" height={fillHeight} rx="2" /> : null}
              </svg>
            </button>
            <div id={popoverId} className="day-popover" popover="auto" aria-label={date}>
              <h4><time dateTime={row.day}>{date}</time></h4><p>{severity}</p>
              <dl>
                <div><dt>{t.availability}</dt><dd>{availability}</dd></div>
                <div><dt>{t.equivalentImpact}</dt><dd>{formatDuration(row.impactSeconds, locale)}</dd></div>
                <div><dt>{t.observed}</dt><dd>{formatDuration(row.observedSeconds, locale)}</dd></div>
                <div><dt>{t.coverageGap}</dt><dd>{formatDuration(row.gapSeconds, locale)}</dd></div>
              </dl>
              {row.legacy ? <p className="meta">{t.legacyGap}</p> : null}
              {related.length ? <><p><strong>{t.dayEvents}</strong></p><ul>{related.map((incident) => <li key={incident.id}><a href={publicEventPath("INCIDENT", incident.id)}>{incident.title}</a></li>)}</ul></> : null}
            </div>
          </li>;
        })}
      </ul> : null}
      {quarter && days.length ? <QuarterAxis quarter={quarter} locale={locale} service={title} />
        : axisStart && axisEnd ? <div className="availability-axis"><time dateTime={axisStart}>{formatDay(axisStart, locale)}</time><time dateTime={axisEnd}>{formatDay(axisEnd, locale)}</time></div> : null}
    </div>
  </section>;
}
