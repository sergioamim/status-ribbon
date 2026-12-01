## ADDED Requirements

### Requirement: Cadastro de modelos
O admin autenticado SHALL criar, editar e remover modelos com nome único, tipo (`OPEN` para abrir incidente, `UPDATE` para atualizar), título (somente `OPEN`), mensagem, estado, impacto sugerido e componentes sugeridos. Mensagem e título SHALL aceitar apenas as variáveis `{{incident_title}}`, `{{component_names}}` e `{{started_at}}`; variável desconhecida SHALL ser recusada ao salvar. Modelos SHALL ser armazenados no banco e SHALL NOT alterar incidentes já publicados.

#### Scenario: Criar modelo
- **WHEN** o admin salva um modelo `OPEN` com estado `INVESTIGATING` e componentes `api`
- **THEN** o modelo aparece na listagem de modelos

#### Scenario: Variável desconhecida
- **WHEN** a mensagem contém `{{customer_name}}`
- **THEN** o salvamento é recusado com erro no campo mensagem

#### Scenario: Nome duplicado
- **WHEN** já existe modelo com o mesmo nome
- **THEN** o salvamento é recusado

#### Scenario: Remoção não afeta incidentes
- **WHEN** um modelo usado antes é removido
- **THEN** os incidentes criados a partir dele permanecem inalterados

### Requirement: Aplicação de modelos
Ao abrir um incidente ou publicar uma atualização, o admin SHALL poder escolher um modelo compatível com o tipo do formulário, que SHALL pré-preencher título, mensagem, estado, impacto e componentes. Aplicar um modelo SHALL NOT publicar nada; o operador revisa e confirma. Componentes do modelo que não existem mais ou estão inativos SHALL ser ignorados com aviso. O estado sugerido SHALL ser respeitado apenas quando permitido pelas regras do ciclo de vida.

#### Scenario: Pré-preenchimento
- **WHEN** o operador escolhe o modelo "Degradação da API" no formulário de abertura
- **THEN** título, mensagem, estado, impacto e componentes do formulário refletem o modelo e nenhum incidente é criado ainda

#### Scenario: Substituição de variáveis
- **WHEN** o modelo contém `{{component_names}}` e o operador selecionou `api` e `web`
- **THEN** a mensagem pré-preenchida contém os nomes desses componentes

#### Scenario: Componente inativo
- **WHEN** o modelo cita um componente que ficou inativo
- **THEN** ele é omitido da seleção e o formulário exibe aviso

#### Scenario: Estado inválido para atualização
- **WHEN** o modelo `UPDATE` sugere um estado que não é transição válida do incidente atual
- **THEN** o estado não é pré-selecionado e o formulário exibe aviso
