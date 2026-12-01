## Context

Esta change é o Nível 1 do benchmark do StatusOK, restrito a recursos de custo zero, sem fila de envio e sem segredos. A decisão anterior (notificações completas numa só change, aprovada pelo Codex na rodada 7) foi dividida em três changes: esta, `webhooks-de-saida` (outbox e webhooks) e `inscritos-por-email` (transporte e inscritos). O texto aprovado das decisões de outbox, e-mail e webhooks, e o histórico das revisões R1 a R7, vivem nessas duas changes.

Estado verificado no código (commit base `main`):

| Tema | Achado |
| --- | --- |
| Estados de incidente | **Já existem**: `INCIDENT_STATES` = INVESTIGATING, IDENTIFIED, MONITORING, RESOLVED (`src/contracts.ts`), com matriz de transições em `src/domain.ts` (`canTransitionIncident`). Nada muda nessa matriz. |
| Impacto | Existe **só no incidente** (`status_incidents.impact`, valores do admin: DEGRADED, PARTIAL_OUTAGE, MAJOR_OUTAGE). `status_incident_components` não tem impacto. **Falta o impacto por componente.** |
| Atualização sem mudar estado | **Não existe**: `transitionIncident` rejeita estado igual (`INVESTIGATING -> INVESTIGATING` não está na matriz). |
| Estado inicial | `createIncident` fixa `INVESTIGATING`. |
| Efeito do incidente no estado do componente | Nenhum. O estado efetivo vem de sinais, override e manutenção (`effectiveState`). Não muda nesta change. |
| Manutenções | `SCHEDULED -> IN_PROGRESS -> COMPLETED` (+ `CANCELLED`). Transições temporais rodam no cron (`advanceTemporalState`, ator `system:cron`). Manutenção não tem tabela de atualizações nem histórico de eventos. |
| Publicação | Toda escrita admin grava `status_audit_log`; o trigger `status_publication_from_audit` (migration 0005) cria linha em `status_snapshot_revisions`; `reconcilePublicSnapshot` constrói e promove o snapshot (KV/arquivo). No Cloudflare isso é serializado pelo Durable Object `StatusPublication`. |
| Rate limit | `underRateLimit` (`src/security.ts`): binding Cloudflare (janelas de 10/60 s) ou contador KV/arquivo de 60 s; falha aberta. Os feeds o reutilizam. |
| Migrador | Node (`SqliteStorageAdapter.migrate`) exige que as migrations aplicadas sejam **prefixo ordenado** dos arquivos do pacote (versão, nome e checksum); D1 também aplica em ordem. Última existente: `0009_status_push_broadcast.sql`. |
| Snapshot | `buildCanonicalSnapshot` exclui manutenções `CANCELLED` (consultas em `src/runtime.ts`) e só publica componentes `visible = 1`. `incidentDetails` e parte de `publicApiPayload` espalham o objeto do incidente/manutenção (`...incident`, `liveEvents(snapshot.maintenances)`). |
| Exportação Git | `serializeIncidentFile` valida `impact` apenas em DEGRADED/PARTIAL_OUTAGE/MAJOR_OUTAGE (`src/admin-content.ts`). |
| Idioma | Público en/pt-BR conforme `brand.locale`; admin em pt-BR. |

## Goals / Non-Goals

**Goals**
- Feeds RSS/Atom corretos e coerentes com o snapshot, nos dois runtimes, sem configuração.
- Ciclo de vida de incidente mais expressivo e modelos para o operador agir mais rápido.
- Compatibilidade do snapshot e da API v1: a API v1 **não muda** (D2).
- Preparar, sem implementar, o histórico de eventos de manutenção que a change `webhooks-de-saida` usará como fonte de eventos.

**Non-Goals**
- Envio ativo de qualquer tipo (e-mail, webhook, SMS, voz), flag de notificação, outbox, cifragem de segredos, SMTP, agendamento de atualizações futuras, mudança no cálculo de estado dos componentes por incidente.

## Decisions

### D0. Uma única migration `0010_status_incident_lifecycle.sql` na W1

O migrador Node e o D1 aplicam migrations em ordem e o Node exige histórico prefixo ordenado. Para que nenhuma PR reordene o histórico, a migration é **única, na W1**, com tudo o que as três capabilities usam; a W2 só adiciona código. Ordem suportada: W1 -> W2 (a W2 depende da W1). Qualquer ajuste de schema descoberto depois exige nova migration `0011+` **nesta** change antes de `webhooks-de-saida`; a numeração das changes seguintes parte de `0011` (webhooks) e `0012` (e-mail) e deve ser reconferida se esta change mudar. O teste de instalação incremental cobre: banco existente + 0010 e W1; W1+W2.

