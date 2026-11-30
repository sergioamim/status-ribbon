// @vitest-environment happy-dom
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { createElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ComponentCreateForm } from "../src/admin-client";

describe("administração de Status: envio de formulário", () => {
  const originalFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it("blocks repeated submission and communicates the saving state until the Worker responds", async () => {
    let resolveRequest: ((response: Response) => void) | undefined;
    globalThis.fetch = vi.fn(() => new Promise<Response>((resolve) => {
      resolveRequest = resolve;
    })) as typeof fetch;
    const onDone = vi.fn();

    render(createElement(ComponentCreateForm, { onDone }));
    fireEvent.change(screen.getByLabelText("Nome"), { target: { value: "Integrações externas" } });
    fireEvent.change(screen.getByLabelText("Slug"), { target: { value: "integracoes-externas" } });
    fireEvent.change(screen.getByLabelText("Descrição"), { target: { value: "Integrações conectadas à plataforma." } });
    fireEvent.change(screen.getByLabelText("Ordem"), { target: { value: "9" } });
    fireEvent.submit(screen.getByRole("button", { name: "Salvar componente" }).closest("form")!);

    await waitFor(() => expect((screen.getByRole("button", { name: "Salvando…" }) as HTMLButtonElement).disabled).toBe(true));
    expect(globalThis.fetch).toHaveBeenCalledTimes(1);

    resolveRequest?.(new Response(JSON.stringify({ ok: true }), { status: 201 }));

    await waitFor(() => expect(screen.getByText("Componente salvo e auditado.")).toBeTruthy());
    expect(onDone).toHaveBeenCalledTimes(1);
    expect((screen.getByRole("button", { name: "Salvar componente" }) as HTMLButtonElement).disabled).toBe(false);
  });
});
