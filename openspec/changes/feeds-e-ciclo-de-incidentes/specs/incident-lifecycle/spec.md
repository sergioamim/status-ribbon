## ADDED Requirements

### Requirement: Estados de incidente existentes permanecem inalterados
O sistema SHALL manter os estados `INVESTIGATING`, `IDENTIFIED`, `MONITORING` e `RESOLVED` e a matriz de transições atual. Esta change SHALL NOT alterar essa matriz nem permitir reabrir um incidente `RESOLVED`.

#### Scenario: Matriz atual
- **WHEN** se tenta a transição `RESOLVED -> INVESTIGATING`
- **THEN** a operação é recusada com `INVALID_INCIDENT_TRANSITION`

#### Scenario: Transição existente
- **WHEN** um incidente `INVESTIGATING` recebe transição para `IDENTIFIED`
- **THEN** a transição é aceita como hoje

### Requirement: Impacto por componente
O sistema SHALL registrar um impacto por componente afetado (`OPERATIONAL`, `DEGRADED`, `PARTIAL_OUTAGE`, `MAJOR_OUTAGE`). O impacto geral do incidente SHALL ser o maior impacto entre os componentes não `OPERATIONAL` e SHALL ser persistido. Enquanto o incidente estiver aberto, ao menos um componente SHALL ter impacto diferente de `OPERATIONAL`.

#### Scenario: Impacto distinto por componente
- **WHEN** o admin abre um incidente com `api = MAJOR_OUTAGE` e `web = DEGRADED`
- **THEN** o incidente tem impacto geral `MAJOR_OUTAGE` e a página mostra o impacto de cada componente

#### Scenario: Recuperação parcial
- **WHEN** uma atualização marca `web = OPERATIONAL` e `api` segue `PARTIAL_OUTAGE`
- **THEN** o impacto geral passa a `PARTIAL_OUTAGE`

#### Scenario: Todos operacionais com incidente aberto
- **WHEN** uma atualização deixa todos os componentes `OPERATIONAL` sem resolver
- **THEN** a operação é recusada com erro de campo

### Requirement: Impacto geral após a resolução
Ao resolver com todos os componentes `OPERATIONAL`, o impacto geral SHALL permanecer o último impacto não operacional registrado, e o formato de exportação Git SHALL continuar válido. Entradas antigas com um único `impact` e `componentSlugs` SHALL continuar válidas.

#### Scenario: Resolvido com todos operacionais
- **WHEN** a atualização resolve o incidente e deixa todos os componentes `OPERATIONAL`
- **THEN** o impacto geral persistido continua sendo o último impacto não operacional e nunca `OPERATIONAL`

#### Scenario: Ida e volta com exportação Git
- **WHEN** esse incidente resolvido é exportado e importado
- **THEN** a exportação é válida no formato atual e a importação reproduz impacto geral, estado e componentes

### Requirement: Compatibilidade e efeito do impacto por componente
Entradas antigas SHALL aplicar o mesmo impacto a todos os componentes. Dados anteriores à migration SHALL receber como impacto de cada componente o impacto do incidente. O estado efetivo dos componentes (sinais, override, manutenção) SHALL NOT mudar por causa do incidente.

#### Scenario: Compatibilidade de entrada
- **WHEN** a API recebe `impact: "DEGRADED"` e `componentSlugs: ["api","web"]`
- **THEN** ambos os componentes ficam com `DEGRADED`

#### Scenario: Backfill
- **WHEN** a migration é aplicada a um incidente existente com impacto `PARTIAL_OUTAGE` e 2 componentes
- **THEN** ambos os componentes ficam com impacto `PARTIAL_OUTAGE`

#### Scenario: Estado efetivo do componente intacto
- **WHEN** um incidente declara `api = MAJOR_OUTAGE` mas o sinal automático da `api` é `OPERATIONAL`
- **THEN** o estado efetivo da `api` continua `OPERATIONAL`

