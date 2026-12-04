import { AstUtils, EmptyFileSystem, isReference, URI } from "langium";
import { validationHelper } from "langium/test";
import { describe, expect, test } from "vitest";
import { createExpressP11Services } from "../language/express-module.js";
import { ExpressP11Issues } from "../language/express-p11-validator.js";
import { isExpressFile, isSchemaDefinition } from "../language/generated/ast.js";

const services = createExpressP11Services(EmptyFileSystem).ExpressP11;
const validate = validationHelper(services);

describe("full interface imports", () => {
  test("a named type resolves inside the ARM closure when an IR has the same name", async () => {
    const result = await validate(`
      SCHEMA measure_schema;
      TYPE measure_value = SELECT;
      END_TYPE;
      END_SCHEMA;

      SCHEMA Value_with_unit_arm;
      ENTITY Unit;
      END_ENTITY;
      TYPE measure_value = SELECT (Unit);
      END_TYPE;
      ENTITY Value_with_unit;
        unit : Unit;
      END_ENTITY;
      END_SCHEMA;

      SCHEMA Currency_arm;
      USE FROM Value_with_unit_arm;
      ENTITY Currency
        ABSTRACT SUPERTYPE
        SUBTYPE OF (Unit);
      END_ENTITY;
      ENTITY Currency_value
        SUBTYPE OF (Value_with_unit);
        value_component : measure_value;
        SELF\\Value_with_unit.unit : Currency;
      END_ENTITY;
      END_SCHEMA;
    `);

    const importDiagnostics = result.diagnostics.filter((diagnostic) =>
      diagnostic.code === ExpressP11Issues.ReferenceStatementMissing ||
      diagnostic.code === ExpressP11Issues.ReferenceStatementIncomplete
    );
    expect(importDiagnostics).toEqual([]);

    const root = result.document.parseResult.value;
    expect(isExpressFile(root)).toBe(true);
    if (!isExpressFile(root)) return;
    const currencySchema = root.schemas.find(
      (schema) => schema.name === "Currency_arm"
    );
    let measureValueTargetSchema: string | undefined;
    for (const node of AstUtils.streamAst(currencySchema!)) {
      for (const reference of AstUtils.streamReferences(node)) {
        if (reference.reference.$refText !== "measure_value") continue;
        if (!isReference(reference.reference)) continue;
        const target = reference.reference.ref;
        measureValueTargetSchema = target
          ? AstUtils.getContainerOfType(target, isSchemaDefinition)?.name
          : undefined;
      }
    }
    expect(measureValueTargetSchema).toBe("Value_with_unit_arm");
  });

  test("transitive ARM declarations do not require redundant direct imports", async () => {
    const result = await validate(`
      SCHEMA Elemental_geometric_shape_arm;
      ENTITY Axis_placement_3d;
      END_ENTITY;
      ENTITY Geometric_model;
      END_ENTITY;
      END_SCHEMA;

      SCHEMA Basic_geometry_arm;
      USE FROM Elemental_geometric_shape_arm;
      END_SCHEMA;

      SCHEMA Topologically_bounded_surface_arm;
      USE FROM Basic_geometry_arm;
      END_SCHEMA;

      SCHEMA Manifold_surface_arm;
      USE FROM Topologically_bounded_surface_arm;
      END_SCHEMA;

      SCHEMA Manifold_subsurface_arm;
      USE FROM Manifold_surface_arm;
      USE FROM Topologically_bounded_surface_arm;
      TYPE item = SELECT (Axis_placement_3d);
      END_TYPE;
      ENTITY Manifold_subsurface_model
        SUBTYPE OF (Geometric_model);
      END_ENTITY;
      END_SCHEMA;
    `);

    const importDiagnostics = result.diagnostics.filter((diagnostic) =>
      diagnostic.code === ExpressP11Issues.ReferenceStatementMissing ||
      diagnostic.code === ExpressP11Issues.ReferenceStatementIncomplete
    );
    expect(importDiagnostics).toEqual([]);
  });
});

