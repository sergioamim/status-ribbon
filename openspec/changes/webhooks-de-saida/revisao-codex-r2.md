VEREDITO: REPROVADA

R1 (status por achado):

1 — PARCIAL — `design.md:102–103`, `specs/email-subscribers/spec.md:64–84` e task 2.1a substituem hashes por HMAC regenerável e versão revogável. Porém, o design renova `expiresAt` ao reenviar confirmação, enquanto a spec exige o mesmo token para qualquer reenvio.

2 — RESOLVIDO — `design.md:47`, `specs/email-subscribers/spec.md:45–62` e task 2.1b definem `status_subscriber_messages`, atomicidade com o inscrito, dedupe, lease e retentativas, sem gating de snapshot e permitindo destinatário `PENDING`.

3 — RESOLVIDO — `design.md:48,113`, `specs/notification-outbox/spec.md:138–155`, `specs/status-feeds/spec.md:25–51` e tasks 1.3/1.8/1.12 estabelecem histórico persistido, eventos por etapa e canceladas em `maintenanceDetails`, com cenários antes e depois do início.

4 — PARCIAL — `design.md:39` e task 1.1 concentram todas as tabelas na migration `0010`, resolvendo o problema do migrador e das tabelas ausentes. Ainda há contradição entre ordem fixa, combinações autorizadas de PRs e independência declarada da W4.

5 — PARCIAL — `design.md:44`, `specs/notification-outbox/spec.md:119–136` e task 1.4 acrescentam filtragem e revalidação de visibilidade/publicação. Falta comprovar que o conteúdo congelado efetivamente apareceu em snapshot promovido; as flags atuais não resolvem esse caso.

6 — RESOLVIDO — `design.md:49`, `specs/notification-outbox/spec.md:138–147` e task 1.3 especificam duas transições lógicas no mesmo batch, datas `starts_at`/`ends_at` e repetição idempotente, preservando a matriz existente.

7 — PARCIAL — `design.md:58–59`, `specs/notification-outbox/spec.md:168–192` e task 1.4a definem orçamento externo compartilhado, timeout, prazo, lease e isolamento dos canais. As chamadas D1 continuam fora de um teto agregado comprovável.

8 — PARCIAL — `design.md:97,107` e `specs/email-subscribers/spec.md:117–146` resolvem o POST automático sem `Origin` e a exclusão sem transporte. Entretanto, `proposal.md:9` ainda desativa “todo o recurso”, e a definição de `emailEnabled` na task 1.2 omite a chave exigida pelo design e pela spec.

9 — RESOLVIDO — `design.md:45,105`, `specs/email-subscribers/spec.md:159–183` e tasks 1.1/2.3 estabelecem FKs separadas por canal, cascata, limpeza dos contadores na eliminação e retenção limitada, com cenário de ausência residual preservando entregas de webhook.

10 — RESOLVIDO — `design.md:106`, `specs/email-subscribers/spec.md:227–247` e task 2.3 distinguem 429 por IP de resposta silenciosa por endereço, incluem links de gerência no limite e exigem contadores atômicos e teste concorrente.

11 — RESOLVIDO — `proposal.md:36`, `design.md:113–115`, `specs/status-feeds/spec.md:84–101` e task 1.8a fixam API v1 inalterada e snapshot aditivo. Consumidores identificados: renderização SSR; leitores KV/arquivo/DO e `status-client.js`; clientes externos da API v1, não identificados; leitores RSS/Atom; receptores de webhook; operadores de configuração/admin; migradores D1/SQLite; exportador/importador Git.

12 — RESOLVIDO — `design.md:64–76`, `specs/notification-outbox/spec.md:157–166` e task 1.4 aceitam explicitamente duplicatas residuais, distinguem idempotência por canal e incluem queda após aceitação. A confirmação pendente do PO não constitui achado adicional.

13 — PARCIAL — `design.md:95`, `specs/email-transport/spec.md:36–45` e task 1.7 excluem SMTP e TLS inseguro. Contudo, `proposal.md:35` ainda inclui “transporte SMTP” no impacto de implementação de `server.ts`.

14 — RESOLVIDO — `design.md:128`, requisito “Impacto geral após a resolução” de `specs/incident-lifecycle/spec.md` e tasks 4.2/4.6 mantêm o último impacto geral não operacional e o formato Git existente, com cenário de exportação/importação. A perda do impacto individual no arquivo Git está explicitamente declarada.

ACHADOS NOVOS OU PENDENTES (mais grave primeiro):

