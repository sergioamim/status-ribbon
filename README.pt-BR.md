<h1 align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="public/brand/statusok/svg/statusok-logo-dark.svg">
    <img src="public/brand/statusok/svg/statusok-logo-light.svg" alt="StatusOK" width="320">
  </picture>
</h1>

<p align="center"><a href="README.md" lang="en">English</a> · Português (Brasil)</p>

<p align="center">
  <strong>Uma página de status de código aberto que você pode hospedar.</strong><br>
  Mostre quais serviços estão disponíveis, consulte o histórico diário e mantenha seus usuários informados durante incidentes.
</p>

<p align="center">
  <a href="#início-rápido-com-docker"><img src="https://img.shields.io/badge/Docker-Compose-1D63ED?logo=docker&amp;logoColor=white" alt="Docker Compose"></a>
  <a href="#cloudflare-workers"><img src="https://img.shields.io/badge/Cloudflare-Workers-AE4912?logo=cloudflare&amp;logoColor=white" alt="Cloudflare Workers"></a>
  <a href="#desenvolvimento"><img src="https://img.shields.io/badge/Node.js-22.13%2B-2E703B?logo=nodedotjs&amp;logoColor=white" alt="Node.js 22.13 ou superior"></a>
  <a href="LICENSE"><img src="https://img.shields.io/github/license/sergioamim/status-ribbon?color=6E53A2" alt="Licença MIT"></a>
  <a href="https://github.com/sergioamim/status-ribbon/stargazers"><img src="https://img.shields.io/github/stars/sergioamim/status-ribbon?logo=github&amp;color=596778" alt="Estrelas no GitHub"></a>
</p>

<p align="center">
  <a href="#início-rápido-com-docker"><strong>Início rápido</strong></a> ·
  <a href="#cloudflare-workers">Cloudflare Workers</a> ·
  <a href="#configuração">Configuração</a> ·
  <a href="#operação">Operação</a> ·
  <a href="#desenvolvimento">Desenvolvimento</a>
</p>

<p align="center">
  <a href="docs/status-ribbon-preview.png"><img src="docs/status-ribbon-preview.png" width="740" alt="StatusRibbon no tema escuro com três serviços e o histórico diário de disponibilidade ao longo de três meses"></a>
  <br>
  <sub>Página pública com dados de exemplo. Abra a imagem para ver os detalhes.</sub>
</p>

## O que você pode fazer

- Mostrar o estado atual de cada serviço e consultar a disponibilidade diária por mês ou trimestre.
- Publicar incidentes, atualizações, manutenções programadas e relatórios pós-incidente pelo painel administrativo.
- Monitorar endpoints HTTPS públicos ou receber alertas assinados de um sistema de monitoramento externo.
- Personalizar a marca, os grupos de serviços, as cores, o fuso horário e o tema. A página pública tem versões em português do Brasil e inglês. O painel administrativo está em português do Brasil.
- Consultar o status e o histórico em JSON, com revalidação por ETag.

## Opções de instalação

