import { Button, ConfirmDialog } from "./core/primitives";
import { useEffect, useId, useState, type FormEvent, type InputHTMLAttributes } from "react";
import { useForm, useWatch, type FieldValues, type Path, type UseFormReturn } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import type { AdminBootstrap } from "./runtime";
import { statusAppearanceSchema, type StatusAppearance } from "./core/config";
import { Postmortem } from "./core/postmortem";
import { classifyDaySeverity } from "./metrics";
import {
  componentReorderSchema,
  componentSchema,
  componentUpdateSchema,
  impactStates,
  incidentSchema,
  incidentStates,
  incidentTransitionSchema,
  incidentUpdateSchema,
  maintenanceSchema,
  overrideSchema,
  overrideStates,
  signalModes,
  splitComponentSlugs,
} from "./admin-forms";

type Component = AdminBootstrap["components"][number];
type Incident = AdminBootstrap["incidents"][number];
type Maintenance = AdminBootstrap["maintenances"][number];
type Override = AdminBootstrap["overrides"][number];
type AuditEntry = AdminBootstrap["audit"][number];
type Bootstrap = AdminBootstrap & { appearance: StatusAppearance; publicationPending: boolean };
type ApiError = { error?: string; fieldErrors?: Record<string, string> };

const csrf = () => document.querySelector<HTMLElement>("#status-admin")?.dataset.csrf ?? "";

async function request(path: string, method: string, body?: unknown): Promise<ApiError | null> {
  try {
    const response = await fetch(path, {
      method,
      headers: { "Content-Type": "application/json", "X-Status-Csrf": csrf() },
      body: body == null ? undefined : JSON.stringify(body),
    });
    if (response.ok) return null;
    return await response.json().catch(() => ({ error: "Não foi possível concluir a operação." })) as ApiError;
  } catch {
    return { error: "Não foi possível concluir a operação. Tente novamente." };
  }
}

function applyWorkerFieldErrors<T extends FieldValues>(form: UseFormReturn<T>, failure: ApiError): boolean {
  const entries = Object.entries(failure.fieldErrors ?? {});
  entries.forEach(([field, message]) => form.setError(field as Path<T>, { type: "server", message }));
  return entries.length > 0;
}

function FieldError({ message }: { message?: string }) { return message ? <small className="field-error" role="alert">{message}</small> : null; }
function FormMessage({ message }: { message: string | null }) { return message ? <p className="form-message" role="status">{message}</p> : null; }
function TextInput({ label, error, id: suppliedId, ...input }: { label: string; error?: string } & InputHTMLAttributes<HTMLInputElement>) {
  const generatedId = useId();
  const id = suppliedId ?? generatedId;
  return <div>
    <label htmlFor={id}>{label}</label>
    <input {...input} id={id} aria-invalid={Boolean(error)} aria-describedby={error ? id + "-error" : input["aria-describedby"]} />
    {error ? <small id={id + "-error"} className="field-error" role="alert">{error}</small> : null}
  </div>;
}

export function ComponentCreateForm({ onDone }: { onDone: () => void }) {
  type Values = z.input<typeof componentSchema>;
  const form = useForm<Values>({ resolver: zodResolver(componentSchema), defaultValues: { slug: "", name: "", description: "", order: 10, signalMode: "MANUAL" } });
  const [message, setMessage] = useState<string | null>(null);
  const submit = form.handleSubmit(async (values) => {
    setMessage(null);
    const failure = await request("/admin/api/components", "POST", values);
    if (failure) {
      const mapped = applyWorkerFieldErrors(form, failure);
      setMessage(mapped ? "Revise os campos destacados." : (failure.error ?? "Não foi possível salvar."));
      return;
    }
    form.reset();
    setMessage("Componente salvo e auditado.");
    onDone();
  });
  return <section className="component"><h2>Novo componente</h2><form onSubmit={submit} noValidate>
    <TextInput label="Nome" {...form.register("name")} error={form.formState.errors.name?.message} />
    <TextInput label="Slug" {...form.register("slug")} error={form.formState.errors.slug?.message} />
    <label>Descrição<textarea {...form.register("description")} aria-invalid={Boolean(form.formState.errors.description)} /><FieldError message={form.formState.errors.description?.message} /></label>
    <TextInput label="Ordem" type="number" {...form.register("order")} error={form.formState.errors.order?.message} />
    <label>Modo de sinal<select {...form.register("signalMode")}>{signalModes.map((mode) => <option key={mode}>{mode}</option>)}</select></label>
    <Button type="submit" disabled={form.formState.isSubmitting}>{form.formState.isSubmitting ? "Salvando…" : "Salvar componente"}</Button><FormMessage message={message} />
  </form></section>;
}

