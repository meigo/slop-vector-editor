import {
  DEFAULT_MITER_LIMIT,
  DOC_VERSION,
  idFor,
  isValidArtboardSize,
  MAX_INNER,
  MAX_SIDES,
  MIN_INNER,
  MIN_SIDES,
  type Doc,
  type Fill,
  type Layer,
  type LineCap,
  type LineJoin,
  type Node,
  type Paint,
  type PathShape,
  type Shape,
  type Style,
  type Subpath,
} from "../doc/document";
import { nodeBounds } from "../geom/bounds";
import { IDENTITY, isIdentity, multiply, translate, type Mat } from "../geom/mat";
import { polygonSubpath, rectPath } from "../geom/shapes";
import type { PolygonGeometry } from "../geom/shapes";
import type { Vec } from "../geom/vec";
import { MAX_TEXT_LENGTH, parseOverrides, parseTextOpts } from "../text/attrs";
import { isUnsupportedColour, parseColor } from "./colors";
import { fmt } from "./fmt";
import { collectServers, foldLinear, foldRadial, resolveServer } from "./gradient-import";
import { applyNodeTypes, parsePathData } from "./pathdata";
import { parseTransform } from "./transform";
import { isNativeFormat } from "./native";
import { parseXml, type XmlElement } from "./xml";

export class SvgError extends Error {}

/** `dropped` lists unsupported content, in the order first seen. `native` is true only when the
 *  file is our own export format, at our version, with nothing our export doesn't write
 *  (`isNativeFormat`) — callers use it to decide whether re-saving in place is safe. */
export type ParseResult = { doc: Doc; dropped: string[]; native: boolean };

/** Spec M15 §4: a `url(#…)` paint travels through inheritance unresolved, because SVG resolves
 *  it against the element that is painted — each child in its own space and box. */
type Ref = { ref: string; fallback: Paint | null };
type InheritedPaint = Paint | Ref | null;
const isRef = (p: InheritedPaint): p is Ref => p !== null && "ref" in p;

/** Inherited paint state while walking the tree. */
type Inherited = {
  /** The `color` property, which `currentColor` paints with (review L10); a CSS colour value. */
  color: string;
  fill: InheritedPaint;
  fillOpacity: number;
  stroke: InheritedPaint;
  strokeOpacity: number;
  strokeWidth: number;
  cap: LineCap;
  join: LineJoin;
  miterLimit: number;
};

const ROOT_INHERITED: Inherited = {
  color: "black",
  fill: { color: "#000000", opacity: 1 },
  fillOpacity: 1,
  stroke: null,
  strokeOpacity: 1,
  strokeWidth: 1,
  cap: "butt",
  join: "miter",
  miterLimit: DEFAULT_MITER_LIMIT,
};

const PROPS = [
  "color",
  "fill",
  "fill-opacity",
  "stroke",
  "stroke-opacity",
  "stroke-width",
  "stroke-linecap",
  "stroke-linejoin",
  "stroke-miterlimit",
  "opacity",
  "display",
  "visibility",
  "clip-path",
  "mask",
  "filter",
] as const;

// Paint servers are not content: one outside `<defs>` is skipped silently, like `<defs>` itself.
// A referenced pattern, or a gradient the model can't draw exactly, is still reported, by name,
// where it is referenced.
const SILENT = new Set([
  "defs",
  "title",
  "desc",
  "metadata",
  "script",
  "linearGradient",
  "radialGradient",
  "pattern",
]);
/** Properties the model can't represent (review H2, 2026-09-30): each is reported by its label when
 *  set to anything but a value that draws the same as leaving it out. Reporting also releases the
 *  save-in-place handle (invariant 10), so ⌘S cannot write the property away. `transform` counts
 *  only as a CSS declaration: the attribute is the one the importer reads. */
