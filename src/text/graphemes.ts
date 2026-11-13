/** Grapheme clusters, the one rule the caret (`edit.ts`) and the layer labels (`doc/layers.ts`)
 *  share, so they cannot disagree about where a cluster ends (review 2026-11-14). One segmenter
 *  for the module: building one per call is the costly part. */
const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });

/** The grapheme clusters of `text`, lazily, so a caller that needs only the first few stops
 *  there. */
export function* graphemes(text: string): Generator<string> {
  for (const { segment } of segmenter.segment(text)) yield segment;
}
