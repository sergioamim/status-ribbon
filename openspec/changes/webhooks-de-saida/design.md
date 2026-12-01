## Context

Esta change contém a outbox e os webhooks, extraídos da change original `notificacoes-e-comunicacao-de-incidentes` (aprovada pelo Codex na rodada 7). O texto das decisões abaixo é o aprovado, ajustado apenas ao novo escopo (sem e-mail). Depende de `feeds-e-ciclo-de-incidentes` (histórico de eventos de manutenção `status_maintenance_events`, snapshot aditivo, feeds, migration `0010`). A change `inscritos-por-email` depende desta e adiciona o canal de e-mail à mesma outbox. Os arquivos `revisao-codex-r1..r7.md` desta pasta são o histórico das revisões (as partes de e-mail e inscritos pertencem a `inscritos-por-email`).

Estado verificado no código (commit base `main`):

| Tema | Achado |
| --- | --- |
| Padrão de entrega assíncrona já existente | Web Push (`src/push-broadcast.ts`, migration 0009): tabelas de eventos e entregas com lease, retentativas `[30s,60s,120s,180s]`, drenagem por **alarme do Durable Object** (Worker) e `pushScheduler` a 1 s (Node). A nova outbox segue o mesmo desenho, sem acoplar ao Web Push. |
| SSRF | `src/probes.ts` valida alvo (HTTPS, sem IP literal, sem `localhost/.local/.internal`, sem porta/credencial/query/fragmento, `redirect: "manual"`, 3xx bloqueado). No Node, `probe-transport.ts` resolve DNS, rejeita IP não público e fixa o IP resolvido na conexão. Só serve a `GET` sem query; precisa generalizar. |
| Segredos | `STATUS_TOTP_ENCRYPTION_KEY` cifra o segredo TOTP (`src/admin-auth.ts`). |
| Seed | `seedIncidentFiles` (Git) e `seedStatusConfig` gravam incidentes/componentes sem passar por `createIncident`. |
| Publicação | Toda escrita admin grava `status_audit_log`; o trigger `status_publication_from_audit` (migration 0005) cria linha em `status_snapshot_revisions`; `reconcilePublicSnapshot` promove o snapshot. No Cloudflare isso é serializado pelo Durable Object `StatusPublication`. |
| Migrador | Node exige histórico aplicado como prefixo ordenado dos arquivos do pacote; D1 também aplica em ordem. |

## Goals / Non-Goals

**Goals**
- Entregar notificações por webhook de forma confiável (**pelo menos uma vez**), em dois runtimes, sem serviço externo obrigatório e sem custo.
- Latência típica de poucos segundos entre publicar e notificar, sem depender do cron de 5 min.
- Sem webhooks cadastrados, nada roda.
- Outbox pronta para receber o canal de e-mail sem alterar o núcleo.
- Compatibilidade do snapshot e da API v1: a API v1 **não muda**.

**Non-Goals**
- E-mail e inscritos, SMS/voz, inscrição pública por webhook, métricas, agendamento de atualizações futuras, mudança no cálculo de estado dos componentes.

## Decisions

### D0. Uma única migration `0011_status_notification_outbox.sql` na W1

Mesma lógica da change base: migration única na W1 com todas as tabelas e colunas desta change; a W2 só adiciona código. Ordem suportada: W1 -> W2, e esta change só depois de `feeds-e-ciclo-de-incidentes` (migration `0010`). Qualquer ajuste de schema descoberto depois exige nova migration `0012+` e a numeração de `inscritos-por-email` deve ser reconferida. O teste de instalação incremental cobre: banco existente + `0010` + `0011`; W1; W1+W2.

### D1. Outbox em camadas: evento (transacional) e entrega (fan-out)

