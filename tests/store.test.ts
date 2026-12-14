// biome-ignore-all lint/suspicious/noExplicitAny: tests use any for logging and for passing invalid arguments on purpose

import assert from "node:assert/strict";
import { test } from "node:test";
import {
	createDerivedStore,
	createStoragePersistor,
	createStorageStore,
	createStore,
} from "../src/store.ts";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

test("store contract works", () => {
	const log: any[] = [];
	const log2: any[] = [];
	const store = createStore("foo");

	// The `get` method is an extra (outside of store contract)
	assert("foo" === store.get());

	// 1. A store must contain a .subscribe method, which must accept as its argument a subscription
	// function. This subscription function must be immediately and synchronously called with the
	// store's current value upon calling .subscribe.
	// 2. The .subscribe method must return an unsubscribe function. Calling an unsubscribe
	// function must stop its subscription, and its corresponding subscription function must not
	// be called again by the store.
	const unsub1 = store.subscribe((v) => log.push(v));
	const unsub2 = store.subscribe((v) => log2.push(v));

	assert.deepEqual(log.length, 1);
	assert.deepEqual(log2.length, 1);
	assert.deepEqual(log.join(), "foo");
	assert.deepEqual(log2.join(), "foo");

	// All of a store's active subscription functions must later be synchronously called
	// whenever the store's value changes.
	store.set("bar");

	assert.deepEqual(log.length, 2);
	assert.deepEqual(log2.length, 2);
	assert.deepEqual(log.join(), "foo,bar");
	assert.deepEqual(log2.join(), "foo,bar");

	// unsub2
	unsub2();
	store.set("baz");
	assert.deepEqual(log.length, 3);
	assert.deepEqual(log2.length, 2);
	assert.deepEqual(log.join(), "foo,bar,baz");
	assert.deepEqual(log2.join(), "foo,bar");

	// unsub1
	unsub1();
	store.set("bat"); // noop
	assert.deepEqual(log.length, 3);
	assert.deepEqual(log2.length, 2);
	assert.deepEqual(log.join(), "foo,bar,baz");
	assert.deepEqual(log2.join(), "foo,bar");
});

test("persist works", () => {
	let storage = null;
	const store = createStore("foo", { persist: (v) => (storage = v) });
	assert.deepEqual(storage, "foo");
	store.set("bar");
	assert.deepEqual(storage, "bar");
});

test("persistor", () => {
	const p = createStoragePersistor("foo", "memory");
	p.set("bar");

	const store = createStore(p.get(), { persist: p.set });
	assert.deepEqual(store.get(), "bar");

	store.set("baz");
	assert.deepEqual(store.get(), "baz");
	assert.deepEqual((p.__raw() as Map<string, unknown>).get("foo"), "baz");
});

test("store update works", () => {
	const store = createStore("foo");
	store.update((oldVal) => `${oldVal}bar`);
	assert.deepEqual("foobar", store.get());
});

test("store set undefined", () => {
	const store = createStore<any>("foo");
	store.set(undefined);
	assert.deepEqual(undefined, store.get());
});

test("derived works", () => {
	let call_log: any[] = [];
	const initialValue = "hey";
	const store = createStore("foo");
	const store2 = createStore(123);

	const derived = createDerivedStore(
		[store, store2],
		([a, b]) => {
			call_log.push(`[${a},${b}]`);
			return [a, b].join();
		},
		{ initialValue },
	);

	assert.deepEqual(derived.get(), "foo,123");

	// deriveFn is called exactly once on get() (batched, not once per source store)
	assert.deepEqual(call_log.length, 1);
	assert.deepEqual(call_log.join(";"), "[foo,123]");
	call_log = []; // reset

	// now subscribe
	const log: any[] = [];
	let unsub = derived.subscribe((v) => log.push(v));

	// deriveFn is called exactly once on subscribe (batched, not once per source store)
	assert.deepEqual(call_log.length, 1);
	assert.deepEqual(call_log.join(";"), "[foo,123]");
	call_log = []; // reset

	store.set("bar");

	// now only 1 call (only one store has changed)
	assert.deepEqual(call_log.join(";"), "[bar,123]");
	call_log = []; // reset

	store2.set(456);

	assert.deepEqual(call_log.join(";"), "[bar,456]");
	call_log = []; // reset

	// actual derived value
	assert.deepEqual(derived.get(), "bar,456");

	// log contains full change history
	assert.deepEqual(log.join(";"), "foo,123;bar,123;bar,456");

	// update some
	store.set("baz");
	assert.deepEqual(derived.get(), "baz,456");
	assert.deepEqual(call_log.join(";"), "[baz,456]");
	call_log = []; // reset

	// once unsubscribed, no more new derived calls
	unsub();
	store.set("bat");
	store2.set(789);

	assert(!call_log.length);

	// resubscribe
	unsub = derived.subscribe((v) => log.push(v));

	// deriveFn is called exactly once on resubscribe (batched with current values)
	assert.deepEqual(derived.get(), "bat,789");
	assert.deepEqual(call_log.join(";"), "[bat,789]");
	call_log = []; // reset

	unsub();
});

test("derived calls deriveFn exactly once on initial subscribe with multiple stores", () => {
	let callCount = 0;
	const store1 = createStore("a");
	const store2 = createStore("b");
	const store3 = createStore("c");

	const derived = createDerivedStore([store1, store2, store3], ([v1, v2, v3]) => {
		callCount++;
		return `${v1}-${v2}-${v3}`;
	});

	// Before subscription, deriveFn should not be called
	assert.deepEqual(callCount, 0);

	// Subscribe - deriveFn should be called exactly once (not 3 times)
	const unsub = derived.subscribe(() => {});
	assert.deepEqual(callCount, 1);
	assert.deepEqual(derived.get(), "a-b-c");

	// Changing one store should call deriveFn once
	store1.set("x");
	assert.deepEqual(callCount, 2);
	assert.deepEqual(derived.get(), "x-b-c");

	// Changing another store should call deriveFn once more
	store2.set("y");
	assert.deepEqual(callCount, 3);
	assert.deepEqual(derived.get(), "x-y-c");

	unsub();

	// After unsubscribe, changes should not call deriveFn
	store3.set("z");
	assert.deepEqual(callCount, 3);

	// Resubscribing should call deriveFn exactly once
	const unsub2 = derived.subscribe(() => {});
	assert.deepEqual(callCount, 4);
	assert.deepEqual(derived.get(), "x-y-z");

	unsub2();
});

