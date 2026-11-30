import { readdirSync, readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { Button, ConfirmDialog } from "../src/core/primitives";

describe("portable Status visual contract", () => {
  it("uses native button and dialog elements with an accessible confirmation name", () => {
    expect(renderToStaticMarkup(createElement(Button, { variant: "outline" }, "Voltar"))).toBe('<button type="button" data-variant="outline">Voltar</button>');
    const html = renderToStaticMarkup(createElement(ConfirmDialog, { title: "Publicar incidente?", description: "O aviso será público.", confirmLabel: "Publicar", cancelLabel: "Voltar", open: false, onCancel() {}, onConfirm() {} }));
    expect(html).toContain('<dialog class="confirm-dialog" role="alertdialog" aria-labelledby=');
    expect(html).toContain("Publicar incidente?");
    expect(html).toContain("O aviso será público.");
    expect(html).toContain('data-variant="destructive">Publicar');
  });

  it("keeps standalone UI modules free of private design-system imports and browser confirmation prompts", () => {
    const root = new URL("../src/", import.meta.url);
    const files = readdirSync(root, { recursive: true, encoding: "utf8" }).filter((file) => file.endsWith(".tsx"));
    expect(files).toContain("view.tsx");
    for (const file of files) {
      const source = readFileSync(new URL(file, root), "utf8");
      expect(source).not.toContain("@internal/ui");
      expect(source).not.toMatch(/\b(?:window|globalThis)\.(?:alert|confirm|prompt)\s*\(/);
    }
  });
});
