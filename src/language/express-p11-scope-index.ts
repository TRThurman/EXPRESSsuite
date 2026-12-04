import { AstNode, AstUtils, GrammarUtils, LangiumDocument } from "langium";
import { byUri } from "../utils/file-filter.js";
import { ImplicitInterfaceIndex, buildImplicitInterfaceIndex, implicitClosure } from "./express-p11-implicit-interfaces.js";
import type { Range } from "vscode-languageserver";
import {
  Named_type_or_rename,
  Reference_clause,
  Resource_or_rename,
  SchemaDefinition,
  Use_clause,
  isEntityDefinition,
  isExpressFile,
  isFunctionDefinition,
  isProcedureDefinition,
  isReference_clause,
  isRule_decl,
  isSubtypeConstraintDefinition,
  isTypeDefinition,
  isUse_clause,
} from "./generated/ast.js";

/**
 * Schema scopes and the identifiers visible in them, ISO 10303-11:2004 10.1 b
 * and clause 11, as decided by `lean/ExpressSuite/Interfaces.lean`:
 *
 * - `exportOf` is `Export` (the items a schema re-exports along USE chains):
 *   its local named data types, its listed USE items under their effective
 *   names, and the `Export` of every schema it fully USEs (11.1: "declared
 *   within or use'd by"; 11.3: use chains, renames). REFERENCE'd items are
 *   never in it (11.3: "it is not possible to chain reference's").
 * - `visibleIn` is `Visible`: the schema's own declarations of every kind, its
 *   listed and full USE arrivals, and its REFERENCE arrivals, where a full
 *   REFERENCE FROM t brings the constants, entities, functions, procedures and
 *   types declared in t and everything t use's (11.2, fourth sentence; ruling
 *   2026-10-30: the clause wins).
 * - `clashesIn` is `Clash`: one name, two or more different declarations of
 *   one kind. One declaration reached by several routes counts once (10.1 b,
 *   second sentence). Implicitly interfaced entity and defined data types
 *   (11.4) are grouped among themselves only (`clashesAmong`); implicitly
 *   interfaced declarations of the other kinds play no part.
 *
 * Identifier keys. Each kind of declaration is its own name domain, disjoint
 * from the others, so the key is the kind and the name (project ruling
 * 2026-12-03; 10.1 b counts an identifier once across kinds). Names are
 * compared without regard to case in every schema, entity names included
 * (ISO 10303-11:2004 7.1.2; project ruling 2026-12-03; `key` with
 * `longForm = true` in the Lean model).
 */
export type ScopeDeclKind = "ENTITY" | "TYPE" | "FUNCTION" | "PROCEDURE" | "RULE" | "SUBTYPE_CONSTRAINT" | "CONSTANT";

/** A declaration that defines an identifier in a schema scope (ISO 10303-11:2004 Table 9). */
export type ScopeDecl = {
  kind: ScopeDeclKind;
  name: string;
  /** The whole declaration (a `Rule_decl` for a rule). */
  node: AstNode;
  /** The node that carries the `name` property (the `Rule_head` for a rule). */
  anchor: AstNode;
  schema: string;
  uri: string;
};

export type ScopeRoute =
  | { kind: "local" }
  /** Implicitly interfaced (11.4): named in no interface specification of the schema. */
  | { kind: "implicit" }
  | {
      kind: "use" | "reference";
      spec: Use_clause | Reference_clause;
      /** The listed item, when the interface names its items. */
      item?: Named_type_or_rename | Resource_or_rename;
      /** Schemas passed through, nearest first; empty for a declaration of the interfaced schema itself. */
      chain: string[];
    };

export type ScopeArrival = { decl: ScopeDecl; effectiveName: string; route: ScopeRoute };

export type ScopeClash = {
  /** The identifier as first seen in this scope. */
  identifier: string;
  key: string;
  /** Distinct declarations, in order of first arrival. */
  declarations: ScopeDecl[];
  /** Every arrival in this schema under the key. */
  arrivals: ScopeArrival[];
  longForm: boolean;
};

type ExportEntry = { decl: ScopeDecl; effectiveName: string; chain: string[] };

