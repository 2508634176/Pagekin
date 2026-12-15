export type SameNameChoice = 'replace' | 'keep' | 'cancel'

export interface PlanningImportConflict {
  materialIndex: number
  fileName: string
  documents: Array<{ id: string; importedAt: string; edited: boolean }>
}
