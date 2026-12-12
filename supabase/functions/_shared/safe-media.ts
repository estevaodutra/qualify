// Download de mídia recebida por webhook sem expor a API key do WAHA nem permitir SSRF.
//
// - A key do WAHA só vai no cabeçalho quando o host da URL é o do WAHA
//   (WAHA_BASE_URL ou a lista WAHA_MEDIA_HOSTS, separada por vírgula).
// - Hosts internos (localhost, IPs privados, nomes sem ponto como "kong") são recusados,
//   a menos que sejam o próprio host do WAHA configurado.
// - Redirecionamentos não são seguidos, para um host permitido não levar a outro.
// - Sem nenhuma das duas variáveis configurada, funciona como antes (com aviso no log).

const PRIVATE_IPV4 = [
  /^127\./, /^10\./, /^192\.168\./, /^169\.254\./, /^0\./,
  /^172\.(1[6-9]|2\d|3[01])\./, /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./,
];

function wahaHosts(): Set<string> {
  const hosts = new Set<string>();
  const base = Deno.env.get("WAHA_BASE_URL");
  if (base) {
    try { hosts.add(new URL(base).host.toLowerCase()); } catch { /* ignora URL inválida */ }
  }
  for (const host of (Deno.env.get("WAHA_MEDIA_HOSTS") ?? "").split(",")) {
    const clean = host.trim().toLowerCase();
    if (clean) hosts.add(clean);
  }
  return hosts;
}

function isInternalHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".internal") || host.endsWith(".local")) return true;
  if (!host.includes(".") && !host.includes(":")) return true; // nomes de serviço do docker (kong, db, waha...)
  if (PRIVATE_IPV4.some((re) => re.test(host))) return true;
  if (host.includes(":")) return host === "::1" || host.startsWith("fc") || host.startsWith("fd") || host.startsWith("fe80");
  return false;
}

export function resolveWahaApiKey(...candidates: unknown[]): string {
  for (const candidate of [...candidates, Deno.env.get("WAHA_API_KEY")]) {
    if (typeof candidate === "string" && candidate.trim()) return candidate.trim();
  }
  return "";
}

/** Baixa a mídia ou devolve null se a URL não for permitida ou o download falhar. */
export async function fetchInboundMedia(rawUrl: string, wahaApiKey: string, timeoutMs = 30000) {
  let url: URL;
  try { url = new URL(rawUrl); } catch { return null; }
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;
  if (url.username || url.password) return null;

  const allowedHosts = wahaHosts();
  const headers: Record<string, string> = {};

  if (allowedHosts.size === 0) {
    // Modo de transição: sem WAHA_BASE_URL/WAHA_MEDIA_HOSTS, mantém o comportamento antigo para não quebrar o
    // recebimento de mídia. Configure as variáveis para ativar o bloqueio.
    console.warn("[safe-media] WAHA_BASE_URL/WAHA_MEDIA_HOSTS não configurados: download sem restrição de host.");
    if (wahaApiKey) headers["X-Api-Key"] = wahaApiKey;
  } else {
    const isWahaHost = allowedHosts.has(url.host.toLowerCase());
    if (!isWahaHost && isInternalHost(url.hostname)) {
      console.warn(`[safe-media] Download recusado para host interno: ${url.hostname}`);
      return null;
    }
    if (isWahaHost && wahaApiKey) headers["X-Api-Key"] = wahaApiKey;
  }

  try {
    const redirect: RequestRedirect = allowedHosts.size === 0 ? "follow" : "manual";
    const response = await fetch(url, { headers, redirect, signal: AbortSignal.timeout(timeoutMs) });
    if (!response.ok) {
      console.warn(`[safe-media] Mídia não baixada de ${url.host} (status ${response.status})`);
      return null;
    }
    return response;
  } catch (error) {
    console.warn(`[safe-media] Falha ao baixar mídia de ${url.host}:`, (error as Error)?.message);
    return null;
  }
}
