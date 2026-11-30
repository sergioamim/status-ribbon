import { describe, expect, it } from "vitest";
import { parseStatusConfig, serializeStatusConfig } from "../src/core/config";

describe("declarative Status configuration", () => {
  it("roundtrips distinct brands, groups and authorized probes", () => {
    const pt = parseStatusConfig(`brand:
  name: Estúdio
  subtitle: Disponibilidade dos serviços
  logoLight: /brand/studio-light.svg
  logoDark: https://assets.example.test/studio-dark.png
locale: pt-BR
timezone: America/Sao_Paulo
palette:
  accent: "#7353C8"
groups:
  - slug: plataforma
    name: Plataforma
probeAllowlist: [https://status.example.test/health]
components:
  - slug: entrada
    name: Entrada
    group: plataforma
    signalMode: SYNTHETIC
    probe:
      url: https://status.example.test/health
      degradedThresholdMs: 1200
`);
    const en = parseStatusConfig("brand: { name: Red Maple }\nlocale: en\ntimezone: Europe/London\ndefaultTheme: dark\n");
    expect(parseStatusConfig(serializeStatusConfig(pt))).toEqual(pt);
    expect(parseStatusConfig(serializeStatusConfig(en))).toEqual(en);
    expect(pt.brand.name).toBe("Estúdio");
    expect(pt.brand.logoDark).toBe("https://assets.example.test/studio-dark.png");
    expect(pt.components[0].probe?.degradedThresholdMs).toBe(1200);
    expect(en.brand.name).toBe("Red Maple");
    expect(en.defaultTheme).toBe("dark");
  });

  it.each([
    "locale: fr",
    "timezone: Unknown/City",
    "brand: { logoLight: javascript:alert(1) }",
    "brand: { logoLight: //unknown/path.svg }",
    "brand: { logoLight: '/../private.svg' }",
    "brand: { name: Test }\nsecrets: { password: xyz }",
    "brand: { name: Test }\nbrand: { name: Other }",
    "brand: { name: &name Test, subtitle: *name }",
    "components: [{ slug: core, name: Core, group: missing }]",
    "components: [{ slug: core, name: Core, signalMode: SYNTHETIC }]",
    "components: [{ slug: core, name: Core, probe: { url: https://site.example.test/health } }]",
  ])("rejects invalid or unsafe input %s", (contents) => {
    expect(() => parseStatusConfig(contents)).toThrow();
  });
  it.each([499, 500, 10_000, 10_001])("accepts only executable probe timeouts (%d ms)", (timeoutMs) => {
    const config = `probeAllowlist: [https://status.example.test/health]
components: [{ slug: core, name: Core, probe: { url: https://status.example.test/health, timeoutMs: ${timeoutMs} } }]`;
    if (timeoutMs >= 500 && timeoutMs <= 10_000) {
      expect(parseStatusConfig(config).components[0].probe?.timeoutMs).toBe(timeoutMs);
    } else {
      expect(() => parseStatusConfig(config)).toThrow();
    }
  });
});
