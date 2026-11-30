import { lookup } from "node:dns/promises";
import type { LookupAddress } from "node:dns";
import { request, type RequestOptions } from "node:https";
import { isIP, type TcpNetConnectOpts } from "node:net";
import { Readable } from "node:stream";
import { UnsafeProbeTargetError } from "../../probes";

function globalIpv4(address: string): boolean {
  const [a, b, c] = address.split(".").map(Number);
  return a > 0 && a < 224 && a !== 10 && a !== 127 &&
    !(a === 100 && b >= 64 && b <= 127) &&
    !(a === 169 && b === 254) &&
    !(a === 172 && b >= 16 && b <= 31) &&
    !(a === 192 && (b === 168 || (b === 0 && (c === 0 || c === 2)) || (b === 88 && c === 99))) &&
    !(a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100))) &&
    !(a === 203 && b === 0 && c === 113);
}

export function isPublicProbeAddress(address: string): boolean {
  const ip = isIP(address);
  if (ip === 4) return globalIpv4(address);
  if (ip !== 6 || address.includes("%")) return false;
  const canonical = new URL(`https://[${address}]`).hostname.slice(1, -1);
  const [first, second] = canonical.split(":").map((word) => Number.parseInt(word || "0", 16));
  if (first < 0x2000 || first > 0x3fff) return false;
  return first !== 0x2002 && !(first === 0x2001 && (second < 0x200 || second === 0x0db8)) &&
    !(first === 0x3fff && second < 0x1000);
}

function abortableLookup(hostname: string, signal: AbortSignal) {
  return new Promise<LookupAddress[]>((resolve, reject) => {
    signal.throwIfAborted();
    const abort = () => reject(signal.reason);
    signal.addEventListener("abort", abort, { once: true });
    void lookup(hostname, { all: true, verbatim: true }).then(resolve, reject).finally(() => signal.removeEventListener("abort", abort));
  });
}

export const nodeProbeFetch: typeof fetch = async (input, init) => {
  if ((typeof input !== "string" && !(input instanceof URL)) || init?.method !== "GET" || init.redirect !== "manual" || !init.signal) {
    throw new UnsafeProbeTargetError();
  }
  const target = new URL(input);
  const { hostname } = target;
  if (target.protocol !== "https:" || isIP(hostname) || hostname.startsWith("[") || target.port ||
      target.username || target.password || target.hash || target.search) throw new UnsafeProbeTargetError();
  const signal = init.signal;
  const addresses = await abortableLookup(hostname, signal);
  if (!Array.isArray(addresses) || addresses.length === 0 || addresses.some(({ address }) => !isPublicProbeAddress(address))) {
    throw new UnsafeProbeTargetError();
  }
  signal.throwIfAborted();
  return new Promise<Response>((resolve, reject) => {
    const options: RequestOptions & Pick<TcpNetConnectOpts, "autoSelectFamily"> = {
      agent: false,
      method: "GET",
      headers: { Accept: new Headers(init.headers).get("accept") ?? "*/*" },
      servername: hostname,
      rejectUnauthorized: true,
      autoSelectFamily: true,
      signal,
      lookup: (_hostname, options, callback) => {
        if (options.all) callback(null, addresses);
        else callback(null, addresses[0].address, addresses[0].family);
      },
    };
    const outgoing = request(target, options, (incoming) => {
      const status = incoming.statusCode != null && incoming.statusCode >= 200 ? incoming.statusCode : 502;
      const statusHasBody = ![204, 205, 304].includes(status);
      if (!statusHasBody) incoming.resume();
      const body = statusHasBody ? Readable.toWeb(incoming) as ReadableStream<Uint8Array> : null;
      resolve(new Response(body, { status }));
    });
    outgoing.once("error", reject);
    outgoing.end();
  });
};
