import { describe, expect, it } from "vitest";
import { parseSvg } from "../svg/parse";
import { serializeDoc } from "../svg/serialize";
import { parseXml } from "../svg/xml";

/** Review findings on the importer (2026-11-14). */

describe("xml entities", () => {
  it("never resolves an entity name through Object's prototype", () => {
    const el = parseXml('<svg a="&constructor;" b="&toString;"/>');
    expect(el.attrs.a).toBe("&constructor;");
    expect(el.attrs.b).toBe("&toString;");
  });
});

const svg = (body: string, root = 'width="100" height="100"') =>
  `<svg xmlns="http://www.w3.org/2000/svg" ${root}>${body}</svg>`;

describe("unreadable title and polygon data", () => {
  const d = "M0 0 L10 0 L10 10 Z";
  it("reports a data-sv-text whose options fail validation", () => {
    const r = parseSvg(svg(`<path d="${d}" data-sv-text="Hi" data-sv-text-opts="nonsense"/>`));
    expect(r.dropped).toContain("unreadable title data");
  });

  it("reports a title too long to keep its text", () => {
    const opts = "24 0 left 0 0 0 0 0"; // a valid set: `short` below keeps its text
    const short = parseSvg(
      svg(`<path d="${d}" data-sv-text="Hi" data-sv-font="x" data-sv-text-opts="${opts}"/>`),
    );
    const long = parseSvg(
      svg(
        `<path d="${d}" data-sv-text="${"a".repeat(2001)}" data-sv-font="x" data-sv-text-opts="${opts}"/>`,
      ),
    );
    expect(short.dropped).toEqual([]);
    expect(long.dropped).toContain("unreadable title data");
  });

  it("reports a data-sv-polygon that fails validation", () => {
    const r = parseSvg(svg(`<path d="${d}" data-sv-polygon="3 0 0.5 0 0 -1 5"/>`));
    expect(r.dropped).toContain("unreadable polygon data");
  });

  it("keeps a valid polygon attribute whose outline was edited elsewhere a quiet plain path", () => {
    const r = parseSvg(svg(`<path d="${d}" data-sv-polygon="3 0 0.5 0 0 5 5"/>`));
    expect(r.dropped).toEqual([]);
    expect(r.doc.layers[0].children[0].kind).toBe("path");
  });
});

describe("unsupported colours", () => {
  const rect = (attrs: string) => svg(`<rect width="5" height="5" ${attrs}/>`);
  it("reports a colour a browser draws but the importer can't read", () => {
    for (const attrs of [
      'fill="oklch(70% 0.1 200)"',
      'fill="lab(50 20 30)"',
      'stroke="color(display-p3 1 0 0)"',
      'fill="color-mix(in srgb, red, blue)"',
      'fill="var(--x, #f00)"',
      'fill="Canvas"',
      'fill="context-fill"',
      'style="fill: oklch(70% 0.1 200)"',
      'fill="#f00" style="fill: var(--x)"',
      'color="lch(50 30 20)" fill="currentColor"',
    ]) {
      expect(parseSvg(rect(attrs)).dropped, attrs).toContain("unsupported colours");
    }
  });

  it("reports an unsupported gradient stop colour", () => {
    const body =
      '<defs><linearGradient id="g"><stop offset="0" stop-color="oklch(70% 0.1 200)"/>' +
      '<stop offset="1" stop-color="#fff"/></linearGradient></defs>' +
      '<rect width="5" height="5" fill="url(#g)"/>';
    expect(parseSvg(svg(body)).dropped).toContain("unsupported colours");
  });

  it("stays quiet for values that draw as read: inherit, currentColor, none, and invalid ones", () => {
    for (const attrs of [
      'fill="inherit"',
      'fill="currentColor"',
      'fill="none"',
      'fill="unset"',
      'fill="bogus"',
      'fill="#12"',
      'style="fill: nonsense"',
    ]) {
      expect(parseSvg(rect(attrs)).dropped, attrs).toEqual([]);
    }
  });
});

