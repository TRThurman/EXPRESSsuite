import { EmptyFileSystem } from "langium";
import { validationHelper } from "langium/test";
import { describe, expect, test } from "vitest";
import { createExpressP11Services } from "../language/express-module.js";
import { FIRST_SENTENCE_ATTRIBUTE_LINK_MESSAGE } from "../language/annotation/check.js";

const services = createExpressP11Services(EmptyFileSystem).ExpressP11;
const validate = validationHelper(services);

const SUPPORT = `
SCHEMA support_schema;
ENTITY shape_aspect;
END_ENTITY;
END_SCHEMA;
`;

/** A demo schema with an entity, an optional and a mandatory attribute, and the given annotation text after END_SCHEMA. */
function demo(annotations: string, extra = ""): string {
  return `${SUPPORT}
SCHEMA demo_schema;
REFERENCE FROM support_schema;
ENTITY widget;
  size : INTEGER;
  note : OPTIONAL STRING;
END_ENTITY;
ENTITY gadget SUBTYPE OF (shape_aspect);
END_ENTITY;
${extra}
END_SCHEMA;
${annotations}
`;
}

async function codes(text: string): Promise<{ code: string; severity?: number; message: unknown }[]> {
  const result = await validate(text);
  return result.diagnostics
    .filter((d) => String(d.code).startsWith("annotation-"))
    .map((d) => ({ code: String(d.code), severity: d.severity, message: String(d.message) }));
}

async function codeList(text: string): Promise<string[]> {
  return (await codes(text)).map((d) => d.code);
}

const CLEAN = `
(*"demo_schema"
A demo schema.
*)
(*"demo_schema.widget"
A **widget** is a thing described with <<express:support_schema.shape_aspect,shape_aspect>>.
*)
(*"demo_schema.widget.size"
The size of the widget.
*)
(*"demo_schema.widget.note"
A remark. The value of this attribute need not be specified.
*)
`;

