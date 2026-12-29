import { DurableObject, env, waitUntil } from "cloudflare:workers";

/** Calls made to each source, over all isolates and deploys. */
export class CallCounter extends DurableObject {
  add(key: string) {
    this.ctx.storage.kv.put(key, (this.ctx.storage.kv.get<number>(key) ?? 0) + 1);
  }

  all() {
    return Object.fromEntries(this.ctx.storage.kv.list<number>());
  }
}

const counter = () => env.COUNTER.getByName("calls");

export const countCall = (key: string) =>
  waitUntil(
    counter()
      .add(key)
      .catch((error) => console.warn({ message: "call not counted", error: String(error) })),
  );

export const callCounts = () => counter().all();
