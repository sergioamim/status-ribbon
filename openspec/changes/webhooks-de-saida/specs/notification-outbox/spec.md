## ADDED Requirements

### Requirement: Evento transacional de notificação
O sistema SHALL gravar um evento de notificação na mesma transação que grava o fato gerador: criação de incidente, atualização de incidente (inclusive resolução) e transição de manutenção (agendada, iniciada, concluída, cancelada), esta última a partir do histórico persistido de eventos da manutenção (change `feeds-e-ciclo-de-incidentes`). O identificador do evento SHALL ser determinístico e a gravação SHALL ser idempotente.

#### Scenario: Evento gravado junto com o incidente
- **WHEN** o admin cria um incidente com `notifySubscribers` verdadeiro
- **THEN** existem, após o commit, a linha do incidente, a atualização inicial e um evento `incident_update:{id}` com `notify = 1`

#### Scenario: Falha na transação não deixa evento órfão
- **WHEN** o `batch` de criação do incidente falha antes do commit
- **THEN** nenhum evento de notificação existe para esse incidente

#### Scenario: Reprocessar o mesmo fato não duplica o evento
- **WHEN** a gravação do evento `maintenance_event:{id}` é executada duas vezes
- **THEN** existe uma única linha de evento com esse id

### Requirement: Evento só com metadados
O evento SHALL guardar apenas metadados transacionais (tipo, id do fato, revisão de publicação, flag) e SHALL NOT guardar texto.

#### Scenario: Evento sem texto
- **WHEN** um evento é gravado para uma atualização com mensagem
- **THEN** a linha do evento não contém título nem mensagem

### Requirement: Dados semeados e importados nunca notificam
O sistema SHALL NOT gravar eventos de notificação ao semear incidentes a partir de arquivos Git, ao semear configuração de componentes, ao importar dados ou ao aplicar migrations. O histórico existente antes da migration SHALL NOT gerar eventos de notificação e SHALL continuar visível nos feeds.

#### Scenario: Seed Git não cria evento
- **WHEN** a inicialização do Node semeia 3 incidentes a partir de `content/incidents`
- **THEN** a tabela de eventos de notificação permanece sem novas linhas

#### Scenario: Histórico anterior não notifica
- **WHEN** a migration da outbox é aplicada sobre um banco com incidentes, atualizações e manutenções existentes
- **THEN** nenhum evento de notificação é criado e as atualizações existentes continuam aparecendo nos feeds

### Requirement: Flag de notificação aplicada de forma uniforme
Cada atualização de incidente e cada manutenção SHALL ter a flag `notifySubscribers`, com padrão verdadeiro. Quando falsa, o sistema SHALL NOT criar entregas para o evento (em nenhum canal) e SHALL omitir o item dos feeds; a atualização SHALL continuar visível na página pública. O snapshot SHALL expor `PublicIncidentUpdate.silent?` e `PublicMaintenance.events[].silent?` de forma aditiva, sem aparecer em nenhuma rota da API v1.

#### Scenario: Atualização silenciosa
- **WHEN** o admin publica uma atualização com `notifySubscribers` falso
- **THEN** o evento fica com `notify = 0`, nenhuma entrega é criada, o item não aparece nos feeds e a atualização aparece na página de incidentes

#### Scenario: Padrão ligado
- **WHEN** uma requisição de atualização omite `notifySubscribers`
- **THEN** a atualização é gravada com `notify_subscribers = 1`

#### Scenario: Resolução notifica
- **WHEN** o incidente é resolvido com `notifySubscribers` verdadeiro
- **THEN** é criado evento de notificação do tipo resolução

#### Scenario: Manutenção silenciosa
- **WHEN** o admin cria manutenção com `notifySubscribers` falso
- **THEN** nenhuma notificação é gerada para agendada, iniciada ou concluída dessa manutenção e os itens dela não aparecem nos feeds

#### Scenario: Eventos temporais herdam a flag da manutenção
- **WHEN** o ciclo agendado inicia e conclui uma manutenção cuja flag `notify_subscribers` é verdadeira (ou falsa)
- **THEN** os eventos `IN_PROGRESS` e `COMPLETED` copiam o valor de `status_maintenances.notify_subscribers`

#### Scenario: Cancelamento silencioso
- **WHEN** o admin cancela uma manutenção notificável informando `notifySubscribers` falso
- **THEN** o evento `CANCELLED` fica com `notify = 0`, nenhuma entrega é criada e o item não aparece nos feeds, enquanto os eventos anteriores permanecem inalterados

