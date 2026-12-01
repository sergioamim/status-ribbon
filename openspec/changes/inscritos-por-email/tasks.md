## Convenções

- Repositório único: `status-ribbon` (StatusOK). Cada wave vira um PR. **Depende da change `webhooks-de-saida` concluída** (outbox, flag, entregas, `STATUS_SECRETS_KEY`; migrations `0010` e `0011`). **Ordem: W1 -> W2 -> W3, cada wave depende da anterior.** A migration é única e está na W1; as demais não têm migration.
- Tarefas ordenadas por dependência: migration -> domínio/backend -> contrato/rotas -> admin/página pública -> testes -> docs.
- Testes: `vitest` em `tests/`; cobrir Workers (adapters D1/KV/DO simulados) e Node (SQLite real em **arquivo temporário com WAL**). Cada cenário das specs vira ao menos um teste.
- Referência de capability entre colchetes: `[email-transport]`, `[subscribers]`.

## 1. Wave 1 - Transporte de e-mail e links assinados (PR 1)

- [ ] 1.1 Migration única `0012_status_email_subscribers.sql` (aditiva): `status_email_subscribers` (com `link_version`), `status_email_subscriber_components`, `status_subscriber_messages`, `status_subscribe_attempts`, `status_email_pause`, trigger `AFTER DELETE` que apaga entregas por `subscriber_id`. Conferir que `0010` e `0011` já existem e que `0012` está livre. [subscribers]
- [ ] 1.1a Teste de migração incremental: banco existente + `0010` + `0011` + `0012` em D1 simulado e SQLite; Node recusa histórico fora de ordem; teste do trigger de cascata; testes Node em arquivo temporário com WAL. [subscribers]
- [ ] 1.2 Porta `EmailTransport` e tipos `OutboundEmail`/`EmailResult` em `src/core/adapters.ts`; `Env` ganha `STATUS_EMAIL_TRANSPORT?`; função `emailEnabled(env)` (transporte + `STATUS_EMAIL_FROM` + chave de assinatura válida); a desativação vale só para o bloco de inscrição e `GET/POST /subscribe`. [email-transport]
- [ ] 1.3 Adapter HTTP de e-mail (`resend` principal, `postmark` alternativa, `http`) em `src/adapters/http-email.ts`, usado por Worker e Node; mapeamento de status para `sent|retry|reject` (Resend 409 pelo campo `name`; Postmark 406 e 300 conforme a spec; testes com resposta HTTP completa atravessando o adapter); endpoint só HTTPS, sem redirect. Fábrica `createEmailTransport(env)`. SMTP registrado no `README` como trabalho futuro, sem dependência nova. [email-transport]
- [ ] 1.4 Classificação de falhas (`recipient_rejected`/`config_error`/`transient`) na porta e nos presets; só `recipient_rejected` conta para eliminação; `config_error` -> `failed` sem retentativa, log sanitizado, `emailConfigError` no estado das notificações, pausa da drenagem de e-mail (`status_email_pause`, `config_fingerprint` sobre todos os parâmetros efetivos incluindo reply-to; `STATUS_EMAIL_PAUSE_MINUTES`=15, retoma por mudança de configuração ou prazo); testes: 401/403/409 de payload não removem inscritos, 3 `recipient_rejected` removem, pausa preserva fila, correção só do reply-to. [email-transport]
- [ ] 1.5 Chave de idempotência `delivery_id.link_version.key_id.hash(remetente/reply-to)` (`key_id` = 8 hex do SHA-256 da chave derivada; teste de rotação entre tentativas). [email-transport]
- [ ] 1.6 Tokens assinados `src/subscriber-links.ts`: HKDF de `STATUS_SECRETS_KEY`, propósitos `confirm|manage|unsub`, versão do link, validade da confirmação, comparação em tempo constante, revogação por `link_version`; links resolvidos por tentativa de envio. [subscribers]
- [ ] 1.7 Testes W1: um por cenário de `email-transport` e dos cenários de links de `email-subscribers`.
- [ ] 1.8 Docs: variáveis de e-mail, comportamento sem transporte, exemplo em `wrangler.example.jsonc`/`docker-compose.yml`.

