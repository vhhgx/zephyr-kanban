import { DomainError } from '@zephyr-kanban/core'
import type { FastifyInstance } from 'fastify'

const STATUS_BY_CODE = {
  validation: 400,
  invalid_transition: 409,
  conflict: 409,
  forbidden: 403,
  not_found: 404,
  unauthorized: 401,
  unavailable: 503,
} as const

export function installErrorHandler(server: FastifyInstance): void {
  server.setErrorHandler((error, _request, reply) => {
    if (error instanceof DomainError) {
      return reply.status(STATUS_BY_CODE[error.code]).send({
        error: {
          code: ['card_running', 'cross_feature', 'has_branch', 'cycle_detected', 'acceptance_unassigned'].includes(error.message)
            ? error.message : error.code,
          message: error.message,
          ...(error.details === undefined ? {} : { details: error.details }),
        },
      })
    }
    server.log.error(error)
    return reply.status(500).send({
      error: { code: 'internal_error', message: 'The request could not be completed' },
    })
  })
}