#### Scenario: Cancelamento sem flag na requisição
- **WHEN** o cancelamento omite `notifySubscribers`
- **THEN** o evento `CANCELLED` usa a flag da própria manutenção

#### Scenario: API v1 não expõe a flag
- **WHEN** as rotas `/api/v1/*` são consultadas com atualização silenciosa existente
- **THEN** nenhuma resposta contém `silent`

### Requirement: Flag de notificar nos formulários e contratos
Os formulários de abertura, atualização e manutenção do admin e as respectivas APIs SHALL expor `notifySubscribers`, padrão ligado, e o admin SHALL indicar quando não haverá canal de notificação ativo (nenhum destino de webhook ativo), sem bloquear a publicação.

#### Scenario: Padrão no formulário
- **WHEN** o formulário de atualização é aberto
- **THEN** a opção "Notificar (webhooks e feed)" vem marcada

#### Scenario: Sem canais
- **WHEN** não há destinos de webhook ativos
- **THEN** o admin exibe aviso informativo e a publicação ocorre normalmente

### Requirement: Fan-out e dedupe por destinatário
O drenador SHALL materializar entregas a partir de eventos com `notify = 1`, uma por destino ativo que case com os componentes e tipos do evento. A chave `(evento, canal, destinatário)` SHALL ser única. O mecanismo SHALL permitir que outros canais (como e-mail, na change `inscritos-por-email`) acrescentem destinatários sem alterar o núcleo. Destinos cadastrados depois da criação do evento SHALL NOT receber esse evento.

#### Scenario: Reexecução do fan-out
- **WHEN** o fan-out do mesmo evento roda duas vezes
- **THEN** cada destino que casa tem exatamente uma entrega

#### Scenario: Destino posterior
- **WHEN** um destino é cadastrado depois de o evento ser criado
- **THEN** nenhuma entrega é criada para ele nesse evento

#### Scenario: Filtro por componente
- **WHEN** o evento afeta apenas o componente `api` e o destino acompanha apenas `web`
- **THEN** não existe entrega para esse destino

### Requirement: Componentes e localização do fato no fan-out
Os componentes do evento (`component_slugs`) SHALL ser todos os componentes vinculados ao fato e públicos no momento do fan-out, independentemente do impacto. O fato SHALL ser localizado no snapshot promovido (incidente em `incidentDetails`/lista viva; manutenção, inclusive cancelada, em `maintenanceDetails`).

#### Scenario: Componentes do evento independem do impacto
- **WHEN** um incidente vincula `api` (impacto `MAJOR_OUTAGE`) e `web` (impacto `OPERATIONAL` na resolução) e o evento é de resolução
- **THEN** `component_slugs` contém `api` e `web` e o destino filtrado em `web` recebe a resolução

#### Scenario: Manutenção cancelada no fan-out
- **WHEN** o evento é `maintenance.cancelled` de uma manutenção fora da lista viva
- **THEN** o fan-out localiza o fato em `maintenanceDetails` do snapshot promovido e cria as entregas

### Requirement: Conteúdo gerado no fan-out e compartilhado
Quando a revisão do evento for promovida, o fan-out SHALL renderizar o corpo uma única vez por evento, formato de canal (`webhook_generic`, `slack`, `discord`, `teams`, `gchat`) e idioma, a partir do snapshot promovido e somente com os componentes públicos naquele momento, e SHALL gravá-lo no mesmo batch que cria as entregas, antes de qualquer tentativa. As retentativas SHALL reenviar esse mesmo corpo.

#### Scenario: Edição antes da promoção
- **WHEN** o título é corrigido de A para B antes de qualquer promoção e a revisão com B é promovida
- **THEN** o corpo gerado contém B e nenhuma entrega contém A

#### Scenario: Duas escritas antes de uma promoção
- **WHEN** duas atualizações U1 e U2 são gravadas e apenas uma revisão posterior às duas é promovida
- **THEN** cada evento gera corpo com o texto da própria atualização presente no snapshot promovido

#### Scenario: Corpo compartilhado
- **WHEN** 50 destinos do mesmo tipo casam com o mesmo evento no mesmo idioma
- **THEN** existe um único corpo para o evento, formato e idioma

