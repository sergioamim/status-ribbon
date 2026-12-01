VEREDITO: REPROVADA

R4 (status por achado):

1 — OBSOLETO (pela simplificacao) — `design.md:44–46,229` e `specs/notification-outbox/spec.md:85–94,133–135` fixam o conteúdo no fan-out e aceitam ocultação posterior sem bloqueio. A barreira exigida pelo modelo anterior deixou de se aplicar.

2 — RESOLVIDO — `design.md:44` e `specs/notification-outbox/spec.md:96–101` exigem persistir corpo e entregas no batch do fan-out, antes do transporte, e testar queda após aceite com alteração posterior do snapshot. Task 1.4c correspondente.

3 — RESOLVIDO — `design.md:81,85,111–113` e `specs/notification-outbox/spec.md:103–112,141–154` definem placeholders sem tokens persistidos, links com versão atual por tentativa e retenção com `content_expired`. Tasks 1.4c/1.4d cobrem esses pontos.

4 — OBSOLETO (pela simplificacao) — A revalidação contra os componentes atuais do incidente foi removida. `design.md:46` e `specs/notification-outbox/spec.md:114–131` comparam a preferência atual do inscrito com os componentes registrados no fan-out, coerentes com o conteúdo fixado.

5 — RESOLVIDO — `design.md:46` e `specs/notification-outbox/spec.md:114–139` exigem barreira por envio individual, incluindo revogação após o claim e antes de uma entrega posterior. O término de envio já iniciado está explicitamente aceito.

6 — OBSOLETO (pela simplificacao) — `design.md:64,234` e task 1.4e retiram orçamento dinâmico, admissão por etapa e alterações de probes/rollups desta change. Não constituem pendências.

7 — OBSOLETO (pela simplificacao) — `design.md:64,235` remove a continuação de probes; portanto, não é necessário especificar executor ou cursor para ela.

8 — RESOLVIDO — `specs/email-transport/spec.md:25–38` e task 1.6 fixam o campo JSON `name`, distinguem os dois 409 e exigem respostas HTTP atravessando o adapter, incluindo fallback para resposta desconhecida ou malformada.

Contratos e consumidores conferidos — `proposal.md:36`, `design.md:122–125` e tasks 1.8/1.8a identificam snapshot aditivo e novas rotas públicas, preservando a API v1 por whitelist. Consumidores afetados: SSR; leitores KV/arquivo/DO e `status-client.js`; clientes externos v1 não identificados; leitores RSS/Atom; receptores de webhook; operadores/configuração/admin; migradores D1/SQLite; exportador/importador Git. Os espalhamentos atuais em `src/public-model.ts:281–305` justificam a proteção prevista.

ACHADOS NOVOS OU PENDENTES (mais grave primeiro):

- [bloqueante] [spec] `specs/email-transport/spec.md:25–26` e `specs/email-subscribers/spec.md:178–191` — Todos os 4xx permanentes viram `reject`, e três entregas consecutivas com `reject` apagam fisicamente o inscrito. Uma credencial revogada no provedor pode produzir 401 para todos os destinatários; após três eventos, inscritos válidos são apagados junto com suas preferências e consentimentos. O Resend distingue erros de autenticação, remetente e payload de erros do destinatário ([documentação oficial](https://resend.com/docs/api-reference/errors)). -> Separar rejeição atribuível ao destinatário de falha de configuração/provedor/payload; somente a primeira deve incrementar o contador de eliminação. Preservar a política aceita de apagar após três rejeições do destinatário e acrescentar testes garantindo que 401/403 e 409 de payload não removam inscritos.

- [importante] [spec] `design.md:81,111–113`, `specs/notification-outbox/spec.md:103–112` e `tasks.md:16` — A chave `delivery_id.link_version.hash(remetente/reply-to)` não acompanha a rotação da chave de assinatura. Rotacionar `STATUS_SECRETS_KEY`, possibilidade explicitamente prevista, muda o HMAC dos links sem necessariamente mudar `link_version`, remetente ou reply-to. A retentativa passa a ter corpo diferente com a mesma chave de idempotência, contrariando a identidade prometida e provocando `invalid_idempotent_request` no Resend dentro da janela do provedor ([documentação oficial](https://resend.com/docs/api-reference/errors)). -> Incluir uma identidade não secreta da versão da chave de assinatura na identidade idempotente, ou definir avanço de `link_version` na rotação. Acrescentar cenário de rotação entre tentativas, mantendo placeholders e ausência de tokens em repouso.

- [importante] [spec] `design.md:61–62`, `specs/notification-outbox/spec.md:156–165,201–203` e `tasks.md:17` — O lote é configurável sem faixa válida, mas todas as entregas são reivindicadas antes do processamento, com lease fixo de 90 s e concorrência máxima 5. Com lote 50 e envios próximos do timeout de 10 s, o processamento exige aproximadamente 100 s mesmo na concorrência máxima; parte dos leases vence antes de terminar a passada. Outra invocação pode reivindicar essas entregas enquanto a primeira ainda as processa, contrariando a exclusividade prometida. Isso é sobre dimensionamento do lote e claim, sem depender do orçamento de probes retirado do escopo. -> Definir uma faixa de lote compatível com o lease ou reivindicar em pequenas ondas próximas do envio; exigir que resultados sejam persistidos somente pelo lease vigente, como já faz `src/push-broadcast.ts:158–165`. Testar o maior lote permitido, transporte lento e duas invocações concorrentes nos dois runtimes.