- `status_notification_events`: uma linha por fato notificável, **gravada no mesmo `db.batch` que grava o incidente/atualização/manutenção**. `id` determinístico = chave de dedupe (`incident_update:{updateId}`, `maintenance_event:{eventId}`); `INSERT OR IGNORE`. Guarda **apenas metadados transacionais** (tipo, id do fato, `publication_revision`, `created_at`), `notify` (0/1) e, depois do fan-out, `fanned_out_at` e `component_slugs` (JSON dos componentes públicos do fato **no momento do fan-out**). Evento com `notify = 0` é gravado para auditoria; o fan-out o conclui sem entregas (flag uniforme para webhook e feed).
- **Flag `notify_subscribers`**: colunas em `status_incident_updates`, `status_maintenances` e `status_maintenance_events` (esta última criada em `feeds-e-ciclo-de-incidentes`). **Default 1** na coluna (decisão nova desta divisão, ver "Perguntas"): sem ela, o histórico existente viraria "silencioso" e sumiria dos feeds. O histórico anterior nunca notifica porque **nenhum evento de notificação é criado** para ele (sem backfill); o código novo grava a flag explicitamente. A flag aparece no snapshot como `PublicIncidentUpdate.silent?` e `PublicMaintenance.events[].silent?` (aditivo, fora da API v1) e `src/feeds.ts` omite itens silenciosos.
- **Conteúdo montado no fan-out, uma vez por evento × formato × idioma**: quando a revisão do evento é promovida (`snapshot.revision >= publication_revision`), o fan-out lê o snapshot promovido, localiza o fato pelo id e **renderiza o corpo uma única vez** para cada formato de canal (`webhook_generic`, `slack`, `discord`, `teams`, `gchat`) e idioma necessários, usando **só os componentes públicos (ativos e visíveis) naquele momento** (já sanitizado por `sanitizePublicSnapshot`: sem ator nem ids internos). Se o fato não aparece no snapshot, está despublicado, é silencioso ou ficou sem componente público, o evento é concluído sem entregas. O corpo vai para `status_notification_content (event_id, format, locale, body, created_at)`, **compartilhado por todos os destinatários** e **gravado no mesmo `db.batch` que cria as entregas**, portanto durável **antes de qualquer tentativa de envio** (a queda após o aceite do destino fica coberta: a recuperação reenvia o mesmo corpo persistido, nunca renderiza de novo). O corpo **não contém dado pessoal, URL de destino nem segredo**; o formato admite placeholders resolvidos por tentativa pelo canal (usados apenas pelo e-mail, em `inscritos-por-email`).
- **Limitações aceitas (padrão de mercado)**: o que já foi gerado no fan-out **não muda** com edições posteriores (texto), ocultação ou troca de componentes; ocultação parcial depois do fan-out **não** impede o envio; um envio já iniciado termina mesmo que o destino seja removido ou o fato despublicado logo depois; destinos cadastrados depois do fan-out não recebem aquele evento. Decisão padrão, pendente de confirmação do PO.
- **Barreira mínima antes de CADA envio individual** (não uma vez por passada): consulta ao banco por entrega verifica apenas (1) o destinatário ainda existe e está habilitado (webhook ativo) e (2) o fato não foi despublicado nem apagado. Se falhar, a entrega vira `skipped`. A ocultação parcial não entra na barreira. A barreira é extensível: o e-mail acrescenta a verificação do filtro do inscrito.
- `status_notification_deliveries`: tabela única de entregas com `channel` (`webhook` agora; `email` na change seguinte), `webhook_id` (FK `ON DELETE CASCADE` para webhooks) e `subscriber_id` **reservado, nulo nesta change e sem FK** (a tabela de inscritos não existe ainda; `inscritos-por-email` cria a FK lógica por trigger de exclusão em cascata). `CHECK` com dois ramos desde a `0011`: `channel = 'webhook'` exige `webhook_id NOT NULL` e `subscriber_id NULL`; `channel = 'email'` exige o inverso (assim `inscritos-por-email` não precisa recriar a tabela); unicidade por índices parciais `(event_id, webhook_id)` e `(event_id, subscriber_id)`. Estados `pending|sent|failed|skipped`, `attempts`, `next_attempt_at`, `lease_id`, `lease_expires_at`, `last_error_class`. Índice parcial `pending`.
- **Gating por publicação**: o evento guarda `publication_revision` (maior revisão visível na transação, incluindo a do trigger de auditoria) e só é entregável com revisão promovida `>=` esse valor.
- **Eventos de manutenção**: a fonte é `status_maintenance_events` (change `feeds-e-ciclo-de-incidentes`). Aqui, os mesmos batches de `createMaintenance`, `cancelMaintenance` e `advanceTemporalState` passam a gravar também o evento de notificação `maintenance_event:{id}`; a janela inteira transcorrida gera os eventos `IN_PROGRESS` e `COMPLETED` já tratados na base. **Flag**: `createMaintenance` grava `status_maintenances.notify_subscribers` e o evento `SCHEDULED` usa o valor da requisição; os eventos temporais de `advanceTemporalState` (`IN_PROGRESS`, `COMPLETED`) **copiam `status_maintenances.notify_subscribers`**; o cancelamento usa a **flag da requisição**, e na ausência dela a da manutenção.
- **Mapeamento fato -> evento -> tipo de webhook**:

