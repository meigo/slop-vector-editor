import type { XmlElement } from "./xml";

/** The `data-sv-version` this build writes, and the only one it reads as its own format. */
export const NATIVE_VERSION = "1";

const SHAPE = [
  "transform",
  "data-sv-name",
  "data-sv-locked",
  "display",
  "fill",
  "fill-opacity",
  "stroke",
  "stroke-opacity",
  "stroke-width",
  "stroke-linecap",
  "stroke-linejoin",
  "stroke-miterlimit",
  "opacity",
];

/** Every element our export writes, with every attribute it can carry (`svg/serialize.ts`,
 *  `svg/attrs.ts`). */
const VOCABULARY: Record<string, ReadonlySet<string>> = {
  svg: new Set(["xmlns", "width", "height", "viewBox", "data-sv-version"]),
  defs: new Set(),
  linearGradient: new Set(["id", "gradientUnits", "x1", "y1", "x2", "y2"]),
  radialGradient: new Set(["id", "gradientUnits", "cx", "cy", "r", "gradientTransform"]),
  stop: new Set(["offset", "stop-color", "stop-opacity"]),
  g: new Set([
    "data-sv-layer",
    "data-sv-name",
    "data-sv-locked",
    "display",
    "transform",
    "opacity",
  ]),
  rect: new Set([
    "data-sv-background",
    "x",
    "y",
    "width",
    "height",
    "rx",
    "fill",
    "fill-opacity",
    ...SHAPE,
  ]),
  ellipse: new Set(["cx", "cy", "rx", "ry", ...SHAPE]),
  path: new Set([
    "d",
    "data-sv-nodes",
    "data-sv-polygon",
    "data-sv-text",
    "data-sv-font",
    "data-sv-text-opts",
    "data-sv-text-chars",
    ...SHAPE,
  ]),
};

/** Whether `root` is a file this build wrote and could write again unchanged (invariant 10).
 *  `data-sv-version` alone is not enough: another editor re-saving one of our files keeps it while
 *  adding what we would silently write away on ⌘S — `<title>`, `<metadata>`, element ids,
 *  `sodipodi:namedview`, editor-namespaced attributes, unused `<defs>` entries. Any element,
 *  attribute or text our export never writes makes the file foreign, and so does a newer version. */
export function isNativeFormat(root: XmlElement): boolean {
  if (root.name !== "svg" || root.attrs["data-sv-version"] !== NATIVE_VERSION) return false;
  const gradientIds: string[] = [];
  const referenced = new Set<string>();
  const ok = (el: XmlElement): boolean => {
    const allowed = VOCABULARY[el.name];
    if (!allowed || el.text.trim() !== "") return false;
    for (const [k, v] of Object.entries(el.attrs)) {
      if (!allowed.has(k)) return false;
      const m = (k === "fill" || k === "stroke") && /^url\(#([^)]+)\)$/.exec(v);
      if (m) referenced.add(m[1]);
    }
    if (el.name === "linearGradient" || el.name === "radialGradient") {
      gradientIds.push(el.attrs.id ?? "");
    }
    return el.children.every(ok);
  };
  return ok(root) && gradientIds.every((id) => referenced.has(id));
}