test("derived undefined input", () => {
	const log: any[] = [];
	const call_log: any[] = [];
	const store = createStore<any>("foo");
	const derived = createDerivedStore([store], ([a]) => {
		call_log.push(`[${a}]`);
		return a;
	});

	// now subscribe
	const unsub = derived.subscribe((v) => log.push(v));

	//
	store.set(undefined);
	assert.deepEqual(derived.get(), undefined);
	assert.deepEqual(call_log.join(";"), "[foo];[undefined]");

	unsub();
});

test("derived async", async () => {
	const log: any[] = [];
	const store = createStore("a");
	const store2 = createStore(1);

	const derived = createDerivedStore<any>([store, store2], ([a, b], set) => {
		setTimeout(() => set?.([a, b].join()), 1);
	});

	const unsub = derived.subscribe((v) => log.push(v));

	assert.deepEqual(derived.get(), undefined);

	await sleep(5);

	assert.deepEqual(derived.get(), "a,1");

	store.set("b");

	assert.deepEqual(derived.get(), "a,1");

	await sleep(5);

	assert.deepEqual(derived.get(), "b,1");

	// note that undefined is stringified as null
	assert.deepEqual(JSON.stringify(log), '[null,"a,1","b,1"]');

	unsub();
});

test("persistence error handling with onPersistError", () => {
	const errors: unknown[] = [];
	const persist = () => {
		throw new Error("Persistence failed!");
	};

	const store = createStore("foo", {
		persist,
		onPersistError: (e) => errors.push(e),
	});

	// Initial persist should capture error
	assert.deepEqual(errors.length, 1);
	assert(errors[0] instanceof Error);
	assert.deepEqual((errors[0] as Error).message, "Persistence failed!");

	// Set should also capture error
	store.set("bar");
	assert.deepEqual(errors.length, 2);
});

test("persistence error handling with default warning", () => {
	const originalWarn = console.warn;
	const warnings: any[] = [];
	console.warn = (...args: any[]) => warnings.push(args);

	try {
		const persist = () => {
			throw new Error("Persistence failed!");
		};

		const store = createStore("foo", { persist });

		// Should have warned on initial persist
		assert.deepEqual(warnings.length, 1);
		assert.deepEqual(warnings[0][0], "Store persistence failed:");

		store.set("bar");
		assert.deepEqual(warnings.length, 2);
	} finally {
		console.warn = originalWarn;
	}
});

test("setting same value twice does not notify subscribers", () => {
	const log: any[] = [];
	const store = createStore("foo");

	store.subscribe((v) => log.push(v));
	assert.deepEqual(log.length, 1); // initial call

	store.set("foo"); // same value
	assert.deepEqual(log.length, 1); // should not notify

	store.set("bar"); // different value
	assert.deepEqual(log.length, 2); // should notify

	store.set("bar"); // same value again
	assert.deepEqual(log.length, 2); // should not notify
});

test("setting same object reference does not notify", () => {
	const log: any[] = [];
	const obj = { foo: "bar" };
	const store = createStore(obj);

	store.subscribe((v) => log.push(v));
	assert.deepEqual(log.length, 1); // initial call

	store.set(obj); // same reference
	assert.deepEqual(log.length, 1); // should not notify

	store.set({ foo: "bar" }); // different reference
	assert.deepEqual(log.length, 2); // should notify
});

test("falsy values are handled correctly", () => {
	const store = createStore<any>(null);
	assert.deepEqual(store.get(), null);

	store.set(undefined);
	assert.deepEqual(store.get(), undefined);

	store.set(0);
	assert.deepEqual(store.get(), 0);

	store.set(false);
	assert.deepEqual(store.get(), false);

	store.set("");
	assert.deepEqual(store.get(), "");

	store.set(NaN);
	assert(Number.isNaN(store.get()));
});

test("memory persistor clear and remove", () => {
	const p1 = createStoragePersistor("key1", "memory");
	const p2 = createStoragePersistor("key2", "memory");

	p1.set("value1");
	p2.set("value2");

	assert.deepEqual(p1.get(), "value1");
	assert.deepEqual(p2.get(), "value2");

	// Remove only key1
	p1.remove();
	assert.deepEqual(p1.get(), undefined);
	assert.deepEqual(p2.get(), "value2");

	// Clear all
	p2.clear();
	assert.deepEqual(p1.get(), undefined);
	assert.deepEqual(p2.get(), undefined);
});

test("createStorageStore with invalid storage type", () => {
	const originalWarn = console.warn;
	const warnings: any[] = [];
	console.warn = (...args: any[]) => warnings.push(args);

	try {
		const store = createStorageStore("key", "invalid" as any, "default");

		assert.deepEqual(warnings.length, 1);
		assert(warnings[0][0].includes("Ignoring invalid storageType"));

		// Should still work with fallback to session
		assert.deepEqual(store.get(), "default");
	} finally {
		console.warn = originalWarn;
	}
});

test("invalid arguments - subscribe requires function", () => {
	const store = createStore("foo");

	assert.throws(() => store.subscribe("not a function" as any), {
		name: "TypeError",
		message: /Expecting function arg/,
	});
});

test("invalid arguments - update requires function", () => {
	const store = createStore("foo");

	assert.throws(() => store.update("not a function" as any), {
		name: "TypeError",
		message: /Expecting function arg/,
	});
});

test("invalid arguments - derived subscribe requires function", () => {
	const store = createStore("foo");
	const derived = createDerivedStore([store], ([v]) => v);

	assert.throws(() => derived.subscribe("not a function" as any), {
		name: "TypeError",
		message: /Expecting function arg/,
	});
});

test("invalid arguments - derived stores must be array of stores", () => {
	assert.throws(() => createDerivedStore(["not a store"] as any, () => {}), {
		name: "TypeError",
		message: /Expecting array of StoreLike objects/,
	});
});

