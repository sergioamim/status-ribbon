import { describe, expect, it } from "vitest";
import { componentSchema, componentUpdateSchema, incidentSchema, incidentTransitionSchema, maintenanceSchema, overrideSchema } from "../src/admin-forms";

describe("administração de Status: validação local", () => {
  it("aceita um componente público com identificador estável", () => {
    expect(componentSchema.safeParse({
      slug: "integracoes-externas",
      name: "Integrações externas",
      description: "Integrações conectadas à plataforma.",
      order: "9",
      signalMode: "MANUAL",
    }).success).toBe(true);
  });

  it("rejeita slug e janela de manutenção inválidos antes do submit", () => {
    expect(componentSchema.safeParse({ slug: "Slug inválido", name: "API", description: "Descrição válida.", order: 1, signalMode: "MANUAL" }).success).toBe(false);
    expect(maintenanceSchema.safeParse({
      title: "Atualização planejada",
      description: "Atualização sem efeito irreversível.",
      startsAt: "2026-07-21T14:00:00.000Z",
      endsAt: "2026-07-21T13:00:00.000Z",
      componentSlugs: "api",
    }).success).toBe(false);
  });

  it("exige narrativa e expiração ISO com fuso para incidentes e overrides", () => {
    expect(incidentSchema.safeParse({
      title: "Falha na API",
      impact: "MAJOR_OUTAGE",
      startedAt: "2026-07-21T12:00:00.000Z",
      componentSlugs: "api",
      message: "Estamos investigando a falha de disponibilidade.",
    }).success).toBe(true);
    expect(overrideSchema.safeParse({ componentSlug: "api", state: "DEGRADED", reason: "Aguardando confirmação da operação.", expiresAt: "2026-07-21T14:00" }).success).toBe(false);
  });

  it("valida atualização de componente e transição append-only antes de enviar a mutação", () => {
    expect(componentUpdateSchema.safeParse({ name: "API", description: "Serviços de dados públicos.", signalMode: "SYNTHETIC", active: true, visible: false }).success).toBe(true);
    expect(incidentTransitionSchema.safeParse({ state: "MONITORING", occurredAt: "2026-07-21T12:30:00.000Z", message: "A correção foi aplicada e seguimos monitorando." }).success).toBe(true);
    expect(incidentTransitionSchema.safeParse({ state: "RESOLVED", occurredAt: "2026-07-21T12:30", message: "curta" }).success).toBe(false);
  });
});
