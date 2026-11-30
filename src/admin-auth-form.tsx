import { zodResolver } from "@hookform/resolvers/zod";
import { useRef, useState, type FormEvent } from "react";
import { useForm } from "react-hook-form";
import { z } from "zod";
import { loginCredentials, setupCredentials } from "./admin-credentials";

export type AuthFormProps = {
  setup: boolean;
  tokenRequired: boolean;
  fieldErrors?: Record<string, string>;
};

const credentialsForm = z.discriminatedUnion("mode", [
  setupCredentials.extend({ mode: z.literal("setup") }),
  loginCredentials.extend({ mode: z.literal("login") }),
]);
type CredentialField = Exclude<keyof z.input<typeof setupCredentials> | keyof z.input<typeof loginCredentials>, "mode">;

export function AuthCredentialsForm({ setup, tokenRequired, fieldErrors = {} }: AuthFormProps) {
  const { register, getFieldState, handleSubmit, formState } = useForm({
    resolver: zodResolver(credentialsForm),
    defaultValues: { mode: setup ? "setup" : "login" },
  });
  const submissionStarted = useRef(false);
  const [posting, setPosting] = useState(false);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submissionStarted.current) return;
    const form = event.currentTarget;
    submissionStarted.current = true;
    void handleSubmit(() => {
      setPosting(true);
      HTMLFormElement.prototype.submit.call(form);
    }, () => {
      submissionStarted.current = false;
    })(event);
  }

  function field(name: CredentialField, label: string, type: string, autoComplete: string, required = true, minLength?: number) {
    const { error, isDirty } = getFieldState(name, formState);
    const message = error?.message ?? (isDirty ? undefined : fieldErrors[name]);
    return <>
      <label htmlFor={name}>{label}</label>
      <input id={name} {...register(name)} type={type} autoComplete={autoComplete} required={required} minLength={minLength}
        aria-invalid={Boolean(message)} aria-describedby={message ? name + "-error" : undefined} />
      {message && <p id={name + "-error"} className="error" role="alert">{message}</p>}
    </>;
  }

  return <form method="POST" action={setup ? "/admin/setup" : "/admin/login"} onSubmit={submit}>
    {setup
      ? <>{field("username", "Usuário", "text", "username")}{field("email", "E-mail", "email", "email")}</>
      : field("identity", "Usuário ou e-mail", "text", "username")}
    {field("password", "Senha", "password", setup ? "new-password" : "current-password", true, setup ? 12 : undefined)}
    {setup && tokenRequired && field("bootstrapToken", "Token de bootstrap", "password", "off")}
    {!setup && field("totp", "Código de autenticação, se habilitado", "text", "one-time-code", false)}
    <button type="submit" disabled={formState.isSubmitting || posting}>
      {posting ? "Enviando…" : setup ? "Criar administrador" : "Entrar"}
    </button>
  </form>;
}