### D1. Histórico de eventos de manutenção

- `status_maintenance_events`: `id`, `maintenance_id`, `kind` (`SCHEDULED|IN_PROGRESS|COMPLETED|CANCELLED`), `occurred_at`. Gravado nos mesmos batches de `createMaintenance`, `cancelMaintenance` e `advanceTemporalState`; é a fonte dos itens de manutenção do feed e do `PublicMaintenance.events`. `UNIQUE(maintenance_id, kind)` + `INSERT OR IGNORE` torna a repetição idempotente. Backfill da migration: um evento `SCHEDULED` (em `created_at`) e, conforme o estado atual, `IN_PROGRESS` (em `starts_at`) e `COMPLETED` (em `ends_at`) para manutenções `IN_PROGRESS`/`COMPLETED`. Para `CANCELLED`, o estado atual não distingue cancelamento antes e depois do início; a reconstrução usa o `status_audit_log` (`action = 'maintenance.cancelled'`, `before_json.state`, gravado em `cancelMaintenance`): `before = IN_PROGRESS` gera `SCHEDULED`, `IN_PROGRESS` (em `starts_at`) e `CANCELLED` (em `occurred_at` do audit); `before = SCHEDULED` gera `SCHEDULED` e `CANCELLED` (em `occurred_at` do audit). Casos não comprovados nunca criam `IN_PROGRESS`: (a) **audit presente com `before_json` ilegível ou sem `state`**: `SCHEDULED` e `CANCELLED`, este na `occurred_at` do audit (data disponível); (b) **audit ausente**: `SCHEDULED` e `CANCELLED`, este em `status_maintenances.updated_at` (coluna real do schema, atualizada por `cancelMaintenance` no cancelamento).
- **`advanceTemporalState` com janela inteira transcorrida**: se uma manutenção ainda `SCHEDULED` já passou de `ends_at` (cron parado), hoje a matriz rejeita `SCHEDULED -> COMPLETED` e ela ficaria presa. Passa a ser tratada como duas transições lógicas **no mesmo batch**: `SCHEDULED -> IN_PROGRESS` (evento em `starts_at`) e `IN_PROGRESS -> COMPLETED` (evento em `ends_at`), cada uma validada por `canTransitionMaintenance`; a matriz **não muda**. Repetição não duplica.
- `seedIncidentFiles`, `seedStatusConfig` e importações não gravam eventos de manutenção novos (o backfill da migration cobre o histórico).
- A coluna de flag de notificação nesses eventos **não existe aqui**: é adicionada pela change `webhooks-de-saida`.

### D2. Feeds e contrato público (API v1 inalterada)