### Requirement: Atualização sem troca de estado
O sistema SHALL permitir publicar uma atualização de mensagem em incidente aberto mantendo o mesmo estado, com data e ator. O endpoint de transição existente SHALL continuar disponível. A atualização SHALL respeitar a regra de ordem cronológica atual (não anterior à última atualização).

#### Scenario: Mesma etapa
- **WHEN** um incidente `MONITORING` recebe atualização de mensagem mantendo `MONITORING`
- **THEN** é criada uma atualização com stage `MONITORING` e o estado do incidente não muda

#### Scenario: Incidente resolvido
- **WHEN** se tenta publicar atualização sem troca de estado em incidente `RESOLVED`
- **THEN** a operação é recusada

#### Scenario: Ordem cronológica
- **WHEN** a data informada é anterior à última atualização
- **THEN** a operação é recusada com `STALE_INCIDENT_TRANSITION`

### Requirement: Estado inicial na abertura
A criação de incidente SHALL aceitar estado inicial `INVESTIGATING` (padrão), `IDENTIFIED` ou `MONITORING`, e SHALL recusar `RESOLVED`. A primeira atualização SHALL refletir o estado escolhido.

#### Scenario: Aberto já identificado
- **WHEN** o admin abre um incidente com estado inicial `IDENTIFIED`
- **THEN** o incidente e sua atualização inicial têm estado `IDENTIFIED`

#### Scenario: Padrão
- **WHEN** a requisição omite o estado inicial
- **THEN** o incidente é criado `INVESTIGATING`

#### Scenario: Inicial resolvido
- **WHEN** o estado inicial é `RESOLVED`
- **THEN** a criação é recusada com erro de campo

### Requirement: Contrato de componentImpacts
`componentImpacts` SHALL ser um mapa de slug para impacto com ao menos uma entrada (inclusive na resolução) e, quando presente, SHALL definir o conjunto de componentes e seus impactos, prevalecendo sobre `componentSlugs` e `impact` legados (contradição SHALL ser recusada com erro de campo).

#### Scenario: Precedência
- **WHEN** a criação recebe `componentImpacts = { api: MAJOR_OUTAGE }` e `componentSlugs = ["web"]`
- **THEN** a operação é recusada com erro de campo e nada é gravado

### Requirement: Atomicidade da atualização
`POST /admin/api/incidents/{id}/updates` SHALL aceitar `message`, `occurredAt?`, `state?` e `componentImpacts?`. Resolver e alterar impactos SHALL ocorrer no mesmo batch, com a precondição de estado e data checada na própria escrita; uma rejeição SHALL NOT deixar escrita parcial.

#### Scenario: Resolver e alterar impactos juntos
- **WHEN** a atualização informa `state = RESOLVED` e `componentImpacts` com todos `OPERATIONAL`
- **THEN** estado, atualização, impactos por componente e auditoria são gravados no mesmo batch

#### Scenario: Rejeição sem escrita parcial
- **WHEN** a mesma atualização é recusada por data anterior à última atualização
- **THEN** estado, impactos e atualizações do incidente permanecem idênticos aos de antes

#### Scenario: Escritores legados na primeira wave
- **WHEN** com apenas a W1 aplicada se cria, edita e importa por Git um incidente
- **THEN** o impacto de cada componente lido é o do incidente e, após a atualização para a W2, os mesmos dados continuam válidos

#### Scenario: Mapa vazio na resolução
- **WHEN** a atualização informa `{state: "RESOLVED", componentImpacts: {}}`
- **THEN** a operação é recusada com erro de campo e estado, impactos e atualizações permanecem idênticos aos de antes

#### Scenario: Corrida entre updates e transitions
- **WHEN** `/updates` e `/transitions` disputam o mesmo incidente e a precondição de estado ou data da perdedora deixa de valer na escrita
- **THEN** a operação rejeitada não grava atualização, componentes, impactos nem auditoria, e o incidente reflete apenas a operação vencedora
