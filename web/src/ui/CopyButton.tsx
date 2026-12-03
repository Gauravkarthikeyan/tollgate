import { Check, Copy } from "lucide-react";
import { useState } from "react";
import { cn } from "../lib/cn";

/** Copies `text`; swaps to a check mark for a moment so the click is visibly confirmed. */
export function CopyButton({ text, label = "Copy", className, showLabel = false }: { text: string; label?: string; className?: string; showLabel?: boolean }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      // Clipboard API blocked (http, iframe): fall back to a hidden textarea.
      const ta = document.createElement("textarea");
      ta.value = text;
      document.body.append(ta);
      ta.select();
      document.execCommand("copy");
      ta.remove();
    }
    setCopied(true);
    setTimeout(() => setCopied(false), 1400);
  };
  return (
    <button
      type="button"
      onClick={copy}
      aria-label={copied ? "Copied" : label}
      title={label}
      className={cn(
        "inline-flex shrink-0 items-center gap-1.5 rounded-md text-xs text-muted transition-colors duration-150 hover:bg-raised hover:text-fg active:translate-y-px",
        showLabel ? "h-7 px-2.5" : "size-8 justify-center",
        className,
      )}
    >
      {copied ? <Check className="size-3.5 text-ok" aria-hidden /> : <Copy className="size-3.5" aria-hidden />}
      {showLabel && <span>{copied ? "Copied" : label}</span>}
    </button>
  );
}
