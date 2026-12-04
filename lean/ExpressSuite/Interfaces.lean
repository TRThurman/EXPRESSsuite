/-
  Interfaces.lean — ISO 10303-11:2004 10.1 b and clause 11: which identifiers
  are visible in a schema's scope, and when two of them clash.

  10.1 b: "Within a single scope an identifier may be declared, or explicitly
  interfaced (see clause 11), once only. An entity or type identifier which
  has been explicitly interfaced into the current schema via two, or more,
  routes which share the same initial declaration is counted only once."
  11.1: a USE with no names interfaces "all of the named data types declared
  within or use'd by the foreign schema", as if declared locally.
  11.2: a REFERENCE with no names makes visible "all the EXPRESS items
  declared in or use'd by the foreign schema" (ruling 2026-10-30: the clause
  wins); a reference'd item is not treated as local.
  11.3: use chains and renames (`USE FROM s2 (e2)` equals
  `USE FROM s1 (e1 AS e2)`); "it is not possible to chain reference's".
  11.4: implicitly interfaced items are not visible, so they are not modelled.

  Modelled over a workspace `String → Option Schema`:

    Export ws s i     the items schema s re-exports along USE chains (11.1,
                      11.3), as an inductive predicate.
    step ws F         one round of the implementation's loop
                      (`ExpressP11ScopeIndex.computeExports`): local named
                      data types plus what the USE interfaces bring from the
                      table F.  iterate ws n = step^n ∅.
    Visible ws s i    the items visible in s: locals, USE arrivals, REFERENCE
                      arrivals (11.2 reading above).
    visibleIn ws E s  the implementation's `visibleIn`, given an export table.
    Clash ws lf s k   two different declarations visible in s under one key.
    clashesIn         the implementation's `clashesIn`.

  Proved:
    iterate_sound        every entry the loop produces is in Export
    export_complete      every Export item appears after finitely many rounds
    export_of_stable     when a round adds nothing, the table contains Export
    stable_iff_export    so the loop's stop condition yields exactly Export
    export_ignores_reference   REFERENCE specifications never feed Export (11.3)
    mem_visibleIn_iff    visibleIn computes exactly Visible
    clash_iff            clashesIn reports exactly the Clash keys
    reported_iff         reportedIn, the reference check
                         (reference-statement-missing), reports a reference to
                         a declaration of another schema exactly when no item
                         visible in the schema is that declaration
    findingAt_redundant_iff, findingAt_duplicate_iff, findingAt_none_iff
                         what checkDuplicateInterfacedDeclarations reports at a
                         declaration: redundant-declaration exactly when, in a
                         long form, another declaration of its kind shares its
                         name and none of another kind does (ruling 2026-12-03)

  Keys: in a short form an entity name is case-significant and every other
  kind is compared without regard to case (rulings 2026-10-29/30); in a long
  form every identifier is compared without regard to case (WG11 N239).
  The implementation's tolerance of writing a non-entity item name in another
  case inside an interface list is outside the model (exact names here).
  Core Lean 4 only, no Mathlib.
-/
namespace Interfaces

inductive Kind
  | entity | type | function | procedure | rule | subtypeConstraint | constant
deriving DecidableEq, Repr

/-- Named data types: what USE may interface (clause 11, 11.1). -/
def Kind.namedType : Kind → Bool
  | .entity | .type => true
  | _ => false

/-- What REFERENCE may interface: "all declarations except rules and schemas" (clause 11); subtype constraints are not listed in 11.2. -/
def Kind.referenceable : Kind → Bool
  | .rule | .subtypeConstraint => false
  | _ => true

structure Decl where
  id   : Nat
  kind : Kind
  name : String
deriving DecidableEq, Repr

inductive Mode
  | use | ref
deriving DecidableEq, Repr

/-- An interface specification: `items = none` interfaces the whole schema; `some l` lists (written name, rename). -/
structure Spec where
  target : String
  mode   : Mode
  items  : Option (List (String × Option String))
deriving Repr

structure Schema where
  decls : List Decl
  specs : List Spec
deriving Repr

abbrev Workspace := String → Option Schema

/-- A declaration visible under an effective name. -/
structure Item where
  decl : Decl
  name : String
deriving DecidableEq, Repr

def rename (w : String) (r : Option String) : String := r.getD w

/-! ## Export: what a schema re-exports along USE chains -/

inductive Export (ws : Workspace) : String → Item → Prop
  | decl {s sch d} :
      ws s = some sch → d ∈ sch.decls → d.kind.namedType = true →
      Export ws s ⟨d, d.name⟩
  | useAll {s sch sp i} :
      ws s = some sch → sp ∈ sch.specs → sp.mode = .use → sp.items = none →
      Export ws sp.target i → Export ws s i
  | useItem {s sch sp l p i} :
      ws s = some sch → sp ∈ sch.specs → sp.mode = .use → sp.items = some l →
      p ∈ l → Export ws sp.target i → i.name = p.1 →
      Export ws s ⟨i.decl, rename p.1 p.2⟩

abbrev Table := String → List Item

def localsOf (sch : Schema) : List Item :=
  (sch.decls.filter (fun d => d.kind.namedType)).map (fun d => ⟨d, d.name⟩)

/-- Items of `pool` written as `p.1`, under the effective name `rename p.1 p.2`. -/
def pick (pool : List Item) (p : String × Option String) : List Item :=
  (pool.filter (fun i => i.name == p.1)).map (fun i => ⟨i.decl, rename p.1 p.2⟩)

/-- One round of the implementation's loop over one schema. -/
def step (ws : Workspace) (F : Table) (s : String) : List Item :=
  match ws s with
  | none => []
  | some sch =>
    localsOf sch ++
    sch.specs.flatMap (fun sp =>
      if sp.mode = .use then
        match sp.items with
        | none => F sp.target
        | some l => l.flatMap (pick (F sp.target))
      else [])

def iterate (ws : Workspace) : Nat → Table
  | 0 => fun _ => []
  | n + 1 => step ws (iterate ws n)

theorem mem_pick {pool : List Item} {p : String × Option String} {j : Item} :
    j ∈ pick pool p ↔ ∃ i, i ∈ pool ∧ i.name = p.1 ∧ j = ⟨i.decl, rename p.1 p.2⟩ := by
  unfold pick
  constructor
  · intro h
    obtain ⟨i, hi, rfl⟩ := List.mem_map.mp h
    obtain ⟨hmem, hname⟩ := List.mem_filter.mp hi
    exact ⟨i, hmem, by simpa using hname, rfl⟩
  · rintro ⟨i, hmem, hname, rfl⟩
    exact List.mem_map.mpr ⟨i, List.mem_filter.mpr ⟨hmem, by simpa using hname⟩, rfl⟩

theorem mem_localsOf {sch : Schema} {j : Item} :
    j ∈ localsOf sch ↔ ∃ d, d ∈ sch.decls ∧ d.kind.namedType = true ∧ j = ⟨d, d.name⟩ := by
  unfold localsOf
  constructor
  · intro h
    obtain ⟨d, hd, rfl⟩ := List.mem_map.mp h
    obtain ⟨hmem, hk⟩ := List.mem_filter.mp hd
    exact ⟨d, hmem, hk, rfl⟩
  · rintro ⟨d, hmem, hk, rfl⟩
    exact List.mem_map.mpr ⟨d, List.mem_filter.mpr ⟨hmem, hk⟩, rfl⟩

