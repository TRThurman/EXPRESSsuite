import { AstNode, AstNodeDescriptionProvider, AstUtils, DefaultScopeProvider, EMPTY_SCOPE, ReferenceInfo, Scope, WorkspaceCache } from "langium";
import {
  Attribute_decl,
  Attribute_id,
  Attribute_qualifier,
  BinaryExpression,
  EntityDefinition,
  FunctionDefinition,
  Group_qualifier,
  Literal,
  NamedType,
  Parameter_id,
  Primary,
  Redeclared_attribute,
  Simple_expression,
  Simple_factor,
  TypeDefinition,
  Variable_id,
  isAssignment_stmt_body,
  Alias_stmt,
  isAlias_stmt,
  Qualifier,
  isAttribute_qualifier,
  isBinaryExpression,
  isBuilt_in_constant_or_function,
  isBuilt_in_function,
  isComplex_Primary,
  isComplex_Primary_body,
  isComplex_Primary_reference,
  isDerived_attr,
  isEntityDefinition,
  isEntityRef,
  isEnumeration_id,
  isEnumeration_type,
  isNamed_types,
  isExplicit_attr,
  isFunctionDefinition,
  isGroup_qualifier,
  isIndex_qualifier,
  isInverse_attr,
  isLiteral,
  isLocal_variable,
  isQualified_attribute,
  isQualifier,
  isQuery_expression,
  isSchemaDefinition,
  isSelect_extension,
  isSimple_factor,
  isSubtype_declaration,
  isSupertype_factor,
  isTypeDefinition,
  isVariable_id,
} from "./generated/ast.js";
import { getFunctionParameterType } from "../utils/function-helpers.js";
import { isProcedure_call_Or_Assigment_stmt_reference } from "./generated/ast.js";
import { ExpressP11Services } from "./express-module.js";
import { ExpressP11TypeContainer } from "./express-p11-type-container.js";
import { byDescriptionUri, CaseRuleNodeIndex, CaseRuleScope, IndexedCaseRuleScope, LazyCaseRuleScope } from "./express-p11-case-rule-scope.js";
import { isLongFormSchemaName } from "./express-p11-scope-index.js";
import { DefinitionType, ExpressP11ParameterTypeResolutionType, ExpressP11Schema } from "./express-p11-type-utilities.js";
import { getTypesFromParameterType } from "../utils/entity-helpers.js";
import { extractInstanceTypes, isTypeExtension } from "./type-system/semantic-type.js";

export type CustomExpressDescription<T> = {
  nameInScope: string;
  node: T;
};

export class ExpressP11ScopeProvider extends DefaultScopeProvider {
  protected readonly astNodeDescriptionProvider: AstNodeDescriptionProvider;
  private readonly typeContainer: ExpressP11TypeContainer;
  /** Per schema and build: the declarations it sees through its interfaces, keyed for the case rule. */
  private readonly interfaceIndexCache: WorkspaceCache<string, CaseRuleNodeIndex>;
  /** Per entity and build: the attributes its supertypes declare, nearest first. */
  private readonly inheritedAttributesCache: WorkspaceCache<EntityDefinition, Attribute_decl[]>;

  constructor(services: ExpressP11Services) {
    super(services);
    this.astNodeDescriptionProvider = services.workspace.AstNodeDescriptionProvider;
    this.typeContainer = services.validation.TypeContainer;
    this.interfaceIndexCache = new WorkspaceCache(services.shared);
    this.inheritedAttributesCache = new WorkspaceCache(services.shared);
  }