| Fato | Id do evento | Tipo |
| --- | --- | --- |
| Atualização inicial na criação do incidente | `incident_update:{id da atualização}` | `incident.created` |
| Atualização sem troca de estado (`/updates`) ou com troca para estado diferente de `RESOLVED` | `incident_update:{id da atualização}` | `incident.updated` |
| Atualização que leva o incidente a `RESOLVED` (por `/updates` ou `/transitions`) | `incident_update:{id da atualização}` | `incident.resolved` |
| Manutenção `SCHEDULED` / `IN_PROGRESS` / `COMPLETED` / `CANCELLED` | `maintenance_event:{id do evento}` | `maintenance.scheduled` / `.started` / `.completed` / `.cancelled` |

- **Fan-out com as formas do N1**: o fato é localizado no snapshot promovido (incidentes em `incidentDetails`/lista viva; manutenções, inclusive `CANCELLED`, em `maintenanceDetails`, pois o cancelamento sai da lista viva). `component_slugs` do evento são **todos os componentes vinculados ao fato e públicos no momento do fan-out, independentemente do impacto** (por exemplo, um componente `OPERATIONAL` na resolução continua listado), para que a resolução alcance destinos filtrados nesse componente.
- **Sem backfill de notificações**: `seedIncidentFiles`, `seedStatusConfig` e importações não gravam eventos.

Alternativa descartada: Cloudflare Queues (quebra paridade com o Node, binding pago, sem atomicidade). Alternativa descartada: fan-out dentro da transação (estoura batch do D1).

### D2. Gatilho de drenagem e latência

- **Cloudflare**: após `reconcilePublicSnapshot`, o `StatusPublication` arma `setAlarm(now + 1 s)`; `alarm()` drena push **e** notificações em blocos `try/catch` independentes (falha de um canal não impede o outro) e rearma com o menor `nextAt` enquanto sobrar trabalho. O cron `*/5` também drena (rede de segurança). **O drenador de push não é alterado.**
- **Node**: `NotificationKicker` single-flight acionado após `reconcilePublicSnapshot` e tick de 1 s condicional (destino ativo); o agendador de 300 s é rede de segurança; rearma o kicker quando sobra trabalho.
- **Lote fixo pequeno**: `STATUS_NOTIFY_BATCH_SIZE` (padrão **10**, faixa válida **1 a 20**; fora da faixa é rejeitado na inicialização com erro claro), timeout de **10 s por envio**, concorrência máxima 5, lease de 90 s. **Reivindicação em ondas** do tamanho da concorrência, imediatamente antes do envio (o lote máximo 20 com envios de 10 s dura ≤ 40 s, abaixo do lease). **A persistência do resultado é condicional ao `lease_id` vigente e ao lease não vencido** (`UPDATE ... WHERE id = ? AND lease_id = ? AND lease_expires_at > agora`, como em `src/push-broadcast.ts`); se o lease venceu, o resultado é descartado e registrado em log sanitizado (a entrega volta a ser elegível e conta como tentativa). Sem orçamento por invocação: o limite de trabalho é o lote.
- **Claim compatível com D1 e SQLite**: `UPDATE ... SET lease_id, lease_expires_at` sobre as entregas devidas num `db.batch`, seguido de `SELECT ... WHERE lease_id = ?`; sem `RETURNING` e sem ampliar o contrato de `StorageAdapter`.
- **Meta de latência (testável)**: com destino fake e relógio injetado, a primeira tentativa ocorre ≤ 10 s após a promoção do snapshot, sem nenhuma execução do cron.
- **Trabalho futuro (change separada)**: orçamento do agendador (limites de subrequests e de chamadas D1 por invocação, admissão por etapa, continuação de probes e rollups v1). Esta change **não altera** probes, rollups, `executeProbe` nem o drenador de push.

### D3. Retentativas, duplicatas e idempotência (decisão padrão, pendente de confirmação do PO)

Backoff transitório `[30 s, 2 min, 10 min, 1 h, 6 h]` até 6 tentativas, `Retry-After` limitado a 6 h; falha permanente (3xx, 4xx exceto 408/429, violação da política de rede) vai direto a `failed`.

**A entrega é pelo menos uma vez.** Uma duplicata residual é **aceitável** quando o processo cai depois que o destino aceitou a mensagem e antes de persistir `sent`. Os artefatos não prometem "sem duplicatas". Idempotência real depende do canal:

| Canal | Identificador enviado | Deduplica no destino? |
| --- | --- | --- |
| Webhook genérico | `X-Status-Delivery` e `id` do corpo | Só se o receptor deduplicar por esse id |
| Slack, Discord, Teams, Google Chat | nenhum | **Não** |

