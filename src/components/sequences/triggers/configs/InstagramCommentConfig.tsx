import { useState } from "react";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { supabase } from "@/integrations/supabase/client";
import { useCompany } from "@/contexts/CompanyContext";
import { criafyService } from "@/services/criafy/criafyService";
import type { TriggerConfigComponentProps } from "../types";

function postPath(link: string): string {
  try {
    const url = new URL(link.trim());
    if (!["instagram.com", "www.instagram.com", "m.instagram.com"].includes(url.hostname)) return "";
    return url.pathname.match(/^\/(?:p|reel|reels|tv)\/([\w-]+)\/?$/)?.[1] ?? "";
  } catch {
    return "";
  }
}

export function InstagramCommentConfig({ config, onChange }: TriggerConfigComponentProps) {
  const { activeCompanyId } = useCompany();
  const [link, setLink] = useState("");
  const accountId = String(config.instagramAccountId ?? "");
  const mediaId = String(config.mediaId ?? "");
  const accounts = useQuery({
    queryKey: ["instagram-trigger-accounts", activeCompanyId],
    enabled: Boolean(activeCompanyId),
    queryFn: async () => {
      const { data, error } = await (supabase as any).from("criafy_instagram_accounts")
        .select("id, instagram_account_id, username")
        .eq("company_id", activeCompanyId!)
        .eq("connection_status", "CONNECTED")
        .order("username");
      if (error) throw error;
      return data as Array<{ id: string; instagram_account_id: string | null; username: string }>;
    },
  });
  const account = accounts.data?.find((item) => item.instagram_account_id === accountId);
  const feed = useInfiniteQuery({
    queryKey: ["instagram-trigger-posts", account?.id],
    enabled: Boolean(account),
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) => criafyService.getInstagramFeed(account!.id, pageParam),
    getNextPageParam: (page) => page.paging?.next ? page.paging.cursors?.after : undefined,
  });
  const shortcode = postPath(link);
  const posts = feed.data?.pages.flatMap((page) => page.posts).filter((post) =>
    !link.trim() || (shortcode && postPath(post.permalink ?? "") === shortcode)) ?? [];

  return (
    <div className="space-y-4 rounded-xl border p-4">
      <label className="block space-y-1">
        <span>Conta do Instagram</span>
        <select
          className="w-full rounded-md border bg-background p-2"
          value={accountId}
          onChange={(event) => {
            setLink("");
            onChange({ ...config, instagramAccountId: event.target.value, mediaId: "" });
          }}
        >
          <option value="">{accounts.isLoading ? "Carregando contas…" : "Selecione uma conta"}</option>
          {accountId && !account && <option value={accountId} disabled>Conta indisponível</option>}
          {accounts.data?.filter((item) => item.instagram_account_id).map((item) => (
            <option key={item.id} value={item.instagram_account_id!}>@{item.username}</option>
          ))}
        </select>
      </label>
      {accounts.isError && <p role="alert">Não foi possível carregar as contas do Instagram.</p>}
      {!accounts.isLoading && !accounts.data?.length && (
        <Link className="text-sm underline" to="/settings/connections?channel=instagram">Conectar Instagram em Conexões</Link>
      )}
      <label className="block space-y-1">
        <span>Colar link da publicação (opcional)</span>
        <Input type="url" placeholder="https://www.instagram.com/p/..." value={link}
          disabled={!account} onChange={(event) => setLink(event.target.value)} />
      </label>
      <label className="block space-y-1">
        <span>Publicação</span>
        <select className="w-full rounded-md border bg-background p-2" disabled={!account}
          value={posts.some((post) => post.id === mediaId) ? mediaId : ""}
          onChange={(event) => onChange({ ...config, mediaId: event.target.value })}>
          <option value="">{feed.isFetching ? "Carregando publicações…" : "Selecione uma publicação"}</option>
          {posts.map((post) => (
            <option key={post.id} value={post.id}>
              {(post.caption?.trim().replace(/\s+/g, " ").slice(0, 72) || "Publicação sem legenda")}
              {" · "}{new Date(post.timestamp).toLocaleDateString("pt-BR")}
            </option>
          ))}
        </select>
      </label>
      {mediaId && !posts.some((post) => post.id === mediaId) && (
        <p className="text-sm text-muted-foreground">Este gatilho tem uma publicação salva. Selecione outra para substituí-la.</p>
      )}
      {feed.isError && <p role="alert">Não foi possível carregar as publicações desta conta.</p>}
      {link.trim() && !shortcode && <p role="alert">Cole um link de publicação ou Reel do Instagram.</p>}
      {shortcode && !feed.isFetching && !feed.isError && posts.length === 0 && (
        <p className="text-sm text-muted-foreground">Link não encontrado nas publicações carregadas desta conta.</p>
      )}
      {feed.hasNextPage && (
        <Button type="button" variant="outline" disabled={feed.isFetching}
          onClick={() => void feed.fetchNextPage()}>Carregar mais publicações</Button>
      )}
      <label className="block space-y-1">
        <span>Palavra-chave (opcional)</span>
        <Input placeholder="Ex.: QUERO" value={String(config.keyword ?? "")}
          onChange={(event) => onChange({ ...config, keyword: event.target.value })} />
      </label>
      <p className="text-xs text-muted-foreground">
        O disparo automático depende da integração do webhook com o workflow.
      </p>
    </div>
  );
}