  override getScope(context: ReferenceInfo): Scope {
    try {
      const schemaNode = AstUtils.getContainerOfType(context.container, isSchemaDefinition);
      if (!schemaNode || !schemaNode.name) return EMPTY_SCOPE;
      const schema = this.typeContainer.getSchemaOf(schemaNode);
      if (!schema) return EMPTY_SCOPE;
      // Every scope below binds under the case rule (see express-p11-case-rule-scope.ts).
      const longForm = isLongFormSchemaName(schemaNode.name);

      if (this.reflection.getReferenceType(context) === NamedType.$type) {
        const visibleResources = this.typeContainer.getAllRessourcesFrom(schema, true);
        const visibleTypes = [
          ...visibleResources.resources.get(DefinitionType.Entity)?.values() ?? [],
          ...visibleResources.resources.get(DefinitionType.Type)?.values() ?? [],
          ...visibleResources.resources.get(DefinitionType.EnumType)?.values() ?? [],
          ...visibleResources.resources.get(DefinitionType.SelectType)?.values() ?? [],
        ].map((definition) => definition.resource.getNode());
        return this.caseRuleScope(visibleTypes, longForm);
      }

      if (isReferenceToControlledEntity(context)) {
        const entities = this.typeContainer.getAllRessourcesFrom(schema, true);
        if (!entities.resources.get(DefinitionType.Entity)) return EMPTY_SCOPE;
        const entitiesInScope = [...entities.resources.get(DefinitionType.Entity)!.values()].map((e) => e.resource.getNode());
        return this.caseRuleScope(entitiesInScope, longForm);
      }
      //type extension
      if (isReferenceToControlledType(context)) {
        const typeOfType = isSelect_extension(context.container) ? DefinitionType.SelectType : DefinitionType.EnumType;
        const resources = this.typeContainer.getAllRessourcesFrom(schema, true);
        if (!resources.resources.get(typeOfType)) return EMPTY_SCOPE;
        const types = [...resources.resources.get(typeOfType)!.values()].map((typeObject) => typeObject.resource.getNode());
        return this.caseRuleScope(types, longForm);
      }

      // INVERSE ... FOR [entity.]attribute (ISO 10303-11:2004 9.2.1.3): an explicit
      // attribute of the referencing entity, which includes the ones it inherits;
      // with an entity prefix, that entity's own explicit attributes.
      if (context.property === "forAttribute" && isInverse_attr(context.container)) {
        const inverseAttribute = context.container;
        const ofType = inverseAttribute.forEntity ? inverseAttribute.forEntity : inverseAttribute.type;
        if (ofType.error || !ofType.ref) return EMPTY_SCOPE;
        const candidates = inverseAttribute.forEntity
          ? this.typeContainer.getAttributesV2(ofType.ref)
          : this.typeContainer.getVisibleAttributes(ofType.ref, context.reference.$refText, false);
        return this.caseRuleScope(candidates.filter((attribute) => isExplicit_attr(attribute.$container)), longForm);
      }

      if (isGroup_qualifier(context.container) || isAttribute_qualifier(context.container)) {
        const searchingFor = isGroup_qualifier(context.container) ? QualifierKind.Group : QualifierKind.Attribute;
        const { nodes: nodesInScope, type: nodesInScopeType } = this.qualifierOperand(context.container, schema);

        if (searchingFor === QualifierKind.Attribute) {
          if (nodesInScope.length < 1) return EMPTY_SCOPE;

          switch (nodesInScopeType) {
            case ScopeType.Entities:
            case ScopeType.Entity:
              return this.resolveAttributeQualifierScope(nodesInScope, nodesInScopeType, context.reference.$refText, longForm);

            case ScopeType.Enums:
              return this.resolveEnumQualifierScope(nodesInScope, longForm);
            default:
              break;
          }
        }

        if (searchingFor === QualifierKind.Group) {
          return this.resolveGroupQualifierScope(nodesInScope, context.reference.$refText, longForm);
        }
      }

      return this.defaultScopeWithCaseRule(context, longForm, schema);
    } catch {
      return EMPTY_SCOPE;
    }
  }

  /** The given declarations as a scope under the case rule, scanned lazily per lookup. */
  private caseRuleScope(nodes: Iterable<AstNode>, longForm: boolean, outer?: Scope): Scope {
    return new LazyCaseRuleScope(nodes, this.nameProvider, this.descriptions, outer, longForm);
  }

