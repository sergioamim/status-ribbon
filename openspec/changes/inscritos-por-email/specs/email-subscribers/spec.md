## ADDED Requirements

### Requirement: Formulário público de inscrição
Quando o cadastro estiver ativo (transporte, remetente e chave de assinatura configurados), a página pública SHALL oferecer um formulário (funcional sem JavaScript) com e-mail, escolha entre todos os componentes ou alguns, e o texto de consentimento. O envio SHALL validar `Origin`, normalizar o e-mail e SHALL NOT revelar se o endereço já existe: a resposta SHALL ser a mesma para endereço novo, pendente ou ativo.

#### Scenario: Inscrição nova
- **WHEN** um visitante envia um e-mail válido e escolhe os componentes `web` e `api`
- **THEN** é criado, na mesma transação, um inscrito `PENDING` com esses componentes e `consented_at` preenchido e uma mensagem de confirmação na fila de mensagens de inscrição

#### Scenario: Resposta idêntica para endereço existente
- **WHEN** o e-mail já está `ACTIVE`
- **THEN** a resposta HTTP é igual à de endereço novo e o dono recebe apenas um link de gerenciar

#### Scenario: E-mail inválido
- **WHEN** o e-mail não passa na validação (sem `@`, maior que 254 caracteres)
- **THEN** a resposta é 400 com mensagem de campo e nada é gravado

#### Scenario: Componente inexistente ou oculto
- **WHEN** a lista de componentes contém um slug inativo ou oculto
- **THEN** a inscrição é recusada com erro de campo e nada é gravado

### Requirement: Double opt-in com link que expira
Um inscrito `PENDING` SHALL só passar a `ACTIVE` ao abrir o link de confirmação, que SHALL expirar em 48 horas (configurável). Inscritos `PENDING` com token expirado SHALL ser apagados pelo ciclo agendado. Inscritos `PENDING` SHALL NOT receber notificações.

#### Scenario: Confirmação válida
- **WHEN** o visitante abre o link de confirmação dentro do prazo
- **THEN** o inscrito vira `ACTIVE`, `confirmed_at` é gravado e a confirmação repetida não reativa o inscrito nem altera `confirmed_at`

#### Scenario: Link expirado
- **WHEN** o link é aberto 49 horas depois
- **THEN** a resposta informa expiração, o inscrito permanece `PENDING` e nenhuma notificação é enviada a ele

#### Scenario: Limpeza de pendentes
- **WHEN** o ciclo agendado executa e há inscrito `PENDING` com token expirado
- **THEN** o registro é apagado

#### Scenario: Confirmação repetida
- **WHEN** o link é aberto duas vezes, inclusive de forma concorrente
- **THEN** ambas as respostas indicam sucesso e o inscrito fica `ACTIVE` uma única vez

#### Scenario: Token inválido
- **WHEN** o link tem assinatura inválida, versão antiga ou inscrito inexistente
- **THEN** a resposta é 404 sem indicar o motivo

### Requirement: Fila transacional de mensagens de inscrição
O sistema SHALL enfileirar confirmações e reenvios de link de gerência numa fila própria gravada na mesma transação que cria ou atualiza o inscrito, drenada com os mesmos retentativa, backoff e lease das notificações, sem depender de revisão de snapshot e sem exigir inscrito `ACTIVE`. A fila SHALL NOT armazenar tokens nem `link_version` (vale a versão atual a cada tentativa). Se o inscrito for apagado, suas mensagens pendentes SHALL desaparecer.

#### Scenario: Atomicidade
- **WHEN** a gravação da mensagem falha durante a inscrição
- **THEN** o inscrito também não existe

#### Scenario: Envio a pendente sem snapshot
- **WHEN** existe mensagem de confirmação pendente e nenhuma revisão de snapshot foi promovida
- **THEN** a mensagem é enviada ao inscrito `PENDING`

