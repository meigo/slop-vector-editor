// Exercise the real menus, keyboard and canvas with a deterministic document.
import assert from "node:assert/strict";
import { webkit } from "playwright";
import { createServer } from "vite";

const server = await createServer({ server: { port: 0, host: "127.0.0.1" }, logLevel: "error" });
await server.listen();
let browser;
try {
  browser = await webkit.launch();
  const page = await browser.newPage({ viewport: { width: 1280, height: 840 } });
  page.setDefaultTimeout(6000);
  const errors = [];
  page.on("pageerror", (err) => errors.push(err.message));
  await page.goto(server.resolvedUrls.local[0]);
  const canvas = page.getByLabel("Drawing canvas");
  await canvas.waitFor();
  await page.evaluate(async () => {
    const { app, setSelection, replaceDocument } = await import("/src/state/appState.svelte.ts");
    const { parseSvg } = await import("/src/svg/parse.ts");
    const { serializeDoc } = await import("/src/svg/serialize.ts");
    const { doc } = parseSvg(
      '<svg xmlns="http://www.w3.org/2000/svg" width="600" height="400"><rect x="50" y="50" width="150" height="100" fill="#00ff00" stroke="#000000" stroke-width="8"/><rect x="350" y="50" width="150" height="100" fill="#ff0000"/></svg>',
    );
    replaceDocument(doc, "Features.svg", null, true);
    setSelection([doc.layers[0].children[0].id]);
    window.editor = app;
    window.roundTrip = () => parseSvg(serializeDoc(app.doc));
  });
  const menu = async (name, item) => {
    await page.locator("header").getByRole("button", { name, exact: true }).click();
    await page.getByRole("menuitem", { name: item }).click();
  };
  await page.keyboard.press("i");
  await page.waitForFunction(() => window.editor.toolId === "eyedropper");
  const source = canvas.locator('rect[fill="#ff0000"]').first();
  await source.waitFor({ state: "visible" });
  const box = await source.boundingBox();
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await page.waitForFunction(
    () => window.editor.doc.layers[0].children[0].style.fill.color === "#ff0000",
  );
  console.log("Eyedropper sampled the second shape into the first");
  await page.keyboard.press("v");
  await page.keyboard.press("ArrowRight");
  await menu("Edit", /^Repeat transform/);
  await page.keyboard.press("Control+Shift+d");
  assert.equal(await page.evaluate(() => window.editor.doc.layers[0].children[0].transform[4]), 3);
  console.log("Repeat transformed the selection from the menu and the keyboard");
  await menu("Path", /^Offset path/);
  const dialog = page.getByRole("dialog", { name: "Offset path" });
  await dialog.getByRole("spinbutton").fill("-90");
  await dialog.getByText(/leaves no area/).waitFor();
  await dialog.getByRole("spinbutton").fill("12");
  await dialog.getByRole("button", { name: /miter/i }).click();
  await dialog.locator("svg path").nth(1).waitFor();
  await dialog.getByRole("button", { name: "Apply" }).click();
  assert.equal(await page.evaluate(() => window.editor.doc.layers[0].children.length), 3);
  console.log("Offset preview recovered from an empty inset and kept the source");
  await menu("Path", /^Stroke to path/);
  await page.waitForFunction(() => window.editor.doc.layers[0].children[0].kind === "group");
  const reloaded = await page.evaluate(() => window.roundTrip());
  assert.deepEqual(reloaded.dropped, []);
  assert.equal(reloaded.doc.layers[0].children[0].children[1].kind, "path");
  await page.keyboard.press("Control+z");
  assert.equal(await page.evaluate(() => window.editor.doc.layers[0].children[0].kind), "path");
  assert.deepEqual(errors, []);
  console.log("Stroke to path survived SVG reload and undid in one step");
} finally {
  await browser?.close();
  await server.close();
}