  /**
   * The lookup for every other reference, each layer under the case rule: the
   * local symbols innermost first, then the declarations the schema sees
   * through its interfaces (ISO 10303-11:2004 clause 11), then the workspace
   * index in document-URI order. The index holds every schema of the
   * workspace, so without the interface layer a same-named declaration in an
   * unrelated schema could win over an interfaced one, and which one won
   * depended on the order in which the file system listed the documents.
   */
  private defaultScopeWithCaseRule(context: ReferenceInfo, longForm: boolean, schema: ExpressP11Schema): Scope {
    const referenceType = this.reflection.getReferenceType(context);
    // Innermost first; each layer is given the scope around it.
    const layers: Array<(outer: Scope) => Scope> = [];
    const localSymbols = AstUtils.getDocument(context.container).localSymbols;
    if (localSymbols) {
      // The target of an ALIAS binds in the scope around the statement, never to its own variable (13.2).
      let current: AstNode | undefined =
        isAlias_stmt(context.container) && context.property === "target" ? context.container.$container : context.container;
      do {
        if (localSymbols.has(current)) {
          const symbols = localSymbols.getStream(current).filter((description) => this.reflection.isSubtype(description.type, referenceType));
          layers.push((outer) => new CaseRuleScope(symbols, outer, longForm));
        }
        if (isEntityDefinition(current) && this.reflection.isSubtype(Attribute_decl.$type, referenceType)) {
          // The attributes the entity inherits are visible in it as its own are (ISO 10303-11:2004
          // 9.2.3.3): after its own names, before those of the schema; the nearest supertype first.
          const entity = current;
          const inherited = this.inheritedAttributesCache.get(entity, () =>
            this.typeContainer
              .getVisibleAttributeCandidates(entity, "", false)
              .filter((candidate) => candidate.direction === "ancestor")
              .flatMap((candidate) => candidate.declarations)
          );
          if (inherited.length > 0) layers.push((outer) => this.caseRuleScope(inherited, longForm, outer));
        }
        current = current.$container;
      } while (current);
    }
    let result = this.getGlobalScope(referenceType, context);
    const interfaced = this.interfaceIndexCache.get(
      `${this.typeContainer.domainKeyOf(context.container) ?? ""}\u0000${schema.getName()}\u0000${longForm ? "lf" : "sf"}`,
      () => new CaseRuleNodeIndex(this.visibleDeclarations(schema), this.nameProvider, longForm)
    );
    result = new IndexedCaseRuleScope(
      interfaced,
      (node) => this.reflection.isSubtype(node.$type, referenceType),
      this.nameProvider,
      this.descriptions,
      result
    );
    for (let i = layers.length - 1; i >= 0; i--) {
      result = layers[i](result);
    }
    return result;
  }

  /**
   * The index as a scope under the case rule, in document-URI order, cached per domain, reference
   * type and form. Only the declarations of the referencing document's domain are in it
   * (express-p11-domains.ts): a same-named declaration in a concatenated copy, a long form or
   * another checkout is never found.
   */
  protected override getGlobalScope(referenceType: string, context: ReferenceInfo): Scope {
    const schemaNode = AstUtils.getContainerOfType(context.container, isSchemaDefinition);
    const longForm = schemaNode?.name ? isLongFormSchemaName(schemaNode.name) : false;
    const domain = this.typeContainer.domainKeyOf(context.container);
    return this.globalScopeCache.get(`${domain ?? ""}\u0000${referenceType}\u0000${longForm ? "lf" : "sf"}`, () =>
      new CaseRuleScope(
        this.indexManager
          .allElements(referenceType)
          .filter((description) => this.typeContainer.domainKeyOfUri(description.documentUri.toString()) === domain)
          .toArray()
          .sort(byDescriptionUri),
        undefined,
        longForm
      )
    );
  }

  /** The entities and types a schema sees: its own and those its USE and REFERENCE statements bring in. */
  private visibleDeclarations(schema: ExpressP11Schema): AstNode[] {
    const nodes: AstNode[] = [];
    for (const definitions of this.typeContainer.getAllRessourcesFrom(schema, true).resources.values()) {
      for (const definition of definitions.values()) nodes.push(definition.resource.getNode());
    }
    return nodes;
  }

  /**
   * The declarations the left operand of a qualifier evaluates to, and how the
   * qualifier is to be read against them: `Entities` for an entity- or
   * select-typed operand, `Entity` for the partial complex entity value after a
   * group reference, `Enums` for an enumeration type. Shared by linking (through
   * getScope) and by the link-target census, so both read the operand alike.
   * `undefined` when the qualifier is not inside a known schema.
   */
  getQualifierOperand(qualifier: Attribute_qualifier | Group_qualifier): { nodes: AstNode[]; type: ScopeType } | undefined {
    const schemaNode = AstUtils.getContainerOfType(qualifier, isSchemaDefinition);
    if (!schemaNode?.name) return undefined;
    const schema = this.typeContainer.getSchemaOf(schemaNode);
    if (!schema) return undefined;
    try {
      return this.qualifierOperand(qualifier, schema);
    } catch {
      return undefined;
    }
  }