#### Scenario: Rejeição do destinatário na confirmação
- **WHEN** o envio da confirmação a um inscrito `PENDING` falha como `recipient_rejected`
- **THEN** o inscrito `PENDING` e a mensagem são apagados imediatamente, sem passar pelo contador de 3 rejeições, os contadores de abuso do endereço são apagados e `status_audit_log` registra `subscriber.removed` com o id interno e sem o e-mail

#### Scenario: Rejeição no reenvio de link de gerência
- **WHEN** o envio do link de gerência a um inscrito `ACTIVE` falha como `recipient_rejected`
- **THEN** `permanent_failures` do inscrito aumenta em 1 e ele só é apagado na terceira rejeição consecutiva

#### Scenario: Remoção sem chave de assinatura
- **WHEN** não há chave de assinatura e o admin remove um inscrito pela aba "Inscritos"
- **THEN** o registro é apagado e os contadores de abuso do endereço expiram em até 48 h, em vez de serem apagados na hora

#### Scenario: Retentativa
- **WHEN** o transporte falha de forma transitória no envio da confirmação
- **THEN** a mensagem é reagendada com o backoff padrão

### Requirement: Dedupe e expiração das mensagens de inscrição
A fila SHALL deduplicar solicitações do mesmo tipo para o mesmo inscrito feitas dentro da janela de dedupe (padrão 10 minutos, `STATUS_SUBSCRIBE_DEDUPE_MINUTES`). Um clique deduplicado SHALL NOT consumir o limite por endereço. Cada mensagem SHALL ter `expires_at` (criação mais `STATUS_SUBSCRIBE_CONFIRM_TTL_HOURS`, padrão 48 h).

#### Scenario: Clique repetido
- **WHEN** o formulário é enviado duas vezes para o mesmo endereço com 2 minutos de intervalo (janela de 10 minutos)
- **THEN** existe uma única mensagem de confirmação e o contador por endereço aumentou apenas 1

### Requirement: Links assinados e regeneráveis
Os links de confirmar, gerenciar e descadastrar SHALL ser tokens assinados por HMAC (propósito, id do inscrito, versão do link e, na confirmação, validade) com chave derivada por HKDF de `STATUS_SECRETS_KEY` (64 hex, sem fallback para `STATUS_TOTP_ENCRYPTION_KEY`), sem que o token seja persistido. Links de gerenciar e descadastrar SHALL ter identidade permanente: sem expiração e válidos enquanto o inscrito existir e a versão coincidir.

#### Scenario: Propósito separado
- **WHEN** o token de descadastro é usado na rota de confirmação
- **THEN** a resposta é 404

#### Scenario: Reinício e concorrência de gerência
- **WHEN** dois e-mails com links de gerenciar para o mesmo inscrito são gerados em paralelo e o processo reinicia entre eles
- **THEN** ambos os links são válidos e idênticos

### Requirement: Reenvio e revogação de links
Reenviar um link de gerenciar ou descadastrar SHALL gerar o mesmo token (não invalida e-mails anteriores); incrementar a versão do link do inscrito SHALL invalidar todos os links anteriores. Sem chave configurada o recurso SHALL ficar desativado.

#### Scenario: Reenvio mantém links antigos
- **WHEN** um inscrito ativo se inscreve de novo e recebe o link de gerência
- **THEN** o link novo é igual ao anterior e o anterior continua funcionando

#### Scenario: Revogação
- **WHEN** o admin revoga os links de um inscrito
- **THEN** links de e-mails antigos retornam 404 e os e-mails seguintes, inclusive retentativas de entregas pendentes, trazem links da nova versão

#### Scenario: Sem chave
- **WHEN** nenhuma chave de assinatura está configurada
- **THEN** o cadastro de inscritos permanece desativado

