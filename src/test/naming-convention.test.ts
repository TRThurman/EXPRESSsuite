import { DiagnosticSeverity } from "vscode-languageserver";
import { EmptyFileSystem } from "langium";
import { expectIssue, expectNoIssues, validationHelper } from "langium/test";
import { describe, expect, test } from "vitest";
import { createExpressP11Services } from "../language/express-module.js";
import { ExpressP11Issues } from "../language/express-p11-validator.js";

const services = createExpressP11Services(EmptyFileSystem).ExpressP11;
const validate = validationHelper(services);

describe("SC4 declaration naming convention", () => {
  test("accepts initial-uppercase ARM entities and lowercase types", async () => {
    const result = await validate(`
      SCHEMA structural_shape_representation_arm;
      TYPE shape_type = STRING;
      END_TYPE;
      ENTITY Product_definition;
      END_ENTITY;
      END_SCHEMA;
    `);

    expectNoIssues(result, { code: ExpressP11Issues.DeclarationNameCase });
  });

  test("reports lowercase ARM entity names as information", async () => {
    const result = await validate(`
      SCHEMA structural_shape_representation_ARM;
      ENTITY product_definition;
      END_ENTITY;
      END_SCHEMA;
    `);

    expectIssue(result, {
      code: ExpressP11Issues.DeclarationNameCase,
      message: "Entity name should be 'Product_definition'.",
      severity: DiagnosticSeverity.Information,
      data: { expectedName: "Product_definition" },
    });
  });

  test("requires lowercase entity and type names outside ARM schemas", async () => {
    const result = await validate(`
      SCHEMA support_resource_schema;
      TYPE Product_type = STRING;
      END_TYPE;
      ENTITY Product_definition;
      END_ENTITY;
      END_SCHEMA;
    `);

    const diagnostics = result.diagnostics.filter(
      (diagnostic) => diagnostic.code === ExpressP11Issues.DeclarationNameCase
    );
    expect(diagnostics.map((diagnostic) => diagnostic.data)).toEqual([
      { expectedName: "product_type" },
      { expectedName: "product_definition" },
    ]);
    expect(diagnostics.every((diagnostic) => diagnostic.severity === DiagnosticSeverity.Information)).toBe(true);
  });

  test("provides a quick fix for an invalid declaration name", async () => {
    const input = `SCHEMA example_schema;
ENTITY Product_definition;
END_ENTITY;
END_SCHEMA;`;
    const output = `SCHEMA example_schema;
ENTITY product_definition;
END_ENTITY;
END_SCHEMA;`;

    const result = await validate(input);
    const diagnostic = result.diagnostics.find(
      (candidate) => candidate.code === ExpressP11Issues.DeclarationNameCase
    );
    expect(diagnostic).toBeDefined();

    const actions = await services.lsp.CodeActionProvider?.getCodeActions(
      result.document,
      {
        textDocument: { uri: result.document.uri.toString() },
        range: diagnostic!.range,
        context: { diagnostics: [diagnostic!] },
      }
    );
    const action = actions?.[0];
    expect(action && "edit" in action).toBe(true);
    const edit = action && "edit" in action
      ? action.edit?.changes?.[result.document.uri.toString()]?.[0]
      : undefined;
    expect(edit?.newText).toBe("product_definition");

    const start = result.document.textDocument.offsetAt(edit!.range.start);
    const end = result.document.textDocument.offsetAt(edit!.range.end);
    expect(input.slice(0, start) + edit!.newText + input.slice(end)).toBe(output);
  });
});

// Issue 98: the check is a decision over one declaration's name, so it is pinned by a table of
// cases rather than a Lean model. ARM schemas (name ending `_arm`, or `_arm_lf` for an ARM long
// form, in any case) want an initial upper-case entity name; every other entity name and every
// type name is all lower case. Only the first letter of an ARM entity name is decided.
describe("SC4 declaration naming convention, edge cases (issue 98)", () => {
  async function expected(schema: string, declarations: string): Promise<string[]> {
    const result = await validate(`SCHEMA ${schema};\n${declarations}\nEND_SCHEMA;`);
    expect(result.document.parseResult.lexerErrors).toEqual([]);
    expect(result.document.parseResult.parserErrors).toEqual([]);
    expect(result.diagnostics.filter((diagnostic) => diagnostic.severity === 1 && diagnostic.code !== ExpressP11Issues.DuplicateLoopIndex).map((diagnostic) => diagnostic.message)).toEqual([]);
    return result.diagnostics
      .filter((diagnostic) => diagnostic.code === ExpressP11Issues.DeclarationNameCase)
      .map((diagnostic) => (diagnostic.data as { expectedName: string }).expectedName);
  }

  test.each([
    ["an ARM long form", "x_arm_lf", "ENTITY product;\nEND_ENTITY;", ["Product"]],
    ["an ARM long form named in upper case", "X_ARM_LF", "ENTITY product;\nEND_ENTITY;", ["Product"]],
    ["an ARM entity of one letter", "x_arm", "ENTITY a;\nEND_ENTITY;", ["A"]],
    ["an ARM entity with other capitals", "x_arm", "ENTITY Product_Definition;\nEND_ENTITY;", []],
    ["an ARM type", "x_arm", "TYPE Shape_type = STRING;\nEND_TYPE;", ["shape_type"]],
    ["a MIM entity", "x_mim", "ENTITY Product;\nEND_ENTITY;", ["product"]],
    ["a MIM long form entity", "x_mim_lf", "ENTITY Product;\nEND_ENTITY;", ["product"]],
    ["a schema ending in arm without the underscore", "firearm", "ENTITY Gun;\nEND_ENTITY;", ["gun"]],
    ["a resource entity in lower case", "geometry_schema", "ENTITY point;\nEND_ENTITY;", []],
    [
      "functions, procedures, constants and rules, which are not checked",
      "x_arm",
      "CONSTANT Limit : INTEGER := 1;\nEND_CONSTANT;\nENTITY E;\nEND_ENTITY;\n" +
        "FUNCTION Fn : INTEGER;\nRETURN (1);\nEND_FUNCTION;\nPROCEDURE Pr;\nEND_PROCEDURE;\n" +
        "RULE Ru FOR (E);\nWHERE\nwr1 : TRUE;\nEND_RULE;",
      [],
    ],
  ])("%s", async (_label, schema, declarations, names) => {
    expect(await expected(schema, declarations)).toEqual(names);
  });

  test("the quick fix in an ARM capitalises the first letter only", async () => {
    const result = await validate(`SCHEMA x_arm;\nENTITY product_Definition;\nEND_ENTITY;\nEND_SCHEMA;`);
    const diagnostic = result.diagnostics.find((candidate) => candidate.code === ExpressP11Issues.DeclarationNameCase);
    expect(diagnostic?.message).toBe("Entity name should be 'Product_Definition'.");
    const actions = await services.lsp.CodeActionProvider?.getCodeActions(result.document, {
      textDocument: { uri: result.document.uri.toString() },
      range: diagnostic!.range,
      context: { diagnostics: [diagnostic!] },
    });
    const action = actions?.[0];
    const edit = action && "edit" in action ? action.edit?.changes?.[result.document.uri.toString()]?.[0] : undefined;
    expect(edit?.newText).toBe("Product_Definition");
  });
});