  private qualifierOperand(qualifier: Attribute_qualifier | Group_qualifier, schema: ExpressP11Schema): { nodes: AstNode[]; type: ScopeType } {
    const empty = { nodes: [], type: ScopeType.Empty };
    const searchingFor = isGroup_qualifier(qualifier) ? QualifierKind.Group : QualifierKind.Attribute;

    const nodesInScope: AstNode[] = [];
    let nodesInScopeType: ScopeType = ScopeType.Empty;

    if (isQualified_attribute(qualifier.$container)) {
      if (searchingFor === QualifierKind.Group) {
        const entity = AstUtils.getContainerOfType(qualifier, isEntityDefinition);
        if (entity) {
          nodesInScopeType = ScopeType.Entities;
          nodesInScope.push(entity);
        }
      }

      if (searchingFor === QualifierKind.Attribute) {
        const entity = qualifier.$container.group?.entity?.ref;
        if (!entity || !isEntityDefinition(entity)) return empty;
        nodesInScope.push(entity);
        nodesInScopeType = ScopeType.Entity;
      }
    }

    if (isAlias_stmt(qualifier.$container)) {
      return this.aliasChainType(qualifier.$container, qualifier.$containerIndex ?? 0, schema);
    }

    if (isComplex_Primary_body(qualifier.$container) || isAssignment_stmt_body(qualifier.$container)) {
      const complexbody = qualifier.$container;
      const index = qualifier.$containerIndex ?? 0;
      // The operand is the nearest preceding qualifier that is not an index, or
      // the head. Index qualifiers are stepped over however many there are: the
      // element type of a nested aggregate is read from the declaration by
      // getTypesFromParameterType, which strips every aggregation level.
      let position = index - 1;
      while (position >= 0 && isIndex_qualifier(complexbody.qualifiers[position])) position -= 1;
      const leftMember: AstNode | string = position >= 0 ? complexbody.qualifiers[position] : complexbody.$container.head;

      if (isComplex_Primary_reference(leftMember) || isProcedure_call_Or_Assigment_stmt_reference(leftMember)) {
        if (!leftMember.to.ref) return empty;
        const leftNode = leftMember.to.ref;
        if (!leftNode) return empty;
        const { nodes, type } = this.getSimpleScopeOptions(leftNode, schema);
        nodesInScope.push(...nodes);
        nodesInScopeType = type;
      }
      if (isBuilt_in_constant_or_function(leftMember)) {
        switch (leftMember.toLowerCase()) {
          case "self": {
            const self = this.resolveSelfType(qualifier);
            if (self.nodes.length > 0) {
              nodesInScope.push(...self.nodes);
              nodesInScopeType = self.type;
            }
            break;
          }
        }
      }
      if (isQualifier(leftMember)) return this.qualifierMemberType(leftMember);
    }

    return { nodes: nodesInScope, type: nodesInScopeType };
  }

  /** The operand a qualifier leaves for the next one: the entities of an attribute's type, or the entity of a group reference. */
  private qualifierMemberType(member: Qualifier): { nodes: AstNode[]; type: ScopeType } {
    const empty = { nodes: [], type: ScopeType.Empty };
    if (isAttribute_qualifier(member)) {
      const attribute = member.target?.ref;
      if (!attribute || (attribute.$type !== "Redeclared_attribute" && attribute.$type !== "Attribute_id")) return empty;
      if (!isExplicit_attr(attribute.$container) && !isDerived_attr(attribute.$container) && !isInverse_attr(attribute.$container)) return empty;
      const attributeType = this.typeContainer.resolveAttribute(attribute.$container);
      if (attributeType.type === ExpressP11ParameterTypeResolutionType.EntityDefinition) return { nodes: attributeType.value, type: ScopeType.Entities };
      return empty;
    }
    if (isGroup_qualifier(member)) {
      const entity = member.entity?.ref;
      return isEntityDefinition(entity) ? { nodes: [entity], type: ScopeType.Entity } : empty;
    }
    return empty;
  }

