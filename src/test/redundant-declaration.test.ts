import { EmptyFileSystem } from "langium";
import { validationHelper } from "langium/test";
import { describe, expect, test } from "vitest";
import { createExpressP11Services } from "../language/express-module.js";
import { ExpressP11Issues } from "../language/express-p11-validator.js";

/**
 * `redundant-declaration`: one name, two or more different declarations of one
 * kind in one schema's scope (ISO 10303-11:2004 10.1 b read per kind, clause 11;
 * project rulings 2026-12-03: each kind of declaration is its own name domain,
 * and a declaration is redundant if its name duplicates at least one other
 * declaration name of the same kind, in a short form as in a long form). The
 * cases mirror the `#guard`s of lean/ExpressSuite/Interfaces.lean.
 */
/** Fresh services per case: the helper's workspace keeps every earlier document, and same-named schemas would shadow each other. */
async function check(source: string) {
  const services = createExpressP11Services(EmptyFileSystem).ExpressP11;
  const { diagnostics, document } = await validationHelper(services)(source);
  expect(document.parseResult.parserErrors, "fixture must parse").toHaveLength(0);
  // The code of 0.8.0 and before is retired: every repeat within one kind is `redundant-declaration`.
  expect(diagnostics.filter((d) => d.code === "duplicate-interfaced-declaration")).toEqual([]);
  const found = diagnostics.filter((d) => d.code === ExpressP11Issues.RedundantDeclaration);
  expect(found.every((d) => d.severity === 1), "redundant-declaration is an error").toBe(true);
  return { found };
}

/** Zero-based line of the first occurrence of `text` in `source`. */
function lineOf(source: string, text: string): number {
  const index = source.indexOf(text);
  expect(index, `fixture contains ${text}`).toBeGreaterThanOrEqual(0);
  return source.slice(0, index).split("\n").length - 1;
}

