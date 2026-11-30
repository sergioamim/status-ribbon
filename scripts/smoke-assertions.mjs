const assert = (condition, message) => {
  if (!condition) throw new Error(message);
};

const waitForWorkerPropagation = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));

export async function assertEtagRevalidation(endpoint, initialEtag, fetchImplementation = fetch, wait = waitForWorkerPropagation, maxAttempts = 10) {
  let etag = initialEtag;
  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    const revalidated = await fetchImplementation(endpoint, { headers: { "Cache-Control": "no-cache", "If-None-Match": etag } });
    if (revalidated.status === 304) {
      assert((await revalidated.text()) === "", "Resposta 304 não deve possuir corpo.");
      return;
    }
    if (revalidated.status === 200) {
      const nextEtag = revalidated.headers.get("etag");
      assert(nextEtag, "Revalidação da API retornou HTTP 200 sem ETag.");
      if (nextEtag === etag) {
        assert((await revalidated.text()).length > 0, "Revalidação da API retornou HTTP 200 sem corpo.");
        return;
      }
      if (nextEtag !== etag) {
        etag = nextEtag;
        continue;
      }
      if (attempt < maxAttempts - 1) {
        await wait(1_000);
        continue;
      }
    }
    throw new Error(`Revalidação da API retornou HTTP ${revalidated.status}, esperado 304 (ETag solicitado: ${etag}; ETag retornado: ${revalidated.headers.get("etag") ?? "ausente"}; cache: ${revalidated.headers.get("cf-cache-status") ?? "desconhecido"}).`);
  }
  throw new Error("O snapshot mudou durante todas as tentativas de revalidação.");
}
