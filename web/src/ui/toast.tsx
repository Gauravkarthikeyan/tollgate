import { Toast } from "@base-ui/react/toast";
import { X } from "lucide-react";

export const toastManager = Toast.createToastManager();

export function notify(title: string, description?: string, type: "ok" | "error" = "ok") {
  toastManager.add({ title, description, type });
}

export function Toasts() {
  const { toasts } = Toast.useToastManager();
  return (
    <Toast.Portal>
      <Toast.Viewport className="fixed bottom-4 right-4 z-50 flex w-[min(92vw,22rem)] flex-col gap-2">
        {toasts.map((t) => (
          <Toast.Root
            key={t.id}
            toast={t}
            className="flex items-start gap-3 rounded-lg border border-line bg-surface p-3 shadow-lg transition-[opacity,transform] duration-150 data-[ending-style]:translate-y-2 data-[ending-style]:opacity-0 data-[starting-style]:translate-y-2 data-[starting-style]:opacity-0"
          >
            <span className={t.type === "error" ? "mt-1.5 size-2 shrink-0 rounded-full bg-danger" : "mt-1.5 size-2 shrink-0 rounded-full bg-ok"} aria-hidden />
            <div className="min-w-0 flex-1">
              <Toast.Title className="text-sm font-medium" />
              <Toast.Description className="mt-0.5 text-xs text-muted" />
            </div>
            <Toast.Close aria-label="Dismiss" className="text-faint hover:text-fg">
              <X className="size-4" />
            </Toast.Close>
          </Toast.Root>
        ))}
      </Toast.Viewport>
    </Toast.Portal>
  );
}