  /**
   * ISO 10303-11:2004 13.2: the operand after an alias target and its first `end` qualifiers. Index
   * qualifiers are stepped over as in `qualifierOperand`. A target that is itself an alias variable
   * binds outside its own alias statement, so the chain moves outward and ends; `depth` guards it.
   */
  private aliasChainType(alias: Alias_stmt, end: number, schema: ExpressP11Schema, depth = 0): { nodes: AstNode[]; type: ScopeType } {
    const empty = { nodes: [], type: ScopeType.Empty };
    if (depth > 32) return empty;
    let position = end - 1;
    while (position >= 0 && isIndex_qualifier(alias.qualifiers[position])) position -= 1;
    if (position >= 0) return this.qualifierMemberType(alias.qualifiers[position]);
    const head = alias.target?.ref;
    if (!head) return empty;
    if (isVariable_id(head) && isAlias_stmt(head.$container)) {
      return this.aliasChainType(head.$container, head.$container.qualifiers.length, schema, depth + 1);
    }
    return this.getSimpleScopeOptions(head, schema);
  }

  private resolveGroupQualifierScope(options: AstNode[], filter: string = "", longForm: boolean = false): Scope {
    const graphProcessed: string[] = [];
    const entities: EntityDefinition[] = [];
    for (const entity of options) {
      if (!graphProcessed.includes(this.typeContainer.getGraphKey(entity as EntityDefinition))) {
        let graph = this.typeContainer.getFullSubSuperGraph(entity as EntityDefinition, filter);
        // The graph is keyed exact-case; in a long form the written name may differ in case from the declaration.
        if (graph.length === 0 && longForm && filter.length > 0) graph = this.typeContainer.getFullSubSuperGraph(entity as EntityDefinition);
        entities.push(...graph);
        graphProcessed.push(this.typeContainer.getGraphKey(entity as EntityDefinition));
      }
    }
    return this.caseRuleScope(entities, longForm);
  }

  private resolveEnumQualifierScope(options: AstNode[], longForm: boolean): Scope {
    return this.caseRuleScope(options, longForm);
  }