#### Scenario: Componente oculto no fan-out
- **WHEN** o incidente afeta `api` (visível) e `interno` (oculto) no momento do fan-out
- **THEN** o corpo cita apenas `api`

#### Scenario: Sem dado sensível
- **WHEN** o armazenamento do conteúdo é inspecionado
- **THEN** não há URL de destino, segredo nem dado pessoal

### Requirement: Conteúdo sem dado sensível e com placeholders por canal
O corpo gerado SHALL NOT conter dado pessoal, URL de destino nem segredo. O formato do conteúdo SHALL admitir placeholders que o canal resolve a cada tentativa (usado pelo e-mail, não pelos webhooks).

#### Scenario: Placeholder preservado
- **WHEN** um canal define um placeholder no corpo
- **THEN** o corpo persistido o mantém literal e a resolução ocorre apenas no envio

### Requirement: Mudanças posteriores não afetam o conteúdo gerado
Se o fato não estiver no snapshot promovido, estiver despublicado, silencioso ou sem componente público, o fan-out SHALL concluir o evento sem entregas. Mudanças posteriores (texto, ocultação, troca de componentes) SHALL NOT afetar o conteúdo já gerado; isso é uma limitação aceita.

#### Scenario: Fato ausente ou despublicado no fan-out
- **WHEN** o fato do evento não aparece no snapshot promovido ou está despublicado
- **THEN** o evento termina sem entregas

#### Scenario: Mudança posterior não altera o corpo
- **WHEN** o título é editado e um componente é ocultado depois do fan-out
- **THEN** a retentativa reenvia o corpo original (limitação aceita)

### Requirement: Persistência anterior ao envio e queda após aceite
O sistema SHALL persistir o corpo e as entregas antes da primeira tentativa. Se o processo cair depois de o destino aceitar e antes de gravar o resultado, a recuperação SHALL reenviar o mesmo corpo persistido com o mesmo identificador de entrega, sem renderizar de novo.

#### Scenario: Queda após o aceite com snapshot alterado
- **WHEN** o destino aceita a mensagem, o processo cai antes de gravar `sent`, o snapshot é promovido com outro título e o lease vence
- **THEN** a recuperação reenvia o corpo original com o mesmo `X-Status-Delivery`

### Requirement: Barreira mínima antes de cada envio
Antes de CADA envio individual, o sistema SHALL consultar o banco e marcar a entrega `skipped` se o destinatário não existir mais ou não estiver habilitado (webhook ativo) ou se o fato tiver sido despublicado ou apagado. A ocultação parcial de componentes depois do fan-out SHALL NOT fazer parte da barreira. Um envio já iniciado SHALL terminar.

#### Scenario: Revogação depois do início da passada
- **WHEN** um lote de 10 entregas foi reivindicado e o destino da sétima é desativado antes do início do envio dela
- **THEN** a sétima entrega vira `skipped` e nenhuma requisição é feita para ela

#### Scenario: Despublicação com promoção pendente
- **WHEN** o fato passa a `published = 0` e a revisão correspondente ainda não foi promovida
- **THEN** as entregas ainda não iniciadas viram `skipped`

#### Scenario: Webhook desativado
- **WHEN** o webhook é desativado antes do início do envio
- **THEN** a entrega vira `skipped`

#### Scenario: Ocultação parcial não bloqueia
- **WHEN** um dos dois componentes do corpo é ocultado depois do fan-out
- **THEN** a entrega ainda é enviada (limitação aceita)

#### Scenario: Envio já iniciado
- **WHEN** o destino é removido enquanto o envio dele já está em andamento
- **THEN** o envio termina e nenhuma retentativa posterior ocorre

### Requirement: Retenção do conteúdo gerado
O sistema SHALL apagar o conteúdo de um evento quando todas as entregas dele chegarem a estado final ou após `STATUS_NOTIFY_CONTENT_RETENTION_DAYS` (padrão 7), o que ocorrer primeiro; entregas ainda pendentes nesse prazo SHALL ficar `failed` com classe `content_expired`. Remover um destino SHALL apagar suas entregas sem afetar o conteúdo compartilhado.

#### Scenario: Todas as entregas finais
- **WHEN** a última entrega do evento chega a `sent`
- **THEN** o conteúdo do evento é apagado

#### Scenario: Prazo de retenção
- **WHEN** 7 dias passam e ainda há entregas pendentes
- **THEN** o conteúdo é apagado e as pendentes ficam `failed` com `content_expired`

