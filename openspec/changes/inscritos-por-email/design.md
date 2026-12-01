## Context

Esta change contém o transporte de e-mail e os inscritos, extraídos da change original `notificacoes-e-comunicacao-de-incidentes` (aprovada pelo Codex na rodada 7). O texto das decisões é o aprovado, ajustado apenas ao novo escopo. **Depende de `webhooks-de-saida`**, que entrega a outbox (eventos, fan-out, conteúdo compartilhado, lease, backoff, gatilhos), a flag `notifySubscribers`, a tabela `status_notification_deliveries` (com `subscriber_id` reservado) e `STATUS_SECRETS_KEY`; e, por transitividade, de `feeds-e-ciclo-de-incidentes`. Os arquivos `revisao-codex-r*.md` com o histórico completo das revisões estão na pasta da change `webhooks-de-saida`.

Estado verificado no código (commit base `main`) relevante aqui: rate limit `underRateLimit` (`src/security.ts`; falha aberta); `STATUS_TOTP_ENCRYPTION_KEY` cifra o segredo TOTP (`src/admin-auth.ts`); público en/pt-BR conforme `brand.locale`; admin em pt-BR; migrador Node exige histórico prefixo ordenado.

## Goals / Non-Goals

**Goals**
- Avisar inscritos por e-mail com confirmação, descadastro de um clique e eliminação real dos dados (LGPD), em dois runtimes, sem dependência nova.
- Instalação mínima preservada: sem transporte configurado, nada de cadastro de e-mail aparece.
- Falha de configuração do provedor nunca apaga inscritos.

**Non-Goals**
- SMTP, SMS/voz, métricas de abertura/clique, múltiplos idiomas por inscrito, lista de supressão.

## Decisions

### D0. Uma única migration `0012_status_email_subscribers.sql`

Migration única, aditiva, depois de `0010` e `0011`. A única wave de dados é a W1; as demais waves não têm migration. Qualquer ajuste de schema depois exige `0013+`. Ordem suportada: esta change só depois de `webhooks-de-saida` concluída. Testes de instalação incremental: `0010` + `0011` + `0012`.

### D1. Mensagens transacionais de inscrição e canal de e-mail na outbox

- **Entregas de e-mail** usam a tabela comum `status_notification_deliveries` com `channel = 'email'` e `subscriber_id` (reservado em `0011`, sem FK). A migration `0012` cria o trigger `AFTER DELETE ON status_email_subscribers` que remove as entregas do inscrito, preservando a cascata prometida (decisão nova desta divisão: a FK não pôde ser criada em `0011` porque a tabela de inscritos ainda não existia). Unicidade `(event_id, subscriber_id)` já existe.
- **Mensagens transacionais de inscrição** (`status_subscriber_messages`): fila própria para confirmação e reenvio de link de gerência. Linha `(id, subscriber_id, kind, status, attempts, next_attempt_at, lease_id, lease_expires_at, last_error_class, expires_at, created_at)` (sem `link_version`: vale a versão atual do inscrito a cada tentativa) gravada **no mesmo `batch` que cria/atualiza o inscrito** (atomicidade: ou existe inscrito e mensagem, ou nenhum); **janela de dedupe** de 10 minutos (`STATUS_SUBSCRIBE_DEDUPE_MINUTES`): `INSERT ... WHERE NOT EXISTS` de mensagem do mesmo `(subscriber_id, kind)` criada nos últimos N minutos; um clique deduplicado **não** consome o limite por endereço (o contador só é incrementado quando a mensagem é criada); `expires_at` = criação + `STATUS_SUBSCRIBE_CONFIRM_TTL_HOURS` (48 h), que também limita a vida da mensagem (`failed`/`message_expired`); mesmo backoff, lease e drenador das entregas, **sem gating de snapshot** e sem exigir inscrito `ACTIVE` (a confirmação vai a um `PENDING`). A mensagem **não guarda token**: o link é gerado na hora do envio (D3). Mensagem de inscrito apagado some por cascata.
- **Fan-out de e-mail**: inscritos `ACTIVE` com `confirmed_at <= event.created_at` cujo filtro case com os `component_slugs` do evento; um corpo `email` por evento × idioma, com placeholders `{{manage_url}}` e `{{unsubscribe_url}}`.
- **Pendentes sem e-mail habilitado**: com `emailEnabled` falso o drenador mantém entregas de e-mail e mensagens de inscrição em `pending` **sem consumir tentativa** (como na pausa); `content_expired` (7 dias) e `message_expired` (`expires_at`) continuam valendo; a limpeza de `PENDING` expirado apaga o inscrito.
- **Barreira por envio** (extensão da outbox): inscrito existe e está `ACTIVE`, e ainda acompanha algum dos `component_slugs` do evento (ou "todos"); senão `skipped`.

