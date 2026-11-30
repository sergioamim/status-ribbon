import type { Locale } from "./presentation";

const pt = {
  label: "Aplicativo do status",
  install: "Instalar aplicativo",
  installOther: "No menu do navegador, procure a opção de instalar ou adicionar esta página à tela inicial. Depois, abra pelo ícone.",
  installIOS: "No iPhone ou iPad, abra no Safari, toque em Compartilhar e depois em Adicionar à Tela de Início. Abra pelo ícone. Os avisos exigem iOS ou iPadOS 16.4 ou posterior.",
  installAndroid: "No Chrome, abra o menu ⋮ e escolha Instalar app ou Adicionar à tela inicial. Depois, abra pelo ícone.",
  noSupport: "Este navegador não oferece avisos neste modo. Para receber, abra o aplicativo instalado em um iPhone, iPad ou Android compatível.",
  unavailable: "Os avisos estão indisponíveis nesta página no momento.",
  checking: "Verificando os avisos neste aparelho…",
  inactive: "Receba avisos de indisponibilidade neste aparelho.",
  activate: "Ativar avisos",
  activating: "Ativando avisos…",
  active: "Avisos ativos neste aparelho.",
  denied: "A permissão está bloqueada. Permita notificações nos ajustes do aparelho ou nas configurações do navegador e volte ao aplicativo.",
  dismissed: "Permita as notificações para ativar os avisos neste aparelho.",
  noConnection: "Sem conexão para confirmar os avisos. Reconecte o aparelho e tente novamente.",
  retry: "Tentar novamente",
  failed: "Não foi possível confirmar a ativação. Tente novamente para verificar a inscrição neste aparelho.",
  deactivate: "Desativar avisos",
  deactivating: "Desativando avisos…",
  deactivated: "Avisos desativados neste aparelho.",
  pending: "Desativação pendente. Mantenha o aplicativo aberto ou volte a ele quando reconectar para confirmar o cancelamento.",
  reenable: "O serviço atualizou as chaves dos avisos. Ative novamente para voltar a receber neste aparelho.",
} as const;

const en: Record<keyof typeof pt, string> = {
  label: "Status app",
  install: "Install app",
  installOther: "Open your browser menu, then install or add this page to your home screen. Open it from the app icon.",
  installIOS: "On iPhone or iPad, open Safari, tap Share and choose Add to Home Screen. Open the app from its icon. Alerts require iOS or iPadOS 16.4 or later.",
  installAndroid: "In Chrome, open the ⋮ menu and choose Install app or Add to Home screen. Then open it from the app icon.",
  noSupport: "This browser does not support alerts in this mode. To receive them, open the installed app on a compatible iPhone, iPad, or Android device.",
  unavailable: "Alerts are currently unavailable for this page.",
  checking: "Checking alerts on this device…",
  inactive: "Receive outage alerts on this device.",
  activate: "Enable alerts",
  activating: "Enabling alerts…",
  active: "Alerts are enabled on this device.",
  denied: "Notification permission is blocked. Allow notifications in your device or browser settings, then return to the app.",
  dismissed: "Allow notifications to enable alerts on this device.",
  noConnection: "Unable to confirm alerts while offline. Reconnect and try again.",
  retry: "Try again",
  failed: "Could not confirm activation. Try again to check the subscription on this device.",
  deactivate: "Disable alerts",
  deactivating: "Disabling alerts…",
  deactivated: "Alerts are disabled on this device.",
  pending: "Cancellation is pending. Keep the app open or return after reconnecting to confirm it.",
  reenable: "The service updated its alert keys. Enable alerts again to continue receiving them on this device.",
};

export function pwaCopy(locale: Locale): Record<keyof typeof pt, string> {
  return locale === "en" ? en : pt;
}
