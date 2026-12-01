## Why

Depois dos feeds (change `feeds-e-ciclo-de-incidentes`), o próximo passo de comunicação de custo zero é avisar sistemas e canais de chat sem o operador intervir: webhook genérico assinado, Slack, Discord, Microsoft Teams e Google Chat. Isso exige uma **outbox transacional** (fila de entrega com lease, retentativa e dedupe), que é a parte de maior complexidade técnica e que a change `inscritos-por-email` reaproveita. Esta change é o Nível 1 de comunicação ativa: custo zero, sem provedor pago, mas com fila, SSRF e retentativas.

Esta change nasceu da divisão da change `notificacoes-e-comunicacao-de-incidentes` (aprovada pelo Codex na rodada 7). O texto aprovado e os arquivos `revisao-codex-r1..r7.md` ficam aqui como histórico.

## What Changes

- **Outbox transacional de notificações**: todo evento publicável (incidente criado, atualização, resolução, manutenção agendada/iniciada/concluída/cancelada) grava um evento na mesma transação que grava o fato, e um drenador entrega aos canais com dedupe idempotente, retentativas e backoff. Drenagem disparada logo após a publicação do snapshot; o cron de 5 min é rede de segurança. O desenho é extensível a outros canais (o e-mail entra na change `inscritos-por-email`).
- **Flag "notificar" (`notifySubscribers`, checkbox "Notificar (webhooks e feed)"; a change `inscritos-por-email` o renomeia para "Notificar inscritos (e-mail e webhooks)")** em cada atualização de incidente e manutenção (padrão ligado), refletida em webhook e feed (itens silenciosos saem do feed).
- **Webhooks de saída**: destinos cadastrados no admin (HTTPS genérico com HMAC-SHA256 + timestamp, ou Slack, Discord, Microsoft Teams, Google Chat), filtro por componente e tipo de evento, "enviar teste", histórico das últimas 50 tentativas, retentativas, desativação automática após N falhas seguidas, proteção SSRF (guard extraído dos probes).
- **Cifragem de URL e segredo** em repouso com `STATUS_SECRETS_KEY` (64 hex, AES-GCM com subchave HKDF; sem fallback para `STATUS_TOTP_ENCRYPTION_KEY`).

Fora de escopo: e-mail e inscritos (change `inscritos-por-email`), SMS, voz, integrações nativas de chat com OAuth, inscrição por webhook feita pelo público, métricas, agendamento de atualizações futuras, orçamento de subrequests do agendador (trabalho futuro).

## Capabilities

### New Capabilities
- `notification-outbox`: eventos transacionais, flag de notificação, fan-out, conteúdo compartilhado, dedupe, entrega assíncrona, retentativas, lease, gatilho de drenagem em ambos os runtimes.
- `outbound-webhooks`: destinos, formatos, assinatura, SSRF, histórico, desativação.

### Modified Capabilities
- `status-feeds` (definida em `feeds-e-ciclo-de-incidentes`): o requisito "Itens estáveis por atualização e por ponto do ciclo de manutenção" passa a omitir itens silenciosos (`notifySubscribers` falso). Delta MODIFIED nesta change; aplicar depois que `feeds-e-ciclo-de-incidentes` for arquivada.

Depende da change `feeds-e-ciclo-de-incidentes` (histórico de eventos de manutenção, snapshot aditivo, feeds).

## Impact

- **Banco**: **uma** migration aditiva `0011_status_notification_outbox.sql` (depois da `0010` de `feeds-e-ciclo-de-incidentes`; conferir numeração ao abrir o PR): `status_notification_events`, `status_notification_content`, `status_notification_deliveries`, `status_webhooks`, `status_webhook_components`, `status_webhook_attempts` e colunas `notify_subscribers` (default 1; ver design D1) em `status_incident_updates`, `status_maintenances` e `status_maintenance_events`. Nenhuma destrutiva. Histórico existente nunca notifica (não há backfill de eventos).
- **Código**: `src/runtime.ts` (gravação de eventos), `src/notifications.ts` (novo), `src/webhooks.ts` (novo), `src/core/outbound-guard.ts` (extraído de `src/probes.ts` e `src/adapters/node-vps/probe-transport.ts`), `src/snapshot-publication.ts` (alarme do Durable Object), `src/worker.tsx` (`scheduled()`, rotas admin), `src/adapters/node-vps/server.ts` (kicker), `src/contracts.ts` (campos `silent`), `src/feeds.ts` (omitir silenciosos), `src/admin-*.ts(x)`.
- **Contratos públicos**: snapshot ganha `silent?` aditivo; **API v1 não muda**. Rotas admin novas: `/admin/api/webhooks*`, `/admin/api/notifications/status`.
- **Dependências**: nenhuma biblioteca nova.
- **Config/ops**: `STATUS_NOTIFY_BATCH_SIZE`, `STATUS_NOTIFY_CONTENT_RETENTION_DAYS`, `STATUS_WEBHOOK_MAX_FAILURES`, `STATUS_SECRETS_KEY`.
- **Riscos**: envio em massa por engano a partir de dados semeados (mitigado: seed Git e importações nunca emitem eventos); SSRF via webhook; vazamento de URLs de webhook (contêm tokens); estouro de limites de subrequests do Worker; alarme único do Durable Object; job de drenagem sem ShedLock não se aplica (Workers/Node próprio).
