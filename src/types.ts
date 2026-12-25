export interface Rule {
  files: string[]
  exclude?: string[]
  pattern?: string
  replace?: string
  optional?: boolean
  dependency?: string
  table?: string
  key?: string
  ecosystem?: string
}
export interface Matcher {
  matches: (path: string) => boolean
  optional?: boolean
  apply: (text: string) => { text: string; count: number }
}
export interface PageTarget {
  page: string
  tag: string
  pageRules: Matcher['apply'][]
  blocks: Map<string, string>
  repo?: never
  rules?: never
  event?: never
  payload?: never
}
export type Target = PageTarget | RepoTarget
export type RepoTarget = { repo: string; tag: string; page?: never } & (
  | { event: string; payload: Record<string, string>; rules?: never }
  | { rules: Matcher[]; workspace?: true; event?: never; payload?: never }
)
export interface Entry {
  path: string
  mode: string
  sha: string
}
export interface Tree {
  truncated?: boolean
  tree: Entry[]
}
export type Call = <T = void>(path: string, data?: unknown, method?: string) => Promise<T>
export interface Scope {
  repo: string
  base: string
  source: string
  bot: string
  tag: string
}
export interface Comment {
  user?: { type: string; login: string }
  body?: string
}
export interface Pull extends Comment {
  number: number
  title: string
  state: string
  html_url: string
  base: { ref: string }
  head: { ref: string; sha: string; repo?: { full_name: string } }
  commits: number
}
