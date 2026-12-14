# Changelog

## Unreleased

### Bug fixes

- **A write made from a subscriber's first call now reaches that subscriber.**
  `subscribe(cb)` calls `cb` at once with the current value. When `cb` wrote to the store
  from inside that call (`set`, `update`, or a write to a source of a derived store), the
  store took the new value and notified the other subscribers, but never called `cb` with
  it: `cb` was left with the old value until some later change.

  ```ts
  const store = createStore(0);
  const seen: number[] = [];
  store.subscribe((v) => {
    seen.push(v);
    if (v === 0) store.set(1);
  });
  seen; // [0, 1] (was [0])
  ```

  The first call now counts as a publish in flight, which is what the rule for re-entrant
  writes already said: the write is queued, applied when the call returns, and delivered
  to every subscriber, the one that made it included. A subscriber that writes in its
  first call therefore gets one more call. Three more things change for it, all of them
  how a write from any later call already behaved: `get()` returns the previous value
  until the first call returns; of several writes only the last is applied; and the other
  subscribers and `persist` see that last one only (they saw each write before). Nothing
  changes for a subscriber that does not write in its first call. (`src/store.ts`,
  `subscribe` in `createStore`; tests `BUG-14`.)
- **The last write of a batch wins also when it is the value the store already has.**
  During the publish of `1`, a subscriber that called `set(2)` and then `set(1)` left the
  store at `2`: `set` compared the value with the current one before it looked at the
  queue, so the second write was dropped and the queued `2` was applied after it. Such a
  write now replaces the queued one: the store stays at `1` and nobody is notified.
  (`src/store.ts`, `set`; tests `BUG-15`.)

## 3.1.0

### Bug fixes

- **Type-checks in projects without the disposable lib.** `Unsubscribe` declares
  `[Symbol.dispose]`. A consumer whose `lib` predates `esnext.disposable`, with
  `skipLibCheck: false` and no `@types/node` (which declares `Symbol.dispose` itself), got
  `TS2550: Property 'dispose' does not exist on type 'SymbolConstructor'` from
  `dist/store.d.ts`, and `using sub = store.subscribe(...)` failed with `TS2318: Cannot find
  global type 'Disposable'`. `dist/store.d.ts` now carries
  `/// <reference lib="esnext.disposable" />`, so the types bring the lib they need.
  Runtime is unchanged: `Symbol.dispose` was already polyfilled by `@marianmeres/pubsub`.
  (`src/store.ts`; guarded by `pnpm run typecheck:consumer`.)

### Tooling

- **Moved off Deno.** Node LTS is the dev runtime and the CI gate (GitHub Actions); pnpm,
  `node:test`, Biome and `tsc` replace `deno test`, `deno fmt` / `deno lint` and the
  `scripts/build-npm.ts` build. `package.json` is the manifest of record; `deno.json` and
  `deno.lock` are gone. The source changes are type-level and formatting only.
- **Still on npm and JSR.** npm gets `dist/` built by `tsc`; JSR keeps getting the `.ts`
  source from `jsr.json`, which has no version of its own (`publish:jsr` passes
  `--set-version` from `package.json`). `pnpm run test:deno` runs the same suite on Deno
  against the JSR dependency graph before every JSR publish.
- **npm package shape.** The `exports` condition is `default` (was `import`), next to
  `main` / `types`; `sideEffects: false`; `CHANGELOG.md` is now packed and `CLAUDE.md` no
  longer is. The built JavaScript and `store.d.ts` are identical to 3.0.2 apart from line
  wrapping. `dist/mod.d.ts` re-exports `./store.ts` (was `./store.js`), which TypeScript
  5.9 and 7 resolve to the sibling `store.d.ts` under both `bundler` and `nodenext`
  resolution.
- **`@marianmeres/pubsub` range is `^3.1.0` on both registries** (JSR was `^3.0.0`; the npm
  build already declared `^3.1.0`).

## 3.0.2

### Bug fixes