(O e-mail e suas chaves de idempotência por provedor ficam em `inscritos-por-email`.) Cenário de queda após aceitação: como o corpo já está persistido antes de qualquer envio, uma queda depois do aceite e antes de gravar o resultado é recuperada reenviando o **mesmo** corpo persistido com o mesmo identificador, mesmo que o snapshot tenha mudado. Webhooks usam `X-Status-Delivery` = id da entrega (o corpo é fixo; a assinatura e o timestamp são recalculados por tentativa).

**Retenção do conteúdo**: `status_notification_content` do evento é apagado quando **todas** as entregas do evento chegam a estado final (`sent|failed|skipped`) ou após `STATUS_NOTIFY_CONTENT_RETENTION_DAYS` (padrão 7), o que vier primeiro; entregas ainda `pending` quando o corpo expira viram `failed` com classe `content_expired`. Remover um destino apaga as entregas dele (cascata) e **não afeta** o corpo compartilhado.

### D4. Webhooks

- Tabelas `status_webhooks` (`id`, `name`, `kind`, `url_enc`, `url_host`, `secret_enc`, `secret_key_id`, `event_types`, `all_components`, `active`, `consecutive_failures`, `disabled_reason`, timestamps), `status_webhook_components` e `status_webhook_attempts` (últimas 50 por destino), ambas com `webhook_id` FK `ON DELETE CASCADE`. Entregas na tabela comum (D1) com `webhook_id`.
- URL e segredo cifrados em repouso com **AES-GCM** usando subchave derivada por **HKDF** de `STATUS_SECRETS_KEY` (`info = "status-webhook-secrets-v1"`), **AAD = id do webhook**, e `secret_key_id` (8 primeiros hex do SHA-256 da subchave) gravado junto do texto cifrado. `STATUS_SECRETS_KEY` tem **64 caracteres hex** (32 bytes), validados na inicialização (Node ao subir; Worker no primeiro uso, com erro claro), tipada em `Env` e documentada como secret do wrangler (`wrangler secret put`) e variável do Node/Docker. **Decisão: sem fallback para `STATUS_TOTP_ENCRYPTION_KEY`** (chaves com propósitos distintos; o fallback herdaria uma chave de formato e rotação diferentes). **Troca da chave**: webhooks com `secret_key_id` diferente do atual ficam com estado `secret_unreadable`: o admin exibe aviso e exige **reentrada da URL e do segredo**; as entregas desses destinos viram `failed` com classe `secret_unreadable` (log sanitizado, sem retentativa), **sem incrementar `consecutive_failures`** (não é falha do destino; não dispara a desativação automática) e **nunca falham em silêncio**; **sem `STATUS_SECRETS_KEY` o processo sobe normalmente** e só o cadastro e o envio de webhook são recusados, enquanto **chave malformada derruba a inicialização** (Node ao subir; Worker no primeiro uso); reentrar regrava com o novo `key_id`. O e-mail deriva a subchave dos links da mesma chave por HKDF com outra `info`; admin mostra host e final do segredo; segredo inteiro só na criação; sem chave, cadastro recusado. `STATUS_SECRETS_KEY` nasce aqui; `inscritos-por-email` deriva dela a chave dos links assinados.
- **Genérico**: `POST` JSON versionado; cabeçalhos `X-Status-Event`, `X-Status-Delivery`, `X-Status-Timestamp`, `X-Status-Signature: sha256=<hex>` com `HMAC-SHA256(secret, timestamp + "." + corpo)`. **Nativos** (Slack, Discord, Teams, Google Chat): formato do serviço, sem assinatura, `allowed_mentions` vazio no Discord.
- **SSRF**: guard comum `src/core/outbound-guard.ts` com políticas `probe` (inalterada) e `webhook` (HTTPS, sem porta/credencial/fragmento/IP literal/sufixo local; **query permitida**). Node: DNS resolvido, IP não público recusado, conexão ao IP resolvido, leitura de resposta ≤ 4 KiB. Sem redirect (3xx = falha permanente). Validação no cadastro e **a cada entrega**. Timeout 10 s.
- **Desativação**: cada tentativa falha incrementa `consecutive_failures`; sucesso zera; ao atingir `STATUS_WEBHOOK_MAX_FAILURES` (padrão 10) o destino é desativado e as pendentes viram `skipped`. Reativação manual. **Teste**: `test.ping` síncrono, fora da outbox e do contador.

## Migration (aditiva, uma só)