type SchemaRecord = {
  node: SchemaDefinition;
  name: string;
  uri: string;
  /** The domain of the schema's document (express-p11-domains.ts). */
  domain: string;
  locals: ScopeDecl[];
  /** The first local declaration of each lower-case name. */
  localsByLowerName: Map<string, ScopeDecl>;
  specs: Array<Use_clause | Reference_clause>;
  exports: Map<string, ExportEntry>;
};

const REFERENCEABLE: ReadonlySet<ScopeDeclKind> = new Set(["CONSTANT", "ENTITY", "FUNCTION", "PROCEDURE", "TYPE"]);
const NAMED_TYPES: ReadonlySet<ScopeDeclKind> = new Set(["ENTITY", "TYPE"]);

export function isLongFormSchemaName(name: string): boolean {
  return /_lf$/i.test(name);
}

/** The range of a declaration's name, for related information and command output. */
export function declarationNameRange(decl: ScopeDecl): Range | undefined {
  return GrammarUtils.findNodeForProperty(decl.anchor.$cstNode, "name")?.range ?? decl.anchor.$cstNode?.range;
}

export class ExpressP11ScopeIndex {
  private records = new Map<SchemaDefinition, SchemaRecord>();
  /** Records per schema name, in document order. */
  private byName = new Map<string, SchemaRecord[]>();
  /** Records per lower-case schema name, in document order. */
  private byLowerName = new Map<string, SchemaRecord[]>();
  /** Records per domain and schema name, in document order: an interface specification names a schema of its own domain. */
  private byDomainName = new Map<string, SchemaRecord[]>();
  private declIds = new WeakMap<AstNode, number>();
  private nextDeclId = 0;
  private clashCache = new Map<SchemaDefinition, ScopeClash[]>();
  private specificationCache = new Map<SchemaDefinition, ReadonlySet<AstNode>>();
  private implicitIndex: ImplicitInterfaceIndex | undefined;

  /**
   * `domainOf` gives each document its domain (express-p11-domains.ts); an interface specification
   * is resolved only among the schemas of the referencing schema's domain. Without it every
   * document is in one domain.
   */
  build(documents: LangiumDocument[], domainOf: (document: LangiumDocument) => string = () => ""): void {
    this.records = new Map();
    this.byName = new Map();
    this.byLowerName = new Map();
    this.byDomainName = new Map();
    this.declIds = new WeakMap();
    this.nextDeclId = 0;
    this.clashCache = new Map();
    this.specificationCache = new Map();
    this.implicitIndex = undefined;
    for (const document of [...documents].sort(byUri)) {
      const file = document.parseResult.value;
      if (!isExpressFile(file)) continue;
      const uri = document.uri.toString();
      for (const schema of file.schemas ?? []) {
        if (!schema.name) continue;
        const locals = this.collectLocals(schema, uri);
        const localsByLowerName = new Map<string, ScopeDecl>();
        for (const decl of locals) {
          const lower = decl.name.toLowerCase();
          if (!localsByLowerName.has(lower)) localsByLowerName.set(lower, decl);
        }
        const record: SchemaRecord = {
          node: schema,
          name: schema.name,
          uri,
          domain: domainOf(document),
          locals,
          localsByLowerName,
          specs: (schema.body?.specifications ?? []).filter(
            (spec): spec is Use_clause | Reference_clause => isUse_clause(spec) || isReference_clause(spec)
          ),
          exports: new Map(),
        };
        this.records.set(schema, record);
        const named = this.byName.get(schema.name);
        if (named) named.push(record);
        else this.byName.set(schema.name, [record]);
        const lowerName = schema.name.toLowerCase();
        const lowerNamed = this.byLowerName.get(lowerName);
        if (lowerNamed) lowerNamed.push(record);
        else this.byLowerName.set(lowerName, [record]);
        const domainKey = `${record.domain}\u0000${schema.name}`;
        const inDomain = this.byDomainName.get(domainKey);
        if (inDomain) inDomain.push(record);
        else this.byDomainName.set(domainKey, [record]);
      }
    }
    this.computeExports();
  }