function ComponentEditForm({ component, onDone }: { component: Component; onDone: () => void }) {
  type Values = z.input<typeof componentUpdateSchema>;
  const form = useForm<Values>({ resolver: zodResolver(componentUpdateSchema), defaultValues: { name: component.name, description: component.description, signalMode: component.signalMode, active: component.active, visible: component.visible } });
  const [message, setMessage] = useState<string | null>(null);
  const submit = form.handleSubmit(async (values) => {
    setMessage(null);
    const failure = await request(`/admin/api/components/${component.slug}`, "PATCH", values);
    if (failure) {
      const mapped = applyWorkerFieldErrors(form, failure);
      setMessage(mapped ? "Revise os campos destacados." : (failure.error ?? "Não foi possível atualizar."));
      return;
    }
    setMessage("Componente atualizado e auditado.");
    onDone();
  });
  return <form className="inline-form" onSubmit={submit} noValidate>
    <TextInput label="Nome" {...form.register("name")} error={form.formState.errors.name?.message} />
    <label>Descrição<textarea {...form.register("description")} aria-invalid={Boolean(form.formState.errors.description)} /><FieldError message={form.formState.errors.description?.message} /></label>
    <label>Modo de sinal<select {...form.register("signalMode")}>{signalModes.map((mode) => <option key={mode}>{mode}</option>)}</select></label>
    <label className="checkbox"><input type="checkbox" {...form.register("active")} /> Ativo</label>
    <label className="checkbox"><input type="checkbox" {...form.register("visible")} /> Visível publicamente</label>
    <Button type="submit" variant="outline" disabled={form.formState.isSubmitting}>{form.formState.isSubmitting ? "Salvando…" : "Atualizar componente"}</Button><FormMessage message={message} />
  </form>;
}

function ComponentReorderForm({ component, onDone }: { component: Component; onDone: () => void }) {
  type Values = z.input<typeof componentReorderSchema>;
  const form = useForm<Values>({ resolver: zodResolver(componentReorderSchema), defaultValues: { order: component.order } });
  const [message, setMessage] = useState<string | null>(null);
  const submit = form.handleSubmit(async (values) => {
    const failure = await request(`/admin/api/components/${component.slug}/order`, "POST", values);
    if (failure) {
      const mapped = applyWorkerFieldErrors(form, failure);
      setMessage(mapped ? "Revise a nova posição." : (failure.error ?? "Não foi possível reordenar."));
      return;
    }
    setMessage("Ordem atualizada e auditada.");
    onDone();
  });
  return <form className="reorder-form" onSubmit={submit} noValidate><TextInput label="Posição" type="number" {...form.register("order")} error={form.formState.errors.order?.message} /><Button type="submit" variant="outline" disabled={form.formState.isSubmitting}>Reordenar</Button><FormMessage message={message} /></form>;
}

function ComponentCatalog({ components, onDone }: { components: Component[]; onDone: () => void }) {
  return <section className="component"><h2>Catálogo de componentes</h2><p>Atualize nome, visibilidade, ativação e ordem sem mudar o slug público.</p><ul className="admin-list">{components.map((component) => <li key={component.slug}><details><summary>{component.order}. {component.name} — {component.automaticState} {!component.active ? "(inativo)" : component.visible ? "" : "(privado)"}</summary><ComponentEditForm component={component} onDone={onDone} /><ComponentReorderForm component={component} onDone={onDone} /></details></li>)}</ul></section>;
}

function IncidentCreateForm({ components, onDone }: { components: Component[]; onDone: () => void }) {
  type Values = z.input<typeof incidentSchema>;
  const form = useForm<Values>({ resolver: zodResolver(incidentSchema), defaultValues: { title: "", impact: "DEGRADED", startedAt: "", componentSlugs: "", message: "" } });
  const [message, setMessage] = useState<string | null>(null);
  const [pending, setPending] = useState<Values | null>(null);
  const [publishing, setPublishing] = useState(false);
  const submit = form.handleSubmit((values) => { setMessage(null); setPending(values); });
  const publish = async () => {
    if (!pending || publishing) return;
    setPublishing(true);
    const failure = await request("/admin/api/incidents", "POST", { ...pending, componentSlugs: splitComponentSlugs(pending.componentSlugs) });
    setPublishing(false);
    if (failure) {
      const mapped = applyWorkerFieldErrors(form, failure);
      setMessage(mapped ? "Revise os campos destacados." : (failure.error ?? "Não foi possível publicar o incidente."));
      setPending(null);
      return;
    }
    form.reset();
    setPending(null);
    setMessage("Incidente registrado. A página pública será atualizada após a publicação do snapshot.");
    onDone();
  };
  return <section className="component"><h2>Novo incidente</h2><form onSubmit={submit} noValidate>
    <div className="history-links" aria-label="Modelos de incidente">
      <Button variant="outline" onClick={() => { form.setValue("impact", "DEGRADED"); form.setValue("message", "Identificamos degradação e estamos investigando o impacto."); }}>Degradação</Button>
      <Button variant="outline" onClick={() => { form.setValue("impact", "PARTIAL_OUTAGE"); form.setValue("message", "Identificamos uma interrupção parcial e estamos trabalhando na recuperação."); }}>Interrupção parcial</Button>
    </div>
    <TextInput label="Título" {...form.register("title")} error={form.formState.errors.title?.message} />
    <label>Impacto<select {...form.register("impact")}>{impactStates.map((state) => <option key={state}>{state}</option>)}</select></label>
    <TextInput label="Início (ISO com fuso)" {...form.register("startedAt")} error={form.formState.errors.startedAt?.message} />
    <label>Componentes (slugs separados por vírgula)<input list="status-components" {...form.register("componentSlugs")} aria-invalid={Boolean(form.formState.errors.componentSlugs)} /><FieldError message={form.formState.errors.componentSlugs?.message} /></label>
    <label>Primeira atualização pública<textarea {...form.register("message")} aria-invalid={Boolean(form.formState.errors.message)} /><FieldError message={form.formState.errors.message?.message} /></label>
    <Button type="submit" disabled={form.formState.isSubmitting}>Revisar publicação</Button><FormMessage message={message} />
  </form><datalist id="status-components">{components.filter((component) => component.active).map((component) => <option key={component.slug} value={component.slug}>{component.name}</option>)}</datalist>
  <ConfirmDialog open={pending != null} title="Publicar incidente?" description="O incidente ficará público no próximo snapshot válido e a primeira atualização será permanente na timeline." cancelLabel="Voltar" confirmLabel="Publicar incidente" pending={publishing} onCancel={() => setPending(null)} onConfirm={() => void publish()} />
  </section>;
}