describe("redundant-declaration", () => {
  test("reports the clash in the interfacing schema only, at each interface line (10.1 b)", async () => {
    const source = `
      SCHEMA Module_arm;
      ENTITY Assignment_object_relationship;
      END_ENTITY;
      END_SCHEMA;

      SCHEMA Ap_arm;
      ENTITY Assignment_object_relationship;
      END_ENTITY;
      ENTITY Other;
      END_ENTITY;
      END_SCHEMA;

      SCHEMA P400;
      USE FROM Ap_arm;
      USE FROM Module_arm;
      END_SCHEMA;
    `;
    const { found } = await check(source);
    expect(found).toHaveLength(2);
    expect(found.map((e) => e.range.start.line).sort()).toEqual([lineOf(source, "USE FROM Ap_arm"), lineOf(source, "USE FROM Module_arm")].sort());
    expect(found[0].message).toContain("ENTITY 'Assignment_object_relationship' is declared in Ap_arm and in Module_arm; both are visible in P400");
    expect(found[0].relatedInformation).toHaveLength(2);
  });

  test("counts one declaration reached by two routes once (10.1 b, second sentence)", async () => {
    const { found } = await check(`
      SCHEMA S1;
      ENTITY e;
      END_ENTITY;
      END_SCHEMA;

      SCHEMA S2;
      USE FROM S1;
      END_SCHEMA;

      SCHEMA S3;
      USE FROM S1;
      USE FROM S2;
      REFERENCE FROM S1 (e);
      END_SCHEMA;
    `);
    expect(found).toHaveLength(0);
  });

  test("does not chain REFERENCE (11.3)", async () => {
    const { found } = await check(`
      SCHEMA A;
      ENTITY x;
      END_ENTITY;
      END_SCHEMA;

      SCHEMA B;
      REFERENCE FROM A;
      END_SCHEMA;

      SCHEMA C;
      USE FROM B;
      ENTITY x;
      END_ENTITY;
      END_SCHEMA;

      SCHEMA D;
      REFERENCE FROM B;
      ENTITY x;
      END_ENTITY;
      END_SCHEMA;
    `);
    expect(found).toHaveLength(0);
  });

  test("a full REFERENCE FROM sees what the foreign schema use's (11.2)", async () => {
    const source = `
      SCHEMA A;
      ENTITY x;
      END_ENTITY;
      END_SCHEMA;

      SCHEMA B;
      USE FROM A;
      END_SCHEMA;

      SCHEMA C;
      REFERENCE FROM B;
      ENTITY x;
      END_ENTITY;
      END_SCHEMA;
    `;
    const { found } = await check(source);
    expect(found).toHaveLength(2);
    expect(found.map((e) => e.range.start.line).sort()).toEqual([lineOf(source, "REFERENCE FROM B"), lineOf(source, "ENTITY x;\n      END_ENTITY;\n      END_SCHEMA;\n    ")].sort());
  });

  test("honours explicit item lists", async () => {
    const { found } = await check(`
      SCHEMA A;
      ENTITY x;
      END_ENTITY;
      ENTITY y;
      END_ENTITY;
      END_SCHEMA;

      SCHEMA C;
      USE FROM A (y);
      REFERENCE FROM A (y);
      ENTITY x;
      END_ENTITY;
      END_SCHEMA;
    `);
    expect(found).toHaveLength(0);
  });

  test("a rename clashes under its effective name and frees the original", async () => {
    const clashing = `
      SCHEMA A;
      ENTITY x;
      END_ENTITY;
      END_SCHEMA;

      SCHEMA C;
      USE FROM A (x AS z);
      ENTITY z;
      END_ENTITY;
      END_SCHEMA;
    `;
    const { found } = await check(clashing);
    expect(found).toHaveLength(2);
    expect(found.map((e) => e.range.start.line).sort()).toEqual([lineOf(clashing, "x AS z"), lineOf(clashing, "ENTITY z")].sort());

    const free = await check(`
      SCHEMA A;
      ENTITY x;
      END_ENTITY;
      END_SCHEMA;

      SCHEMA C;
      USE FROM A (x AS z);
      ENTITY x;
      END_ENTITY;
      END_SCHEMA;
    `);
    expect(free.found).toHaveLength(0);
  });

  test("names are compared without regard to case, entity names included (ISO 10303-11:2004 7.1.2; ruling 2026-12-03)", async () => {
    const entities = await check(`
      SCHEMA A;
      ENTITY Mesh;
      END_ENTITY;
      END_SCHEMA;

      SCHEMA C;
      USE FROM A;
      ENTITY mesh;
      END_ENTITY;
      END_SCHEMA;
    `);
    expect(entities.found).toHaveLength(2);

    const types = await check(`
      SCHEMA A;
      TYPE cell = INTEGER;
      END_TYPE;
      END_SCHEMA;

      SCHEMA C;
      USE FROM A;
      TYPE Cell = REAL;
      END_TYPE;
      END_SCHEMA;
    `);
    expect(types.found).toHaveLength(2);
  });

  test("each kind is its own name domain: declarations of two kinds never clash (ruling 2026-12-03)", async () => {
    const kinds = await check(`
      SCHEMA A;
      TYPE foo = INTEGER;
      END_TYPE;
      FUNCTION foo : INTEGER;
        RETURN (1);
      END_FUNCTION;
      END_SCHEMA;

      SCHEMA C;
      USE FROM A;
      REFERENCE FROM A (foo);
      CONSTANT
        foo : INTEGER := 2;
      END_CONSTANT;
      ENTITY foo;
      END_ENTITY;
      RULE foo FOR (foo);
      WHERE
        wr1 : TRUE;
      END_RULE;
      END_SCHEMA;
    `);
    expect(kinds.found).toHaveLength(0);

    // Within one kind the name still repeats: two types foo, one of them interfaced.
    const types = await check(`
      SCHEMA A;
      TYPE foo = INTEGER;
      END_TYPE;
      END_SCHEMA;

      SCHEMA C;
      USE FROM A;
      TYPE Foo = REAL;
      END_TYPE;
      ENTITY foo;
      END_ENTITY;
      END_SCHEMA;
    `);
    expect(types.found).toHaveLength(2);
    expect(types.found[0].message).toContain("TYPE 'Foo' is declared in C and in A");
  });

  test("local duplicates of every kind are reported (replaces the entity-only check)", async () => {
    const { found } = await check(`
      SCHEMA S;
      CONSTANT
        c : INTEGER := 1;
        c : INTEGER := 2;
      END_CONSTANT;
      ENTITY e;
      END_ENTITY;
      ENTITY e;
      END_ENTITY;
      FUNCTION f : INTEGER;
        RETURN (1);
      END_FUNCTION;
      FUNCTION f : INTEGER;
        RETURN (2);
      END_FUNCTION;
      RULE r FOR (e);
      WHERE
        wr1 : TRUE;
      END_RULE;
      RULE r FOR (e);
      WHERE
        wr1 : TRUE;
      END_RULE;
      END_SCHEMA;
    `);
    const byIdentifier = new Map<string, number>();
    for (const error of found) {
      const identifier = (error.data as { identifier: string }).identifier;
      byIdentifier.set(identifier, (byIdentifier.get(identifier) ?? 0) + 1);
    }
    expect([...byIdentifier.entries()].sort()).toEqual([
      ["c", 2],
      ["e", 2],
      ["f", 2],
      ["r", 2],
    ]);
    expect(found.every((e) => String(e.message).includes("is declared more than once in S"))).toBe(true);
  });

  test("long form: repeats of one kind are redundant whatever their text; two kinds do not clash", async () => {
    const identical = await check(`
      SCHEMA x_lf;
      ENTITY a;
      END_ENTITY;
      ENTITY A;
      END_ENTITY;
      END_SCHEMA;
    `);
    expect(identical.found).toHaveLength(2);
    expect(identical.found[0].message).toBe(
      "ENTITY 'a' is declared more than once in x_lf; a declaration whose name repeats another declaration of the same kind is redundant."
    );

    // Different text, same kind: redundant too (the text is not compared).
    const differing = await check(`
      SCHEMA y_lf;
      ENTITY a;
        b : INTEGER;
      END_ENTITY;
      ENTITY A;
      END_ENTITY;
      FUNCTION f(x : INTEGER) : INTEGER;
        RETURN (x);
      END_FUNCTION;
      FUNCTION F(y : REAL) : REAL;
        RETURN (y + 1.0);
      END_FUNCTION;
      END_SCHEMA;
    `);
    expect(differing.found.map((w) => (w.data as { identifier: string }).identifier)).toEqual(["a", "a", "f", "f"]);

    const twoKinds = await check(`
      SCHEMA z_lf;
      ENTITY a;
      END_ENTITY;
      TYPE A = INTEGER;
      END_TYPE;
      END_SCHEMA;
    `);
    expect(twoKinds.found).toHaveLength(0);

    // Two entities and a type of one name: the entities are redundant, the type is alone in its domain.
    const mixed = await check(`
      SCHEMA w_lf;
      ENTITY a;
      END_ENTITY;
      ENTITY A;
      END_ENTITY;
      TYPE a = INTEGER;
      END_TYPE;
      END_SCHEMA;
    `);
    expect(mixed.found).toHaveLength(2);
    expect(mixed.found.every((w) => String(w.message).startsWith("ENTITY 'a'"))).toBe(true);
  });

  test("short form: a repeat of one kind is redundant too (ruling 2026-12-03)", async () => {
    const short = await check(`
      SCHEMA s;
      TYPE t = INTEGER;
      END_TYPE;
      TYPE T = REAL;
      END_TYPE;
      END_SCHEMA;
    `);
    expect(short.found).toHaveLength(2);
    expect(short.found[0].message).toBe(
      "TYPE 't' is declared more than once in s; a declaration whose name repeats another declaration of the same kind is redundant."
    );
  });

  test("interface cycles terminate and still propagate", async () => {
    const source = `
      SCHEMA A;
      USE FROM B;
      ENTITY a;
      END_ENTITY;
      END_SCHEMA;

      SCHEMA B;
      USE FROM A;
      ENTITY b;
      END_ENTITY;
      END_SCHEMA;

      SCHEMA C;
      USE FROM A;
      ENTITY b;
      END_ENTITY;
      END_SCHEMA;
    `;
    const { found } = await check(source);
    expect(found).toHaveLength(2);
    const schemaC = lineOf(source, "SCHEMA C;");
    expect(found.map((e) => e.range.start.line).sort()).toEqual([schemaC + 1, schemaC + 2]);
  });

  test("an unresolved interface reports nothing and does not throw", async () => {
    const { found } = await check(`
      SCHEMA C;
      USE FROM Nowhere;
      REFERENCE FROM Nowhere (gone AS here);
      ENTITY x;
      END_ENTITY;
      END_SCHEMA;
    `);
    expect(found).toHaveLength(0);
  });

  test("REFERENCE interfaces functions but not rules (clause 11)", async () => {
    const source = `
      SCHEMA A;
      ENTITY e;
      END_ENTITY;
      FUNCTION f : INTEGER;
        RETURN (1);
      END_FUNCTION;
      RULE r FOR (e);
      WHERE
        wr1 : TRUE;
      END_RULE;
      END_SCHEMA;

      SCHEMA B;
      REFERENCE FROM A;
      FUNCTION f : INTEGER; -- in B
        RETURN (2);
      END_FUNCTION;
      RULE r FOR (e); -- in B
      WHERE
        wr1 : TRUE;
      END_RULE;
      END_SCHEMA;
    `;
    const { found } = await check(source);
    expect(found).toHaveLength(2);
    expect(found.every((e) => String(e.message).includes("FUNCTION 'f'"))).toBe(true);
    expect(found.map((e) => e.range.start.line).sort()).toEqual([lineOf(source, "REFERENCE FROM A"), lineOf(source, "FUNCTION f : INTEGER; -- in B")].sort());
  });

  test("local duplicates of PROCEDURE and SUBTYPE_CONSTRAINT kinds", async () => {
    const procedures = await check(`
      SCHEMA P;
      PROCEDURE p;
      END_PROCEDURE;
      PROCEDURE p;
      END_PROCEDURE;
      END_SCHEMA;
    `);
    expect(procedures.found).toHaveLength(2);
    expect(String(procedures.found[0].message)).toContain("PROCEDURE 'p'");

    const constraints = await check(`
      SCHEMA S;
      ENTITY e;
      END_ENTITY;
      ENTITY a SUBTYPE OF (e);
      END_ENTITY;
      ENTITY b SUBTYPE OF (e);
      END_ENTITY;
      SUBTYPE_CONSTRAINT sc FOR e;
        ONEOF (a, b);
      END_SUBTYPE_CONSTRAINT;
      SUBTYPE_CONSTRAINT sc FOR e;
        ONEOF (a, b);
      END_SUBTYPE_CONSTRAINT;
      END_SCHEMA;
    `);
    expect(constraints.found).toHaveLength(2);
    expect(String(constraints.found[0].message)).toContain("SUBTYPE_CONSTRAINT 'sc'");
  });

  test("a chained rename is the original rename (11.3 EXAMPLE 2)", async () => {
    const clashing = `
      SCHEMA S1;
      ENTITY e1;
      END_ENTITY;
      END_SCHEMA;

      SCHEMA S2;
      USE FROM S1 (e1 AS e2);
      END_SCHEMA;

      SCHEMA S3;
      USE FROM S2 (e2);
      ENTITY e2;
      END_ENTITY;
      END_SCHEMA;
    `;
    const { found } = await check(clashing);
    expect(found).toHaveLength(2);
    expect(found.map((e) => e.range.start.line).sort()).toEqual([lineOf(clashing, "USE FROM S2 (e2)"), lineOf(clashing, "ENTITY e2")].sort());

    const free = await check(`
      SCHEMA S1;
      ENTITY e1;
      END_ENTITY;
      END_SCHEMA;

      SCHEMA S2;
      USE FROM S1 (e1 AS e2);
      END_SCHEMA;

      SCHEMA S3;
      USE FROM S2 (e2);
      ENTITY e1;
      END_ENTITY;
      END_SCHEMA;
    `);
    expect(free.found).toHaveLength(0);
  });

  test("three declarations of one name: one diagnostic per declaration, each naming all three", async () => {
    const source = `
      SCHEMA A;
      ENTITY x;
      END_ENTITY;
      END_SCHEMA;

      SCHEMA B;
      ENTITY x;
      END_ENTITY;
      END_SCHEMA;

      SCHEMA C;
      ENTITY x;
      END_ENTITY;
      END_SCHEMA;

      SCHEMA D;
      USE FROM A;
      USE FROM B;
      USE FROM C;
      END_SCHEMA;
    `;
    const { found } = await check(source);
    expect(found).toHaveLength(3);
    expect(found.map((e) => e.range.start.line).sort()).toEqual([lineOf(source, "USE FROM A"), lineOf(source, "USE FROM B"), lineOf(source, "USE FROM C")].sort());
    expect(found.every((e) => e.relatedInformation?.length === 3)).toBe(true);
    expect(String(found[0].message)).toContain("all are visible in D");
  });

  test("one declaration reached by USE and by REFERENCE counts once (11.3)", async () => {
    const { found } = await check(`
      SCHEMA A;
      ENTITY x;
      END_ENTITY;
      END_SCHEMA;

      SCHEMA B;
      USE FROM A;
      REFERENCE FROM A;
      END_SCHEMA;
    `);
    expect(found).toHaveLength(0);
  });

  test("a clash propagates to every schema whose scope holds both declarations", async () => {
    const source = `
      SCHEMA A;
      ENTITY x;
      END_ENTITY;
      END_SCHEMA;

      SCHEMA B;
      ENTITY x;
      END_ENTITY;
      END_SCHEMA;

      SCHEMA C;
      USE FROM A;
      USE FROM B;
      END_SCHEMA;

      SCHEMA D;
      USE FROM C;
      END_SCHEMA;

      SCHEMA R;
      REFERENCE FROM C;
      END_SCHEMA;

      SCHEMA L;
      USE FROM C (x);
      END_SCHEMA;
    `;
    const { found } = await check(source);
    // C: one diagnostic per interface line. D, R and L: both declarations
    // arrive through one specification (or one listed item), so one diagnostic
    // there, with both declarations in its related information.
    const at = (text: string) => found.filter((e) => e.range.start.line === lineOf(source, text));
    expect(at("USE FROM A")).toHaveLength(1);
    expect(at("USE FROM B")).toHaveLength(1);
    expect(at("USE FROM C;")).toHaveLength(1);
    expect(at("REFERENCE FROM C")).toHaveLength(1);
    expect(at("USE FROM C (x)")).toHaveLength(1);
    expect(found).toHaveLength(5);
    expect(found.every((e) => e.relatedInformation?.length === 2)).toBe(true);
    expect(String(at("REFERENCE FROM C")[0].message)).toContain("both are visible in R");
  });

  test("a rename onto a listed name clashes on the item line", async () => {
    const source = `
      SCHEMA A;
      ENTITY x;
      END_ENTITY;
      ENTITY y;
      END_ENTITY;
      END_SCHEMA;

      SCHEMA B;
      USE FROM A (x AS y, y);
      END_SCHEMA;

      SCHEMA R;
      REFERENCE FROM A (x AS y);
      ENTITY y; -- in R
      END_ENTITY;
      END_SCHEMA;
    `;
    const { found } = await check(source);
    const at = (text: string) => found.filter((e) => e.range.start.line === lineOf(source, text));
    expect(at("x AS y, y")).toHaveLength(2);
    expect(at("REFERENCE FROM A (x AS y)")).toHaveLength(1);
    expect(at("ENTITY y; -- in R")).toHaveLength(1);
    expect(found).toHaveLength(4);
  });

  test("an interface specification names the schema of its own document first", async () => {
    const services = createExpressP11Services(EmptyFileSystem).ExpressP11;
    const validate = validationHelper(services);
    const duplicates = (result: Awaited<ReturnType<typeof validate>>) =>
      result.diagnostics.filter((d) => d.code === ExpressP11Issues.RedundantDeclaration);
    const first = await validate(`
      SCHEMA A;
      ENTITY x;
      END_ENTITY;
      END_SCHEMA;

      SCHEMA B;
      USE FROM A;
      ENTITY x;
      END_ENTITY;
      END_SCHEMA;
    `);
    expect(duplicates(first)).toHaveLength(2);

    // A second document with its own schema A: its USE FROM A must bind here, not to the first A.
    const second = await validate(`
      SCHEMA A;
      ENTITY y;
      END_ENTITY;
      END_SCHEMA;

      SCHEMA C;
      USE FROM A;
      ENTITY y;
      END_ENTITY;
      END_SCHEMA;
    `);
    const clashes = duplicates(second);
    expect(clashes).toHaveLength(2);
    expect(clashes.every((d) => String(d.message).includes("'y'"))).toBe(true);
  });

  describe("implicitly interfaced declarations (11.4; ruling 2026-12-03)", () => {
    const schema = (name: string, body: string) => `SCHEMA ${name};\n${body}END_SCHEMA;\n`;
    const listed = "USE FROM foo (e_foo);\nUSE FROM bog (e_bog);\n";
    const typed = (e: string) => `TYPE bar = INTEGER;\nEND_TYPE;\nENTITY ${e};\n a : bar;\nEND_ENTITY;\n`;
    const supertyped = (e: string) => `ENTITY bar;\nEND_ENTITY;\nENTITY ${e} SUBTYPE OF (bar);\nEND_ENTITY;\n`;
    const calling = (e: string) =>
      `ENTITY ${e};\n a : INTEGER;\nWHERE\nwr1: bar(a) > 0;\nEND_ENTITY;\nFUNCTION bar(x : INTEGER) : INTEGER;\nRETURN (x);\nEND_FUNCTION;\n`;
    const constant = (e: string) => `CONSTANT\nbar : INTEGER := 1;\nEND_CONSTANT;\nENTITY ${e};\n a : INTEGER;\nWHERE\nwr1: a > bar;\nEND_ENTITY;\n`;
    const ruled = (e: string) => `ENTITY ${e};\nEND_ENTITY;\nRULE bar FOR (${e});\nWHERE\nwr1: SIZEOF(${e}) > 0;\nEND_RULE;\n`;

    test("two defined data types of one name, each implicitly interfaced, are reported at the schema name", async () => {
      const source = schema("foo", typed("e_foo")) + schema("bog", typed("e_bog")) + schema("c", listed);
      const { found } = await check(source);
      expect(found.map((d) => d.message)).toEqual([
        "TYPE 'bar' is declared in foo and in bog; both are visible in c, and a declaration whose name repeats another declaration of the same kind is redundant.",
      ]);
      expect(found[0].range.start.line).toBe(lineOf(source, "SCHEMA c;"));
    });

    test("two supertypes of one name, each implicitly interfaced, are reported", async () => {
      const { found } = await check(schema("foo", supertyped("e_foo")) + schema("bog", supertyped("e_bog")) + schema("c", listed));
      expect(found).toHaveLength(1);
      expect(found[0].message).toContain("ENTITY 'bar' is declared in foo and in bog");
    });

    test.each([
      ["functions", calling],
      ["constants", constant],
      ["rules", ruled],
    ])("implicitly interfaced %s of one name are not reported", async (_kind, body) => {
      const { found } = await check(schema("foo", body("e_foo")) + schema("bog", body("e_bog")) + schema("c", listed));
      expect(found).toEqual([]);
    });

    test("an implicitly interfaced declaration does not contend with a local or an interfaced one", async () => {
      const local = await check(schema("foo", supertyped("e_foo")) + schema("c", "USE FROM foo (e_foo);\nENTITY bar;\nEND_ENTITY;\n"));
      expect(local.found).toEqual([]);
      const interfaced = await check(
        schema("foo", supertyped("e_foo")) + schema("bog", "ENTITY bar;\nEND_ENTITY;\n") + schema("c", "USE FROM foo (e_foo);\nUSE FROM bog (bar);\n")
      );
      expect(interfaced.found).toEqual([]);
    });
  });
});
