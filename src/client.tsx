import { enhancePublicStatus } from "./public-enhancement";
import { enhancePublicPush } from "./public-push";

enhancePublicStatus(document);
enhancePublicPush(document);

const admin = document.querySelector("#status-admin");
if (admin) {
  void Promise.all([import("react-dom/client"), import("./admin-client")]).then(([{ createRoot }, { AdminConsole }]) => {
    createRoot(admin).render(<AdminConsole />);
  }).catch(() => {
    const message = admin.querySelector('[role="status"]');
    if (message) message.textContent = "Não foi possível carregar a administração. Recarregue a página para tentar novamente.";
  });
}

const authForm = document.querySelector<HTMLElement>("#status-admin-auth");
if (authForm?.dataset.form) {
  const props = JSON.parse(authForm.dataset.form) as import("./admin-auth-form").AuthFormProps;
  void Promise.all([import("react-dom/client"), import("./admin-auth-form")]).then(([{ hydrateRoot }, { AuthCredentialsForm }]) => {
    hydrateRoot(authForm, <AuthCredentialsForm {...props} />);
  }).catch(() => {
    // Browser submission remains available when enhancement fails to load.
  });
}