function IncidentOperations({ incident, components, onDone }: { incident: Incident; components: Component[]; onDone: () => void }) {
  type UpdateValues = z.input<typeof incidentUpdateSchema>;
  type TransitionValues = z.input<typeof incidentTransitionSchema>;
  const update = useForm<UpdateValues>({ resolver: zodResolver(incidentUpdateSchema), defaultValues: { title: incident.title, impact: impactStates.find(state => state === incident.impact) ?? "DEGRADED", componentSlugs: incident.componentSlugs.join(", ") } });
  const transition = useForm<TransitionValues>({ resolver: zodResolver(incidentTransitionSchema), defaultValues: { state: incident.state === "INVESTIGATING" ? "IDENTIFIED" : incident.state === "IDENTIFIED" ? "MONITORING" : "RESOLVED", occurredAt: "", message: "" } });
  const [message, setMessage] = useState<string | null>(null);
  const submitUpdate = update.handleSubmit(async (values) => {
    const failure = await request(`/admin/api/incidents/${incident.id}`, "PATCH", { ...values, componentSlugs: splitComponentSlugs(values.componentSlugs) });
    if (failure) {
      const mapped = applyWorkerFieldErrors(update, failure);
      setMessage(mapped ? "Revise os campos destacados." : (failure.error ?? "Não foi possível atualizar o incidente."));
      return;
    }
    setMessage("Incidente atualizado e auditado.");
    onDone();
  });
  const submitTransition = transition.handleSubmit(async (values) => {
    const failure = await request(`/admin/api/incidents/${incident.id}/transitions`, "POST", values);
    if (failure) {
      const mapped = applyWorkerFieldErrors(transition, failure);
      setMessage(mapped ? "Revise os campos destacados." : (failure.error ?? "Não foi possível publicar a atualização."));
      return;
    }
    transition.reset({ state: values.state, occurredAt: "", message: "" });
    setMessage("Transição publicada e anexada à timeline.");
    onDone();
  });
  return <li><details><summary>{incident.title} — {incident.state}</summary><form className="inline-form" onSubmit={submitUpdate} noValidate><TextInput label="Título" {...update.register("title")} error={update.formState.errors.title?.message} /><label>Impacto<select {...update.register("impact")}>{impactStates.map((state) => <option key={state}>{state}</option>)}</select></label><TextInput label="Componentes (slugs)" {...update.register("componentSlugs")} error={update.formState.errors.componentSlugs?.message} /><Button type="submit" variant="outline" disabled={update.formState.isSubmitting}>Atualizar detalhes</Button></form>
    {incident.state !== "RESOLVED" ? <form className="inline-form" onSubmit={submitTransition} noValidate><label>Próximo estado<select {...transition.register("state")}>{incidentStates.filter((state) => state !== "INVESTIGATING").map((state) => <option key={state}>{state}</option>)}</select><FieldError message={transition.formState.errors.state?.message} /></label><TextInput label="Quando (ISO com fuso)" {...transition.register("occurredAt")} error={transition.formState.errors.occurredAt?.message} /><label>Atualização pública<textarea {...transition.register("message")} aria-invalid={Boolean(transition.formState.errors.message)} /><FieldError message={transition.formState.errors.message?.message} /></label><Button type="submit" variant="outline" disabled={transition.formState.isSubmitting}>Publicar atualização</Button></form> : <p>Incidente resolvido.</p>}<ol className="incident-timeline">{incident.updates.map((entry, index) => <li key={entry.occurredAt + index}><strong>{entry.stage}</strong> <time dateTime={entry.occurredAt}>{entry.occurredAt}</time><p>{entry.message}</p></li>)}</ol><FormMessage message={message} /><datalist id={`components-${incident.id}`}>{components.map((component) => <option key={component.slug} value={component.slug} />)}</datalist></details></li>;
}

