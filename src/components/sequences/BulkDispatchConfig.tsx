import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Megaphone, Users, Tag, ShieldCheck, Folder, ChevronRight } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { useCompany } from "@/contexts/CompanyContext";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Checkbox } from "@/components/ui/checkbox";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { cn } from "@/lib/utils";

interface BulkDispatchConfigProps {
  config: Record<string, unknown>;
  onChange: (updates: Record<string, unknown>) => void;
}

// Config do bloco "Disparo em massa": escolhe um público (membros dos grupos /
// pastas da página Groups, ou leads com tags) e o fluxo que cada lead vai receber. Na execução,
// o execute-message cria um disparo (broadcast_campaigns) com esse público e o
// motor de disparos manda 1 por vez com intervalo aleatório anti-ban.
export function BulkDispatchConfig({ config, onChange }: BulkDispatchConfigProps) {
  const { activeCompanyId } = useCompany();
  const [tagSearch, setTagSearch] = useState("");

  const audienceSource = (config.audienceSource as string) || "group_campaign";
  const groupCampaignIds = (config.groupCampaignIds as string[]) || [];
  const tags = (config.tags as string[]) || [];
  const tagMatchMode = (config.tagMatchMode as string) || "ANY";
  const minDelayMinutes = Math.round(((config.minDelaySeconds as number) ?? 180) / 60);
  const maxDelayMinutes = Math.round(((config.maxDelaySeconds as number) ?? 300) / 60);

  const groupFolderIds = (config.groupFolderIds as string[]) || [];

  // Mesmos grupos e pastas da página Groups: cada grupo é uma linha de
  // group_campaigns cadastrada no CRM (flag no config ou atribuída a uma pasta)
  // e as pastas vêm de group_folders / group_folder_assignments.
  const { data: groupsData = { folders: [], groups: [] } } = useQuery({
    queryKey: ["bulk_dispatch_group_folders", activeCompanyId],
    enabled: !!activeCompanyId,
    queryFn: async () => {
      const [foldersRes, assignRes, groupsRes] = await Promise.all([
        supabase.from("group_folders" as any).select("id, name, color, position").eq("company_id", activeCompanyId!).order("position", { ascending: true }),
        supabase.from("group_folder_assignments" as any).select("group_id, folder_id").eq("company_id", activeCompanyId!),
        supabase.from("group_campaigns").select("id, name, group_name, group_jid, config").eq("company_id", activeCompanyId!),
      ]);
      const folderOf = new Map<string, string>();
      ((assignRes.data || []) as any[]).forEach((a) => { if (a.group_id && a.folder_id) folderOf.set(a.group_id, a.folder_id); });
      const groups = ((groupsRes.data || []) as any[])
        .filter((g) => {
          const cfg = g.config || {};
          return !!g.group_jid && (cfg.is_crm_group === true || cfg.registered_in_crm === true || folderOf.has(g.id));
        })
        .map((g) => ({ id: g.id as string, name: (g.group_name || g.name || "Grupo WhatsApp") as string, folderId: folderOf.get(g.id) || null }))
        .sort((a, b) => a.name.localeCompare(b.name, "pt-BR", { numeric: true, sensitivity: "base" }));
      const folders = ((foldersRes.data || []) as any[]).map((f) => ({ id: f.id as string, name: f.name as string, color: (f.color || "#6366f1") as string }));
      return { folders, groups };
    },
  });
  const groupCampaigns = groupsData.groups;
  const [groupSearch, setGroupSearch] = useState("");
  const [expandedFolders, setExpandedFolders] = useState<Record<string, boolean>>({});

  const { data: companyTags = [] } = useQuery({
    queryKey: ["bulk_dispatch_tags", activeCompanyId],
    queryFn: async () => {
      if (!activeCompanyId) return [];
      const { data, error } = await supabase.from("tags").select("name").eq("company_id", activeCompanyId).order("name");
      if (error) throw error;
      return Array.from(new Set((data || []).map((t: { name: string }) => t.name).filter(Boolean)));
    },
  });

  const { data: workflows = [] } = useQuery({
    queryKey: ["bulk_dispatch_workflows", activeCompanyId],
    queryFn: async () => {
      let query = supabase.from("message_sequences").select("id, name, active").order("name", { ascending: true });
      if (activeCompanyId) query = query.eq("company_id", activeCompanyId);
      const { data, error } = await query;
      if (error) throw error;
      return (data || []) as { id: string; name: string; active: boolean | null }[];
    },
  });

  const { data: instances = [] } = useQuery({
    queryKey: ["bulk_dispatch_instances", activeCompanyId],
    queryFn: async () => {
      let query = supabase.from("instances").select("id, name, status").order("name", { ascending: true });
      if (activeCompanyId) query = query.eq("company_id", activeCompanyId);
      const { data, error } = await query;
      if (error) throw error;
      return (data || []) as { id: string; name: string; status: string | null }[];
    },
  });

  const filteredTags = useMemo(
    () => companyTags.filter((t) => t.toLowerCase().includes(tagSearch.toLowerCase())),
    [companyTags, tagSearch],
  );

  // Nome curto para o card do canvas: pastas primeiro, depois grupos avulsos.
  const audienceNames = (folderIds: string[], groupIds: string[]) => [
    ...groupsData.folders.filter((f) => folderIds.includes(f.id)).map((f) => `📁 ${f.name}`),
    ...groupCampaigns.filter((g) => groupIds.includes(g.id)).map((g) => g.name),
  ];

  const toggleGroupCampaign = (id: string) => {
    const next = groupCampaignIds.includes(id) ? groupCampaignIds.filter((g) => g !== id) : [...groupCampaignIds, id];
    onChange({ groupCampaignIds: next, groupCampaignNames: audienceNames(groupFolderIds, next) });
  };

  // Selecionar a pasta inteira inclui também os grupos que entrarem nela depois.
  const toggleFolder = (id: string) => {
    const next = groupFolderIds.includes(id) ? groupFolderIds.filter((f) => f !== id) : [...groupFolderIds, id];
    onChange({ groupFolderIds: next, groupCampaignNames: audienceNames(next, groupCampaignIds) });
  };

  const searchTerm = groupSearch.trim().toLowerCase();
  const folderSections = [
    ...groupsData.folders.map((f) => ({ ...f, groups: groupCampaigns.filter((g) => g.folderId === f.id) })),
    { id: "__none", name: "Sem pasta", color: "#94a3b8", groups: groupCampaigns.filter((g) => !g.folderId) },
  ]
    .map((s) => ({ ...s, groups: searchTerm ? s.groups.filter((g) => g.name.toLowerCase().includes(searchTerm)) : s.groups }))
    .filter((s) => s.groups.length > 0 || (s.id !== "__none" && !searchTerm));

  const toggleTag = (tag: string) => {
    onChange({ tags: tags.includes(tag) ? tags.filter((t) => t !== tag) : [...tags, tag] });
  };

  const setDelay = (field: "minDelaySeconds" | "maxDelaySeconds", minutes: number) => {
    const seconds = Math.max(0, Math.round(minutes * 60));
    const updates: Record<string, unknown> = { [field]: seconds };
    // Mantém min <= max
    if (field === "minDelaySeconds" && seconds > ((config.maxDelaySeconds as number) ?? 300)) updates.maxDelaySeconds = seconds;
    if (field === "maxDelaySeconds" && seconds < ((config.minDelaySeconds as number) ?? 180)) updates.minDelaySeconds = seconds;
    onChange(updates);
  };

  return (
    <div className="space-y-5">
      <div className="rounded-xl border border-violet-500/20 bg-violet-50/50 p-3.5 space-y-2">
        <div className="flex items-center gap-2 text-violet-800 font-semibold text-sm">
          <Megaphone className="h-4 w-4 text-violet-600" />
          <span>Disparo em massa</span>
        </div>
        <p className="text-xs text-violet-700/90 leading-relaxed">
          Quando o fluxo chegar neste bloco (por exemplo, por um gatilho agendado), todos os leads do público
          abaixo entram na fila de <strong>Disparos</strong> e recebem o fluxo escolhido, um por vez, com
          intervalo aleatório anti-ban. Acompanhe o andamento na página Disparos.
        </p>
      </div>

      {/* Público */}
      <div className="space-y-2">
        <Label className="text-xs font-semibold text-slate-700">Público</Label>
        <div className="grid grid-cols-2 gap-2">
          {[
            { value: "group_campaign", label: "Grupos da Qualify", icon: Users },
            { value: "tags", label: "Leads com tags", icon: Tag },
          ].map((opt) => (
            <button
              key={opt.value}
              type="button"
              onClick={() => onChange({ audienceSource: opt.value })}
              className={cn(
                "flex items-center gap-2 rounded-xl border p-2.5 text-xs font-semibold transition-colors",
                audienceSource === opt.value
                  ? "border-violet-400 bg-violet-50 text-violet-800"
                  : "border-slate-200 bg-white text-slate-600 hover:bg-slate-50",
              )}
            >
              <opt.icon className="h-3.5 w-3.5" />
              {opt.label}
            </button>
          ))}
        </div>
      </div>

      {audienceSource === "group_campaign" ? (
        <div className="space-y-3">
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <Label className="text-xs font-semibold text-slate-700">Pastas e grupos</Label>
              <span className="text-[11px] text-slate-400">
                {groupFolderIds.length} pasta(s) · {groupCampaignIds.length} grupo(s)
              </span>
            </div>
            <Input
              placeholder="Buscar grupo..."
              value={groupSearch}
              onChange={(e) => setGroupSearch(e.target.value)}
              className="h-8 text-xs rounded-xl"
            />
            <div className="max-h-72 overflow-y-auto border border-slate-200 rounded-xl p-2 space-y-1 bg-slate-50/50">
              {folderSections.length === 0 ? (
                <p className="text-[11px] text-slate-400 p-2 text-center">
                  {groupCampaigns.length === 0 ? "Nenhum grupo cadastrado na página Groups." : "Nenhum grupo encontrado."}
                </p>
              ) : (
                folderSections.map((section) => {
                  const isFolder = section.id !== "__none";
                  const folderSelected = isFolder && groupFolderIds.includes(section.id);
                  const expanded = !!searchTerm || !!expandedFolders[section.id];
                  return (
                    <div key={section.id} className="rounded-lg">
                      <div className="flex items-center gap-1.5 p-1.5 rounded-lg hover:bg-slate-100 text-xs">
                        <button
                          type="button"
                          onClick={() => setExpandedFolders((prev) => ({ ...prev, [section.id]: !prev[section.id] }))}
                          className="flex items-center gap-1.5 flex-1 min-w-0 text-left"
                        >
                          <ChevronRight className={cn("h-3.5 w-3.5 text-slate-400 transition-transform shrink-0", expanded && "rotate-90")} />
                          <Folder className="h-3.5 w-3.5 shrink-0" style={{ color: section.color }} />
                          <span className="font-semibold text-slate-700 truncate">{section.name}</span>
                          <span className="text-[10px] text-slate-400 shrink-0">({section.groups.length})</span>
                        </button>
                        {isFolder && (
                          <div
                            onClick={() => toggleFolder(section.id)}
                            className="flex items-center gap-1.5 cursor-pointer shrink-0"
                            title="Selecionar a pasta inteira (inclui grupos adicionados depois)"
                          >
                            <span className="text-[10px] text-slate-500">Pasta inteira</span>
                            <Checkbox checked={folderSelected} className="pointer-events-none" />
                          </div>
                        )}
                      </div>
                      {expanded && (
                        <div className="ml-5 border-l border-slate-200 pl-2 space-y-0.5">
                          {section.groups.length === 0 ? (
                            <p className="text-[11px] text-slate-400 p-1.5">Pasta vazia.</p>
                          ) : (
                            section.groups.map((g) => {
                              const coveredByFolder = folderSelected;
                              return (
                                <div
                                  key={g.id}
                                  onClick={() => { if (!coveredByFolder) toggleGroupCampaign(g.id); }}
                                  className={cn(
                                    "flex items-center justify-between p-1.5 rounded-lg text-xs",
                                    coveredByFolder ? "opacity-60 cursor-default" : "hover:bg-slate-100 cursor-pointer",
                                  )}
                                >
                                  <span className="font-medium text-slate-700 truncate">{g.name}</span>
                                  <Checkbox
                                    checked={coveredByFolder || groupCampaignIds.includes(g.id)}
                                    className="pointer-events-none"
                                  />
                                </div>
                              );
                            })
                          )}
                        </div>
                      )}
                    </div>
                  );
                })
              )}
            </div>
            <p className="text-[11px] text-slate-500 leading-relaxed">
              Mesmos grupos e pastas da página Groups. Usa os membros ativos sincronizados de cada grupo.
              Marque a pasta inteira ou abra a pasta e escolha grupos.
            </p>
          </div>
          <div className="flex items-start justify-between gap-3 rounded-xl border border-slate-200 bg-white p-3">
            <div className="space-y-0.5">
              <Label className="text-xs font-semibold text-slate-700">Cadastrar membros que ainda não são leads</Label>
              <p className="text-[11px] text-slate-500 leading-relaxed">
                Desligado: membros sem lead com o mesmo telefone ficam de fora do disparo.
              </p>
            </div>
            <Switch
              checked={config.createMissingLeads !== false}
              onCheckedChange={(v) => onChange({ createMissingLeads: v })}
            />
          </div>
        </div>
      ) : (
        <div className="space-y-3">
          <div className="space-y-2">
            <Label className="text-xs font-semibold text-slate-700">Regra das tags</Label>
            <Select value={tagMatchMode} onValueChange={(v) => onChange({ tagMatchMode: v })}>
              <SelectTrigger className="rounded-xl border-slate-200 text-xs h-9">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="ANY">Lead possui QUALQUER uma das tags</SelectItem>
                <SelectItem value="ALL">Lead possui TODAS as tags</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <Label className="text-xs font-semibold text-slate-700">Tags</Label>
              <span className="text-[11px] text-slate-400">{tags.length} selecionada(s)</span>
            </div>
            <Input
              placeholder="Buscar tag..."
              value={tagSearch}
              onChange={(e) => setTagSearch(e.target.value)}
              className="h-8 text-xs rounded-xl"
            />
            <div className="max-h-48 overflow-y-auto border border-slate-200 rounded-xl p-2 space-y-1 bg-slate-50/50">
              {filteredTags.length === 0 ? (
                <p className="text-[11px] text-slate-400 p-2 text-center">
                  {companyTags.length === 0 ? "Nenhuma tag cadastrada no workspace." : "Nenhuma tag encontrada."}
                </p>
              ) : (
                filteredTags.map((tag) => (
                  <div
                    key={tag}
                    onClick={() => toggleTag(tag)}
                    className="flex items-center justify-between p-1.5 rounded-lg hover:bg-slate-100 cursor-pointer text-xs"
                  >
                    <span className="font-medium text-slate-700">{tag}</span>
                    <Checkbox checked={tags.includes(tag)} className="pointer-events-none" />
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      )}

      {/* Fluxo por lead */}
      <div className="space-y-2">
        <Label className="text-xs font-semibold text-slate-700">Fluxo que cada lead vai receber</Label>
        <Select
          value={(config.targetWorkflowId as string) || ""}
          onValueChange={(val) => {
            const wf = workflows.find((w) => w.id === val);
            onChange({ targetWorkflowId: val, targetWorkflowName: wf?.name || "Workflow" });
          }}
        >
          <SelectTrigger className="rounded-xl border-slate-200 h-10 text-xs">
            <SelectValue placeholder="Selecione o fluxo da mensagem..." />
          </SelectTrigger>
          <SelectContent className="max-h-72">
            {workflows.map((wf) => (
              <SelectItem key={wf.id} value={wf.id}>
                {wf.name}{wf.active ? "" : " (inativo)"}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <p className="text-[11px] text-slate-500 leading-relaxed">
          Use um fluxo separado com a mensagem (ex.: um bloco Mensagem). Não escolha este mesmo fluxo.
        </p>
      </div>

      <div className="space-y-2">
        <Label className="text-xs font-semibold text-slate-700">Instância de envio</Label>
        <Select
          value={(config.instanceId as string) || "__default"}
          onValueChange={(val) => onChange({ instanceId: val === "__default" ? null : val })}
        >
          <SelectTrigger className="rounded-xl border-slate-200 h-9 text-xs">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="__default">Padrão do fluxo</SelectItem>
            {instances.map((inst) => (
              <SelectItem key={inst.id} value={inst.id}>
                {inst.name}{inst.status === "connected" ? "" : ` (${inst.status || "desconectada"})`}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      {/* Anti-ban */}
      <div className="rounded-xl border border-slate-200 bg-white p-3 space-y-2.5">
        <div className="flex items-center gap-2 text-xs font-semibold text-slate-700">
          <ShieldCheck className="h-3.5 w-3.5 text-emerald-600" />
          Intervalo entre envios (anti-ban)
        </div>
        <div className="grid grid-cols-2 gap-2">
          <div className="space-y-1">
            <Label className="text-[11px] text-slate-500">Mínimo (min)</Label>
            <Input
              type="number"
              min={0}
              value={minDelayMinutes}
              onChange={(e) => setDelay("minDelaySeconds", Number(e.target.value) || 0)}
              className="h-8 text-xs rounded-lg"
            />
          </div>
          <div className="space-y-1">
            <Label className="text-[11px] text-slate-500">Máximo (min)</Label>
            <Input
              type="number"
              min={0}
              value={maxDelayMinutes}
              onChange={(e) => setDelay("maxDelaySeconds", Number(e.target.value) || 0)}
              className="h-8 text-xs rounded-lg"
            />
          </div>
        </div>
        <p className="text-[11px] text-slate-500 leading-relaxed">
          Um lead por vez, com espera aleatória entre o mínimo e o máximo. Padrão: 3 a 5 minutos.
        </p>
      </div>
    </div>
  );
}
