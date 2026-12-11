import { describe, expect, it } from "vitest";
import { loadChoices, optionsWithSelected, type Loaded } from "./async-combobox-model";

type Person = { id: string; name: string };
const key = (person: Person) => person.id;

/** A fetch whose responses the test resolves by hand, so out-of-order completion can be simulated. */
function controlledFetch() {
  const pending: { query: string; signal: AbortSignal; resolve: (items: Person[]) => void; reject: (cause: unknown) => void }[] = [];
  const fetchFn = (query: string, signal: AbortSignal) =>
    new Promise<Person[]>((resolve, reject) => {
      pending.push({ query, signal, resolve, reject });
    });
  return { fetchFn, pending };
}

const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

describe("loadChoices (stale response handling)", () => {
  it("reports the choices for the query it was started with", async () => {
    const { fetchFn, pending } = controlledFetch();
    const results: Loaded<Person>[] = [];
    loadChoices("ven", fetchFn, (result) => results.push(result));

    pending[0].resolve([{ id: "e1", name: "Venkat" }]);
    await flush();

    expect(results).toEqual([{ query: "ven", items: [{ id: "e1", name: "Venkat" }], error: null }]);
  });

  it("drops a slow earlier response once a newer query has cancelled it", async () => {
    const { fetchFn, pending } = controlledFetch();
    const results: Loaded<Person>[] = [];
    const cancelFirst = loadChoices("v", fetchFn, (result) => results.push(result));
    loadChoices("ven", fetchFn, (result) => results.push(result));

    cancelFirst();
    pending[1].resolve([{ id: "e2", name: "Venkatesh" }]);
    pending[0].resolve([{ id: "e9", name: "Vikram" }]);
    await flush();

    expect(results.map((result) => result.query)).toEqual(["ven"]);
    expect(results[0].items).toEqual([{ id: "e2", name: "Venkatesh" }]);
  });

  it("aborts the request it cancels, so the server work can stop", () => {
    const { fetchFn, pending } = controlledFetch();
    const cancel = loadChoices("ven", fetchFn, () => undefined);

    expect(pending[0].signal.aborted).toBe(false);
    cancel();
    expect(pending[0].signal.aborted).toBe(true);
  });

  it("reports a failed request as an error with no items, and never as an empty success", async () => {
    const { fetchFn, pending } = controlledFetch();
    const results: Loaded<Person>[] = [];
    loadChoices("ven", fetchFn, (result) => results.push(result));

    pending[0].reject(new Error("Service unavailable"));
    await flush();

    expect(results).toEqual([{ query: "ven", items: [], error: "Service unavailable" }]);
  });

  it("uses a generic message when the failure is not an Error", async () => {
    const { fetchFn, pending } = controlledFetch();
    const results: Loaded<Person>[] = [];
    loadChoices("ven", fetchFn, (result) => results.push(result));

    pending[0].reject("boom");
    await flush();

    expect(results[0].error).toBe("Choices could not be loaded.");
  });

  it("does not report a failure of a request that was already cancelled", async () => {
    const { fetchFn, pending } = controlledFetch();
    const results: Loaded<Person>[] = [];
    const cancel = loadChoices("ven", fetchFn, (result) => results.push(result));

    cancel();
    pending[0].reject(new Error("aborted"));
    await flush();

    expect(results).toEqual([]);
  });
});

describe("optionsWithSelected (selected value persistence)", () => {
  const selected: Person = { id: "m1", name: "Rahul Verma" };

  it("returns the fetched items unchanged when there is no selection", () => {
    const items = [{ id: "e1", name: "Asha" }];
    expect(optionsWithSelected(items, null, key)).toBe(items);
  });

  it("keeps the selected value at the top when the search does not return it", () => {
    const items = [{ id: "e1", name: "Asha" }];
    expect(optionsWithSelected(items, selected, key)).toEqual([selected, ...items]);
  });

  it("does not duplicate the selected value when the search returns it", () => {
    const items = [{ id: "e1", name: "Asha" }, { id: "m1", name: "Rahul Verma (fresh)" }];
    expect(optionsWithSelected(items, selected, key)).toEqual(items);
  });

  it("keeps the selected value when the search returns nothing (an empty result still shows the selection)", () => {
    expect(optionsWithSelected([], selected, key)).toEqual([selected]);
  });
});
