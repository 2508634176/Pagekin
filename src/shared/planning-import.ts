export type SameNameChoice = 'replace' | 'keep' | 'cancel'

export interface PlanningReplacement {
  id: string
  contentHash: string | null
}

export interface PlanningImportConflict {
  materialIndex: number
  fileName: string
  documents: Array<PlanningReplacement & { importedAt: string; edited: boolean }>
}
