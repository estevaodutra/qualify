// Regra única para decidir se um destino de WhatsApp é grupo ou contato e como enviá-lo ao WAHA.
// Antes ficava copiada em whatsapp-client.ts e n8n-router.ts.
//
// - Grupo: termina em @g.us ou -group, ou os dígitos começam com 1203 / têm mais de 15 dígitos.
//   É enviado como "<dígitos>@g.us".
// - Contato: só os dígitos do número (sem @c.us, @s.whatsapp.net ou outro sufixo).

export function isGroupTarget(value: string | null | undefined): boolean {
  const val = String(value || "");
  if (!val) return false;
  if (val.includes("@s.whatsapp.net") || val.includes("@c.us")) return false;
  if (val.includes("@g.us") || val.includes("-group")) {
    const clean = val.replace("-group", "").replace("@g.us", "").replace(/\D/g, "");
    return clean.startsWith("1203") || clean.length > 15 || val.split(/[@-]/)[0].includes("-");
  }
  const clean = val.replace(/\D/g, "");
  return clean.startsWith("1203") || clean.length > 15;
}

export function toGroupJid(value: string): string {
  // Grupos antigos têm hífen no ID (telefone-data de criação); sem ele o WhatsApp não acha o grupo.
  const oldGroup = String(value || "").trim().match(/^(\d{10,15}-\d{9,11})(@g\.us)?$/);
  if (oldGroup) return `${oldGroup[1]}@g.us`;
  const digits = String(value || "").replace("-group", "").replace("@g.us", "").replace(/\D/g, "");
  return `${digits}@g.us`;
}

export function toContactNumber(value: string): string {
  return String(value || "")
    .replace("@s.whatsapp.net", "")
    .replace("@c.us", "")
    .replace("-group", "")
    .replace("@g.us", "")
    .replace(/\D/g, "");
}

/** Converte qualquer forma de destino no formato que o WAHA espera. */
export function normalizeTarget(value: string | null | undefined): { isGroup: boolean; target: string } {
  const val = String(value || "");
  if (!val) return { isGroup: false, target: "" };
  const isGroup = isGroupTarget(val);
  return { isGroup, target: isGroup ? toGroupJid(val) : toContactNumber(val) };
}

/** Ajusta JIDs de grupo dentro de um payload qualquer: o WAHA usa sempre @g.us, nunca -group. */
export function normalizeGroupJids<T>(obj: T): T {
  if (obj === null || obj === undefined) return obj;
  if (typeof obj === "string") {
    return (obj.includes("-group") ? obj.replace("-group", "@g.us") : obj) as unknown as T;
  }
  if (Array.isArray(obj)) return obj.map((item) => normalizeGroupJids(item)) as unknown as T;
  if (typeof obj === "object") {
    const copy: Record<string, unknown> = {};
    for (const key of Object.keys(obj as Record<string, unknown>)) {
      copy[key] = normalizeGroupJids((obj as Record<string, unknown>)[key]);
    }
    return copy as T;
  }
  return obj;
}