  /** Schemas whose own declarations include `name` (compared without regard to case); long forms are left out. */
  declaringSchemas(name: string): string[] {
    const lower = name.toLowerCase();
    const schemas: string[] = [];
    for (const record of this.records.values()) {
      if (isLongFormSchemaName(record.name) || schemas.includes(record.name)) continue;
      if (record.localsByLowerName.has(lower)) schemas.push(record.name);
    }
    return schemas;
  }

  /** The declaration `name` that `schema` declares itself (names compared without regard to case). */
  localDeclaration(schema: string, name: string): ScopeDecl | undefined {
    const lower = name.toLowerCase();
    for (const record of this.byLowerName.get(schema.toLowerCase()) ?? []) {
      const found = record.localsByLowerName.get(lower);
      if (found) return found;
    }
    return undefined;
  }

  /** True when a schema of that name (any case) is in the workspace. */
  hasSchema(name: string): boolean {
    return this.byLowerName.has(name.toLowerCase());
  }

  /** Names declared by more than one schema of one domain (a duplicated file, such as a kept previous version). */
  get shadowedSchemaNames(): string[] {
    const names = new Set<string>();
    for (const records of this.byDomainName.values()) if (records.length > 1) names.add(records[0].name);
    return [...names];
  }

  /**
   * The schema an interface specification names, among the schemas of the referencing schema's
   * domain: a same-named schema in the same document first, else the first in workspace order.
   */
  private resolveTarget(from: SchemaRecord, name: string): SchemaRecord | undefined {
    const candidates = this.byDomainName.get(`${from.domain}\u0000${name}`);
    if (!candidates || candidates.length === 0) return undefined;
    return candidates.find((candidate) => candidate.uri === from.uri) ?? candidates[0];
  }

  exportOf(schema: SchemaDefinition | string): ScopeArrival[] {
    const record = typeof schema === "string" ? this.byName.get(schema)?.[0] : this.records.get(schema);
    if (!record) return [];
    return [...record.exports.values()].map((entry) => ({
      decl: entry.decl,
      effectiveName: entry.effectiveName,
      route: { kind: "local" as const },
    }));
  }

  visibleIn(schema: SchemaDefinition): ScopeArrival[] {
    const record = this.records.get(schema);
    if (!record) return [];
    const arrivals: ScopeArrival[] = record.locals.map((decl) => ({ decl, effectiveName: decl.name, route: { kind: "local" } }));
    for (const spec of record.specs) {
      const target = this.resolveTarget(record, spec.schema.$refText);
      if (!target) continue;
      const kind = isUse_clause(spec) ? "use" : "reference";
      const pool = kind === "use" ? [...target.exports.values()] : this.referenceable(target);
      if (spec.resources.length === 0) {
        for (const entry of pool) {
          arrivals.push({ decl: entry.decl, effectiveName: entry.effectiveName, route: { kind, spec, chain: entry.chain } });
        }
        continue;
      }
      for (const item of spec.resources as Array<Named_type_or_rename | Resource_or_rename>) {
        const written = item.resource.$refText;
        if (!written) continue;
        for (const entry of resolveIn(pool, written)) {
          const effectiveName = item.isRenamed && item.name ? item.name : entry.effectiveName;
          arrivals.push({ decl: entry.decl, effectiveName, route: { kind, spec, item, chain: entry.chain } });
        }
      }
    }
    return arrivals;
  }

  /**
   * The schema-level declarations of `schema`'s specification: those visible in
   * it (`visibleIn`, 11.1 to 11.3) and those implicitly interfaced (11.4),
   * drawn from the schemas it reaches through its interface specifications
   * (`implicitClosure`). This is what the schema means, as opposed to what the
   * workspace happens to contain. Cached until the next build.
   */
  specificationOf(schema: SchemaDefinition): ReadonlySet<AstNode> {
    const cached = this.specificationCache.get(schema);
    if (cached) return cached;
    const record = this.records.get(schema);
    if (!record) return new Set();
    if (!this.implicitIndex) this.implicitIndex = buildImplicitInterfaceIndex([...this.records.values()].flatMap((r) => r.locals.map((decl) => decl.node)));
    const universe = new Set<AstNode>();
    for (const reached of this.reachableSchemas(record)) for (const decl of reached.locals) universe.add(decl.node);
    const seed = this.visibleIn(schema).map((arrival) => arrival.decl.node);
    const specification = implicitClosure(seed, universe, this.implicitIndex);
    this.specificationCache.set(schema, specification);
    return specification;
  }

