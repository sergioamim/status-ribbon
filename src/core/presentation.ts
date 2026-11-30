import type { IncidentState, MaintenanceState, StatusState } from "../contracts";

export type Locale = "pt-BR" | "en";

const pt = {
  status: "Status do serviço", home: "Página de status", history: "Histórico", api: "API pública", skip: "Ir para o conteúdo",
  service: "Componentes do serviço", currentState: "Estado atual", operational: "Todos os sistemas operacionais", unknown: "Estado atual não confirmado",
  stale: "Mostrando a última atualização válida; a coleta está atrasada.", missing: "Ainda não foi possível confirmar o estado atual.",
  snapshotAt: "Última atualização válida", noComponents: "Nenhum componente público está disponível.",
  incidents: "Incidentes ativos", upcoming: "Manutenções em andamento e programadas", affected: "Afetado", affectedComponents: "Componentes afetados",
  notices: "Avisos recentes", period: "Últimos 7 dias", noNotices: "Nenhum aviso publicado nos últimos 7 dias.", showHistory: "Mostrar histórico de avisos",
  browseMonths: "Navegar por meses", insufficientCoverage: "A cobertura ainda é insuficiente para confirmar o estado dos serviços.",
  noData: "Sem dados", observed: "Cobertura observada", coverageGap: "Lacuna de coleta", legacyGap: "Dados anteriores à política v2",
  impact: "Impacto", equivalentImpact: "Tempo de impacto equivalente", availability: "Disponibilidade", quarterAvailability: "Disponibilidade em 3 meses",
  notice: "Operacional com impacto breve", dayEvents: "Incidentes neste dia", periodStart: "Início do período", periodEnd: "Fim do período",
  previousMonth: "Mês anterior", nextMonth: "Próximo mês", monthNavigation: "Navegação por mês",
  older: "Meses anteriores", newer: "Próximos meses", quarter: "Navegação do histórico", monthly: "Avisos por mês", page: "Página",
  noHistory: "Nenhum aviso concluído neste período.", loadMore: "Carregue mais", showLess: "Mostrar menos",
  incident: "Incidente", maintenance: "Manutenção", duration: "Duração", start: "Início", end: "Fim", underway: "em andamento",
  timeline: "Linha do tempo", postmortem: "Post-mortem", noUpdates: "Ainda não há atualizações públicas.", unavailableTime: "Data indisponível",
  back: "Voltar à página de status", notFound: "Página não encontrada", notFoundText: "Este endereço está fora do histórico disponível ou o aviso não está público.",
  apiText: "Consulte as informações públicas em JSON. Todas as rotas abaixo aceitam GET e dispensam autenticação.",
  httpCache: "Use o ETag de uma resposta em If-None-Match para revalidar a mesma rota. Se a representação continuar igual, a API retorna 304 sem corpo.",
  demo: "Resposta de exemplo", copy: "Copiar JSON", copied: "JSON copiado.", copyError: "Não foi possível copiar. Selecione o JSON para copiá-lo manualmente.",
  routeName: "Rotas disponíveis", historyApi: "Use o número da página no lugar de :page.", incidentApi: "Use o identificador do incidente no lugar de :id.",
  dark: "Usar tema escuro", light: "Usar tema claro", navigation: "Status",
  projectLink: "StatusRibbon no GitHub",
  hiddenCoverage: "Sem cobertura confirmada", maintenanceEnd: "Fim programado", cancelledAt: "Manutenção cancelada",
};