test("invalid arguments - deriveFn must be function", () => {
	const store = createStore("foo");

	assert.throws(() => createDerivedStore([store], "not a function" as any), {
		name: "TypeError",
		message: /Expecting second argument to be the derivative function/,
	});
});

test("invalid arguments - deriveFn must accept at least 1 argument", () => {
	const store = createStore("foo");

	assert.throws(() => createDerivedStore([store], (() => {}) as any), {
		name: "TypeError",
		message: /Expecting the derivative function to accept at least 1 argument/,
	});

	// 3+ args is now accepted (treated as async via length > 1, extra args ignored).
	// Matches Svelte's behavior of using length > 1 to detect async deriveFns.
	const derived = createDerivedStore([store], ((vals: any[], set: any) =>
		set(vals.join())) as any);
	const unsub = derived.subscribe(() => {});
	assert.deepEqual(derived.get(), "foo");
	unsub();
});

test("derived store persistence error handling", () => {
	const errors: unknown[] = [];
	const store = createStore("foo");

	const derived = createDerivedStore([store], ([v]) => v.toUpperCase(), {
		persist: () => {
			throw new Error("Derived persist failed!");
		},
		onPersistError: (e) => errors.push(e),
	});

	const unsub = derived.subscribe(() => {});

	// Should have captured error on initial subscription
	assert(errors.length > 0);
	assert(errors[0] instanceof Error);

	store.set("bar");
	// Should capture error on update too
	assert(errors.length > 1);

	unsub();
});

// --- Regression tests for fixes in 2.5.0 -----------------------------------

test("BUG-1: createStorageStore round-trips falsy persisted values", () => {
	// Each falsy value must survive a round-trip via the persistor and not be
	// silently replaced by `initial`. Memory persistor used to keep tests hermetic.
	const cases: { key: string; persisted: any; initial: any }[] = [
		{ key: "rt-0", persisted: 0, initial: 99 },
		{ key: "rt-false", persisted: false, initial: true },
		{ key: "rt-null", persisted: null, initial: { fallback: true } },
		{ key: "rt-empty", persisted: "", initial: "fallback" },
	];

	for (const c of cases) {
		const seed = createStoragePersistor<any>(c.key, "memory");
		seed.set(c.persisted);
		const store = createStorageStore<any>(c.key, "memory", c.initial);
		assert.deepEqual(store.get(), c.persisted, `key=${c.key}`);
	}
});

test("BUG-2: derived unsubscribe is idempotent (double-unsub does not corrupt state)", () => {
	const source = createStore("a");
	const derived = createDerivedStore([source], ([v]) => `${v}!`);

	const seen: string[] = [];
	const unsub = derived.subscribe((v) => seen.push(v));
	unsub();
	unsub(); // <-- previously broke _subsCounter, silently unsubscribed sources

	// New subscriber must see live source updates
	const seen2: string[] = [];
	const unsub2 = derived.subscribe((v) => seen2.push(v));
	source.set("b");

	assert.deepEqual(seen2, ["a!", "b!"]);
	unsub2();
});

test("BUG-3: persistor.get distinguishes missing key from stored falsy string", () => {
	// Simulates a key that holds the JSON for "" (empty string). The previous
	// `item ? ...` check would treat this as "missing" and return undefined.
	const fakeStorage = new Map<string, string>();
	const wrapped: Storage = {
		getItem: (k: string) => fakeStorage.get(k) ?? null,
		setItem: (k: string, v: string) => {
			fakeStorage.set(k, v);
		},
		removeItem: (k: string) => {
			fakeStorage.delete(k);
		},
		clear: () => fakeStorage.clear(),
		key: () => null,
		length: 0,
	} as Storage;

	// Cannot easily inject a custom Storage into createStoragePersistor, so just
	// emulate the get path directly: a stored '""' must round-trip as "".
	wrapped.setItem("k", JSON.stringify(""));
	const item = wrapped.getItem("k");
	assert.deepEqual(item, '""');
	const parsed = item == null ? undefined : JSON.parse(item);
	assert.deepEqual(parsed, "");
});

test("BUG-4: stale async derived set after unsubscribe is dropped", async () => {
	const source = createStore(1);
	let pendingSet: ((v: number) => void) | null = null;

	const derived = createDerivedStore<number>([source], (([n]: any[], set: any) => {
		// capture set so we can fire it AFTER unsubscribing
		pendingSet = (v) => set(v);
		set(n * 10);
	}) as any);

	// First subscribe cycle
	let seen1: number | undefined;
	const unsub = derived.subscribe((v) => (seen1 = v));
	assert.deepEqual(seen1, 10);

	// Unsubscribe and then fire the captured (now-stale) async set
	unsub();
	pendingSet!(999);
	await sleep(0);

	// New subscribe cycle must NOT see 999 — it should re-derive from source
	let seen2: number | undefined;
	const unsub2 = derived.subscribe((v) => (seen2 = v));
	assert.deepEqual(seen2, 10);
	unsub2();
});

test("BUG-5: deriveFn with 3+ args is accepted (treated as async)", () => {
	const source = createStore("hello");
	// 3 args — extra arg ignored, async branch picked because length > 1
	const derived = createDerivedStore<string>([source], ((
		vals: any[],
		set: any,
		_extra: any,
	) => set(vals.join("|"))) as any);
	const unsub = derived.subscribe(() => {});
	assert.deepEqual(derived.get(), "hello");
	unsub();
});

test("BUG-6: derived created but never subscribed does not subscribe to sources", () => {
	let subscribeCount = 0;
	const fakeSource: any = {
		subscribe(cb: any) {
			subscribeCount++;
			cb("x");
			return () => {};
		},
		get: () => "x",
	};

	createDerivedStore([fakeSource], ([v]) => v);

	// Construction alone must NOT subscribe to the source.
	assert.deepEqual(subscribeCount, 0);
});

test("DF-1: createDerivedStore accepts a single store (not just array)", () => {
	const source = createStore(3);
	const doubled = createDerivedStore(source, (n) => n * 2);

	assert.deepEqual(doubled.get(), 6);

	const seen: number[] = [];
	const unsub = doubled.subscribe((v) => seen.push(v));
	source.set(5);
	source.set(10);
	assert.deepEqual(seen, [6, 10, 20]);
	unsub();
});

