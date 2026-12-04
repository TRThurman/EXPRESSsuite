/* Which description block "Go to Description" opens.
 * No vscode imports — pure logic, unit-testable.
 */

/** A description block as the command sees it: its key and where it starts. */
export interface DescriptionBlock {
  /** The key of the block, e.g. "geometry_schema.point" or "geometry_schema.point.__note". */
  tag: string;
  /** The file the block is in. */
  uri: string;
  /** Offset of the block's opening `(*` in that file. */
  startOffset: number;
}

/**
 * The blocks to go to for the declaration under `path`, the best first.
 *
 * The block whose key is `path` is the description; when there are several of
 * them (the same key in several files) all are returned, in the order given,
 * for the author to choose. Without one, the blocks hanging off the key
 * (`path.__note`, `path.__example`, ...) stand in, since they are what the
 * declaration has. Blocks of the members (`path.attribute`) are never offered:
 * the cursor was on the declaration, not on a member. Keys are compared
 * without regard to case, as the description check compares them.
 */
export function descriptionBlocksFor(path: string, blocks: readonly DescriptionBlock[]): DescriptionBlock[] {
  const want = path.toLowerCase();
  const exact = blocks.filter((block) => block.tag.toLowerCase() === want);
  if (exact.length > 0) return exact;
  return blocks.filter((block) => block.tag.toLowerCase().startsWith(`${want}.__`));
}
