# Lean 4 proofs behind EXPRESSsuite's type checks

Machine-checked ground truth for the attribute-reference scope and for these
validation diagnostics:

- attribute and group reference scope — ISO 10303-11:2004 12.7.3 (`x.a`: the
  entity, a supertype or a subtype; after `x\E`: E's own declaration;
  ambiguous, `ambiguous-attribute-reference`, when two entities among the
  entity and its supertypes declare the name, at any depth; declarations in
  subtypes never make it ambiguous, ruling 2026-11-21)
  and 12.7.4 (`x\E`: any entity in the same subtype/supertype graph).
  Definitions: `visible`, `component`, `resolve`, `resolveAfterGroup`
  (Inheritance.lean); the TypeScript walk is `ExpressP11Entity.getVisibleLevels`.

- `redeclaration-not-specialization` — ISO 10303-11:2004 9.2.3.4 a) with 9.2.7:
  the type of a redeclared attribute shall be the same as, or a specialization
  of, the original attribute's type. Relation: `spec` (Specialisation.lean).
  The domain of a select with extensions (8.4.2, 13.3.2), taken in the
  specification of the schema (clause 11, 11.4): `domainIn` and `specIter`
  (SelectExtension.lean); the TypeScript is `selectMembers` in
  `src/language/type-system/express-type-builder.ts` and `implicitClosure` in
  `src/language/express-p11-implicit-interfaces.ts`.
- `reference-statement-missing` and `reference-statement-incomplete` — ISO
  10303-11:2004 clause 11: a reference to a declaration of another schema is
  reported exactly when no item visible in the schema (`Visible`) is that
  declaration. Decision procedure: `reportedIn` (Interfaces.lean), a
  transcription of `checkReferencesAreImported`; theorem `reported_iff`.