### Requirement: Validade do link de confirmação por solicitação
A validade do link de confirmação SHALL ser persistida por solicitação na mensagem de confirmação (criação mais 48 horas, configurável). Uma retentativa da mesma mensagem SHALL regenerar o mesmo token; um novo pedido SHALL gerar nova mensagem com novo prazo e novo token, e links anteriores SHALL permanecer válidos até o próprio vencimento. O prazo de limpeza de inscritos `PENDING` SHALL ser o maior prazo entre os pedidos.

#### Scenario: Retentativa da mesma mensagem
- **WHEN** o envio da confirmação falha e a mesma mensagem é retentada
- **THEN** o link enviado é idêntico ao da tentativa anterior

#### Scenario: Novo pedido
- **WHEN** o visitante se inscreve de novo fora da janela de dedupe de 10 minutos, 24 horas depois
- **THEN** o novo e-mail traz um token diferente com prazo contado de novo e o link anterior continua válido até seu vencimento

#### Scenario: Link anterior vencido
- **WHEN** o primeiro link é aberto após seu prazo e o segundo ainda está dentro do prazo
- **THEN** o primeiro responde expirado e o segundo confirma a inscrição

#### Scenario: Limpeza respeita o último prazo
- **WHEN** o ciclo agendado executa depois do vencimento do primeiro pedido mas antes do vencimento do último
- **THEN** o inscrito `PENDING` não é apagado

### Requirement: Notificações por e-mail
O sistema SHALL enviar e-mail aos inscritos `ACTIVE` cujo filtro case com os componentes do evento, para: incidente criado, cada atualização com `notifySubscribers`, resolução, manutenção agendada, iniciada, concluída e cancelada. O e-mail SHALL ter versão texto e HTML no idioma gravado na inscrição e escapar todo conteúdo vindo do admin.

#### Scenario: Incidente criado
- **WHEN** um incidente notificável afeta `api` e há 2 inscritos ativos em `api` e 1 em `web`
- **THEN** exatamente 2 e-mails são enviados, um a cada inscrito de `api`

#### Scenario: Inscrito em todos
- **WHEN** um inscrito tem `all_components = 1`
- **THEN** recebe o evento de qualquer componente

#### Scenario: Links de gerenciar e descadastrar
- **WHEN** qualquer e-mail de notificação é enviado
- **THEN** o corpo texto e o HTML contêm links de gerenciar preferências e de descadastrar

#### Scenario: Cabeçalhos de descadastro
- **WHEN** qualquer e-mail de notificação é enviado
- **THEN** a mensagem contém `List-Unsubscribe` com URL HTTPS do descadastro e `List-Unsubscribe-Post: List-Unsubscribe=One-Click`

#### Scenario: Conteúdo malicioso
- **WHEN** a mensagem da atualização contém `<script>`
- **THEN** o HTML do e-mail contém o texto escapado e nenhum elemento `script`

#### Scenario: Atualização silenciosa
- **WHEN** a atualização tem `notifySubscribers` falso
- **THEN** nenhum e-mail é enviado

### Requirement: Descadastro de um clique
`POST` na URL de descadastro com corpo `List-Unsubscribe=One-Click` SHALL apagar o inscrito imediatamente, autenticado apenas pelo token e sem exigir cabeçalho `Origin`. As demais requisições `POST` por token SHALL validar `Origin`. `GET` na mesma URL SHALL NOT alterar estado: mostra uma página com um único botão de confirmação. O descadastro SHALL ser idempotente e SHALL cancelar as entregas pendentes do inscrito.

#### Scenario: Um clique pelo cliente de e-mail
- **WHEN** o cliente de e-mail envia `POST` com `List-Unsubscribe=One-Click` à URL do cabeçalho
- **THEN** a resposta é 200 e o registro do inscrito não existe mais

#### Scenario: POST automático sem Origin
- **WHEN** o cliente de e-mail envia o `POST` sem cabeçalho `Origin`
- **THEN** o registro é apagado

#### Scenario: Gerência com Origin inválido
- **WHEN** o `POST` de preferências chega com `Origin` de outro site
- **THEN** a resposta é 403 e nada muda

