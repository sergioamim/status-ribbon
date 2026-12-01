## ADDED Requirements

### Requirement: Porta de transporte de e-mail
O sistema SHALL acessar o envio de e-mail somente por uma porta `EmailTransport` que aceite uma mensagem (destinatário, remetente, assunto, texto, HTML, cabeçalhos, chave de idempotência) e devolva um resultado `sent`, `retry` (transitório, com atraso opcional) ou `reject` (permanente).

#### Scenario: Resultado transitório
- **WHEN** o adapter devolve `retry` com `retryAfterSeconds = 90`
- **THEN** a entrega é reagendada para pelo menos 90 s depois

#### Scenario: Troca de adapter sem mudar o núcleo
- **WHEN** os testes substituem o transporte por um fake que implementa a porta
- **THEN** o fluxo de entrega funciona sem alterar código do núcleo

### Requirement: Classes de rejeição do transporte
Um resultado `reject` SHALL ser classificado como `recipient_rejected` (bounce, endereço inválido ou suprimido, erro que se refere ao destinatário) ou `config_error` (401/403, remetente ou domínio não verificado, `invalid_idempotent_request`, payload inválido). O núcleo SHALL NOT depender de um provedor específico.

#### Scenario: Classe presente no resultado
- **WHEN** o adapter devolve `reject` por endereço inválido
- **THEN** o resultado traz a classe `recipient_rejected`

#### Scenario: Classe de configuração
- **WHEN** o adapter devolve `reject` por credencial inválida
- **THEN** o resultado traz a classe `config_error`

### Requirement: Classificação de erros do preset postmark
No preset `postmark`, o `ErrorCode` 406 (destinatário inativo ou suprimido) SHALL ser `recipient_rejected`; o `ErrorCode` 300 SHALL ser `recipient_rejected` somente quando a mensagem indicar explicitamente endereço inválido no campo To; qualquer 300 ambíguo ou referente a payload SHALL ser `config_error`.

#### Scenario: Postmark 300 com destinatário inválido
- **WHEN** o servidor HTTP de teste responde `422` com `Content-Type: application/json` e corpo `{"ErrorCode":300,"Message":"Invalid 'To' address: 'x@'."}` e a resposta atravessa o adapter
- **THEN** o resultado é `reject` de classe `recipient_rejected`; numa entrega de notificação a inscrito `ACTIVE` incrementa o contador de rejeições, e numa confirmação a inscrito `PENDING` vale a regra de apagar o `PENDING` sem contador

#### Scenario: Postmark 300 com payload inválido
- **WHEN** o servidor responde `422` com corpo `{"ErrorCode":300,"Message":"Invalid 'HtmlBody' ..."}` (ou mensagem ambígua)
- **THEN** o resultado é `reject` de classe `config_error` e o contador de rejeições não aumenta

#### Scenario: Postmark 406
- **WHEN** o servidor responde `422` com corpo `{"ErrorCode":406,"Message":"Inactive recipient"}`
- **THEN** o resultado é `reject` de classe `recipient_rejected`

### Requirement: Adapter HTTP
O sistema SHALL fornecer um adapter HTTP que funcione no Cloudflare Workers e no Node, com presets `resend` (exemplo principal) e `postmark` (alternativa) e um modo `http` genérico. O endpoint SHALL ser HTTPS, o adapter SHALL NOT seguir redirecionamentos e SHALL enviar a chave de idempotência como `Idempotency-Key` nos presets `resend` e `http`. O preset `postmark` SHALL NOT enviar o cabeçalho `Idempotency-Key` (a API não suporta deduplicação).

#### Scenario: Envio bem-sucedido
- **WHEN** o provedor responde 200 com um id de mensagem
- **THEN** o resultado é `sent` com esse `providerId`

#### Scenario: Endpoint não HTTPS
- **WHEN** a configuração informa um endpoint `http://`
- **THEN** o transporte é tratado como não configurado

