import { parseDocument, stringify } from "yaml";
import { z } from "zod";
import { INCIDENT_STATES, type PublicIncident } from "./contracts";
import { sanitizePostmortemMarkdown } from "./core/markdown";
import { StatusValidationError, type D1Database } from "./runtime";

export const slugSchema = z.string().max(120).regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/);
const timestamp = z.string().datetime({ offset: true }).transform(value => new Date(value).toISOString());
const incidentFrontmatter = z.strictObject({
  id: slugSchema,
  title: z.string().trim().min(4).max(160),
  impact: z.enum(["DEGRADED", "PARTIAL_OUTAGE", "MAJOR_OUTAGE"]),
  status: z.enum(INCIDENT_STATES),
  started_at: timestamp,
  resolved_at: timestamp.nullish(),
  components: z.array(slugSchema).min(1).max(30),
}).refine(value => value.status === "RESOLVED" ? !!value.resolved_at && value.resolved_at >= value.started_at : !value.resolved_at);
const updateSchema = z.strictObject({
  stage: z.enum(INCIDENT_STATES),
  message: z.string().min(1).max(1000),
  occurredAt: timestamp,
});
const invalidFile = () => new StatusValidationError("INVALID_INCIDENT_FILE", "O arquivo do incidente está inválido.", { contents: "Confira o frontmatter e as atualizações." });

export function parseIncidentFile(contents: string) {
  if (new TextEncoder().encode(contents).length > 64_000) throw invalidFile();
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]*)$/.exec(contents);
  if (!match) throw invalidFile();
  let values: unknown;
  try {
    const document = parseDocument(match[1], { uniqueKeys: true });
    if (document.errors.length || document.warnings.length) throw invalidFile();
    values = document.toJS({ maxAliasCount: 0 });
  } catch { throw invalidFile(); }
  const meta = incidentFrontmatter.safeParse(values);
  if (!meta.success) throw invalidFile();

  const sections = /^## Updates[ \t]*\r?\n([\s\S]*?)(?:\r?\n## Post-mortem[ \t]*\r?\n([\s\S]*))?$/.exec(match[2].trimStart());
  if (!sections) throw invalidFile();
  const updates = sections[1].trim();
  let parsedUpdates: unknown;
  try {
    const content = /^\x60\x60\x60json\r?\n([\s\S]*?)\r?\n\x60\x60\x60$/.exec(updates);
    parsedUpdates = content ? JSON.parse(content[1]) : [];
    if (updates && !content) throw invalidFile();
  } catch { throw invalidFile(); }
  const parsed = z.array(updateSchema).max(50).safeParse(parsedUpdates);
  if (!parsed.success) throw invalidFile();
  const last = parsed.data.at(-1);
  const end = meta.data.resolved_at;
  if (parsed.data.some((item, index, items) => item.occurredAt < meta.data.started_at || (end != null && item.occurredAt > end) || (index > 0 && item.occurredAt < items[index - 1].occurredAt))
    || last && (last.stage !== meta.data.status || end != null && last.occurredAt !== end)) throw invalidFile();
  return {
    ...meta.data,
    postmortem: sanitizePostmortemMarkdown(sections[2]?.trim() ?? ""),
    updates: parsed.data,
  };
}

export function serializeIncidentFile(incident: PublicIncident) {
  const meta = incidentFrontmatter.parse({
    id: incident.externalSlug || incident.id,
    title: incident.title,
    impact: incident.impact,
    status: incident.state,
    started_at: incident.startedAt,
    resolved_at: incident.resolvedAt,
    components: incident.componentSlugs,
  });
  const publicUpdates = incident.updates.map(({ stage, message, occurredAt }) => ({ stage, message, occurredAt }));
  const safeJson = JSON.stringify(publicUpdates, null, 2);
  const postmortem = sanitizePostmortemMarkdown(incident.postmortemMarkdown ?? "");
  return "---\n" + stringify(meta) + "---\n\n## Updates\n\n" +
    "\x60\x60\x60json\n" + safeJson + "\n\x60\x60\x60\n\n## Post-mortem\n\n" + postmortem + "\n";
}