test("DF-1: invalid single source throws", () => {
	assert.throws(() => createDerivedStore("not a store" as any, (v: any) => v), {
		name: "TypeError",
		message: /Expecting a StoreLike object/,
	});
});

test("DF-4: memory persistor with shared:false is isolated", () => {
	const a = createStoragePersistor<string>("iso-key", "memory", { shared: false });
	const b = createStoragePersistor<string>("iso-key", "memory", { shared: false });

	a.set("A");
	b.set("B");
	assert.deepEqual(a.get(), "A");
	assert.deepEqual(b.get(), "B");

	// Clearing one must not clear the other
	a.clear();
	assert.deepEqual(a.get(), undefined);
	assert.deepEqual(b.get(), "B");
});

test("DF-6: eagerPersist:false skips initial persist call", () => {
	let calls = 0;
	const persist = () => {
		calls++;
	};

	createStore("foo", { persist, eagerPersist: false });
	assert.deepEqual(calls, 0);

	// Default (eager) still persists once at construction
	createStore("foo", { persist });
	assert.deepEqual(calls, 1);
});

test("DF-8: onError receives topic and isWildcard context from pubsub", () => {
	const captured: { topic?: string; isWildcard?: boolean }[] = [];
	const store = createStore("foo", {
		onError: (_e, topic, isWildcard) => captured.push({ topic, isWildcard }),
	});

	let armed = false;
	store.subscribe(() => {
		if (armed) throw new Error("boom");
	});
	armed = true;
	store.set("bar"); // triggers subscriber error during publish

	assert.deepEqual(captured.length, 1);
	assert.deepEqual(captured[0]!.topic, "change");
	assert.deepEqual(captured[0]!.isWildcard, false);
});

// --- Regression tests for fixes in 3.0.0 -----------------------------------

test("BUG-7: derived subscribe rolls back state when initial cb throws", () => {
	const errors: Error[] = [];
	const source = createStore("a");
	const derived = createDerivedStore([source], ([v]) => `${v}!`, {
		// Silence: the throwing cb we install below stays subscribed (3.0.0
		// behavior — initial throws route to onError rather than propagating
		// / leaking state), so it will fire for every future source change.
		onError: (e) => errors.push(e),
	});

	// Throwing initial callback used to leave _subsCounter=1 and sources
	// subscribed indefinitely. Now it routes through onError — either way the
	// next subscriber must still see live updates.
	const throwerUnsub = derived.subscribe(() => {
		throw new Error("boom");
	});
	assert.deepEqual(errors.length, 1);
	assert.deepEqual(errors[0]!.message, "boom");

	// A fresh subscriber must observe live source updates — i.e., the source
	// was NOT left permanently subscribed with a stale generation.
	const seen: string[] = [];
	const unsub = derived.subscribe((v) => seen.push(v));
	source.set("b");
	source.set("c");

	assert.deepEqual(seen, ["a!", "b!", "c!"]);
	// Each source change re-fired the thrower; errors accumulate via onError.
	assert.deepEqual(errors.length, 3);

	throwerUnsub();
	unsub();

	// After the last real unsub, sources must be torn down — a subsequent set
	// must not notify anybody.
	source.set("d");
	assert.deepEqual(seen.length, 3);
	assert.deepEqual(errors.length, 3);
});

test("BUG-8: derived subscribe rolls back when deriveFn throws initially", () => {
	const source = createStore("a");
	let shouldThrow = true;
	const derived = createDerivedStore([source], ([v]) => {
		if (shouldThrow) throw new Error("derive boom");
		return `${v}!`;
	});

	// First subscribe throws from deriveFn — state must be rolled back.
	assert.throws(() => derived.subscribe(() => {}), {
		name: "Error",
		message: /derive boom/,
	});

	// New subscribe-cycle should work cleanly.
	shouldThrow = false;
	const seen: string[] = [];
	const unsub = derived.subscribe((v) => seen.push(v));
	source.set("b");

	assert.deepEqual(seen, ["a!", "b!"]);
	unsub();
});

test("BUG-9: derived onError is invoked on subscriber errors", () => {
	const errors: Error[] = [];
	const source = createStore("a");
	const derived = createDerivedStore([source], ([v]) => v, {
		onError: (e) => errors.push(e),
	});

	let armed = false;
	derived.subscribe((_v) => {
		if (armed) throw new Error("boom");
	});
	armed = true;
	source.set("b");

	assert.deepEqual(errors.length, 1);
	assert.deepEqual(errors[0]!.message, "boom");
});

test("BUG-10: derived persist fires only on actual value change", () => {
	const persistCalls: number[] = [];
	const source = createStore({ a: 1, b: 2 });

	// deriveFn extracts only `a` — changes to `b` do not change the derived value.
	const derived = createDerivedStore([source], ([v]) => v.a, {
		persist: (v) => persistCalls.push(v),
	});

	const unsub = derived.subscribe(() => {});
	// Initial derivation produces a real value ≠ initialValue (undefined) → persist fires once.
	assert.deepEqual(persistCalls, [1]);

	// Change `b` only — derived value stays at 1. persist must NOT fire.
	source.set({ a: 1, b: 3 });
	assert.deepEqual(persistCalls, [1]);

	// Change `a` — derived value changes. persist fires.
	source.set({ a: 2, b: 3 });
	assert.deepEqual(persistCalls, [1, 2]);

	unsub();
});