function MaintenanceCreateForm({ onDone }: { onDone: () => void }) {
  type Values = z.input<typeof maintenanceSchema>;
  const form = useForm<Values>({ resolver: zodResolver(maintenanceSchema), defaultValues: { title: "", description: "", startsAt: "", endsAt: "", componentSlugs: "" } });
  const [message, setMessage] = useState<string | null>(null);
  const submit = form.handleSubmit(async (values) => {
    const failure = await request("/admin/api/maintenances", "POST", { ...values, componentSlugs: splitComponentSlugs(values.componentSlugs) });
    if (failure) {
      const mapped = applyWorkerFieldErrors(form, failure);
      setMessage(mapped ? "Revise os campos destacados." : (failure.error ?? "Não foi possível agendar."));
      return;
    }
    form.reset();
    setMessage("Manutenção agendada e auditada.");
    onDone();
  });
  return <section className="component"><h2>Agendar manutenção</h2><form onSubmit={submit} noValidate><TextInput label="Título" {...form.register("title")} error={form.formState.errors.title?.message} /><label>Descrição pública<textarea {...form.register("description")} aria-invalid={Boolean(form.formState.errors.description)} /><FieldError message={form.formState.errors.description?.message} /></label><TextInput label="Início (ISO com fuso)" {...form.register("startsAt")} error={form.formState.errors.startsAt?.message} /><TextInput label="Fim (ISO com fuso)" {...form.register("endsAt")} error={form.formState.errors.endsAt?.message} /><TextInput label="Componentes (slugs separados por vírgula)" {...form.register("componentSlugs")} error={form.formState.errors.componentSlugs?.message} /><Button type="submit" disabled={form.formState.isSubmitting}>{form.formState.isSubmitting ? "Agendando…" : "Agendar manutenção"}</Button><FormMessage message={message} /></form></section>;
}

function OverrideCreateForm({ components, onDone }: { components: Component[]; onDone: () => void }) {
  type Values = z.input<typeof overrideSchema>;
  const form = useForm<Values>({ resolver: zodResolver(overrideSchema), defaultValues: { componentSlug: "", state: "DEGRADED", reason: "", expiresAt: "" } });
  const [message, setMessage] = useState<string | null>(null);
  const selectedSlug = useWatch({ control: form.control, name: "componentSlug" });
  const selectedState = useWatch({ control: form.control, name: "state" });
  const selected = components.find((component) => component.slug === selectedSlug);
  const submit = form.handleSubmit(async (values) => {
    const failure = await request("/admin/api/overrides", "POST", values);
    if (failure) {
      const mapped = applyWorkerFieldErrors(form, failure);
      setMessage(mapped ? "Revise os campos destacados." : (failure.error ?? "Não foi possível criar o override."));
      return;
    }
    form.reset();
    setMessage("Override criado e auditado.");
    onDone();
  });
  return <section className="component"><h2>Override manual</h2><p>Preview: {selected ? `${selected.name} ficará ${selectedState} até a expiração, salvo manutenção ativa.` : "selecione um componente"}</p><form onSubmit={submit} noValidate><label>Componente<select {...form.register("componentSlug")}><option value="">Selecione</option>{components.filter((component) => component.active).map((component) => <option key={component.slug} value={component.slug}>{component.name}</option>)}</select><FieldError message={form.formState.errors.componentSlug?.message} /></label><label>Estado<select {...form.register("state")}>{overrideStates.map((state) => <option key={state}>{state}</option>)}</select></label><label>Justificativa<textarea {...form.register("reason")} aria-invalid={Boolean(form.formState.errors.reason)} /><FieldError message={form.formState.errors.reason?.message} /></label><TextInput label="Expira em (ISO com fuso)" {...form.register("expiresAt")} error={form.formState.errors.expiresAt?.message} /><Button type="submit" disabled={form.formState.isSubmitting}>{form.formState.isSubmitting ? "Salvando…" : "Criar override"}</Button><FormMessage message={message} /></form></section>;
}

function ConfirmedMutation({ label, title, description, action, onDone }: { label: string; title: string; description: string; action: () => Promise<ApiError | null>; onDone: () => void }) {
  const [open, setOpen] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const confirm = async () => {
    setSubmitting(true);
    setMessage(null);
    const failure = await action();
    setSubmitting(false);
    if (failure) { setMessage(failure.error ?? "Não foi possível concluir a operação."); return; }
    setOpen(false);
    onDone();
  };
  return <><Button type="button" variant="destructive" onClick={() => setOpen(true)}>{label}</Button><ConfirmDialog open={open} title={title} description={description} cancelLabel="Voltar" confirmLabel={submitting ? "Confirmando…" : label} pending={submitting} onCancel={() => setOpen(false)} onConfirm={() => void confirm()}><FormMessage message={message} /></ConfirmDialog></>;
}