## 2. Wave 2 - Inscrição, confirmação e envio (PR 2, depende da Wave 1)

- [ ] 2.1 (sem migration: tabelas na 0012) Verificar que o código só usa tabelas da 0012. [subscribers]
- [ ] 2.2 Fila `status_subscriber_messages`: gravação no mesmo batch do inscrito, dedupe por janela, drenagem sem gating de snapshot, sem token armazenado, cascata. [subscribers]
- [ ] 2.3 Domínio `src/subscribers.ts`: normalização/validação de e-mail, criação `PENDING`, confirmação, expiração, troca de preferências, remoção física, apagamento após 3 rejeições, limpeza de pendentes expirados no cron, limite `STATUS_MAX_SUBSCRIBERS`. [subscribers]
- [ ] 2.4 Anti-abuso `src/subscribe-guard.ts`: honeypot, Turnstile (fail-closed, timeout curto), limites por IP (429) e por endereço (resposta idêntica) com chaves HMAC e contadores atômicos (`ON CONFLICT ... WHERE count < limite`), retenção de 48 h e limpeza na eliminação. [subscribers]
- [ ] 2.5 Canal de e-mail em `src/notifications.ts` (fan-out por componente, `confirmed_at <= event.created_at`, barreira de entrega do inscrito, pausa de e-mail) e templates de e-mail texto/HTML en/pt-BR com escape, links de gerenciar/descadastrar e cabeçalhos `List-Unsubscribe`/`List-Unsubscribe-Post`. [subscribers]
- [ ] 2.6 Rotas públicas (404 quando `emailEnabled` é falso para `GET/POST /subscribe`): `GET /subscribe/confirm/:token`, `GET/POST /subscribe/manage/:token`, `GET/POST /subscribe/unsubscribe/:token` (GET sem efeito; POST `List-Unsubscribe=One-Click` autenticado pelo token, sem `Origin`); demais POSTs validam `Origin`; rotas por token seguem sem transporte; cabeçalhos `no-store`, `no-referrer`, `noindex`. [subscribers]
- [ ] 2.7 Página pública: bloco "Receber avisos por e-mail" em `src/view.tsx` e `src/public-*.tsx` (sem JS obrigatório, widget Turnstile só se configurado, texto de consentimento configurável); oculto quando `emailEnabled` é falso; CSP/`SECURITY_HEADERS` para o Turnstile apenas quando ativo. [subscribers][email-transport]
- [ ] 2.8 Testes W2: um por cenário de `email-subscribers` (confirmação concorrente, POST sem Origin, exclusão sem transporte, ausência residual, idêntico para existente, expiração 48 h com relógio injetado, pré-carregamento de link, apagamento completo, limites, Turnstile indisponível, XSS no e-mail, fan-out e barreira).

## 3. Wave 3 - Administração e fechamento (PR 3, depende da Wave 2)

- [ ] 3.1 Admin (aba "Inscritos"): contagem ativos/pendentes, lista paginada, busca por trecho, remover, revogar links, instruções quando sem transporte; endpoints `GET /admin/api/subscribers`, `DELETE /admin/api/subscribers/:id`, `POST /admin/api/subscribers/:id/revoke-links`; auditoria sem e-mail; `GET /admin/api/notifications/status` informa `emailConfigured`/`emailConfigError`. [subscribers]
- [ ] 3.2 Testes: auditoria sem dado pessoal, 401 sem sessão, limite atingido, busca, alerta de erro de configuração.
- [ ] 3.3 Docs: LGPD (dados guardados, apagamento, texto de consentimento padrão), configuração Turnstile, limites.
- [ ] 3.4 Teste de ponta a ponta Node: incidente criado -> evento -> snapshot promovido -> e-mail fake entregue ao inscrito confirmado -> descadastro de um clique, sem executar o ciclo agendado. [subscribers][email-transport]
- [ ] 3.5 Revisão de segurança: logs, auditoria, cabeçalhos, CSP, tokens, segredos; `npm run typecheck && npm test` verdes nos dois runtimes; atualizar `README*` e arquivar a change após o último PR.