#### Scenario: Remoção do destino
- **WHEN** um destino com entrega pendente é removido
- **THEN** a entrega dele não existe mais e o conteúdo compartilhado permanece para os demais

### Requirement: Lote fixo e tempos de envio
O drenador SHALL processar no máximo `STATUS_NOTIFY_BATCH_SIZE` entregas por passada (padrão 10; faixa válida 1 a 20, valor fora da faixa rejeitado na inicialização com erro claro), reivindicando em ondas do tamanho da concorrência (máximo 5) imediatamente antes do envio, com timeout de 10 s por envio e lease de 90 s.

#### Scenario: Lote fixo
- **WHEN** existem 120 entregas devidas e o lote padrão é 10
- **THEN** cada passada tenta no máximo 10 e rearma a próxima

#### Scenario: Valor fora da faixa
- **WHEN** `STATUS_NOTIFY_BATCH_SIZE` é 0, 21 ou não numérico
- **THEN** a inicialização falha com erro claro indicando a faixa 1 a 20

#### Scenario: Destino lento no lote máximo
- **WHEN** o lote é 20, a concorrência é 5 e cada envio leva o timeout de 10 s
- **THEN** a reivindicação ocorre em ondas de 5 e nenhuma entrega ainda não iniciada tem lease vencido antes de seu envio começar

#### Scenario: Destino que não responde
- **WHEN** o destino não responde
- **THEN** o envio é abortado em 10 s como falha transitória, antes do vencimento do lease

#### Scenario: Falha de um canal
- **WHEN** a drenagem do push lança erro
- **THEN** as notificações ainda são drenadas e o rearme considera os dois canais

#### Scenario: Probes e push inalterados
- **WHEN** o ciclo agendado executa
- **THEN** probes, rollups e o drenador de push se comportam como antes desta change

### Requirement: Persistência do resultado condicional ao lease
A persistência do resultado SHALL ser condicional ao `lease_id` vigente e ao lease não vencido (`WHERE id = ? AND lease_id = ? AND lease_expires_at > agora`); se a condição falhar, o resultado SHALL ser descartado e registrado em log. O drenador SHALL rearmar o alarme ou o kicker quando sobrar trabalho. A falha de drenar um canal SHALL NOT impedir drenar nem rearmar o outro. Esta change SHALL NOT alterar probes, rollups, a execução de probes nem o drenador de push.

#### Scenario: Duas invocações concorrentes
- **WHEN** duas invocações drenam ao mesmo tempo e o lease de uma entrega vence durante um envio lento
- **THEN** apenas a invocação com o `lease_id` vigente persiste o resultado e a outra descarta o seu e registra em log

#### Scenario: Lease vencido sem nova reivindicação
- **WHEN** o lease de uma entrega vence durante o envio e nenhuma outra invocação a reivindicou, em D1 e em SQLite com WAL
- **THEN** o resultado não é gravado (condição `lease_expires_at > agora` falha), um log sanitizado registra o descarte e a entrega volta a ser elegível

#### Scenario: Lease vencido com duas invocações concorrentes
- **WHEN** o lease vence e duas invocações concorrentes tentam gravar, uma delas já com nova reivindicação, em D1 e em SQLite com WAL
- **THEN** apenas a invocação com o `lease_id` vigente e não vencido grava; a outra descarta e registra em log

#### Scenario: Resultado com lease vencido
- **WHEN** o envio termina depois do vencimento do lease e a entrega foi reivindicada por outra passada
- **THEN** o resultado não é gravado e um log sanitizado registra o descarte

### Requirement: Entrega só depois da publicação do snapshot
Uma entrega SHALL ser enviada somente depois de existir uma revisão de snapshot promovida igual ou posterior à revisão registrada no evento.

#### Scenario: Snapshot ainda pendente
- **WHEN** o evento existe mas sua revisão de snapshot ainda não foi promovida
- **THEN** o drenador não envia nenhuma entrega desse evento

#### Scenario: Snapshot promovido
- **WHEN** a revisão do evento é promovida
- **THEN** a próxima passada do drenador envia as entregas pendentes do evento

### Requirement: Drenagem imediata com cron como rede de segurança
Após publicar o snapshot, o sistema SHALL acionar a drenagem sem esperar o ciclo de 5 minutos: no Cloudflare por alarme do Durable Object de publicação; no Node por um disparador em processo com execução única por vez. O ciclo agendado SHALL também drenar a outbox. Cada passada SHALL respeitar o lote fixo configurado e rearmar-se enquanto houver entregas devidas.

