/** The browser side of the serve WebSocket: calls, events and reconnects. */

type Listener = (data: unknown) => void;

export type ConnectionState = "connecting" | "open" | "closed";

export class RpcClient {
  #ws: WebSocket | null = null;
  #next = 1;
  #pending = new Map<
    number,
    { resolve: (value: unknown) => void; reject: (error: Error) => void }
  >();
  #listeners = new Map<string, Set<Listener>>();
  #stateListeners = new Set<(state: ConnectionState) => void>();
  #state: ConnectionState = "connecting";
  #queue: string[] = [];
  #retry = 0;

  constructor(private readonly url: string) {
    this.#connect();
  }

  get state(): ConnectionState {
    return this.#state;
  }

  #setState(state: ConnectionState): void {
    this.#state = state;
    for (const listener of this.#stateListeners) listener(state);
  }

  #connect(): void {
    const ws = new WebSocket(this.url);
    this.#ws = ws;
    this.#setState("connecting");
    ws.onopen = () => {
      this.#retry = 0;
      this.#setState("open");
      for (const message of this.#queue.splice(0)) ws.send(message);
    };
    ws.onmessage = (event) => {
      let message: {
        id?: number;
        result?: unknown;
        error?: { message: string };
        event?: string;
        data?: unknown;
      };
      try {
        message = JSON.parse(String(event.data));
      } catch {
        return;
      }
      if (message.event) {
        for (const listener of this.#listeners.get(message.event) ?? []) listener(message.data);
        return;
      }
      if (typeof message.id !== "number") return;
      const pending = this.#pending.get(message.id);
      if (!pending) return;
      this.#pending.delete(message.id);
      if (message.error) pending.reject(new Error(message.error.message));
      else pending.resolve(message.result);
    };
    ws.onclose = () => {
      this.#setState("closed");
      for (const pending of this.#pending.values())
        pending.reject(new Error("Disconnected from lewdev."));
      this.#pending.clear();
      const delay = Math.min(10_000, 500 * 2 ** this.#retry++);
      setTimeout(() => this.#connect(), delay);
    };
  }

  call<T = unknown>(method: string, params: Record<string, unknown> = {}): Promise<T> {
    const id = this.#next++;
    const message = JSON.stringify({ id, method, params });
    return new Promise<T>((resolve, reject) => {
      this.#pending.set(id, { resolve: resolve as (value: unknown) => void, reject });
      if (this.#ws?.readyState === WebSocket.OPEN) this.#ws.send(message);
      else this.#queue.push(message);
    });
  }

  /** Fire and forget, for terminal input. */
  notify(method: string, params: Record<string, unknown>): void {
    const message = JSON.stringify({ method, params });
    if (this.#ws?.readyState === WebSocket.OPEN) this.#ws.send(message);
  }

  on(event: string, listener: Listener): () => void {
    let set = this.#listeners.get(event);
    if (!set) {
      set = new Set();
      this.#listeners.set(event, set);
    }
    set.add(listener);
    return () => set.delete(listener);
  }

  onState(listener: (state: ConnectionState) => void): () => void {
    this.#stateListeners.add(listener);
    return () => this.#stateListeners.delete(listener);
  }
}
