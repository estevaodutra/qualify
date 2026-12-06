import { Check, ExternalLink, ImageIcon, Play } from "lucide-react";
import { useState } from "react";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { supabase } from "@/integrations/supabase/client";
import { useCompany } from "@/contexts/CompanyContext";
import { criafyService } from "@/services/criafy/criafyService";
import type { InstagramPost } from "@/types/criafy";
import type { TriggerConfigComponentProps } from "../types";

function postPath(link: string): string {
  try {
    const url = new URL(link.trim());
    if (url.protocol !== "https:") return "";
    if (!["instagram.com", "www.instagram.com", "m.instagram.com"].includes(url.hostname)) return "";
    return url.pathname.match(/^\/(?:p|reel|reels|tv)\/([\w-]+)\/?$/)?.[1] ?? "";
  } catch {
    return "";
  }
}

function InstagramPostPreview({ post }: { post: InstagramPost }) {
  const isVideo = post.media_type === "VIDEO";
  const firstChild = post.children?.data[0];
  const image = post.thumbnail_url || (isVideo ? undefined : post.media_url) ||
    firstChild?.thumbnail_url || (firstChild?.media_type === "IMAGE" ? firstChild.media_url : undefined);

  return (
    <div className="relative flex aspect-square items-center justify-center overflow-hidden rounded-md bg-muted text-muted-foreground">
      {image ? <img src={image} alt="" loading="lazy" className="h-full w-full object-cover" />
        : isVideo && post.media_url
          ? <video src={post.media_url} preload="metadata" muted playsInline className="h-full w-full object-cover" aria-hidden="true" />
          : <ImageIcon className="h-6 w-6" aria-hidden="true" />}
      {isVideo && <Play className="absolute right-1 top-1 h-5 w-5 rounded bg-black/75 p-1 text-white" aria-hidden="true" />}
    </div>
  );
}

function postDescription(post: InstagramPost) {
  const type = post.media_type === "VIDEO" ? "Vídeo" : post.media_type === "CAROUSEL_ALBUM" ? "Carrossel" : "Foto";
  const date = new Date(post.timestamp);
  return Number.isNaN(+date) ? type : `${type} · ${date.toLocaleDateString("pt-BR")}`;
}

export function InstagramCommentConfig({ config, onChange }: TriggerConfigComponentProps) {
  const { activeCompanyId } = useCompany();
  const [link, setLink] = useState("");
  const [showPosts, setShowPosts] = useState(false);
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
  const loadedPosts = [...new Map(feed.data?.pages.flatMap((page) => page.posts)
    .map((post) => [post.id, post] as const)).values()];
  const selectedPost = loadedPosts.find((post) => post.id === mediaId);
  const posts = loadedPosts.filter((post) =>
    !link.trim() || (shortcode && postPath(post.permalink ?? "") === shortcode));
  const postListOpen = showPosts || Boolean(link.trim());

  return (
    <div className="space-y-4 rounded-xl border p-4">
      <label className="block space-y-1">
        <span>Conta do Instagram</span>
        <select
          className="w-full rounded-md border bg-background p-2"
          value={accountId}
          onChange={(event) => {
            setLink("");
            setShowPosts(true);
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
      <div className="space-y-2">
        <p className="text-sm font-medium">Publicação</p>
        {selectedPost && (
          <div className="flex items-center gap-3 rounded-md border p-2">
            <div className="w-16 shrink-0"><InstagramPostPreview post={selectedPost} /></div>
            <div className="min-w-0 space-y-1">
              <p className="line-clamp-2 text-sm font-medium">{selectedPost.caption?.trim() || "Publicação sem legenda"}</p>
              <p className="text-xs text-muted-foreground">{postDescription(selectedPost)}</p>
              {selectedPost.permalink && postPath(selectedPost.permalink) && (
                <a className="inline-flex items-center gap-1 text-xs underline" href={selectedPost.permalink}
                  target="_blank" rel="noopener noreferrer">
                  Abrir no Instagram <ExternalLink className="h-3 w-3" aria-hidden="true" />
                </a>
              )}
            </div>
          </div>
        )}
        {mediaId && !selectedPost && !feed.isFetching && (
          <p className="text-sm text-muted-foreground">Há uma publicação salva. Carregue mais publicações para localizá-la.</p>
        )}
        <Button type="button" variant="outline" disabled={!account} aria-expanded={postListOpen}
          onClick={() => { if (postListOpen) setLink(""); setShowPosts(!postListOpen); }}>
          {postListOpen ? "Ocultar publicações" : mediaId ? "Trocar publicação" : "Ver publicações"}
        </Button>
        {postListOpen && account && (
          <div className="space-y-2">
            {feed.isFetching && <p role="status" className="text-sm text-muted-foreground">Carregando publicações…</p>}
            {feed.isError && <p role="alert">Não foi possível carregar as publicações desta conta.</p>}
            {link.trim() && !shortcode && <p role="alert">Cole um link de publicação ou Reel do Instagram.</p>}
            {!feed.isFetching && !feed.isError && posts.length === 0 && (!link.trim() || shortcode) && (
              <p className="text-sm text-muted-foreground">
                {shortcode ? "Link não encontrado nas publicações carregadas desta conta." : "Nenhuma publicação disponível."}
              </p>
            )}
            {posts.length > 0 && (
              <ul className="grid max-h-80 grid-cols-2 gap-2 overflow-y-auto pr-1" aria-label="Publicações do Instagram">
                {posts.map((post) => (
                  <li key={post.id} className="min-w-0 rounded-md border p-1.5">
                    <button type="button" aria-pressed={post.id === mediaId}
                      className="w-full rounded-md text-left focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary"
                      onClick={() => {
                        onChange({ ...config, mediaId: post.id });
                        setLink("");
                        setShowPosts(false);
                      }}>
                      <InstagramPostPreview post={post} />
                      <span className="mt-1 block truncate text-xs font-medium">{post.caption?.trim() || "Sem legenda"}</span>
                      <span className="flex items-center gap-1 text-xs text-muted-foreground">
                        {post.id === mediaId && <Check className="h-3 w-3 shrink-0" aria-label="Selecionada" />}
                        {postDescription(post)}
                      </span>
                    </button>
                    {post.permalink && postPath(post.permalink) && (
                      <a className="mt-1 inline-flex items-center gap-1 text-xs underline" href={post.permalink}
                        target="_blank" rel="noopener noreferrer">
                        Ver no Instagram <ExternalLink className="h-3 w-3" aria-hidden="true" />
                      </a>
                    )}
                  </li>
                ))}
              </ul>
            )}
            {feed.hasNextPage && (
              <Button type="button" variant="outline" disabled={feed.isFetching}
                onClick={() => void feed.fetchNextPage()}>Carregar mais publicações</Button>
            )}
          </div>
        )}
      </div>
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