describe("root and collapse visibility, root transform", () => {
  const rect = '<rect width="5" height="5"/>';
  it("reads visibility=collapse as hidden, on a shape and on a layer", () => {
    const shape = parseSvg(svg(`<rect width="5" height="5" visibility="collapse"/>`));
    expect(shape.doc.layers[0].children[0].hidden).toBe(true);
    const layer = parseSvg(svg(`<g style="visibility: collapse">${rect}</g>`));
    expect(layer.doc.layers[0].visible).toBe(false);
  });

  it("reports a hidden root rather than importing it visible", () => {
    for (const root of [
      'width="9" height="9" display="none"',
      'width="9" height="9" visibility="hidden"',
      'width="9" height="9" style="visibility: collapse"',
    ]) {
      expect(parseSvg(svg(rect, root)).dropped, root).toContain("document visibility");
    }
    expect(parseSvg(svg(rect, 'width="9" height="9" visibility="visible"')).dropped).toEqual([]);
  });

  it("reports a root transform", () => {
    expect(parseSvg(svg(rect, 'width="9" height="9" transform="scale(2)"')).dropped).toContain(
      "document transform",
    );
    expect(parseSvg(svg(rect, 'width="9" height="9" transform="translate(0 0)"')).dropped).toEqual(
      [],
    );
  });
});

describe("stylesheets", () => {
  it("reports a <style> inside <defs> or any other skipped element", () => {
    for (const body of [
      "<defs><style>.a{fill:red}</style></defs><rect width='5' height='5'/>",
      "<metadata><svg:style>.a{fill:red}</svg:style></metadata><rect width='5' height='5'/>",
    ]) {
      expect(parseSvg(svg(body)).dropped).toContain("CSS stylesheets");
    }
  });
});

describe("path data out of range", () => {
  it("reports a path cut short by a number past MAX_COORD or non-finite", () => {
    for (const d of ["M0 0 L10 10 L2e9 0 L5 5", "M0 0 L10 10 L1e999 0"]) {
      const r = parseSvg(svg(`<path d="${d}"/>`));
      expect(r.dropped).toContain("invalid coordinates");
    }
  });

  it("does not report a path cut short by a syntax error (a browser draws the same)", () => {
    expect(parseSvg(svg('<path d="M0 0 L10 10 L x"/>')).dropped).toEqual([]);
  });
});

describe("native means our own export, unchanged", () => {
  const own = serializeDoc(
    parseSvg(
      svg(
        '<defs><linearGradient id="g"><stop offset="0" stop-color="red"/><stop offset="1" stop-color="blue"/></linearGradient></defs>' +
          '<g><path d="M0 0 L5 5 L0 5 Z" fill="url(#g)"/><rect width="3" height="3"/><ellipse rx="2" ry="2"/></g>',
      ),
    ).doc,
  );

  it("keeps our own export native", () => {
    const r = parseSvg(own);
    expect(r.native).toBe(true);
    expect(r.dropped).toEqual([]);
  });

  it("is not native once another editor has added what Save would write away", () => {
    const edits: [string, string][] = [
      ["<title>", own.replace('data-sv-version="1">', 'data-sv-version="1"><title>Logo</title>')],
      ["<metadata>", own.replace('data-sv-version="1">', 'data-sv-version="1"><metadata/>')],
      ["an element id", own.replace("<path ", '<path id="path1" ')],
      [
        "sodipodi:namedview",
        own.replace('data-sv-version="1">', 'data-sv-version="1"><sodipodi:namedview/>'),
      ],
      ["a namespace declaration", own.replace("<svg ", '<svg xmlns:xlink="http://x" ')],
      ["an editor attribute", own.replace("<path ", '<path inkscape:path-effect="#e" ')],
      [
        "an unused gradient",
        own.replace(
          "<defs>",
          '<defs><linearGradient id="spare" gradientUnits="userSpaceOnUse" x1="0" y1="0" x2="1" y2="0"/>',
        ),
      ],
      ["text", own.replace("<path ", "hello<path ")],
      ["a newer version", own.replace('data-sv-version="1"', 'data-sv-version="2"')],
    ];
    for (const [what, text] of edits) {
      expect(text, what).not.toBe(own);
      expect(parseSvg(text).native, what).toBe(false);
    }
  });
});

describe("root size in physical units", () => {
  const size = (root: string) => {
    const a = parseSvg(svg("", root)).doc.artboard;
    return [a.w, a.h];
  };
  it("converts mm, cm, in, pt, pc and px to CSS px when there is no viewBox", () => {
    expect(size('width="1in" height="72pt"')).toEqual([96, 96]);
    expect(size('width="6pc" height="2.54cm"')).toEqual([96, 96]);
    expect(size('width="25.4mm" height="10px"')).toEqual([96, 10]);
    expect(size('width="25.4MM" height="10"')).toEqual([96, 10]);
  });

  it("leaves the units alone beside a viewBox", () => {
    expect(size('width="100mm" height="50mm" viewBox="0 0 100 50"')).toEqual([100, 50]);
  });
});
