# @marianmeres/store — Agent Guide

## Quick Reference

- **Stack**: TypeScript reactive state library (erasable-only TS); Node LTS
  (`.node-version`), pnpm, `node:test`, Biome
- **Runtime**: universal — web standards only (browser, Node, any ES2022 runtime); developed
  and tested on Node LTS
- **Entry point**: `src/mod.ts` (re-exports from `src/store.ts`)
- **Install**: `pnpm install` | **Test**: `pnpm test` | **Check all**: `pnpm run ci` |
  **Build**: `pnpm run build` | **Release**: `pnpm run rp` (patch) / `pnpm run rpm` (minor),
  human only
- **Registries**: npm (built `dist/`, from `package.json`) and JSR (the `.ts` source, from
  `jsr.json`). `package.json` holds the version; `jsr.json` has none.
- **Dependencies**: [@marianmeres/pubsub](https://www.npmjs.com/package/@marianmeres/pubsub):
  an npm dependency in `package.json` and a `jsr:` import in `jsr.json`; keep both ranges
  in step

## Project Structure

```
src/
  mod.ts               # Public entry point (re-exports store.ts)
  store.ts             # All implementation and types
tests/
  store.test.ts        # node:test suite
  consumer/            # A downstream project's type check of the built package
dist/                  # `pnpm run build` output; gitignored; the only code npm gets
package.json           # Manifest of record: version, exports, scripts
tsconfig.json          # Typecheck view (src + tests, noEmit)
tsconfig.build.json    # Build: src -> dist (ESM + .d.ts)
jsr.json               # JSR config: exports, pubsub import, publish set (no version)
biome.json             # Format + lint
```

## Public API

| Export                          | Type      | Purpose                                                                  |
| ------------------------------- | --------- | ------------------------------------------------------------------------ |
| `createStore`                   | Function  | Create writable store with `get`, `set`, `update`, `subscribe`           |
| `createDerivedStore`            | Function  | Create read-only computed store from a single source or array of sources |
| `createStoragePersistor`        | Function  | Create localStorage/sessionStorage/memory adapter                        |
| `createStorageStore`            | Function  | Convenience: store with automatic persistence                            |
| `isStoreLike`                   | Function  | Type guard for store interface                                           |
| `Subscribe<T>`                  | Type      | Callback: `(value: T) => void`                                           |
| `Unsubscribe`                   | Type      | Return of subscribe: `() => void`                                        |
| `Update<T>`                     | Type      | Update callback: `(value: T) => T`                                       |
| `StoreReadable<T>`              | Interface | `subscribe` + `get` methods                                              |
| `StoreLike<T>`                  | Interface | Extends StoreReadable with `set` + `update`                              |
| `CreateStoreOptions<T>`         | Interface | `persist`, `onPersistError`, `onError`, `eagerPersist`, `equal`          |
| `CreateStoragePersistorOptions` | Interface | `shared` (memory only), `serialize`, `deserialize` (local/session only)  |
| `CreateStorageStoreOptions<T>`  | Interface | Forwards persistor options + `onError`, `equal`, `onPersistError`        |

## Key Behaviors

### Store Contract (Svelte-compatible)

1. `subscribe(cb)` calls `cb` immediately with current value
2. `subscribe(cb)` returns an unsubscribe function (idempotent, supports `Symbol.dispose` for `using` statements). Every `subscribe()` call is its own subscription, also when the same `cb` is passed more than once: each gets notified, and an unsubscribe stops only the subscription it was returned for (`cb` is wrapped per call, because pubsub keys subscribers by function identity)
3. `set(value)` notifies only if value changed (strict equality `===` by default; override via `options.equal`)
4. All notifications are synchronous
5. **Re-entrant writes queued:** a `set` called from inside a subscriber is deferred until the current publish finishes. Subscribers observe a single ordered sequence (last-write-wins within a batch; a last write equal to the current value replaces the queued one, and nothing is published). Until the queue is drained `get()` returns the previous value. **The first call counts as a publish:** `subscribe(cb)` registers `cb`, then makes the immediate call with the queue open, so a write made from that call is applied when it returns and delivered to every subscriber, `cb` included.
6. **Initial-call errors routed to `onError`:** a throwing immediate call during `subscribe(cb)` no longer propagates to the caller of `subscribe` — it goes to `options.onError` (or `console.error` if none). The subscription remains active. `subscribe` itself throws only when an option callback (`onError`, `onPersistError`, `equal`) throws; the registration is then undone, so no subscription is left without a handle.
7. `createStore<T>()` (no initial) returns `StoreLike<T | undefined>`; `createStore<T>(initial)` returns `StoreLike<T>`

### Derived Store

1. Accepts a single store **or** an array of stores. Single → `deriveFn(value, set?)`; array → `deriveFn(values, set?)` with per-source tuple typing
2. Subscribes to sources only when derived has subscribers (lazy) — construction does **not** subscribe
3. Unsubscribes from sources when all subscribers removed
4. Sync: `deriveFn.length === 1` → return value used
5. Async: `deriveFn.length >= 2` → must call `set(value)` (default-parameter values do **not** count toward `length`)
6. **`onError` / `persist` / `onPersistError` / `equal` are forwarded to the inner writable store.** `persist` therefore fires only on an actual value change (matches `createStore`'s contract), not on every source notification.
7. `get()` on inactive derived stores:
   - Sync deriveFn with sources exposing `get()` → evaluate directly from `source.get()`, no subscribe/unsubscribe churn (fast path).
   - Async deriveFn → return last cached value (no throwaway scheduling).
   - Svelte-style source without `get()` → fallback to subscribe/unsub cycle.
8. Returned unsubscribe is **idempotent** and **`Symbol.dispose`-compatible** (safe to call multiple times; usable with `using`)
9. Subscribe-path throws (user cb throwing on initial call, or `deriveFn` throwing) **roll back** `_subsCounter` and source subscriptions before the error surfaces — no counter leaks, no dangling source subscriptions.
10. Stale async `set` calls from a previous subscribe-cycle are discarded via a generation counter

### Persistence

- `createStoragePersistor` adapter: `get/set/remove/clear/__raw`
- localStorage/sessionStorage: JSON serialized by default. Pass `{ serialize, deserialize }` for custom codecs (Date, Map, Set, BigInt, encryption).
- Memory storage: `Map<string, unknown>` (not serialized). Default shared module-level Map; pass `{ shared: false }` for an isolated Map (useful for tests).
- `set(undefined)` removes the key in all three storage types.
- `get()` returns `undefined` only when the key is absent — falsy stored values (`0`, `false`, `""`, `null`) round-trip.
- Errors: caught and logged (or custom `onPersistError`)
- `createStoragePersistor` and `createStorageStore` use `stored !== undefined ? stored : initial` to choose between persisted state and the initial fallback (avoids the `||` falsy-clobber pitfall)
- `eagerPersist: false` on `CreateStoreOptions` skips the initial constructor-time persist call
- `createStorageStore` **skips** the eager persist when the value was restored from storage (no redundant round-trip write); it still fires when the key was absent so `initial` is installed.

## Critical Conventions

1. Store values compared with strict equality (`===`) by default before notify; override with `options.equal` for structural comparison
2. Derived stores validate: source must be a StoreLike (or array of them), deriveFn must have arity `>= 1` (`>= 2` triggers async branch)
3. `subscribe` and `update` throw `TypeError` if callback not a function
4. Persistence errors are caught—never thrown to caller
5. Memory storage shares module-level `Map` across all memory persistors **by default** (opt out with `{ shared: false }`)
6. `onError` from `CreateStoreOptions` receives `(error, topic?, isWildcard?)` — full pubsub context. Also used for initial-call (`subscribe(cb)` → immediate `cb(value)`) errors.
7. Re-entrant `set` inside a subscriber is queued (not nested-published) so every subscriber sees the same ordered value history. In `createStore`, `_whileNotifying` is the one place that opens and drains the queue: `set` and the first call in `subscribe` both go through it. Never call a subscriber outside it, and in `set` keep the queue check ahead of the equality check.
8. `Unsubscribe` is an interface `{ (): void; [Symbol.dispose](): void }` — callable as a function _and_ usable with the `using` statement.
   `src/store.ts` declares the lib it needs with `/// <reference lib="esnext.disposable" preserve="true" />`,
   kept in `dist/store.d.ts`; keep it while any public type mentions `Symbol.dispose` or `Disposable`.
9. **Tabs, 4-wide, 90-col** — see [biome.json](./biome.json). `pnpm run format` before
   committing; `pnpm run lint` is the read-only check CI runs. No lint warnings: a
   deliberate exception carries a `biome-ignore` with its reason.
10. **Published types must stand alone** — `pnpm run typecheck:consumer` builds `dist/` and
    type-checks [tests/consumer/index.ts](./tests/consumer/index.ts) against it by package
    name, with a plain `lib`, no `@types/node` and `skipLibCheck: false`. Our own typecheck
    loads `@types/node`, which hides missing lib types (e.g. `Symbol.dispose`).
11. **Runtime policy** — Node at the keyboard, npm as the registry. No `Deno.*`, `Bun.*`,
    `jsr:` or `npm:` specifiers; erasable-only TS (`import type`, `.ts` import extensions,
    no `enum` / `namespace` / parameter properties). Node never checks types:
    `pnpm run typecheck` is the only type gate. Deno exists only for JSR: `test:deno` runs
    the same suite against the JSR dependency graph, and `publish:jsr` runs it first.
    Nothing is built or tested for Bun.

## Before Making Changes

- [ ] Read `src/store.ts` — all implementation in one file
- [ ] Check existing patterns for similar functionality
- [ ] Run `pnpm run ci` (typecheck + lint + tests + consumer typecheck) before and after changes
- [ ] Touching the public API or publish shape: also `pnpm run test:deno` and
      `pnpm run jsr:check`
- [ ] Maintain Svelte store contract compatibility
- [ ] Keep error handling consistent (catch persist errors, throw on invalid args)

## Documentation Index

- [API.md](API.md) — Complete API reference with examples
- [CHANGELOG.md](CHANGELOG.md) — Version history and migration notes (breaking changes)