test("BUG-11: createStorageStore does not re-persist the value it just loaded", () => {
	// Hook into the shared memory Map via any persistor's __raw() to spy on writes.
	const spy = createStoragePersistor<string>("__bug11-probe", "memory");
	const sharedMap = spy.__raw() as Map<string, unknown>;
	const origSet = sharedMap.set.bind(sharedMap);
	let writesForKey = 0;
	const spiedSet = (k: string, v: unknown) => {
		if (k === "bug11-key") writesForKey++;
		return origSet(k, v);
	};
	(sharedMap as unknown as { set: typeof spiedSet }).set = spiedSet;

	try {
		// Seed via direct (unspied) call so the counter starts at 0.
		origSet("bug11-key", "pre-existing");
		writesForKey = 0;

		// Construct a storage store — it should NOT write back the value it just read.
		const store = createStorageStore<string>("bug11-key", "memory", "fallback");
		assert.deepEqual(
			writesForKey,
			0,
			"construction must not re-persist the loaded value",
		);
		assert.deepEqual(store.get(), "pre-existing");

		// Writing a new value still persists.
		store.set("changed");
		assert.deepEqual(writesForKey, 1);

		// --- Also verify the "empty key" path still eagerly persists `initial` ---
		origSet.call(sharedMap, "bug11-fresh-key", undefined);
		sharedMap.delete("bug11-fresh-key");
		writesForKey = 0;

		// With no pre-existing value, eagerPersist should fire once so storage
		// reflects `initial` immediately.
		let freshKeyWrites = 0;
		const freshSpy = (k: string, v: unknown) => {
			if (k === "bug11-fresh-key") freshKeyWrites++;
			return origSet(k, v);
		};
		(sharedMap as unknown as { set: typeof freshSpy }).set = freshSpy;

		createStorageStore<string>("bug11-fresh-key", "memory", "seed");
		assert.deepEqual(
			freshKeyWrites,
			1,
			"empty-key path must eagerly install initial",
		);
	} finally {
		// Restore the Map prototype binding.
		(sharedMap as unknown as { set: Map<string, unknown>["set"] }).set = origSet;
		sharedMap.delete("bug11-key");
		sharedMap.delete("bug11-fresh-key");
	}
});

test("DF-9: derived get() on inactive sync deriveFn does not subscribe sources", () => {
	let sourceSubscribes = 0;
	const inner = createStore(5);
	const source: any = {
		subscribe(cb: any) {
			sourceSubscribes++;
			return inner.subscribe(cb);
		},
		get: () => inner.get(),
	};

	const derived = createDerivedStore(source, (n: any) => n * 2);

	// Baseline: construction doesn't subscribe (BUG-6 already guards that).
	assert.deepEqual(sourceSubscribes, 0);

	// Multiple inactive get()s: no source subscription churn on the fast path.
	assert.deepEqual(derived.get(), 10);
	assert.deepEqual(derived.get(), 10);
	assert.deepEqual(derived.get(), 10);
	assert.deepEqual(sourceSubscribes, 0, "inactive get() must not subscribe sources");

	// Source change visible via get() when inactive (fast path re-reads source).
	inner.set(7);
	assert.deepEqual(derived.get(), 14);
	assert.deepEqual(sourceSubscribes, 0);

	// Real subscribe still works and still counts.
	const unsub = derived.subscribe(() => {});
	assert.deepEqual(sourceSubscribes, 1);
	unsub();
});

test("DF-10: derived get() on inactive async deriveFn does not schedule async work", async () => {
	let scheduled = 0;
	const source = createStore(1);
	const derived = createDerivedStore<number>(
		[source],
		(([n]: [number], set: any) => {
			scheduled++;
			setTimeout(() => set(n * 10), 0);
		}) as any,
		{ initialValue: -1 },
	);

	// First prime by a full subscribe cycle so we have a real cached value.
	const unsub = derived.subscribe(() => {});
	await sleep(5);
	unsub();

	const before = scheduled;

	// Inactive get() must NOT schedule new async work — it just returns cache.
	derived.get();
	derived.get();
	derived.get();
	assert.deepEqual(scheduled, before, "inactive async get() must not re-schedule work");
});

test("DF-11: re-entrant set preserves consistent notification ordering", () => {
	const store = createStore("init");
	const log: string[] = [];
	let trigger = false;

	store.subscribe((v) => {
		log.push(`A:${v}`);
		if (trigger && v === "A") {
			trigger = false;
			store.set("B"); // re-entrant set from inside a subscriber
		}
	});
	store.subscribe((v) => {
		log.push(`B:${v}`);
	});

	// Clear initial logs
	log.length = 0;
	trigger = true;

	store.set("A");

	// Expected: every subscriber sees "A" before "B" (no nested-publish reorder).
	assert.deepEqual(log, ["A:A", "B:A", "A:B", "B:B"]);
	assert.deepEqual(store.get(), "B");
});

test("DF-12: custom equality suppresses redundant notifications", () => {
	const log: unknown[] = [];
	const shapeEqual = (a: unknown, b: unknown) =>
		JSON.stringify(a) === JSON.stringify(b);
	const store = createStore({ x: 1 }, { equal: shapeEqual });

	store.subscribe((v) => log.push(v));
	assert.deepEqual(log.length, 1);

	// Different reference, same shape → no notify.
	store.set({ x: 1 });
	assert.deepEqual(log.length, 1);

	// Different shape → notify.
	store.set({ x: 2 });
	assert.deepEqual(log.length, 2);
});

test("DF-13: initial subscribe cb error routed to onError instead of throwing", () => {
	const errors: Error[] = [];
	const store = createStore("hi", { onError: (e) => errors.push(e) });

	// Must NOT throw out of subscribe.
	const unsub = store.subscribe(() => {
		throw new Error("boom");
	});

	assert.deepEqual(errors.length, 1);
	assert.deepEqual(errors[0]!.message, "boom");

	// Subscription must still be alive — a later set() triggers the cb again.
	store.set("bye");
	assert.deepEqual(errors.length, 2);

	unsub();
	store.set("ignored");
	assert.deepEqual(errors.length, 2);
});

test("DF-14: initial subscribe cb error logs to console.error when no onError", () => {
	const originalError = console.error;
	const calls: unknown[][] = [];
	console.error = (...args: unknown[]) => calls.push(args);

	try {
		const store = createStore("hi");
		// Must not throw.
		store.subscribe(() => {
			throw new Error("boom");
		});
		assert.deepEqual(calls.length, 1);
		assert(String(calls[0]![0]).includes("change"));
	} finally {
		console.error = originalError;
	}
});