/-- What one USE specification contributes from a table. -/
theorem mem_step {ws : Workspace} {F : Table} {s : String} {j : Item} :
    j ∈ step ws F s ↔
      ∃ sch, ws s = some sch ∧
        (j ∈ localsOf sch ∨
         ∃ sp, sp ∈ sch.specs ∧ sp.mode = .use ∧
           ((sp.items = none ∧ j ∈ F sp.target) ∨
            ∃ l p, sp.items = some l ∧ p ∈ l ∧ j ∈ pick (F sp.target) p)) := by
  unfold step
  constructor
  · intro h
    split at h
    · simp [iterate] at h
    · rename_i sch hs
      refine ⟨sch, hs, ?_⟩
      rcases List.mem_append.mp h with hl | hr
      · exact Or.inl hl
      · right
        obtain ⟨sp, hsp, hj⟩ := List.mem_flatMap.mp hr
        refine ⟨sp, hsp, ?_⟩
        by_cases hm : sp.mode = .use
        · refine ⟨hm, ?_⟩
          simp only [hm, if_true] at hj
          split at hj
          · exact Or.inl ⟨by assumption, hj⟩
          · rename_i l hl
            obtain ⟨p, hp, hjp⟩ := List.mem_flatMap.mp hj
            exact Or.inr ⟨l, p, hl, hp, hjp⟩
        · simp [hm] at hj
  · rintro ⟨sch, hs, h⟩
    simp only [hs]
    apply List.mem_append.mpr
    rcases h with hl | ⟨sp, hsp, hm, hr⟩
    · exact Or.inl hl
    · right
      apply List.mem_flatMap.mpr
      refine ⟨sp, hsp, ?_⟩
      simp only [hm, if_true]
      rcases hr with ⟨hi, hj⟩ | ⟨l, p, hl, hp, hjp⟩
      · simp [hi, hj]
      · simp only [hl]
        exact List.mem_flatMap.mpr ⟨p, hp, hjp⟩

/-- Soundness of one round: with a sound table, every produced entry is in Export. -/
theorem step_sound {ws : Workspace} {F : Table}
    (hF : ∀ t j, j ∈ F t → Export ws t j) :
    ∀ s j, j ∈ step ws F s → Export ws s j := by
  intro s j h
  obtain ⟨sch, hs, h⟩ := mem_step.mp h
  rcases h with hl | ⟨sp, hsp, hm, hr⟩
  · obtain ⟨d, hd, hk, rfl⟩ := mem_localsOf.mp hl
    exact Export.decl hs hd hk
  · rcases hr with ⟨hi, hj⟩ | ⟨l, p, hl, hp, hjp⟩
    · exact Export.useAll hs hsp hm hi (hF _ _ hj)
    · obtain ⟨i, hi, hn, rfl⟩ := mem_pick.mp hjp
      exact Export.useItem hs hsp hm hl hp (hF _ _ hi) hn

theorem iterate_sound (ws : Workspace) : ∀ n s j, j ∈ iterate ws n s → Export ws s j := by
  intro n
  induction n with
  | zero => intro s j h; simp [iterate] at h
  | succ n ih => intro s j h; exact step_sound (fun t j hj => ih t j hj) s j h

/-- Monotonicity of a round in its table. -/
theorem step_mono {ws : Workspace} {F G : Table} (h : ∀ t j, j ∈ F t → j ∈ G t) :
    ∀ s j, j ∈ step ws F s → j ∈ step ws G s := by
  intro s j hj
  obtain ⟨sch, hs, hj⟩ := mem_step.mp hj
  apply mem_step.mpr
  refine ⟨sch, hs, ?_⟩
  rcases hj with hl | ⟨sp, hsp, hm, hr⟩
  · exact Or.inl hl
  · right
    refine ⟨sp, hsp, hm, ?_⟩
    rcases hr with ⟨hi, hjF⟩ | ⟨l, p, hl, hp, hjp⟩
    · exact Or.inl ⟨hi, h _ _ hjF⟩
    · right
      obtain ⟨i, hi, hn, rfl⟩ := mem_pick.mp hjp
      exact ⟨l, p, hl, hp, mem_pick.mpr ⟨i, h _ _ hi, hn, rfl⟩⟩

theorem iterate_mono (ws : Workspace) : ∀ n s j, j ∈ iterate ws n s → j ∈ iterate ws (n + 1) s := by
  intro n
  induction n with
  | zero => intro s j h; simp [iterate] at h
  | succ n ih => intro s j h; exact step_mono (fun t j hj => ih t j hj) s j h

theorem iterate_le (ws : Workspace) {m n : Nat} (hmn : m ≤ n) :
    ∀ s j, j ∈ iterate ws m s → j ∈ iterate ws n s := by
  induction hmn with
  | refl => intro s j h; exact h
  | step _ ih => intro s j h; exact iterate_mono ws _ s j (ih s j h)

/-- Completeness: every Export item appears after finitely many rounds. -/
theorem export_complete {ws : Workspace} {s : String} {i : Item} (h : Export ws s i) :
    ∃ n, i ∈ iterate ws n s := by
  induction h with
  | decl hs hd hk =>
    refine ⟨1, ?_⟩
    exact mem_step.mpr ⟨_, hs, Or.inl (mem_localsOf.mpr ⟨_, hd, hk, rfl⟩)⟩
  | useAll hs hsp hm hi _ ih =>
    obtain ⟨n, hn⟩ := ih
    exact ⟨n + 1, mem_step.mpr ⟨_, hs, Or.inr ⟨_, hsp, hm, Or.inl ⟨hi, hn⟩⟩⟩⟩
  | useItem hs hsp hm hl hp _ hn ih =>
    obtain ⟨n, hin⟩ := ih
    exact ⟨n + 1, mem_step.mpr ⟨_, hs, Or.inr ⟨_, hsp, hm, Or.inr ⟨_, _, hl, hp, mem_pick.mpr ⟨_, hin, hn, rfl⟩⟩⟩⟩⟩

/-- A table that a round cannot grow contains Export: the loop may stop at "no change". -/
theorem export_of_stable {ws : Workspace} {F : Table}
    (hstable : ∀ t j, j ∈ step ws F t → j ∈ F t) :
    ∀ s i, Export ws s i → i ∈ F s := by
  intro s i h
  induction h with
  | decl hs hd hk =>
    exact hstable _ _ (mem_step.mpr ⟨_, hs, Or.inl (mem_localsOf.mpr ⟨_, hd, hk, rfl⟩)⟩)
  | useAll hs hsp hm hi _ ih =>
    exact hstable _ _ (mem_step.mpr ⟨_, hs, Or.inr ⟨_, hsp, hm, Or.inl ⟨hi, ih⟩⟩⟩)
  | useItem hs hsp hm hl hp _ hn ih =>
    exact hstable _ _ (mem_step.mpr ⟨_, hs, Or.inr ⟨_, hsp, hm, Or.inr ⟨_, _, hl, hp, mem_pick.mpr ⟨_, ih, hn, rfl⟩⟩⟩⟩)

/-- The loop's stop condition: a sound, stable table is exactly Export. -/
theorem stable_iff_export {ws : Workspace} {F : Table}
    (hsound : ∀ t j, j ∈ F t → Export ws t j)
    (hstable : ∀ t j, j ∈ step ws F t → j ∈ F t) :
    ∀ s i, i ∈ F s ↔ Export ws s i :=
  fun s i => ⟨hsound s i, export_of_stable hstable s i⟩

/-- In particular, when round n + 1 adds nothing to round n, round n is Export. -/
theorem iterate_stable_is_export (ws : Workspace) (n : Nat)
    (hstable : ∀ t j, j ∈ iterate ws (n + 1) t → j ∈ iterate ws n t) :
    ∀ s i, i ∈ iterate ws n s ↔ Export ws s i :=
  stable_iff_export (iterate_sound ws n) hstable

/-! ## 11.3: reference does not chain — Export never looks at a REFERENCE specification -/

def dropRef (ws : Workspace) : Workspace :=
  fun s => (ws s).map (fun sch => { sch with specs := sch.specs.filter (fun sp => sp.mode == Mode.use) })

theorem dropRef_some {ws : Workspace} {s : String} {sch : Schema} (h : ws s = some sch) :
    dropRef ws s = some { sch with specs := sch.specs.filter (fun sp => sp.mode == Mode.use) } := by
  simp [dropRef, h]

