import { describe, expect, test } from "vitest";
import { descriptionBlocksFor, type DescriptionBlock } from "../shared/go-to-description.js";

const block = (tag: string, startOffset = 0, uri = "file:///a.exp"): DescriptionBlock => ({ tag, uri, startOffset });

describe("Go to Description: the block that is opened", () => {
  test("the block whose key is the declaration's, not its note, example or members", () => {
    const blocks = [block("s.point.__note", 10), block("s.point.x", 20), block("s.point", 30), block("s.point.__example", 40)];
    expect(descriptionBlocksFor("s.point", blocks)).toEqual([block("s.point", 30)]);
  });

  test("a member's own block when the path names the member", () => {
    const blocks = [block("s.point", 30), block("s.point.x", 20)];
    expect(descriptionBlocksFor("s.point.x", blocks)).toEqual([block("s.point.x", 20)]);
  });

  test("the same key in two files gives both, in the order given", () => {
    const blocks = [block("s.point", 5, "file:///a.exp"), block("s.point", 7, "file:///b.exp")];
    expect(descriptionBlocksFor("s.point", blocks)).toEqual(blocks);
  });

  test("without a description, the note and the example stand in, the members do not", () => {
    const blocks = [block("s.point.__note", 10), block("s.point.x", 20), block("s.point.__example", 40)];
    expect(descriptionBlocksFor("s.point", blocks)).toEqual([block("s.point.__note", 10), block("s.point.__example", 40)]);
  });

  test("keys are compared without regard to case", () => {
    expect(descriptionBlocksFor("S.Point", [block("s.point", 3)])).toEqual([block("s.point", 3)]);
  });

  test("a declaration whose name starts with another's is not taken for it", () => {
    expect(descriptionBlocksFor("s.point", [block("s.point_on_curve", 3), block("s.pointer.__note", 9)])).toEqual([]);
  });

  test("no block gives an empty list", () => {
    expect(descriptionBlocksFor("s.point", [])).toEqual([]);
  });
});
