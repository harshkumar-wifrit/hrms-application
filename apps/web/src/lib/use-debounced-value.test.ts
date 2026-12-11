import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { scheduleDebounced } from "./use-debounced-value";

// The hook is a thin wrapper over scheduleDebounced (the web test environment is node, so the timer logic is tested
// directly). These cases pin the contract the search pickers rely on.
describe("scheduleDebounced", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("applies the value once the delay has passed, and not before", () => {
    const apply = vi.fn();
    scheduleDebounced("ven", 250, apply);

    vi.advanceTimersByTime(249);
    expect(apply).not.toHaveBeenCalled();

    vi.advanceTimersByTime(1);
    expect(apply).toHaveBeenCalledTimes(1);
    expect(apply).toHaveBeenCalledWith("ven");
  });

  it("cancels a pending apply when the caller cancels (timer cleanup)", () => {
    const apply = vi.fn();
    const cancel = scheduleDebounced("ven", 250, apply);

    cancel();
    vi.advanceTimersByTime(1000);

    expect(apply).not.toHaveBeenCalled();
  });

  it("only the latest value is applied when the caller cancels and reschedules on each change", () => {
    const apply = vi.fn();
    let cancel = scheduleDebounced("v", 250, apply);
    vi.advanceTimersByTime(100);
    cancel();
    cancel = scheduleDebounced("ve", 250, apply);
    vi.advanceTimersByTime(100);
    cancel();
    scheduleDebounced("ven", 250, apply);

    vi.advanceTimersByTime(250);

    expect(apply).toHaveBeenCalledTimes(1);
    expect(apply).toHaveBeenCalledWith("ven");
  });

  it("a zero delay applies on the next timer tick (used for an empty query, which loads at once)", () => {
    const apply = vi.fn();
    scheduleDebounced("", 0, apply);

    vi.advanceTimersByTime(0);

    expect(apply).toHaveBeenCalledWith("");
  });
});
