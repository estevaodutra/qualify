import { Link } from "react-router-dom";
import React, { useState, useEffect } from "react";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import {
  Instagram,
  Youtube,
  Music,
  Sparkles,
  Loader2,
} from "lucide-react";
import { toast } from "sonner";
import { useCompany } from "@/contexts/CompanyContext";
import { criafyService } from "@/services/criafy/criafyService";

interface AddAccountModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  instagramOnly?: boolean;
}

type SocialPlatform = "instagram" | "tiktok" | "youtube";

export function AddAccountModal({ open, onOpenChange, instagramOnly = false }: AddAccountModalProps) {
  const { activeCompanyId } = useCompany();
  const [selectedPlatform, setSelectedPlatform] = useState<SocialPlatform>("instagram");
  const [acceptedYouTubePrivacy, setAcceptedYouTubePrivacy] = useState(false);

  const [loadingConnect, setLoadingConnect] = useState(false);

  useEffect(() => {
    if (!open) {
      setAcceptedYouTubePrivacy(false);
      setLoadingConnect(false);
    }
  }, [open]);

  const handleDirectConnect = async () => {
    if (!activeCompanyId) {
      toast.error("Nenhuma empresa selecionada na plataforma Qualify.");
      return;
    }

    setLoadingConnect(true);
    try {
      const redirectUri = `${window.location.origin}/integrations/instagram/callback`;
      const authUrl = new URL(await criafyService.getOAuthUrl(activeCompanyId, redirectUri));
      if (authUrl.protocol !== "https:" || authUrl.hostname !== "www.facebook.com" ||
          authUrl.searchParams.get("config_id") !== "1171764308576706" ||
          authUrl.searchParams.get("redirect_uri") !== redirectUri ||
          authUrl.searchParams.get("client_id") !== "1765794647815993") {
        throw new Error("O login do Instagram da Qualify ainda não está disponível.");
      }
      toast.info("Redirecionando para a autorização oficial da Meta...");
      window.location.assign(authUrl.href);
    } catch (err: any) {
      toast.error(`Erro ao iniciar conexão: ${err.message || err}`);
      setLoadingConnect(false);
    }
  };

  const handleTikTokConnect = async () => {
    if (!activeCompanyId) {
      toast.error("Selecione um workspace antes de conectar o TikTok.");
      return;
    }
    setLoadingConnect(true);
    try {
      const authUrl = await criafyService.getTikTokOAuthUrl(activeCompanyId);
      window.location.assign(authUrl);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Falha ao iniciar conexão TikTok.");
      setLoadingConnect(false);
    }
  };

  const handleYouTubeConnect = async () => {
    if (!activeCompanyId) { toast.error("Selecione um workspace antes de conectar o YouTube."); return; }
    setLoadingConnect(true);
    try {
      window.location.assign(await criafyService.getYouTubeOAuthUrl(activeCompanyId));
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Falha ao iniciar conexão YouTube.");
      setLoadingConnect(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-[520px] rounded-2xl max-h-[90vh] overflow-y-auto p-6 space-y-4">
        <DialogHeader>
          <div className="flex items-center gap-3">
            <div className="p-2.5 rounded-2xl bg-gradient-to-tr from-purple-600 via-pink-600 to-amber-500 text-white shadow-xs shrink-0">
              <Sparkles className="w-5 h-5" />
            </div>
            <div>
              <DialogTitle className="text-lg font-bold">Conectar Conta</DialogTitle>
              <DialogDescription className="text-xs text-muted-foreground">
                Selecione a plataforma e conecte sua conta oficial à empresa na Qualify.
              </DialogDescription>
            </div>
          </div>
        </DialogHeader>

        {/* 1. SELETOR DE PLATAFORMA */}
        <div className="space-y-2">
          <span className="text-[11px] font-bold uppercase tracking-wider text-muted-foreground block">
            Selecione a Plataforma
          </span>

          <div className={instagramOnly ? "hidden" : "grid grid-cols-3 gap-2.5"}>
            {/* Instagram (Ativo / Oficial) */}
            <button
              type="button"
              onClick={() => setSelectedPlatform("instagram")}
              className={`p-3 rounded-2xl border transition-all text-left flex flex-col justify-between space-y-2 relative cursor-pointer ${
                selectedPlatform === "instagram"
                  ? "border-pink-500/60 bg-pink-500/10 ring-2 ring-pink-500/30"
                  : "border-border/70 hover:border-border bg-card"
              }`}
            >
              <div className="flex items-center justify-between w-full">
                <div className="w-8 h-8 rounded-xl bg-gradient-to-tr from-amber-500 via-rose-500 to-purple-600 flex items-center justify-center text-white shadow-xs">
                  <Instagram className="w-4 h-4" />
                </div>
                {selectedPlatform === "instagram" && (
                  <span className="w-2 h-2 rounded-full bg-pink-500 animate-pulse" />
                )}
              </div>
              <div>
                <span className="font-bold text-xs text-foreground block">Instagram</span>
                <span className="text-[10px] text-muted-foreground block">Oficial Meta API</span>
              </div>
            </button>

            {/* TikTok */}
            <button
              type="button"
              onClick={() => setSelectedPlatform("tiktok")}
              className={`p-3 rounded-2xl border transition-all text-left flex flex-col justify-between space-y-2 relative cursor-pointer ${
                selectedPlatform === "tiktok"
                  ? "border-cyan-500/60 bg-cyan-500/10 ring-2 ring-cyan-500/30"
                  : "border-border/70 bg-card"
              }`}
            >
              <div className="flex items-center justify-between w-full">
                <div className="w-8 h-8 rounded-xl bg-slate-950 flex items-center justify-center text-cyan-400 shadow-xs">
                  <Music className="w-4 h-4" />
                </div>
                <Badge variant="outline" className="text-[9px] px-1.5 py-0 border-border bg-background text-muted-foreground font-semibold">
                  OAuth oficial
                </Badge>
              </div>
              <div>
                <span className="font-bold text-xs text-foreground block">TikTok</span>
                <span className="text-[10px] text-muted-foreground block">Vídeos curtos</span>
              </div>
            </button>

            {/* YouTube */}
            <button
              type="button"
              onClick={() => setSelectedPlatform("youtube")}
              className={`p-3 rounded-2xl border transition-all text-left flex flex-col justify-between space-y-2 relative cursor-pointer ${
                selectedPlatform === "youtube"
                  ? "border-red-500/60 bg-red-500/10 ring-2 ring-red-500/30"
                  : "border-border/70 bg-card"
              }`}
            >
              <div className="flex items-center justify-between w-full">
                <div className="w-8 h-8 rounded-xl bg-red-600 flex items-center justify-center text-white shadow-xs">
                  <Youtube className="w-4 h-4" />
                </div>
                <Badge variant="outline" className="text-[9px] px-1.5 py-0 border-border bg-background text-muted-foreground font-semibold">
                  OAuth oficial
                </Badge>
              </div>
              <div>
                <span className="font-bold text-xs text-foreground block">YouTube</span>
                <span className="text-[10px] text-muted-foreground block">Data API</span>
              </div>
            </button>
          </div>
        </div>

        {/* 2. ÁREA DE CONEXÃO DO INSTAGRAM */}
        {selectedPlatform === "instagram" && !instagramOnly ? (
          <Button asChild>
            <Link to="/settings/connections?channel=instagram">Conectar Instagram em Conexões</Link>
          </Button>
        ) : selectedPlatform === "instagram" ? (
          <div className="space-y-3">
            <p className="text-sm text-muted-foreground">
              Autorize a Qualify na Meta e selecione a conta profissional do Instagram.
            </p>
            <Button className="w-full" disabled={loadingConnect || !activeCompanyId} onClick={handleDirectConnect}>
              {loadingConnect ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Instagram className="mr-2 h-4 w-4" />}
              Conectar Instagram
            </Button>
          </div>
        ) : selectedPlatform === "tiktok" ? (
          <div className="space-y-3 rounded-2xl border border-border/80 bg-card p-5">
            <h4 className="text-sm font-bold">Conectar TikTok</h4>
            <p className="text-xs text-muted-foreground">
              Você será redirecionado ao TikTok para autorizar esta conta no workspace atual.
            </p>
            <Button type="button" className="w-full gap-2 bg-slate-950 text-white hover:bg-slate-800"
              onClick={handleTikTokConnect} disabled={loadingConnect}>
              {loadingConnect ? <Loader2 className="h-4 w-4 animate-spin" /> : <Music className="h-4 w-4" />}
              Autorizar com TikTok
            </Button>
          </div>
        ) : (
          <div className="space-y-3 rounded-2xl border border-border/80 bg-card p-5">
            <h4 className="text-sm font-bold">Conectar canal YouTube</h4>
            <p className="text-xs text-muted-foreground">
              Você será redirecionado ao Google para autorizar upload de vídeos e identificar seu canal.
            </p>
            <label className="flex items-start gap-2 text-xs text-muted-foreground">
              <input type="checkbox" checked={acceptedYouTubePrivacy}
                onChange={(event) => setAcceptedYouTubePrivacy(event.target.checked)} />
              <span>Li e aceito a <a href="/politica-de-privacidade" target="_blank" rel="noreferrer" className="underline">Política de Privacidade</a> e os <a href="/termos-de-uso" target="_blank" rel="noreferrer" className="underline">Termos do Criafy</a>, incluindo os <a href="https://www.youtube.com/t/terms" target="_blank" rel="noreferrer" className="underline">Termos do YouTube</a>.</span>
            </label>
            <Button type="button" className="w-full gap-2 bg-red-600 text-white hover:bg-red-700"
              onClick={handleYouTubeConnect} disabled={loadingConnect || !acceptedYouTubePrivacy}>
              {loadingConnect ? <Loader2 className="h-4 w-4 animate-spin" /> : <Youtube className="h-4 w-4" />}
              Autorizar com Google
            </Button>
          </div>
        )}

        <DialogFooter className="pt-2">
          <Button
            type="button"
            variant="outline"
            onClick={() => onOpenChange(false)}
            className="rounded-xl text-xs font-medium w-full sm:w-auto cursor-pointer"
          >
            Fechar
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
