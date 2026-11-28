// ─── Dynamics 365 scan analysis ──────────────────────────────────────────────
//
// Pure functions, no API calls, so each check can be tested on fixtures.
// scan.ts fetches the data and passes it in.

// ─── Publishers and naming ──────────────────────────────────────────────────

export interface PublisherDef {
  uniqueName: string
  friendlyName: string
  prefix: string
}

export interface NamingResult {
  /** Custom entities the org owns (not from a Microsoft publisher). */
  ownCustom: string[]
  /** Own custom entities on a default publisher prefix, or on no known publisher's prefix. */
  violations: string[]
  ownPrefixes: string[]
  defaultPrefixes: string[]
}

const MICROSOFT_PUBLISHER = /microsoft|dynamics ?365/i
const DEFAULT_PUBLISHER = /default ?publisher/i

/** The part of a logical name before the first underscore, e.g. `contoso` in `contoso_project`. */
export function prefixOf(logicalName: string): string | null {
  const i = logicalName.indexOf('_')
  return i > 0 ? logicalName.slice(0, i).toLowerCase() : null
}

/**
 * Naming rule: a custom entity should carry the prefix of a solution publisher
 * the organisation declared. Entities on a default publisher's prefix (`new`,
 * or the CDS Default Publisher's `cr…`), or on no known publisher's prefix,
 * were created outside a governed solution. Entities from Microsoft publishers
 * (`msdyn_`, `adx_` and so on) are the vendor's, so they are left out.
 */
export function analyseNaming(customEntities: string[], publishers: PublisherDef[]): NamingResult {
  const microsoft = new Set<string>()
  const defaults = new Set<string>(['new'])
  const own = new Set<string>()
  for (const p of publishers) {
    const prefix = p.prefix.toLowerCase()
    if (!prefix) continue
    const name = `${p.uniqueName} ${p.friendlyName}`
    if (MICROSOFT_PUBLISHER.test(name)) microsoft.add(prefix)
    else if (DEFAULT_PUBLISHER.test(name)) defaults.add(prefix)
    else own.add(prefix)
  }
  // A prefix shared by an own publisher and a Microsoft one counts as own.
  for (const p of own) microsoft.delete(p)

  const ownCustom: string[] = []
  const violations: string[] = []
  for (const entity of customEntities) {
    const prefix = prefixOf(entity)
    if (prefix && microsoft.has(prefix)) continue
    ownCustom.push(entity)
    if (!prefix || defaults.has(prefix) || !own.has(prefix)) violations.push(entity)
  }
  return {
    ownCustom: ownCustom.sort(),
    violations: violations.sort(),
    ownPrefixes: [...own].sort(),
    defaultPrefixes: [...defaults].sort(),
  }
}

// ─── Cloud flows: trigger graph, cycles, nesting, error handling ────────────

export type Message = 'create' | 'update' | 'delete'

export interface FlowDef {
  id: string
  name: string
  /** The flow's `clientdata` JSON (its definition), or null if not readable. */
  clientdata: string | null
}

export interface FlowTrigger {
  entity: string
  messages: Message[]
  /** Columns that must change for an update to fire the flow; empty means any. */
  filteringColumns: string[]
}

export interface FlowWrite {
  entity: string
  message: Message
  /** Columns the action sets, when the definition lists them. */
  columns: string[]
}

export interface ParsedFlow {
  id: string
  name: string
  triggers: FlowTrigger[]
  writes: FlowWrite[]
  actionCount: number
  maxDepth: number
  hasErrorHandling: boolean
}

export interface FlowAnalysis {
  parsed: ParsedFlow[]
  /** Flows whose definition could not be read or parsed. */
  unparsed: string[]
  /** Each group of flows that can trigger each other in a loop (a strongly connected component, or one flow that triggers itself). */
  cycles: Array<{ flowIds: string[]; flowNames: string[] }>
  maxNestingDepth: number
  /** Flows with at least one action and no action that runs after a failure or timeout. */
  withoutErrorHandling: Array<{ id: string; name: string }>
}

// Dataverse "When a row is added, modified or deleted" trigger message codes.
const TRIGGER_MESSAGES: Record<number, Message[]> = {
  1: ['create'], 2: ['delete'], 3: ['update'], 4: ['create', 'update'],
  5: ['create', 'delete'], 6: ['update', 'delete'], 7: ['create', 'update', 'delete'],
}

const WRITE_OPERATIONS: Record<string, Message> = {
  CreateRecord: 'create',
  UpdateRecord: 'update',
  UpdateOnlyRecord: 'update',
  DeleteRecord: 'delete',
}

type Json = Record<string, unknown>
const asObj = (v: unknown): Json | null => (v && typeof v === 'object' && !Array.isArray(v) ? v as Json : null)