function MaintenanceAndOverrideOperations({ maintenances, overrides, onDone }: { maintenances: Maintenance[]; overrides: Override[]; onDone: () => void }) {
  return <section className="component"><h2>Operações em andamento</h2><h3>Manutenções</h3>{maintenances.length ? <ul className="admin-list">{maintenances.map((maintenance) => <li key={maintenance.id}><strong>{maintenance.title}</strong> — {maintenance.state} ({maintenance.componentSlugs.join(", ")}) {maintenance.state === "SCHEDULED" || maintenance.state === "IN_PROGRESS" ? <ConfirmedMutation label="Cancelar manutenção" title="Cancelar manutenção?" description="A janela deixará de ser exibida publicamente e esta ação será auditada." action={() => request(`/admin/api/maintenances/${maintenance.id}/cancel`, "POST")} onDone={onDone} /> : null}</li>)}</ul> : <p>Nenhuma manutenção cadastrada.</p>}<h3>Overrides ativos</h3>{overrides.length ? <ul className="admin-list">{overrides.map((override) => <li key={override.id}><strong>{override.componentSlug}</strong> — {override.state} até {override.expiresAt}<ConfirmedMutation label="Expirar override" title="Expirar override agora?" description="O estado efetivo volta imediatamente ao automático ou à manutenção aplicável. Esta ação será auditada." action={() => request(`/admin/api/overrides/${override.id}/expire`, "POST")} onDone={onDone} /></li>)}</ul> : <p>Nenhum override ativo.</p>}</section>;
}

function AuditLog({ initial }: { initial: AuditEntry[] }) {
  const [entries, setEntries] = useState(initial);
  const [entityType, setEntityType] = useState("");
  const [action, setAction] = useState("");
  const [message, setMessage] = useState<string | null>(null);
  const filter = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const params = new URLSearchParams({ limit: "50" });
    if (entityType) params.set("entityType", entityType);
    if (action) params.set("action", action);
    try {
      const response = await fetch(`/admin/api/audit?${params.toString()}`);
      if (!response.ok) { setMessage("Não foi possível carregar a auditoria."); return; }
      setEntries(await response.json() as AuditEntry[]);
      setMessage(null);
    } catch { setMessage("Não foi possível carregar a auditoria."); }
  };
  return <section className="component"><h2>Auditoria</h2><p>Registros append-only, somente para consulta.</p><form className="audit-filters" onSubmit={filter}><label>Entidade<select value={entityType} onChange={(event) => setEntityType(event.target.value)}><option value="">Todas</option><option value="component">Componente</option><option value="incident">Incidente</option><option value="maintenance">Manutenção</option><option value="override">Override</option></select></label><TextInput label="Ação exata" value={action} onChange={(event) => setAction(event.target.value)} /><Button type="submit" variant="outline">Filtrar</Button></form><FormMessage message={message} /><ul className="admin-list">{entries.map((entry) => <li key={entry.id}>{entry.occurredAt} — {entry.actor} — <strong>{entry.action}</strong> ({entry.entityType}/{entry.entityId})</li>)}</ul></section>;
}

const postmortemSchema = z.object({ markdown: z.string().trim().min(1, "Informe o texto.").max(12_000) });

function PostmortemEditor({ incident, onDone }: { incident: Incident; onDone: () => void }) {
  const form = useForm({ resolver: zodResolver(postmortemSchema), defaultValues: { markdown: incident.postmortemMarkdown ?? "" } });
  const markdown = useWatch({ control: form.control, name: "markdown" });
  const [pending, setPending] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const publish = async () => {
    if (pending == null || busy) return;
    setBusy(true);
    const failure = await request("/admin/api/incidents/" + incident.id + "/postmortem", "PUT", { markdown: pending });
    setBusy(false);
    setPending(null);
    if (failure) {
      applyWorkerFieldErrors(form, failure);
      setMessage(failure.error ?? "Falha na publicação.");
      return;
    }
    setMessage("Análise registrada para publicação.");
    onDone();
  };
  return <details className="component"><summary>{incident.title}</summary>
    <form onSubmit={form.handleSubmit(values => setPending(values.markdown))} noValidate>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(min(100%,16rem),1fr))", gap: "1rem" }}>
        <label>Markdown<textarea rows={10} {...form.register("markdown")} /><FieldError message={form.formState.errors.markdown?.message} /></label>
        <section aria-label="Prévia sanitizada"><h3>Prévia</h3><Postmortem markdown={markdown} /></section>
      </div>
      <Button type="submit">Revisar análise</Button><FormMessage message={message} />
    </form>
    <ConfirmDialog open={pending != null} title="Publicar análise?" description="O texto ficará disponível no detalhe público do incidente."
      cancelLabel="Voltar" confirmLabel="Publicar" pending={busy} onCancel={() => setPending(null)} onConfirm={() => void publish()} />
  </details>;
}

const monitorSchema = z.object({
  url: z.string().trim().max(2048), timeoutMs: z.number().int().min(500).max(10000),
  degradedThresholdMs: z.number().int().min(0), groupSlug: z.string(),
  failureThreshold: z.number().int().min(1).max(20), recoveryThreshold: z.number().int().min(1).max(20),
});
const monitorColors = {
  OPERATIONAL: "#16804A", OPERATIONAL_WITH_NOTICE: "#A36B09", PARTIAL_OUTAGE: "#B35808",
  MAJOR_OUTAGE: "#BA283B", MAINTENANCE: "#2268AD", UNKNOWN: "#63748A",
};
function MonitorHistory({ rollups }: { rollups: Component["recentRollups"] }) {
  if (!rollups?.length) return <p>Sem histórico recente.</p>;
  return <ul aria-label="Disponibilidade recente do monitor" style={{ display: "flex", gap: ".35rem", flexWrap: "wrap", listStyle: "none", padding: 0 }}>
    {rollups.map(row => {
      const severity = row.policyVersion === "v2" ? classifyDaySeverity(row) : "UNKNOWN";
      return <li key={row.day} title={row.day + " · " + (severity === "UNKNOWN" || row.uptimePercent == null ? "Sem dados v2" : row.uptimePercent.toFixed(2) + "%")}
        style={{ borderTop: "4px solid " + monitorColors[severity], padding: ".15rem .25rem" }}>
        <time dateTime={row.day}>{row.day.slice(5)}</time> · {severity === "UNKNOWN" || row.uptimePercent == null ? "—" : row.uptimePercent.toFixed(2) + "%"}
      </li>;
    })}
  </ul>;
}

