import { BOARD_HISTORY_MIGRATION, rebuildBoardCards } from './035-board-cards.js'

/** Upgrade v34 and earlier in a single rebuild. v35 already has nullable history and work cards. */
export function manualAcceptanceMigration(hasBoardMode: boolean): string {
  return rebuildBoardCards(hasBoardMode, true) + (hasBoardMode ? '' : BOARD_HISTORY_MIGRATION)
}
