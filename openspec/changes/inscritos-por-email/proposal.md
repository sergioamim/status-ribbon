## Why

Feeds e webhooks (changes `feeds-e-ciclo-de-incidentes` e `webhooks-de-saida`) cobrem leitores e sistemas, mas o público geral de uma página de status espera avisos por e-mail. Esta change adiciona inscritos por e-mail com double opt-in, descadastro de um clique e LGPD, sobre a outbox da change `webhooks-de-saida`. Exige provedor de e-mail externo (Resend/Postmark, normalmente com plano gratuito), segredos e cuidados de abuso e privacidade, por isso fica por último. Nasceu da divisão da change `notificacoes-e-comunicacao-de-incidentes` (aprovada pelo Codex na rodada 7).

## What Changes

- **Transporte de e-mail plugável**: porta `EmailTransport`; adapter HTTP (Resend como exemplo principal, Postmark como alternativa, genérico) que roda no Worker e no Node. SMTP fica como trabalho futuro. Classificação das falhas (`recipient_rejected`/`config_error`/`transient`) e **pausa da drenagem por `config_error`**. Sem transporte, remetente e chave de assinatura válidos (`emailEnabled` falso), ficam desativados exatamente: o formulário de inscrição, `GET/POST /subscribe`, o fan-out de e-mail e o envio de e-mails e mensagens de inscrição (as pendentes ficam em `pending` sem consumir tentativa, com expiração). Links por token de registros existentes e a aba "Inscritos" (remover, instruções) continuam disponíveis.
- **Inscritos por e-mail**: formulário público, double opt-in com link que expira, escolha de componentes, descadastro de um clique (`List-Unsubscribe` + `List-Unsubscribe-Post`), página de preferências por token, admin com lista/busca/remoção/limite, anti-abuso (rate limit por IP e e-mail, honeypot, Cloudflare Turnstile opcional). Descadastro **apaga** o registro (LGPD).
- **Tokens assinados** por HMAC com `K_links` derivada (HKDF) de `STATUS_SECRETS_KEY`, versão de link revogável, sem token em repouso; links resolvidos a cada tentativa de envio.
- **Canal de e-mail na outbox**: fan-out de e-mail na mesma tabela de entregas, barreira de entrega do inscrito e fila transacional de mensagens de inscrição (confirmação e reenvio de link de gerência).

Fora de escopo: SMTP (trabalho futuro), SMS, chamadas de voz, múltiplos idiomas por inscrito, métricas de abertura/clique, lista de supressão após descadastro.

## Capabilities

### New Capabilities
- `email-transport`: porta `EmailTransport`, adapter HTTP, configuração, gating do recurso, classificação de falhas, pausa por erro de configuração, idempotência por provedor.
- `email-subscribers`: inscrição, confirmação, preferências, descadastro, admin, anti-abuso, LGPD, fan-out e conteúdo dos e-mails, links por tentativa.

### Modified Capabilities
Nenhuma (o repositório ainda não tem specs em `openspec/specs/`). **Depende de `webhooks-de-saida`** (outbox, flag `notifySubscribers`, tabela de entregas, drenador, `STATUS_SECRETS_KEY`) e, por transitividade, de `feeds-e-ciclo-de-incidentes`.

## Impact

- **Banco**: **uma** migration aditiva `0012_status_email_subscribers.sql` (depois de `0010` e `0011`; conferir numeração ao abrir o PR): `status_email_subscribers` (com `link_version`), `status_email_subscriber_components`, `status_subscriber_messages` (colunas de fila, sem `link_version`), `status_subscribe_attempts`, `status_email_pause` (`CHECK(id = 1)`) e um trigger que apaga as entregas (`status_notification_deliveries.subscriber_id`) quando o inscrito é removido. Nenhuma destrutiva.
- **Código**: `src/core/adapters.ts` (porta `EmailTransport`), `src/adapters/http-email.ts`, `src/subscriber-links.ts`, `src/subscribers.ts`, `src/subscribe-guard.ts`, `src/notifications.ts` (canal de e-mail), `src/worker.tsx` (rotas `/subscribe*`), `src/view.tsx` e `src/public-*.tsx` (bloco de inscrição), `src/admin-*.ts(x)` (aba "Inscritos"), `src/adapters/node-vps/server.ts` (integração do adapter de e-mail).
- **Contratos públicos**: rotas novas `/subscribe*`; a **API v1 não muda**.
- **Dependências**: nenhuma biblioteca nova (SMTP fora do escopo).
- **Config/ops**: `STATUS_EMAIL_PROVIDER`, `STATUS_EMAIL_API_KEY`, `STATUS_EMAIL_FROM`, `STATUS_EMAIL_REPLY_TO`, `STATUS_EMAIL_PAUSE_MINUTES`, `STATUS_TURNSTILE_*`, `STATUS_MAX_SUBSCRIBERS`, `STATUS_SUBSCRIBE_CONFIRM_TTL_HOURS`; `STATUS_SECRETS_KEY` (64 hex, introduzida em `webhooks-de-saida`, sem fallback para `STATUS_TOTP_ENCRYPTION_KEY`) passa a derivar a chave dos links por HKDF com `info` própria; `STATUS_SUBSCRIBE_DEDUPE_MINUTES` (padrão 10). O checkbox de notificação é renomeado para "Notificar inscritos (e-mail e webhooks)".
- **Riscos**: dado pessoal (e-mail) em repouso e LGPD; abuso do formulário público como relay de spam; envio em massa por engano (mitigado pela outbox: seed nunca emite eventos); rotação de `STATUS_SECRETS_KEY` invalida links de e-mails já enviados; cota baixa do provedor; classificação errada de falha apagando inscritos (mitigada por `config_error` conservador).