- **Subscribing the same callback more than once now gives independent subscriptions** ([#1](https://github.com/marianmeres/store/issues/1)). Previously the subscriptions shared one entry keyed by the callback function: each `subscribe(cb)` made its initial call, but a change notified `cb` only once, and calling any one of the returned unsubscribe functions cancelled all of them. On a derived store the remaining subscription went silent while the sources stayed subscribed. Each `subscribe()` call is now its own subscription, as in Svelte's `writable` / `derived`. (`src/store.ts` — per-call wrapper in `createStore`'s `subscribe`; tests `BUG-12`.)
- **A repeated call of an unsubscribe function no longer cancels a later subscription of the same callback.** After `u1 = subscribe(cb); u1(); u2 = subscribe(cb);`, calling `u1()` again removed the subscription behind `u2`, contrary to the documented "calling it more than once is a safe no-op". (Test `BUG-13`.)

## 3.0.0

A thorough re-analysis of the package surfaced several real bugs and design gaps. This release fixes all of them and adds a handful of frequently-requested configuration hooks. Most fixes are behaviorally backward compatible; the ones that aren't are called out explicitly below.

### Bug fixes

- **Derived store no longer leaks `_subsCounter` / source subscriptions** when a subscribe-path throw occurs. Previously, a throwing initial callback or a throwing `deriveFn` on first computation would leave the counter at `1` and keep sources subscribed forever — future subscribers would observe a store in a corrupted state. The subscribe path now rolls back all partial state on failure. (`src/store.ts` — `_maybeInternalSubscribe` try/catch; tests `BUG-7`, `BUG-8`.)
- **`createDerivedStore` honors `options.onError`.** Previously, `onError` passed to `createDerivedStore` was silently dropped — the inner writable store was constructed with no options, so subscriber errors in a derived store fell through to pubsub's default `console.error`. (`src/store.ts` — options forwarded to inner `createStore`; test `BUG-9`.)
- **Derived `persist` fires only on actual value change.** Previously, `_maybePersist` was called unconditionally after every source notification, even when the resulting derived value was unchanged. This was inconsistent with `createStore.set` (which short-circuits on `===`) and caused redundant writes for remote / expensive persistors. Persistence is now routed through the inner store, which applies the same equality gate. (`src/store.ts` — `persist` forwarded; test `BUG-10`.)
- **`createStorageStore` no longer re-writes the value it just read back.** Previously, the default `eagerPersist: true` on the inner store caused a serialize-and-write of the exact value just loaded from storage, on every construction — wasteful for large serialized objects and repeated on every page load. `eagerPersist` is now set automatically based on whether the key was present in storage. (`src/store.ts` — `eagerPersist: stored === undefined`; test `BUG-11`.)

### Design improvements

- **`get()` on derived stores is much cheaper when inactive.**
  - Sync deriveFn + sources exposing `.get()` → evaluated directly from `source.get()`, no subscribe/unsubscribe cycle (tested: `DF-9`).
  - Async deriveFn → returns last cached value; no longer schedules throwaway async work that the generation guard would discard anyway (tested: `DF-10`).
  - Svelte-style source without `.get()` → falls back to the original subscribe/unsubscribe cycle for correctness.
- **Re-entrant `set` is now consistent.** When a subscriber calls `set` during an in-flight publish, the new value is _queued_ and applied after the current publish finishes — instead of triggering a nested publish that reorders notifications for remaining subscribers. All subscribers observe the same ordered sequence of values (last-write-wins within a batch). (Test: `DF-11`.)
- **Custom equality (`options.equal`).** Override the strict-equality (`===`) check used to decide whether `set`/`update` should notify. Applies to `createStore`, `createDerivedStore`, and `createStorageStore`. Common idiom: `(a, b) => JSON.stringify(a) === JSON.stringify(b)` for structural comparison. (Test: `DF-12`.)
- **Custom `serialize` / `deserialize` for storage persistors** (`local` / `session` only; memory storage keeps values as-is). Enables `Date`, `Map`, `Set`, `BigInt`, custom schemas, or encryption. (Test: `DF-16`.)
- **`Unsubscribe` supports `Symbol.dispose`.** The subscribe return value is now an interface `{ (): void; [Symbol.dispose](): void }`, so subscriptions work with the TypeScript `using` statement:

  ```ts
  {
    using sub = store.subscribe(v => console.log(v));
  } // sub automatically disposed here
  ```

  Calling it directly as a function continues to work and remains idempotent. (Tests: `DF-15`.)
- **Initial subscriber errors are routed through `onError`** instead of propagating out of `subscribe()`. Previously, if the subscriber callback threw during its immediate first invocation, the throw escaped the caller and the subscription was never registered — easy to lose subscriptions silently. Now the error goes to `options.onError` (or `console.error` if none), and the subscription remains active. (Tests: `DF-13`, `DF-14`.)
- **`createStorageStore` accepts options as a 4th argument** for forwarding `onError`, `equal`, `onPersistError`, `serialize`, `deserialize`, and `shared` through to the underlying persistor + store.

### Breaking changes

The changes below are technically BC-visible. For most users, the new behavior is what you already expected — but each is documented in case you relied on the old quirk.

1. **`Unsubscribe` type gains `[Symbol.dispose]`.** The runtime value returned by `subscribe()` is still callable as a function, so the vast majority of code keeps working unchanged. The only BC-visible shape change is at the type level: user code that declared `const u: Unsubscribe = () => {};` now fails to type-check because the assigned arrow function lacks `[Symbol.dispose]`. Fix: either cast with `as Unsubscribe` after wiring up the dispose method, or simply let the type be inferred from `store.subscribe(...)`.
2. **Derived `persist` is no longer called when the derived value is unchanged.** If you relied on `persist` firing on every source change (e.g., as an "any-activity" audit log), you now need to attach that behavior directly to the source store or to a passthrough derive that never short-circuits.
3. **Derived `onError` now fires.** Code that silently absorbed subscriber errors in a derived store (because `onError` was dropped and the error ended up on `console.error`) will now see that handler invoked. Usually a pure improvement; adjust if your `onError` assumed it would only be called by non-derived stores.
4. **`createStorageStore` does not persist on construction when the key already exists in storage.** Previously, construction always called `persist(currentValue)` — including the no-op round-trip of writing back what was just read. If you had side effects attached to that initial persist call, move them to an explicit `store.set(store.get())` or use `createStore` directly with `eagerPersist: true`.
5. **Initial subscriber errors are caught (BC-visible for callers without `onError`).** Code that expected `store.subscribe(cb)` to _throw_ when `cb` throws on its immediate first invocation will no longer see the throw. The subscription is registered (not lost), and the error is reported via `options.onError` (or `console.error`). If you relied on the throw, add an `onError` handler.
6. **Re-entrant `set` no longer publishes nested.** If a subscriber calls `set(V2)` while processing a publish of `V1`, remaining subscribers in the current publish still see `V1`, then everybody sees `V2` in a fresh publish. Previously the nested publish would cause the "later" subscribers in the outer snapshot to see `V1` _after_ `V2` — inconsistent ordering. The new behavior is last-write-wins-per-batch with globally consistent ordering. Code that depended on the old interleaving (rare) needs to be restructured.
7. **Derived `get()` side effects removed on inactive stores.** The previous implementation ran a full subscribe/unsubscribe cycle on every `get()` — which meant source sub/unsub callbacks fired, `persist` ran, and (for async deriveFns) an async computation was scheduled and then discarded. These side effects no longer occur on the fast / cached paths. If any of them were load-bearing in your code, add an explicit subscribe.

### Non-breaking additions

- `CreateStoreOptions.equal`
- `CreateStoragePersistorOptions.serialize` / `CreateStoragePersistorOptions.deserialize`
- `CreateStorageStoreOptions<T>` interface and 4th parameter to `createStorageStore`
- Regression tests `BUG-7`..`BUG-11` and feature tests `DF-9`..`DF-17`

---

## 2.5.0

Previous release. See git history for details.
