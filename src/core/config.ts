import { parseDocument, stringify } from "yaml";
import { z } from "zod";
import { PROBE_TIMEOUT_MIN_MS, PROBE_TIMEOUT_MAX_MS } from "../probes";
import type { StorageAdapter, StorageStatement } from "./adapters";

const slug = z.string().max(80).regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/);
const hexColor = z.string().regex(/^#[0-9a-f]{6}$/i);

function canonicalHttpsUrl(value: string): string | null {
  try {
    const url = new URL(value);
    return url.protocol === "https:" && url.hostname && !url.username && !url.password && !url.hash ? url.href : null;
  } catch {
    return null;
  }
}

const httpsUrl = (value: string) => canonicalHttpsUrl(value) !== null;

const logo = z.string().max(2_048).refine((value) =>
  /^\/(?:[\w-]+\/)*[\w.-]+\.(?:avif|gif|ico|jpe?g|png|svg|webp)$/i.test(value) || httpsUrl(value),
"Use an HTTPS URL or a site-relative image path");
const timezone = z.string().max(128).refine((name) => {
  try {
    new Intl.DateTimeFormat("en", { timeZone: name });
    return true;
  } catch {
    return false;
  }
}, "Use a valid IANA time zone");

const probe = z.strictObject({
  url: z.string().max(2_048).refine(httpsUrl, "Use an HTTPS URL without credentials or fragment"),
  expectedContent: z.string().max(512).optional(),
  timeoutMs: z.number().int().min(PROBE_TIMEOUT_MIN_MS).max(PROBE_TIMEOUT_MAX_MS).default(5_000),
  degradedThresholdMs: z.number().int().min(1).max(PROBE_TIMEOUT_MAX_MS).optional(),
});
const group = z.strictObject({
  slug,
  name: z.string().trim().min(1).max(100),
  description: z.string().trim().max(280).default(""),
  visible: z.boolean().default(true),
});
const component = z.strictObject({
  slug,
  name: z.string().trim().min(1).max(100),
  description: z.string().trim().max(280).default(""),
  group: slug.optional(),
  signalMode: z.enum(["SYNTHETIC", "ALERTMANAGER", "MANUAL", "COMPOSITE"]).default("MANUAL"),
  active: z.boolean().default(true),
  visible: z.boolean().default(true),
  failureThreshold: z.number().int().min(1).max(20).default(2),
  recoveryThreshold: z.number().int().min(1).max(20).default(2),
  cooldownSeconds: z.number().int().min(0).max(86_400).default(300),
  probe: probe.optional(),
});

export const statusPaletteSchema = z.strictObject({
  operational: hexColor.default("#16804A"),
  degraded: hexColor.default("#B35808"),
  outage: hexColor.default("#BA283B"),
  maintenance: hexColor.default("#2268AD"),
  unknown: hexColor.default("#63748A"),
  accent: hexColor.default("#2761B4"),
});
export const statusBrandSchema = z.strictObject({
  name: z.string().trim().min(1).max(120).default("StatusRibbon"),
  subtitle: z.string().trim().max(240).default(""),
  logoLight: logo.optional(),
  logoDark: logo.optional(),
});
export const statusAppearanceSchema = z.strictObject({
  brand: statusBrandSchema.prefault({}),
  palette: statusPaletteSchema.prefault({}),
  locale: z.enum(["pt-BR", "en"]).default("en"),
  timezone: timezone.default("UTC"),
  defaultTheme: z.enum(["system", "light", "dark"]).default("system"),
});
export const statusConfigSchema = statusAppearanceSchema.extend({
  groups: z.array(group).max(75).default([]),
  components: z.array(component).max(200).default([]),
  probeAllowlist: z.array(z.string().max(2_048).refine(httpsUrl)).max(200).default([]),
}).superRefine((config, ctx) => {
  const groups = new Set<string>();
  const components = new Set<string>();
  const allowed = new Set(config.probeAllowlist.map(canonicalHttpsUrl).filter((value) => value !== null));
  config.groups.forEach((item, index) => {
    if (groups.has(item.slug)) ctx.addIssue({ code: "custom", path: ["groups", index, "slug"], message: "Duplicate group slug" });
    groups.add(item.slug);
  });
  config.components.forEach((item, index) => {
    if (components.has(item.slug)) ctx.addIssue({ code: "custom", path: ["components", index, "slug"], message: "Duplicate component slug" });
    components.add(item.slug);
    if (item.group && !groups.has(item.group)) {
      ctx.addIssue({ code: "custom", path: ["components", index, "group"], message: "Component group does not exist" });
    }
    if (item.signalMode === "SYNTHETIC" && !item.probe) {
      ctx.addIssue({ code: "custom", path: ["components", index, "probe"], message: "Synthetic components require a probe" });
    }
    const probeUrl = item.probe && canonicalHttpsUrl(item.probe.url);
    if (probeUrl && !allowed.has(probeUrl)) {
      ctx.addIssue({ code: "custom", path: ["components", index, "probe", "url"], message: "Probe URL is missing from probeAllowlist" });
    }
    if (item.probe?.degradedThresholdMs !== undefined && item.probe.degradedThresholdMs >= item.probe.timeoutMs) {
      ctx.addIssue({ code: "custom", path: ["components", index, "probe", "degradedThresholdMs"], message: "Latency threshold must be below the timeout" });
    }
  });
});

export type StatusBrand = z.infer<typeof statusBrandSchema>;
export type StatusPalette = z.infer<typeof statusPaletteSchema>;
export type StatusAppearance = z.infer<typeof statusAppearanceSchema>;
export type StatusConfig = z.infer<typeof statusConfigSchema>;
export const DEFAULT_STATUS_CONFIG: Readonly<StatusConfig> = statusConfigSchema.parse({});

export const MAX_STATUS_CONFIG_BYTES = 256 * 1024;

export function parseStatusConfig(contents?: string): StatusConfig {
  if (contents === undefined) return statusConfigSchema.parse({});
  if (new TextEncoder().encode(contents).byteLength > MAX_STATUS_CONFIG_BYTES) throw new Error("Status configuration exceeds its size limit");
  const document = parseDocument(contents, { uniqueKeys: true });
  if (document.errors.length || document.warnings.length) throw new Error("Invalid status YAML");
  return statusConfigSchema.parse(document.toJS({ maxAliasCount: 0 }) ?? {});
}

export function serializeStatusConfig(config: StatusConfig): string {
  return stringify(statusConfigSchema.parse(config));
}

type SiteSettingsRow = {
  brand_name: string;
  subtitle: string;
  logo_light: string | null;
  logo_dark: string | null;
  accent_preset: string | null;
  palette_json: string | null;
  locale: StatusAppearance["locale"];
  timezone: string;
  default_theme: StatusAppearance["defaultTheme"];
};

export async function readSiteSettings(db: StorageAdapter, base = DEFAULT_STATUS_CONFIG): Promise<StatusConfig> {
  const settings = await db.prepare(`SELECT brand_name, subtitle, logo_light, logo_dark, accent_preset, palette_json, locale, timezone, default_theme
    FROM status_site_settings WHERE id = 1`).first<SiteSettingsRow>();
  if (!settings) return base;

  return statusConfigSchema.parse({
    ...base,
    brand: {
      name: settings.brand_name,
      subtitle: settings.subtitle,
      logoLight: settings.logo_light ?? undefined,
      logoDark: settings.logo_dark ?? undefined,
    },
    palette: {
      ...base.palette,
      ...(settings.palette_json ? JSON.parse(settings.palette_json) : {}),
      ...(settings.accent_preset ? { accent: settings.accent_preset } : {}),
    },
    locale: settings.locale,
    timezone: settings.timezone,
    defaultTheme: settings.default_theme,
  });
}

export function siteSettingsStatement(
  db: StorageAdapter,
  appearance: StatusAppearance,
  at: string,
  replace = false,
): StorageStatement {
  const parsed = statusAppearanceSchema.parse(appearance);
  return db.prepare(`INSERT INTO status_site_settings (
    id, brand_name, subtitle, logo_light, logo_dark, accent_preset, palette_json, locale, timezone, default_theme, updated_at
  ) VALUES (1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  ON CONFLICT(id) ${replace ? `DO UPDATE SET
    brand_name = excluded.brand_name, subtitle = excluded.subtitle, logo_light = excluded.logo_light,
    logo_dark = excluded.logo_dark, accent_preset = excluded.accent_preset, palette_json = excluded.palette_json,
    locale = excluded.locale, timezone = excluded.timezone, default_theme = excluded.default_theme, updated_at = excluded.updated_at` : "DO NOTHING"}`).bind(
    parsed.brand.name, parsed.brand.subtitle, parsed.brand.logoLight ?? null, parsed.brand.logoDark ?? null,
    parsed.palette.accent, JSON.stringify(parsed.palette), parsed.locale, parsed.timezone, parsed.defaultTheme, at,
  );
}

export async function seedStatusConfig(
  db: StorageAdapter,
  config: StatusConfig,
  now = new Date(),
  audit?: StorageStatement,
): Promise<void> {
  const at = now.toISOString();
  const { brand, palette, locale, timezone, defaultTheme, groups, components } = config;
  const settings = siteSettingsStatement(db, { brand, palette, locale, timezone, defaultTheme }, at);
  const groupStatements = groups.map((item) => db.prepare(`INSERT INTO status_component_groups (
    id, slug, name, description, display_order, visible, created_at, updated_at
  ) VALUES (?, ?, ?, ?, (SELECT COALESCE(MAX(display_order), 0) + 1 FROM status_component_groups), ?, ?, ?)
  ON CONFLICT(slug) DO NOTHING`).bind(crypto.randomUUID(), item.slug, item.name, item.description, Number(item.visible), at, at));
  const componentStatements = components.map((item) => db.prepare(`INSERT INTO status_components (
    id, slug, name, description, display_order, signal_mode, group_id, probe_url, expected_content, timeout_ms, degraded_threshold_ms,
    cooldown_seconds, failure_threshold, recovery_threshold, automatic_state, active, visible, activated_at, signal_v2_since, created_at, updated_at
  ) VALUES (?, ?, ?, ?, (SELECT COALESCE(MAX(display_order), 0) + 1 FROM status_components), ?,
    (SELECT id FROM status_component_groups WHERE slug = ?), ?, ?, ?, ?, ?, ?, ?, 'OPERATIONAL', ?, ?, ?, ?, ?, ?)
  ON CONFLICT(slug) DO NOTHING`).bind(
    crypto.randomUUID(), item.slug, item.name, item.description, item.signalMode, item.group ?? null,
    item.probe?.url ?? null, item.probe?.expectedContent ?? null, item.probe?.timeoutMs ?? 5_000,
    item.probe?.degradedThresholdMs ?? null, item.cooldownSeconds, item.failureThreshold, item.recoveryThreshold,
    Number(item.active), Number(item.visible), item.active ? at : null, at, at, at,
  ));
  await db.batch([settings, ...groupStatements, ...componentStatements, ...(audit ? [audit] : [])]);
}
