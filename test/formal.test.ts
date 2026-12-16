import { describe, expect, it } from "vitest";

import {
  bodyProblems,
  edgeOf,
  exhaustiveStreams,
  fuzzStreams,
  goldenStreams,
  modelEdges,
  trace,
  type Stream,
} from "./formal/conformance";

const allowed = modelEdges();

function check(streams: Stream[]): { seen: Set<string>; problems: string[] } {
  const seen = new Set<string>();
  const problems: string[] = [];
  for (const stream of streams) {
    const { steps, parser } = trace(stream);
    problems.push(...bodyProblems(stream, steps, parser));
    for (const step of steps) {
      const edge = edgeOf(stream, step);
      seen.add(edge);
      if (!allowed.has(edge)) problems.push(`${stream.source}: the model has no step "${edge}"`);
    }
  }
  return { seen, problems };
}

describe("trace conformance with spec/StreamableParser.tla", () => {
  it("takes only steps the model allows on every golden stream", () => {
    const streams = goldenStreams();
    expect(streams.length).toBeGreaterThan(50);
    expect(check(streams).problems).toEqual([]);
  });

  it("takes only steps the model allows on every fuzz stream", () => {
    const streams = fuzzStreams();
    expect(streams.length).toBeGreaterThan(300);
    expect(check(streams).problems).toEqual([]);
  });

  it("takes every step the model allows, and no other, on all short streams", () => {
    const { seen, problems } = check(exhaustiveStreams(5));
    expect(problems).toEqual([]);
    expect([...allowed].filter((edge) => !seen.has(edge))).toEqual([]);
  });
});