#### Scenario: Latência sem cron
- **WHEN** um incidente é criado e a revisão é promovida, com destino fake e relógio injetado, sem executar o ciclo agendado
- **THEN** a primeira tentativa de envio ocorre em até 10 segundos simulados

#### Scenario: Alarme perdido
- **WHEN** existe entrega vencida e nenhum alarme ou disparador ativo, e o ciclo agendado executa
- **THEN** a entrega é enviada nessa execução

#### Scenario: Lote limitado
- **WHEN** existem 120 entregas devidas e o lote é 10
- **THEN** cada passada tenta no máximo 10 e rearma a próxima enquanto restarem pendentes

#### Scenario: Execução única
- **WHEN** duas passadas do drenador iniciam ao mesmo tempo
- **THEN** nenhuma entrega é tentada por ambas (lease exclusivo de 90 s por entrega)

### Requirement: Retentativas com backoff
Falhas transitórias (erro de rede, timeout, 408, 429, 5xx) SHALL ser reagendadas com atraso de 30 s, 2 min, 10 min, 1 h e 6 h, respeitando `Retry-After` limitado a 6 h, até 6 tentativas; depois a entrega SHALL ficar `failed`. Falhas permanentes (resposta 3xx, 4xx diferente de 408 e 429, ou violação da política de rede do destino) SHALL ir direto a `failed` sem retentativa.

#### Scenario: Falha transitória
- **WHEN** o destino responde 503 na primeira tentativa
- **THEN** a entrega continua `pending` com `next_attempt_at` 30 s depois e `attempts = 1`

#### Scenario: Esgotamento
- **WHEN** a sexta tentativa falha com erro transitório
- **THEN** a entrega fica `failed`

#### Scenario: Falha permanente
- **WHEN** o destino responde 410
- **THEN** a entrega fica `failed` com `attempts = 1`

#### Scenario: Retry-After
- **WHEN** a resposta 429 traz `Retry-After: 120`
- **THEN** `next_attempt_at` é pelo menos 120 s depois

### Requirement: Observabilidade operacional da fila
O admin SHALL exibir contagem de entregas pendentes e falhas recentes por canal. O estado SHALL ser extensível a outros canais. Logs SHALL NOT conter URLs de webhook, segredos nem dados pessoais.

#### Scenario: Estado da fila
- **WHEN** o admin consulta o estado das notificações com 4 entregas pendentes e 1 falha de webhook
- **THEN** a resposta informa 4 pendentes e 1 falha no canal `webhook`

#### Scenario: Log sem dado sensível
- **WHEN** uma entrega de webhook falha
- **THEN** o log estruturado contém id da entrega e classe do erro, e não contém a URL do destino

### Requirement: Entrega pelo menos uma vez com idempotência por canal
O sistema SHALL tratar a entrega como pelo menos uma vez e SHALL NOT prometer ausência de duplicatas. Uma duplicata residual quando o processo cai depois do aceite pelo destino e antes de gravar `sent` SHALL ser aceitável. O webhook genérico SHALL enviar identificador estável em toda retentativa (`X-Status-Delivery` e `id` do corpo).

#### Scenario: Queda após aceitação
- **WHEN** o destino aceita a mensagem e o processo cai antes de gravar `sent`, e o lease vence
- **THEN** a entrega é reenviada com o mesmo corpo persistido e o mesmo `X-Status-Delivery`

#### Scenario: Canal sem deduplicação
- **WHEN** o destino é Slack, Discord, Teams ou Google Chat
- **THEN** nenhum identificador de idempotência é prometido e a documentação do canal informa a possibilidade de duplicata

### Requirement: Claim de entregas compatível com os adapters
A drenagem SHALL reivindicar entregas por `UPDATE` com `lease_id` num `db.batch` e lê-las por `lease_id` na consulta seguinte (sem ampliar o contrato do adapter de armazenamento), e persistir resultados em `db.batch`.

#### Scenario: Claim compatível com os dois adapters
- **WHEN** o claim de entregas executa em SQLite real em arquivo com WAL e em D1
- **THEN** as entregas reivindicadas são lidas por `lease_id` na consulta seguinte, sem depender de linhas retornadas pelo batch, com o mesmo resultado nos dois