const UNREPRESENTABLE: readonly { key: string; label: string; plain: readonly string[] }[] = [
  { key: "fill-rule", label: "even-odd fill", plain: ["nonzero"] },
  { key: "stroke-dasharray", label: "dashed strokes", plain: ["none"] },
  { key: "marker", label: "markers", plain: ["none"] },
  { key: "marker-start", label: "markers", plain: ["none"] },
  { key: "marker-mid", label: "markers", plain: ["none"] },
  { key: "marker-end", label: "markers", plain: ["none"] },
  { key: "transform-origin", label: "transform-origin", plain: ["0 0", "0px 0px", "left top"] },
  // Review M3 (2026-10-17).
  {
    key: "paint-order",
    label: "paint order",
    plain: ["normal", "fill", "fill stroke", "fill stroke markers"],
  },
  { key: "vector-effect", label: "non-scaling strokes", plain: ["none"] },
  { key: "mix-blend-mode", label: "blend modes", plain: ["normal"] },
];
const CSS_TRANSFORM = { key: "transform", label: "CSS transforms", plain: ["none"] };

const CAPS: readonly string[] = ["butt", "round", "square"];
const JOINS: readonly string[] = ["miter", "round", "bevel"];

/** Coordinates and lengths beyond this are rejected like non-finite ones: `fmt` overflows to
 *  "Infinity" well before this, so nothing bigger should ever reach the document. */
export const MAX_COORD = 1e9;