| Arquivo | Conteúdo |
| --- | --- |
| `0011_status_notification_outbox.sql` | `status_notification_events`, `status_notification_deliveries` (FK `webhook_id`, `subscriber_id` reservado, `CHECK` de dois ramos webhook/email), `status_notification_content`, `status_webhooks`, `status_webhook_components` e `status_webhook_attempts` (ambas com FK `webhook_id` `ON DELETE CASCADE`); colunas `notify_subscribers` (default 1) em `status_incident_updates`, `status_maintenances` e `status_maintenance_events` |

Roda em D1 e SQLite do Node. Nenhuma remoção ou reescrita de dado. Índices parciais nas filas.

## Impacto nos dois runtimes

| Aspecto | Cloudflare Workers | Node/Docker |
| --- | --- | --- |
| Gatilho imediato | alarme do Durable Object | `NotificationKicker` + tick de 1 s condicional |
| Rede de segurança | cron `*/5` | agendador de 300 s |
| Webhook SSRF | `fetch` do edge + validação lexical | lexical + DNS fixado + faixas não públicas |

## Risks / Trade-offs

- **Envio acidental em massa**: eventos só nos caminhos de escrita; histórico sem evento; teste de regressão.
- **SSRF e vazamento de URL**: guard comum, cifragem em repouso, logs e histórico sem URL.
- **Duplicatas residuais**: aceitas (D3).
- **Conteúdo gerado não acompanha mudanças posteriores**: limitação aceita (D1).
- **Rotação de `STATUS_SECRETS_KEY`**: invalida segredos de webhook cifrados; documentado.
- **Alarme do DO único**: usar o menor `nextAt`, blocos independentes, rearme sempre.
- **Migration grande**: aditiva e testada em D1/SQLite; reversão é reverter o código (tabelas inertes).

## Migration Plan

1. W1 aplica a `0011` e sobe outbox, flag e gatilhos; sem destino cadastrado nada é enviado.
2. W2 não tem migration; entrega o cadastro e a entrega de webhooks.
3. Rollback: reverter código; tabelas/colunas permanecem inertes.
4. Instalações existentes: nada visível muda até cadastrar um webhook.

## Perguntas em aberto para o PO

Decisões padrão abaixo estão **pendentes de confirmação do PO**:

- **Duplicatas**: entrega pelo menos uma vez; duplicata residual aceitável; idempotência só onde o canal suporta (D3).
- **Migrations**: uma migration por change, PRs em ordem fixa (D0).
- **Histórico no feed**: a coluna da flag tem default 1 para o histórico não ficar silencioso nos feeds (D1); mudança em relação à change original, onde o default era 0.

Perguntas que ainda exigem decisão humana:
1. **Notificar manutenção cancelada**: incluída além do pedido original; confirmar.
2. **Chave de cifragem**: exigir `STATUS_SECRETS_KEY` (64 hex, sem fallback para `STATUS_TOTP_ENCRYPTION_KEY`) para cadastrar webhook; confirmar que exigir uma chave nova é aceitável.

## Resposta às revisões (resumo; texto completo em `revisao-codex-r*.md`)

| Rodada | Resolução que permanece nesta change |
| --- | --- |
| R1 | Histórico de manutenção e `CANCELLED` (agora em `feeds-e-ciclo-de-incidentes`); migration única por change; elegibilidade pública e sanitização; `SCHEDULED -> COMPLETED` em `advanceTemporalState` (base); FK por canal; "pelo menos uma vez" com idempotência por canal. |
| R4 | Conteúdo montado no fan-out e gravado antes de qualquer envio; barreira mínima por envio; orçamento do agendador removido (trabalho futuro). |
| R5 | Lote 1–20 validado na inicialização; claim em ondas de no máximo 5; persistência condicional ao lease. |
| R6 | Persistência condicional a `lease_id` e lease não vencido, com cenários em D1 e SQLite WAL. |
| R1/R5/R6 (e-mail) | Tokens, LGPD, classes de falha do transporte, pausa por `config_error`, Postmark 300 e `config_fingerprint` seguem em `inscritos-por-email`. |

### Limitações aceitas (decisão padrão, pendente de confirmação do PO)

1. O conteúdo gerado no fan-out não reflete edição de texto, ocultação (inclusive parcial) ou troca de componentes feitas depois.
2. Um envio já iniciado termina mesmo se o destino for removido ou o fato despublicado logo depois.
3. Destinos cadastrados depois do fan-out não recebem aquele evento.
4. Duplicata residual é possível em canais sem idempotência (D3).
5. Corpos pendentes expiram após `STATUS_NOTIFY_CONTENT_RETENTION_DAYS` (padrão 7); entregas ainda pendentes viram `failed`.
6. O agendador não ganha orçamento de subrequests/D1 nesta change (trabalho futuro, change separada).