const en: Record<keyof typeof pt, string> = {
  status: "Service status", home: "Status page", history: "History", api: "Public API", skip: "Skip to content",
  service: "Service components", currentState: "Current status", operational: "All systems operational", unknown: "Current status unconfirmed",
  stale: "Showing the last valid update because monitoring is delayed.", missing: "The current status has not been confirmed yet.",
  snapshotAt: "Last valid update", noComponents: "No public components are available.",
  incidents: "Active incidents", upcoming: "Ongoing and upcoming maintenance", affected: "Affected", affectedComponents: "Affected components",
  notices: "Recent notices", period: "Last 7 days", noNotices: "No notices were published in the last 7 days.", showHistory: "Show notice history",
  browseMonths: "Browse by month", insufficientCoverage: "Monitoring coverage is still insufficient to confirm service health.",
  noData: "No data", observed: "Observed coverage", coverageGap: "Monitoring gap", legacyGap: "Data predates the v2 policy",
  impact: "Impact", equivalentImpact: "Equivalent impact time", availability: "Availability", quarterAvailability: "3-month availability",
  notice: "Operational with brief impact", dayEvents: "Incidents on this day", periodStart: "Period start", periodEnd: "Period end",
  previousMonth: "Previous month", nextMonth: "Next month", monthNavigation: "Month navigation",
  older: "Previous months", newer: "Next months", quarter: "History navigation", monthly: "Notices by month", page: "Page",
  noHistory: "No completed notices in this period.", loadMore: "Load more", showLess: "Show less",
  incident: "Incident", maintenance: "Maintenance", duration: "Duration", start: "Start", end: "End", underway: "ongoing",
  timeline: "Timeline", postmortem: "Post-mortem", noUpdates: "There are no public updates yet.", unavailableTime: "Time unavailable",
  back: "Back to the status page", notFound: "Page not found", notFoundText: "This address is outside the available history or the notice is not public.",
  apiText: "Read public status information in JSON. All endpoints below accept GET and require no authentication.",
  httpCache: "Send the ETag from a response in If-None-Match to revalidate the same endpoint. An unchanged representation returns 304 with an empty body.",
  demo: "Example response", copy: "Copy JSON", copied: "JSON copied.", copyError: "Could not copy. Select the JSON to copy it manually.",
  routeName: "Available endpoints", historyApi: "Replace :page with the page number.", incidentApi: "Replace :id with the incident identifier.",
  dark: "Switch to dark theme", light: "Switch to light theme", navigation: "Status",
  projectLink: "StatusRibbon on GitHub",
  hiddenCoverage: "Coverage unconfirmed", maintenanceEnd: "Scheduled end", cancelledAt: "Maintenance cancelled",
};

export const copy = (locale: Locale) => locale === "en" ? en : pt;

const ptStates: Record<StatusState | IncidentState | MaintenanceState, string> = {
  OPERATIONAL: "Operacional", DEGRADED: "Degradado", PARTIAL_OUTAGE: "Indisponibilidade parcial", MAJOR_OUTAGE: "Indisponibilidade maior", MAINTENANCE: "Em manutenção",
  INVESTIGATING: "Investigando", IDENTIFIED: "Identificado", MONITORING: "Monitorando", RESOLVED: "Resolvido",
  SCHEDULED: "Programada", IN_PROGRESS: "Em andamento", COMPLETED: "Concluída", CANCELLED: "Cancelada",
};

const enStates: Record<keyof typeof ptStates, string> = {
  OPERATIONAL: "Operational", DEGRADED: "Degraded", PARTIAL_OUTAGE: "Partial outage", MAJOR_OUTAGE: "Major outage", MAINTENANCE: "Under maintenance",
  INVESTIGATING: "Investigating", IDENTIFIED: "Identified", MONITORING: "Monitoring", RESOLVED: "Resolved",
  SCHEDULED: "Scheduled", IN_PROGRESS: "In progress", COMPLETED: "Completed", CANCELLED: "Cancelled",
};

export function stateLabel(state: keyof typeof ptStates, locale: Locale): string {
  return (locale === "en" ? enStates : ptStates)[state];
}

export function formatPercentage(value: number | null, locale: Locale): string {
  return value == null ? copy(locale).noData : new Intl.NumberFormat(locale, { style: "percent", maximumFractionDigits: 2, minimumFractionDigits: 2 }).format(value / 100);
}

export function formatTime(value: string, locale: Locale, timeZone: string): string {
  const timestamp = Date.parse(value);
  if (!Number.isFinite(timestamp)) return copy(locale).unavailableTime;
  return new Intl.DateTimeFormat(locale, { timeZone, year: "numeric", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", timeZoneName: "short" }).format(timestamp);
}

export function formatDay(value: string, locale: Locale): string {
  return new Intl.DateTimeFormat(locale, { timeZone: "UTC", day: "numeric", month: "short", year: "numeric" }).format(Date.parse(value));
}

export function formatMonth(value: string, locale: Locale): string {
  return new Intl.DateTimeFormat(locale, { timeZone: "UTC", month: "long", year: "numeric" }).format(Date.parse(`${value}-01`));
}

export function formatDuration(seconds: number | null, locale: Locale): string {
  if (seconds == null) return copy(locale).noData;
  const days = Math.floor(seconds / 86_400);
  const hours = Math.floor(seconds / 3_600) % 24;
  const minutes = Math.floor(seconds / 60) % 60;
  const rest = Math.round(seconds % 60);
  return [days && `${days}d`, hours && `${hours}h`, minutes && `${minutes}min`, rest && `${rest}s`].filter(Boolean).join(" ") || "0s";
}

export function safeTimeZone(value: string | undefined): string {
  try { return new Intl.DateTimeFormat("en", { timeZone: value ?? "UTC" }).resolvedOptions().timeZone; }
  catch { return "UTC"; }
}