### Requirement: Mapeamento de respostas HTTP
Respostas 2xx SHALL mapear para `sent`, 408/429/5xx e erros de rede para `retry` e 401 e 403 para `reject` de classe `config_error`, erros que se referem ao destinatário para `reject` de classe `recipient_rejected` e demais 4xx para `reject` de classe `config_error` (conservador: não elimina inscrito).

#### Scenario: Limite do provedor
- **WHEN** o provedor responde 429 com `Retry-After: 30`
- **THEN** o resultado é `retry` com `retryAfterSeconds = 30`

#### Scenario: Destinatário inválido
- **WHEN** o provedor responde 422 indicando endereço de destinatário inválido
- **THEN** o resultado é `reject` de classe `recipient_rejected`

#### Scenario: Credencial inválida
- **WHEN** o provedor responde 401 ou 403
- **THEN** o resultado é `reject` de classe `config_error`

#### Scenario: Remetente não verificado
- **WHEN** o provedor responde 403 indicando domínio ou remetente não verificado
- **THEN** o resultado é `reject` de classe `config_error`

### Requirement: Discriminador de 409 do preset resend
No preset `resend`, um 409 cujo corpo JSON tenha `name = "concurrent_idempotent_requests"` SHALL mapear para `retry`; `name = "invalid_idempotent_request"` SHALL mapear para `reject` de classe `config_error` com log sanitizado; qualquer outro 409 (nome desconhecido, corpo ausente ou malformado) SHALL seguir a regra dos demais 4xx (`config_error`).

#### Scenario: 409 por requisição concorrente
- **WHEN** o servidor HTTP de teste responde `409` com `Content-Type: application/json` e corpo `{"name":"concurrent_idempotent_requests","statusCode":409}` e a resposta atravessa o adapter
- **THEN** o resultado é `retry`

#### Scenario: 409 por conflito de payload
- **WHEN** o servidor responde `409` com corpo `{"name":"invalid_idempotent_request","statusCode":409}`
- **THEN** o resultado é `reject` de classe `config_error` e o log contém apenas id da entrega e o nome do erro, sem e-mail nem corpo

#### Scenario: 409 desconhecido ou malformado
- **WHEN** o servidor responde `409` com `name` desconhecido, corpo vazio ou JSON inválido
- **THEN** o resultado é `reject` de classe `config_error`, como os demais 4xx

### Requirement: SMTP fora do escopo
O sistema SHALL NOT incluir adapter SMTP, dependência SMTP nem configuração `STATUS_SMTP_URL` nesta entrega. A porta `EmailTransport` SHALL permitir adicioná-lo futuramente sem alterar o núcleo.

#### Scenario: Sem configuração SMTP
- **WHEN** `STATUS_SMTP_URL` está definida no ambiente
- **THEN** a variável é ignorada e o transporte depende apenas de `STATUS_EMAIL_PROVIDER`

#### Scenario: Bundle sem dependência extra
- **WHEN** o `package.json` é inspecionado após a change
- **THEN** não há biblioteca SMTP entre as dependências

### Requirement: Configuração e gating do recurso
`emailEnabled` SHALL ser verdadeiro somente com transporte válido, remetente (`STATUS_EMAIL_FROM`) e chave de assinatura de links válida. Somente as ações de **envio** dependem de `emailEnabled`: o formulário de inscrição na página, `GET/POST /subscribe`, a criação de entregas de e-mail (fan-out) e o envio de e-mails e de mensagens de inscrição. Quando falso, o sistema SHALL ocultar o bloco de inscrição, responder 404 em `GET/POST /subscribe` e não criar entregas de e-mail.

#### Scenario: Sem transporte
- **WHEN** nenhuma configuração de e-mail está presente
- **THEN** a página pública não contém formulário de inscrição e `GET /subscribe` responde 404

#### Scenario: Com transporte, remetente e chave
- **WHEN** transporte, remetente e chave de assinatura válidos estão configurados
- **THEN** a página pública exibe o formulário de inscrição

