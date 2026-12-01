## MODIFIED Requirements

### Requirement: Itens estáveis por atualização e por ponto do ciclo de manutenção
Cada atualização de incidente SHALL gerar um item com identificador estável derivado do id da atualização. Cada evento persistido do ciclo de uma manutenção (agendada, iniciada, concluída, cancelada) SHALL gerar um item com identificador do próprio evento e data de ocorrência registrada. Toda atualização de incidente e todo evento de manutenção publicados SHALL aparecer nos feeds, **exceto** os marcados como silenciosos (`notifySubscribers` falso, flag definida nesta change), que SHALL NOT aparecer nos feeds mas continuam visíveis na página pública.

#### Scenario: Nova atualização
- **WHEN** um incidente recebe uma segunda atualização
- **THEN** o feed contém o item da primeira e um novo item da segunda, com ids distintos e a primeira inalterada

#### Scenario: Atualização silenciosa fora do feed
- **WHEN** a atualização tem `notifySubscribers` falso e o snapshot é promovido
- **THEN** o feed não contém o item dela e a página de incidentes a mostra

#### Scenario: Histórico anterior à flag
- **WHEN** a migration da flag é aplicada sobre atualizações e manutenções existentes
- **THEN** todos os itens existentes continuam aparecendo nos feeds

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
