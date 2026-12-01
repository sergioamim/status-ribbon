## ADDED Requirements

### Requirement: Cadastro de destinos no admin
O admin autenticado SHALL cadastrar, editar, ativar/desativar e remover destinos de webhook dos tipos `generic`, `slack`, `discord`, `teams` e `gchat`, com nome, URL HTTPS, filtro de componentes (todos ou alguns) e tipos de evento (`incident.created`, `incident.updated`, `incident.resolved`, `maintenance.scheduled`, `maintenance.started`, `maintenance.completed`, `maintenance.cancelled`). URL e segredo SHALL ser armazenados cifrados.

#### Scenario: Sem sessão
- **WHEN** a API de webhooks é chamada sem sessão de admin
- **THEN** a resposta é 401

### Requirement: Exposição mínima de segredos de webhook
A listagem SHALL mostrar apenas o host da URL e os 4 últimos caracteres do segredo. O segredo do tipo `generic` SHALL ser exibido por inteiro uma única vez, na criação. Criar destino sem chave de cifragem configurada (`STATUS_SECRETS_KEY`, com fallback para `STATUS_TOTP_ENCRYPTION_KEY`) SHALL ser recusado.

#### Scenario: Criação de destino genérico
- **WHEN** o admin cadastra um destino `generic` com URL HTTPS válida
- **THEN** a resposta traz o segredo gerado uma única vez e a listagem posterior mostra apenas host e final do segredo

#### Scenario: Segredo em repouso
- **WHEN** o registro é lido diretamente do banco
- **THEN** URL e segredo não aparecem em texto claro

#### Scenario: Sem chave de cifragem
- **WHEN** nem `STATUS_SECRETS_KEY` nem `STATUS_TOTP_ENCRYPTION_KEY` estão configuradas
- **THEN** o cadastro retorna erro explicando a configuração necessária

### Requirement: Filtros por componente e tipo de evento
Um evento SHALL gerar entrega para um destino somente se o tipo do evento estiver entre os tipos do destino e o destino for "todos os componentes" ou compartilhar ao menos um componente afetado. Eventos com `notifySubscribers` falso SHALL NOT gerar entrega.

#### Scenario: Tipo não assinado
- **WHEN** o destino assina apenas `incident.resolved` e ocorre `incident.created`
- **THEN** nenhuma entrega é criada para ele

#### Scenario: Componente não coincidente
- **WHEN** o destino filtra `web` e o incidente afeta somente `api`
- **THEN** nenhuma entrega é criada

#### Scenario: Evento silencioso
- **WHEN** a atualização tem `notifySubscribers` falso
- **THEN** nenhum destino recebe entrega

### Requirement: Webhook genérico assinado
A entrega `generic` SHALL ser um `POST` JSON versionado (`"version": 1`) com `id`, `type`, `occurredAt`, dados do incidente ou manutenção, componentes e URL da página, e os cabeçalhos `X-Status-Event`, `X-Status-Delivery`, `X-Status-Timestamp` (segundos Unix) e `X-Status-Signature: sha256=<hex>` onde `<hex>` é HMAC-SHA256 do texto `timestamp + "." + corpo` com o segredo do destino.

#### Scenario: Assinatura verificável
- **WHEN** o receptor recalcula HMAC-SHA256 de `timestamp.corpo` com o segredo
- **THEN** o resultado é igual ao valor de `X-Status-Signature`

#### Scenario: Timestamp presente
- **WHEN** a entrega é enviada
- **THEN** `X-Status-Timestamp` contém o instante do envio e muda em cada retentativa, com nova assinatura

#### Scenario: Id estável entre retentativas
- **WHEN** a entrega é reenviada por falha transitória
- **THEN** `X-Status-Delivery` e o `id` do corpo permanecem os mesmos

### Requirement: Formatos nativos de chat
Os tipos `slack`, `discord`, `teams` e `gchat` SHALL receber corpo no formato aceito pelo respectivo serviço, com título, estado, impacto, componentes, mensagem e link da página, no idioma do site, sem cabeçalho de assinatura. Texto vindo do admin SHALL ser escapado conforme o formato.

#### Scenario: Slack
- **WHEN** um incidente é criado e o destino é `slack`
- **THEN** o corpo é um JSON aceito pelo incoming webhook do Slack contendo o título e o link da página

