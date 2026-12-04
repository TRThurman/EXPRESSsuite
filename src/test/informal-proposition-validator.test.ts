import { EmptyFileSystem } from "langium";
import { validationHelper } from "langium/test";
import { afterEach, describe, expect, test, vi } from "vitest";
import { createExpressP11Services } from "../language/express-module.js";
import { InformalPropositionIssues } from "../language/informal-proposition-validator.js";

const services = createExpressP11Services(EmptyFileSystem).ExpressP11;
const validate = validationHelper(services);

function ipIssues(diagnostics: Awaited<ReturnType<typeof validate>>["diagnostics"]) {
  return diagnostics.filter((diagnostic) => String(diagnostic.code).startsWith("informal-proposition-"));
}

describe("informal proposition signatures", () => {
  test("accepts matching signatures and annotation blocks", async () => {
    const result = await validate(`
      SCHEMA example_schema;
      ENTITY datum;
      WHERE
        wr1: TRUE;
      --IP1:
      END_ENTITY;
      (*"example_schema.datum.wr:IP1" Informal proposition text. *)
      END_SCHEMA;
    `);

    expect(ipIssues(result.diagnostics)).toHaveLength(0);
  });

  test("reports an annotation block without a signature", async () => {
    const result = await validate(`
      SCHEMA example_schema;
      ENTITY datum;
      END_ENTITY;
      (*"example_schema.datum.wr:IP1" Informal proposition text. *)
      END_SCHEMA;
    `);

    expect(ipIssues(result.diagnostics).map((diagnostic) => diagnostic.code)).toEqual([
      InformalPropositionIssues.MissingSignature,
    ]);
  });

  test.each(["-- IP1 :", "--IP1 :", "--IP1", "--IP1;"])("reports malformed signature %s", async (signature) => {
    const result = await validate(`
      SCHEMA example_schema;
      TYPE datum = STRING;
      ${signature}
      END_TYPE;
      (*"example_schema.datum.wr:IP1" Informal proposition text. *)
      END_SCHEMA;
    `);

    expect(ipIssues(result.diagnostics).map((diagnostic) => diagnostic.code)).toEqual([
      InformalPropositionIssues.MalformedSignature,
    ]);
  });

  test("reports signatures placed after the declaration", async () => {
    const result = await validate(`
      SCHEMA example_schema;
      ENTITY datum;
      END_ENTITY;
      --IP1:
      (*"example_schema.datum.wr:IP1" Informal proposition text. *)
      END_SCHEMA;
    `);

    expect(ipIssues(result.diagnostics).map((diagnostic) => diagnostic.code)).toEqual([
      InformalPropositionIssues.MisplacedSignature,
    ]);
  });

  test.each(["IP1", "ip1"])("reports malformed annotation key suffix .%s", async (suffix) => {
    const result = await validate(`
      SCHEMA example_schema;
      ENTITY datum;
      --IP1:
      END_ENTITY;
      (*"example_schema.datum.${suffix}" Informal proposition text. *)
      END_SCHEMA;
    `);

    expect(ipIssues(result.diagnostics).map((diagnostic) => diagnostic.code)).toEqual([
      InformalPropositionIssues.MalformedAnnotationKey,
    ]);
  });

  test("reports a signature without an annotation block", async () => {
    const result = await validate(`
      SCHEMA example_schema;
      ENTITY datum;
      --IP6:
      END_ENTITY;
      END_SCHEMA;
    `);

    expect(ipIssues(result.diagnostics).map((diagnostic) => diagnostic.code)).toEqual([
      InformalPropositionIssues.MissingAnnotation,
    ]);
  });

  test("reports signatures that are not the final declaration entries", async () => {
    const result = await validate(`
      SCHEMA example_schema;
      ENTITY datum;
      --IP1:
      WHERE
        wr1: TRUE;
      END_ENTITY;
      (*"example_schema.datum.wr:IP1" Informal proposition text. *)
      END_SCHEMA;
    `);

    expect(ipIssues(result.diagnostics).map((diagnostic) => diagnostic.code)).toEqual([
      InformalPropositionIssues.MisplacedSignature,
    ]);
  });

  test("does not interpret signature-like text inside block comments", async () => {
    const result = await validate(`
      SCHEMA example_schema;
      ENTITY datum;
      END_ENTITY;
      (*"example_schema.datum.__note" Example text containing --IP1: only. *)
      END_SCHEMA;
    `);

    expect(ipIssues(result.diagnostics)).toHaveLength(0);
  });
});