- Feeds são renderizados a partir do **snapshot público**. ETag = `"{path}:{snapshot.version}:{freshness}"` (igual à fórmula da API v1); **muda quando muda a versão OU a frescura** (`withFreshness` passa `fresh` -> `stale` só com o tempo, mantendo a versão; então o ETag muda nessa passagem e uma requisição condicional com o ETag antigo recebe 200); `Cache-Control: public, max-age=60, stale-while-revalidate=120`. Rotas: `/feed.rss`, `/feed.atom`, `/components/{slug}/feed.rss|atom`. Itens: um por atualização de incidente e um por **evento de manutenção** (`status_maintenance_events`), ids estáveis, 50 itens. Nesta change todos os itens publicados aparecem (o conceito de atualização "silenciosa" nasce em `webhooks-de-saida`).
- **Snapshot** (aditivo): `PublicIncidentUpdate.id`; `PublicMaintenance.events?: Array<{ id, kind, occurredAt }>`; `PublicIncident.componentImpacts?` (W2). **Manutenções `CANCELLED` publicadas passam a existir em `maintenanceDetails`** (página de detalhe `/maintenances/{id}` e feed) mas **não** em `maintenances` (lista viva), **nem** no cálculo de estado efetivo (a exclusão atual em `runtime.ts` permanece). `sanitizePublicSnapshot` preserva os campos novos.
- **API v1: contrato por rota inalterado**. Nenhum campo novo aparece em nenhuma rota `/api/v1/*`. Como `incidentDetails` e `liveEvents(snapshot.maintenances)` espalham objetos, eles passam a usar **listas explícitas de campos** (whitelist). Testes de compatibilidade fixam as chaves JSON de cada rota existente.
- **Inventário de consumidores**: (1) renderização pública SSR (`view.tsx`, `public-*.tsx`); (2) leitores do snapshot em KV/arquivo (`loadSnapshot`, `FileSnapshotCache`, Durable Object, `status-client.js`); (3) clientes HTTP da API v1 (externos, **não identificados**; protegidos pela whitelist e testes); (4) leitores RSS/Atom (novos, externos); (5) operadores (config, painel admin); (6) migradores D1/SQLite (`wrangler d1 migrations`, `SqliteStorageAdapter.migrate`); (7) exportador/importador Git (`serializeIncidentFile`, seed). Compatibilidade de rollback: versão anterior do código lendo snapshot novo ignora campos desconhecidos (conferir `sanitizePublicSnapshot`/leitores com teste).
- **Código novo lendo snapshot antigo** (`currentSnapshot` em `src/worker.tsx` reutiliza o snapshot armazenado, sem ids de atualização nem `events`): `buildCanonicalSnapshot` grava o marcador aditivo `schemaRevision: 2`. A migration `0010` insere no `status_audit_log` uma linha com `action='snapshot.republish'`, `entity_type='seed'`, `entity_id='0010'`, `actor='migration'` (o trigger só dispara para os `entity_type` listados na `0005`, e `seed` é um deles), que pelo trigger `status_publication_from_audit` cria uma revisão e **força a republicação** pelo mecanismo existente; no Node o seed/boot também chama `reconcilePublicSnapshot` quando o snapshot armazenado não tem o marcador. Até a primeira republicação, as rotas de feed respondem `503` com `Retry-After: 60` (nunca um feed incompleto ou com ids instáveis); a página pública e a API v1 continuam servindo o snapshot antigo. Os ids dos itens do feed derivam de ids persistidos (id da atualização, id do evento de manutenção), portanto são idênticos antes e depois da republicação.

### D3. Ciclo de vida do incidente (só o que falta)

- `status_incident_components.impact` (backfill = impacto do incidente).
- **Impacto geral persistido**: `status_incidents.impact` = maior impacto entre componentes **não** `OPERATIONAL`. Quando uma atualização deixa **todos** os componentes `OPERATIONAL` (só permitido junto da resolução; com incidente aberto é recusado), o impacto geral **permanece o último impacto não operacional registrado** (valor persistido não é reescrito). Resultado: `impact` continua sempre DEGRADED/PARTIAL_OUTAGE/MAJOR_OUTAGE, o formato de exportação Git (`serializeIncidentFile`) **não muda** e continua válido. O impacto por componente **não** faz parte do arquivo Git; na importação, cada componente herda o impacto do incidente. Teste de ida e volta: incidente resolvido com todos os componentes `OPERATIONAL` -> exportar -> importar -> impacto, estado e componentes iguais.
- - **Formato de `componentImpacts`**: objeto `{ "<slug>": "OPERATIONAL|DEGRADED|PARTIAL_OUTAGE|MAJOR_OUTAGE" }`. **Precedência**: se `componentImpacts` vier, ele define o conjunto de componentes e o impacto de cada um, e `componentSlugs`/`impact` legados são ignorados se coerentes e rejeitados com erro de campo se contradisserem (slug fora do mapa, ou `impact` diferente do maior impacto do mapa). Sem `componentImpacts`, a entrada antiga (`impact` único + `componentSlugs`) vale e aplica o mesmo impacto a todos. Em `createIncident`, `OPERATIONAL` não é aceito.
- **`POST /admin/api/incidents/{id}/updates`**: payload `{ message, occurredAt?, state?, componentImpacts? }`. `state` omitido mantém o estado atual (atualização sem troca de estado); `componentImpacts` omitido mantém os impactos atuais; se vier, substitui o conjunto inteiro e **precisa ter ao menos uma entrada, inclusive na resolução** (mapa vazio é rejeitado com erro de campo). **Resolver e alterar impactos ocorrem no mesmo `db.batch`** (transição, atualização, impactos por componente, impacto geral persistido e auditoria). A validação prévia (matriz, ordem cronológica, "ao menos um não operacional" salvo resolução) dá o erro amigável, mas **a precondição é checada de novo na própria escrita**, como `transitionIncident` já faz com `UPDATE` condicional (`WHERE id = ? AND state = <estado lido> AND <última atualização> <= occurredAt`): a atualização, os componentes e a auditoria só entram no batch se o `UPDATE` condicional afetar uma linha (as inserções dependentes são condicionadas ao sucesso dele, por exemplo `INSERT ... SELECT ... WHERE changes() > 0` ou verificação do resultado e reversão do batch). Uma rejeição, inclusive por corrida com `/transitions` ou outra `/updates`, não deixa efeito nenhum. `/transitions` continua como hoje. `createIncident` aceita `initialState` (`INVESTIGATING|IDENTIFIED|MONITORING`) e `componentImpacts`.
- **Compatibilidade durante a W1 (escritores legados)**: `status_incident_components.impact` é **nullable sem default** e a leitura usa `COALESCE(component.impact, incident.impact)`. Assim `createIncident`, `updateIncidentDetails` (`src/runtime.ts`) e `seedIncidentFiles` (`src/admin-content.ts`), que na W1 seguem inserindo vínculos sem a coluna, continuam funcionando e o impacto efetivo é o do incidente; a W2 passa a gravar o impacto explicitamente. Rollback da W2 para a W1 também é seguro. Matriz de transições **inalterada**; reabrir `RESOLVED` fora de escopo.
- A página pública e os feeds mostram o impacto por componente quando houver.