function MonitorForm({ component, groups, onDone }: { component: Component; groups: Bootstrap["groups"]; onDone: () => void }) {
  const { slug, name, url, timeoutMs, degradedThresholdMs, groupSlug, failureThreshold, recoveryThreshold } = component;
  const form = useForm({ resolver: zodResolver(monitorSchema), defaultValues: {
    url: url ?? "", timeoutMs, degradedThresholdMs: degradedThresholdMs ?? 0, groupSlug: groupSlug ?? "", failureThreshold, recoveryThreshold,
  } });
  const [message, setMessage] = useState<string | null>(null);
  const [testing, setTesting] = useState(false);
  const path = "/admin/api/components/" + slug + "/";
  const test = async () => {
    setTesting(true);
    try {
      const response = await fetch(path + "probe-test", { method: "POST", headers: { "X-Status-Csrf": csrf(), "Content-Type": "application/json" }, body: "{}" });
      const result = await response.json() as { state?: string; latencyMs?: number; error?: string };
      setMessage(response.ok ? (result.state ?? "Concluído") + (result.latencyMs == null ? "" : " · " + result.latencyMs + " ms") : result.error ?? "Falha no teste.");
    } catch { setMessage("Falha no teste."); }
    finally { setTesting(false); }
  };
  const save = form.handleSubmit(async values => {
    const failure = await request(path + "monitor", "PUT", { ...values, url: values.url || null, groupSlug: values.groupSlug || null, degradedThresholdMs: values.degradedThresholdMs || null });
    if (failure) applyWorkerFieldErrors(form, failure);
    setMessage(failure ? failure.error ?? "Não foi possível salvar." : "Monitor atualizado.");
    if (!failure) onDone();
  });
  return <details className="component"><summary>{name} · {component.signalMode} · {component.latencyMs == null ? "Sem latência registrada" : component.latencyMs + " ms"}</summary>
    <MonitorHistory rollups={component.recentRollups} />
    <form onSubmit={save} noValidate>
      <TextInput label="URL HTTPS" {...form.register("url")} error={form.formState.errors.url?.message} />
      <label>Grupo<select {...form.register("groupSlug")}><option value="">Sem grupo</option>{groups.map(group => <option key={group.slug} value={group.slug}>{group.name}</option>)}</select></label>
      {([["timeoutMs", "Timeout (ms)"], ["degradedThresholdMs", "Limiar de degradação (0 para desativar)"],
        ["failureThreshold", "Falhas para confirmação"], ["recoveryThreshold", "Sucessos para recuperação"]] as const).map(([field, label]) =>
        <TextInput key={field} label={label} type="number" {...form.register(field, { valueAsNumber: true })} error={form.formState.errors[field]?.message} />)}
      <Button type="submit" disabled={form.formState.isSubmitting}>Salvar monitor</Button>{" "}
      <Button variant="outline" disabled={testing || !component.url} onClick={() => void test()}>{testing ? "Testando…" : "Testar probe salvo agora"}</Button>
      {component.signalMode === "MANUAL" ? <ConfirmedMutation label="Confirmar 60 minutos de operação" title="Confirmar operação manual?"
        description="A confirmação expira em 60 minutos e será registrada na auditoria."
        action={() => request(path + "manual-coverage", "POST", { minutes: 60 })} onDone={onDone} /> : null}
    </form><FormMessage message={message} />
  </details>;
}

const groupSchema = z.object({ slug: z.string().min(1).regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/), name: z.string().min(1).max(100), description: z.string().max(280), order: z.number().int().positive(), visible: z.boolean() });
function GroupForm({ group, onDone }: { group?: Bootstrap["groups"][number]; onDone: () => void }) {
  const form = useForm({ resolver: zodResolver(groupSchema), defaultValues: group ?? { slug: "", name: "", description: "", order: 1, visible: true } });
  const [message, setMessage] = useState<string | null>(null);
  return <details className="component"><summary>{group?.name ?? "Novo grupo"}</summary>
    <form noValidate onSubmit={form.handleSubmit(async values => {
      const failure = await request("/admin/api/groups", "PUT", values);
      if (failure) applyWorkerFieldErrors(form, failure);
      else onDone();
      setMessage(failure ? failure.error ?? "Falha ao salvar." : "Grupo salvo.");
    })}>
      <TextInput label="Identificador" readOnly={group != null} {...form.register("slug")} error={form.formState.errors.slug?.message} />
      <TextInput label="Nome" {...form.register("name")} error={form.formState.errors.name?.message} />
      <TextInput label="Descrição" {...form.register("description")} error={form.formState.errors.description?.message} />
      <TextInput label="Ordem" type="number" {...form.register("order", { valueAsNumber: true })} error={form.formState.errors.order?.message} />
      <label><input type="checkbox" {...form.register("visible")} /> Visível</label>
      <Button type="submit" disabled={form.formState.isSubmitting}>Salvar grupo</Button>
    </form><FormMessage message={message} />
  </details>;
}