/**
 * reference-statement-missing follows ISO 10303-11:2004 clause 11, as decided by
 * `reported_iff` in lean/ExpressSuite/Interfaces.lean (the same cases are `#guard`s
 * there): a reference to a declaration of another schema is reported exactly when no
 * interface specification makes it visible. Each schema is its own document, since
 * the check looks at references bound through the workspace index (issue 98).
 */
describe("reference-statement-missing follows clause 11 (issue 98)", () => {
  const T = `SCHEMA t;
CONSTANT tc : INTEGER := 1; END_CONSTANT;
ENTITY te; END_ENTITY;
FUNCTION tf (x : INTEGER) : INTEGER; RETURN (x); END_FUNCTION;
PROCEDURE tp (x : INTEGER); END_PROCEDURE;
END_SCHEMA;`;
  /** A schema with the given interface specifications that refers to te, tf, tc and tp, in that order. */
  const user = (name: string, specs: string): string => `SCHEMA ${name};
${specs}
RULE r FOR (te);
WHERE
  wr1: SIZEOF(te) = tc;
END_RULE;
FUNCTION g (x : INTEGER) : INTEGER;
  tp(x);
  RETURN (tf(x));
END_FUNCTION;
END_SCHEMA;`;

  /** The names the check reports in the last document, with the code's suffix: "missing" or "incomplete". */
  async function reported(...texts: string[]): Promise<string[]> {
    const services = createExpressP11Services(EmptyFileSystem).ExpressP11;
    const { LangiumDocuments, LangiumDocumentFactory, DocumentBuilder } = services.shared.workspace;
    const documents = texts.map((text, index) => {
      const document = LangiumDocumentFactory.fromString(text, URI.parse(`memory:///doc${index}.exp`));
      LangiumDocuments.addDocument(document);
      return document;
    });
    await DocumentBuilder.build(documents, { validation: true });
    const last = documents[documents.length - 1];
    expect(last.parseResult.parserErrors, "fixture must parse").toHaveLength(0);
    const names = (last.diagnostics ?? [])
      .filter((d) => d.code === ExpressP11Issues.ReferenceStatementMissing || d.code === ExpressP11Issues.ReferenceStatementIncomplete)
      .map((d) => `${(d.data as { resource: string }).resource} ${String(d.code).replace("reference-statement-", "")}`);
    return [...new Set(names)].sort();
  }

  test("no interface: every reference is reported, functions and procedures included", async () => {
    expect(await reported(T, user("s", ""))).toEqual(["tc missing", "te missing", "tf missing", "tp missing"]);
  });

  test("USE FROM t: the named data types only (11.1)", async () => {
    expect(await reported(T, user("s", "USE FROM t;"))).toEqual(["tc missing", "tf missing", "tp missing"]);
  });

  test("REFERENCE FROM t: everything (11.2)", async () => {
    expect(await reported(T, user("s", "REFERENCE FROM t;"))).toEqual([]);
  });

  test("listed items, one renamed", async () => {
    expect(await reported(T, user("s", "REFERENCE FROM t (tf AS g2, tc);\nUSE FROM t (te);"))).toEqual(["tp incomplete"]);
  });

  test("a schema named in another case interfaces nothing in a short form (the case rule)", async () => {
    expect(await reported(T, user("s", "REFERENCE FROM T;"))).toEqual(["tc missing", "te missing", "tf missing", "tp missing"]);
  });

  test("a full REFERENCE sees what the foreign schema use's, not what it reference's (11.2, 11.3)", async () => {
    expect(await reported(T, "SCHEMA u;\nUSE FROM t;\nEND_SCHEMA;", user("s", "REFERENCE FROM u;"))).toEqual(["tc missing", "tf missing", "tp missing"]);
    expect(await reported(T, "SCHEMA u;\nREFERENCE FROM t;\nEND_SCHEMA;", user("s", "REFERENCE FROM u;"))).toEqual([
      "tc missing",
      "te missing",
      "tf missing",
      "tp missing",
    ]);
  });
});
