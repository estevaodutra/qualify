import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { UnifiedNodeConfigPanel } from "@/components/sequences/UnifiedNodeConfigPanel";
import { Sliders } from "lucide-react";
import { LocalNode } from "@/components/sequences/shared-types";
import { MediaUploader } from "@/components/group-campaigns/sequences/MediaUploader";

interface NodeParametersPanelProps {
  node: LocalNode;
  onUpdate: (config: Record<string, unknown>) => void;
  mode: "group" | "dispatch";
  isGroup?: boolean;
  nodes?: LocalNode[];
  onManualSend?: () => void;
  isSendingManual?: boolean;
  connections?: any[];
  onDeleteConnection?: (sourceNodeId: string, conditionPath: string) => void;
  sequenceId?: string;
  referencePayload?: any;
}

export function NodeParametersPanel({
  node,
  onUpdate,
  mode,
  isGroup,
  nodes,
  onManualSend,
  isSendingManual,
  connections,
  onDeleteConnection,
  sequenceId,
  referencePayload,
}: NodeParametersPanelProps) {
  return (
    <div className="flex flex-col border rounded-2xl bg-white shadow-sm overflow-hidden">
      <div className="px-4 py-3 border-b bg-slate-50/50 flex items-center justify-between shrink-0">
        <h3 className="text-xs font-bold text-slate-500 uppercase tracking-wider flex items-center gap-1.5">
          <Sliders className="h-4 w-4 text-[#8A3CFF]" /> Parâmetros (Configurações)
        </h3>
      </div>
      {node.nodeType === "instagram_message" ? (
        <div className="space-y-2 p-4">
          <Label htmlFor="instagram-message-text">Mensagem</Label>
          <Textarea
            id="instagram-message-text"
            placeholder="Escreva a mensagem que a pessoa vai receber"
            value={String(node.config.message ?? "")}
            onChange={(event) => onUpdate({ ...node.config, message: event.target.value })}
            rows={5}
          />
          <div className="flex items-center gap-2 pt-2">
            <Switch
              id="instagram-profile-button"
              checked={node.config.includeProfileButton === true}
              onCheckedChange={(includeProfileButton) => onUpdate({ ...node.config, includeProfileButton })}
            />
            <Label htmlFor="instagram-profile-button">Adicionar botão Ver perfil</Label>
          </div>
          {node.config.includeProfileButton === true && (
            <p className="text-xs text-muted-foreground">
              Abre o perfil da conta que recebeu o comentário. A pessoa pode seguir pelo Instagram.
            </p>
          )}

          <div className="mt-4 space-y-3 rounded-xl border border-pink-100 bg-pink-50/40 p-3">
            <div className="flex items-center gap-2">
              <Switch
                id="instagram-require-follow"
                checked={node.config.requireFollow === true}
                onCheckedChange={(requireFollow) => onUpdate({ ...node.config, requireFollow })}
              />
              <Label htmlFor="instagram-require-follow">Só enviar para quem segue o perfil</Label>
            </div>
            <p className="text-xs text-muted-foreground">
              A resposta ao comentário pede para a pessoa seguir, com um botão que abre o perfil e um botão de confirmação.
              Quando ela toca no botão, a Qualify confere se ela segue e só então envia a mensagem acima.
            </p>
            {node.config.requireFollow === true && (
              <>
                <div className="space-y-1.5">
                  <Label htmlFor="instagram-follow-gate-message">Mensagem pedindo para seguir</Label>
                  <Textarea
                    id="instagram-follow-gate-message"
                    placeholder={'Para receber o conteúdo, siga o nosso perfil e depois toque em "Já segui" aqui embaixo. 😉'}
                    value={String(node.config.followGateMessage ?? "")}
                    onChange={(event) => onUpdate({ ...node.config, followGateMessage: event.target.value })}
                    rows={3}
                    maxLength={640}
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="instagram-follow-profile-button">Texto do botão que abre o perfil</Label>
                  <Input
                    id="instagram-follow-profile-button"
                    placeholder="Seguir perfil"
                    value={String(node.config.followProfileButtonText ?? "")}
                    onChange={(event) => onUpdate({ ...node.config, followProfileButtonText: event.target.value })}
                    maxLength={20}
                  />
                  <p className="text-xs text-muted-foreground">
                    O Instagram não permite um botão que siga direto pela DM. Este botão abre o perfil, onde a pessoa toca em Seguir.
                  </p>
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="instagram-follow-gate-button">Texto do botão de confirmação</Label>
                  <Input
                    id="instagram-follow-gate-button"
                    placeholder="Já segui"
                    value={String(node.config.followGateButtonText ?? "")}
                    onChange={(event) => onUpdate({ ...node.config, followGateButtonText: event.target.value })}
                    maxLength={20}
                  />
                  <p className="text-xs text-muted-foreground">Até 20 caracteres, limite do Instagram.</p>
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="instagram-not-following-message">Mensagem se a pessoa ainda não seguir</Label>
                  <Textarea
                    id="instagram-not-following-message"
                    placeholder={'Ainda não encontramos o seu follow. Siga o perfil e toque em "Já segui" de novo.'}
                    value={String(node.config.notFollowingMessage ?? "")}
                    onChange={(event) => onUpdate({ ...node.config, notFollowingMessage: event.target.value })}
                    rows={3}
                    maxLength={640}
                  />
                </div>
                <p className="text-xs text-muted-foreground">Campos vazios usam o texto de exemplo.</p>
              </>
            )}
          </div>
        </div>
      ) : (
        <div className="p-0">
          <UnifiedNodeConfigPanel
            node={node}
            onUpdate={onUpdate}
            onClose={() => {}}
            open={true}
            mode={mode}
            isGroup={isGroup}
            nodes={nodes}
            connections={connections}
            onDeleteConnection={onDeleteConnection}
            onManualSend={onManualSend}
            isSendingManual={isSendingManual}
            sequenceId={sequenceId}
            referencePayload={referencePayload}
            renderMediaUploader={(props) => (
              <MediaUploader
                mediaType={props.mediaType as "image" | "video" | "audio" | "document" | "sticker"}
                currentUrl={props.currentUrl}
                onUpload={props.onUpload}
                onUrlChange={props.onUrlChange}
                placeholder={props.placeholder}
              />
            )}
          />
        </div>
      )}
    </div>
  );
}