theorem export_ignores_reference (ws : Workspace) (s : String) (i : Item) :
    Export (dropRef ws) s i ↔ Export ws s i := by
  constructor
  · intro h
    induction h with
    | decl hs hd hk =>
      simp only [dropRef, Option.map_eq_some_iff] at hs
      obtain ⟨sch, hs, rfl⟩ := hs
      exact Export.decl hs hd hk
    | useAll hs hsp hm hi _ ih =>
      simp only [dropRef, Option.map_eq_some_iff] at hs
      obtain ⟨sch, hs, rfl⟩ := hs
      exact Export.useAll hs (List.mem_filter.mp hsp).1 hm hi ih
    | useItem hs hsp hm hl hp _ hn ih =>
      simp only [dropRef, Option.map_eq_some_iff] at hs
      obtain ⟨sch, hs, rfl⟩ := hs
      exact Export.useItem hs (List.mem_filter.mp hsp).1 hm hl hp ih hn
  · intro h
    induction h with
    | decl hs hd hk => exact Export.decl (dropRef_some hs) hd hk
    | useAll hs hsp hm hi _ ih =>
      exact Export.useAll (dropRef_some hs) (List.mem_filter.mpr ⟨hsp, by simp [hm]⟩) hm hi ih
    | useItem hs hsp hm hl hp _ hn ih =>
      exact Export.useItem (dropRef_some hs) (List.mem_filter.mpr ⟨hsp, by simp [hm]⟩) hm hl hp ih hn

/-! ## Visible: the scope of a schema -/

/-- What a REFERENCE FROM t may name: t's referenceable declarations and everything t use's (11.2). -/
def Referenceable (ws : Workspace) (t : String) (i : Item) : Prop :=
  (∃ sch d, ws t = some sch ∧ d ∈ sch.decls ∧ d.kind.referenceable = true ∧ i = ⟨d, d.name⟩) ∨
  Export ws t i

inductive Visible (ws : Workspace) : String → Item → Prop
  | decl {s sch d} :
      ws s = some sch → d ∈ sch.decls → Visible ws s ⟨d, d.name⟩
  | useAll {s sch sp i} :
      ws s = some sch → sp ∈ sch.specs → sp.mode = .use → sp.items = none →
      Export ws sp.target i → Visible ws s i
  | useItem {s sch sp l p i} :
      ws s = some sch → sp ∈ sch.specs → sp.mode = .use → sp.items = some l →
      p ∈ l → Export ws sp.target i → i.name = p.1 →
      Visible ws s ⟨i.decl, rename p.1 p.2⟩
  | refAll {s sch sp i} :
      ws s = some sch → sp ∈ sch.specs → sp.mode = .ref → sp.items = none →
      Referenceable ws sp.target i → Visible ws s i
  | refItem {s sch sp l p i} :
      ws s = some sch → sp ∈ sch.specs → sp.mode = .ref → sp.items = some l →
      p ∈ l → Referenceable ws sp.target i → i.name = p.1 →
      Visible ws s ⟨i.decl, rename p.1 p.2⟩

def referenceableIn (ws : Workspace) (E : Table) (t : String) : List Item :=
  (match ws t with
   | none => []
   | some sch => (sch.decls.filter (fun d => d.kind.referenceable)).map (fun d => ⟨d, d.name⟩)) ++ E t

def visibleIn (ws : Workspace) (E : Table) (s : String) : List Item :=
  match ws s with
  | none => []
  | some sch =>
    sch.decls.map (fun d => ⟨d, d.name⟩) ++
    sch.specs.flatMap (fun sp =>
      let pool := if sp.mode = .use then E sp.target else referenceableIn ws E sp.target
      match sp.items with
      | none => pool
      | some l => l.flatMap (pick pool))

theorem mem_referenceableIn_iff {ws : Workspace} {E : Table}
    (hE : ∀ t j, j ∈ E t ↔ Export ws t j) {t : String} {i : Item} :
    i ∈ referenceableIn ws E t ↔ Referenceable ws t i := by
  unfold referenceableIn Referenceable
  rw [List.mem_append, hE]
  constructor
  · rintro (h | h)
    · left
      split at h
      · simp [iterate] at h
      · rename_i sch hs
        obtain ⟨d, hd, rfl⟩ := List.mem_map.mp h
        obtain ⟨hmem, hk⟩ := List.mem_filter.mp hd
        exact ⟨sch, d, hs, hmem, hk, rfl⟩
    · exact Or.inr h
  · rintro (⟨sch, d, hs, hd, hk, rfl⟩ | h)
    · left
      simp only [hs]
      exact List.mem_map.mpr ⟨d, List.mem_filter.mpr ⟨hd, hk⟩, rfl⟩
    · exact Or.inr h

theorem mem_visibleIn_iff {ws : Workspace} {E : Table}
    (hE : ∀ t j, j ∈ E t ↔ Export ws t j) {s : String} {i : Item} :
    i ∈ visibleIn ws E s ↔ Visible ws s i := by
  constructor
  · intro h
    unfold visibleIn at h
    split at h
    · simp [iterate] at h
    · rename_i sch hs
      rcases List.mem_append.mp h with hl | hflat
      · obtain ⟨d, hd, rfl⟩ := List.mem_map.mp hl
        exact Visible.decl hs hd
      · obtain ⟨sp, hsp, hj⟩ := List.mem_flatMap.mp hflat
        by_cases hm : sp.mode = .use
        · simp only [hm, if_true] at hj
          split at hj
          · exact Visible.useAll hs hsp hm (by assumption) ((hE _ _).mp hj)
          · rename_i l hl
            obtain ⟨p, hp, hjp⟩ := List.mem_flatMap.mp hj
            obtain ⟨j, hjE, hn, rfl⟩ := mem_pick.mp hjp
            exact Visible.useItem hs hsp hm hl hp ((hE _ _).mp hjE) hn
        · have href : sp.mode = .ref := by
            cases h : sp.mode with
            | use => exact absurd h hm
            | ref => rfl
          simp only [hm, if_false] at hj
          split at hj
          · exact Visible.refAll hs hsp href (by assumption) ((mem_referenceableIn_iff hE).mp hj)
          · rename_i l hl
            obtain ⟨p, hp, hjp⟩ := List.mem_flatMap.mp hj
            obtain ⟨j, hjR, hn, rfl⟩ := mem_pick.mp hjp
            exact Visible.refItem hs hsp href hl hp ((mem_referenceableIn_iff hE).mp hjR) hn
  · intro h
    induction h with
    | decl hs hd =>
      unfold visibleIn
      simp only [hs]
      exact List.mem_append.mpr (Or.inl (List.mem_map.mpr ⟨_, hd, rfl⟩))
    | useAll hs hsp hm hi hex =>
      unfold visibleIn
      simp only [hs]
      refine List.mem_append.mpr (Or.inr (List.mem_flatMap.mpr ⟨_, hsp, ?_⟩))
      simp only [hm, if_true, hi]
      exact (hE _ _).mpr hex
    | useItem hs hsp hm hl hp hex hn =>
      unfold visibleIn
      simp only [hs]
      refine List.mem_append.mpr (Or.inr (List.mem_flatMap.mpr ⟨_, hsp, ?_⟩))
      simp only [hm, if_true, hl]
      exact List.mem_flatMap.mpr ⟨_, hp, mem_pick.mpr ⟨_, (hE _ _).mpr hex, hn, rfl⟩⟩
    | refAll hs hsp hm hi href =>
      unfold visibleIn
      simp only [hs]
      refine List.mem_append.mpr (Or.inr (List.mem_flatMap.mpr ⟨_, hsp, ?_⟩))
      simp only [hm, hi, eq_false (show ¬ Mode.ref = Mode.use by decide), if_false]
      exact (mem_referenceableIn_iff hE).mpr href
    | refItem hs hsp hm hl hp href hn =>
      unfold visibleIn
      simp only [hs]
      refine List.mem_append.mpr (Or.inr (List.mem_flatMap.mpr ⟨_, hsp, ?_⟩))
      simp only [hm, hl, eq_false (show ¬ Mode.ref = Mode.use by decide), if_false]
      exact List.mem_flatMap.mpr ⟨_, hp, mem_pick.mpr ⟨_, (mem_referenceableIn_iff hE).mpr href, hn, rfl⟩⟩