const POLY_NUM = /^[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?$/;

/** Spec (M2c) §7.2, every rule except the `d` comparison (which the importer does). */
export function parsePolygonAttr(attr: string): PolygonGeometry | null {
  // ASCII whitespace only: `trim()` and `\s` would also accept NBSP and friends.
  const parts = attr.replace(/^[ \t\n\r]+|[ \t\n\r]+$/g, "").split(/[ \t\n\r]+/);
  if (parts.length !== 7 || !parts.every((x) => POLY_NUM.test(x))) return null;
  const v = parts.map(Number);
  if (v.some((x) => !Number.isFinite(x))) return null;
  // The fractional values are taken as a save would write them (so the model holds exactly the
  // file's numbers) before the range checks, so rounding can't produce a zero radius.
  const r = (x: number) => Number(fmt(x));
  const [sides, star] = v;
  const [innerRatio, cx, cy, rx, ry] = v.slice(2).map(r);
  if (!Number.isInteger(sides) || sides < MIN_SIDES || sides > MAX_SIDES) return null;
  if (star !== 0 && star !== 1) return null;
  if (innerRatio < MIN_INNER || innerRatio > MAX_INNER) return null;
  if (Math.abs(cx) > MAX_COORD || Math.abs(cy) > MAX_COORD) return null;
  if (!(rx > 0 && ry > 0 && rx <= MAX_COORD && ry <= MAX_COORD)) return null;
  return { cx, cy, rx, ry, sides, star: star === 1, innerRatio };
}

/** Largest per-axis corner offset still read as the same outline: covers trig results that
 *  differ by an ulp between engines and shift the 6-decimal rounding (spec M2c §7.2). */
const OUTLINE_TOL = 2e-6;

/** Whether `d` is one closed subpath of handle-less corners matching `p`'s corners in order. */
function outlineMatches(d: string, p: PolygonGeometry): boolean {
  const subpaths = parsePathData(d);
  if (subpaths.length !== 1 || !subpaths[0].closed) return false;
  const got = subpaths[0].nodes;
  const want = polygonSubpath(p).nodes;
  if (got.length !== want.length) return false;
  return got.every(
    (n, i) =>
      n.in === null &&
      n.out === null &&
      Math.abs(n.p.x - want[i].p.x) <= OUTLINE_TOL &&
      Math.abs(n.p.y - want[i].p.y) <= OUTLINE_TOL,
  );
}

function num(v: string | undefined, fallback: number): number {
  if (v === undefined) return fallback;
  const n = parseFloat(v);
  return Number.isFinite(n) && Math.abs(n) <= MAX_COORD ? n : fallback;
}

/** SVG requires a miter limit of at least 1; anything else is invalid and leaves the inherited
 *  value, as a browser does. */
function miterLimitValue(v: string | undefined, fallback: number): number {
  if (v === undefined) return fallback;
  const n = Number(v.trim());
  return Number.isFinite(n) && n >= 1 && n <= MAX_COORD ? n : fallback;
}

/** The value of `key` in a `style` attribute, or undefined. */
function styleDecl(style: string | undefined, key: string): string | undefined {
  for (const decl of (style ?? "").split(";")) {
    const colon = decl.indexOf(":");
    if (colon >= 0 && decl.slice(0, colon).trim().toLowerCase() === key) {
      return decl.slice(colon + 1).replace(/\s*!important\s*$/i, "");
    }
  }
  return undefined;
}

function opacityValue(v: string | undefined, fallback: number): number {
  if (v === undefined) return fallback;
  const n = parseFloat(v);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(1, Math.max(0, v.trim().endsWith("%") ? n / 100 : n));
}

function numbers(v: string | undefined): number[] {
  const out: number[] = [];
  for (const m of v?.match(/[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?/g) ?? []) {
    const n = Number(m);
    // SVG stops parsing a number list at the first error; a non-finite or overflowing value
    // counts as one so later values don't shift into the wrong slot of an x/y pair.
    if (!Number.isFinite(n) || Math.abs(n) > MAX_COORD) break;
    out.push(n);
  }
  return out;
}

/** CSS px per unit (CSS Values §6.2: 96 px to the inch). */
const PX_PER: Record<string, number> = {
  px: 1,
  in: 96,
  cm: 96 / 2.54,
  mm: 96 / 25.4,
  q: 96 / 101.6,
  pt: 96 / 72,
  pc: 16,
};

/** The root's width or height with no viewBox: user units are then CSS px, so a browser lays a
 *  physical unit out at 96 px to the inch and the artboard must be that size too, or it crops the
 *  drawing. Rounded as a save writes it. Anything else is read as before. */
function rootLength(v: string | undefined): number {
  const m = /^\s*([-+]?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?)\s*(px|in|cm|mm|q|pt|pc)\s*$/i.exec(
    v ?? "",
  );
  if (!m) return num(v, NaN);
  const n = Number(fmt(Number(m[1]) * PX_PER[m[2].toLowerCase()]));
  return Number.isFinite(n) && Math.abs(n) <= MAX_COORD ? n : NaN;
}

export function parseSvg(src: string): ParseResult {
  const root = parseXml(src);
  if (root.name !== "svg" && root.name !== "svg:svg") throw new SvgError("Not an SVG file");

  const dropped: string[] = [];
  const drop = (label: string) => {
    if (!dropped.includes(label)) dropped.push(label);
  };
  /** A shape's length (reviews L11/L12): `num`, reporting what it silently misreads — a CSS unit
   *  or percentage read as user units, and a value out of range read as the fallback. Not for the
   *  root's width/height, whose units are ordinary beside a viewBox. */
  const len = (v: string | undefined, fallback: number): number => {
    if (v !== undefined) {
      const t = v.trim();
      if (/[a-z%]$/i.test(t) && !/px$/i.test(t)) drop("lengths in CSS units");
      const n = parseFloat(t);
      if (Number.isFinite(n) && Math.abs(n) > MAX_COORD) drop("invalid coordinates");
    }
    return num(v, fallback);
  };
  let next = 1;
  const newId = () => idFor(next++);
  const servers = collectServers(root);
  /** Paints still to resolve, keyed by the style object `style()` built for that shape — every
   *  shape case passes its style through unchanged, so `convert` can find them afterwards. */
  const pending = new WeakMap<
    Style,
    { fill?: { ref: Ref; o: number }; stroke?: { ref: Ref; o: number } }
  >();

  /** Presentation attributes, overridden by inline style declarations. */
  function props(el: XmlElement): Partial<Record<(typeof PROPS)[number], string>> {
    const out: Partial<Record<(typeof PROPS)[number], string>> = {};
    for (const p of PROPS) if (el.attrs[p] !== undefined) out[p] = el.attrs[p];
    for (const decl of (el.attrs.style ?? "").split(";")) {
      const colon = decl.indexOf(":");
      if (colon < 0) continue;
      // CSS property names are case-insensitive. A value that does not parse must not replace a
      // presentation attribute that did: `paint` treats a miss as "inherit", and the attribute is
      // already gone by then. `!important` is not part of the value.
      const key = decl.slice(0, colon).trim().toLowerCase();
      if (!(PROPS as readonly string[]).includes(key)) continue;
      const value = decl
        .slice(colon + 1)
        .trim()
        .replace(/\s*!important\s*$/i, "")
        .trim();
      if ((key === "fill" || key === "stroke" || key === "color") && parseColor(value) === null) {
        // A browser would draw this declaration over the attribute; we can't.
        if (isUnsupportedColour(value)) drop("unsupported colours");
        continue;
      }
      out[key as (typeof PROPS)[number]] = value;
    }
    const plain = (v: string, ok: readonly string[]) =>
      ok.includes(v.trim().replace(/\s+/g, " ").toLowerCase());
    for (const u of UNREPRESENTABLE) {
      const v = el.attrs[u.key];
      if (v !== undefined && !plain(v, u.plain)) drop(u.label);
    }
    for (const decl of (el.attrs.style ?? "").split(";")) {
      const colon = decl.indexOf(":");
      if (colon < 0) continue;
      const key = decl.slice(0, colon).trim().toLowerCase();
      const u = key === "transform" ? CSS_TRANSFORM : UNREPRESENTABLE.find((x) => x.key === key);
      const value = decl.slice(colon + 1).replace(/\s*!important\s*$/i, "");
      if (u && !plain(value, u.plain)) drop(u.label);
    }
    if (el.attrs.class !== undefined) drop("CSS classes");
    if (out.filter && out.filter !== "none") drop("filters");
    if ((out["clip-path"] && out["clip-path"] !== "none") || (out.mask && out.mask !== "none")) {
      drop("clipping/masks");
    }
    return out;
  }

  function paint(value: string | undefined, current: InheritedPaint): InheritedPaint {
    if (value === undefined) return current;
    const c = parseColor(value);
    if (c === null) {
      if (isUnsupportedColour(value)) drop("unsupported colours");
      return current;
    }
    if (c.kind === "none") return null;
    if (c.kind === "url") {
      const fb = c.fallback;
      return {
        ref: c.id,
        fallback: fb && fb.kind === "color" ? { color: fb.color, opacity: fb.alpha } : null,
      };
    }
    if (c.kind === "unsupported") {
      drop("external paint references");
      return null;
    }
    return { color: c.color, opacity: c.alpha };
  }

  function inherit(parent: Inherited, p: ReturnType<typeof props>): Inherited {
    const cap = p["stroke-linecap"];
    const join = p["stroke-linejoin"];
    const own = p.color !== undefined ? parseColor(p.color) : null;
    if (p.color !== undefined && own === null && isUnsupportedColour(p.color)) {
      drop("unsupported colours");
    }
    const color = own?.kind === "color" ? p.color! : parent.color;
    // `currentColor` is this element's `color`, resolved here where the inherited value is known.
    const current = (v: string | undefined) =>
      v !== undefined && v.trim().toLowerCase() === "currentcolor" ? color : v;
    return {
      color,
      fill: paint(current(p.fill), parent.fill),
      fillOpacity: opacityValue(p["fill-opacity"], parent.fillOpacity),
      stroke: paint(current(p.stroke), parent.stroke),
      strokeOpacity: opacityValue(p["stroke-opacity"], parent.strokeOpacity),
      strokeWidth: Math.max(0, len(p["stroke-width"], parent.strokeWidth)),
      cap: cap && CAPS.includes(cap) ? (cap as LineCap) : parent.cap,
      join: join && JOINS.includes(join) ? (join as LineJoin) : parent.join,
      miterLimit: miterLimitValue(p["stroke-miterlimit"], parent.miterLimit),
    };
  }

  function style(inh: Inherited, opacity: number): Style {
    const flat = (p: InheritedPaint, o: number): Paint | null =>
      p && !isRef(p) ? { color: p.color, opacity: p.opacity * o } : null;
    const st: Style = {
      fill: flat(inh.fill, inh.fillOpacity),
      stroke: flat(inh.stroke, inh.strokeOpacity),
      strokeWidth: inh.strokeWidth,
      cap: inh.cap,
      join: inh.join,
      opacity,
      ...(inh.miterLimit !== DEFAULT_MITER_LIMIT ? { miterLimit: inh.miterLimit } : {}),
    };
    const refs: { fill?: { ref: Ref; o: number }; stroke?: { ref: Ref; o: number } } = {};
    if (isRef(inh.fill)) refs.fill = { ref: inh.fill, o: inh.fillOpacity };
    if (isRef(inh.stroke)) refs.stroke = { ref: inh.stroke, o: inh.strokeOpacity };
    if (refs.fill || refs.stroke) pending.set(st, refs);
    return st;
  }

  function children(el: XmlElement, inh: Inherited): Node[] {
    const out: Node[] = [];
    for (const child of el.children) {
      const n = convert(child, inh);
      if (n) out.push(n);
    }
    return out;
  }

  function pathNode(
    subpaths: Subpath[],
    id: string,
    name: string | undefined,
    transform: Mat,
    st: Style,
  ): Node | null {
    // A 1-node subpath draws nothing, and no edit may leave one (invariant 30, review L13).
    const kept = subpaths.filter((sp) => sp.nodes.length >= 2);
    if (kept.length === 0) return null;
    // Numbers are range-checked one by one as they are read, but relative steps can still add up
    // past the limit (review L12); a coordinate that big overflows on the way back out.
    const big = (v: Vec | null) =>
      v !== null && !(Math.abs(v.x) <= MAX_COORD && Math.abs(v.y) <= MAX_COORD);
    if (kept.some((sp) => sp.nodes.some((n) => big(n.p) || big(n.in) || big(n.out)))) {
      drop("invalid coordinates");
      return null;
    }
    return { kind: "path", id, name, transform, style: st, subpaths: kept };
  }

  /** Spec M9 §4: a node's own `display`/`visibility`, and the two spellings of locked. `props`
   *  reads the element's own attributes and its `style` attribute, never the inherited value, so a
   *  hidden group marks itself and its children stay ordinary — which is what makes the group
   *  round-trip as one `display="none"` rather than one per descendant. */
  const keyword = (v: string | undefined) => (v ?? "").trim().toLowerCase();
  /** `collapse` hides an SVG element exactly as `hidden` does. */
  const invisible = (v: string | undefined) => ["hidden", "collapse"].includes(keyword(v));

  function flagsOf(el: XmlElement, p: ReturnType<typeof props>) {
    const hidden = keyword(p.display) === "none" || invisible(p.visibility);
    const locked =
      el.attrs["data-sv-locked"] !== undefined || el.attrs["sodipodi:insensitive"] === "true";
    return { hidden, locked };
  }

  /** SVG lets a descendant override an inherited `visibility`; our one flag per node cannot say
   *  that, so we report it rather than change the picture silently. */
  function hasVisibleDescendant(el: XmlElement): boolean {
    return el.children.some(
      (c) => keyword(props(c).visibility) === "visible" || hasVisibleDescendant(c),
    );
  }

  /** Spec M15 §4: a `url()` fill/stroke resolves against the shape it paints, in that shape's own
   *  (pre-transform) box — never the group that inherited it, and never the document's. */
  function resolveRef(r: { ref: Ref; o: number }, shape: Shape): Fill | null {
    const res = resolveServer(servers, r.ref.ref);
    if (res.kind === "missing") {
      if (r.ref.fallback) return { ...r.ref.fallback, opacity: r.ref.fallback.opacity * r.o };
      drop("missing paint references");
      return null;
    }
    if (res.kind === "drop") {
      drop(res.label);
      return null;
    }
    if (res.g.stops.some((s) => s.unsupported)) drop("unsupported colours");
    // The geometric box in the shape's own space: `nodeBounds` applies the node's own transform,
    // so hand it the shape with an identity one.
    const box = nodeBounds({ ...shape, transform: IDENTITY }, IDENTITY);
    const folded =
      res.kind === "radial"
        ? foldRadial(res.g, box, { w, h }, r.o)
        : foldLinear(res.g, box, { w, h }, r.o);
    if (folded.kind === "drop") {
      drop(folded.label);
      return null;
    }
    return folded.fill;
  }

  function convert(el: XmlElement, inh: Inherited): Node | null {
    const node = convertNode(el, inh);
    if (!node) return null;
    let resolved = node;
    if (node.kind !== "group") {
      const refs = pending.get(node.style);
      if (refs) {
        resolved = {
          ...node,
          style: {
            ...node.style,
            ...(refs.fill ? { fill: resolveRef(refs.fill, node) } : {}),
            ...(refs.stroke ? { stroke: resolveRef(refs.stroke, node) } : {}),
          },
        };
      }
    }
    const p = props(el);
    const { hidden, locked } = flagsOf(el, p);
    // `visibility` can be overridden by a descendant; `display: none` cannot. Reporting the latter
    // tells the user content was dropped when the picture was already right. A `style` value counts
    // the same as the attribute — that is the case the report exists for.
    if (keyword(p.display) !== "none" && invisible(p.visibility) && hasVisibleDescendant(el)) {
      drop("nested visibility override");
    }
    if (!hidden && !locked) return resolved;
    return {
      ...resolved,
      ...(hidden ? { hidden: true as const } : {}),
      ...(locked ? { locked: true as const } : {}),
    };
  }

  function convertNode(el: XmlElement, inh: Inherited): Node | null {
    const name = el.name.startsWith("svg:") ? el.name.slice(4) : el.name;
    if (name.includes(":") || SILENT.has(name)) return null;
    if (name === "style") {
      drop("CSS stylesheets");
      return null;
    }
    const p = props(el);
    const i2 = inherit(inh, p);
    const opacity = opacityValue(p.opacity, 1);
    let transform = parseTransform(el.attrs.transform ?? "");
    const label = el.attrs["data-sv-name"] ?? el.attrs["inkscape:label"];
    const a = el.attrs;

    switch (name) {
      case "g":
      case "a":
      case "svg": {
        if (name === "svg") {
          transform = multiply(transform, translate(len(a.x, 0), len(a.y, 0)));
          if (a.viewBox !== undefined) drop("nested viewBox scaling");
          // A sized viewport clips what it holds unless its overflow is visible (review L22).
          const overflow = (styleDecl(a.style, "overflow") ?? a.overflow ?? "hidden").trim();
          if (
            (a.width !== undefined || a.height !== undefined) &&
            !/^(visible|auto)$/i.test(overflow)
          ) {
            drop("nested viewport clipping");
          }
        }
        // Allocate the group id before its children so ids follow document order.
        const id = newId();
        const kids = children(el, i2);
        if (kids.length === 0) return null;
        return { kind: "group", id, name: label, transform, opacity, children: kids };
      }
      case "switch": {
        // A browser renders only the first child whose conditions pass (review M13): Illustrator
        // and draw.io put the whole drawing in one, after an alternative for their own
        // extensions. We support no extension, so any `requiredExtensions` fails — an empty one
        // too, per the spec — while `requiredFeatures` passes (SVG 2) and `systemLanguage` is
        // taken as passing. The skipped alternatives are not content, so nothing is reported.
        const id = newId();
        const pick = el.children.find((c) => c.attrs.requiredExtensions === undefined);
        const kid = pick ? convert(pick, i2) : null;
        if (!kid) return null;
        return { kind: "group", id, name: label, transform, opacity, children: [kid] };
      }
      case "rect": {
        const w = len(a.width, 0);
        const h = len(a.height, 0);
        if (w <= 0 || h <= 0) return null;
        let rx = a.rx !== undefined ? len(a.rx, 0) : a.ry !== undefined ? len(a.ry, 0) : 0;
        let ry = a.ry !== undefined ? len(a.ry, 0) : rx;
        rx = Math.min(Math.max(0, rx), w / 2);
        ry = Math.min(Math.max(0, ry), h / 2);
        const x = len(a.x, 0);
        const y = len(a.y, 0);
        const st = style(i2, opacity);
        // Review M2 (2026-10-17): rx and a side round separately on save, so a rect at its full
        // radius can read back with rx a hair over the clamped ry. Within the writer's 1e-6 they
        // are one radius, not an elliptical corner.
        if (Math.abs(rx - ry) <= 1e-6) {
          const r = Math.min(rx, ry);
          return {
            kind: "rect",
            id: newId(),
            name: label,
            transform,
            style: st,
            x,
            y,
            w,
            h,
            rx: r,
          };
        }
        return pathNode([rectPath(x, y, w, h, rx, ry)], newId(), label, transform, st);
      }
      case "circle":
      case "ellipse": {
        const rx = name === "circle" ? len(a.r, 0) : len(a.rx, 0);
        const ry = name === "circle" ? rx : len(a.ry, 0);
        if (rx <= 0 || ry <= 0) return null;
        return {
          kind: "ellipse",
          id: newId(),
          name: label,
          transform,
          style: style(i2, opacity),
          cx: len(a.cx, 0),
          cy: len(a.cy, 0),
          rx,
          ry,
        };
      }
      case "line": {
        const corner = (x: number, y: number) => ({
          p: { x, y },
          in: null,
          out: null,
          type: "corner" as const,
        });
        const sp: Subpath = {
          closed: false,
          nodes: [corner(len(a.x1, 0), len(a.y1, 0)), corner(len(a.x2, 0), len(a.y2, 0))],
        };
        return pathNode([sp], newId(), label, transform, style(i2, opacity));
      }
      case "polyline":
      case "polygon": {
        const n = numbers(a.points);
        const nodes = [];
        for (let i = 0; i + 1 < n.length; i += 2) {
          nodes.push({ p: { x: n[i], y: n[i + 1] }, in: null, out: null, type: "corner" as const });
        }
        // A closing point that repeats the first is the one `Z` makes implicit; a path's `Z`
        // already merges it, and a polygon must too, or a reload would drop it (review L13).
        const [first, last] = [nodes[0], nodes[nodes.length - 1]];
        if (
          name === "polygon" &&
          nodes.length > 2 &&
          Math.abs(first.p.x - last.p.x) <= 1e-6 &&
          Math.abs(first.p.y - last.p.y) <= 1e-6
        ) {
          nodes.pop();
        }
        const sp: Subpath = { closed: name === "polygon", nodes };
        return pathNode([sp], newId(), label, transform, style(i2, opacity));
      }
      case "path": {
        // An intact polygon of ours comes back live; anything else stays a path (spec M2c §7.2).
        // An attribute that doesn't validate is reported: Save would write it away. A valid one
        // whose outline no longer matches is stale — the `d` was reshaped elsewhere — and quietly
        // left behind, since the drawing it would restore is no longer the file's.
        const poly =
          a["data-sv-polygon"] !== undefined ? parsePolygonAttr(a["data-sv-polygon"]) : null;
        if (a["data-sv-polygon"] !== undefined && !poly) drop("unreadable polygon data");
        if (poly && outlineMatches(a.d ?? "", poly)) {
          return {
            kind: "polygon",
            id: newId(),
            name: label,
            transform,
            style: style(i2, opacity),
            ...poly,
          };
        }
        let subpaths = parsePathData(a.d ?? "", () => drop("invalid coordinates"));
        if (a["data-sv-nodes"] !== undefined)
          subpaths = applyNodeTypes(subpaths, a["data-sv-nodes"]);
        const node = pathNode(subpaths, newId(), label, transform, style(i2, opacity));
        // Spec M10 §7: the file's `d` is authoritative — unlike a polygon, a title is NOT
        // regenerated to validate it, because regenerating needs a font that may be missing.
        // A malformed attribute leaves an ordinary path; the artwork is never lost, but the text
        // is, on the next save, so it is reported.
        if (node && a["data-sv-text"] !== undefined) {
          const opts = parseTextOpts(a["data-sv-text-opts"] ?? "");
          const text = a["data-sv-text"];
          // Past the cap it stays ordinary artwork: only re-typeability is lost, and a 200 KB
          // string would outline hundreds of thousands of glyphs on the next keystroke.
          if (!opts || [...text].length > MAX_TEXT_LENGTH) drop("unreadable title data");
          else {
            (node as PathShape).text = {
              ...opts,
              text,
              font: a["data-sv-font"] ?? "",
              overrides: parseOverrides(a["data-sv-text-chars"] ?? "", [...text].length),
            };
          }
        }
        return node;
      }
      default:
        drop(`<${name}>`);
        return null;
    }
  }

  // ----- artboard -----
  const vbAttr = root.attrs.viewBox;
  const vb = numbers(vbAttr);
  const vbOk =
    vb.length === 4 &&
    Number.isFinite(vb[0]) &&
    Number.isFinite(vb[1]) &&
    isValidArtboardSize(vb[2]) &&
    isValidArtboardSize(vb[3]);
  if (vbAttr !== undefined && !vbOk) drop("invalid artboard size");

  let minX = 0;
  let minY = 0;
  let w: number;
  let h: number;
  if (vbOk) {
    [minX, minY, w, h] = vb;
  } else {
    const wAttr = root.attrs.width;
    const hAttr = root.attrs.height;
    const wNum = rootLength(wAttr);
    const hNum = rootLength(hAttr);
    const whOk = isValidArtboardSize(wNum) && isValidArtboardSize(hNum);
    if (!whOk && (wAttr !== undefined || hAttr !== undefined)) drop("invalid artboard size");
    w = whOk ? wNum : 300;
    h = whOk ? hNum : 150;
  }
  const rootMat = translate(-minX, -minY);
  const place = (n: Node): Node =>
    isIdentity(rootMat) ? n : { ...n, transform: multiply(rootMat, n.transform) };

  const rootProps = props(root);
  // `opacity` doesn't inherit, so the root's own is read for nothing (review L19, 2026-10-17).
  if (opacityValue(rootProps.opacity, 1) < 1) drop("document opacity");
  // A hidden root draws nothing, and a root transform (SVG 2) moves the whole viewport; neither
  // has a place in the model, so both are reported rather than applied or ignored.
  if (keyword(rootProps.display) === "none" || invisible(rootProps.visibility)) {
    drop("document visibility");
  }
  if (!isIdentity(parseTransform(root.attrs.transform ?? ""))) drop("document transform");
  const rootInh = inherit(ROOT_INHERITED, rootProps);
  const layers: Layer[] = [];
  let background: Paint | null = null;

  const isRendering = (el: XmlElement) =>
    !el.name.includes(":") && !SILENT.has(el.name) && el.name !== "style";
  const ownFormat = root.children.some(
    (c) => c.name === "g" && c.attrs["data-sv-layer"] !== undefined,
  );
  const topLevel = root.children.filter(isRendering);
  const allGroups = topLevel.length > 0 && topLevel.every((c) => c.name === "g");

  const makeLayer = (el: XmlElement, index: number): Layer => {
    const p = props(el);
    const id = newId();
    const inh = inherit(rootInh, p);
    let kids = children(el, inh);
    const t = parseTransform(el.attrs.transform ?? "");
    const opacity = opacityValue(p.opacity, 1);
    // Our own export writes neither, but another editor may add them (review M11).
    if (kids.length > 0 && (!isIdentity(t) || opacity !== 1)) {
      kids = [{ kind: "group", id: newId(), transform: t, opacity, children: kids }];
    }
    if (keyword(p.display) !== "none" && invisible(p.visibility) && hasVisibleDescendant(el)) {
      drop("nested visibility override");
    }
    return {
      id,
      name:
        el.attrs["data-sv-name"] ??
        el.attrs["inkscape:label"] ??
        el.attrs.id ??
        `Layer ${index + 1}`,
      visible: keyword(p.display) !== "none" && !invisible(p.visibility),
      locked:
        el.attrs["data-sv-locked"] !== undefined || el.attrs["sodipodi:insensitive"] === "true",
      children: kids.map(place),
    };
  };

  if (ownFormat || allGroups) {
    for (const el of root.children) {
      // Styles/classes on skipped top-level elements are still reported via props() in convert().
      if (ownFormat && el.name === "rect" && el.attrs["data-sv-background"] !== undefined) {
        const bp = props(el);
        const fill = paint(bp.fill, null);
        if (isRef(fill)) drop("background gradients");
        background =
          fill && !isRef(fill)
            ? { color: fill.color, opacity: fill.opacity * opacityValue(bp["fill-opacity"], 1) }
            : null;
        continue;
      }
      if (el.name === "g" && (!ownFormat || el.attrs["data-sv-layer"] !== undefined)) {
        layers.push(makeLayer(el, layers.length));
        continue;
      }
      if (el.name === "style") drop("CSS stylesheets");
      const n = isRendering(el) ? convert(el, rootInh) : null;
      if (n) {
        if (layers.length === 0) {
          layers.push({ id: newId(), name: "Layer 1", visible: true, locked: false, children: [] });
        }
        const last = layers[layers.length - 1];
        last.children = [...last.children, place(n)];
      }
    }
  } else {
    const id = newId();
    layers.push({
      id,
      name: "Layer 1",
      visible: true,
      locked: false,
      children: children(root, rootInh).map(place),
    });
  }

  if (layers.length === 0) {
    layers.push({ id: newId(), name: "Layer 1", visible: true, locked: false, children: [] });
  }

  // A stylesheet applies wherever it sits, including inside `<defs>` and the other elements the
  // walk above skips without looking in.
  const hasStyle = (el: XmlElement): boolean =>
    el.name === "style" || el.name === "svg:style" || el.children.some(hasStyle);
  if (hasStyle(root)) drop("CSS stylesheets");

  return {
    doc: { version: DOC_VERSION, artboard: { w, h, background }, layers, nextId: next },
    dropped,
    native: isNativeFormat(root),
  };
}
