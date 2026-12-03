/**
 * The Plurimath call made by src/extension/workers/plurimath-worker.ts.
 *
 * The worker is bundled as CommonJS and loads the package with
 * `require("@plurimath/plurimath").default`, then converts with
 * `new Plurimath(expr, format).toMathml()`, where format is "asciimath" or
 * "latex". These tests make the same call, so a Plurimath release that changes
 * the CommonJS entry, the default export or the compat class fails here
 * rather than in the description preview.
 */
import { createRequire } from "node:module";
import * as fs from "node:fs";
import * as path from "node:path";
import { describe, expect, test } from "vitest";

const require = createRequire(import.meta.url);

type PlurimathCtor = new (expr: string, format: "asciimath" | "latex") => { toMathml(): string };
const Plurimath = require("@plurimath/plurimath").default as PlurimathCtor;

const FIXTURES = path.resolve(__dirname, "../../test-fixtures/asciimath");

function fixtureFormulas(): string[] {
  const formulas = new Set<string>();
  for (const name of fs.readdirSync(FIXTURES).filter((n) => n.endsWith("-examples.json")).sort()) {
    const data = JSON.parse(fs.readFileSync(path.join(FIXTURES, name), "utf8")) as { examples: { raw: string }[] };
    for (const e of data.examples) formulas.add(e.raw);
  }
  return [...formulas];
}

describe("Plurimath conversion as the worker calls it", () => {
  test("the CommonJS entry has a default export that is a constructor", () => {
    expect(typeof Plurimath).toBe("function");
  });

  test("AsciiMath converts to MathML", () => {
    const mathml = new Plurimath("x^2", "asciimath").toMathml();
    expect(mathml).toContain('<math xmlns="http://www.w3.org/1998/Math/MathML"');
    expect(mathml).toMatch(/<msup>\s*<mi>x<\/mi>\s*<mn>2<\/mn>\s*<\/msup>/);
  });

  test("LaTeX converts to MathML", () => {
    const mathml = new Plurimath("\\frac{1}{2}", "latex").toMathml();
    expect(mathml).toMatch(/<mfrac>\s*<mn>1<\/mn>\s*<mn>2<\/mn>\s*<\/mfrac>/);
  });

  test("every formula of test-fixtures/asciimath converts", () => {
    const formulas = fixtureFormulas();
    expect(formulas.length).toBeGreaterThan(0);
    const failed: string[] = [];
    for (const f of formulas) {
      try {
        if (!new Plurimath(f, "asciimath").toMathml().includes("<math")) failed.push(f);
      } catch {
        failed.push(f);
      }
    }
    expect(failed).toEqual([]);
  });
});