#### Scenario: Sem chave de assinatura
- **WHEN** transporte e remetente estão configurados mas não há chave de assinatura
- **THEN** o formulário não aparece, `GET/POST /subscribe` responde 404 e o admin informa a chave ausente

#### Scenario: Remetente ausente
- **WHEN** há chave de API mas `STATUS_EMAIL_FROM` está vazio
- **THEN** o recurso permanece desativado e o admin informa o motivo

### Requirement: O que continua disponível sem e-mail
Com `emailEnabled` falso, as rotas por token e a aba "Inscritos" do admin (listar, buscar, remover, revogar links e ver instruções) SHALL continuar disponíveis.

#### Scenario: Aba Inscritos sem transporte
- **WHEN** `emailEnabled` é falso e o admin abre a aba "Inscritos"
- **THEN** ele vê as instruções de configuração, lista e busca inscritos existentes e consegue removê-los

#### Scenario: Eventos continuam sem e-mail
- **WHEN** um incidente é criado sem transporte configurado
- **THEN** o evento é gravado, o feed o inclui e nenhuma entrega de e-mail é criada

### Requirement: Rotas por token independem do transporte
As rotas por token (confirmar, gerenciar, descadastrar) SHALL continuar disponíveis para registros existentes enquanto houver chave de assinatura, e o admin SHALL mostrar instruções de configuração quando não houver transporte (a aba "Inscritos" não é desativada). Feeds e webhooks SHALL continuar funcionando.

#### Scenario: Exclusão sem transporte
- **WHEN** o transporte é removido e um inscrito existente aciona seu link de descadastro
- **THEN** o registro é apagado normalmente

### Requirement: Classificação de falhas de e-mail e pausa por erro de configuração
O sistema SHALL classificar as falhas do transporte de e-mail em `recipient_rejected`, `config_error` e `transient`. Somente `recipient_rejected` SHALL contar para as 3 rejeições que apagam o inscrito. Falha de rede, 408, 429 e 5xx SHALL ser `transient` e seguir o backoff da outbox (`webhooks-de-saida`).

#### Scenario: Três rejeições do destinatário removem
- **WHEN** três entregas consecutivas ao mesmo inscrito falham como `recipient_rejected`
- **THEN** o inscrito é apagado

### Requirement: Efeito de config_error e pausa do e-mail
`config_error` SHALL marcar a entrega (ou mensagem de inscrição) como `failed` sem retentativa, registrar log sanitizado, exibir no admin o alerta "transporte de e-mail com erro de configuração" e pausar a drenagem de e-mail (entregas **e** mensagens de inscrição) até a configuração do transporte mudar ou passar `STATUS_EMAIL_PAUSE_MINUTES` (padrão 15), preservando as entregas pendentes. `transient` SHALL seguir o backoff.

#### Scenario: 401 e 403 não removem inscritos
- **WHEN** o transporte responde 401 e depois 403 a entregas de vários inscritos
- **THEN** nenhum inscrito é apagado e a drenagem de e-mail é pausada

#### Scenario: 409 de payload não remove inscrito
- **WHEN** o provedor responde 409 `invalid_idempotent_request`
- **THEN** a entrega fica `failed`, o inscrito permanece e a classe registrada é `config_error`

#### Scenario: Pausa preserva a fila
- **WHEN** a drenagem de e-mail está pausada por erro de configuração e existem 100 entregas pendentes
- **THEN** nenhuma delas é tentada nem consumida e continuam `pending`

#### Scenario: Retomada por mudança de configuração
- **WHEN** a configuração do transporte muda durante a pausa
- **THEN** a drenagem de e-mail volta a rodar na passada seguinte

#### Scenario: Correção só do reply-to
- **WHEN** durante a pausa apenas o reply-to do transporte é corrigido
- **THEN** a impressão digital da configuração muda e a drenagem de e-mail retoma na passada seguinte

#### Scenario: Retomada por prazo
- **WHEN** passam 15 minutos sem mudança de configuração
- **THEN** a drenagem tenta de novo e, se o erro persistir, pausa outra vez