### D2. Porta `EmailTransport` (somente adapter HTTP; SMTP é trabalho futuro)

```
interface EmailTransport {
  readonly name: string;
  send(message: OutboundEmail): Promise<EmailResult>;
  sendBatch?(messages: OutboundEmail[]): Promise<EmailResult[]>;
}
type EmailResult =
  | { kind: "sent"; providerId?: string }
  | { kind: "retry"; retryAfterSeconds?: number; reason: string }
  | { kind: "reject"; reason: string };
```

`OutboundEmail`: `to`, `from`, `replyTo?`, `subject`, `text`, `html`, `headers` (`List-Unsubscribe`, `List-Unsubscribe-Post`, `Auto-Submitted`), `idempotencyKey`. Porta em `src/core/adapters.ts`; `Env.STATUS_EMAIL_TRANSPORT?`.

- **Adapter HTTP** (`src/adapters/http-email.ts`, roda nos dois runtimes): presets `resend` (exemplo principal; `POST https://api.resend.com/emails`, batch em `/emails/batch`), `postmark` (alternativa; `/email`, `/email/batch`) e `http` genérico (URL HTTPS + autenticação por cabeçalho). Endpoint de configuração do operador, validado HTTPS, sem redirect. Resend 409 discriminado pelo campo `name` do corpo JSON: `concurrent_idempotent_requests` = `retry`, `invalid_idempotent_request` = `reject`/`config_error` com log sanitizado, desconhecido/malformado = `config_error`.
- **SMTP**: **fora do escopo**. A porta o comporta no futuro como novo adapter Node; nenhuma dependência nova, nenhum `STATUS_SMTP_URL`, nenhuma opção de TLS inseguro.
- **Config**: `STATUS_EMAIL_PROVIDER` (`resend|postmark|http`), `STATUS_EMAIL_API_KEY`, `STATUS_EMAIL_FROM` (obrigatório), `STATUS_EMAIL_REPLY_TO?`. Faltando/inválido: transporte **não configurado**.
- **Gating** (`emailEnabled(env)` = transporte **e** remetente **e** chave de assinatura de links válida, ver D3): desativa **exatamente**: o bloco de inscrição na página, `GET/POST /subscribe` (**novas inscrições**), o fan-out de e-mail e o envio de e-mails e de mensagens de inscrição. **Não** desativa as rotas por token (confirmar, gerenciar, descadastrar) nem a aba "Inscritos" (listar, buscar, remover, instruções): as rotas por token exigem a chave de assinatura, mas **a aba fica disponível sempre, sem depender da chave**. Sem chave, a remoção apaga o inscrito, mas os contadores de abuso do endereço (chaveados por HMAC da chave) não podem ser recomputados e **expiram em até 48 h em vez de serem apagados na hora**. Feeds e webhooks independem de e-mail.
- **Idempotência**: chave `delivery_id.link_version.key_id.h` onde `key_id` são os 8 primeiros hex do SHA-256 da chave de assinatura derivada (identificador não secreto; a rotação da chave muda os links e portanto a chave) e `h` é um hash curto de remetente e reply-to. Motivo: o corpo final muda quando os links mudam (placeholders resolvidos com `link_version` atual a cada tentativa). Mensagens de inscrição usam `message_id.link_version.key_id.h`. Resend deduplica (`Idempotency-Key`); o preset `postmark` **não envia** `Idempotency-Key`; `http` genérico envia o cabeçalho e depende do provedor. A entrega segue **pelo menos uma vez** (duplicata residual aceitável, ver `webhooks-de-saida` D3).

