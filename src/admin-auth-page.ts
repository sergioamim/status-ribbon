import { createElement as h } from "react";
import { renderToString } from "react-dom/server";
import { AuthCredentialsForm, type AuthFormProps } from "./admin-auth-form";

type AuthPageOptions = AuthFormProps & { message?: string };

const styles = "body{font:1rem system-ui;color:#e6edf3;background:#111827;margin:0;padding:1rem}" +
  "main{max-width:28rem;margin:3rem auto;background:#1f2937;padding:1.5rem;border-radius:.65rem}" +
  "label,input,button{display:block;margin:.4rem 0}" +
  "input{box-sizing:border-box;width:100%;border:1px solid #9ca3af;background:#111827;color:#fff;padding:.65rem;border-radius:.35rem;font:inherit}" +
  "button{padding:.65rem 1rem;background:#b7ee65;color:#18240b;border:0;border-radius:.35rem;font:inherit;font-weight:700;cursor:pointer}button:disabled{opacity:.7;cursor:wait}" +
  "a{color:#c5f88c}.error{color:#ffb9b9}";

export function renderAuthPage({ message, ...form }: AuthPageOptions) {
  const title = form.setup ? "Criar primeiro administrador" : "Entrar no Status";
  return "<!doctype html>" + renderToString(h("html", { lang: "pt-BR" },
    h("head", null, h("meta", { charSet: "utf-8" }), h("meta", { name: "viewport", content: "width=device-width, initial-scale=1" }),
      h("meta", { name: "robots", content: "noindex, nofollow" }), h("title", null, title), h("style", null, styles)),
    h("body", null,
      h("main", null, h("a", { href: "/" }, "Página de status"), h("h1", null, title),
        message ? h("p", { role: "alert", className: "error" }, message) : null,
        h("div", { id: "status-admin-auth", "data-form": JSON.stringify(form) }, h(AuthCredentialsForm, form))),
      h("script", { type: "module", src: "/status-client.js" }))));
}