  /**
   * ISO 10303-11:2004 12.7.3. For an entity-typed operand the attribute shall be
   * declared in that entity, a supertype or a subtype of it; for a select-typed
   * operand, in a member or a supertype or subtype of a member. The candidates
   * are listed nearest first (the entity, then each supertype depth, then each
   * subtype depth) so that the linker's first match is the nearest declaration.
   * After a group reference (`Entity`) only the named entity's own declarations
   * count: "shall occur within the entity declaration for that partial complex
   * entity data type".
   */
  private resolveAttributeQualifierScope(options: AstNode[], type: ScopeType, filter: string = "", longForm: boolean = false): Scope {
    const attributes: Attribute_decl[] = [];
    if (type === ScopeType.Entities) {
      const seen = new Set<Attribute_decl>();
      for (const option of options) {
        if (!isEntityDefinition(option)) continue;
        for (const attribute of this.typeContainer.getVisibleAttributes(option, filter)) {
          if (seen.has(attribute)) continue;
          seen.add(attribute);
          attributes.push(attribute);
        }
      }
      return this.caseRuleScope(attributes, longForm);
    }

    if (type === ScopeType.Entity && options.length == 1) {
      attributes.push(...this.typeContainer.getAttributesV2(options[0] as EntityDefinition));
      return this.caseRuleScope(attributes, longForm);
    }
    return EMPTY_SCOPE;
  }
  getSimpleScopeOptions(leftNode: AstNode, schema: ExpressP11Schema): { nodes: AstNode[]; type: ScopeType } {
    if (!leftNode) return { nodes: [], type: ScopeType.Empty };
    let nodes: AstNode[] = [];
    switch (leftNode.$type) {
      case Redeclared_attribute.$type:
      case Attribute_id.$type:
        if (!isExplicit_attr(leftNode.$container) && !isDerived_attr(leftNode.$container) && !isInverse_attr(leftNode.$container))
          return { nodes: [], type: ScopeType.Empty };
        const attribute = leftNode.$container;
        const attributeType = this.typeContainer.resolveAttribute(attribute);
        if (attributeType.type === ExpressP11ParameterTypeResolutionType.EntityDefinition) {
          return { nodes: attributeType.value, type: ScopeType.Entities };
        }
        break;
      case Parameter_id.$type:
        nodes = getFunctionParameterType(leftNode as Parameter_id).map((type) => type.node);
        return { nodes, type: ScopeType.Entities };

      case Variable_id.$type:
        const variable = leftNode as Variable_id;
        if (isVariable_id(variable) && isLocal_variable(variable.$container)) {
          const parameterType = variable.$container.type;
          nodes = getTypesFromParameterType(parameterType).map((type) => type.node);
          return { nodes, type: ScopeType.Entities };
        }
        if (isVariable_id(variable) && isQuery_expression(variable.$container)) {
          const source = variable.$container.source;
          if (source.expression) return this.getSimpleExpressionType(source.expression, schema);
        }
        if (isVariable_id(variable) && isAlias_stmt(variable.$container)) {
          return this.aliasChainType(variable.$container, variable.$container.qualifiers.length, schema);
        }
        return { nodes, type: ScopeType.Entities };

      case TypeDefinition.$type: {
        const enumeration = this.aliasedEnumeration(leftNode as TypeDefinition);
        if (!enumeration) return { nodes: [], type: ScopeType.Empty };
        // A prefix that names the enumeration itself is looked up in the referencing schema, as
        // before. Through an alias, the items come from the schema that declares the
        // enumeration the chain ends in: the alias may be interfaced from another schema, where
        // the enumeration's name is not interfaced into the referencing schema or names a
        // declaration of its own there.
        const owner = enumeration === leftNode ? undefined : AstUtils.getContainerOfType(enumeration, isSchemaDefinition);
        const lookupSchema = owner ? this.typeContainer.getSchemaOf(owner) : schema;
        const type = lookupSchema?.getAllResources().findByName(enumeration.name);
        if (!type || type.type !== DefinitionType.EnumType) return { nodes: [], type: ScopeType.Empty };
        const enums = type.resource.getValues();

        nodes = enums.map((e) => e.node);
        return { nodes, type: ScopeType.Enums };
      }

      case FunctionDefinition.$type:
        if (!(leftNode as FunctionDefinition).head?.returnType) return { nodes: [], type: ScopeType.Empty };
        nodes = getTypesFromParameterType((leftNode as FunctionDefinition).head.returnType).map((type) => type.node);
        return { nodes, type: ScopeType.Entities };

      case EntityDefinition.$type:
        return { nodes: [leftNode], type: ScopeType.Entities };
    }
    return { nodes: [], type: ScopeType.Empty };
  }
  /**
   * The enumeration a type prefix stands for (ISO 10303-11:2004 12.7.2): the type
   * itself when it is an ENUMERATION, or the enumeration that a chain of renaming
   * declarations `TYPE alias = base;` ends in (9.1, 8.3.2). The long-form procedure
   * writes every extending enumeration that way (G.5.3.1 EXAMPLE 2 and EXAMPLE 3).
   * Accepting such a prefix is a reading of 12.7.2: 8.4.1 NOTE 3 says a type_id that
   * qualifies an enumeration_id is always an enumeration data type. A chain that ends
   * elsewhere, or loops, gives none.
   */
  private aliasedEnumeration(type: TypeDefinition): TypeDefinition | undefined {
    const seen = new Set<TypeDefinition>();
    let current: TypeDefinition | undefined = type;
    while (current && !seen.has(current)) {
      if (isEnumeration_type(current.underlyingType)) return current;
      seen.add(current);
      const next: AstNode | undefined = isNamed_types(current.underlyingType) ? current.underlyingType.of?.ref : undefined;
      current = isTypeDefinition(next) ? next : undefined;
    }
    return undefined;
  }

  private getSimpleExpressionType(expression: Simple_expression, schema: ExpressP11Schema): { nodes: AstNode[]; type: ScopeType } {
    if (isSimple_factor(expression)) {
      if (expression.primary) {
        return this.getPrimaryType(expression.primary, schema);
      }
    }
    if (isQuery_expression(expression)) {
      if (expression.variable) {
        return this.getSimpleScopeOptions(expression.variable, schema);
      }
    }
    return { nodes: [], type: ScopeType.Empty };
  }