/-! ## Clash: one identifier, two declarations -/

def lower (s : String) : String := s.map Char.toLower

/-- Identifier key: long forms fold case for every kind (N239); short forms keep entity case (ruling). -/
def key (longForm : Bool) (i : Item) : String :=
  if longForm then lower i.name
  else if i.decl.kind = .entity then i.name else lower i.name

def Clash (ws : Workspace) (longForm : Bool) (s : String) (k : String) : Prop :=
  ∃ i j, Visible ws s i ∧ Visible ws s j ∧ key longForm i = k ∧ key longForm j = k ∧ i.decl.id ≠ j.decl.id

/-- The implementation's grouping: keys under which two visible items have different declarations. -/
def clashesIn (ws : Workspace) (E : Table) (longForm : Bool) (s : String) : List String :=
  let vis := visibleIn ws E s
  (vis.map (key longForm)).filter (fun k =>
    vis.any (fun i => key longForm i == k && vis.any (fun j => key longForm j == k && i.decl.id != j.decl.id)))

theorem clash_iff {ws : Workspace} {E : Table}
    (hE : ∀ t j, j ∈ E t ↔ Export ws t j) {longForm : Bool} {s k : String} :
    k ∈ clashesIn ws E longForm s ↔ Clash ws longForm s k := by
  unfold clashesIn Clash
  simp only [List.mem_filter, List.mem_map, List.any_eq_true, Bool.and_eq_true, beq_iff_eq, bne_iff_ne]
  constructor
  · rintro ⟨-, i, hi, hki, j, hj, hkj, hij⟩
    exact ⟨i, j, (mem_visibleIn_iff hE).mp hi, (mem_visibleIn_iff hE).mp hj, hki, hkj, hij⟩
  · rintro ⟨i, j, hi, hj, hki, hkj, hij⟩
    have hi' := (mem_visibleIn_iff hE).mpr hi
    have hj' := (mem_visibleIn_iff hE).mpr hj
    exact ⟨⟨i, hi', hki⟩, i, hi', hki, j, hj', hkj, hij⟩

/-! ## reference-statement-missing: a reference the schema's interfaces do not bring in

  `checkReferencesAreImported` (express-p11-validator.ts) looks at a reference in
  schema s that binds to a declaration d of another schema t, of one of the kinds
  in `Kind.checked`. It accepts the reference when t is interfaced whole by a
  REFERENCE (`fullyReferencedSchemas`), when t is interfaced whole by a USE and d
  is a named data type (`fullyUsedSchemas`), when d is listed in a specification
  of t (`importedResourcesIndex`), or when d is among `visibleDefinitions`, the
  schema's named data types, every listed item, and what each schema it interfaces
  whole exports (`getAllResources(schema, true)`); otherwise it reports the
  reference. `reportedIn` transcribes that decision; `reported_iff` proves it
  reports exactly the declarations outside `Visible`. -/

/-- The kinds the check looks at: the targets of a reference other than an attribute, a rule or a subtype constraint. -/
def Kind.checked : Kind → Bool
  | .entity | .type | .constant | .function | .procedure => true
  | _ => false

theorem Kind.referenceable_of_checked {k : Kind} (h : k.checked = true) : k.referenceable = true := by
  cases k <;> simp_all [Kind.checked, Kind.referenceable]

def DeclaredIn (ws : Workspace) (t : String) (d : Decl) : Prop :=
  ∃ sch, ws t = some sch ∧ d ∈ sch.decls

/-- Where a listed item is picked: USE from what the target exports (11.1), REFERENCE from what it may reference (11.2). -/
def poolOf (ws : Workspace) (E : Table) (sp : Spec) : List Item :=
  if sp.mode = .use then E sp.target else referenceableIn ws E sp.target

def listedItems (ws : Workspace) (E : Table) (sp : Spec) : List Item :=
  match sp.items with
  | none => []
  | some l => l.flatMap (pick (poolOf ws E sp))

/-- `fullyReferencedSchemas` (m = ref) and `fullyUsedSchemas` (m = use). -/
def fullFrom (sch : Schema) (m : Mode) (t : String) : Bool :=
  sch.specs.any (fun sp => sp.mode == m && sp.items.isNone && sp.target == t)

/-- `importedResourcesIndex.get(t)`: d is listed in a specification of t. -/
def listedFrom (ws : Workspace) (E : Table) (sch : Schema) (t : String) (d : Decl) : Bool :=
  sch.specs.any (fun sp => sp.target == t && (listedItems ws E sp).any (fun i => i.decl == d))

/-- What one specification adds to `visibleDefinitions`: what its target exports when it has no list (both modes, since a
    REFERENCE does not chain, 11.3), otherwise its listed items. -/
def wholeOrListed (ws : Workspace) (E : Table) (sp : Spec) : List Item :=
  match sp.items with
  | none => E sp.target
  | some _ => listedItems ws E sp

/-- `visibleDefinitions`: the schema's named data types, every listed item, and what each whole interface brings along USE chains. -/
def closureOf (ws : Workspace) (E : Table) (sch : Schema) : List Decl :=
  (localsOf sch).map Item.decl ++ sch.specs.flatMap (fun sp => (wholeOrListed ws E sp).map Item.decl)

/-- The check: `true` when a reference in s to the declaration d of t is reported. -/
def reportedIn (ws : Workspace) (E : Table) (s t : String) (d : Decl) : Bool :=
  match ws s with
  | none => false
  | some sch =>
    (match ws t with
     | none => false
     | some scht => scht.decls.contains d) &&
    t != s && d.kind.checked &&
    !(fullFrom sch .ref t || (fullFrom sch .use t && d.kind.namedType) ||
      listedFrom ws E sch t d || (closureOf ws E sch).contains d)

theorem mem_listedItems {ws : Workspace} {E : Table} {sp : Spec} {i : Item} :
    i ∈ listedItems ws E sp ↔
      ∃ l p j, sp.items = some l ∧ p ∈ l ∧ j ∈ poolOf ws E sp ∧ j.name = p.1 ∧ i = ⟨j.decl, rename p.1 p.2⟩ := by
  unfold listedItems
  constructor
  · intro h
    split at h
    · simp at h
    · rename_i l hl
      obtain ⟨p, hp, hjp⟩ := List.mem_flatMap.mp h
      obtain ⟨j, hj, hn, rfl⟩ := mem_pick.mp hjp
      exact ⟨l, p, j, hl, hp, hj, hn, rfl⟩
  · rintro ⟨l, p, j, hl, hp, hj, hn, rfl⟩
    simp only [hl]
    exact List.mem_flatMap.mpr ⟨p, hp, mem_pick.mpr ⟨j, hj, hn, rfl⟩⟩

/-- A listed item is visible. -/
theorem visible_of_listed {ws : Workspace} {E : Table}
    (hE : ∀ t j, j ∈ E t ↔ Export ws t j) {s : String} {sch : Schema} (hs : ws s = some sch)
    {sp : Spec} (hsp : sp ∈ sch.specs) {i : Item} (hi : i ∈ listedItems ws E sp) : Visible ws s i := by
  obtain ⟨l, p, j, hl, hp, hj, hn, rfl⟩ := mem_listedItems.mp hi
  unfold poolOf at hj
  by_cases hm : sp.mode = .use
  · simp only [hm, if_true] at hj
    exact Visible.useItem hs hsp hm hl hp ((hE _ _).mp hj) hn
  · have href : sp.mode = .ref := by
      cases h : sp.mode with
      | use => exact absurd h hm
      | ref => rfl
    simp only [hm, if_false] at hj
    exact Visible.refItem hs hsp href hl hp ((mem_referenceableIn_iff hE).mp hj) hn