export function publicationAudit(db: D1Database, actor: string, action: string, type: string, id: string, at: string) {
  return db.prepare("INSERT INTO status_audit_log (id, actor, action, entity_type, entity_id, occurred_at) VALUES (?, ?, ?, ?, ?, ?)")
    .bind(crypto.randomUUID(), actor, action, type, id, at);
}

export async function seedIncidentFiles(db: D1Database, files: { contents: string }[], actor = "system:seed", allowConflict = true): Promise<void> {
  for (const { contents } of files) {
    const value = parseIncidentFile(contents);
    const existing = await db.prepare("SELECT id FROM status_incidents WHERE external_slug = ? OR id = ?").bind(value.id, value.id).first();
    if (existing) {
      if (allowConflict) continue;
      throw new StatusValidationError("IMPORT_CONFLICT", "Já existe um incidente com esse identificador.");
    }
    const components = [...new Set(value.components)];
    const componentRows = await db.prepare("SELECT id, slug FROM status_components WHERE slug IN (" + components.map(() => "?").join(", ") + ")")
      .bind(...components).all<{ id: string; slug: string }>();
    if (componentRows.results.length !== components.length) throw new StatusValidationError("UNKNOWN_COMPONENT", "Um ou mais componentes do arquivo não existem.");
    const at = new Date().toISOString();
    const id = crypto.randomUUID();
    const postmortem = value.status === "RESOLVED" && value.postmortem ? value.postmortem : null;
    const updates = value.updates.length ? value.updates : [{
      stage: value.status, message: value.title, occurredAt: value.resolved_at ?? value.started_at,
    }];
    try {
      await db.batch([
        db.prepare("INSERT INTO status_incidents (id, external_slug, title, impact, state, started_at, resolved_at, published, created_at, updated_at, postmortem_markdown, postmortem_published_at, postmortem_author) VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?)")
          .bind(id, value.id, value.title, value.impact, value.status, value.started_at, value.resolved_at ?? null, at, at, postmortem, postmortem ? at : null, postmortem ? actor : null),
        ...componentRows.results.map(component => db.prepare("INSERT INTO status_incident_components (incident_id, component_id) VALUES (?, ?)").bind(id, component.id)),
        ...updates.map(update => db.prepare("INSERT INTO status_incident_updates (id, incident_id, stage, message, occurred_at, actor) VALUES (?, ?, ?, ?, ?, ?)")
          .bind(crypto.randomUUID(), id, update.stage, update.message, update.occurredAt, actor)),
        publicationAudit(db, actor, "incident.imported", "incident", id, at),
      ]);
    } catch (error) {
      if (!await db.prepare("SELECT id FROM status_incidents WHERE external_slug = ?").bind(value.id).first()) throw error;
      if (!allowConflict) throw new StatusValidationError("IMPORT_CONFLICT", "Já existe um incidente com esse identificador.");
    }
  }
}

export async function setPostmortem(db: D1Database, id: string, markdown: string, actor: string) {
  const state = await db.prepare("SELECT id, state FROM status_incidents WHERE id = ?").bind(id).first<{ id: string; state: string }>();
  if (state?.state !== "RESOLVED") throw new StatusValidationError("INCIDENT_NOT_RESOLVED", "Somente incidentes resolvidos aceitam uma análise publicada.");
  const sanitized = sanitizePostmortemMarkdown(markdown).trim();
  if (!sanitized) throw new StatusValidationError("EMPTY_POSTMORTEM", "Informe um conteúdo válido.", { markdown: "O texto está vazio." });
  const at = new Date().toISOString();
  await db.batch([
    db.prepare("UPDATE status_incidents SET postmortem_markdown = ?, postmortem_published_at = ?, postmortem_author = ?, updated_at = ? WHERE id = ? AND state = 'RESOLVED'")
      .bind(sanitized, at, actor, at, id),
    publicationAudit(db, actor, "incident.postmortem_published", "incident", id, at),
  ]);
}