### D2b. Classificação das falhas do transporte e pausa

O resultado `reject` da porta carrega uma classe: `recipient_rejected` (bounce, endereço inválido ou suprimido, erros do provedor que se referem ao destinatário, Postmark: `ErrorCode` 406 sempre; `ErrorCode` 300 **somente** quando a mensagem indicar explicitamente endereço inválido no campo To, e 300 ambíguo ou referente a payload é `config_error`) ou `config_error` (401/403, remetente ou domínio não verificado, `invalid_idempotent_request`, payload inválido e **qualquer outro 4xx não reconhecido**, de forma conservadora). Falha de rede, 408, 429 e 5xx são `transient`. **Só `recipient_rejected` incrementa `permanent_failures`** (3 seguidas apagam o inscrito), **exceto numa confirmação para inscrito `PENDING`: `recipient_rejected` apaga o `PENDING` imediatamente, sem contador, com limpeza dos contadores de abuso do endereço e auditoria `subscriber.removed` (id interno, sem e-mail)** (decisão nova; o endereço nunca foi confirmado). Num **reenvio de link de gerência a inscrito `ACTIVE`**, `recipient_rejected` **conta em `permanent_failures`** (contador normal de 3). Isso vale para entrega de notificação e mensagem a ACTIVE; a regra de apagar vale só para confirmação a `PENDING`. `config_error` marca a entrega ou mensagem de inscrição `failed`, registra log sanitizado, expõe `emailConfigError` no estado das notificações (alerta "transporte de e-mail com erro de configuração" no admin) e **pausa a drenagem de e-mail (entregas e mensagens de inscrição)** (linha única `status_email_pause` com `CHECK(id = 1)`; em `status_email_pause`: `paused_until`, `reason`, `config_fingerprint`) até a configuração mudar (`config_fingerprint` = HMAC não reversível de **todos os parâmetros efetivos do transporte**: provedor, remetente, reply-to, endpoint, chave de API e demais opções) ou `STATUS_EMAIL_PAUSE_MINUTES` (padrão 15), preservando a fila. `GET /admin/api/notifications/status` (de `webhooks-de-saida`) passa a informar `emailConfigured` e `emailConfigError`.

### D3. Inscritos, LGPD, tokens assinados e anti-abuso