/** Read a flow definition from its clientdata. Returns null if it is not a readable cloud flow. */
export function parseFlow(flow: FlowDef, entitySetToLogical: Map<string, string>): ParsedFlow | null {
  if (!flow.clientdata) return null
  let data: Json | null
  try {
    data = asObj(JSON.parse(flow.clientdata))
  } catch {
    return null
  }
  const definition = asObj(asObj(data?.properties)?.definition)
  if (!definition) return null

  const triggers: FlowTrigger[] = []
  for (const t of Object.values(asObj(definition.triggers) ?? {})) {
    const trig = asObj(t)
    const inputs = asObj(trig?.inputs)
    const op = asObj(inputs?.host)?.operationId
    if (trig?.type !== 'OpenApiConnectionWebhook' || op !== 'SubscribeWebhookTrigger') continue
    const params = asObj(inputs?.parameters) ?? {}
    const entity = String(params['subscriptionRequest/entityname'] ?? '').toLowerCase()
    const messages = TRIGGER_MESSAGES[Number(params['subscriptionRequest/message'])]
    if (!entity || !messages) continue
    const filtering = String(params['subscriptionRequest/filteringattributes'] ?? '')
      .split(',').map(s => s.trim().toLowerCase()).filter(Boolean)
    triggers.push({ entity, messages, filteringColumns: filtering })
  }

  const writes: FlowWrite[] = []
  let actionCount = 0
  let maxDepth = 0
  let hasErrorHandling = false

  const walk = (actions: unknown, depth: number) => {
    for (const a of Object.values(asObj(actions) ?? {})) {
      const action = asObj(a)
      if (!action) continue
      actionCount++
      for (const states of Object.values(asObj(action.runAfter) ?? {})) {
        if (Array.isArray(states) && states.some(s => s === 'Failed' || s === 'TimedOut')) hasErrorHandling = true
      }
      const inputs = asObj(action.inputs)
      const op = asObj(inputs?.host)?.operationId
      if (action.type === 'OpenApiConnection' && typeof op === 'string' && WRITE_OPERATIONS[op]) {
        const params = asObj(inputs?.parameters) ?? {}
        const set = String(params.entityName ?? '').toLowerCase()
        const entity = entitySetToLogical.get(set) ?? set
        if (entity) {
          const columns = Object.keys(params).filter(k => k.startsWith('item/')).map(k => k.slice(5).toLowerCase())
          writes.push({ entity, message: WRITE_OPERATIONS[op], columns })
        }
      }
      // Containers: Scope, Foreach, Until (actions), If (actions + else), Switch (cases + default).
      const children: unknown[] = [action.actions, asObj(action.else)?.actions, asObj(action.default)?.actions]
      for (const c of Object.values(asObj(action.cases) ?? {})) children.push(asObj(c)?.actions)
      const nested = children.filter(c => asObj(c) && Object.keys(asObj(c)!).length > 0)
      if (nested.length > 0) {
        maxDepth = Math.max(maxDepth, depth + 1)
        for (const c of nested) walk(c, depth + 1)
      }
    }
  }
  walk(definition.actions, 0)

  return { id: flow.id, name: flow.name, triggers, writes, actionCount, maxDepth, hasErrorHandling }
}

/** True when a write by one flow would fire another flow's trigger. */
function fires(write: FlowWrite, trigger: FlowTrigger): boolean {
  if (write.entity !== trigger.entity || !trigger.messages.includes(write.message)) return false
  // An update only fires a trigger with filtering columns if it sets one of them.
  // When the action does not list its columns, assume it can.
  if (write.message === 'update' && trigger.filteringColumns.length > 0 && write.columns.length > 0) {
    return write.columns.some(c => trigger.filteringColumns.includes(c))
  }
  return true
}

/**
 * Build the trigger graph of active cloud flows (flow A → flow B when an action
 * in A writes a row that fires B's Dataverse trigger) and find loops with a
 * depth-first search (Tarjan's strongly connected components).
 */
export function analyseFlows(flows: FlowDef[], entitySetToLogical: Map<string, string>): FlowAnalysis {
  const parsed: ParsedFlow[] = []
  const unparsed: string[] = []
  for (const f of flows) {
    const p = parseFlow(f, entitySetToLogical)
    if (p) parsed.push(p)
    else unparsed.push(f.id)
  }

  const edges = new Map<string, Set<string>>()
  for (const a of parsed) {
    const out = new Set<string>()
    for (const b of parsed) {
      if (a.writes.some(w => b.triggers.some(t => fires(w, t)))) out.add(b.id)
    }
    edges.set(a.id, out)
  }

  // Tarjan's algorithm, iterative so a large flow estate cannot overflow the stack.
  let index = 0
  const idx = new Map<string, number>()
  const low = new Map<string, number>()
  const onStack = new Set<string>()
  const stack: string[] = []
  const components: string[][] = []
  for (const start of parsed.map(p => p.id)) {
    if (idx.has(start)) continue
    const work: Array<{ node: string; next: Iterator<string> }> = []
    const visit = (node: string) => {
      idx.set(node, index); low.set(node, index); index++
      stack.push(node); onStack.add(node)
      work.push({ node, next: (edges.get(node) ?? new Set<string>()).values() })
    }
    visit(start)
    while (work.length > 0) {
      const frame = work[work.length - 1]
      const step = frame.next.next()
      if (!step.done) {
        const w = step.value
        if (!idx.has(w)) visit(w)
        else if (onStack.has(w)) low.set(frame.node, Math.min(low.get(frame.node)!, idx.get(w)!))
        continue
      }
      work.pop()
      if (work.length > 0) {
        const parent = work[work.length - 1].node
        low.set(parent, Math.min(low.get(parent)!, low.get(frame.node)!))
      }
      if (low.get(frame.node) === idx.get(frame.node)) {
        const comp: string[] = []
        let w: string
        do {
          w = stack.pop()!
          onStack.delete(w)
          comp.push(w)
        } while (w !== frame.node)
        components.push(comp)
      }
    }
  }

  const nameOf = new Map(parsed.map(p => [p.id, p.name]))
  const cycles = components
    .filter(c => c.length > 1 || edges.get(c[0])?.has(c[0]))
    .map(c => {
      const ids = [...c].sort()
      return { flowIds: ids, flowNames: ids.map(id => nameOf.get(id) ?? id) }
    })
    .sort((a, b) => a.flowIds[0].localeCompare(b.flowIds[0]))

  return {
    parsed,
    unparsed,
    cycles,
    maxNestingDepth: parsed.reduce((m, p) => Math.max(m, p.maxDepth), 0),
    withoutErrorHandling: parsed
      .filter(p => p.actionCount > 0 && !p.hasErrorHandling)
      .map(p => ({ id: p.id, name: p.name })),
  }
}