#### Scenario: Sem transporte
- **WHEN** o transporte de e-mail foi removido e o link de descadastro é usado
- **THEN** o registro é apagado

#### Scenario: Pré-carregamento de link
- **WHEN** um scanner de e-mail faz `GET` na URL de descadastro do corpo
- **THEN** o inscrito continua existindo

#### Scenario: Botão da página
- **WHEN** o usuário aciona o botão de confirmação
- **THEN** o registro é apagado e a página confirma

#### Scenario: Repetição
- **WHEN** o `POST` é repetido depois do apagamento
- **THEN** a resposta é 200 e nada mais ocorre

### Requirement: Gerenciar preferências por token
A página de gerenciar, acessada por token, SHALL permitir trocar a escolha de componentes e descadastrar. O acesso SHALL ser feito apenas pelo token (sem login), as páginas SHALL enviar `Cache-Control: no-store`, `Referrer-Policy: no-referrer` e `X-Robots-Tag: noindex`, e o e-mail SHALL NOT aparecer na URL.

#### Scenario: Alterar componentes
- **WHEN** o inscrito troca de "todos" para somente `web`
- **THEN** eventos seguintes de `api` não geram entrega para ele

#### Scenario: Cabeçalhos de privacidade
- **WHEN** a página de gerenciar é servida
- **THEN** a resposta contém `Cache-Control: no-store`, `Referrer-Policy: no-referrer` e `X-Robots-Tag: noindex`

### Requirement: Privacidade e eliminação (LGPD)
O sistema SHALL armazenar apenas e-mail, escolha de componentes, idioma, versão do texto de consentimento, data do consentimento e da confirmação, versão do link e metadados técnicos de entrega. O descadastro, a remoção pelo admin e 3 rejeições seguidas de classe `recipient_rejected` SHALL apagar fisicamente o inscrito, suas entregas e suas mensagens de inscrição, sem manter o e-mail nem seu hash de forma permanente.

#### Scenario: Apagamento completo
- **WHEN** o inscrito se descadastra
- **THEN** não restam linhas em `status_email_subscribers`, `status_email_subscriber_components` nem em entregas referentes a ele

#### Scenario: Ausência residual
- **WHEN** um inscrito é apagado e o banco é inspecionado
- **THEN** não há linha com seu e-mail, mensagem de inscrição, entrega de e-mail ou contador de abuso do endereço, e as entregas de webhook permanecem intactas

#### Scenario: Rejeição do destinatário repetida
- **WHEN** três entregas consecutivas ao mesmo inscrito terminam em `recipient_rejected`
- **THEN** o inscrito é apagado

#### Scenario: Falhas de configuração não eliminam inscritos
- **WHEN** o transporte responde 401, 403 ou 409 `invalid_idempotent_request` em entregas do inscrito, repetidas 3 ou mais vezes
- **THEN** o inscrito continua existindo e seu contador de rejeições não aumenta

### Requirement: Retenção de contadores e auditoria sem dado pessoal
Contadores de abuso chaveados por HMAC SHALL ser retidos no máximo 48 horas e SHALL ser apagados na eliminação do endereço. O log de auditoria SHALL registrar a remoção sem o e-mail. O IP SHALL NOT ser armazenado em claro.

#### Scenario: Retenção dos contadores
- **WHEN** o ciclo agendado executa e há contador com janela de mais de 48 horas
- **THEN** o contador é apagado

#### Scenario: Auditoria sem dado pessoal
- **WHEN** o admin remove um inscrito
- **THEN** `status_audit_log` contém `subscriber.removed` com o id interno e não contém o e-mail

#### Scenario: IP não persistido
- **WHEN** uma inscrição é enviada
- **THEN** nenhuma coluna persistida contém o IP em claro (apenas chave de rate limit em hash)

