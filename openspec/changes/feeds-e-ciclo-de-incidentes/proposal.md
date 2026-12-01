## Why

O StatusOK (repositório `status-ribbon`) mostra o estado dos serviços, mas só avisa o público por duas vias: a página consultada ativamente e Web Push de indisponibilidade. Este é o Nível 1 de um benchmark contra o Instatus, restrito ao que é mais fácil e de custo zero: **sem provedor pago, sem fila de envio e sem segredos**. Entrega feeds RSS/Atom (qualquer leitor ou automação pode acompanhar a página) e torna o trabalho do operador mais rápido (impacto por componente, atualização sem troca de estado, estado inicial, modelos). Integrações ativas (webhooks, e-mail) ficam nas changes `webhooks-de-saida` e `inscritos-por-email`, que dependem desta.

## What Changes

- **Feeds RSS 2.0 e Atom** de incidentes e manutenções, globais e por componente, derivados do snapshot público (ETag e cache coerentes com a frescura).
- **Histórico de eventos de manutenção** (agendada, iniciada, concluída, cancelada), fonte dos itens do feed. Inclui o tratamento de janela inteira transcorrida no ciclo agendado e a publicação de manutenções canceladas na página de detalhe.
- **Ciclo de vida do incidente**: os estados (Investigando/Identificado/Monitorando/Resolvido) já existem. Falta: impacto **por componente**, atualização que não troca de estado e estado inicial na abertura. Só isso é especificado.
- **Modelos de incidente**: CRUD no admin; aplicar um modelo pré-preenche o formulário de abertura/atualização.
- **Contrato público**: campos aditivos no snapshot e **API v1 inalterada**, fixada por teste de compatibilidade com listas explícitas de campos.

Fora de escopo: qualquer envio ativo (e-mail, webhook, SMS, chamadas), flag "notificar inscritos", gravação de eventos de notificação, cifragem de segredos, SMTP, agendamento de atualizações futuras, mudança no cálculo de estado dos componentes por incidente. Webhooks: change `webhooks-de-saida`. E-mail: change `inscritos-por-email`.

## Capabilities

### New Capabilities
- `status-feeds`: RSS 2.0 e Atom globais e por componente, histórico de eventos de manutenção, contrato aditivo do snapshot e API v1 inalterada.
- `incident-lifecycle`: impacto por componente, atualização sem troca de estado, estado inicial.
- `incident-templates`: modelos de incidente e atualização.

### Modified Capabilities
Nenhuma (o repositório ainda não tem specs em `openspec/specs/`).

## Impact

- **Banco**: **uma** migration aditiva `0010_status_incident_lifecycle.sql` (compatível com o migrador Node ordenado): `status_maintenance_events` (com backfill), `status_incident_templates` e coluna `impact` em `status_incident_components` (backfill). Nenhuma destrutiva, nenhuma tabela de notificação.
- **Código**: `src/worker.tsx` (rotas de feed e rotas admin de atualização/modelos), `src/runtime.ts` (`createIncident`, `transitionIncident`, `createMaintenance`, `cancelMaintenance`, `advanceTemporalState` gravam eventos de manutenção; impacto por componente), `src/contracts.ts` (campos aditivos no snapshot), `src/feeds.ts` (novo), `src/admin-*.ts(x)`, `src/view.tsx`.
- **Contratos públicos**: o snapshot ganha campos opcionais aditivos; a **API v1 não muda**. Manutenções canceladas passam a existir no snapshot de detalhes. Consumidores externos da API v1 não identificados; inventário no design (D2). Rotas novas: `/feed.rss`, `/feed.atom`, `/components/:slug/feed.*`, `POST /admin/api/incidents/:id/updates`, `/admin/api/templates`.
- **Dependências, configuração e segredos**: nenhuma biblioteca nova, nenhuma variável de ambiente nova, nenhum segredo.
- **Riscos**: mudança aditiva no snapshot (leitor antigo deve ignorar campos novos); manutenção cancelada passa a ser publicada em detalhe; backfill de impacto por componente e de eventos de manutenção.
- **Changes seguintes**: `webhooks-de-saida` (depende desta: usa eventos de incidente e de manutenção) e, depois, `inscritos-por-email`.