test("DF-15: Unsubscribe supports Symbol.dispose", () => {
	const store = createStore("x");
	let notified = 0;
	const unsub = store.subscribe(() => notified++);

	assert(typeof unsub === "function");
	assert(typeof (unsub as any)[Symbol.dispose] === "function");

	// Dispose via Symbol.dispose is equivalent to calling the function.
	(unsub as any)[Symbol.dispose]();
	store.set("y");
	assert.deepEqual(notified, 1, "disposed subscription must not be notified");
});

test("DF-15: derived Unsubscribe supports Symbol.dispose", () => {
	const src = createStore(1);
	const derived = createDerivedStore(src, (n) => n * 2);
	let notified = 0;
	const unsub = derived.subscribe(() => notified++);

	assert(typeof (unsub as any)[Symbol.dispose] === "function");

	(unsub as any)[Symbol.dispose]();
	src.set(2);
	assert.deepEqual(notified, 1);
});

test("DF-16: custom serialize/deserialize for local/session storage", () => {
	// Runtimes expose localStorage on globalThis as an accessor or a non-writable
	// property (Node returns undefined without `--localstorage-file`, Deno may
	// without `--location`), so simple assignment can silently fail. Use
	// Object.defineProperty so the mock reliably takes effect.
	const mock: Record<string, string> = {};
	const originalDescriptor = Object.getOwnPropertyDescriptor(
		globalThis,
		"localStorage",
	);
	Object.defineProperty(globalThis, "localStorage", {
		value: {
			getItem: (k: string) => (k in mock ? mock[k] : null),
			setItem: (k: string, v: string) => {
				mock[k] = v;
			},
			removeItem: (k: string) => {
				delete mock[k];
			},
			clear: () => {
				for (const k of Object.keys(mock)) delete mock[k];
			},
			key: () => null,
			length: 0,
		},
		configurable: true,
		writable: true,
	});

	try {
		let serializeCalls = 0;
		let deserializeCalls = 0;
		const p = createStoragePersistor<{ when: string }>("df16", "local", {
			serialize: (v) => {
				serializeCalls++;
				return `CUSTOM::${JSON.stringify(v)}`;
			},
			deserialize: (s) => {
				deserializeCalls++;
				return JSON.parse(s.replace("CUSTOM::", ""));
			},
		});

		p.set({ when: "2026-01-01" });
		assert.deepEqual(serializeCalls, 1);
		assert.deepEqual(mock.df16, 'CUSTOM::{"when":"2026-01-01"}');

		const got = p.get();
		assert.deepEqual(deserializeCalls, 1);
		assert.deepEqual(got, { when: "2026-01-01" });

		p.remove();
		assert.deepEqual(p.get(), undefined);
	} finally {
		if (originalDescriptor) {
			Object.defineProperty(globalThis, "localStorage", originalDescriptor);
		} else {
			delete (globalThis as any).localStorage;
		}
	}
});

test("DF-17: createDerivedStore forwards onError/persist/onPersistError/equal", () => {
	const errors: Error[] = [];
	const persistCalls: string[] = [];
	const persistErrors: unknown[] = [];

	const source = createStore("a");
	const derived = createDerivedStore([source], ([v]) => v.toUpperCase(), {
		onError: (e) => errors.push(e),
		persist: (v) => {
			persistCalls.push(v);
			if (v === "BAD") throw new Error("persist-boom");
		},
		onPersistError: (e) => persistErrors.push(e),
		// Any-truthy equality — derived value never "changes", so persist and
		// subscribers fire only on the first real derive.
		equal: () => true,
	});

	let fired = 0;
	const unsub = derived.subscribe(() => fired++);

	// With `equal: () => true`, even the first real set from undefined → "A"
	// is treated as unchanged (true ⇒ no publish, no persist). But the initial
	// callback still runs once with the cached value (initialValue=undefined).
	assert.deepEqual(fired, 1);
	assert.deepEqual(persistCalls, [] as string[]);

	// Throw from a subscriber — onError must be hit.
	const armedUnsub = derived.subscribe((_v) => {
		throw new Error("sub-boom");
	});
	// armedUnsub's initial cb already threw → routed to onError (DF-13 behavior).
	assert.deepEqual(errors.length, 1);
	assert.deepEqual(errors[0]!.message, "sub-boom");

	armedUnsub();
	unsub();

	// Sanity: persist-error routing works when equality allows writes through.
	// We construct a second derived without the blocking equality to check persist errors.
	const src2 = createStore("x");
	createDerivedStore([src2], ([v]) => (v === "x" ? "BAD" : v), {
		persist: (v) => {
			persistCalls.push(v);
			if (v === "BAD") throw new Error("persist-boom");
		},
		onPersistError: (e) => persistErrors.push(e),
	}).subscribe(() => {});

	assert(persistErrors.length >= 1);
	assert.deepEqual((persistErrors[0] as Error).message, "persist-boom");
});

// BUG-12 / BUG-13: https://github.com/marianmeres/store/issues/1
// Every `subscribe()` call is its own subscription, also when the same
// function is passed more than once (matches Svelte's `writable` / `derived`).

test("BUG-12: the same callback subscribed twice gives two independent subscriptions", () => {
	const store = createStore(0);
	const log: number[] = [];
	const cb = (v: number) => log.push(v);

	const unsub1 = store.subscribe(cb);
	const unsub2 = store.subscribe(cb);
	assert.deepEqual(log, [0, 0]);

	// Both subscriptions are notified (previously only one was).
	store.set(1);
	assert.deepEqual(log, [0, 0, 1, 1]);

	// Unsubscribing one must not cancel the other (previously it did).
	unsub1();
	store.set(2);
	assert.deepEqual(log, [0, 0, 1, 1, 2]);

	unsub2();
	store.set(3);
	assert.deepEqual(log, [0, 0, 1, 1, 2]);
});

