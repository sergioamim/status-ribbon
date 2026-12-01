## ADDED Requirements

### Requirement: Feeds RSS 2.0 e Atom
O sistema SHALL servir feeds de incidentes e manutenções em RSS 2.0 (`application/rss+xml; charset=utf-8`) e Atom (`application/atom+xml; charset=utf-8`) em `/feed.rss`, `/feed.atom`, `/components/{slug}/feed.rss` e `/components/{slug}/feed.atom`, sem autenticação. O conteúdo SHALL ser derivado do snapshot público, com no máximo 50 itens, ordenados do mais recente ao mais antigo, XML válido e todo texto escapado.

#### Scenario: Feed global
- **WHEN** `GET /feed.rss` é requisitado
- **THEN** a resposta é 200 com RSS 2.0 válido contendo os itens mais recentes de incidentes e manutenções

#### Scenario: Feed Atom
- **WHEN** `GET /feed.atom` é requisitado
- **THEN** a resposta é 200 com Atom válido (`feed`, `id`, `updated` e `entry` com `id` e `updated`)

#### Scenario: Feed por componente
- **WHEN** `GET /components/api/feed.rss` é requisitado
- **THEN** só aparecem itens cujos componentes afetados incluem `api`

#### Scenario: Componente inexistente ou oculto
- **WHEN** o slug não existe ou o componente está oculto/inativo
- **THEN** a resposta é 404

#### Scenario: Conteúdo escapado
- **WHEN** o título de um incidente contém `<b>&`
- **THEN** o XML contém o texto escapado e continua bem formado

### Requirement: Itens estáveis por atualização e por ponto do ciclo de manutenção
Cada atualização de incidente SHALL gerar um item com identificador estável derivado do id da atualização. Cada evento persistido do ciclo de uma manutenção (agendada, iniciada, concluída, cancelada) SHALL gerar um item com identificador do próprio evento e data de ocorrência registrada. Toda atualização de incidente e todo evento de manutenção publicados SHALL aparecer nos feeds.

#### Scenario: Nova atualização
- **WHEN** um incidente recebe uma segunda atualização
- **THEN** o feed contém o item da primeira e um novo item da segunda, com ids distintos e a primeira inalterada

#### Scenario: Cancelamento publicado
- **WHEN** uma manutenção publicada é cancelada e o snapshot promovido
- **THEN** o feed contém o item `CANCELLED` e a página `/maintenances/{id}` responde 200

#### Scenario: Cancelamento fora da lista viva
- **WHEN** uma manutenção está cancelada
- **THEN** ela não aparece na lista viva de manutenções nem no estado efetivo dos componentes

#### Scenario: Janela transcorrida
- **WHEN** uma manutenção foi concluída diretamente pelo ciclo agendado após o fim da janela
- **THEN** o feed contém os itens iniciada e concluída com as datas de início e fim

#### Scenario: Manutenção concluída
- **WHEN** uma manutenção está `COMPLETED`
- **THEN** o feed contém os itens agendada, iniciada e concluída dessa manutenção

### Requirement: Cache e ETag coerentes com o snapshot
A resposta SHALL incluir `ETag` derivado do caminho, da versão do snapshot e da frescura (mesma fórmula da API v1), `Cache-Control: public, max-age=60, stale-while-revalidate=120` e SHALL responder 304 quando `If-None-Match` coincidir. O ETag SHALL mudar quando mudar a versão do snapshot ou a frescura. As rotas SHALL obedecer ao limite de requisições público.

#### Scenario: Requisição condicional
- **WHEN** o cliente reenvia o ETag recebido e o snapshot não mudou
- **THEN** a resposta é 304 sem corpo

#### Scenario: Passagem para stale sem nova publicação
- **WHEN** com relógio injetado o snapshot passa de `fresh` a `stale` sem nova versão e o cliente reenvia o ETag anterior
- **THEN** o ETag da resposta é diferente e a resposta é 200

#### Scenario: Snapshot novo
- **WHEN** um incidente é criado e o snapshot é promovido
- **THEN** o ETag do feed muda e o novo item aparece

#### Scenario: Sem snapshot
- **WHEN** não há snapshot publicado
- **THEN** o feed é válido e vazio, com `ETag` próprio do estado desconhecido

#### Scenario: Limite excedido
- **WHEN** o IP excede o limite público
- **THEN** a resposta é 429

### Requirement: Descoberta dos feeds
A página pública SHALL declarar os feeds global RSS e Atom em `<link rel="alternate">` no `<head>`, e a navegação do rodapé SHALL oferecer links para eles. Os feeds SHALL ser independentes de qualquer canal de notificação (e-mail, webhook) e estar sempre disponíveis.

#### Scenario: Autodiscovery
- **WHEN** a página inicial é renderizada
- **THEN** o `<head>` contém `link rel="alternate"` com tipos `application/rss+xml` e `application/atom+xml`

#### Scenario: Sem canal de notificação
- **WHEN** nenhum canal de notificação (e-mail, webhook) está configurado
- **THEN** os feeds continuam servidos normalmente
### Requirement: Contrato da API v1 inalterado
As rotas `/api/v1/*` existentes SHALL manter exatamente o conjunto de campos atual. Campos novos do snapshot (ids de atualização, eventos de manutenção, impacto por componente, manutenções canceladas) SHALL NOT aparecer em nenhuma rota v1; respostas que hoje espalham objetos do snapshot SHALL passar a usar listas explícitas de campos.

