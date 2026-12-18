import { expect, it, vi } from "vitest";
import { ChatCapacity } from "./chat-capacity";
import { chatTurn } from "./chat";

it.each([
  { nativeRead: true },
  { nativeDiscovery: true },
  { nativeDiscovery: false },
  { nativeDiscovery: undefined },
  { nativeTaskNavigation: true },
  { nativeTaskNavigation: undefined },
  { nativeServiceRead: [{ selection: { company: "https://one.example" } }] },
  { nativeServiceRead: undefined },
])(
  "rejects internal chatTurn controls before reading the body: %o",
  async (control) => {
    const read = vi.fn();
    const input = { read, ...control };
    const result = await chatTurn(input, {
      authentic: true,
      localDev: true,
      ip: "local",
      origin: "https://local.example",
      signIns: { bind: vi.fn(), holds: () => false, release: vi.fn() },
      user: () => "fixture",
    });
    expect(result.status).toBe(400);
    expect(result.body).toMatchObject({ code: "unsupported_native_turn" });
    expect(read).not.toHaveBeenCalled();
  },
);

it.each([false, true])(
  "bounds concurrent turns and starts independently (public: %s)",
  (mode) => {
    const capacity = new ChatCapacity();
    const now = Date.now();
    const concurrent = mode ? 20 : 3,
      starts = mode ? 120 : 20;
    const holders = Array.from({ length: concurrent }, () =>
      capacity.acquire(mode, now)!,
    );
    expect(capacity.acquire(mode, now)).toBeUndefined();
    for (const release of holders) {
      release();
      release();
    }
    for (let i = concurrent; i < starts; i++) capacity.acquire(mode, now)!();
    expect(capacity.acquire(mode, now)).toBeUndefined();
    expect(capacity.acquire(mode, now + 60001)).toBeTypeOf("function");
  },
);
