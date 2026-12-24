export function isGitObjectId(value: unknown): value is string {
  return (
    typeof value === 'string' && (value.length === 40 || value.length === 64) && /^[a-f0-9]+$/.test(value)
  )
}