#### Scenario: Discord
- **WHEN** o destino é `discord`
- **THEN** o corpo contém `embeds` com título, descrição e cor conforme o impacto

#### Scenario: Teams e Google Chat
- **WHEN** o destino é `teams` ou `gchat`
- **THEN** o corpo segue o formato do serviço e inclui título, estado e link

#### Scenario: Menção em massa
- **WHEN** a mensagem contém `@everyone`
- **THEN** o payload do Discord desativa menções (`allowed_mentions` vazio)

### Requirement: Proteção contra SSRF
O sistema SHALL aceitar apenas URLs `https:` com host por nome público, sem credenciais, fragmento, porta explícita, IP literal nem sufixos locais (`localhost`, `.local`, `.internal`, `home.arpa`); query SHALL ser permitida. A validação SHALL ocorrer no cadastro e a cada entrega. A política dos probes de monitoramento SHALL permanecer inalterada.

#### Scenario: IP privado
- **WHEN** o admin tenta cadastrar `https://10.0.0.5/hook` ou `https://127.0.0.1/hook`
- **THEN** o cadastro é recusado

#### Scenario: HTTP simples
- **WHEN** a URL usa `http://`
- **THEN** o cadastro é recusado

#### Scenario: Query permitida
- **WHEN** a URL do Google Chat contém `?key=...&token=...`
- **THEN** o cadastro é aceito

#### Scenario: Probes inalterados
- **WHEN** um probe é configurado com query na URL
- **THEN** continua recusado como antes

### Requirement: Entrega segura contra rebind e redirecionamento
No Node, o sistema SHALL resolver o DNS, recusar endereço loopback, privado, link-local ou não público e conectar ao IP resolvido. O sistema SHALL NOT seguir redirecionamentos: qualquer 3xx SHALL ser falha permanente.

#### Scenario: DNS para IP privado
- **WHEN** um host público resolve para `192.168.1.10` no momento da entrega
- **THEN** a entrega falha de forma permanente sem abrir conexão

#### Scenario: Redirecionamento
- **WHEN** o destino responde 302
- **THEN** o sistema não faz a segunda requisição e registra falha permanente

### Requirement: Enviar teste
O admin SHALL poder disparar um evento `test.ping` para um destino. O envio SHALL ser síncrono, não passar pela outbox, não contar para a desativação automática e SHALL devolver status HTTP, duração e classe de erro.

#### Scenario: Teste bem-sucedido
- **WHEN** o admin aciona "enviar teste" e o destino responde 200
- **THEN** a resposta indica sucesso, status 200 e duração

#### Scenario: Teste falho não desativa
- **WHEN** o teste falha 20 vezes
- **THEN** o destino continua ativo

### Requirement: Histórico de entregas
O sistema SHALL guardar as últimas 50 tentativas por destino com data, tipo de evento, status HTTP, duração e classe de erro, sem corpo de resposta nem a URL completa, e o admin SHALL poder consultá-las.

#### Scenario: Retenção
- **WHEN** ocorrem 60 tentativas para um destino
- **THEN** o histórico contém as 50 mais recentes

#### Scenario: Sem dados sensíveis
- **WHEN** o histórico é consultado
- **THEN** a resposta não contém a URL completa, o segredo nem o corpo da resposta do destino

### Requirement: Retentativas e desativação automática
Entregas de webhook SHALL seguir o backoff e a política de falhas permanentes da outbox (`notification-outbox`). Cada tentativa que falha SHALL incrementar `consecutive_failures` do destino e um sucesso SHALL zerá-lo. Ao atingir `STATUS_WEBHOOK_MAX_FAILURES` (padrão 10), o destino SHALL ser desativado com motivo registrado, as entregas pendentes SHALL ser marcadas `skipped` e o admin SHALL exibir o aviso. Reativação SHALL ser manual.

#### Scenario: Desativação
- **WHEN** 10 tentativas consecutivas falham
- **THEN** o destino fica `active = 0` com motivo `consecutive_failures` e as pendentes viram `skipped`

#### Scenario: Sucesso zera o contador
- **WHEN** 9 falhas são seguidas de 1 sucesso
- **THEN** `consecutive_failures` volta a 0

#### Scenario: Reativação manual
- **WHEN** o admin reativa um destino desativado
- **THEN** `active = 1`, o contador é zerado e novos eventos voltam a gerar entregas