- Tabela `status_email_subscribers`: `id`, `email` (normalizado, único), `status` (`PENDING|ACTIVE`), `all_components`, `locale`, `consent_text_version`, `consented_at`, `confirmed_at`, `confirm_expires_at`, `link_version` (inteiro, default 1), `permanent_failures`, `created_at`; `status_email_subscriber_components`.
- **Tokens assinados, sem armazenar token** (resolve links regeneráveis): formato `{purpose}.{subscriberId}.{linkVersion}[.{expiresAt}].{mac}` com `mac = HMAC-SHA256(K_links, purpose|id|version|expiresAt)`, `K_links` derivada por HKDF de `STATUS_SECRETS_KEY` (64 hex, **sem fallback** para `STATUS_TOTP_ENCRYPTION_KEY`, ver `webhooks-de-saida`) com `info = "status-subscriber-links-v1"` (os webhooks usam outra `info`, `status-webhook-secrets-v1`). Sem chave, o recurso fica desativado. Propósitos separados. **Identidade permanente** só para `manage` e `unsub`: sem expiração, determinísticos por (propósito, inscrito, versão), válidos enquanto o inscrito existir e `linkVersion` coincidir. **Confirmação** é diferente: a validade é **persistida por solicitação** em `status_subscriber_messages.expires_at` (criação + 48 h, `STATUS_SUBSCRIBE_CONFIRM_TTL_HOURS`), e `expiresAt` entra no HMAC. Comparação em tempo constante.
- **Links entram na hora de cada tentativa**: o corpo persistido só tem placeholders; o drenador resolve `{{manage_url}}`/`{{unsubscribe_url}}` e o cabeçalho `List-Unsubscribe` com HMAC e o `link_version` **atual** do inscrito em cada tentativa, inclusive retentativas. Nenhum token fica em repouso e incrementar `link_version` vale para as retentativas (a chave de idempotência muda junto).
- **Reenvio**: `manage`/`unsub` reenviados geram o **mesmo** token e não invalidam e-mails anteriores. **Confirmação**: uma **retentativa da mesma mensagem** regenera o **mesmo** token, pois `expires_at` é lido do registro; um **novo pedido** (nova mensagem fora da janela de dedupe) cria registro com novo `expires_at` e portanto novo token; os links anteriores continuam válidos até o próprio prazo. `status_email_subscribers.confirm_expires_at` guarda o maior `expires_at` dos pedidos e é o que a limpeza de `PENDING` expirado usa. **Revogação**: incrementar `link_version` (ação "Revogar links" no admin) invalida todos os links daquele inscrito; novos e-mails já saem com a nova versão. **Concorrência**: duas mensagens simultâneas geram links idênticos; a confirmação é idempotente (`UPDATE ... WHERE status='PENDING'`; segunda abertura devolve sucesso). Rotação da chave invalida todos os links (risco documentado).
- **Apagar vs. anonimizar — decisão: apagar**. Descadastro, remoção pelo admin e 3 rejeições seguidas de classe `recipient_rejected` executam `DELETE` do inscrito; cascata remove componentes, entregas e mensagens de inscrição. Sem tombstone nem hash do e-mail em tabela persistente. `status_audit_log` guarda `subscriber.removed` com id interno, nunca o e-mail. `PENDING` expirado é apagado pelo cron.
- **Contadores de abuso** (`status_subscribe_attempts (key_hash, kind, window_start, count)`): `key_hash = HMAC(K_links, "ip|"+ip ou "email|"+email)`. São o único dado derivado do e-mail que persiste temporariamente: retenção máxima **48 h** (cron apaga `window_start < now − 48 h`), e o descadastro/remoção apaga imediatamente os contadores de e-mail do endereço. A promessa de eliminação: nenhum e-mail nem hash **permanente**; contadores de abuso expiram em ≤ 48 h e são apagados na eliminação.
- **Anti-enumeração e limites**: `POST /subscribe` devolve sempre a mesma página. Ordem: `Origin`, honeypot, Turnstile (fail-closed), limite por IP, limite por endereço. Excedido o limite **por IP** → 429; excedido o limite **por endereço** → resposta idêntica à de sucesso, sem enviar. Um clique repetido dentro da janela de dedupe não incrementa o contador. O limite por endereço (3 em 24 h) cobre **todo e-mail disparado pelo formulário**. Contadores atômicos: `INSERT ... ON CONFLICT DO UPDATE SET count = count + 1 WHERE count < limite` e leitura de `changes()`. Limite global via `STATUS_MAX_SUBSCRIBERS` (padrão 1000, conta `ACTIVE + PENDING`).
- **Descadastro um clique e Origin**: `POST /subscribe/unsubscribe/{token}` com corpo exato `List-Unsubscribe=One-Click` **é autenticado pelo token** e dispensa `Origin`. As demais rotas `POST` por token mantêm a validação de `Origin`. `GET` nunca altera estado.
- Páginas de token: `Cache-Control: no-store`, `Referrer-Policy: no-referrer`, `X-Robots-Tag: noindex`. CSP/`SECURITY_HEADERS` ajustados para o domínio do Turnstile apenas quando ativo.

## Migration (aditiva, uma só)

| Arquivo | Conteúdo |
| --- | --- |
| `0012_status_email_subscribers.sql` | `status_email_subscribers`, `status_email_subscriber_components`, `status_subscriber_messages` (colunas de fila, sem `link_version`), `status_subscribe_attempts`, `status_email_pause` (linha única, `CHECK(id = 1)`), trigger de exclusão em cascata das entregas por `subscriber_id` |

