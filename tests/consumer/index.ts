// Compiled by `pnpm run typecheck:consumer` only (see tsconfig.json here); never run.
import {
	createDerivedStore,
	createStorageStore,
	createStore,
	type StoreLike,
	type StoreReadable,
	type Unsubscribe,
} from "@marianmeres/store";

const count: StoreLike<number> = createStore(1);
// @ts-expect-error the value type reaches the store
count.set("x");

const doubled: StoreReadable<number> = createDerivedStore(count, (n) => n * 2);
const sum: StoreReadable<string> = createDerivedStore(
	[count, doubled],
	([a, b]) => `${a + b}`,
);
const prefs = createStorageStore("prefs", "memory", { theme: "dark" });

// Unsubscribe implements Symbol.dispose
const unsubscribe: Unsubscribe = sum.subscribe((v) => v.length);
unsubscribe();
{
	using _sub = prefs.subscribe(({ theme }) => theme);
}

export { doubled };
