import { z } from "zod";

export const signalModes = ["SYNTHETIC", "ALERTMANAGER", "MANUAL", "COMPOSITE"] as const;
export const impactStates = ["DEGRADED", "PARTIAL_OUTAGE", "MAJOR_OUTAGE"] as const;
export const overrideStates = ["OPERATIONAL", ...impactStates] as const;
export const incidentStates = ["INVESTIGATING", "IDENTIFIED", "MONITORING", "RESOLVED"] as const;

export const componentSchema = z.object({
  slug: z.string().regex(/^[a-z0-9-]+$/, "Use letras minúsculas, números e hífens."),
  name: z.string().trim().min(2, "Informe o nome."),
  description: z.string().trim().min(8, "Descreva o componente."),
  order: z.coerce.number().int().positive("Informe a ordem."),
  signalMode: z.enum(signalModes),
});

export const componentUpdateSchema = componentSchema.omit({ slug: true, order: true }).extend({
  active: z.boolean(),
  visible: z.boolean(),
});

export const componentReorderSchema = z.object({
  order: z.coerce.number().int().positive("Informe a ordem."),
});

export const incidentSchema = z.object({
  title: z.string().trim().min(4, "Informe o título."),
  impact: z.enum(impactStates),
  startedAt: z.string().datetime("Informe o horário em ISO com fuso horário."),
  componentSlugs: z.string().trim().min(1, "Informe ao menos um componente."),
  message: z.string().trim().min(8, "Inclua uma primeira atualização."),
});

export const incidentUpdateSchema = incidentSchema.pick({ title: true, impact: true, componentSlugs: true });

export const incidentTransitionSchema = z.object({
  state: z.enum(incidentStates),
  occurredAt: z.string().datetime("Informe o horário em ISO com fuso horário."),
  message: z.string().trim().min(8, "Inclua uma atualização pública."),
});

export const maintenanceSchema = z.object({
  title: z.string().trim().min(4, "Informe o título."),
  description: z.string().trim().min(8, "Descreva o impacto."),
  startsAt: z.string().datetime("Informe o início em ISO com fuso horário."),
  endsAt: z.string().datetime("Informe o fim em ISO com fuso horário."),
  componentSlugs: z.string().trim().min(1, "Informe ao menos um componente."),
}).refine((value) => Date.parse(value.endsAt) > Date.parse(value.startsAt), {
  path: ["endsAt"],
  message: "O fim deve ser posterior ao início.",
});

export const overrideSchema = z.object({
  componentSlug: z.string().min(1, "Selecione um componente."),
  state: z.enum(overrideStates),
  reason: z.string().trim().min(8, "Justifique o override."),
  expiresAt: z.string().datetime("Informe a expiração em ISO com fuso horário."),
});

export const splitComponentSlugs = (value: string) => value.split(",").map((item) => item.trim()).filter(Boolean);