describe("annotation check", () => {
  test("clean fixture draws nothing", async () => {
    expect(await codeList(demo(CLEAN))).toEqual([]);
  });

  test("an OPTIONAL attribute: another wording of the standard sentence is accepted", async () => {
    const note = (text: string) => demo(CLEAN.replace("A remark. The value of this attribute need not be specified.", text));
    for (const ok of [
      "A remark. The value of this attribute need not be supplied.",
      "A remark. A value need not be provided.",
      "A remark. the value of this attribute NEED NOT BE GIVEN",
      "A remark. This attribute does not need to be specified.",
      "A remark. The value of this attribute need not be specified.  ",
    ]) {
      expect(await codeList(note(ok)), ok).toEqual([]);
    }
  });

  test("an OPTIONAL attribute: a description that does not say it is still reported", async () => {
    const note = (text: string) => demo(CLEAN.replace("A remark. The value of this attribute need not be specified.", text));
    for (const bad of ["A remark.", "A remark. The value need not be specified for a gadget, and then it is empty.", "A remark. The value must be specified."]) {
      expect(await codeList(note(bad)), bad).toEqual(["annotation-optional-sentence"]);
    }
  });

  test("undeclared link", async () => {
    expect(await codeList(demo(`(*"demo_schema.widget"\nSee <<express:support_schema.nope,x>>.\n*)`))).toEqual(["annotation-link-undeclared"]);
  });

  test("link to an unknown schema is information", async () => {
    const found = await codes(demo(`(*"demo_schema.widget"\nSee <<express:missing_schema.x,x>>.\n*)`));
    expect(found.map((d) => d.code)).toEqual(["annotation-link-unverified"]);
    expect(found[0].severity).toBe(3);
  });

  test("a link to a schema of the workspace is declared; to another schema, information (R11)", async () => {
    expect(await codeList(demo(`(*"demo_schema.widget"\nSee <<express:support_schema,the support schema>>.\n*)`))).toEqual([]);
    const found = await codes(demo(`(*"demo_schema.widget"\nSee <<express:missing_schema,x>>.\n*)`));
    expect(found.map((d) => d.code)).toEqual(["annotation-link-unverified"]);
    expect(found[0].severity).toBe(3);
  });

  test("link of an unsupported shape is information (R1)", async () => {
    const found = await codes(demo(`(*"demo_schema.widget"\nSee <<express:demo_schema.widget.wr:WR1,x>>.\n*)`));
    expect(found.map((d) => d.code)).toEqual(["annotation-link-unverified"]);
    expect(found[0].severity).toBe(3);
  });

  test("link with a space", async () => {
    expect(await codeList(demo(`(*"demo_schema.widget"\nSee <<express:support_schema.shape aspect,x>>.\n*)`))).toEqual(["annotation-link-space"]);
  });

  test("self link", async () => {
    expect(await codeList(demo(`(*"demo_schema.widget"\nThe <<express:demo_schema.widget,widget>> is itself.\n*)`))).toEqual(["annotation-self-link"]);
  });

  test("a member block linking a declaration named like the member is no self link", async () => {
    const found = await codeList(
      demo(`(*"demo_schema.widget.size"\nThe size, see <<express:demo_schema.size,size>>.\n*)`, "TYPE size = INTEGER;\nEND_TYPE;")
    );
    expect(found).toEqual([]);
  });

  test("a member block linking its own key is a self link", async () => {
    const found = await codeList(
      demo(`(*"demo_schema.widget.size"\nThe <<express:demo_schema.widget.size,size>> itself.\n*)`, "TYPE size = INTEGER;\nEND_TYPE;")
    );
    expect(found).toEqual(["annotation-self-link"]);
  });

  test("orphan key", async () => {
    expect(await codeList(demo(`(*"demo_schema.ghost"\nNothing.\n*)`))).toEqual(["annotation-orphan-key"]);
  });

  test("a key in another case than the declaration is no orphan", async () => {
    expect(await codeList(demo(`(*"Demo_Schema.Widget"\nA widget.\n*)`))).toEqual([]);
  });

  test("a key with a .__ suffix ending is checked without it", async () => {
    expect(await codeList(demo(`(*"demo_schema.widget.__x"\nA widget.\n*)`))).toEqual([]);
  });

  test("informal-proposition keys in the forms that validator reads are left to it (M2)", async () => {
    const blocks = [
      `(*"demo_schema.widget.wr:IP1"\nText.\n*)`,
      `(*"demo_schema.widget.IP2"\nText.\n*)`,
      `(*"Demo_Schema.Widget.ip3"\nText.\n*)`,
      `(*"demo_schema.widget.WR:ip4"\nText.\n*)`,
    ].join("\n");
    expect(await codeList(demo(blocks))).toEqual([]);
  });

  test("a two-part key named like a proposition is still an orphan", async () => {
    expect(await codeList(demo(`(*"demo_schema.IP1"\nText.\n*)`))).toEqual(["annotation-orphan-key"]);
  });

  test("duplicate key on the second block", async () => {
    const found = await codes(demo(`(*"demo_schema.widget"\nOne.\n*)\n(*"demo_schema.widget"\nTwo.\n*)`));
    expect(found.map((d) => d.code)).toEqual(["annotation-duplicate-key"]);
  });

  test("repeated role blocks (.__ suffix) draw no duplicate key (R10)", async () => {
    const roles = [
      `(*"demo_schema.__expressg"\nFigure 1.\n*)`,
      `(*"demo_schema.__expressg"\nFigure 2.\n*)`,
      `(*"demo_schema.widget.__note"\nOne note.\n*)`,
      `(*"demo_schema.widget.__note"\nAnother note.\n*)`,
    ].join("\n");
    expect(await codeList(demo(roles))).toEqual([]);
  });

  test("unkeyed remark after END_SCHEMA", async () => {
    expect(await codeList(demo(`(* a working note *)`))).toEqual(["annotation-unkeyed-remark"]);
  });

  test("non-ASCII character", async () => {
    expect(await codeList(demo(`(*"demo_schema.widget"\nThe widget’s role.\n*)`))).toEqual(["annotation-non-ascii"]);
  });

  test("attribute link in the first sentence", async () => {
    expect(await codeList(demo(`(*"demo_schema.widget"\nThe <<express:demo_schema.widget.size,size>> is the point. Second.\n*)`))).toEqual([
      "annotation-first-sentence-attribute-link",
    ]);
  });

  test("attribute link after the first sentence is fine", async () => {
    expect(await codeList(demo(`(*"demo_schema.widget"\nFirst. The <<express:demo_schema.widget.size,size>> follows.\n*)`))).toEqual([]);
  });

  describe("first-sentence attribute link: entities only (issue 155)", () => {
    const FAMILY = `ENTITY base_part;\n  span : INTEGER;\nEND_ENTITY;\nENTITY mid_part SUBTYPE OF (base_part);\n  depth : INTEGER;\nEND_ENTITY;\nENTITY top_part SUBTYPE OF (mid_part);\nEND_ENTITY;`;

    test("the message names ISO 10303-2", async () => {
      const found = await codes(demo(`(*"demo_schema.widget"\nThe <<express:demo_schema.widget.size,size>> is the point. Second.\n*)`));
      expect(found).toEqual([{ code: "annotation-first-sentence-attribute-link", severity: 2, message: FIRST_SENTENCE_ATTRIBUTE_LINK_MESSAGE }]);
      expect(FIRST_SENTENCE_ATTRIBUTE_LINK_MESSAGE).toBe(
        "The first sentence is not compliant with ISO 10303-2 because it includes a link to an attribute; it should describe the declaration alone."
      );
    });

    test("an entity's first sentence that links attributes inherited one and two levels up", async () => {
      const block = `(*"demo_schema.top_part"\nA **top_part** is a <<express:demo_schema.mid_part,mid_part>> whose <<express:demo_schema.base_part.span,span>> exceeds its <<express:demo_schema.mid_part.depth,depth>>. Second.\n*)`;
      expect(await codeList(demo(block, FAMILY))).toEqual(["annotation-first-sentence-attribute-link", "annotation-first-sentence-attribute-link"]);
    });

    test("an entity's first sentence that links another entity's attribute", async () => {
      const block = `(*"demo_schema.gadget"\nA **gadget** is a <<express:support_schema.shape_aspect,shape_aspect>> as large as a <<express:demo_schema.widget.size,size>>. Second.\n*)`;
      expect(await codeList(demo(block))).toEqual(["annotation-first-sentence-attribute-link"]);
    });

    // A CONSTANT block precedes the other declarations of a schema (ISO 10303-11 schema_body).
    const withConstant = (block: string): string =>
      demo(block).replace("REFERENCE FROM support_schema;\n", "REFERENCE FROM support_schema;\nCONSTANT\n  widget_limit : INTEGER := 10;\nEND_CONSTANT;\n");
    const withDeclaration =
      (declaration: string) =>
      (block: string): string =>
        demo(block, declaration);

    test.each([
      ["function", "widget_area", withDeclaration(`FUNCTION widget_area (w : widget) : INTEGER;\n  RETURN (w.size);\nEND_FUNCTION;`)],
      ["procedure", "widget_reset", withDeclaration(`PROCEDURE widget_reset (VAR w : widget);\nEND_PROCEDURE;`)],
      ["type", "widget_count", withDeclaration(`TYPE widget_count = INTEGER;\nEND_TYPE;`)],
      ["enumeration type", "widget_kind", withDeclaration(`TYPE widget_kind = ENUMERATION OF (small, large);\nEND_TYPE;`)],
      ["constant", "widget_limit", withConstant],
      ["subtype constraint", "widget_family", withDeclaration(`SUBTYPE_CONSTRAINT widget_family FOR widget;\n  ABSTRACT SUPERTYPE;\nEND_SUBTYPE_CONSTRAINT;`)],
    ])("%s: a first sentence that links an attribute draws nothing", async (_kind, name, text) => {
      const block = `(*"demo_schema.${name}"\nThe <<express:demo_schema.widget.size,size>> of a widget. Second.\n*)`;
      expect(await codeList(text(block))).toEqual([]);
    });
  });

  test("optional attribute without the sentence", async () => {
    expect(await codeList(demo(`(*"demo_schema.widget.note"\nA remark.\n*)`))).toEqual(["annotation-optional-sentence"]);
  });

  test("bare subtype description", async () => {
    expect(
      await codeList(demo(`(*"demo_schema.gadget"\nA **gadget** is a type of <<express:support_schema.shape_aspect,shape_aspect>>.\n*)`))
    ).toEqual(["annotation-bare-subtype"]);
  });

  test("global RULE block gets no first-sentence finding", async () => {
    const rule = `RULE demo_rule FOR (widget);\nWHERE\n  wr1: TRUE;\nEND_RULE;`;
    expect(
      await codeList(demo(`(*"demo_schema.demo_rule"\nThe <<express:demo_schema.widget.size,size>> is checked.\n*)`, rule))
    ).toEqual([]);
  });

  test("long-form schema with an unkeyed remark draws nothing", async () => {
    const text = `SCHEMA demo_mim_lf;\nENTITY widget;\nEND_ENTITY;\nEND_SCHEMA;\n(* a note *)\n`;
    expect(await codeList(text)).toEqual([]);
  });

  describe("a schema without a body, or with one being typed (I1)", () => {
    const AFTER = `(*"demo_schema"\nA demo.\n*)\n(* a working note *)\n`;

    test("SCHEMA s; END_SCHEMA; is checked", async () => {
      expect(await codeList(`SCHEMA demo_schema;\nEND_SCHEMA;\n${AFTER}`)).toEqual(["annotation-unkeyed-remark"]);
    });

    test("a body that fails to parse is checked", async () => {
      expect(await codeList(`SCHEMA demo_schema;\n%%% not EXPRESS\nEND_SCHEMA;\n${AFTER}`)).toEqual(["annotation-unkeyed-remark"]);
    });

    test("a function being typed, without its head, is checked", async () => {
      expect(await codeList(`SCHEMA demo_schema;\nFUNCTION f\nEND_SCHEMA;\n${AFTER}`)).toEqual(["annotation-unkeyed-remark"]);
    });
  });

  describe("blocks inside a schema", () => {
    const inside = (body: string, after = ""): string => `${SUPPORT}
SCHEMA demo_schema;
${body}
END_SCHEMA;
${after}
`;
    const ENTITY = `ENTITY widget;\n  size : INTEGER;\nEND_ENTITY;`;

    test("between two declarations", async () => {
      expect(await codeList(inside(`${ENTITY}\n(*"demo_schema.widget"\nA widget.\n*)\nTYPE other = INTEGER;\nEND_TYPE;`))).toEqual(["annotation-inside-schema"]);
    });

    test("inside an entity body", async () => {
      expect(await codeList(inside(`ENTITY widget;\n  size : INTEGER;\n(*"demo_schema.widget.size"\nThe size.\n*)\nEND_ENTITY;`))).toEqual(["annotation-inside-schema"]);
    });

    test("inside a function body", async () => {
      const fn = `FUNCTION f(x : INTEGER) : INTEGER;\n(*"demo_schema.f"\nA function.\n*)\nRETURN (x);\nEND_FUNCTION;`;
      expect(await codeList(inside(`${ENTITY}\n${fn}`))).toEqual(["annotation-inside-schema"]);
    });

    test("an informal-proposition block inside is flagged too", async () => {
      const found = await codeList(inside(`ENTITY widget;\nWHERE\n  wr1: TRUE;\n--IP1:\nEND_ENTITY;\n(*"demo_schema.widget.wr:IP1"\nText.\n*)`));
      expect(found).toEqual(["annotation-inside-schema"]);
    });

    test("an unkeyed remark and a line remark inside draw nothing", async () => {
      expect(await codeList(inside(`${ENTITY}\n(* a note *)\n--"demo_schema.widget" a line remark`))).toEqual([]);
    });

    test("the same block after END_SCHEMA draws nothing", async () => {
      expect(await codeList(inside(ENTITY, `(*"demo_schema.widget"\nA widget.\n*)`))).toEqual([]);
    });

    test("a long-form schema with a keyed remark inside draws nothing", async () => {
      const text = `SCHEMA demo_mim_lf;\nENTITY widget;\n(*"demo_mim_lf.widget"\nx\n*)\nEND_ENTITY;\nEND_SCHEMA;\n`;
      expect(await codeList(text)).toEqual([]);
    });
  });
});
