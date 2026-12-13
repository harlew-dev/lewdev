import type { Json, Tone } from "@lewdev/plugin-api";

type Handler = (data: Json | undefined) => void;

/** A small synchronous event bus; a throwing handler never stops the others. */
export class EventBus {
  readonly #handlers = new Map<string, Set<Handler>>();

  on(name: string, handler: Handler): () => void {
    let set = this.#handlers.get(name);
    if (!set) {
      set = new Set();
      this.#handlers.set(name, set);
    }
    set.add(handler);
    return () => {
      set.delete(handler);
    };
  }

  emit(name: string, data?: Json): void {
    for (const handler of [...(this.#handlers.get(name) ?? [])]) {
      try {
        handler(data);
      } catch {
        // A listener's failure is its own; keep delivering.
      }
    }
  }
}

export interface Toast {
  message: string;
  tone: Tone;
}

/** What the active frontend shows for the host. The TUI and `serve` each register one. */
export interface HostUi {
  toast(toast: Toast): void;
}

export class UiHub implements HostUi {
  readonly #uis = new Set<HostUi>();

  add(ui: HostUi): () => void {
    this.#uis.add(ui);
    return () => {
      this.#uis.delete(ui);
    };
  }

  toast(toast: Toast): void {
    for (const ui of this.#uis) {
      try {
        ui.toast(toast);
      } catch {
        // ignore
      }
    }
  }
}