#### Scenario: Chaves por rota
- **WHEN** cada rota v1 existente é consultada com um snapshot que contém os campos novos
- **THEN** as chaves JSON de cada resposta são idênticas às da versão anterior

#### Scenario: Detalhe de incidente
- **WHEN** o detalhe v1 de um incidente com atualizações que carregam os campos aditivos do snapshot (id de atualização e impacto por componente) é consultado
- **THEN** a resposta não contém `id` de atualização, `events` de manutenção nem `componentImpacts`

#### Scenario: Manutenção cancelada
- **WHEN** existe manutenção cancelada
- **THEN** nenhuma rota v1 de listagem a retorna

#### Scenario: Snapshot novo lido por código anterior
- **WHEN** o leitor anterior de snapshot recebe um snapshot com campos aditivos
- **THEN** ele os ignora sem erro

### Requirement: Histórico de eventos de manutenção
O sistema SHALL persistir um evento por ponto alcançado do ciclo de uma manutenção (`SCHEDULED`, `IN_PROGRESS`, `COMPLETED`, `CANCELLED`) com data de ocorrência, gravado no mesmo batch da mudança de estado e único por manutenção e tipo.

#### Scenario: Repetição sem duplicar
- **WHEN** o mesmo ciclo é reexecutado
- **THEN** não surgem eventos adicionais

#### Scenario: Cancelamento antes do início
- **WHEN** o admin cancela uma manutenção `SCHEDULED`
- **THEN** existem os eventos `SCHEDULED` e `CANCELLED` e nenhum `IN_PROGRESS`

#### Scenario: Cancelamento depois do início
- **WHEN** o admin cancela uma manutenção `IN_PROGRESS`
- **THEN** existem os eventos `SCHEDULED`, `IN_PROGRESS` e `CANCELLED`

### Requirement: Janela transcorrida e backfill dos eventos de manutenção
Uma manutenção `SCHEDULED` cuja janela já terminou quando o ciclo agendado executa SHALL receber, no mesmo batch, os eventos `IN_PROGRESS` (na data de início) e `COMPLETED` (na data de fim), sem alterar a matriz de transições. Manutenções existentes antes da migration SHALL receber eventos derivados do estado atual.

#### Scenario: Janela inteira transcorrida
- **WHEN** o ciclo agendado executa após `ends_at` com a manutenção ainda `SCHEDULED`
- **THEN** a manutenção fica `COMPLETED` e existem eventos `IN_PROGRESS` e `COMPLETED` com `occurred_at` iguais a `starts_at` e `ends_at`

#### Scenario: Backfill de manutenção concluída
- **WHEN** a migration é aplicada a uma manutenção `COMPLETED` existente
- **THEN** existem os eventos `SCHEDULED`, `IN_PROGRESS` e `COMPLETED` com datas `created_at`, `starts_at` e `ends_at`

#### Scenario: Backfill de cancelamento antes do início
- **WHEN** a migration é aplicada a uma manutenção `CANCELLED` cujo audit de cancelamento, em `2026-03-01T09:00:00Z`, registra estado anterior `SCHEDULED`
- **THEN** existem apenas os eventos `SCHEDULED` e `CANCELLED`, este com `occurred_at = 2026-03-01T09:00:00Z`

#### Scenario: Backfill de cancelamento depois do início
- **WHEN** a migration é aplicada a uma manutenção `CANCELLED` cujo audit, em `2026-03-01T09:00:00Z`, registra estado anterior `IN_PROGRESS`
- **THEN** existem os eventos `SCHEDULED`, `IN_PROGRESS` (em `starts_at`) e `CANCELLED` (`occurred_at = 2026-03-01T09:00:00Z`)

#### Scenario: Backfill com audit ilegível
- **WHEN** a manutenção `CANCELLED` tem audit de cancelamento em `2026-03-02T10:00:00Z` com `before_json` ilegível e `updated_at` `2026-03-02T10:00:05Z`
- **THEN** existem apenas `SCHEDULED` e `CANCELLED`, este com `occurred_at = 2026-03-02T10:00:00Z`, sem `IN_PROGRESS` presumido

#### Scenario: Backfill sem audit
- **WHEN** a manutenção `CANCELLED` não tem audit de cancelamento e seu `updated_at` é `2026-03-02T10:00:05Z`
- **THEN** existem apenas `SCHEDULED` e `CANCELLED`, este com `occurred_at = 2026-03-02T10:00:05Z`, sem `IN_PROGRESS` presumido

### Requirement: Snapshot anterior à atualização
Enquanto o snapshot armazenado não contiver os campos aditivos (marcador `schemaRevision`), as rotas de feed SHALL responder 503 com `Retry-After`, e a migration SHALL forçar a republicação do snapshot. Os identificadores dos itens do feed SHALL ser idênticos antes e depois da primeira republicação.

#### Scenario: Snapshot antigo
- **WHEN** o código novo lê um snapshot sem ids de atualização, sem eventos de manutenção e sem o marcador
- **THEN** `/feed.rss` responde 503 com `Retry-After: 60`, enquanto a página pública e a API v1 continuam servindo

#### Scenario: Primeira republicação
- **WHEN** a revisão forçada pela migration é promovida
- **THEN** os feeds respondem 200 e os itens de atualizações e manutenções existentes têm os ids derivados dos ids persistidos, iguais aos de republicações seguintes
