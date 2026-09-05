export type DomainErrorCode =
  | 'conflict'
  | 'invalid_transition'
  | 'not_found'
  | 'validation'

export class DomainError extends Error {
  override readonly name = 'DomainError'

  constructor(
    readonly code: DomainErrorCode,
    message: string,
    readonly details?: Readonly<Record<string, unknown>>,
  ) {
    super(message)
  }
}

export function invariant(
  condition: unknown,
  code: DomainErrorCode,
  message: string,
  details?: Readonly<Record<string, unknown>>,
): asserts condition {
  if (!condition) throw new DomainError(code, message, details)
}
