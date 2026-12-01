VEREDITO: APROVADA

R6 (status por achado):
1 — RESOLVIDO — `design.md:110`, `specs/email-transport/spec.md:25–38` e `tasks.md:18` distinguem `ErrorCode: 300` com endereço explicitamente inválido em `To` de 300 ambíguo ou relativo ao payload; 406 corresponde a destinatário inativo. A classificação está coerente com a [documentação oficial do Postmark](https://postmarkapp.com/developer/api/overview#error-codes). Os cenários usam respostas HTTP com status e corpo, atravessando o adapter. Somente `recipient_rejected` incrementa o contador de eliminação, conforme `specs/notification-outbox/spec.md:236–252` e `specs/email-subscribers/spec.md:178–195`.

2 — RESOLVIDO — `design.md:61`, `specs/notification-outbox/spec.md:187–204` e `tasks.md:17` exigem a condição conjunta `lease_id` vigente **e** `lease_expires_at > agora`, descartando resultados vencidos. Há cenários sem nova reivindicação e com invocações concorrentes, em D1 e SQLite WAL. O relógio injetado está previsto em `design.md:63`; o código existente já oferece esse padrão em `src/push-broadcast.ts:173–196`. A condição SQL é compatível com os adapters inspecionados, sem ampliar `StorageAdapter`.

3 — RESOLVIDO — `design.md:110` define `config_fingerprint` como HMAC não reversível de todos os parâmetros efetivos, incluindo provedor, remetente, reply-to, endpoint, chave de API e demais opções. `specs/notification-outbox/spec.md:258–264` exige retomada na passada seguinte, inclusive quando apenas o reply-to é corrigido; `tasks.md:18` contempla implementação e teste. `proposal.md:9,38` permanece coerente com essa configuração.

Contrato e consumidores conferidos: `proposal.md:36`, `design.md:124–127` e `tasks.md:22–23` preveem snapshot aditivo e novas rotas públicas, preservando o contrato existente da API v1 por whitelist. Consumidores afetados: SSR; leitores de snapshot KV/arquivo/DO e `status-client.js`; clientes externos v1 não identificados; leitores RSS/Atom; receptores de webhook; operadores/admin; migradores D1/SQLite; importador/exportador Git. Os espalhamentos atuais em `src/public-model.ts:281–305` confirmam a necessidade da proteção planejada.

ACHADOS NOVOS OU PENDENTES (mais grave primeiro):
Nenhum bloqueante ou importante nas mudanças desta rodada. Os cenários citados são requisitos para implementação; não há `qa-ac-coverage.yaml` na change.