| Onde executar | O que você precisa | Guia |
| --- | --- | --- |
| No seu servidor ou computador | Docker Compose e um volume local para o SQLite | [Início rápido com Docker](#início-rápido-com-docker) |
| Na Cloudflare | Workers, D1, KV e Durable Objects | [Configuração na Cloudflare](#cloudflare-workers) |
| No ambiente de desenvolvimento | Node.js 22.13 ou superior e npm | [Executar pelo código-fonte](#desenvolvimento) |

## Início rápido com Docker

Você precisa de Git, Docker, Docker Compose v2 e um shell compatível com POSIX com OpenSSL. O exemplo inicia uma instância local com um componente gerenciado manualmente.

```sh
git clone https://github.com/sergioamim/status-ribbon.git
cd status-ribbon
cp status.config.example.yaml config/status.config.yaml
cp .env.example .env
openssl rand -hex 32
```

Defina `STATUS_BOOTSTRAP_TOKEN` no arquivo `.env` com o valor que você acabou de gerar. Por padrão, o Compose expõe o serviço apenas em localhost.

```sh
docker compose config --quiet
docker compose up --build -d --wait
curl --fail http://127.0.0.1:3000/healthz
```

1. Abra a [página pública](http://localhost:3000/) e a [configuração inicial do painel](http://localhost:3000/admin/setup).
2. Use o token de configuração inicial para criar a primeira conta de administrador. Depois, acesse o painel por `/admin/login`.
3. Remova o token do `.env` após criar a conta e execute `docker compose up -d --force-recreate`.
4. Para oferecer acesso público via HTTPS, use um proxy reverso na frente da porta local e defina `STATUS_PUBLIC_ORIGIN` no `.env` com a origem HTTPS do seu site, como `https://status.example.com`.

O Docker mantém o SQLite e o último snapshot publicado no volume `status-data`. Execute uma instância por volume. Use um backup compatível com SQLite ou pare o serviço antes de copiar os dados. Preserve o volume nas atualizações.

## Cloudflare Workers

Você precisa de Node.js **22.13 ou superior**, npm e uma conta Cloudflare com Workers, D1, KV e Durable Objects habilitados. O modelo agenda checagens a cada cinco minutos.

### Executar localmente

```sh
git clone https://github.com/sergioamim/status-ribbon.git
cd status-ribbon
npm ci
cp status.config.example.yaml config/status.config.yaml
npm run build
npm run db:migrate:local
npm run dev -- --test-scheduled \
  --var "STATUS_CONFIG:$(cat config/status.config.yaml)" \
  --var "STATUS_LOCAL_BOOTSTRAP:1"
```

Em outro terminal, dispare a tarefa agendada uma vez para carregar os serviços de exemplo e publicar o snapshot.

```sh
curl --fail http://localhost:8787/__scheduled
```

Abra a [página pública](http://localhost:8787/) ou a [configuração inicial do painel local](http://localhost:8787/admin/setup). A configuração de acesso inicial por loopback serve para desenvolvimento local.

### Publicar na sua conta Cloudflare

```sh
npx wrangler login
npx wrangler d1 create status-ribbon
npx wrangler kv namespace create status-ribbon-snapshots
cp wrangler.example.jsonc wrangler.local.jsonc
```

1. Defina o nome e o ID do banco D1 e o ID do namespace KV em `wrangler.local.jsonc`. Os vínculos usam os nomes `STATUS_DB`, `STATUS_SNAPSHOTS` e `STATUS_PUBLICATION`. Se outro Worker da sua conta já usa um dos IDs de namespace de limite de requisições do exemplo, escolha IDs livres.
2. Edite `config/status.config.yaml` com a sua marca e os seus componentes. Gere um token de configuração inicial para o primeiro administrador e mantenha o arquivo no seu ambiente local.

```sh
umask 077
printf 'STATUS_BOOTSTRAP_TOKEN=%s\n' "$(openssl rand -hex 32)" > .env.worker
npm run build
npm run db:migrate:remote -- --config wrangler.local.jsonc
npx wrangler deploy --config wrangler.local.jsonc \
  --var "STATUS_CONFIG:$(cat config/status.config.yaml)" \
  --secrets-file .env.worker
```

3. Aguarde a primeira execução agendada publicar seus serviços. Abra `/admin/setup` no endereço HTTPS do Worker e use o token de `.env.worker` para criar a conta de administrador.
4. Após criar a conta, remova o token do Worker e do arquivo de segredos local.

```sh
npx wrangler secret delete STATUS_BOOTSTRAP_TOKEN --config wrangler.local.jsonc
```

A primeira publicação provisiona o Durable Object `StatusPublication`. O D1 guarda as medições e os dados do painel, o KV serve o snapshot publicado e o Durable Object organiza as atualizações em sequência. Para adicionar ou alterar uma classe de Durable Object, use o fluxo de publicação que aplica a migração da classe. [Publicação com Durable Objects](https://developers.cloudflare.com/durable-objects/get-started/) · [Gatilhos agendados](https://developers.cloudflare.com/workers/configuration/cron-triggers/)

## Configuração

Use o arquivo [`status.config.example.yaml`](status.config.example.yaml) como ponto de partida. No Docker e no Node.js, aponte `STATUS_CONFIG_FILE` para o arquivo YAML. Nos Workers, passe o conteúdo do YAML pela variável `STATUS_CONFIG`. O arquivo cria os registros iniciais. Use o painel administrativo para editar componentes e configurações já cadastrados.

| Configuração | O que controla |
| --- | --- |
| `brand` e `palette` | Nome do site, subtítulo, logos e cores de status |
| `locale`, `timezone`, `defaultTheme` | Idioma da página pública, fuso horário IANA e tema claro, escuro ou do sistema |
| `groups` e `components` | Serviços exibidos, organização em grupos e modo de monitoramento |
| `probeAllowlist` e `components[].probe` | URLs HTTPS exatas permitidas para checagens sintéticas, com limites opcionais de conteúdo ou latência |

Coloque os arquivos de logo locais em `public/brand/` antes do build e use no YAML os caminhos relativos à raiz do site. Você também pode usar URLs HTTPS de imagens.

### Adicionar uma checagem sintética

Substitua a URL de exemplo por um endpoint HTTPS público sob seu controle que responda diretamente com sucesso. Adicione a URL exata à lista de destinos permitidos. Escolha endpoints que possam ser consultados repetidamente sem modificar o estado da aplicação.

```yaml
probeAllowlist:
  - https://api.example.com/health
components:
  - slug: api
    name: API
    description: Disponibilidade da API pública
    signalMode: SYNTHETIC
    failureThreshold: 2
    recoveryThreshold: 2
    probe:
      url: https://api.example.com/health
      timeoutMs: 5000
```

A política padrão de disponibilidade usa observações confirmadas. Lacunas de cobertura aparecem como **Sem dados**. Checagens a cada cinco minutos estimam a disponibilidade entre observações. Use o endereço HTTPS final, pois os redirecionamentos são bloqueados.

### Configurar alertas e opções administrativas

| Variável | Quando usar |
| --- | --- |
| `STATUS_BOOTSTRAP_TOKEN` | Criar o primeiro administrador. Guarde o token em segredo e remova-o após a configuração inicial. |
| `STATUS_TOTP_ENCRYPTION_KEY` | Habilitar a autenticação TOTP no painel. Gere uma chave estável com `openssl rand -hex 32`. |
| `STATUS_INGESTION_SECRET` e `STATUS_ALERT_COMPONENT_MAP` | Receber alertas autenticados. O mapa é um objeto JSON que associa cada ID de alerta ao slug de um componente. |
| `STATUS_PREVIEW_ACCESS_TOKEN` | Proteger a instância com autenticação HTTP Basic. O nome de usuário é `status`. |
| `STATUS_RAW_RETENTION_DAYS` | Alterar o período de retenção das observações individuais. O padrão é 14 dias. |
| `STATUS_PUBLIC_INDEXING` | Definir `index` para permitir a indexação da página pública. O padrão é `noindex`. |

Para o Alertmanager ou o Grafana, configure um intermediário que envie eventos assinados de disparo e resolução, conforme o [contrato de ingestão do StatusRibbon](src/worker.tsx). Para componentes que dependem apenas de alertas, o intermediário também precisa enviar confirmações periódicas de cobertura para permitir o cálculo de disponibilidade durante períodos sem alertas. Use o painel administrativo para confirmar a cobertura de um componente manual por um período definido.

## Instalar o PWA e receber avisos de indisponibilidade

Abra a página pública do status no navegador e instale pelo menu. No iPhone e iPad com iOS ou iPadOS 16.4+, abra pelo Safari, selecione **Adicionar à Tela de Início** e abra pelo novo ícone. No aplicativo instalado, toque em **Ativar avisos** e permita as notificações. **Desativar avisos** cancela a inscrição desse aparelho.

Para habilitar Web Push na sua instância HTTPS, aplique as migrations pendentes e gere um arquivo de segredos VAPID fora do repositório:

```sh
node scripts/generate-web-push-secret.mjs https://status.example.com /caminho/protegido/status-push.json
```

No Workers, passe o arquivo para `wrangler versions upload --secrets-file` e promova a versão criada. No Docker ou no Node, coloque a string `STATUS_WEB_PUSH_VAPID` do arquivo no ambiente protegido. Preserve o mesmo par de chaves nos deploys. Se você trocar a chave, os visitantes podem precisar se inscrever novamente.

Novas indisponibilidades parciais ou totais confirmadas em serviços públicos são enviadas aos aparelhos inscritos. O toque na notificação abre a página pública.

## Operação

Na Cloudflare, o KV serve os dois snapshots públicos mais recentes pelas chaves `status:snapshot:slot-a` e `status:snapshot:slot-b`. O histórico de disponibilidade, os incidentes e as manutenções ficam no D1.

Ao atualizar um Worker existente, aguarde até que as duas chaves tenham snapshots válidos e confira o histórico público. Em seguida, remova as chaves de snapshots do formato anterior do namespace KV dessa instância. Elas incluem as versões `status:snapshot:r-…` ou `status:snapshot:v-…` e as chaves `status:snapshot:published`, `status:snapshot:current` e `status:snapshot:unknown`, se existirem. Preserve as duas chaves atuais e todas as demais. Versões do Worker anteriores ao formato de duas chaves dependem das chaves antigas para servir a página imediatamente após um rollback. [Comandos do KV](https://developers.cloudflare.com/workers/wrangler/commands/kv/)

| Rota | Finalidade |
| --- | --- |
| `/` | Status dos serviços e barras de disponibilidade trimestral |
| `/history` | Mês atual, com acesso aos meses anteriores |
| `/admin` | Painel administrativo protegido |
| `/public-api` | Documentação e exemplos da API JSON |
| `/api/v1/status` | Snapshot público |
| `/api/v1/history/1.json` | Histórico do período mais recente de três meses |
| `/healthz` | Endpoint de saúde da aplicação |

Após uma mudança, rode a verificação rápida na sua página pública.

```sh
STATUS_SMOKE_ORIGIN=https://status.example.com npm run smoke
```

O comando verifica a renderização da página, a API JSON, a revalidação de cache e a proteção de acesso à API administrativa.

Ao atualizar, preserve os recursos de armazenamento e valide primeiro com um backup ou uma cópia de homologação. O Docker aplica as migrações pendentes do SQLite ao iniciar. Nos Workers, aplique as migrações do D1 antes de publicar o novo build. Guarde os segredos no armazenamento do provedor ou em arquivos de ambiente ignorados pelo Git.

## Desenvolvimento

Execute a aplicação diretamente com Node.js 22.13 ou superior para testar o ambiente com SQLite.

```sh
npm ci
cp status.config.example.yaml config/status.config.yaml
npm run check
HOST=127.0.0.1 STATUS_LOCAL_BOOTSTRAP=1 \
  STATUS_CONFIG_FILE=config/status.config.yaml npm start
```

A aplicação escuta em `http://localhost:3000` e grava dados locais em `./data` por padrão. O agendador do Node.js executa as checagens a cada 300 segundos. Para alterar o intervalo, defina `STATUS_SCHEDULE_INTERVAL_SECONDS`.

`npm run check` executa a checagem de tipos, os testes e os builds para os dois ambientes. `npm run test:package` também valida uma exportação independente em um diretório temporário.

## Licença

O StatusRibbon é distribuído sob a [licença MIT](LICENSE).
