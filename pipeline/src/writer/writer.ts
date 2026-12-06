// The model behind the edition sits behind this interface, so an API key can replace the
// headless CLI later without touching the stages.
export interface WriterCall {
  label: string
  ms: number
  ok: boolean
  model?: string // the model id the backend reported
  costUsd?: number
  attempts: number
  error?: string
}

export interface Writer {
  name: string
  calls: WriterCall[]
  /** Returns the JSON object the model produced, valid against jsonSchema. Throws after its retries. */
  complete(system: string, prompt: string, jsonSchema: object, label?: string): Promise<object>
}