### Requirement: Administração de inscritos
O admin autenticado SHALL poder ver a contagem de inscritos (ativos e pendentes), listar com paginação, buscar por trecho do e-mail e remover um inscrito, **inclusive quando `emailEnabled` é falso** (direito de exclusão). A aba SHALL exibir instruções de configuração quando o e-mail estiver desativado. O limite máximo SHALL ser configurável por `STATUS_MAX_SUBSCRIBERS` (padrão 1000). Ao atingir o limite, novas inscrições SHALL ser recusadas com mensagem genérica de indisponibilidade.

#### Scenario: Busca
- **WHEN** o admin busca por `ana@`
- **THEN** a lista retorna somente inscritos cujo e-mail contém esse trecho, com total

#### Scenario: Remoção
- **WHEN** o admin remove um inscrito
- **THEN** o registro é apagado e a ação é auditada

#### Scenario: Limite atingido
- **WHEN** `ACTIVE + PENDING` é igual ao limite e um visitante tenta se inscrever
- **THEN** a resposta informa que as inscrições estão indisponíveis e nada é gravado

#### Scenario: Acesso sem sessão
- **WHEN** a API de inscritos é chamada sem sessão de admin
- **THEN** a resposta é 401

### Requirement: Anti-abuso na inscrição
O sistema SHALL aplicar, na ordem: validação de `Origin`; honeypot (campo oculto preenchido responde como sucesso sem gravar nem enviar); verificação Cloudflare Turnstile quando `STATUS_TURNSTILE_SITE_KEY` e `STATUS_TURNSTILE_SECRET` estiverem configurados (falha ou indisponibilidade da verificação recusa a inscrição).

#### Scenario: Honeypot
- **WHEN** o campo oculto vem preenchido
- **THEN** a resposta parece sucesso, nada é gravado e nenhum e-mail é enviado

#### Scenario: Turnstile inválido
- **WHEN** o Turnstile está configurado e a verificação retorna falha
- **THEN** a resposta é 400 e nada é gravado

#### Scenario: Turnstile indisponível
- **WHEN** a chamada de verificação do Turnstile dá timeout
- **THEN** a inscrição é recusada (falha fechada)

#### Scenario: Sem Turnstile configurado
- **WHEN** as chaves do Turnstile não estão definidas
- **THEN** o formulário não renderiza o widget e a inscrição depende só dos demais controles

### Requirement: Limites por IP e por endereço
O sistema SHALL aplicar limite por IP (padrão 5 por 10 minutos) e limite por endereço (padrão 3 e-mails por 24 horas, contando todo e-mail disparado pelo formulário, inclusive links de gerência a endereços ativos), com chaves HMAC e contadores atômicos.

#### Scenario: Abuso contra endereço ativo
- **WHEN** o formulário é enviado 4 vezes, com 15 minutos de intervalo entre cada envio, para um endereço `ACTIVE`
- **THEN** no máximo 3 links de gerência são enviados e as respostas são idênticas

#### Scenario: Concorrência
- **WHEN** 10 solicitações simultâneas usam o mesmo endereço
- **THEN** no máximo 3 e-mails são enfileirados

### Requirement: Resposta ao exceder limites
Excedido o limite por IP, a resposta SHALL ser 429. Excedido o limite por endereço, a resposta SHALL ser idêntica à de sucesso e nenhum e-mail SHALL ser enviado.

#### Scenario: Limite por IP
- **WHEN** o mesmo IP envia a sexta inscrição em 10 minutos
- **THEN** a resposta é 429 e nada é gravado

#### Scenario: Limite por endereço
- **WHEN** o mesmo e-mail solicita o quarto e-mail em 24 horas
- **THEN** nenhum novo e-mail é enviado e a resposta é idêntica à de sucesso

### Requirement: Fan-out de e-mail na outbox
O canal de e-mail SHALL acrescentar à outbox (`webhooks-de-saida`) uma entrega por inscrito `ACTIVE` cujo filtro case com os componentes públicos do evento, com `confirmed_at` anterior ou igual à criação do evento, usando a mesma tabela de entregas (`channel = email`, `subscriber_id`) e a mesma rotina de lease, backoff e conteúdo compartilhado. Apagar o inscrito SHALL apagar suas entregas.