  /** The schema and every schema it reaches through USE and REFERENCE specifications, transitively. */
  private reachableSchemas(start: SchemaRecord): SchemaRecord[] {
    const reached = new Set<SchemaRecord>([start]);
    const queue = [start];
    while (queue.length > 0) {
      const record = queue.pop()!;
      for (const spec of record.specs) {
        const target = this.resolveTarget(record, spec.schema.$refText);
        if (target && !reached.has(target)) {
          reached.add(target);
          queue.push(target);
        }
      }
    }
    return [...reached];
  }

  clashesIn(schema: SchemaDefinition): ScopeClash[] {
    const cached = this.clashCache.get(schema);
    if (cached) return cached;
    const record = this.records.get(schema);
    if (!record) return [];
    const longForm = isLongFormSchemaName(record.name);
    // Visible declarations clash with one another (11.1 to 11.3); implicitly interfaced entity and
    // defined data types clash only with one another (11.4): an implicit declaration is named on no
    // line of the schema, so it does not contend with a name the schema declares or interfaces.
    const clashes: ScopeClash[] = [];
    for (const pool of [this.visibleIn(schema), this.implicitNamedTypes(schema)]) {
      const groups = new Map<string, ScopeArrival[]>();
      for (const arrival of pool) {
        const key = scopeKey(arrival);
        const group = groups.get(key);
        if (group) group.push(arrival);
        else groups.set(key, [arrival]);
      }
      for (const [key, arrivals] of groups) {
        const declarations: ScopeDecl[] = [];
        const seen = new Set<number>();
        for (const arrival of arrivals) {
          const id = this.declId(arrival.decl.node);
          if (seen.has(id)) continue;
          seen.add(id);
          declarations.push(arrival.decl);
        }
        if (declarations.length < 2) continue;
        clashes.push({ identifier: arrivals[0].effectiveName, key, declarations, arrivals, longForm });
      }
    }
    clashes.sort((left, right) => left.key.localeCompare(right.key));
    this.clashCache.set(schema, clashes);
    return clashes;
  }

  /**
   * The entity data types and defined data types that are in the schema's specification
   * (`specificationOf`) without being visible in it: those implicitly interfaced (11.4).
   * Implicitly interfaced functions, procedures, constants, rules and subtype constraints
   * are left out (project ruling 2026-12-03).
   */
  private implicitNamedTypes(schema: SchemaDefinition): ScopeArrival[] {
    const record = this.records.get(schema);
    if (!record || record.specs.length === 0) return [];
    const visible = new Set(this.visibleIn(schema).map((arrival) => arrival.decl.node));
    const specification = this.specificationOf(schema);
    const arrivals: ScopeArrival[] = [];
    for (const reached of this.reachableSchemas(record)) {
      for (const decl of reached.locals) {
        if (!NAMED_TYPES.has(decl.kind) || visible.has(decl.node) || !specification.has(decl.node)) continue;
        arrivals.push({ decl, effectiveName: decl.name, route: { kind: "implicit" } });
      }
    }
    return arrivals;
  }

  private collectLocals(schema: SchemaDefinition, uri: string): ScopeDecl[] {
    const locals: ScopeDecl[] = [];
    const add = (kind: ScopeDeclKind, name: string | undefined, node: AstNode, anchor: AstNode = node) => {
      if (name) locals.push({ kind, name, node, anchor, schema: schema.name, uri });
    };
    for (const declaration of schema.body?.declarations ?? []) {
      if (isEntityDefinition(declaration)) add("ENTITY", declaration.name, declaration);
      else if (isTypeDefinition(declaration)) add("TYPE", declaration.name, declaration);
      else if (isFunctionDefinition(declaration)) add("FUNCTION", declaration.name, declaration);
      else if (isProcedureDefinition(declaration)) add("PROCEDURE", declaration.name, declaration);
      else if (isSubtypeConstraintDefinition(declaration)) add("SUBTYPE_CONSTRAINT", declaration.name, declaration);
      else if (isRule_decl(declaration)) add("RULE", declaration.ruleHead?.name, declaration, declaration.ruleHead ?? declaration);
    }
    for (const constant of schema.body?.constant?.items ?? []) add("CONSTANT", constant.name, constant);
    return locals;
  }

