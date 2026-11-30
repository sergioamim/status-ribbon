// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from "vitest";
import { createElement } from "react";
import { axe } from "vitest-axe";
import type { PublicStatusSnapshot } from "../src/contracts";
import { statusCss } from "../src/core/status-style";
import { PublicPage, renderPage } from "../src/view";

const snapshot: PublicStatusSnapshot = {
  version: "v-a11y",
  generatedAt: "2026-07-21T12:00:00.000Z",
  freshness: "fresh",
  globalState: "OPERATIONAL",
  components: [{
    id: "api", slug: "api", name: "API", description: "Serviços públicos da plataforma.", order: 1,
    signalMode: "SYNTHETIC", automaticState: "OPERATIONAL", effectiveState: "OPERATIONAL", active: true, visible: true,
  }],
  rollups: [],
  activeIncidents: [],
  maintenances: [],
  history: [],
};

function contrastRatio(foreground: string, background: string): number {
  const luminance = (hex: string) => {
    const channels = [1, 3, 5].map((offset) => Number.parseInt(hex.slice(offset, offset + 2), 16) / 255);
    const linear = channels.map((value) => value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4);
    return 0.2126 * linear[0] + 0.7152 * linear[1] + 0.0722 * linear[2];
  };
  const [lighter, darker] = [luminance(foreground), luminance(background)].sort((left, right) => right - left);
  return (lighter + 0.05) / (darker + 0.05);
}

afterEach(() => {
  document.body.innerHTML = "";
});

describe("public Status accessibility", () => {
  it("has no Axe violations in the server-rendered public page", async () => {
    const html = renderPage(createElement(PublicPage, { snapshot, noindex: true }));
    const body = html.match(/<body\b[^>]*>([\s\S]*)<\/body>/)?.[1];
    if (!body) throw new Error("SSR público não retornou body HTML.");
    document.body.innerHTML = body.replace(/<script\b[^>]*>[\s\S]*?<\/script>/g, "");
    const result = await axe(document.body);
    expect(result.violations).toEqual([]);
  });

  it("keeps body, navigation and all semantic badge text at WCAG AA contrast in both themes", () => {
    const themes = [...statusCss.matchAll(/\bcolor-scheme:(light|dark);([^}]+)/g)].slice(0, 2);
    expect(themes.map(([, theme]) => theme)).toEqual(["light", "dark"]);
    for (const [, , source] of themes) {
      const theme = Object.fromEntries([...source.matchAll(/--([a-z-]+):(#[\da-f]{6})/g)].map(([, name, color]) => [name, color]));
      const pairs = [["fg", "card"], ["muted", "card"], ["link", "card"], ["fg", "bg"], ["muted", "bg"], ["muted", "neutral-bg"], ["good-text", "good-bg"], ["warn-text", "warn-bg"], ["bad-text", "bad-bg"], ["info-text", "info-bg"]];
      for (const [text, background] of pairs) expect(contrastRatio(theme[text], theme[background]), `${text} on ${background}`).toBeGreaterThanOrEqual(4.5);
    }
  });
});
