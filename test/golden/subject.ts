import type { GoldenSubject } from "./run";

/**
 * Maps upstream's method names onto this package's API, converting between upstream's JSON
 * shapes and ours. Each parity slice adds what it implements and lists it in
 * implemented-methods.json; cases for anything not mapped yet are reported as todo.
 */
export const packageSubject: GoldenSubject = {
  methods: {},
};