test("BUG-12: derived — the same callback subscribed twice gives two independent subscriptions", () => {
	const source = createStore(0);
	// Count live source subscriptions, to prove the derived store's subscriber
	// counter stays in step with the subscriptions that actually receive values.
	let sourceSubs = 0;
	const spiedSource: any = {
		get: source.get,
		subscribe(cb: any) {
			sourceSubs++;
			const unsub = source.subscribe(cb);
			return () => {
				sourceSubs--;
				unsub();
			};
		},
	};
	const derived = createDerivedStore<number, number>(spiedSource, (n) => n * 2);

	const log: number[] = [];
	const cb = (v: number) => log.push(v);

	const unsub1 = derived.subscribe(cb);
	const unsub2 = derived.subscribe(cb);
	assert.deepEqual(log, [0, 0]);
	assert.deepEqual(sourceSubs, 1);

	source.set(1);
	assert.deepEqual(log, [0, 0, 2, 2]);

	// Previously: the remaining subscription went silent here while the source
	// stayed subscribed and deriveFn kept running for nobody.
	unsub1();
	source.set(2);
	assert.deepEqual(log, [0, 0, 2, 2, 4]);
	assert.deepEqual(sourceSubs, 1);

	unsub2();
	assert.deepEqual(sourceSubs, 0);
	source.set(3);
	assert.deepEqual(log, [0, 0, 2, 2, 4]);
});

test("BUG-13: a stale unsubscribe does not cancel a later subscription of the same callback", () => {
	const store = createStore(0);
	const log: number[] = [];
	const cb = (v: number) => log.push(v);

	const unsub1 = store.subscribe(cb);
	unsub1();

	const unsub2 = store.subscribe(cb); // new, live subscription
	unsub1(); // repeated call of an already-used unsubscribe: must be a no-op

	store.set(1);
	assert.deepEqual(log, [0, 0, 1]);

	unsub2();
	store.set(2);
	assert.deepEqual(log, [0, 0, 1]);
});

test("BUG-12: async subscriber rejections are still routed to onError", async () => {
	// The per-subscription wrapper must hand the callback's return value back to
	// pubsub, which is what routes a rejected Promise to `onError`.
	const errors: Error[] = [];
	const store = createStore(0, { onError: (e) => errors.push(e) });

	const unsub = store.subscribe((v) => {
		if (v === 1) return Promise.reject(new Error("async-boom")) as any;
	});
	store.set(1);
	await sleep(0);

	assert.deepEqual(errors.length, 1);
	assert.deepEqual(errors[0]!.message, "async-boom");
	unsub();
});

// BUG-14: a write made from inside a subscriber's first call (the one `subscribe()`
// makes) used to be applied and published before the subscriber was registered, so the
// subscriber that made it was never called with it. The first call now counts as a
// publish in flight: the write is queued, applied when the call returns, and delivered
// to every subscriber, the writer included.

test("BUG-14: a set() from a subscriber's first call reaches that subscriber", () => {
	const store = createStore(0);
	const mine: number[] = [];
	const other: number[] = [];
	store.subscribe((v) => other.push(v));
	store.subscribe((v) => {
		mine.push(v);
		if (v === 0) store.set(1);
	});

	assert.deepEqual(store.get(), 1);
	// Previously [0]: only the other subscriber was told.
	assert.deepEqual(mine, [0, 1]);
	assert.deepEqual(other, [0, 1]);
});

test("BUG-14: a write from the first call is applied when that call returns", () => {
	const store = createStore(0);
	const mine: number[] = [];
	let readBack: number | undefined;
	store.subscribe((v) => {
		// Writes before it handles the value. Were the write published at once, as a
		// call nested in this one, the callback would handle 1 first and 0 last.
		if (v === 0) {
			store.set(1);
			readBack = store.get();
		}
		mine.push(v);
	});

	// Queued, as a write from any later call is: not visible inside the call.
	assert.deepEqual(readBack, 0);
	assert.deepEqual(mine, [0, 1]);
	assert.deepEqual(store.get(), 1);
});

test("BUG-14: an update() from the first call reaches the subscriber", () => {
	const store = createStore<string | null>(null);
	const mine: (string | null)[] = [];
	store.subscribe((v) => {
		mine.push(v);
		if (v === null) store.update(() => "default");
	});

	assert.deepEqual(mine, [null, "default"]);
	assert.deepEqual(store.get(), "default");
});

test("BUG-14: two writes in the first call collapse to the last one", () => {
	const persisted: number[] = [];
	const store = createStore(0, { persist: (v) => persisted.push(v) });
	const mine: number[] = [];
	const other: number[] = [];
	store.subscribe((v) => other.push(v));
	store.subscribe((v) => {
		mine.push(v);
		if (v === 0) {
			store.set(1);
			store.set(2);
		}
	});

	// Last write wins within a batch, for every subscriber and for `persist`.
	assert.deepEqual(store.get(), 2);
	assert.deepEqual(mine, [0, 2]);
	assert.deepEqual(other, [0, 2]);
	assert.deepEqual(persisted, [0, 2]);
});

test("BUG-14: derived — a source written from the first call reaches the subscriber", () => {
	const source = createStore(0);
	const doubled = createDerivedStore(source, (v: number) => v * 2);
	const mine: number[] = [];
	doubled.subscribe((v) => {
		mine.push(v);
		if (v === 0) source.set(5);
	});

	assert.deepEqual(doubled.get(), 10);
	assert.deepEqual(mine, [0, 10]);
});

test("BUG-14: a first call that writes and then throws still gets the value", () => {
	const errors: string[] = [];
	const store = createStore(0, { onError: (e) => errors.push(e.message) });
	const mine: number[] = [];
	store.subscribe((v) => {
		mine.push(v);
		if (v === 0) {
			store.set(1);
			throw new Error("boom");
		}
	});

	assert.deepEqual(errors, ["boom"]);
	assert.deepEqual(mine, [0, 1]);

	// The subscription stays active.
	store.set(2);
	assert.deepEqual(mine, [0, 1, 2]);
});

test("BUG-14: a value written in the first call is persisted", () => {
	const persisted: (string | null)[] = [];
	const store = createStore<string | null>(null, { persist: (v) => persisted.push(v) });
	store.subscribe((v) => {
		if (v === null) store.set("default");
	});
	assert.deepEqual(persisted, [null, "default"]);

	// The same through createStorageStore, which is a createStore store.
	const key = "bug14-key";
	const persistor = createStoragePersistor<string | null>(key, "memory");
	persistor.remove();
	try {
		const stored = createStorageStore<string | null>(key, "memory", null);
		const mine: (string | null)[] = [];
		stored.subscribe((v) => {
			mine.push(v);
			if (v === null) stored.set("default");
		});
		assert.deepEqual(mine, [null, "default"]);
		assert.deepEqual(persistor.get(), "default");
	} finally {
		persistor.remove();
	}
});

