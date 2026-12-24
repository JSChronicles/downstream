export type Ast =
  | { kind: 'scalar'; value: string }
  | { kind: 'mapping'; items: { key: Ast; value: Ast }[]; value?: never }
  | { kind: 'sequence'; items: Ast[]; value?: never }
  | { kind: 'alias'; value?: never }
export interface YamlEvent {
  type: number
  valueStart: number
  valueEnd: number
}
export const EVENT_SCALAR: number
export const CORE_SCHEMA: unknown
export function load(source: string, options: { maxAliases: number; maxDepth: number }): unknown
export function parseEvents(source: string, options: { maxDepth: number }): Iterable<YamlEvent>
export function eventsToAst(
  events: YamlEvent[],
  options: { source: string; schema: unknown }
): { contents: Ast }[]