/-- What the check accepts is visible. -/
theorem visible_of_accepted {ws : Workspace} {E : Table}
    (hE : ∀ t j, j ∈ E t ↔ Export ws t j) {s t : String} {sch : Schema} (hs : ws s = some sch)
    {d : Decl} (hd : DeclaredIn ws t d) (hk : d.kind.checked = true)
    (hacc : (fullFrom sch .ref t || (fullFrom sch .use t && d.kind.namedType) ||
      listedFrom ws E sch t d || (closureOf ws E sch).contains d) = true) :
    ∃ i, Visible ws s i ∧ i.decl = d := by
  obtain ⟨scht, ht, hdt⟩ := hd
  simp only [Bool.or_eq_true, Bool.and_eq_true] at hacc
  rcases hacc with ((hr | ⟨hu, hnt⟩) | hl) | hc
  · obtain ⟨sp, hsp, hsp'⟩ := List.any_eq_true.mp hr
    simp only [Bool.and_eq_true, beq_iff_eq, Option.isNone_iff_eq_none] at hsp'
    obtain ⟨⟨hm, hi⟩, rfl⟩ := hsp'
    exact ⟨⟨d, d.name⟩, Visible.refAll hs hsp hm hi
      (Or.inl ⟨scht, d, ht, hdt, Kind.referenceable_of_checked hk, rfl⟩), rfl⟩
  · obtain ⟨sp, hsp, hsp'⟩ := List.any_eq_true.mp hu
    simp only [Bool.and_eq_true, beq_iff_eq, Option.isNone_iff_eq_none] at hsp'
    obtain ⟨⟨hm, hi⟩, rfl⟩ := hsp'
    exact ⟨⟨d, d.name⟩, Visible.useAll hs hsp hm hi (Export.decl ht hdt hnt), rfl⟩
  · obtain ⟨sp, hsp, hsp'⟩ := List.any_eq_true.mp hl
    simp only [Bool.and_eq_true, beq_iff_eq] at hsp'
    obtain ⟨-, hany⟩ := hsp'
    obtain ⟨i, hi, hid⟩ := List.any_eq_true.mp hany
    exact ⟨i, visible_of_listed hE hs hsp hi, by simpa using hid⟩
  · have hmem : d ∈ closureOf ws E sch := by simpa using hc
    unfold closureOf at hmem
    rcases List.mem_append.mp hmem with hloc | hflat
    · obtain ⟨j, hj, rfl⟩ := List.mem_map.mp hloc
      obtain ⟨d', hd', -, rfl⟩ := mem_localsOf.mp hj
      exact ⟨⟨d', d'.name⟩, Visible.decl hs hd', rfl⟩
    · obtain ⟨sp, hsp, hjm⟩ := List.mem_flatMap.mp hflat
      obtain ⟨j, hj, rfl⟩ := List.mem_map.mp hjm
      cases hi : sp.items with
      | none =>
        simp only [wholeOrListed, hi] at hj
        have hex := (hE _ _).mp hj
        by_cases hm : sp.mode = .use
        · exact ⟨j, Visible.useAll hs hsp hm hi hex, rfl⟩
        · have href : sp.mode = .ref := by
            cases h : sp.mode with
            | use => exact absurd h hm
            | ref => rfl
          exact ⟨j, Visible.refAll hs hsp href hi (Or.inr hex), rfl⟩
      | some l =>
        simp only [wholeOrListed, hi] at hj
        exact ⟨j, visible_of_listed hE hs hsp hj, rfl⟩

