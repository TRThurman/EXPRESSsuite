import { EmptyFileSystem } from "langium";
import { expectIssue, expectNoIssues, validationHelper } from "langium/test";
import { DiagnosticSeverity } from "vscode-languageserver";
import { describe, expect, test } from "vitest";
import { createExpressP11Services } from "../language/express-module.js";
import { ExpressP11Issues } from "../language/express-p11-validator.js";

const services = createExpressP11Services(EmptyFileSystem).ExpressP11;
const validate = validationHelper(services);

describe("duplicate loop index declarations", () => {
  test("reports a local variable that is implicitly declared by a repeat loop", async () => {
    const result = await validate(`
      SCHEMA example;
      FUNCTION make_numeric_set(incs : INTEGER) : INTEGER;
      LOCAL
        i : INTEGER;
      END_LOCAL;
      REPEAT i := 2 TO incs;
        RETURN(i);
      END_REPEAT;
      RETURN(0);
      END_FUNCTION;
      END_SCHEMA;
    `);

    expectIssue(result, {
      code: ExpressP11Issues.DuplicateLoopIndex,
      message: "Local variable 'i' duplicates an implicitly declared loop index.",
      severity: DiagnosticSeverity.Error,
    });
  });

  test("compares EXPRESS identifiers without regard to case", async () => {
    const result = await validate(`
      SCHEMA example;
      PROCEDURE iterate;
      LOCAL
        Index : INTEGER;
      END_LOCAL;
      REPEAT index := 1 TO 3;
        SKIP;
      END_REPEAT;
      END_PROCEDURE;
      END_SCHEMA;
    `);

    expectIssue(result, { code: ExpressP11Issues.DuplicateLoopIndex });
  });

  test("accepts local variables that are not repeat-loop indices", async () => {
    const result = await validate(`
      SCHEMA example;
      FUNCTION calculate : INTEGER;
      LOCAL
        total : INTEGER;
      END_LOCAL;
      REPEAT i := 1 TO 3;
        total := total + i;
      END_REPEAT;
      RETURN(total);
      END_FUNCTION;
      END_SCHEMA;
    `);

    expectNoIssues(result, { code: ExpressP11Issues.DuplicateLoopIndex });
  });
});

// Issue 98: a LOCAL variable is reported when its name, regardless of case, is the index of an
// increment control anywhere in the statements of the same algorithm. Pinned by cases rather than
// a Lean model: the risk is in the syntax tree walk, not in the comparison.
describe("duplicate loop index declarations, edge cases (issue 98)", () => {
  async function reported(source: string): Promise<string[]> {
    const result = await validate(`SCHEMA example;\n${source}\nEND_SCHEMA;`);
    expect(result.document.parseResult.lexerErrors).toEqual([]);
    expect(result.document.parseResult.parserErrors).toEqual([]);
    expect(result.diagnostics.filter((diagnostic) => diagnostic.severity === 1 && diagnostic.code !== ExpressP11Issues.DuplicateLoopIndex).map((diagnostic) => diagnostic.message)).toEqual([]);
    return result.diagnostics
      .filter((diagnostic) => diagnostic.code === ExpressP11Issues.DuplicateLoopIndex)
      .map((diagnostic) => result.document.textDocument.getText(diagnostic.range));
  }

  test.each([
    [
      "the index of a nested REPEAT",
      "FUNCTION f : INTEGER;\nLOCAL\ni2, j : INTEGER;\nEND_LOCAL;\nREPEAT i := 1 TO 2;\nREPEAT j := 1 TO 2;\nSKIP;\nEND_REPEAT;\nEND_REPEAT;\nRETURN (0);\nEND_FUNCTION;",
      ["j"],
    ],
    [
      "a REPEAT inside IF",
      "FUNCTION f(x : BOOLEAN) : INTEGER;\nLOCAL\nk : INTEGER;\nEND_LOCAL;\nIF x THEN\nREPEAT k := 1 TO 2;\nSKIP;\nEND_REPEAT;\nEND_IF;\nRETURN (0);\nEND_FUNCTION;",
      ["k"],
    ],
    [
      "a RULE",
      "ENTITY e;\nEND_ENTITY;\nRULE r FOR (e);\nLOCAL\nn : INTEGER := 0;\nEND_LOCAL;\nREPEAT n := 1 TO 2;\nSKIP;\nEND_REPEAT;\nWHERE\nwr1 : TRUE;\nEND_RULE;",
      ["n"],
    ],
    [
      "one variable of several on one line",
      "FUNCTION f : INTEGER;\nLOCAL\na, i, b : INTEGER;\nEND_LOCAL;\nREPEAT i := 1 TO 2;\nSKIP;\nEND_REPEAT;\nRETURN (0);\nEND_FUNCTION;",
      ["i"],
    ],
    [
      "an index used by two REPEATs, reported once",
      "FUNCTION f : INTEGER;\nLOCAL\ni : INTEGER;\nEND_LOCAL;\nREPEAT i := 1 TO 2;\nSKIP;\nEND_REPEAT;\nREPEAT i := 3 TO 4;\nSKIP;\nEND_REPEAT;\nRETURN (0);\nEND_FUNCTION;",
      ["i"],
    ],
    [
      "a REPEAT WHILE, which declares no index",
      "FUNCTION f : INTEGER;\nLOCAL\ni : INTEGER := 0;\nEND_LOCAL;\nREPEAT WHILE i < 2;\ni := i + 1;\nEND_REPEAT;\nRETURN (i);\nEND_FUNCTION;",
      [],
    ],
    [
      "a REPEAT of an inner function, which does not count for the outer LOCAL",
      "FUNCTION f : INTEGER;\nFUNCTION g : INTEGER;\nREPEAT i := 1 TO 2;\nSKIP;\nEND_REPEAT;\nRETURN (0);\nEND_FUNCTION;\nLOCAL\ni : INTEGER;\nEND_LOCAL;\nRETURN (g());\nEND_FUNCTION;",
      [],
    ],
    [
      "a REPEAT of the outer function, which does not count for an inner LOCAL",
      "FUNCTION f : INTEGER;\nFUNCTION g : INTEGER;\nLOCAL\ni : INTEGER;\nEND_LOCAL;\nRETURN (0);\nEND_FUNCTION;\nREPEAT i := 1 TO 2;\nSKIP;\nEND_REPEAT;\nRETURN (g());\nEND_FUNCTION;",
      [],
    ],
  ])("%s", async (_label, source, names) => {
    expect(await reported(source)).toEqual(names);
  });
});
