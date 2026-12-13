import type { Failure } from './failure'

export interface SetChapterTitleRequest {
  chapterNumber: number
  expectedTitle: string
  title: string
}

export type SetChapterTitleResult =
  | { success: true; status: 'updated' | 'changed' | 'batch' }
  | { success: false; failure?: Failure }
