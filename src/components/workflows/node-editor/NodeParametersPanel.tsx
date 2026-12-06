import { Label } from "@/components/ui/label";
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
          <p className="text-xs text-muted-foreground">
            Use depois de um gatilho de comentário do Instagram. O envio automático ainda não está disponível.
          </p>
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