/-- What is visible, and declared in another schema, the check accepts. -/
theorem accepted_of_visible {ws : Workspace} {E : Table}
    (hE : ∀ t j, j ∈ E t ↔ Export ws t j) {s t : String} {sch : Schema} (hs : ws s = some sch)
    {d : Decl} (hd : DeclaredIn ws t d) (hts : t ≠ s)
    (huniq : ∀ u v su sv, ws u = some su → ws v = some sv → d ∈ su.decls → d ∈ sv.decls → u = v)
    {i : Item} (hvis : Visible ws s i) (hid : i.decl = d) :
    (fullFrom sch .ref t || (fullFrom sch .use t && d.kind.namedType) ||
      listedFrom ws E sch t d || (closureOf ws E sch).contains d) = true := by
  obtain ⟨scht, ht, hdt⟩ := hd
  -- membership in the closure through one specification
  have viaSpec : ∀ sp, sp ∈ sch.specs → ∀ j, j.decl = d →
      j ∈ wholeOrListed ws E sp →
      (closureOf ws E sch).contains d = true := by
    intro sp hsp j hjd hj
    have : d ∈ closureOf ws E sch := by
      unfold closureOf
      exact List.mem_append.mpr (Or.inr (List.mem_flatMap.mpr ⟨sp, hsp, List.mem_map.mpr ⟨j, hj, hjd⟩⟩))
    simpa using this
  have closed : (closureOf ws E sch).contains d = true →
      (fullFrom sch .ref t || (fullFrom sch .use t && d.kind.namedType) ||
        listedFrom ws E sch t d || (closureOf ws E sch).contains d) = true := by
    intro h; simp only [h, Bool.or_true]
  cases hvis with
  | decl hs' hd' =>
    rw [hs] at hs'; cases hs'
    exact absurd (huniq _ _ _ _ ht hs hdt (hid ▸ hd')) hts
  | useAll hs' hsp hm hi hex =>
    rw [hs] at hs'; cases hs'
    apply closed
    exact viaSpec _ hsp _ hid (by simp only [wholeOrListed, hi]; exact (hE _ _).mpr hex)
  | useItem hs' hsp hm hl hp hex hn =>
    rw [hs] at hs'; cases hs'
    apply closed
    refine viaSpec _ hsp _ hid ?_
    simp only [wholeOrListed, hl]
    exact mem_listedItems.mpr ⟨_, _, _, hl, hp, by simp only [poolOf, hm, if_true]; exact (hE _ _).mpr hex, hn, rfl⟩
  | refAll hs' hsp hm hi href =>
    rw [hs] at hs'; cases hs'
    rcases href with ⟨schr, d', hr, hd', -, rfl⟩ | hex
    · -- the target declares d itself: t is that target, interfaced whole by REFERENCE
      have htarget := huniq _ _ _ _ ht hr hdt (hid ▸ hd')
      have : fullFrom sch .ref t = true := by
        unfold fullFrom
        exact List.any_eq_true.mpr ⟨_, hsp, by simp [hm, hi, htarget]⟩
      simp [this]
    · apply closed
      exact viaSpec _ hsp _ hid (by simp only [wholeOrListed, hi]; exact (hE _ _).mpr hex)
  | refItem hs' hsp hm hl hp href hn =>
    rw [hs] at hs'; cases hs'
    apply closed
    refine viaSpec _ hsp _ hid ?_
    simp only [wholeOrListed, hl]
    exact mem_listedItems.mpr ⟨_, _, _, hl, hp,
      by rw [poolOf, if_neg (by rw [hm]; decide)]; exact (mem_referenceableIn_iff hE).mpr href, hn, rfl⟩

/-- `reference-statement-missing`: the check reports a reference in s to a declaration d
    of another schema t, of a checked kind, exactly when no item visible in s (`Visible`,
    clause 11) is that declaration. A declaration belongs to one schema (`huniq`). -/
theorem reported_iff {ws : Workspace} {E : Table}
    (hE : ∀ t j, j ∈ E t ↔ Export ws t j) {s t : String} {sch : Schema} (hs : ws s = some sch)
    {d : Decl}
    (huniq : ∀ u v su sv, ws u = some su → ws v = some sv → d ∈ su.decls → d ∈ sv.decls → u = v) :
    reportedIn ws E s t d = true ↔
      DeclaredIn ws t d ∧ t ≠ s ∧ d.kind.checked = true ∧ ¬ ∃ i, Visible ws s i ∧ i.decl = d := by
  have hdecl : (match ws t with | none => false | some scht => scht.decls.contains d) = true ↔ DeclaredIn ws t d := by
    unfold DeclaredIn
    cases h : ws t with
    | none => simp
    | some scht => simp
  unfold reportedIn
  simp only [hs, Bool.and_eq_true, Bool.not_eq_true', bne_iff_ne, ne_eq]
  constructor
  · rintro ⟨⟨⟨hd, hts⟩, hk⟩, hnacc⟩
    have hd' := hdecl.mp hd
    refine ⟨hd', hts, hk, ?_⟩
    rintro ⟨i, hvis, hid⟩
    have := accepted_of_visible hE hs hd' hts huniq hvis hid
    rw [this] at hnacc
    exact Bool.noConfusion hnacc
  · rintro ⟨hd', hts, hk, hnvis⟩
    refine ⟨⟨⟨hdecl.mpr hd', hts⟩, hk⟩, ?_⟩
    cases hacc : (fullFrom sch .ref t || (fullFrom sch .use t && d.kind.namedType) ||
        listedFrom ws E sch t d || (closureOf ws E sch).contains d) with
    | false => rfl
    | true => exact absurd (visible_of_accepted hE hs hd' hk hacc) hnvis

/-! ## redundant-declaration: a name repeated by a declaration of the same kind

Project ruling 2026-12-03: a declaration is redundant if its name duplicates at
least one other declaration name of the same kind. `checkDuplicateInterfacedDeclarations`
reports every clash key (`clash_iff`) once per declaration under it. In a long
form (WG11 N239) the key is the warning `redundant-declaration` when its
declarations are all of one kind (`ScopeClash.redundant`), otherwise the error
`duplicate-interfaced-declaration`; in a short form every clash is the error
(10.1 b). In a key that holds two kinds, a declaration that repeats one of its
own kind also meets one of another kind, and the error is what is reported. -/

/-- The ruling, for a visible item `i`: another declaration of its kind under its key. -/
def RedundantDecl (ws : Workspace) (lf : Bool) (s : String) (i : Item) : Prop :=
  ∃ j, Visible ws s j ∧ key lf j = key lf i ∧ j.decl.id ≠ i.decl.id ∧ j.decl.kind = i.decl.kind

/-- 10.1 b across kinds: a declaration of another kind under the same key. -/
def ConflictingDecl (ws : Workspace) (lf : Bool) (s : String) (i : Item) : Prop :=
  ∃ j, Visible ws s j ∧ key lf j = key lf i ∧ j.decl.kind ≠ i.decl.kind

/-- `ScopeClash.redundant`: a long form, and the declarations under `k` all of one kind. -/
def redundantKey (ws : Workspace) (E : Table) (lf : Bool) (s k : String) : Bool :=
  lf && (visibleIn ws E s).all (fun i => key lf i != k ||
    (visibleIn ws E s).all (fun j => key lf j != k || i.decl.kind == j.decl.kind))

inductive Finding
  | redundant   -- redundant-declaration, warning
  | duplicate   -- duplicate-interfaced-declaration, error
deriving DecidableEq, Repr

/-- What the check reports at a visible item: nothing unless its key clashes. -/
def findingAt (ws : Workspace) (E : Table) (lf : Bool) (s : String) (i : Item) : Option Finding :=
  if key lf i ∈ clashesIn ws E lf s then
    some (if redundantKey ws E lf s (key lf i) then .redundant else .duplicate)
  else none

theorem redundantKey_iff {ws : Workspace} {E : Table}
    (hE : ∀ t j, j ∈ E t ↔ Export ws t j) {lf : Bool} {s k : String} :
    redundantKey ws E lf s k = true ↔
      lf = true ∧ ∀ i j, Visible ws s i → Visible ws s j → key lf i = k → key lf j = k →
        i.decl.kind = j.decl.kind := by
  unfold redundantKey
  simp only [Bool.and_eq_true, List.all_eq_true, Bool.or_eq_true, bne_iff_ne, ne_eq, beq_iff_eq]
  constructor
  · rintro ⟨hlf, h⟩
    refine ⟨hlf, fun i j hi hj hki hkj => ?_⟩
    rcases h i ((mem_visibleIn_iff hE).mpr hi) with h1 | h1
    · exact absurd hki h1
    · rcases h1 j ((mem_visibleIn_iff hE).mpr hj) with h2 | h2
      · exact absurd hkj h2
      · exact h2
  · rintro ⟨hlf, h⟩
    refine ⟨hlf, fun i hi => ?_⟩
    by_cases hki : key lf i = k
    · refine Or.inr fun j hj => ?_
      by_cases hkj : key lf j = k
      · exact Or.inr (h i j ((mem_visibleIn_iff hE).mp hi) ((mem_visibleIn_iff hE).mp hj) hki hkj)
      · exact Or.inl hkj
    · exact Or.inl hki

/-- Under a key with no declaration of another kind than `i`'s, every declaration has `i`'s kind. -/
theorem kinds_of_not_conflicting {ws : Workspace} {lf : Bool} {s : String} {i : Item}
    (hnc : ¬ ConflictingDecl ws lf s i) {a b : Item} (ha : Visible ws s a) (hb : Visible ws s b)
    (hka : key lf a = key lf i) (hkb : key lf b = key lf i) : a.decl.kind = b.decl.kind := by
  have h1 : a.decl.kind = i.decl.kind := by
    by_cases h : a.decl.kind = i.decl.kind
    · exact h
    · exact absurd ⟨a, ha, hka, h⟩ hnc
  have h2 : b.decl.kind = i.decl.kind := by
    by_cases h : b.decl.kind = i.decl.kind
    · exact h
    · exact absurd ⟨b, hb, hkb, h⟩ hnc
  exact h1.trans h2.symm

theorem findingAt_none_iff {ws : Workspace} {E : Table}
    (hE : ∀ t j, j ∈ E t ↔ Export ws t j) {lf : Bool} {s : String} {i : Item} :
    findingAt ws E lf s i = none ↔ ¬ Clash ws lf s (key lf i) := by
  by_cases hc : key lf i ∈ clashesIn ws E lf s
  · unfold findingAt
    rw [if_pos hc]
    exact ⟨fun h => (nomatch h), fun h => absurd ((clash_iff hE).mp hc) h⟩
  · unfold findingAt
    rw [if_neg hc]
    exact ⟨fun _ hcl => hc ((clash_iff hE).mpr hcl), fun _ => rfl⟩

/-- The warning is reported at `i` exactly when the form is long, `i` is redundant by the
    ruling, and no declaration of another kind shares its name. -/
theorem findingAt_redundant_iff {ws : Workspace} {E : Table}
    (hE : ∀ t j, j ∈ E t ↔ Export ws t j) {lf : Bool} {s : String} {i : Item}
    (hi : Visible ws s i) :
    findingAt ws E lf s i = some .redundant ↔
      lf = true ∧ RedundantDecl ws lf s i ∧ ¬ ConflictingDecl ws lf s i := by
  constructor
  · intro h
    by_cases hc : key lf i ∈ clashesIn ws E lf s
    · by_cases hr : redundantKey ws E lf s (key lf i) = true
      · obtain ⟨hlf, hall⟩ := (redundantKey_iff hE).mp hr
        obtain ⟨a, b, ha, hb, hka, hkb, hab⟩ := (clash_iff hE).mp hc
        refine ⟨hlf, ?_, ?_⟩
        · by_cases hai : a.decl.id = i.decl.id
          · exact ⟨b, hb, hkb, fun hbi => hab (hai.trans hbi.symm), hall b i hb hi hkb rfl⟩
          · exact ⟨a, ha, hka, hai, hall a i ha hi hka rfl⟩
        · rintro ⟨j, hj, hkj, hne⟩
          exact hne (hall j i hj hi hkj rfl)
      · simp only [findingAt, if_pos hc, if_neg hr] at h
        cases h
    · simp only [findingAt, if_neg hc] at h
      cases h
  · rintro ⟨hlf, ⟨j, hj, hkj, hji, -⟩, hnc⟩
    have hc : key lf i ∈ clashesIn ws E lf s :=
      (clash_iff hE).mpr ⟨i, j, hi, hj, rfl, hkj, fun h => hji h.symm⟩
    have hr : redundantKey ws E lf s (key lf i) = true :=
      (redundantKey_iff hE).mpr ⟨hlf, fun a b ha hb hka hkb => kinds_of_not_conflicting hnc ha hb hka hkb⟩
    simp only [findingAt, if_pos hc, hr, if_true]

/-- The error is reported at `i` exactly when, in a long form, a declaration of another kind
    shares its name, or, in a short form, its name clashes (10.1 b). Assumes that a declaration
    id names one declaration. -/
theorem findingAt_duplicate_iff {ws : Workspace} {E : Table}
    (hE : ∀ t j, j ∈ E t ↔ Export ws t j) {lf : Bool} {s : String} {i : Item}
    (hi : Visible ws s i)
    (hid : ∀ a b, Visible ws s a → Visible ws s b → a.decl.id = b.decl.id → a.decl.kind = b.decl.kind) :
    findingAt ws E lf s i = some .duplicate ↔
      (lf = true ∧ ConflictingDecl ws lf s i) ∨ (lf = false ∧ Clash ws lf s (key lf i)) := by
  constructor
  · intro h
    by_cases hc : key lf i ∈ clashesIn ws E lf s
    · by_cases hr : redundantKey ws E lf s (key lf i) = true
      · simp only [findingAt, if_pos hc, if_pos hr] at h
        cases h
      · cases lf with
        | false => exact Or.inr ⟨rfl, (clash_iff hE).mp hc⟩
        | true =>
          refine Or.inl ⟨rfl, Classical.byContradiction fun hnc => hr ?_⟩
          exact (redundantKey_iff hE).mpr ⟨rfl, fun a b ha hb hka hkb => kinds_of_not_conflicting hnc ha hb hka hkb⟩
    · simp only [findingAt, if_neg hc] at h
      cases h
  · rintro (⟨hlf, j, hj, hkj, hne⟩ | ⟨hlf, hcl⟩)
    · have hc : key lf i ∈ clashesIn ws E lf s :=
        (clash_iff hE).mpr ⟨i, j, hi, hj, rfl, hkj, fun h => hne (hid i j hi hj h).symm⟩
      have hr : ¬ redundantKey ws E lf s (key lf i) = true := fun hr =>
        hne (((redundantKey_iff hE).mp hr).2 j i hj hi hkj rfl)
      simp only [findingAt, if_pos hc, if_neg hr]
    · have hc := (clash_iff hE).mpr hcl
      have hr : ¬ redundantKey ws E lf s (key lf i) = true := by simp [redundantKey, hlf]
      simp only [findingAt, if_pos hc, if_neg hr]

/-! ## Build-checked examples -/

def ofList (l : List (String × Schema)) : Workspace :=
  fun n => (l.find? (fun p => p.1 == n)).map (·.2)

def E (id : Nat) (name : String) : Decl := ⟨id, .entity, name⟩
def T (id : Nat) (name : String) : Decl := ⟨id, .type, name⟩
def useAll (t : String) : Spec := ⟨t, .use, none⟩
def refAll (t : String) : Spec := ⟨t, .ref, none⟩
def useSome (t : String) (l : List (String × Option String)) : Spec := ⟨t, .use, some l⟩
def refSome (t : String) (l : List (String × Option String)) : Spec := ⟨t, .ref, some l⟩

/-- Enough rounds for every example below (each has fewer than eight schemas and no rename cycle). -/
def table (ws : Workspace) : Table := iterate ws 8

def clashes (ws : Workspace) (lf : Bool) (s : String) : List String :=
  (clashesIn ws (table ws) lf s).eraseDups

-- The 3074 shape: both declarations are visible in P400 only.
def w3074 : Workspace := ofList [
  ("Module_arm", ⟨[E 1 "Assignment_object_relationship"], []⟩),
  ("Ap_arm", ⟨[E 2 "Assignment_object_relationship", E 3 "Other"], []⟩),
  ("P400", ⟨[], [useAll "Ap_arm", useAll "Module_arm"]⟩)]
#guard clashes w3074 false "P400" = ["Assignment_object_relationship"]
#guard clashes w3074 false "Ap_arm" = []
#guard clashes w3074 false "Module_arm" = []

-- 10.1 b, second sentence: one declaration by three routes counts once.
def wRoutes : Workspace := ofList [
  ("S1", ⟨[E 1 "e"], []⟩),
  ("S2", ⟨[], [useAll "S1"]⟩),
  ("S3", ⟨[], [useAll "S1", useAll "S2", refSome "S1" [("e", none)]]⟩)]
#guard clashes wRoutes false "S3" = []

-- 11.3: reference does not chain; 11.2: a full reference sees what the foreign schema use's.
def wChain : Workspace := ofList [
  ("A", ⟨[E 1 "x"], []⟩),
  ("B", ⟨[], [refAll "A"]⟩),
  ("C", ⟨[E 2 "x"], [useAll "B"]⟩),
  ("D", ⟨[E 3 "x"], [refAll "B"]⟩),
  ("U", ⟨[], [useAll "A"]⟩),
  ("R", ⟨[E 4 "x"], [refAll "U"]⟩)]
#guard clashes wChain false "C" = []
#guard clashes wChain false "D" = []
#guard clashes wChain false "R" = ["x"]

-- Explicit lists filter; renames clash under the effective name and free the original.
def wLists : Workspace := ofList [
  ("A", ⟨[E 1 "x", E 2 "y"], []⟩),
  ("C", ⟨[E 3 "x"], [useSome "A" [("y", none)], refSome "A" [("y", none)]]⟩),
  ("Z", ⟨[E 4 "z"], [useSome "A" [("x", some "z")]]⟩),
  ("X", ⟨[E 5 "x"], [useSome "A" [("x", some "z")]]⟩)]
#guard clashes wLists false "C" = []
#guard clashes wLists false "Z" = ["z"]
#guard clashes wLists false "X" = []

-- 11.3 EXAMPLE 2: USE FROM s2 (e2) is USE FROM s1 (e1 AS e2).
def wRename : Workspace := ofList [
  ("s1", ⟨[E 1 "e1"], []⟩),
  ("s2", ⟨[], [useSome "s1" [("e1", some "e2")]]⟩),
  ("s3", ⟨[], [useSome "s2" [("e2", none)]]⟩),
  ("s3'", ⟨[], [useSome "s1" [("e1", some "e2")]]⟩)]
#guard visibleIn wRename (table wRename) "s3" = visibleIn wRename (table wRename) "s3'"
#guard visibleIn wRename (table wRename) "s3" = [⟨E 1 "e1", "e2"⟩]

-- Short form keys: entity names case-significant, type names not; one namespace across kinds.
def wCase : Workspace := ofList [
  ("A", ⟨[E 1 "Mesh", T 2 "cell", T 3 "foo"], []⟩),
  ("C", ⟨[E 4 "mesh", T 5 "Cell", E 6 "foo"], [useAll "A"]⟩),
  ("F", ⟨[E 7 "Foo"], [useAll "A"]⟩)]
#guard clashes wCase false "C" = ["cell", "foo"]
#guard clashes wCase false "F" = []

-- Long form keys fold case for every kind (N239).
def wLong : Workspace := ofList [("x_lf", ⟨[E 1 "a", E 2 "A"], []⟩)]
#guard clashes wLong true "x_lf" = ["a"]
#guard clashes wLong false "x_lf" = []

-- A USE cycle terminates and still propagates.
def wCycle : Workspace := ofList [
  ("A", ⟨[E 1 "a"], [useAll "B"]⟩),
  ("B", ⟨[E 2 "b"], [useAll "A"]⟩),
  ("C", ⟨[E 3 "b"], [useAll "A"]⟩)]
#guard clashes wCycle false "C" = ["b"]
#guard clashes wCycle false "A" = []

-- Clause 11: REFERENCE interfaces functions but not rules.
def F (id : Nat) (name : String) : Decl := ⟨id, .function, name⟩
def R (id : Nat) (name : String) : Decl := ⟨id, .rule, name⟩
def wKinds : Workspace := ofList [
  ("A", ⟨[F 1 "f", R 2 "r"], []⟩),
  ("B", ⟨[F 3 "f", R 4 "r"], [refAll "A"]⟩)]
#guard clashes wKinds false "B" = ["f"]

-- 11.3 EXAMPLE 2 with a local declaration: the chained rename clashes under e2 and leaves e1 free.
def wChainRename : Workspace := ofList [
  ("s1", ⟨[E 1 "e1"], []⟩),
  ("s2", ⟨[], [useSome "s1" [("e1", some "e2")]]⟩),
  ("t2", ⟨[E 2 "e2"], [useSome "s2" [("e2", none)]]⟩),
  ("t1", ⟨[E 3 "e1"], [useSome "s2" [("e2", none)]]⟩)]
#guard clashes wChainRename false "t2" = ["e2"]
#guard clashes wChainRename false "t1" = []

-- Three declarations of one name: one key, three visible items.
def wThree : Workspace := ofList [
  ("A", ⟨[E 1 "x"], []⟩), ("B", ⟨[E 2 "x"], []⟩), ("C", ⟨[E 3 "x"], []⟩),
  ("D", ⟨[], [useAll "A", useAll "B", useAll "C"]⟩)]
#guard clashes wThree false "D" = ["x"]
#guard (visibleIn wThree (table wThree) "D").length = 3

-- One declaration by USE and by REFERENCE counts once (11.3).
def wMixed : Workspace := ofList [
  ("A", ⟨[E 1 "x"], []⟩),
  ("B", ⟨[], [useAll "A", refAll "A"]⟩)]
#guard clashes wMixed false "B" = []

-- A clash reaches every scope that holds both declarations: by USE, by REFERENCE, by a listed item.
def wPropagate : Workspace := ofList [
  ("A", ⟨[E 1 "x"], []⟩), ("B", ⟨[E 2 "x"], []⟩),
  ("C", ⟨[], [useAll "A", useAll "B"]⟩),
  ("D", ⟨[], [useAll "C"]⟩),
  ("R", ⟨[], [refAll "C"]⟩),
  ("L", ⟨[], [useSome "C" [("x", none)]]⟩)]
#guard clashes wPropagate false "C" = ["x"]
#guard clashes wPropagate false "D" = ["x"]
#guard clashes wPropagate false "R" = ["x"]
#guard clashes wPropagate false "L" = ["x"]

-- A rename onto a listed or local name clashes.
def wOnto : Workspace := ofList [
  ("A", ⟨[E 1 "x", E 2 "y"], []⟩),
  ("B", ⟨[], [useSome "A" [("x", some "y"), ("y", none)]]⟩),
  ("R", ⟨[E 3 "y"], [refSome "A" [("x", some "y")]]⟩)]
#guard clashes wOnto false "B" = ["y"]
#guard clashes wOnto false "R" = ["y"]

-- reference-statement-missing (`reportedIn`, `reported_iff`). t declares an entity, a
-- function, a constant and a procedure; each schema below refers to all four.
def C (id : Nat) (name : String) : Decl := ⟨id, .constant, name⟩
def P (id : Nat) (name : String) : Decl := ⟨id, .procedure, name⟩
def wRefs : Workspace := ofList [
  ("t", ⟨[E 1 "e", F 2 "f", C 3 "c", P 4 "p"], []⟩),
  ("none", ⟨[], []⟩),
  ("useAll", ⟨[], [useAll "t"]⟩),
  ("refAll", ⟨[], [refAll "t"]⟩),
  ("useE", ⟨[], [useSome "t" [("e", none)]]⟩),
  ("refF", ⟨[], [refSome "t" [("f", none)]]⟩),
  ("refFRenamed", ⟨[], [refSome "t" [("f", some "g")]]⟩),
  ("uUse", ⟨[], [useAll "t"]⟩),
  ("uRef", ⟨[], [refAll "t"]⟩),
  ("useUUse", ⟨[], [useAll "uUse"]⟩),
  ("refUUse", ⟨[], [refAll "uUse"]⟩),
  ("refURef", ⟨[], [refAll "uRef"]⟩),
  ("useURef", ⟨[], [useAll "uRef"]⟩)]
/-- Which of e, f, c, p a reference in s reports. -/
def reportedOf (s : String) : List Bool :=
  [E 1 "e", F 2 "f", C 3 "c", P 4 "p"].map (reportedIn wRefs (table wRefs) s "t")
#guard reportedOf "none" = [true, true, true, true]
-- 11.1: a USE with no list interfaces the named data types only.
#guard reportedOf "useAll" = [false, true, true, true]
-- 11.2: a REFERENCE with no list makes every declaration visible.
#guard reportedOf "refAll" = [false, false, false, false]
#guard reportedOf "useE" = [false, true, true, true]
#guard reportedOf "refF" = [true, false, true, true]
-- A rename keeps the declaration: the reference is to f, written g.
#guard reportedOf "refFRenamed" = [true, false, true, true]
-- 11.1 and 11.3: a USE chain carries the named data types along.
#guard reportedOf "useUUse" = [false, true, true, true]
-- 11.2: a full REFERENCE sees what the foreign schema use's ...
#guard reportedOf "refUUse" = [false, true, true, true]
-- ... but not what it reference's (11.3: "it is not possible to chain reference's").
#guard reportedOf "refURef" = [true, true, true, true]
#guard reportedOf "useURef" = [true, true, true, true]
-- A declaration of the schema itself is never reported.
#guard reportedIn wRefs (table wRefs) "t" "t" (F 2 "f") = false

#print axioms iterate_sound
#print axioms export_complete
#print axioms export_of_stable
#print axioms export_ignores_reference
#print axioms mem_visibleIn_iff
#print axioms clash_iff
-- redundant-declaration (ruling 2026-12-03): a name repeated by a declaration of the same kind.
def findingsOf (ws : Workspace) (lf : Bool) (s : String) : List (String × Option Finding) :=
  (visibleIn ws (table ws) s).map (fun i => (i.name, findingAt ws (table ws) lf s i))
def wRedundant : Workspace := ofList [
  ("one_kind_lf", ⟨[E 1 "a", E 2 "A", F 3 "f", F 4 "F", T 5 "t"], []⟩),
  ("two_kinds_lf", ⟨[E 1 "a", T 2 "A"], []⟩),
  ("mixed_lf", ⟨[E 1 "a", E 2 "A", T 3 "a"], []⟩),
  ("short", ⟨[E 1 "e", E 2 "e"], []⟩)]
-- In a long form, repeats of one kind are redundant whatever their text; a name used once is not reported.
#guard findingsOf wRedundant true "one_kind_lf" =
  [("a", some .redundant), ("A", some .redundant), ("f", some .redundant), ("F", some .redundant), ("t", none)]
-- Two kinds under one name are the error.
#guard findingsOf wRedundant true "two_kinds_lf" = [("a", some .duplicate), ("A", some .duplicate)]
-- With a third declaration of another kind, the two entities are errors too.
#guard findingsOf wRedundant true "mixed_lf" =
  [("a", some .duplicate), ("A", some .duplicate), ("a", some .duplicate)]
-- A short form has no redundant-declaration: every clash is the error (10.1 b).
#guard findingsOf wRedundant false "short" = [("e", some .duplicate), ("e", some .duplicate)]
-- The same declarations read as a short form: entity case is significant, function case is not.
#guard findingsOf wRedundant false "one_kind_lf" =
  [("a", none), ("A", none), ("f", some .duplicate), ("F", some .duplicate), ("t", none)]

#print axioms reported_iff
#print axioms findingAt_none_iff
#print axioms findingAt_redundant_iff
#print axioms findingAt_duplicate_iff

end Interfaces