### D4. Modelos

`status_incident_templates` (`id`, `name` único, `kind` `OPEN|UPDATE`, `title?`, `message`, `state`, `impact?`, `component_slugs` JSON). Aplicar = pré-preenchimento no admin, nunca publica sozinho. Variáveis permitidas: `{{incident_title}}`, `{{component_names}}`, `{{started_at}}`; desconhecida rejeitada ao salvar; componentes inexistentes ignorados com aviso.

## Migration (aditiva, uma só)

| Arquivo | Conteúdo |
| --- | --- |
| `0010_status_incident_lifecycle.sql` | `status_maintenance_events` (+ backfill), `status_incident_templates`; coluna `impact` **nullable, sem default** em `status_incident_components` (backfill = impacto do incidente; leitura com fallback, D3) |

Roda em D1 e SQLite do Node. Nenhuma remoção ou reescrita de dado.

## Risks / Trade-offs

- **Snapshot cresce** de forma aditiva e pequena; leitor antigo deve ignorá-lo (teste).
- **Manutenção cancelada passa a ser publicada** na página de detalhe e no feed: comportamento novo, coberto por cenário.
- **Atomicidade em `advanceTemporalState`**: evento e mudança de estado no mesmo `batch`.
- **Backfill de impacto e de eventos de manutenção**: aditivo, testado em D1 e SQLite.
- **Numeração das migrations seguintes** depende desta (`0010`): `webhooks-de-saida` usa `0011` e `inscritos-por-email` usa `0012`.
- **Sem rollback para versão anterior à `0010`.** No Node, `SqliteStorageAdapter.migrate` (`src/adapters/node-vps/sqlite.ts`) rejeita banco com migration aplicada desconhecida para o pacote ("Applied SQLite migrations differ from packaged history"); no D1 o histórico também não retrocede. A recuperação é **corrigir para a frente** ou **restaurar o backup feito antes de migrar**. O repositório **não tem backup automático**: só orientação manual no README ("Use an SQLite-aware backup or stop the service...", "validate against a backup or a staging copy first"). Por isso o backup antes de migrar vira passo do runbook, documentado nas docs e tasks do PR 1 (W1).

## Migration Plan

1. W1 aplica a `0010` e sobe eventos de manutenção, campos aditivos do snapshot, whitelist da API v1 e feeds.
2. W2 não tem migration; entrega ciclo de vida e modelos.
3. Instalações existentes: feeds ficam disponíveis; nada mais muda visivelmente até o admin usar os novos recursos.

## Perguntas em aberto para o PO

## Decisões adotadas (confirmadas pelo usuário ao aprovar a spec)

Não há pergunta pendente nesta change. As duas decisões abaixo estão adotadas, com o comportamento já descrito nas specs; o usuário as confirma ao aprovar a spec:

- **Impacto após resolver**: ao resolver com todos os componentes `OPERATIONAL`, o impacto geral persistido permanece o último impacto não operacional; o formato Git não muda (D3; requisito "Impacto geral após a resolução").
- **Manutenção cancelada publicada** no detalhe `/maintenances/{id}` e no feed, mas fora da lista viva e do estado efetivo (D2; cenários "Cancelamento publicado" e "Cancelamento fora da lista viva").

As demais perguntas da change original migraram para `webhooks-de-saida` (duplicatas, limite de entrega) e `inscritos-por-email` (provedor, LGPD, limite de inscritos, idioma, consentimento, chave de assinatura, SMS).
