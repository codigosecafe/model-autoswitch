import { ADAPTERS } from './adapters'
import { createEngine } from './engine'

export { ADAPTERS } from './adapters'
export { createEngine, MIN_SAVED, PROTECTED, type Optimized } from './engine'
export { parseCommand } from './command'
export { expand, group } from './group'
export { detectProject, toolLabel, type JsProject } from './project'
export { CHARS_PER_TOKEN, emptyOutput, outputRows, recordOutput, type OutputStats } from './stats'
export type { Adapter, Match, Op, Rule, Segment } from './types'

/** Motor com os ecossistemas embutidos. */
export const optimizeOutput = createEngine(ADAPTERS)
