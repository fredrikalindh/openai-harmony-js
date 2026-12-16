import { HarmonyError } from "../src/index";

/** The HarmonyError that `fn` throws; fails the test when it throws nothing or something else. */
export function thrown(fn: () => unknown): HarmonyError {
  try {
    fn();
  } catch (error) {
    if (error instanceof HarmonyError) return error;
    throw new Error(`expected a HarmonyError, got ${String(error)}`);
  }
  throw new Error("expected a HarmonyError, but nothing was thrown");
}