describe("documents without a schema", () => {
  afterEach(() => vi.restoreAllMocks());

  // The grammar requires a schema, so these parse to a root without a schema
  // list. The check used to iterate it and throw, which aborted the whole
  // document's validation with "An error occurred during validation".
  test.each([
    ["empty", ""],
    ["whitespace only", "   \n\n"],
    ["a remark only", "(* nothing but a remark *)\n"],
    ["a tagged remark only", '(*"example_schema.datum" A description. *)\n'],
  ])("validates a document that is %s without throwing", async (_label, text) => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    const result = await validate(text);
    expect(logged).not.toHaveBeenCalled();
    expect(ipIssues(result.diagnostics)).toHaveLength(0);
    expect(result.diagnostics.map((diagnostic) => diagnostic.data?.code)).toEqual(["parsing-error"]);
  });
});

// Issue 98: the informal proposition checks read the source text with regular expressions, so
// they are pinned by cases on text rather than by a Lean model: line endings, white space, case
// of the IP label, several propositions, and keys that name another schema.
describe("informal proposition signatures, edge cases (issue 98)", () => {
  async function codes(text: string): Promise<string[]> {
    const result = await validate(text);
    expect(result.document.parseResult.lexerErrors).toEqual([]);
    expect(result.document.parseResult.parserErrors).toEqual([]);
    return ipIssues(result.diagnostics).map((diagnostic) => String(diagnostic.code));
  }
  const valid = [
    "SCHEMA example_schema;",
    "ENTITY datum;",
    "WHERE",
    "  wr1: TRUE;",
    "--IP1:",
    "END_ENTITY;",
    '(*"example_schema.datum.wr:IP1" Informal proposition text. *)',
    "END_SCHEMA;",
  ];

  test("a file with CRLF line endings", async () => {
    expect(await codes(valid.join("\r\n"))).toEqual([]);
    expect(await codes(valid.map((line) => (line === "--IP1:" ? "--IP1 :" : line)).join("\r\n"))).toEqual([
      InformalPropositionIssues.MalformedSignature,
    ]);
  });

  test.each(["--IP1: \t", "--IP1:\t"])("trailing white space after the colon is accepted (%j)", async (signature) => {
    expect(await codes(valid.map((line) => (line === "--IP1:" ? signature : line)).join("\n"))).toEqual([]);
  });

  test.each(["--ip1:", "--IP1: text", "--  IP1:"])("reports malformed signature %s", async (signature) => {
    expect(await codes(valid.map((line) => (line === "--IP1:" ? signature : line)).join("\n"))).toEqual([
      InformalPropositionIssues.MalformedSignature,
    ]);
  });

  test("a two-digit label and several propositions, each signed and annotated", async () => {
    expect(
      await codes(`
        SCHEMA example_schema;
        TYPE datum = INTEGER;
        WHERE
          wr1: SELF > 0;
        --IP1:
        --IP12:
        END_TYPE;
        (*"example_schema.datum.wr:IP1" First. *)
        (*"example_schema.datum.wr:IP12" Second. *)
        END_SCHEMA;
      `)
    ).toEqual([]);
  });

  test("the annotation key matches the schema and declaration names regardless of case", async () => {
    expect(
      await codes(`
        SCHEMA example_schema;
        ENTITY datum;
        --IP1:
        END_ENTITY;
        (*"EXAMPLE_SCHEMA.Datum.wr:IP1" Text. *)
        END_SCHEMA;
      `)
    ).toEqual([]);
  });

  test("an annotation for a declaration the file does not hold is not checked", async () => {
    expect(
      await codes(`
        SCHEMA example_schema;
        ENTITY datum;
        END_ENTITY;
        (*"example_schema.other.wr:IP1" Text. *)
        END_SCHEMA;
      `)
    ).toEqual([]);
  });

  test("signature and annotation in two schemas of one file do not pair across schemas", async () => {
    expect(
      await codes(`
        SCHEMA first_schema;
        ENTITY datum;
        --IP1:
        END_ENTITY;
        END_SCHEMA;
        SCHEMA second_schema;
        ENTITY datum;
        END_ENTITY;
        END_SCHEMA;
        (*"second_schema.datum.wr:IP1" Text. *)
      `)
    ).toEqual([InformalPropositionIssues.MissingSignature, InformalPropositionIssues.MissingAnnotation]);
  });

  test("a signature inside a function is misplaced", async () => {
    expect(
      await codes(`
        SCHEMA example_schema;
        FUNCTION f : INTEGER;
        --IP1:
        RETURN (1);
        END_FUNCTION;
        END_SCHEMA;
      `)
    ).toEqual([InformalPropositionIssues.MisplacedSignature]);
  });

  test("a signature followed by another entry is misplaced even when a later signature is last", async () => {
    expect(
      await codes(`
        SCHEMA example_schema;
        ENTITY datum;
          a : INTEGER;
        --IP1:
        WHERE
          wr1: a > 0;
        --IP2:
        END_ENTITY;
        (*"example_schema.datum.wr:IP1" First. *)
        (*"example_schema.datum.wr:IP2" Second. *)
        END_SCHEMA;
      `)
    ).toEqual([InformalPropositionIssues.MisplacedSignature]);
  });
});