  /**
   * `Export` as a least fixed point over the USE graph: seeded with each
   * schema's local named data types, then grown by its USE interfaces until a
   * round adds nothing. Lean: every entry produced is in `Export`
   * (`iterate_sound`), and a table that a round cannot grow contains all of
   * `Export` (`export_of_stable`), so stopping at "no change" is exact. The
   * cap only guards against a runaway: a derivation visits each (schema,
   * effective name) state at most once, and a new effective name needs a
   * rename, so schemas × (1 + renames) rounds always suffice.
   */
  private computeExports(): void {
    for (const record of this.records.values()) {
      record.exports = new Map();
      for (const decl of record.locals) {
        if (NAMED_TYPES.has(decl.kind)) this.addExport(record, { decl, effectiveName: decl.name, chain: [] });
      }
    }
    let renames = 0;
    for (const record of this.records.values()) {
      for (const spec of record.specs) for (const item of spec.resources) if (item.isRenamed) renames++;
    }
    const bound = this.records.size * (1 + renames) + 2;
    for (let round = 0; round < bound; round++) {
      let changed = false;
      for (const record of this.records.values()) {
        for (const spec of record.specs) {
          if (!isUse_clause(spec)) continue;
          const target = this.resolveTarget(record, spec.schema.$refText);
          if (!target || target === record) continue;
          if (spec.resources.length === 0) {
            for (const entry of target.exports.values()) {
              if (this.addExport(record, { decl: entry.decl, effectiveName: entry.effectiveName, chain: [target.name, ...entry.chain] })) changed = true;
            }
            continue;
          }
          for (const item of spec.resources) {
            const written = item.resource.$refText;
            if (!written) continue;
            for (const entry of resolveIn([...target.exports.values()], written)) {
              const effectiveName = item.isRenamed && item.name ? item.name : entry.effectiveName;
              if (this.addExport(record, { decl: entry.decl, effectiveName, chain: [target.name, ...entry.chain] })) changed = true;
            }
          }
        }
      }
      if (!changed) return;
    }
  }

  private addExport(record: SchemaRecord, entry: ExportEntry): boolean {
    const key = `${this.declId(entry.decl.node)}\u0000${entry.effectiveName}`;
    if (record.exports.has(key)) return false;
    record.exports.set(key, entry);
    return true;
  }

  /** What a REFERENCE FROM t may name: t's referenceable declarations and everything t use's (11.2). */
  private referenceable(target: SchemaRecord): ExportEntry[] {
    const pool: ExportEntry[] = [];
    const seen = new Set<string>();
    const push = (entry: ExportEntry) => {
      const key = `${this.declId(entry.decl.node)}\u0000${entry.effectiveName}`;
      if (seen.has(key)) return;
      seen.add(key);
      pool.push(entry);
    };
    for (const decl of target.locals) if (REFERENCEABLE.has(decl.kind)) push({ decl, effectiveName: decl.name, chain: [] });
    for (const entry of target.exports.values()) push(entry);
    return pool;
  }

  private declId(node: AstNode): number {
    let id = this.declIds.get(node);
    if (id === undefined) {
      id = this.nextDeclId++;
      this.declIds.set(node, id);
    }
    return id;
  }
}

/** Entries whose effective name is the written one: exact spelling first; otherwise any case for a non-entity. */
function resolveIn(pool: ExportEntry[], written: string): ExportEntry[] {
  const exact = pool.filter((entry) => entry.effectiveName === written);
  if (exact.length > 0) return exact;
  const lower = written.toLowerCase();
  return pool.filter((entry) => entry.decl.kind !== "ENTITY" && entry.effectiveName.toLowerCase() === lower);
}

/** `key` in lean/ExpressSuite/Interfaces.lean: the kind, then the name as the case rules compare it. */
function scopeKey(arrival: ScopeArrival): string {
  return `${arrival.decl.kind} ${arrival.effectiveName.toLowerCase()}`;
}

export function documentUriOf(node: AstNode): string {
  return AstUtils.getDocument(node).uri.toString();
}
