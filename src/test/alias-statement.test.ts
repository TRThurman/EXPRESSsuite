import { EmptyFileSystem, isReference, AstUtils } from "langium";
import { validationHelper } from "langium/test";
import { describe, expect, test } from "vitest";
import { createExpressP11Services } from "../language/express-module.js";
import {
  isAlias_stmt,
  isFormal_parameter,
  isLocal_variable,
} from "../language/generated/ast.js";

/**
 * ISO 10303-11:2004 13.2, alias statement:
 *   alias_stmt = ALIAS variable_id FOR general_ref { qualifier } ';' stmt { stmt } END_ALIAS ';' .
 *   general_ref = parameter_ref | variable_ref .
 * The target is a parameter or a variable of the enclosing scope, followed by any number of
 * qualifiers; the variable stands for the qualified target inside the statement (10.3: the alias
 * statement is a scope), so it has that target's type.
 */
const services = createExpressP11Services(EmptyFileSystem).ExpressP11;
const validate = validationHelper(services);

// Every document gets its own schema name: the documents of one test run share a workspace.
let schemas = 0;
const schemaHead = () => `SCHEMA s${++schemas};
ENTITY point;
  x : REAL;
  y : REAL;
END_ENTITY;
ENTITY segment;
  start : point;
  ends : LIST [2:2] OF point;
END_ENTITY;
`;

async function errors(body: string): Promise<string[]> {
  const result = await validate(`${schemaHead()}${body}\nEND_SCHEMA;`);
  expect(result.document.parseResult.lexerErrors).toEqual([]);
  expect(
    result.document.parseResult.parserErrors.map((error) => error.message),
  ).toEqual([]);
  return result.diagnostics
    .filter((d) => d.severity === 1)
    .map((d) => `${d.range.start.line + 1}: ${d.message}`);
}

describe("ALIAS statement (ISO 10303-11:2004 13.2)", () => {
  test.each([
    [
      "a parameter with an attribute qualifier",
      "FUNCTION f(seg : segment) : REAL;\nALIAS p FOR seg.start;\nRETURN (p.x + p.y);\nEND_ALIAS;\nEND_FUNCTION;",
    ],
    [
      "a parameter with no qualifier",
      "FUNCTION f(seg : segment) : REAL;\nALIAS v FOR seg;\nRETURN (v.start.x);\nEND_ALIAS;\nEND_FUNCTION;",
    ],
    [
      "a local variable",
      "FUNCTION f : REAL;\nLOCAL\n  seg : segment;\nEND_LOCAL;\nALIAS p FOR seg.start;\nRETURN (p.x);\nEND_ALIAS;\nEND_FUNCTION;",
    ],
    [
      "an attribute then an index",
      "FUNCTION f(seg : segment) : REAL;\nALIAS p FOR seg.ends[1];\nRETURN (p.y);\nEND_ALIAS;\nEND_FUNCTION;",
    ],
    [
      "a group qualifier then an attribute",
      "FUNCTION f(seg : segment) : REAL;\nALIAS p FOR seg\\segment.start;\nRETURN (p.x);\nEND_ALIAS;\nEND_FUNCTION;",
    ],
    [
      "an alias of an alias",
      "FUNCTION f(seg : segment) : REAL;\nALIAS v FOR seg;\nALIAS p FOR v.start;\nRETURN (p.x);\nEND_ALIAS;\nEND_ALIAS;\nEND_FUNCTION;",
    ],
    [
      "a procedure, assigning through the alias",
      "PROCEDURE p(VAR seg : segment);\nALIAS q FOR seg.start;\nq.x := 0.0;\nEND_ALIAS;\nEND_PROCEDURE;",
    ],
  ])("links %s", async (_label, body) => {
    expect(await errors(body)).toEqual([]);
  });

  test("the target binds in the enclosing scope, not to the alias variable of the same name", async () => {
    const result = await validate(
      `${schemaHead()}FUNCTION f(p : segment) : REAL;\nALIAS p FOR p.start;\nRETURN (p.x);\nEND_ALIAS;\nEND_FUNCTION;\nEND_SCHEMA;`,
    );
    expect(
      result.diagnostics.filter((d) => d.severity === 1).map((d) => d.message),
    ).toEqual([]);
    const alias = AstUtils.streamAst(result.document.parseResult.value).find(
      isAlias_stmt,
    )!;
    expect(isFormal_parameter(alias.target.ref?.$container)).toBe(true);
  });

  test("the alias variable is visible only inside the statement", async () => {
    // Lines 10 to 15: FUNCTION, ALIAS, RETURN (p.x), END_ALIAS, RETURN (p.y), END_FUNCTION.
    const found = await errors(
      "FUNCTION f(seg : segment) : REAL;\nALIAS p FOR seg.start;\nRETURN (p.x);\nEND_ALIAS;\nRETURN (p.y);\nEND_FUNCTION;",
    );
    expect(found.filter((message) => !message.startsWith("14: "))).toEqual([]);
    expect(
      found.some(
        (message) =>
          message.startsWith("14: ") &&
          message.includes("could not be resolved"),
      ),
    ).toBe(true);
  });

  test("an attribute the target's type does not have is still reported", async () => {
    const found = await errors(
      "FUNCTION f(seg : segment) : REAL;\nALIAS p FOR seg.start;\nRETURN (p.z);\nEND_ALIAS;\nEND_FUNCTION;",
    );
    expect(found.some((message) => message.includes("'z'"))).toBe(true);
  });

  test("the alias variable has the type of the qualified target (12.6.1)", async () => {
    expect(
      await errors(
        "FUNCTION f(seg : segment) : REAL;\nALIAS e FOR seg.ends;\nRETURN (e[1].x);\nEND_ALIAS;\nEND_FUNCTION;",
      ),
    ).toEqual([]);
    const found = await errors(
      "FUNCTION f(seg : segment) : REAL;\nALIAS p FOR seg.start;\nRETURN (p[1].x);\nEND_ALIAS;\nEND_FUNCTION;",
    );
    expect(found).toEqual([
      expect.stringMatching(/^12: Index applied to an operand of type .*point/),
    ]);
  });

  test("a loop index inside an alias statement that repeats a local variable is reported", async () => {
    const result = await validate(
      `SCHEMA s${++schemas};\nENTITY e;\na : INTEGER;\nEND_ENTITY;\nPROCEDURE p(x : e);\nLOCAL\nk : INTEGER;\nEND_LOCAL;\nALIAS v FOR x.a;\nREPEAT k := 1 TO v;\nSKIP;\nEND_REPEAT;\nEND_ALIAS;\nEND_PROCEDURE;\nEND_SCHEMA;`,
    );
    expect(
      result.diagnostics.filter((d) => d.severity === 1).map((d) => d.message),
    ).toEqual([
      "Local variable 'k' duplicates an implicitly declared loop index.",
    ]);
  });

  test("a local variable named in the target links to its declaration", async () => {
    const result = await validate(
      `${schemaHead()}FUNCTION f : REAL;\nLOCAL\n  seg : segment;\nEND_LOCAL;\nALIAS p FOR seg.start;\nRETURN (p.x);\nEND_ALIAS;\nEND_FUNCTION;\nEND_SCHEMA;`,
    );
    const alias = AstUtils.streamAst(result.document.parseResult.value).find(
      isAlias_stmt,
    )!;
    expect(isReference(alias.target)).toBe(true);
    expect(isLocal_variable(alias.target.ref?.$container)).toBe(true);
  });
});
