// A small JSON Schema check for the subset the pipeline's own schemas use: type, properties,
// required, additionalProperties: false, enum, items, minItems, maxItems. A model's answer is
// checked against it before it is used or cached.
export function schemaProblems(v: unknown, schema: any, path = '$'): string[] {
  const out: string[] = []
  if (!schema || typeof schema !== 'object') return out
  const t = schema.type
  const typeOk = (x: unknown): boolean => {
    switch (t) {
      case 'object':
        return typeof x === 'object' && x !== null && !Array.isArray(x)
      case 'array':
        return Array.isArray(x)
      case 'string':
        return typeof x === 'string'
      case 'boolean':
        return typeof x === 'boolean'
      case 'integer':
        return Number.isInteger(x)
      case 'number':
        return typeof x === 'number' && Number.isFinite(x)
      default:
        return true
    }
  }
  if (t && !typeOk(v)) return [`${path}: expected ${t}`]
  if (schema.enum && !schema.enum.includes(v)) out.push(`${path}: not one of the allowed values`)
  if (t === 'object') {
    const o = v as Record<string, unknown>
    for (const k of schema.required ?? []) if (!(k in o)) out.push(`${path}.${k}: missing`)
    for (const [k, val] of Object.entries(o)) {
      const ps = schema.properties?.[k]
      if (!ps) {
        if (schema.additionalProperties === false) out.push(`${path}.${k}: not allowed`)
        continue
      }
      out.push(...schemaProblems(val, ps, `${path}.${k}`))
    }
  }
  if (t === 'array') {
    const a = v as unknown[]
    if (schema.minItems !== undefined && a.length < schema.minItems) out.push(`${path}: fewer than ${schema.minItems} items`)
    if (schema.maxItems !== undefined && a.length > schema.maxItems) out.push(`${path}: more than ${schema.maxItems} items`)
    a.forEach((x, i) => out.push(...schemaProblems(x, schema.items, `${path}[${i}]`)))
  }
  return out
}
