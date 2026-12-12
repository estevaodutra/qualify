import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Megaphone, Users, Tag, ShieldCheck } from "lucide-react";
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

// Config do bloco "Disparo em massa": escolhe um público (membros de campanhas
// de grupo ou leads com tags) e o fluxo que cada lead vai receber. Na execução,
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

  const { data: groupCampaigns = [] } = useQuery({
    queryKey: ["bulk_dispatch_group_campaigns", activeCompanyId],
    queryFn: async () => {
      let query = supabase.from("group_campaigns").select("id, name").order("name", { ascending: true });
      if (activeCompanyId) query = query.eq("company_id", activeCompanyId);
      const { data, error } = await query;
      if (error) throw error;
      return (data || []) as { id: string; name: string }[];
    },
  });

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

  const toggleGroupCampaign = (id: string) => {
    const next = groupCampaignIds.includes(id) ? groupCampaignIds.filter((g) => g !== id) : [...groupCampaignIds, id];
    onChange({
      groupCampaignIds: next,
      groupCampaignNames: groupCampaigns.filter((g) => next.includes(g.id)).map((g) => g.name),
    });
  };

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
            { value: "group_campaign", label: "Membros de grupos", icon: Users },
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
              <Label className="text-xs font-semibold text-slate-700">Campanhas de grupo</Label>
              <span className="text-[11px] text-slate-400">{groupCampaignIds.length} selecionada(s)</span>
            </div>
            <div className="max-h-48 overflow-y-auto border border-slate-200 rounded-xl p-2 space-y-1 bg-slate-50/50">
              {groupCampaigns.length === 0 ? (
                <p className="text-[11px] text-slate-400 p-2 text-center">Nenhuma campanha de grupo encontrada.</p>
              ) : (
                groupCampaigns.map((g) => (
                  <div
                    key={g.id}
                    onClick={() => toggleGroupCampaign(g.id)}
                    className="flex items-center justify-between p-1.5 rounded-lg hover:bg-slate-100 cursor-pointer text-xs"
                  >
                    <span className="font-medium text-slate-700">{g.name}</span>
                    <Checkbox checked={groupCampaignIds.includes(g.id)} className="pointer-events-none" />
                  </div>
                ))
              )}
            </div>
            <p className="text-[11px] text-slate-500 leading-relaxed">
              Usa os membros ativos sincronizados de cada campanha (página Groups).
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
