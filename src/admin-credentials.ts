import { z } from "zod";

export const setupCredentials = z.object({
  username: z.string().trim().toLowerCase().regex(/^[a-z0-9_.-]{3,64}$/, "Informe um usuário de 3 a 64 caracteres."),
  email: z.email("Informe um e-mail válido.").max(254).trim().toLowerCase(),
  password: z.string().min(12, "Use pelo menos 12 caracteres.").max(256),
  bootstrapToken: z.string().max(512).optional(),
});
export const loginCredentials = z.object({
  identity: z.string().trim().toLowerCase().min(1).max(254),
  password: z.string().min(1).max(256),
  totp: z.union([z.string().regex(/^\d{6}$/, "Informe os seis dígitos do código."), z.literal("")]).optional(),
});
