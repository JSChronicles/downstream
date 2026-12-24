export function isGitObjectId(value) {
    return (typeof value === 'string' && (value.length === 40 || value.length === 64) && /^[a-f0-9]+$/.test(value));
}
