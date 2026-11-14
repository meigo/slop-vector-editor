import { describe, expect, it } from "vitest";
import { parseSvg } from "../svg/parse";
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
