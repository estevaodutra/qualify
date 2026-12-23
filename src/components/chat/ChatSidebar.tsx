import { ChatConversation, PipelineStage } from "@/hooks/useChat";
import { isGroupConversation } from "@/lib/chat/chatHelpers";
import LeadContextPanel from "./LeadContextPanel";
import GroupContextPanel from "./group/GroupContextPanel";

interface ChatSidebarProps {
  conversation: ChatConversation;
  stages: PipelineStage[];
  onClose: () => void;
  onSelectConversation?: (id: string) => void;
}

/** Card do cliente (ou do grupo) ao lado da conversa. */
export default function ChatSidebar({ conversation, stages, onClose, onSelectConversation }: ChatSidebarProps) {
  // key: dados digitados e janelas abertas de um cliente não passam para o próximo.
  return isGroupConversation(conversation) ? (
    <GroupContextPanel
      key={conversation.id}
      conversation={conversation}
      onClose={onClose}
      onSelectConversation={onSelectConversation}
    />
  ) : (
    <LeadContextPanel key={conversation.id} conversation={conversation} stages={stages} onClose={onClose} />
  );
}
