// @vitest-environment happy-dom

import { createElement } from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AuthCredentialsForm } from "../src/admin-auth-form";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("native Status credentials form", () => {
  it("validates the setup username and submits the corrected form natively", async () => {
    const submit = vi.spyOn(HTMLFormElement.prototype, "submit").mockImplementation(() => {});
    render(createElement(AuthCredentialsForm, { setup: true, tokenRequired: true }));
    fireEvent.change(screen.getByLabelText("Usuário"), { target: { value: "a" } });
    fireEvent.change(screen.getByLabelText("E-mail"), { target: { value: "operator@example.test" } });
    fireEvent.change(screen.getByLabelText("Senha"), { target: { value: "local-test-password" } });
    fireEvent.change(screen.getByLabelText("Token de bootstrap"), { target: { value: "local-test-token" } });

    const button = screen.getByRole("button", { name: "Criar administrador" });
    fireEvent.submit(button.closest("form")!);
    expect((await screen.findByRole("alert")).textContent).toBe("Informe um usuário de 3 a 64 caracteres.");
    expect(submit).not.toHaveBeenCalled();

    fireEvent.change(screen.getByLabelText("Usuário"), { target: { value: "operator" } });
    fireEvent.submit(button.closest("form")!);
    await waitFor(() => expect(submit).toHaveBeenCalledTimes(1));
    expect((screen.getByRole("button", { name: "Enviando…" }) as HTMLButtonElement).disabled).toBe(true);
  });
});