#### Scenario: Reexecução do fan-out
- **WHEN** o fan-out do mesmo evento roda duas vezes
- **THEN** cada inscrito que casa tem exatamente uma entrega de e-mail

#### Scenario: Inscrito posterior
- **WHEN** um inscrito confirma a inscrição depois de o evento ser criado
- **THEN** nenhuma entrega é criada para ele nesse evento

#### Scenario: Filtro por componente
- **WHEN** o evento afeta apenas o componente `api` e o inscrito segue apenas `web`
- **THEN** não existe entrega para esse inscrito

#### Scenario: Corpo compartilhado
- **WHEN** 50 inscritos casam com o mesmo evento no mesmo idioma
- **THEN** existe um único corpo `email` para o evento e idioma, sem e-mail, nome nem token

### Requirement: Links resolvidos a cada tentativa
O corpo persistido do e-mail SHALL conter apenas placeholders de links de gerenciar e descadastrar (`{{manage_url}}`, `{{unsubscribe_url}}`), que o sistema SHALL resolver com HMAC e a versão atual do link do inscrito em cada tentativa, inclusive retentativas, assim como o cabeçalho `List-Unsubscribe`. Nenhum token SHALL ficar em repouso.

#### Scenario: Revogação entre tentativas
- **WHEN** a primeira tentativa falha e o admin revoga os links do inscrito antes da retentativa
- **THEN** a retentativa usa links da nova versão e uma chave de idempotência diferente

#### Scenario: Sem token no armazenamento
- **WHEN** o armazenamento do conteúdo e das entregas é inspecionado
- **THEN** não há token de link, e-mail nem nome do inscrito; os links aparecem apenas como placeholders

### Requirement: Barreira de entrega de e-mail
Antes de CADA envio de e-mail, o sistema SHALL marcar a entrega `skipped` se o inscrito não existir mais ou não estiver `ACTIVE`, ou se não acompanhar mais nenhum componente do evento registrado no fan-out. Um envio já iniciado SHALL terminar.

#### Scenario: Inscrito se descadastra depois do início da passada
- **WHEN** um lote foi reivindicado e o inscrito da sétima entrega se descadastra antes do início do envio dela
- **THEN** a sétima entrega vira `skipped` e o transporte não é chamado para ela

#### Scenario: Inscrito deixa de acompanhar o evento
- **WHEN** o inscrito troca a preferência para componentes que não incluem nenhum dos do evento antes do envio
- **THEN** a entrega vira `skipped`

#### Scenario: Envio já iniciado
- **WHEN** o inscrito se descadastra enquanto o envio dele já está em andamento
- **THEN** o envio termina e nenhuma retentativa posterior ocorre

#### Scenario: Eliminação do inscrito
- **WHEN** um inscrito com entrega pendente é apagado
- **THEN** a entrega dele não existe mais e o conteúdo compartilhado permanece para os demais

### Requirement: Aviso e rótulo da flag de notificação com e-mail
O formulário de abertura, atualização e manutenção SHALL rotular a flag como "Notificar inscritos (e-mail e webhooks)" (padrão ligado) e SHALL avisar, sem bloquear, quando não houver canal ativo, contando inscritos `ACTIVE` quando `emailEnabled` for verdadeiro além dos webhooks ativos.

#### Scenario: Só inscritos ativos
- **WHEN** não há webhook ativo, `emailEnabled` é verdadeiro e existe 1 inscrito `ACTIVE`
- **THEN** o formulário não exibe o aviso de ausência de canal

#### Scenario: Nenhum canal
- **WHEN** não há webhook ativo e `emailEnabled` é falso, ou é verdadeiro sem inscritos `ACTIVE`
- **THEN** o formulário exibe o aviso informativo e a publicação ocorre normalmente
