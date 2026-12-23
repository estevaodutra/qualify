import { useState } from "react";
import { Smile } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";

const EMOJIS =
  "😀 😂 😅 😉 😊 😍 😘 😎 🤔 😮 😢 😭 😡 🙄 😴 🤩 🥳 🤝 👍 👎 👏 🙌 🙏 💪 👋 👇 👉 ✌️ 👀 🔥 ✨ ⭐ 🎉 🎁 ❤️ 💜 💙 💚 💰 💳 🛒 📦 🚚 📲 📞 📅 ⏰ 📍 📎 📈 🚀 🏆 ✅ ❌ ⚠️ ❓".split(" ");

export default function EmojiPicker({ onSelect, disabled }: { onSelect: (emoji: string) => void; disabled?: boolean }) {
  const [open, setOpen] = useState(false);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          variant="ghost"
          size="icon"
          disabled={disabled}
          aria-label="Emojis"
          title="Emojis"
          className="h-9 w-9 shrink-0 text-muted-foreground hover:text-primary hover:bg-primary/10 mb-0.5 rounded-xl"
        >
          <Smile className="h-[18px] w-[18px]" />
        </Button>
      </PopoverTrigger>
      <PopoverContent side="top" align="start" className="w-72 rounded-2xl p-2 z-[9990]" onCloseAutoFocus={(e) => e.preventDefault()}>
        <div className="grid grid-cols-8 gap-0.5">
          {EMOJIS.map((emoji) => (
            <button
              key={emoji}
              type="button"
              onClick={() => onSelect(emoji)}
              className="rounded-lg p-1 text-xl leading-none hover:bg-muted"
            >
              {emoji}
            </button>
          ))}
        </div>
      </PopoverContent>
    </Popover>
  );
}
