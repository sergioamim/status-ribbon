import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { assertEtagRevalidation } from "./smoke-assertions.mjs";

const usage = `Uso: STATUS_SMOKE_ORIGIN=https://status.example.test node scripts/smoke-status.mjs

Variáveis opcionais:
  STATUS_SMOKE_EXPECT_COMPONENT  slug de componente que deve aparecer no snapshot
  STATUS_SMOKE_EXPECT_PUSH       1 para verificar configuração pública de Web Push
`;

if (process.argv.includes("--help")) {
  process.stdout.write(usage);
  process.exit(0);
}

const assert = (condition, message) => {
  if (!condition) throw new Error(message);
};

async function main() {
  const originValue = process.env.STATUS_SMOKE_ORIGIN;
  if (!originValue) throw new Error("STATUS_SMOKE_ORIGIN é obrigatório.");

  let origin;
  try {
    origin = new URL(originValue);
  } catch {
    throw new Error("STATUS_SMOKE_ORIGIN deve ser uma URL válida.");
  }

  if (origin.protocol !== "https:" && origin.hostname !== "localhost" && origin.hostname !== "127.0.0.1") {
    throw new Error("O smoke aceita HTTPS, localhost ou 127.0.0.1.");
  }

  const url = (path) => new URL(path, origin).toString();
  const publicResponse = await fetch(url("/"), { redirect: "manual" });
  const publicHtml = await publicResponse.text();
  assert(publicResponse.status === 200, `SSR público retornou HTTP ${publicResponse.status}.`);
  assert(publicHtml.includes('id="status-summary-title"'), "SSR não contém o resumo público.");
  assert(publicResponse.headers.get("content-security-policy"), "SSR não contém Content-Security-Policy.");
  assert(publicResponse.headers.get("x-content-type-options") === "nosniff", "SSR não contém X-Content-Type-Options: nosniff.");

  const apiResponse = await fetch(url("/api/v1/status"), { headers: { Accept: "application/json" } });
  assert(apiResponse.status === 200, `API pública retornou HTTP ${apiResponse.status}.`);
  const etag = apiResponse.headers.get("etag");
  assert(etag, "API pública não retornou ETag.");
  const snapshot = await apiResponse.json();
  assert(typeof snapshot.version === "string" && typeof snapshot.generatedAt === "string", "Snapshot público não possui versão e timestamp.");
  const expectedComponent = process.env.STATUS_SMOKE_EXPECT_COMPONENT;
  if (expectedComponent) {
    assert(Array.isArray(snapshot.components) && snapshot.components.some((component) => component.slug === expectedComponent), `O snapshot não contém o componente esperado: ${expectedComponent}.`);
  }

  await assertEtagRevalidation(url("/api/v1/status"), etag);

  const adminResponse = await fetch(url("/admin"), { redirect: "manual" });
  assert(adminResponse.status === 303 && ["/admin/login", "/admin/setup"].includes(adminResponse.headers.get("location")),
    `A rota administrativa não redirecionou para um fluxo protegido (HTTP ${adminResponse.status}).`);
  const protectedResponse = await fetch(url("/admin/api/bootstrap"), { redirect: "manual" });
  assert(protectedResponse.status === 401, `A API administrativa retornou HTTP ${protectedResponse.status}, esperado 401.`);

  if (process.env.STATUS_SMOKE_EXPECT_PUSH === "1") {
    const [manifestResponse, worker, configResponse] = await Promise.all(
      ["/status.webmanifest", "/status-sw.js", "/api/v1/push/config"].map(path => fetch(url(path))),
    );
    assert(publicHtml.includes('href="/status.webmanifest"') && publicHtml.includes('data-push-enabled="true"'), "O SSR não anuncia a instalação e os avisos.");
    assert(manifestResponse.ok && manifestResponse.headers.get("content-type")?.includes("json"), "Manifesto PWA inválido.");
    const manifest = await manifestResponse.json();
    assert(manifest.start_url === "/" && manifest.display === "standalone" && manifest.icons?.length >= 2, "Manifesto sem instalação da página pública.");
    assert(worker.ok && worker.headers.get("content-type")?.includes("javascript") && (await worker.text()).includes("notificationclick"), "Service worker de avisos indisponível.");
    const config = await configResponse.json();
    assert(configResponse.ok && configResponse.headers.get("cache-control") === "no-store" && config.enabled === true && /^[\w-]{87}$/.test(config.publicKey), "Configuração pública de Web Push inválida.");
    assert(Object.keys(config).every(key => ["enabled", "publicKey"].includes(key)), "A configuração pública expõe campos inesperados.");
  }

  process.stdout.write(`Smoke do Status aprovado para ${origin.origin}.\n`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    process.stderr.write(`Smoke do Status falhou: ${error instanceof Error ? error.message : "erro desconhecido"}\n`);
    process.exit(1);
  });
}