#### Scenario: Alerta no admin
- **WHEN** ocorre `config_error`
- **THEN** o estado das notificações no admin informa `emailConfigError` com o motivo sanitizado

### Requirement: Impressão digital da configuração e estado no admin
A configuração do transporte SHALL ser identificada por uma impressão digital HMAC não reversível de todos os parâmetros efetivos (provedor, remetente, reply-to, endpoint, chave de API e demais opções). O estado de notificações do admin SHALL informar `emailConfigured` e `emailConfigError`.

#### Scenario: Estado sem erro
- **WHEN** o transporte está configurado e não houve `config_error`
- **THEN** o estado informa `emailConfigured` verdadeiro e nenhum `emailConfigError`

### Requirement: Idempotência do e-mail por provedor
O adapter SHALL enviar a chave de idempotência (`Idempotency-Key`, exceto no preset `postmark`) no formato `delivery_id.link_version.key_id.hash(remetente/reply-to)` para entregas, onde `key_id` é um identificador não secreto da chave de assinatura (os 8 primeiros hex do SHA-256 da chave derivada). Com a mesma versão de link, o corpo final e a chave SHALL ser idênticos entre retentativas. O preset `postmark` e provedores sem suporte SHALL NOT prometer deduplicação.

#### Scenario: Mesma versão entre tentativas
- **WHEN** a retentativa ocorre sem mudança de versão do link nem de configuração
- **THEN** o corpo final e a chave de idempotência (inclusive `key_id`) são idênticos aos da tentativa anterior

#### Scenario: Rotação da chave entre tentativas
- **WHEN** a primeira tentativa falha e a chave de assinatura é rotacionada antes da retentativa
- **THEN** a retentativa usa links assinados com a nova chave e um `key_id` diferente na chave de idempotência

#### Scenario: Remetente alterado
- **WHEN** o remetente ou o reply-to muda entre tentativas
- **THEN** a chave de idempotência muda

#### Scenario: Provedor sem deduplicação
- **WHEN** o provedor é o preset `postmark`
- **THEN** o cabeçalho `Idempotency-Key` não é enviado, nenhuma deduplicação é prometida e a documentação informa a possibilidade de duplicata

### Requirement: Chave de idempotência das mensagens de inscrição
As mensagens de inscrição SHALL usar a chave `message_id.link_version.key_id.hash(remetente/reply-to)`, com a versão do link atual a cada tentativa, e a mesma regra de envio do cabeçalho por provedor.

#### Scenario: Chave da mensagem
- **WHEN** a confirmação é retentada sem mudança de versão
- **THEN** a chave de idempotência é idêntica à da tentativa anterior

### Requirement: Pendentes enquanto o e-mail está desativado
Quando `emailEnabled` for falso, o drenador SHALL manter entregas de e-mail e mensagens de inscrição em `pending`, sem enviar e sem consumir tentativa, como na pausa por erro de configuração. A expiração SHALL continuar valendo: entregas viram `failed` com `content_expired` (7 dias) e mensagens viram `failed` com `message_expired` ao passar `expires_at` (48 h).

#### Scenario: Pendentes preservadas
- **WHEN** `emailEnabled` fica falso com 100 entregas e 5 mensagens de inscrição pendentes
- **THEN** nenhuma é tentada, `attempts` não muda e todas continuam `pending`

#### Scenario: Retomada
- **WHEN** `emailEnabled` volta a ser verdadeiro antes da expiração
- **THEN** as pendentes são enviadas nas passadas seguintes

#### Scenario: Expiração do conteúdo
- **WHEN** passam 7 dias com `emailEnabled` falso
- **THEN** as entregas pendentes ficam `failed` com `content_expired`

#### Scenario: Expiração da mensagem de inscrição
- **WHEN** passam 48 horas com `emailEnabled` falso e uma confirmação pendente
- **THEN** a mensagem fica `failed` com `message_expired` e o inscrito `PENDING` é apagado pela limpeza de pendentes expirados