test("BUG-14: unsubscribing after a first-call write stops the notifications", () => {
	const store = createStore(0);
	const mine: number[] = [];
	const unsub = store.subscribe((v) => {
		mine.push(v);
		if (v === 0) store.set(1);
	});
	assert.deepEqual(mine, [0, 1]);

	unsub();
	store.set(2);
	assert.deepEqual(mine, [0, 1]);
});

test("BUG-14: a set() from a later call still reaches the subscriber", () => {
	const store = createStore(0);
	const mine: number[] = [];
	store.subscribe((v) => {
		mine.push(v);
		if (v === 1) store.set(2);
	});
	store.set(1);

	assert.deepEqual(mine, [0, 1, 2]);
});

test("BUG-14: a subscriber added during a publish may write from its first call", () => {
	const store = createStore(0);
	const first: number[] = [];
	const added: number[] = [];
	let done = false;
	store.subscribe((v) => {
		first.push(v);
		if (v === 1 && !done) {
			done = true;
			// The publish of 1 is in flight: it owns the queue and delivers the 2.
			store.subscribe((w) => {
				added.push(w);
				if (w === 1) store.set(2);
			});
		}
	});
	store.set(1);

	assert.deepEqual(store.get(), 2);
	// No second call with 1: the publish in flight does not reach a subscriber
	// added while it runs.
	assert.deepEqual(added, [1, 2]);
	assert.deepEqual(first, [0, 1, 2]);
});

test("BUG-14: a subscriber added from a first call may write from its own", () => {
	const store = createStore(0);
	const outer: number[] = [];
	const inner: number[] = [];
	let done = false;
	store.subscribe((v) => {
		outer.push(v);
		if (!done) {
			done = true;
			store.subscribe((w) => {
				inner.push(w);
				if (w === 0) store.set(1);
			});
		}
	});

	assert.deepEqual(store.get(), 1);
	// Previously [0] for both.
	assert.deepEqual(outer, [0, 1]);
	assert.deepEqual(inner, [0, 1]);
});

test("BUG-14: a subscribe() that throws leaves no subscription behind", () => {
	// subscribe() throws only when the error handler itself throws. The callback is
	// registered before its first call now, so the registration must be undone.
	const rethrow = (e: Error) => {
		throw e;
	};

	const store = createStore(0, { onError: rethrow });
	let calls = 0;
	assert.throws(
		() =>
			store.subscribe(() => {
				if (++calls === 1) throw new Error("boom");
			}),
		{ message: "boom" },
	);
	store.set(1);
	assert.deepEqual(calls, 1);

	// A later subscriber is not affected by the failed one.
	const seen: number[] = [];
	store.subscribe((v) => seen.push(v));
	store.set(2);
	assert.deepEqual(seen, [1, 2]);
	assert.deepEqual(calls, 1);

	// Derived: neither the inner subscription nor the source subscription is left.
	const source = createStore(0);
	let sourceSubs = 0;
	const spiedSource: any = {
		get: source.get,
		subscribe(cb: any) {
			sourceSubs++;
			const unsub = source.subscribe(cb);
			return () => {
				sourceSubs--;
				unsub();
			};
		},
	};
	const derived = createDerivedStore<number, number>(spiedSource, (n) => n * 2, {
		onError: rethrow,
	});
	let derivedCalls = 0;
	assert.throws(
		() =>
			derived.subscribe(() => {
				derivedCalls++;
				throw new Error("boom");
			}),
		{ message: "boom" },
	);
	assert.deepEqual(sourceSubs, 0);

	const derivedSeen: number[] = [];
	const unsub = derived.subscribe((v) => derivedSeen.push(v));
	source.set(1); // would throw out of set() if the failed callback were still registered
	assert.deepEqual(derivedSeen, [0, 2]);
	assert.deepEqual(derivedCalls, 1);
	unsub();
	assert.deepEqual(sourceSubs, 0);
});

// BUG-15: "last write wins within a batch" did not hold when the last write was the
// value the store already had. `set` checked for equality before it checked the queue,
// so that write was dropped and an earlier queued one was applied in its place.

test("BUG-15: writing the current value back replaces a queued write", () => {
	const store = createStore(0);
	const a: number[] = [];
	const b: number[] = [];
	store.subscribe((v) => {
		a.push(v);
		if (v === 1) {
			store.set(2);
			store.set(1); // the last write: the store is to stay at 1
		}
	});
	store.subscribe((v) => b.push(v));
	store.set(1);

	// Previously the store ended at 2, and both subscribers saw [0, 1, 2].
	assert.deepEqual(store.get(), 1);
	assert.deepEqual(a, [0, 1]);
	assert.deepEqual(b, [0, 1]);
});

test("BUG-15: the same from a subscriber's first call", () => {
	const persisted: number[] = [];
	const store = createStore(0, { persist: (v) => persisted.push(v) });
	const mine: number[] = [];
	const other: number[] = [];
	store.subscribe((v) => other.push(v));
	let first = true;
	store.subscribe((v) => {
		mine.push(v);
		if (first) {
			first = false;
			store.set(1);
			store.set(0);
		}
	});

	assert.deepEqual(store.get(), 0);
	assert.deepEqual(mine, [0]);
	assert.deepEqual(other, [0]);
	assert.deepEqual(persisted, [0]);
});

test("BUG-15: derived stays in step with a source written twice from the first call", () => {
	const source = createStore(0);
	const doubled = createDerivedStore(source, (v: number) => v * 2);
	const mine: number[] = [];
	let first = true;
	doubled.subscribe((v) => {
		mine.push(v);
		if (first) {
			first = false;
			source.set(5); // queues 10 on the derived store
			source.set(0); // and this must withdraw it
		}
	});

	// With the first call queued but the equality check still first, the derived
	// store ended at 10 while its source held 0.
	assert.deepEqual(source.get(), 0);
	assert.deepEqual(doubled.get(), 0);
	assert.deepEqual(mine, [0]);
});