- `redundant-declaration` — ISO 10303-11:2004 10.1 b read per kind (rulings
  2026-12-03): each kind of declaration is its own name domain, so a clash key
  is a kind and a name (`key`, `key_ne_of_kind_ne`, `Clash`, `clash_iff`), and
  a declaration is redundant if its name duplicates at least one other
  declaration name of the same kind, in a short form as in a long form
  (`RedundantDecl`). The check reports the error exactly at the redundant
  declarations: `redundantAt` (Interfaces.lean), theorem `redundantAt_iff`.
  Names are compared without regard to case (the model's `longForm = true`).
  Implicitly interfaced entity and defined data types (11.4) are grouped
  among themselves: `clashesAmong`, theorems `clashAmong_iff` and
  `clashAmong_named`.
- `index-on-non-aggregate` — ISO 10303-11:2004 12.6.1: the operand of an index
  qualifier shall be an aggregate value. Predicate: `notIndexable` (IndexOperand.lean):
  no value of the type can be indexed by any of the three indexing operators
  (12.3.1 binary, 12.5.1 string, 12.6.1 aggregate).
- `unqualified-group-reference` — ISO 10303-11:2004 12.7.4, Rules and
  restrictions: a group reference not further qualified with an attribute
  reference shall be an operand of `=` or `||`; `<>` is taken with `=`
  (12.2.1, 12.2.1.7). Decision procedure: `qualsOk`
  and `check` (GroupReference.lean); the TypeScript loop is `violatesAt`.
  `qualsOk_eq_kind` proves the restriction equal to threading the
  partial-complex-entity-value kind through the qualifiers (12.7.3, 12.7.4
  first paragraph, 12.6.1), which is why `x\e\f.a` and `x\e[i]` are reported.

`src/language/type-system/express-type-model.ts` is a clause-by-clause
transcription of these definitions and must be kept in lock-step with them.

## Build

```bash
export PATH="$HOME/.elan/bin:$PATH"   # toolchain pinned in lean-toolchain
lake build                            # exit 0 = every proof and every #guard passes
./check.sh                            # lake build, then: no sorry, axioms as stated below
```

Pure Lean 4 core, no Mathlib. `#guard` lines are build-checked facts: a
failing guard fails the build. CI runs `check.sh` in the `lean` job of
`.github/workflows/ci.yaml`, and the unit suite checks that every Lean name
cited in `src/`, `docs/` and this README occurs in the Lean code
(`src/test/lean-citations.test.ts`).

## Files

| File | Content | Status |
|------|---------|--------|
| `ExpressSuite/Specialisation.lean` | `Ty` type domain; `simpLe`, `aggLe`, `boundsOk`; `spec`/`specAll`/`specAny` (NEW operand resolved first, then ORIGINAL) | definitions, termination by construction |
| `ExpressSuite/Meta.lean` | `spec_refl`, `spec_top`; `spec_trans` for operands whose entities carry the supertype lists of one transitively closed table (`Closed`, `entOk`); `closedB` and `closed_of_closedB` decide closure of a finite table | proved, no `sorry` |
| `ExpressSuite/Soundness.lean` | `TypeP` value membership (eengine `kernel/type-p.lisp` transcription); `spec_sound`: if `spec new orig` then every value of `new` is a value of `orig`, under the same hypotheses as `spec_trans` | proved, no `sorry` |
| `ExpressSuite/IndexOperand.lean` | `indexableSimple`, `notIndexable`; `notIndexable_sound`: if `notIndexable t` then no value of `t` is indexable (binary, string or aggregate) | proved, no `sorry` |
| `ExpressSuite/GroupReference.lean` | qualifier lists and expressions abstracted to what 12.7.4 decides; `qualsOk` (the restriction), `violatesAt`/`reported` (the TypeScript loop), `kindAfter`/`okKind` (partial-value semantics), `check`/`wellKinded` over expressions; `qualsOk_iff_forall`, `reported_eq_nil_iff`, `reported_is_group`, `qualsOk_eq_kind`, `check_eq_wellKinded`, `qualsOk_mono`, `qualsOk_of_groupsAttrQualified` | proved, no `sorry`; issue 102, 12.7.4 EXAMPLE 1, `\|\|`, parentheses, `<>`, unary, parameters, chains and indexes `#guard` |
| `ExpressSuite/SelectExtension.lean` | SELECT declarations (`Decl`, `Family`); the domain of a select in a family of extensions: `declared` (its own items after those of its bases), `added` (the items of the selects based on it, transitively), `domain`, `asTy`; `lookup_append`, `declared_append` (a further select never changes what another select declares, so an extension does not admit the items of the other extensions of its base). The specification of a schema (clause 11, 11.4): `Item`, `Universe`, `step` (one round of 11.4), `specIter`, `Closed`; `closed_of_stable`, `closed_refs`, `closed_base` (a closed specification holds the base of every extension it holds); `domainIn` (the domain over the specification's selects), `domainFollow` (what the type builder computes); `domainFollow_eq`; `nameOf`, `prune` (a select's selectable items outside the specification are dropped, 11.4.2), `domainPruned`; `prune_append`, `domainPruned_follow` | proved, no `sorry`; the unit-test family, the multi-schema redeclarations, the specifications of the 11.4 and 11.4.2 EXAMPLEs, and the pruning of selectable items `#guard` |
| `ExpressSuite/Cases.lean` | the five wg12-step redeclarations (PRs #233 to #237) encoded from the published SMRLv8 text, the negative controls, and the standard's 9.2.3.4 EXAMPLE 2 and EXAMPLE 3; one supertype table for all of them, proved closed (`table_closed`), with every case type `entOk` for it | `#guard`, build-checked |
| `ExpressSuite/FpReproGt.lean` | two further valid narrowings (geometric_tolerance ARM) that a relation resolving only the NEW operand rejects | `#guard`, build-checked |
| `ExpressSuite/Interfaces.lean` | schema scopes (10.1 b, clause 11): `Export` (USE re-export), `Visible`, `Clash`; `step`/`iterate` (the implementation's loop), `visibleIn`, `clashesIn`; `iterate_sound`, `export_complete`, `export_of_stable` (the stop condition is exact), `export_ignores_reference` (11.3), `mem_visibleIn_iff`, `clash_iff`; `reportedIn` (the reference check), `visible_of_accepted`, `accepted_of_visible`, `reported_iff` (it reports exactly the declarations outside `Visible`); `key_ne_of_kind_ne`, `RedundantDecl`, `redundantAt`, `redundantAt_iff` (the warning exactly at the redundant declarations) | proved, no `sorry`; for `redundant-declaration`, repeats of one kind in a long and a short form, declarations of two and three kinds under one name `#guard`; for the reference check, USE and REFERENCE with and without lists, renames, chains (11.1 to 11.3) and the four kinds of declaration `#guard`; the 3074 shape, 11.3 EXAMPLE 2 (plain and chained), lists, renames (including onto a listed name), three-way clashes, propagation by USE, REFERENCE and listed item, USE-plus-REFERENCE routes, function-versus-rule referenceability, cycles and the case rules `#guard` |
| `ExpressSuite/Inheritance.lean` | finite inheritance graph; `Visible` (12.7.3) and `SameGraph` (12.7.4) as reachability; `visible` (ancestors then descendants, breadth-first, duplicate-free) and `component`; `mem_visible_iff`, `component_is_group_scope`, `visible_sub_component`, `visible_mono`, `resolve_unique`, `resolve_ambiguous_iff` (ambiguous exactly when two entities among the entity and its supertypes declare the name, at any depth), `resolve_below`, `ambiguous_stable` (a further subtype never changes whether a reference is ambiguous), `resolveAfterGroup_unique`, `visible_head`; termination of the fuelled closure by a pigeonhole lemma | proved, no `sorry`; b_spline, 9.2.3.3 and 12.7.3 examples `#guard` |

Axioms (`#print axioms`): `propext`, `Classical.choice`, `Quot.sound` only.

## Provenance and amendments

`Specialisation.lean`, `Meta.lean`, `Soundness.lean` and `FpReproGt.lean` are
vendored from a private Lean workstream (commit 5846f3b), where the relation
was written to decide redeclaration compatibility with both operands resolved.
Two amendments were made here on 2026-10-29, each found by
testing the check against the standard's own examples, and a third on
2026-11-21, found by an independent review of the proofs:

1. `aggLe`: "SET OF item is a specialization of BAG OF item" (9.2.7). The
   original required equal aggregate kinds and rejected 9.2.3.4 EXAMPLE 3.
2. `simpLe`: "integer and real are both specializations of number; integer is a
   specialization of real; boolean is a specialization of logical" (9.2.7).
   The original compared simple types by equality and rejected 9.2.3.4 EXAMPLE 2.

Both amendments change `TypeP` accordingly and re-prove `spec_refl`,
`spec_trans` and `spec_sound`.

3. 2026-11-21: the hypothesis of `spec_trans` and `spec_sound`. As vendored it
   was a closure property stated over arbitrary entity names and supertype
   lists. That property is false (an entity named "a" with no supertypes and
   another type named "a" with supertype "c" satisfy its premises, not its
   conclusion), so both theorems held vacuously. The hypothesis is now a
   supertype table `sup` that is transitively closed (`Closed`), with every
   entity in the operands carrying the list `sup` gives its name (`entOk`).
   `Cases.lean` proves one table closed (`table_closed`) and checks that every
   case type satisfies `entOk`, so the hypotheses can be met. The TypeScript
   builder gives each entity the transitive closure of its declared supertypes
   (`supertypesOf` in `src/language/type-system/express-type-builder.ts`),
   which is closed by construction; two entities of the same name declared in
   different schemas and met in one comparison are outside the hypothesis.

## What the model leaves out (by design, all in the permissive direction)

UNIQUE and OPTIONAL on aggregates, string/binary widths and real precision,
enumerations, GENERIC_ENTITY and AGGREGATE. The TypeScript builder maps these
to "unknown" and the validator reports nothing for them, so no diagnostic
rests on a construct outside the proofs.

## Reading of the standard

`spec` is denotational: `new` specializes `orig` when every value of `new` is
a value of `orig` (that is what `spec_sound` states). Defined types are seen
through on BOTH sides. 9.2.7 lists "a defined data type is a specialization of
the underlying data type" for the NEW side; 9.2.3.4 c) presupposes seeing
through a defined type on the ORIGINAL side. A relation that resolves only the
NEW side rejects the valid narrowings in `Cases.lean`.
