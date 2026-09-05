export * from './application/card-service.js'
export * from './application/project-service.js'
export * from './contracts/board.js'
export * from './domain/card.js'
export * from './domain/column.js'
export * from './domain/errors.js'
export * from './domain/project.js'
export * from './domain/state-machine.js'
export * from './storage/database.js'
export * from './storage/repositories.js'

import { CardService } from './application/card-service.js'
import { ProjectService, type ServiceDependencies } from './application/project-service.js'
import { openDatabase, type KanbanDatabase } from './storage/database.js'
import { SqliteKanbanRepository } from './storage/repositories.js'

export interface KanbanCore {
  readonly database: KanbanDatabase
  readonly repository: SqliteKanbanRepository
  readonly projects: ProjectService
  readonly cards: CardService
  readonly close: () => void
}

export function createKanbanCore(filename: string, dependencies: ServiceDependencies = {}): KanbanCore {
  const database = openDatabase(filename)
  const repository = new SqliteKanbanRepository(database)
  return {
    database,
    repository,
    projects: new ProjectService(repository, dependencies),
    cards: new CardService(repository, dependencies),
    close: () => database.close(),
  }
}