Roda em D1 e SQLite do Node. Nenhuma remoção ou reescrita de dado.

## Impacto nos dois runtimes

| Aspecto | Cloudflare Workers | Node/Docker |
| --- | --- | --- |
| E-mail | adapter HTTP | adapter HTTP (SMTP: futuro) |
| Contadores de abuso | D1 + binding por minuto | SQLite + contador por minuto |
| Turnstile | `fetch` à Cloudflare | idem |

## Risks / Trade-offs

- **Spam via formulário público**: honeypot, Turnstile opcional, limites por IP e por endereço, double opt-in.
- **Dado pessoal**: apagamento físico, contadores ≤ 48 h, auditoria sem e-mail, logs sem e-mail.
- **Rotação de `STATUS_SECRETS_KEY`**: invalida links de e-mails já enviados; documentado, com recurso de reenviar link de gerência.
- **Provedor com cota baixa**: fila acumula; admin mostra pendentes e falhas.
- **Classificação errada de falha**: conservadora (`config_error`) e pausa da fila; só `recipient_rejected` apaga.
- **Duplicatas residuais**: aceitas (pelo menos uma vez).
- Rollback: reverter código; tabelas permanecem inertes.

## Migration Plan

1. W1 aplica a `0012` e sobe transporte, tokens e a fila de mensagens; sem transporte configurado nada aparece.
2. W2 entrega inscritos e fan-out; a W3 a administração.
3. Rollback: reverter código; tabelas permanecem inertes.
4. Instalações existentes: nada visível muda até configurar transporte e chave.

## Perguntas em aberto para o PO

Decisões padrão **pendentes de confirmação do PO**:

- **SMTP**: fora do escopo; só HTTP (Resend principal, Postmark alternativa); SMTP como trabalho futuro.
- **Tokens de gerência/descadastro**: assinados por HMAC com versão revogável; dependem de `STATUS_SECRETS_KEY`.
- **Trigger de exclusão** em vez de FK para as entregas de e-mail (D1).

Perguntas que ainda exigem decisão humana:
1. **Resend como exemplo principal e Postmark como alternativa**: confirmar a escolha e qual preset é testado de ponta a ponta com a conta real.
2. **Apagar vs. anonimizar**: decide **apagar**, sem lista de supressão após descadastro/rejeições; contadores de abuso expiram em ≤ 48 h. Confirmar.
3. **Limite padrão de inscritos** (1000): por instalação ou também por componente?
4. **Idioma do e-mail**: `locale` do site na inscrição, um por inscrito; confirmar.
5. **SMS** fora do escopo; confirmar que só entra em nível posterior.
6. **Texto de consentimento LGPD**: o padrão editável por configuração precisa de aprovação.
7. **Chave de assinatura**: o e-mail usa a `STATUS_SECRETS_KEY` (64 hex) de `webhooks-de-saida`, sem fallback para `STATUS_TOTP_ENCRYPTION_KEY`; confirmar que exigir uma chave nova é aceitável.

## Resposta às revisões (resumo; texto completo em `webhooks-de-saida/revisao-codex-r*.md`)

| Rodada | Resolução que vive nesta change |
| --- | --- |
| R1 | Tokens assinados com versão revogável; fila transacional de mensagens de inscrição; Origin no descadastro automático e rotas por token sem transporte; retenção de hash ≤ 48 h; 429 por IP vs resposta idêntica por endereço; SMTP fora do escopo. |
| R4 (a forma atual da chave de idempotência está em D2, linha da idempotência, `message_id`/`delivery_id.link_version.key_id.h`; a forma citada aqui é histórica) | Tokens e `link_version` nas retentativas: placeholders no corpo e links por tentativa; chave `delivery_id.link_version.h`; 409 do Resend discriminado por `name`. |
| R5 | Classes `recipient_rejected`/`config_error`/`transient`; pausa por `config_error`; chave com `key_id` e rotação entre tentativas. |
| R6 | Postmark 300 ambíguo; `config_fingerprint` sobre todos os parâmetros efetivos. |
