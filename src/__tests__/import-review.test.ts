import { describe, expect, it } from "vitest";
import { parseXml } from "../svg/xml";

/** Review findings on the importer (2026-11-14). */

describe("xml entities", () => {
  it("never resolves an entity name through Object's prototype", () => {
    const el = parseXml('<svg a="&constructor;" b="&toString;"/>');
    expect(el.attrs.a).toBe("&constructor;");
    expect(el.attrs.b).toBe("&toString;");
  });
});