  private resolveSelfType(node: AstNode): { nodes: AstNode[]; type: ScopeType } {
    const entity = AstUtils.getContainerOfType(node, isEntityDefinition);
    if (entity) return { nodes: [entity], type: ScopeType.Entities };
    const typeDefinition = AstUtils.getContainerOfType(node, isTypeDefinition);
    if (typeDefinition) {
      const nodes = extractInstanceTypes(typeDefinition.underlyingType);
      if (nodes.length > 0) return { nodes, type: ScopeType.Entities };
    }
    return { nodes: [], type: ScopeType.Empty };
  }

  private getPrimaryType(primary: Primary, schema: ExpressP11Schema): { nodes: AstNode[]; type: ScopeType } {
    if (isComplex_Primary(primary)) {
      if (!primary.body) {
        if (isComplex_Primary_reference(primary.head)) {
          if (primary.head.to.ref) return this.getSimpleScopeOptions(primary.head.to.ref, schema);
        }
      }
      if (isComplex_Primary_reference(primary.head) && isFunctionDefinition(primary.head.to.ref) && primary.body?.qualifiers.length < 1) {
        return this.getSimpleScopeOptions(primary.head.to.ref, schema);
      }
      if (isBuilt_in_function(primary.head)) {
        if (primary.head.toLowerCase() === "USEDIN".toLowerCase()) {
          const fullyQualifiedAttributeName = primary.body.parameterList?.params[1];
          if (!fullyQualifiedAttributeName) return { nodes: [], type: ScopeType.Empty };
          const namePath = resolveFullyQualifiedAttributeName(fullyQualifiedAttributeName);
          if (!namePath) return { nodes: [], type: ScopeType.Empty };
          if (namePath.length !== 3) return { nodes: [], type: ScopeType.Empty };
          const entity = this.typeContainer.findEntityByInsensitiveName(namePath[0], namePath[1], primary);
          if (!entity) return { nodes: [], type: ScopeType.Empty };
          return { nodes: [entity.getNode()], type: ScopeType.Entities };
        }
      }

      if (isBuilt_in_constant_or_function(primary.head) && primary.head.toLowerCase() === "self" && (primary.body?.qualifiers?.length ?? 0) === 0) {
        return this.resolveSelfType(primary);
      }
      if (primary.body?.qualifiers) {
        const lastQualifier = primary.body?.qualifiers.at(primary.body?.qualifiers.length - 1);
        if (isAttribute_qualifier(lastQualifier))
          if (!isEnumeration_id(lastQualifier.target) && lastQualifier.target.ref)
            return this.getSimpleScopeOptions(lastQualifier.target.ref, schema);
      }
    }
    return { nodes: [], type: ScopeType.Empty };
  }
}

const resolveFullyQualifiedAttributeName = (fullyQualifiedAttributeName: AstNode): string[] | undefined => {
  let namePath: string[] = [];
  if (isSimple_factor(fullyQualifiedAttributeName)) {
    namePath = getStringFromSimpleFactor(fullyQualifiedAttributeName)?.split(".") ?? [];
  }
  if (isBinaryExpression(fullyQualifiedAttributeName)) {
    const binaryExpressName = fullyQualifiedAttributeName as BinaryExpression;
    if (isSimple_factor(binaryExpressName.left) && isSimple_factor(binaryExpressName.right)) {
      const leftString = getStringFromSimpleFactor(binaryExpressName.left);
      const rightString = getStringFromSimpleFactor(binaryExpressName.right);
      if (!leftString || !rightString) return;
      namePath = (leftString + rightString).split(".");
    }
  }
  if (namePath.length !== 3) return;
  return namePath;
};

const getStringFromSimpleFactor = (simpleFactor: Simple_factor): string | undefined => {
  if (isSimple_factor(simpleFactor)) {
    if (isLiteral((simpleFactor as Simple_factor).primary)) {
      const namePath = ((simpleFactor as Simple_factor).primary as Literal).value.replaceAll("'", "");
      return namePath;
    }
  }
  return;
};

export const isReferenceToControlledEntity = (context: ReferenceInfo): boolean => {
  return (
    context.property === "entity" &&
    isEntityRef(context.container) &&
    (isSubtype_declaration(context.container.$container) || isSupertype_factor(context.container.$container))
  );
};
export const isReferenceToControlledType = (context: ReferenceInfo): boolean => {
  return context.property === "type" && isTypeExtension(context.container);
};

export enum ScopeType {
  Entities,
  Entity,
  Enums,
  Empty,
}

enum QualifierKind {
  Group,
  Attribute,
}