function AppearanceForm({ appearance, onDone }: { appearance: StatusAppearance; onDone: () => void }) {
  const schema = z.object({
    name: z.string().trim().min(1).max(120), subtitle: z.string().max(240), logoLight: z.string(), logoDark: z.string(),
    locale: z.enum(["pt-BR", "en"]), timezone: z.string().min(1), defaultTheme: z.enum(["system", "light", "dark"]), accent: z.string().regex(/^#[0-9a-f]{6}$/i),
  });
  const form = useForm({ resolver: zodResolver(schema), defaultValues: {
    ...appearance.brand, logoLight: appearance.brand.logoLight ?? "", logoDark: appearance.brand.logoDark ?? "",
    locale: appearance.locale, timezone: appearance.timezone, defaultTheme: appearance.defaultTheme, accent: appearance.palette.accent,
  } });
  const [message, setMessage] = useState<string | null>(null);
  return <section className="component"><h2>Aparência</h2><form noValidate onSubmit={form.handleSubmit(async values => {
    const parsed = statusAppearanceSchema.safeParse({
      brand: { name: values.name, subtitle: values.subtitle, logoLight: values.logoLight || undefined, logoDark: values.logoDark || undefined },
      palette: { ...appearance.palette, accent: values.accent },
      locale: values.locale, timezone: values.timezone, defaultTheme: values.defaultTheme,
    });
    if (!parsed.success) {
      for (const issue of parsed.error.issues) {
        const field = (issue.path[1] ?? issue.path[0]) as keyof typeof values;
        if (field in values) form.setError(field, { message: issue.message });
      }
      setMessage("Confira os campos da aparência.");
      return;
    }
    const failure = await request("/admin/api/appearance", "PUT", parsed.data);
    setMessage(failure ? failure.error ?? "Falha ao salvar." : "Aparência registrada para publicação.");
    if (!failure) onDone();
  })}>
    {([["name", "Nome"], ["subtitle", "Subtítulo"], ["logoLight", "Logo claro"], ["logoDark", "Logo escuro"], ["timezone", "Fuso IANA"], ["accent", "Cor de destaque"]] as const).map(([field, label]) =>
      <TextInput key={field} label={label} {...form.register(field)} error={form.formState.errors[field]?.message} />)}
    <label>Idioma<select {...form.register("locale")}><option value="pt-BR">Português</option><option value="en">English</option></select></label>
    <label>Tema<select {...form.register("defaultTheme")}><option value="system">Sistema</option><option value="light">Claro</option><option value="dark">Escuro</option></select></label>
    <Button type="submit" disabled={form.formState.isSubmitting}>Salvar aparência</Button>
  </form><FormMessage message={message} /></section>;
}

const gitSchema = z.object({ kind: z.enum(["config", "incidents"]), contents: z.string().min(1).max(64_000) });
function GitPanel({ incidents, onDone }: { incidents: Incident[]; onDone: () => void }) {
  const form = useForm<z.infer<typeof gitSchema>>({ resolver: zodResolver(gitSchema), defaultValues: { kind: "config", contents: "" } });
  const [message, setMessage] = useState<string | null>(null);
  return <section className="component"><h2>Importar e exportar</h2>
    <a href="/admin/api/git/config">Baixar status.config.yaml</a>
    <ul>{incidents.map(incident => <li key={incident.id}><a href={"/admin/api/git/incidents/" + incident.id}>{incident.title} (.md)</a></li>)}</ul>
    <form noValidate onSubmit={form.handleSubmit(async ({ kind, contents }) => {
      const failure = await request("/admin/api/git/" + kind, "POST", { contents });
      if (failure) applyWorkerFieldErrors(form, failure);
      setMessage(failure ? failure.error ?? "Arquivo inválido." : "Importação processada.");
      if (!failure) { form.reset(); onDone(); }
    })}>
      <label>Formato<select {...form.register("kind")}><option value="config">Configuração YAML</option><option value="incidents">Incidente Markdown</option></select></label>
      <label>Conteúdo do arquivo<textarea rows={10} {...form.register("contents")} /><FieldError message={form.formState.errors.contents?.message} /></label>
      <Button type="submit" disabled={form.formState.isSubmitting}>Importar novos registros</Button>
    </form><FormMessage message={message} />
  </section>;
}

function AccountPanel() {
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [setup, setSetup] = useState<{ secret: string; enrollment: string } | null>(null);
  const schema = z.object({ code: z.string().regex(/^\d{6}$/, "Informe seis dígitos.") });
  const form = useForm({ resolver: zodResolver(schema), defaultValues: { code: "" } });
  return <section className="component"><h2>Minha conta</h2>
    <Button variant="outline" disabled={busy || setup != null} onClick={async () => {
      setBusy(true);
      try {
        const response = await fetch("/admin/api/totp/enrollment", { method: "POST", headers: { "X-Status-Csrf": csrf() } });
        if (response.ok) { setSetup(await response.json()); setMessage(null); }
        else setMessage("Não foi possível iniciar a configuração.");
      } catch { setMessage("Não foi possível iniciar a configuração."); }
      finally { setBusy(false); }
    }}>Configurar autenticação em duas etapas</Button>{" "}
    <Button variant="outline" disabled={busy} onClick={async () => {
      setBusy(true);
      const failure = await request("/admin/api/logout", "POST");
      if (!failure) window.location.replace(new URL("/admin/login", window.location.origin).href);
      else { setMessage(failure.error ?? "Não foi possível sair."); setBusy(false); }
    }}>Sair</Button>
    {setup ? <form noValidate onSubmit={form.handleSubmit(async ({ code }) => {
      const failure = await request("/admin/api/totp", "POST", { code, enrollment: setup.enrollment });
      if (failure) applyWorkerFieldErrors(form, failure);
      setMessage(failure ? failure.error ?? "Código inválido." : "Autenticação em duas etapas ativada.");
      if (!failure) { form.reset(); setSetup(null); }
    })}>
      <p>Cadastre esta chave no seu aplicativo autenticador. <code>{setup.secret}</code></p>
      <TextInput label="Código de seis dígitos" inputMode="numeric" autoComplete="one-time-code" {...form.register("code")} error={form.formState.errors.code?.message} />
      <Button type="submit" disabled={form.formState.isSubmitting}>Ativar</Button>
    </form> : null}
    <FormMessage message={message} />
  </section>;
}

const sections = ["Incidentes", "Post-mortems", "Monitores", "Manutenções", "Aparência", "Auditoria", "Importar e exportar", "Minha conta"] as const;

export function AdminConsole() {
  const [data, setData] = useState<Bootstrap | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [section, setSection] = useState<(typeof sections)[number]>("Incidentes");
  const load = async () => {
    try {
      const response = await fetch("/admin/api/bootstrap");
      if (response.status === 401) { window.location.replace(new URL("/admin/login", window.location.origin).href); return; }
      if (!response.ok) { setError("Não foi possível carregar os dados operacionais."); return; }
      setData(await response.json() as Bootstrap);
      setError(null);
    } catch { setError("Não foi possível carregar os dados operacionais."); }
  };
  useEffect(() => {
    const timer = window.setTimeout(() => { void load(); }, 0);
    return () => window.clearTimeout(timer);
  }, []);
  if (error) return <p role="alert">{error} <Button onClick={() => void load()}>Tentar novamente</Button></p>;
  if (!data) return <p role="status">Carregando administração…</p>;
  const reload = () => void load();
  return <div className="admin-studio" style={{ display: "flex", flexWrap: "wrap", gap: "1rem" }}>
    <nav aria-label="Admin Studio" style={{ flex: "1 1 12rem", display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(10rem,1fr))", gap: ".5rem", alignContent: "start" }}>{sections.map(item => <Button key={item} variant={section === item ? "primary" : "outline"} aria-pressed={section === item} onClick={() => setSection(item)}>{item}</Button>)}</nav>
    <section aria-label={section} style={{ flex: "5 1 34rem", minWidth: 0 }}>
      {data.publicationPending ? <p role="status">Há alterações aguardando publicação. <Button variant="outline" onClick={reload}>Verificar</Button></p> : null}
      {section === "Incidentes" ? <><IncidentCreateForm components={data.components} onDone={reload} /><section className="component"><h2>Incidentes</h2>
        {data.incidents.length ? <ul className="admin-list">{data.incidents.map(incident => <IncidentOperations key={incident.id} incident={incident} components={data.components} onDone={reload} />)}</ul> : <p>Nenhum incidente cadastrado.</p>}
      </section></> : null}
      {section === "Post-mortems" ? data.incidents.filter(incident => incident.state === "RESOLVED").map(incident => <PostmortemEditor key={incident.id} incident={incident} onDone={reload} />) : null}
      {section === "Monitores" ? <><ComponentCatalog components={data.components} onDone={reload} /><ComponentCreateForm onDone={reload} />
        {data.components.map(component => <MonitorForm key={component.slug} component={component} groups={data.groups} onDone={reload} />)}
        <GroupForm onDone={reload} />{data.groups.map(group => <GroupForm key={group.slug} group={group} onDone={reload} />)}
      </> : null}
      {section === "Manutenções" ? <><MaintenanceCreateForm onDone={reload} /><OverrideCreateForm components={data.components} onDone={reload} /><MaintenanceAndOverrideOperations maintenances={data.maintenances} overrides={data.overrides} onDone={reload} /></> : null}
      {section === "Aparência" ? <AppearanceForm appearance={data.appearance} onDone={reload} /> : null}
      {section === "Auditoria" ? <AuditLog key={data.audit[0]?.id ?? "empty"} initial={data.audit} /> : null}
      {section === "Importar e exportar" ? <GitPanel incidents={data.incidents} onDone={reload} /> : null}
      {section === "Minha conta" ? <AccountPanel /> : null}
    </section>
  </div>;
}