- [bloqueante] [spec] `design.md:43–46` e `specs/notification-outbox/spec.md:18–20,119–120` — O payload congelado pode conter texto que nunca foi publicado. Exemplo: um evento congela o título A; antes da promoção, o título é corrigido para B; publica-se uma revisão posterior com B. O gating `>= publication_revision` passa, assim como `published = 1` e a visibilidade, mas o envio continua contendo A. Isso é possível porque `reconcile` em `src/snapshot-publication.ts` publica a revisão mais recente e pode agregar escritas anteriores. A correção da R1 protege flags e componentes, mas ainda não comprova a autorização pública do texto -> Vincular o conteúdo enviável ao conteúdo efetivamente promovido, definir o tratamento de payloads substituídos antes da publicação e acrescentar teste com duas escritas antes de uma única promoção.

- [importante] [spec] `design.md:58`, `specs/notification-outbox/spec.md:168–192` e task 1.4a — O orçamento conta apenas fetches externos. Limitar a passada a 25 entregas não garante o teto de chamadas D1: o padrão existente em `src/push-broadcast.ts` executa claim, leitura do destinatário e persistência do resultado separadamente por entrega, além das consultas da passada. Notificações, push e demais operações podem ultrapassar o limite D1 mesmo respeitando as 40 chamadas externas. O plano Free permite 50 chamadas D1 por invocação; `db.batch()` conta como uma chamada. [Limites oficiais do D1](https://developers.cloudflare.com/d1/platform/limits/) -> Definir orçamento separado para chamadas D1, incluindo o trabalho anterior à drenagem e reserva para finalizar leases/rearmar; especificar agrupamento em batches ou redução adaptativa do lote e testar a contagem agregada.

- [importante] [spec] `specs/email-subscribers/spec.md:71–76` e `design.md:103` — A spec exige links idênticos após reinício/concorrência e o mesmo token em qualquer reenvio. O design determina novo `expiresAt` para confirmação reenviada; como a validade integra o HMAC, esse token necessariamente muda. Também não está definido como a renovação se relaciona com `confirm_expires_at` e a limpeza de pendentes -> Restringir a identidade permanente aos propósitos apropriados e especificar a validade persistida por solicitação de confirmação, sua regeneração em retentativas e a preservação dos links anteriores até seus respectivos prazos, com cenários separados.

- [importante] [spec] `proposal.md:9`, `tasks.md:12` e `specs/email-transport/spec.md:48–56` — O gating ainda tem definições incompatíveis: a proposal desativa todo o recurso sem transporte; o design preserva rotas por token; a task 1.2 calcula `emailEnabled` somente com transporte e remetente; o requisito exige também chave de assinatura. O cenário “Com transporte” igualmente omite essa chave e exige formulário visível -> Uniformizar a condição com transporte, remetente e chave válida; limitar a desativação às operações previstas no design; corrigir a precondição do cenário positivo e acrescentar cenário explícito sem chave.

- [importante] [spec] `design.md:39` e `tasks.md:3,11,52–56` — As ordens autorizadas continuam ambíguas: os artefatos exigem merge W1→W2→W3→W4, mas também declaram W2/W3/W4 independentes e exigem validar W1+W3 e W1+W4. Além disso, a task 4.3 modifica a apresentação em e-mails e webhooks, cujos templates e formatadores são implementados nas tasks 2.4 e 3.4. A existência das tabelas não elimina essas dependências de código -> Fixar uma única matriz de dependências e combinações suportadas. Alinhar a independência declarada da W4 com suas tarefas e com os testes de instalação incremental, preservando a migration única.

- [importante] [spec] `specs/status-feeds/spec.md:54–58`, `design.md:112` e task 1.9 — O ETag deve incluir `freshness`, mas também mudar “se e somente se” mudar `snapshot.version`. No código atual, `withFreshness` em `src/runtime.ts:797–799` altera `fresh` para `stale` apenas pela passagem do tempo, mantendo a versão. Portanto, as duas regras não podem ser satisfeitas simultaneamente -> Alinhar a condição de mudança do ETag com a fórmula escolhida e testar, com relógio injetado, a passagem para `stale` sem nova publicação e o resultado da requisição condicional.

- [importante] [spec] `tasks.md:5` — A validação Node exige SQLite real em memória, mas `SqliteStorageAdapter` em `src/adapters/node-vps/sqlite.ts:52–55` exige `journal_mode = WAL` e rejeita o valor `memory` retornado por `:memory:`. Os testes existentes de `platform-adapters.test.ts` usam arquivos temporários para exercitar esse adapter -> Especificar SQLite real em arquivo temporário com WAL para os testes do runtime Node e do migrador, seguindo o padrão existente.

- [importante] [spec] `proposal.md:35` — O impacto de código ainda prevê transporte SMTP em `src/adapters/node-vps/server.ts`, contrariando a exclusão expressa em proposal, design, spec e tasks -> Remover essa implementação do impacto e descrever a integração Node com o adapter HTTP e o kicker, conforme a decisão já registrada.