// ─── Views: attributes referenced in FetchXML ────────────────────────────────

/**
 * Columns a view's FetchXML refers to, as `entity.column`, including linked
 * entities. Covers `<attribute>`, `<order>` and `<condition>` elements.
 */
export function viewColumns(fetchxml: string): string[] {
  const out = new Set<string>()
  const entityStack: string[] = []
  const tag = /<(\/?)(entity|link-entity|attribute|order|condition)\b([^>]*?)(\/?)>/gi
  const attr = (attrs: string, name: string) => new RegExp(`\\b${name}\\s*=\\s*["']([^"']+)["']`, 'i').exec(attrs)?.[1]
  let m: RegExpExecArray | null
  while ((m = tag.exec(fetchxml)) !== null) {
    const [, closing, rawName, attrs, selfClosing] = m
    const name = rawName.toLowerCase()
    if (name === 'entity' || name === 'link-entity') {
      if (closing) entityStack.pop()
      else {
        entityStack.push((attr(attrs, 'name') ?? '').toLowerCase())
        if (selfClosing) entityStack.pop()
      }
      continue
    }
    if (closing) continue
    const current = entityStack[entityStack.length - 1]
    // A condition can name another entity's alias; only count plain ones.
    if (!current || (name === 'condition' && attr(attrs, 'entityname'))) continue
    const column = attr(attrs, name === 'condition' ? 'attribute' : 'name')
    if (column) out.add(`${current}.${column.toLowerCase()}`)
  }
  return [...out].sort()
}

// ─── Data quality from a record sample ──────────────────────────────────────

export interface SampledRecord {
  id: string
  modifiedOn: string | null
  /** The value duplicates are matched on (email, name); null when blank. */
  matchKey: string | null
  /** Required columns with no value on this record. */
  missingRequired: number
}

export interface RecordQuality {
  sampled: number
  duplicates: number
  incomplete: number
  stale30d: number
  stale90d: number
  stale180d: number
  sampleDuplicateIds: string[]
  sampleIncompleteIds: string[]
}

/** Normalise a match key: trimmed, lower case, inner spaces collapsed. */
export function normaliseKey(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const k = value.trim().toLowerCase().replace(/\s+/g, ' ')
  return k.length > 0 ? k : null
}

/**
 * Duplicates are records beyond the first that share a match key. Staleness is
 * days since the record was last modified.
 */
export function analyseRecords(records: SampledRecord[], now: Date): RecordQuality {
  const DAY = 86400000
  const seen = new Set<string>()
  const dupIds: string[] = []
  const incompleteIds: string[] = []
  let s30 = 0, s90 = 0, s180 = 0
  for (const r of records) {
    if (r.matchKey) {
      if (seen.has(r.matchKey)) dupIds.push(r.id)
      else seen.add(r.matchKey)
    }
    if (r.missingRequired > 0) incompleteIds.push(r.id)
    if (r.modifiedOn) {
      const age = (now.getTime() - Date.parse(r.modifiedOn)) / DAY
      if (age > 30) s30++
      if (age > 90) s90++
      if (age > 180) s180++
    }
  }
  return {
    sampled: records.length,
    duplicates: dupIds.length,
    incomplete: incompleteIds.length,
    stale30d: s30,
    stale90d: s90,
    stale180d: s180,
    sampleDuplicateIds: dupIds.slice(0, 5),
    sampleIncompleteIds: incompleteIds.slice(0, 5),
  }
}

/** The Web API column name for an attribute: lookups are read as `_name_value`. */
export function webApiColumn(logicalName: string, attributeType: string): string {
  return ['Lookup', 'Customer', 'Owner'].includes(attributeType) ? `_${logicalName}_value` : logicalName
}
