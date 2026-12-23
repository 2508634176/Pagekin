import { localize, messages, translate, type MessageKey } from './core'
import type { ErrorDisplayLocale, InterfaceLocale, Locale } from './types'
import type { DamagedReviewCycle } from '../shared/damaged-review-cycle'
import {
  AuthorError, AuthorNote, authorOwned, catalogKeyNote, codeOf, failureCode, failureOf, note, PROMPT_FILE_NAME,
  type Failure, type FailureCode, type NoteParams, type WireFailure, type WireNote, type WireNoteKey,
} from '../shared/failure'
import { FILE_HELPER_FAILURE_KEYS } from '../shared/file-helper'

const ARCHIVE_FAILURE_KEYS = {
  export: {
    PORTABLE_ARCHIVE_SOURCE_UNSAFE: 'error.portableAssetUnsafe',
    PORTABLE_PATH_UNSAFE: 'error.portablePathUnsafe',
    PORTABLE_KNOWLEDGE_INVALID: 'error.portableKnowledgeInvalid',
    PORTABLE_TARGET_INSIDE_SOURCE: 'error.portableTargetInsideSource',
    PORTABLE_ASSET_MISSING: 'error.portableAssetMissing',
    PORTABLE_ARCHIVE_PUBLISH_UNSUPPORTED: 'error.portablePublishUnsupported',
    PORTABLE_ARCHIVE_TARGET_UNWRITABLE: 'error.portableTargetUnwritable',
    PORTABLE_EXPORT_SOURCE_UNREADABLE: 'error.portableSourceUnreadable',
    PORTABLE_EXPORT_FAILED: 'error.portableExportFailed',
  },
  restore: {
    PORTABLE_ARCHIVE_SOURCE_CHANGED: 'error.restoreArchiveChanged',
    PORTABLE_ARCHIVE_SOURCE_UNSAFE: 'error.restoreArchiveChanged',
    PORTABLE_ARCHIVE_INVALID: 'error.restoreArchiveInvalid',
    PORTABLE_RESTORE_INVALID: 'error.restoreArchiveInvalid',
    PORTABLE_SCHEMA_UNSUPPORTED: 'error.restoreArchiveNewer',
    PORTABLE_ARCHIVE_TARGET_UNWRITABLE: 'error.restoreTargetUnwritable',
    PORTABLE_RESTORE_UNSAFE_TARGET: 'error.restoreTargetUnsafe',
    PORTABLE_GRANT_INVALID: 'error.restoreSelectionInvalid',
    PORTABLE_RESTORE_ARCHIVE_MISSING: 'error.restoreArchiveMissing',
    PORTABLE_RESTORE_ARCHIVE_UNREADABLE: 'error.restoreArchiveUnreadable',
    PORTABLE_RESTORE_FAILED: 'error.restoreFailed',
  },
} as const satisfies Record<'export' | 'restore', Record<string, MessageKey>>

const UNEXPLAINED_FAILURE_KEYS = {
  PROJECT_OPERATION_FAILED: 'error.unregisteredCode',
  PORTABLE_ARCHIVE_LIMIT_EXCEEDED: 'error.unregisteredCode',
  PORTABLE_ARCHIVE_TARGET_EXISTS: 'error.unregisteredCode',
  PORTABLE_RESTORE_CANCELLED: 'error.unregisteredCode',
  PORTABLE_RESTORE_TARGET_EXISTS: 'error.unregisteredCode',
  CLOUD_BACKUP_INPUT_INVALID: 'error.unregisteredCode',
  CLOUD_BACKUP_DISCLOSURE_CONFIRMATION_REQUIRED: 'error.unregisteredCode',
  CLOUD_BACKUP_BINDING_READ_ONLY: 'error.unregisteredCode',
  CLOUD_BACKUP_OPERATION_CONFLICT: 'error.unregisteredCode',
  GENERATION_PLOT_OUTLINE_PREFIX_INVALID: 'error.unregisteredCode',
  GENERATION_FINALIZATION_PREDECESSOR_REQUIRED: 'error.unregisteredCode',
  GENERATION_FINALIZATION_IDENTITY_CHANGED: 'error.unregisteredCode',
  GENERATION_FINALIZATION_ARTIFACT_INVALID: 'error.unregisteredCode',
  GENERATION_GRAPH_BLUEPRINT_REQUIRED: 'error.unregisteredCode',
  NO_EVENT_SOURCES: 'error.unregisteredCode',
  SOURCE_LIMIT_EXCEEDED: 'error.unregisteredCode',
  SOURCE_INPUT_TOO_LARGE: 'error.unregisteredCode',
  IMPORT_RUN_FAILED: 'error.unregisteredCode',
} as const

const ERROR_KEYS = {
  ...ARCHIVE_FAILURE_KEYS.restore,
  ...ARCHIVE_FAILURE_KEYS.export,
  ...UNEXPLAINED_FAILURE_KEYS,
  ...FILE_HELPER_FAILURE_KEYS,
  PROJECT_DELETE_BINDING_NOT_CLEARED: 'error.projectDeleteBindingNotCleared',
  PROJECT_DELETE_RECENT_LIST_FAILED: 'error.projectDeleteRecentListFailed',
  PROJECT_DELETE_BINDING_AND_RECENT_LIST_FAILED: 'error.projectDeleteBindingAndRecentListFailed',
  IPC_HANDLER_FAILED: 'error.ipcHandlerFailed',
  KNOWLEDGE_BASE_NATIVE_UNAVAILABLE: 'error.knowledgeBaseNativeUnavailable',
  LEGACY_VECTOR_MIGRATION_BLOCKED: 'error.legacyVectorMigrationBlocked',
  PROJECT_NOT_OPEN: 'error.projectNotOpen',
  EMBEDDING_MODEL_NOT_CONFIGURED: 'error.embeddingModelNotConfigured',
  PROJECT_STORAGE_PATH_UNSUPPORTED: 'error.projectStoragePathUnsupported',
  PROJECT_ROOT_REQUIRED: 'error.projectRootRequired',
  PROJECT_LEGACY_IMPORT_REQUIRED: 'error.projectLegacyImportRequired',
  PROJECT_SESSION_REQUIRED: 'error.projectSessionRequired',
  PROJECT_CONTEXT_REQUIRED: 'error.projectSessionRequired',
  PROJECT_SESSION_STALE: 'error.projectSessionStale',
  PROJECT_SESSION_ROOT_MISMATCH: 'error.projectSessionStale',
  PROJECT_SESSION_DATABASE_MISMATCH: 'error.projectSessionStale',
  PROJECT_SESSION_IDENTITY_MISMATCH: 'error.projectSessionStale',
  PROJECT_CONTEXT_CHANGED: 'error.projectSessionStale',
  PROJECT_FILE_OUTSIDE_PROJECT: 'error.projectFileOutsideProject',
  PROJECT_DIRECTORY_EXISTS: 'error.projectDirectoryExists',
  PROJECT_DIRECTORY_MISSING: 'error.projectDirectoryMissing',
  PROJECT_DIRECTORY_NOT_FOLDER: 'error.projectDirectoryMissing',
  PROJECT_DIRECTORY_DRIVE_ROOT: 'error.projectDirectoryReserved',
  PROJECT_DIRECTORY_HOME: 'error.projectDirectoryReserved',
  PROJECT_DIRECTORY_UNSAFE: 'error.projectDirectoryUnsafe',
  PROJECT_DIRECTORY_MANIFEST_UNREADABLE: 'error.projectManifestInvalid',
  PROJECT_DIRECTORY_MANIFEST_INVALID: 'error.projectManifestInvalid',
  PROJECT_MANIFEST_INVALID: 'error.projectManifestInvalid',
  PROJECT_OPEN_GRANT_REQUIRED: 'error.projectOpenGrantRequired',
  PROJECT_OPEN_RECENT_IDENTITY_CHANGED: 'error.projectRecentIdentityChanged',
  PROJECT_MIGRATION_NOT_QUALIFIED: 'error.projectMigrationNotQualified',
  PROJECT_MIGRATION_DUAL_ROOT: 'error.projectMigrationNotQualified',
  PROJECT_MIGRATION_RECOVERY_REQUIRED: 'error.projectMigrationNotQualified',
  UNRECOGNIZED_SCHEMA: 'error.projectSchemaUnrecognized',
  CORRUPT_SCHEMA: 'error.projectSchemaCorrupt',
  NEWER_SCHEMA_READ_ONLY: 'error.projectSchemaNewer',
  SOURCE_CHANGED_SINCE_PROBE: 'error.projectChangedDuringOpen',
  PROJECT_OPEN_FILES_BUSY: 'error.projectOpenFilesBusy',
  PROJECT_OPEN_IO_FAILED: 'error.projectOpenIoFailed',
  PROJECT_OPEN_DAMAGED: 'error.projectOpenDamaged',
  PROJECT_OPEN_FILES_LOCKED: 'error.projectOpenFilesLocked',
  PROJECT_OPEN_ACCESS_DENIED: 'error.projectOpenAccessDenied',
  PROJECT_OPEN_EMPTY: 'error.projectOpenEmpty',
  PROJECT_CREATE_ACCESS_DENIED: 'error.projectCreateAccessDenied',
  PROJECT_CREATE_FAILED: 'error.projectCreateFailed',
  LEGACY_IMPORT_UNSUPPORTED_SOURCE: 'error.legacyImportUnsupportedSource',
  LEGACY_IMPORT_NOT_LEGACY_PROJECT: 'error.legacyImportNotLegacyProject',
  LEGACY_IMPORT_PATH_INVALID: 'error.legacyImportChooseAgain',
  LEGACY_IMPORT_TARGET_EXISTS: 'error.legacyImportTargetExists',
  LEGACY_IMPORT_PATH_OVERLAP: 'error.legacyImportPathOverlap',
  LEGACY_IMPORT_UNMAPPED_ASSET: 'error.legacyImportIncompleteSource',
  LEGACY_IMPORT_INVALID_MANIFEST: 'error.legacyImportIncompleteSource',
  LEGACY_IMPORT_UNSAFE_PATH: 'error.legacyImportLinkedSource',
  LEGACY_IMPORT_TARGET_UNSAFE_PATH: 'error.legacyImportLinkedTarget',
  LEGACY_IMPORT_SOURCE_CHANGED: 'error.legacyImportSourceBusy',
  LEGACY_IMPORT_COPY_CHANGED: 'error.legacyImportSourceBusy',
  LEGACY_IMPORT_KNOWLEDGE_ORIGINAL_UNAVAILABLE: 'error.legacyImportKnowledgeOriginal',
  LEGACY_IMPORT_KNOWLEDGE_ORIGINAL_INVALID: 'error.legacyImportKnowledgeOriginal',
  LEGACY_IMPORT_IO_FAILED: 'error.legacyImportIoFailed',
  LEGACY_IMPORT_SQLITE_CONTENT_CHANGED: 'error.legacyImportFailed',
  LEGACY_IMPORT_SQLITE_VERIFICATION_FAILED: 'error.legacyImportFailed',
  LEGACY_IMPORT_AVATAR_UNRESOLVED: 'error.legacyImportFailed',
  LEGACY_IMPORT_AVATAR_INVALID: 'error.legacyImportFailed',
  LEGACY_IMPORT_VECTOR_INVALID: 'error.legacyImportFailed',
  LEGACY_IMPORT_IDENTITY_INVALID: 'error.legacyImportFailed',
  LEGACY_IMPORT_HISTORY_INVALID: 'error.legacyImportFailed',
  LEGACY_IMPORT_HISTORY_FREEZE_INVALID: 'error.legacyImportFailed',
  LEGACY_IMPORT_HISTORY_AUTHORITY_INVALID: 'error.legacyImportFailed',
  LEGACY_IMPORT_ROSTER_UNAVAILABLE: 'error.legacyImportFailed',
  PROJECT_DELETE_FAILED: 'error.projectDeleteFailed',
  PROJECT_DELETE_FILES_BUSY: 'error.projectDeleteBusy',
  PROJECT_DELETE_ACCESS_DENIED: 'error.projectDeleteAccessDenied',
  PROJECT_RECENT_LIST_UPDATE_FAILED: 'error.projectRecentListUpdateFailed',
  PROJECT_ARCHIVE_TARGET_EXISTS: 'error.projectArchiveTargetExists',
  PORTABLE_UNSAFE_PROJECTION: 'error.portableUnsafeProjection',
  PORTABLE_EXPORT_SOURCE_CHANGED: 'error.portableSourceChanged',
  CLOUD_BACKUP_SOURCE_CHANGED: 'error.cloudBackupSourceChanged',
  PORTABLE_EXPORT_AVATAR_DAMAGED: 'error.portableAvatarDamaged',
  PORTABLE_EXPORT_INTERRUPTED: 'error.portableExportInterrupted',
  CLOUD_BACKUP_AVATAR_DAMAGED: 'error.cloudBackupAvatarDamaged',
  PORTABLE_CONTEXT_INVALID: 'error.portableContextInvalid',
  PORTABLE_ASSET_UNSAFE: 'error.portableAssetUnsafe',
  PORTABLE_EXPORT_UNRESOLVED_AVATAR_DAMAGED: 'error.portableUnresolvedAvatarDamaged',
  CLOUD_BACKUP_ARCHIVE_FAILED: 'error.cloudBackupArchiveFailed',
  CLOUD_BACKUP_AUTH_FAILED: 'error.cloudBackupAuthFailed',
  CLOUD_BACKUP_NETWORK_FAILED: 'error.cloudBackupNetworkFailed',
  CLOUD_BACKUP_PROXY_UNREACHABLE: 'error.cloudBackupProxyUnreachable',
  CLOUD_BACKUP_PROXY_LOGIN_REQUIRED: 'error.proxyLoginRequired',
  CLOUD_BACKUP_REMOTE_INVALID: 'error.cloudBackupRemoteInvalid',
  CLOUD_BACKUP_CREDENTIAL_UNAVAILABLE: 'error.cloudBackupCredentialUnavailable',
  CLOUD_BACKUP_CANCELLED: 'error.cloudBackupCancelled',
  CLOUD_BACKUP_RESTORE_FAILED: 'error.cloudBackupRestoreFailed',
  CLOUD_BACKUP_FAILED: 'error.cloudBackupFailed',
  CLOUD_BACKUP_ENDPOINT_INVALID: 'error.cloudBackupEndpointInvalid',
  CLOUD_BACKUP_CREDENTIAL_INVALID: 'error.cloudBackupCredentialInvalid',
  CLOUD_BACKUP_BOOK_ID_INVALID: 'error.cloudBackupBookIdInvalid',
  CLOUD_BACKUP_GENERATION_DAMAGED: 'error.cloudBackupGenerationDamaged',
  CLOUD_BACKUP_RESTORE_ARCHIVE_NEWER: 'error.cloudBackupRestoreArchiveNewer',
  CLOUD_BACKUP_RESTORE_TARGET_UNWRITABLE: 'error.cloudBackupRestoreTargetUnwritable',
  CLOUD_BACKUP_LOCAL_STATE_NOT_SAVED: 'error.cloudBackupLocalStateNotSaved',
  CLOUD_BACKUP_BINDING_CONFLICT: 'error.cloudBackupBindingConflict',
  CLOUD_BACKUP_NOT_CONFIGURED: 'error.cloudBackupNotConfigured',
  EXTERNAL_FILE_GRANT_NOT_FOUND: 'error.externalFileGrantExpired',
  EXTERNAL_FILE_GRANT_EXPIRED: 'error.externalFileGrantExpired',
  EXTERNAL_FILE_GRANT_EXHAUSTED: 'error.externalFileGrantExpired',
  EXTERNAL_FILE_GRANT_TARGET_CHANGED: 'error.externalFileGrantExpired',
  PROJECT_FILE_NOT_FOUND: 'error.projectFileMissing',
  PROJECT_FILE_READ_FAILED: 'error.projectFileReadFailed',
  PROJECT_DATA_READ_FAILED: 'error.projectDataReadFailed',
  PROJECT_FILE_WRITE_FAILED: 'error.projectFileWriteFailed',
  PROJECT_DIRECTORY_CREATE_FAILED: 'error.projectDirectoryCreateFailed',
  PROJECT_DATA_WRITE_FAILED: 'error.projectDataWriteFailed',
  EXTERNAL_FILE_GRANT_OPERATION_DENIED: 'error.externalGrantWrongWindow',
  EXTERNAL_FILE_GRANT_PATH_INVALID: 'error.externalGrantPathInvalid',
  EXTERNAL_FILE_SERVICE_UNAVAILABLE: 'error.externalFileServiceUnavailable',
  EXTERNAL_FILE_GRANT_FAILED: 'error.externalGrantFailed',
  EXTERNAL_FILE_READ_FAILED: 'error.externalFileUnreadable',
  IMPORT_SOURCE_SELECTION_FAILED: 'error.externalFileUnreadable',
  SECURE_FS_TARGET_IN_USE: 'error.fileTargetInUse',
  GENERATION_REQUEST_FAILED: 'error.generationRequestFailed',
  GENERATION_PROJECT_SESSION_STALE: 'error.generationProjectSessionStale',
  GENERATION_PROJECT_SESSION_REQUIRED: 'error.generationProjectSessionRequired',
  GENERATION_DRAFT_NOT_CURRENT: 'error.generationDraftNotCurrent',
  GENERATION_REVIEW_LINEAGE_UNPROVEN: 'error.generationReviewLineageUnproven',
  GENERATION_REVIEW_RESTORED_HISTORY: 'error.generationReviewRestoredHistory',
  GENERATION_REVIEW_FOLLOW_UP_UNCHANGED: 'error.generationReviewFollowUpUnchanged',
  GENERATION_REVIEW_FOLLOW_UP_UNAVAILABLE: 'error.generationReviewFollowUpUnavailable',
  GENERATION_REVIEW_SOURCE_DELETED: 'error.generationReviewSourceDeleted',
  GENERATION_DRAFT_DEPENDENCY_STALE: 'error.generationDraftDependencyStale',
  GENERATION_DRAFT_DEPENDENCY_INVALID: 'error.generationDraftDependencyInvalid',
  GENERATION_SOURCE_CHANGED: 'error.generationSourceChanged',
  GENERATION_SOURCE_CHANGED_DURING_SNAPSHOT: 'error.generationSourceChanged',
  GENERATION_ASSET_CHANGED_DURING_SNAPSHOT: 'error.generationSourceChanged',
  GENERATION_SOURCE_MISSING: 'error.generationSourceChanged',
  GENERATION_CHAPTER_MISSING: 'error.generationSourceChanged',
  GENERATION_AUTHOR_DRAFT_CHANGED: 'error.generationSourceChanged',
  GENERATION_AGENT_SOURCE_CHANGED: 'error.generationAgentSourceChanged',
  GENERATION_RECOVERY_UNAUTHORIZED: 'error.generationRecoveryUnauthorized',
  GENERATION_AGENT_TOOL_STALE: 'error.generationSourceChanged',
  GENERATION_DRAFT_SOURCE_CHANGED: 'error.generationSourceChanged',
  GENERATION_DRAFT_PREPARATION_CHANGED: 'error.generationSourceChanged',
  GENERATION_KNOWLEDGE_SOURCE_STALE: 'error.generationKnowledgeChanged',
  GENERATION_DRAFT_AUTHOR_CONFIG_CHANGED: 'error.generationSourceChanged',
  GENERATION_DRAFT_RECOVERY_SOURCE_CHANGED: 'error.generationSourceChanged',
  GENERATION_DRAFT_RECOVERY_SOURCE_SELECTION_CHANGED: 'error.generationSourceChanged',
  GENERATION_DRAFT_RECOVERY_AUTHOR_INPUT_CHANGED: 'error.generationSourceChanged',
  GENERATION_REVIEW_CONTEXT_CHANGED: 'error.generationSourceChanged',
  GENERATION_REVIEW_HISTORY_CHANGED: 'error.generationReviewHistoryChanged',
  GENERATION_REVIEW_CONFIRMATION_CHANGED: 'error.generationSourceChanged',
  GENERATION_REVIEW_RECHECK_NOT_REQUIRED: 'error.generationSourceChanged',
  GENERATION_CHARACTER_CONTEXT_CHANGED: 'error.generationSourceChanged',
  GENERATION_FINALIZATION_SOURCE_CHANGED: 'error.generationSourceChanged',
  GENERATION_FINALIZATION_NOTES_CHANGED: 'error.generationSourceChanged',
  GENERATION_BATCH_SAVED_DRAFT_CHANGED: 'error.generationSourceChanged',
  GENERATION_BATCH_PREDECESSOR_CHANGED: 'error.generationSourceChanged',
  GENERATION_BATCH_DRAFT_REPLACED: 'error.generationSourceChanged',
  GENERATION_BATCH_AUTHOR_INPUT_CHANGED: 'error.generationSourceChanged',
  GENERATION_DIRECTORY_AUTHOR_INPUT_CHANGED: 'error.generationSourceChanged',
  GENERATION_DIRECTORY_CONTINUATION_RANGE_CHANGED: 'error.generationSourceChanged',
  GENERATION_PLANNING_CONTINUATION_RANGE_CHANGED: 'error.generationSourceChanged',
  GENERATION_PLANNING_TARGET_CHANGED: 'error.generationSourceChanged',
  GENERATION_PLANNING_INTENT_CHANGED: 'error.generationSourceChanged',
  GENERATION_PLOT_OUTLINE_GUIDANCE_CHANGED: 'error.generationSourceChanged',
  GENERATION_GRAPH_TARGET_CHANGED: 'error.generationSourceChanged',
  GENERATION_GRAPH_CONTINUITY_TIMELINE_REQUIRED: 'error.blueprintCheckNoTimeline',
  GENERATION_GRAPH_CONTINUITY_TIMELINE_NOT_IN_FORCE: 'error.blueprintCheckTimelineNotInForce',
  GENERATION_GRAPH_STATE_CHECK_NOTHING_NEW: 'error.stateCheckNothingNew',
  GENERATION_GRAPH_POSTPROCESS_PENDING: 'error.laterBlueprintCheckPostprocessPending',
  GENERATION_GRAPH_FINALIZATION_REQUIRED: 'error.laterBlueprintCheckFinalizationChanged',
  GENERATION_IMPORT_CHECKPOINT_CHANGED: 'error.generationSourceChanged',
  GENERATION_REVIEW_SOURCE_CHANGED: 'error.sourceDraftChanged',
  GENERATION_SAVED_WITH_NEWER_AUTHOR_DRAFT: 'error.generationSavedWithNewerAuthorDraft',
  GENERATION_CONFIG_COMMIT_FAILED: 'error.generationConfigSavedAfterSwitch',
  GENERATION_PLOT_OUTLINE_AUTHOR_SAVED: 'error.generationPlotOutlineAuthorSaved',
  GENERATION_PROJECT_CLOSED: 'error.generationProjectSessionStale',
  GENERATION_OWNER_CLOSED: 'error.generationProjectSessionStale',
  GENERATION_DATABASE_CHANGED: 'error.generationProjectSessionStale',
  GENERATION_EPOCH_STALE: 'error.generationProjectSessionStale',
  GENERATION_DATABASE_NOT_READY: 'error.projectNotOpen',
  GENERATION_CANCELLED: 'error.generationCancelled',
  GENERATION_ACTION_CANCELLED: 'error.generationCancelled',
  GENERATION_WORKFLOW_CANCELLED: 'error.generationCancelled',
  GENERATION_AGENT_CANCELLED: 'error.generationCancelled',
  GENERATION_PROVIDER_FAILED: 'error.generationProviderFailed',
  GENERATION_STREAM_INVALID: 'error.generationProviderFailed',
  PROVIDER_REQUEST_FAILED: 'error.generationProviderFailed',
  NETWORK_ERROR: 'error.generationNetworkFailed',
  GENERATION_CONTEXT_LENGTH_EXCEEDED: 'error.generationContextLengthExceeded',
  GENERATION_PROVIDER_AUTH_FAILED: 'error.generationProviderAuthFailed',
  GENERATION_FAILED: 'error.generationRequestFailed',
  GENERATION_AGENT_ACTION_LIMIT: 'error.generationRequestFailed',
  GENERATION_REVIEW_REPLACEMENT_LIMIT: 'error.generationRequestFailed',
  GENERATION_DRAFT_SHORT_OUTLINE_FAILED: 'error.generationDraftIncomplete',
  GENERATION_STORAGE_FAILED: 'error.generationStorageFailed',
  GENERATION_LEDGER_UNREADABLE: 'error.generationLedgerUnreadable',
  GENERATION_MODEL_MISSING: 'error.generationModelUnavailable',
  GENERATION_MODEL_REQUIRED: 'error.generationModelMissing',
  GENERATION_AGENT_MODEL_REQUIRED: 'error.generationModelMissing',
  GENERATION_DISPATCH_BLOCKED: 'error.generationStopped',
  GENERATION_FINALIZATION_RECOVERY_UNAVAILABLE: 'error.generationFinalizationRecoveryUnavailable',
  GENERATION_AGENT_ACTION_BLOCKED: 'error.generationStopped',
  GENERATION_DIRECTORY_CONTINUATION_BLOCKED: 'error.generationStopped',
  GENERATION_RESUME_REFUSED: 'error.generationStopped',
  GENERATION_IMPORT_EXECUTION_STALE: 'error.generationStopped',
  GENERATION_REVIEW_REQUESTS_EXHAUSTED: 'error.reviewRequestsExhausted',
  GENERATION_REVIEW_REVISION_IN_FLIGHT: 'error.reviewRevisionInFlight',
  GENERATION_PARENT_INVALID: 'error.generationParentInvalid',
  GENERATION_IMPORT_PREVIOUS_ATTEMPT_INCOMPLETE: 'error.importPreviousAttemptIncomplete',
  GENERATION_IMPORT_EFFECT_SOURCE_CHANGED: 'error.importEffectSourceChanged',
  GENERATION_IMPORT_EFFECT_STALE: 'error.importEffectStale',
  GENERATION_IMPORT_EFFECT_MODEL_CHANGED: 'error.importEffectModelChanged',
  GENERATION_WORKFLOW_SESSION_BUSY: 'error.generationBusy',
  GENERATION_PLOT_OUTLINE_AUTHOR_IN_FLIGHT: 'error.generationBusy',
  GENERATION_PLANNING_RECOVERY_IN_FLIGHT: 'error.generationBusy',
  GENERATION_KNOWLEDGE_BUSY: 'error.generationKnowledgeBusy',
  GENERATION_AUTHOR_INPUT_TOO_LARGE: 'error.generationInputTooLarge',
  GENERATION_REVIEW_CONTEXT_TOO_LARGE: 'error.reviewContextOverLimit',
  GENERATION_MATERIAL_DECISION_INVALID: 'error.generationMaterialUnverified',
  GENERATION_IMPORT_CONTEXT_LIMIT: 'error.generationInputTooLarge',
  GENERATION_DRAFT_REQUIRED_PREDECESSOR_NOT_ADMITTED: 'error.generationInputTooLarge',
  GENERATION_COMPOSITION_NO_PROGRESS: 'error.generationNoProgress',
  GENERATION_REVIEW_REVISION_EMPTY: 'error.generationRevisionUnchanged',
  GENERATION_REVIEW_REVISION_NOOP: 'error.generationRevisionUnchanged',
  GENERATION_SKILL_MISSING: 'error.generationSkillUnavailable',
  GENERATION_PROMPT_INVALID: 'error.generationPromptInvalid',
  GENERATION_SKILL_INCOMPATIBLE: 'error.generationSkillUnavailable',
  GENERATION_SKILL_BUNDLE_DAMAGED: 'error.generationSkillBundleDamaged',
  GENERATION_MODEL_CHANGED: 'error.generationModelChanged',
  GENERATION_IMPORT_MODEL_CHANGED: 'error.generationModelChanged',
  GENERATION_SOURCE_CHANGED_MODEL: 'error.generationModelChanged',
  GENERATION_FINALIZED_SOURCE_NOT_CURRENT: 'error.generationFinalizedSourceNotCurrent',
  GENERATION_DRAFT_INCOMPLETE: 'error.generationDraftIncomplete',
  SOURCE_DRAFT_CHANGED: 'error.sourceDraftChanged',
  LEGACY_ROSTER_GENERATION_CANCELLED: 'error.generationCancelled',
  CHARACTER_PROPOSAL_CANCELLED: 'error.generationCancelled',
  LEGACY_ROSTER_GENERATION_SOURCE_CONFLICT: 'error.generationSourceChanged',
  LEGACY_ROSTER_ADOPTION_SOURCE_CHANGED: 'error.generationSourceChanged',
  CHARACTER_PROPOSAL_SOURCE_CHANGED: 'error.generationSourceChanged',
  CHARACTER_PROPOSAL_CHOICES_STALE: 'error.generationSourceChanged',
  FINALIZED_CHARACTER_SOURCE_CHANGED: 'error.generationSourceChanged',
  FINALIZED_CHARACTER_STATE_SOURCE_CHANGED: 'error.generationSourceChanged',
  FINALIZED_CHARACTER_CONTEXT_CHANGED: 'error.generationSourceChanged',
  FINALIZED_CHARACTER_ID_RETIRED: 'error.generationSourceChanged',
  LEGACY_ROSTER_GENERATION_ALREADY_OPEN: 'error.generationBusy',
  LEGACY_ROSTER_GENERATION_DETACHED: 'error.generationStopped',
  ROOT_BUDGET_EXHAUSTED: 'error.generationStopped',
  ATTEMPT_BUDGET_EXHAUSTED: 'error.generationStopped',
  DEADLINE_EXHAUSTED: 'error.generationStopped',
  USAGE_EXCEEDED_RESERVATION: 'error.generationStopped',
  TASK_BUDGET_CAPACITY_CONFLICT: 'error.generationInputTooLarge',
  TASK_BUDGET_SPLIT_REQUIRED: 'error.generationInputTooLarge',
  TASK_BUDGET_SCOPE_SPLIT_REQUIRED: 'error.generationInputTooLarge',
  MODEL_NOT_FOUND: 'error.generationModelUnavailable',
  NO_DEFAULT_MODEL: 'error.generationModelMissing',
  CHARACTER_IDENTITY_MANIFEST_INVALID: 'error.characterIdentityManifestInvalid',
  CHARACTER_PROPOSAL_ALREADY_APPROVED: 'error.characterProposalAlreadyDecided',
  CHARACTER_PROPOSAL_NOT_PENDING_FINALIZED: 'error.characterProposalAlreadyDecided',
  CHARACTER_APPROVAL_NONCE_CONFLICT: 'error.characterProposalAlreadyDecided',
  CHARACTER_ID_REVISION_CONFLICT: 'error.characterRosterChanged',
  CHARACTER_ID_UNKNOWN: 'error.characterRosterChanged',
  CHARACTER_AUTHOR_ROSTER_NOT_READY: 'error.characterRosterNotReady',
  FINALIZED_CHARACTER_STATE_CANDIDATE_NOT_FOUND: 'error.characterSuggestionGone',
  FINALIZED_CHARACTER_STATE_FIELD_CONFLICT: 'error.characterStateChanged',
  FINALIZED_CHARACTER_SOURCE_CONFLICT: 'error.characterStateSourceConflict',
  FINALIZED_CHARACTER_FIELD_CONFLICT: 'error.characterStateFieldConflict',
  FINALIZED_CHARACTER_UPDATES_INVALID: 'error.characterStateResultInvalid',
  FINALIZED_CHARACTER_UPDATE_INVALID: 'error.characterStateResultInvalid',
  FINALIZED_CHARACTER_EVIDENCE_MISSING: 'error.characterStateResultInvalid',
  FINALIZED_CHARACTER_EVIDENCE_NOT_UNIQUE: 'error.characterStateResultInvalid',
  FINALIZED_CHARACTER_EVIDENCE_INVALID: 'error.characterStateResultInvalid',
  FINALIZED_CHARACTER_FIELD_INVALID: 'error.characterStateResultInvalid',
  FINALIZED_CHARACTER_IDENTITY_REQUIRED: 'error.finalizedCharacterIdentityMismatch',
  FINALIZED_CHARACTER_DUPLICATE_ID: 'error.characterStateResultInvalid',
  FINALIZED_CHARACTER_STATE_OPERATION_CONFLICT: 'error.characterStateChanged',
  CHARACTER_ROSTER_NAME_REQUIRED: 'error.characterRosterNameRequired',
  CHARACTER_ROSTER_NAME_DUPLICATE: 'error.characterRosterNameDuplicate',
  CHARACTER_ROSTER_RELATIONSHIP_TARGET_REQUIRED: 'error.characterRosterRelationshipInvalid',
  CHARACTER_ROSTER_RELATIONSHIP_DESCRIPTION_REQUIRED: 'error.characterRosterRelationshipInvalid',
  CHARACTER_ROSTER_RELATIONSHIP_SELF: 'error.characterRosterRelationshipInvalid',
  CHARACTER_ROSTER_RELATIONSHIP_DUPLICATE: 'error.characterRosterRelationshipInvalid',
  CHARACTER_ROSTER_RELATIONSHIP_TARGET_UNKNOWN: 'error.characterRosterRelationshipInvalid',
  CHARACTER_ROSTER_REVISION_STALE: 'error.characterRosterChanged',
  CHARACTER_ROSTER_RENAME_SOURCE_MISSING: 'error.characterRosterChanged',
  BLUEPRINT_CHARACTER_SYNC_FACTS_CHANGED: 'error.characterRosterChanged',
  CHARACTER_ROSTER_LEGACY_REPAIR_REQUIRED: 'error.characterRosterNeedsRepair',
  CHARACTER_ROSTER_EXISTING_PROTECTED: 'error.characterRosterNeedsRepair',
  BLUEPRINT_CHARACTER_SYNC_ROSTER_NOT_READY: 'error.characterRosterNeedsRepair',
  CHARACTER_ROSTER_FINALIZED_SOURCE_STALE: 'error.generationSourceChanged',
  CHARACTER_ROSTER_STATE_NEWER_CHAPTER: 'error.characterRosterNewerChapter',
  PROJECT_CORE_SYNOPSIS_CHANGED: 'error.generationSourceChanged',
  PROJECT_CORE_UPDATE_FAILED: 'error.projectCoreUpdateFailed',
  NARRATIVE_THREAD_EVIDENCE_NOT_IN_SOURCE: 'error.narrativeThreadEvidenceNotInSource',
  NARRATIVE_THREAD_PLAN_INVALID: 'error.narrativeThreadPlanInvalid',
  NARRATIVE_THREAD_RANGE_INVALID: 'error.narrativeThreadRangeInvalid',
  NARRATIVE_THREAD_PLAN_NOT_FOUND: 'error.narrativeThreadPlanNotFound',
  NARRATIVE_THREAD_EVENT_INVALID: 'error.narrativeThreadEventInvalid',
  NARRATIVE_THREAD_EVENT_SOURCE_NOT_FINALIZED: 'error.narrativeThreadEventSourceNotFinalized',
  PLOT_THREAD_WRITE_FAILED: 'error.plotThreadWriteFailed',
  DRAFT_NOT_FOUND: 'error.draftNotFound',
  DRAFT_NOT_WRITABLE: 'error.draftFinalizedReadOnly',
  DRAFT_FINALIZED_READ_ONLY: 'error.draftFinalizedReadOnly',
  SUPERSEDED_DRAFT_DELETE_FORBIDDEN: 'error.supersededDraftDeleteForbidden',
  FINALIZED_DRAFT_DELETE_REQUIRED: 'error.finalizedDraftDeleteRequired',
  FINALIZATION_SUPERSEDED: 'error.finalizationSuperseded',
  FINALIZATION_COMMIT_SUPERSEDED: 'error.finalizationSuperseded',
  CHAPTER_DELETE_OPERATION_NOT_FOUND: 'error.chapterDeleteOperationNotFound',
  CHAPTER_DELETE_LEGACY_CONFIRMATION_CONSUMED: 'error.chapterDeleteLegacyConfirmationConsumed',
  CHAPTER_DELETE_SOURCE_CHANGED: 'error.chapterDeleteSourceChanged',
  CHAPTER_DELETE_KNOWLEDGE_NOT_REMOVED: 'error.chapterDeleteKnowledgeNotRemoved',
  CHAPTER_DELETE_LEGACY_KNOWLEDGE_CHECK_REQUIRED: 'error.chapterDeleteLegacyKnowledgeCheckRequired',
  CHAPTER_DELETE_LEGACY_OPERATION_FROZEN: 'error.chapterDeleteLegacyOperationFrozen',
  CHAPTER_DELETE_CLEANUP_INCOMPLETE: 'error.chapterDeleteCleanupIncomplete',
  CHAPTER_RESTORE_CLEANUP_INCOMPLETE: 'error.chapterRestoreCleanupIncomplete',
  CHAPTER_RESTORE_BATCH_UNFINISHED: 'error.chapterRestoreBatchUnfinished',
  CHAPTER_RESTORE_MODE_CHANGED: 'error.chapterRestoreModeChanged',
  CHAPTER_RESTORE_NOT_FOUND: 'error.chapterRestoreNotFound',
  CHAPTER_RESTORE_REQUEST_MISMATCH: 'error.chapterRestoreRequestMismatch',
  CHAPTER_RESTORE_REQUEST_INVALID: 'error.chapterRestoreRequestInvalid',
  CHAPTER_TRASH_ENTRY_INVALID: 'error.chapterTrashEntryInvalid',
  CHAPTER_TRASH_RECEIPT_MISSING: 'error.chapterTrashReceiptMissing',
  CHAPTER_TRASH_REQUEST_INVALID: 'error.chapterTrashRequestInvalid',
  CHAPTER_FINALIZED_REOPEN_REQUIRED: 'error.chapterFinalizedReopenRequired',
  CHAPTER_REOPEN_ALREADY_OPEN: 'error.chapterReopenAlreadyOpen',
  CHAPTER_REOPEN_NOT_FINALIZED: 'error.chapterReopenNotFinalized',
  CHAPTER_REOPEN_VERSION_INVALID: 'error.chapterReopenVersionInvalid',
  CHAPTER_REOPEN_BATCH_UNFINISHED: 'error.chapterReopenBatchUnfinished',
  CHAPTER_REOPEN_BUSY: 'error.chapterReopenBusy',
  FINALIZATION_COMMIT_CONFLICT: 'error.finalizationCommitConflict',
  FINALIZATION_COMMIT_NOT_FOUND: 'error.finalizationCommitNotFound',
  MANUSCRIPT_TARGET_CONFLICT: 'error.manuscriptTargetConflict',
  MANUSCRIPT_TARGET_COLLISIONS: 'error.manuscriptTargetCollisions',
  REVISION_NOT_FOUND: 'error.revisionNotFound',
  REVISION_NOT_PENDING: 'error.revisionAlreadyHandled',
  REVISION_ALREADY_MERGED: 'error.revisionAlreadyMerged',
  REVISION_TARGET_NOT_EDITABLE: 'error.revisionTargetNotEditable',
  REVISION_TARGET_CHANGED: 'error.revisionTargetChanged',
  REVISION_SOURCE_MISSING: 'error.revisionSourceMissing',
  REVISION_SOURCE_MISMATCH: 'error.revisionSourceMismatch',
  RECOVERY_CANDIDATE_NOT_PENDING: 'error.recoveryCandidateAlreadyHandled',
  RECOVERY_CANDIDATE_SOURCE_CHANGED: 'error.recoveryCandidateSourceChanged',
  RECOVERY_CANDIDATE_TEXT_EMPTY: 'error.recoveryCandidateTextEmpty',
  RECOVERY_CANDIDATE_WRITE_FAILED: 'error.recoveryCandidateWriteFailed',
  CONSISTENCY_EXEMPTION_REASON_INVALID: 'error.consistencyExemptionReasonInvalid',
  POST_PROCESS_FINALIZATION_SOURCE_CHANGED: 'error.postProcessSourceChanged',
  POST_PROCESS_WRITE_FAILED: 'error.postProcessWriteFailed',
  REVIEW_WRITE_FAILED: 'error.reviewWriteFailed',
  REVISION_WRITE_FAILED: 'error.revisionWriteFailed',
  CONSISTENCY_EXEMPTION_WRITE_FAILED: 'error.consistencyExemptionWriteFailed',
  CHARACTER_ROSTER_WRITE_FAILED: 'error.characterRosterWriteFailed',
  DRAFT_WRITE_FAILED: 'error.draftWriteFailed',
  BLUEPRINT_WRITE_FAILED: 'error.blueprintWriteFailed',
  BLUEPRINT_CLEAR_IMPORT_RUNNING: 'error.blueprintClearImportRunning',
  PROJECT_CORE_WRITE_FAILED: 'error.projectCoreWriteFailed',
  PROJECT_CLEAR_FAILED: 'error.projectClearFailed',
  PROJECT_CLEAR_RESTORE_FAILED: 'error.projectClearRestoreFailed',
  EMBEDDING_REQUEST_FAILED: 'error.embeddingRequestFailed',
  EMBEDDING_NO_BALANCE: 'error.connectionTestNoBalance',
  EMBEDDING_KEY_REJECTED: 'error.connectionTestKeyRejected',
  EMBEDDING_NOT_ENABLED: 'error.connectionTestNotEnabled',
  EMBEDDING_FREE_MODEL_OPENCODE_ONLY: 'error.connectionTestFreeModelOpenCodeOnly',
  EMBEDDING_MODEL_NOT_FOUND: 'error.connectionTestModelNotFound',
  EMBEDDING_RATE_LIMITED: 'error.connectionTestRateLimited',
  EMBEDDING_OLLAMA_NATIVE_URL: 'error.embeddingOllamaNativeUrl',
  EMBEDDING_RESPONSE_INVALID: 'error.embeddingResponseInvalid',
  EMBEDDING_CONNECTION_FAILED: 'error.embeddingConnectionFailed',
  PROXY_UNREACHABLE: 'error.proxyUnreachable',
  PROXY_LOGIN_REQUIRED: 'error.proxyLoginRequired',
  CONNECTION_REFUSED: 'error.connectionRefused',
  CONNECTION_HOST_NOT_FOUND: 'error.connectionHostNotFound',
  CONNECTION_TIMED_OUT: 'error.connectionTimedOut',
  CONNECTION_INTERRUPTED: 'error.connectionInterrupted',
  CONNECTION_REDIRECTED: 'error.connectionRedirected',
  CONNECTION_CERTIFICATE_INVALID: 'error.connectionCertificate',
  EMBEDDING_SPACE_REGISTRY_INVALID: 'error.knowledgeIndexDamaged',
  EMBEDDING_SPACE_UNREGISTERED_DATA: 'error.knowledgeIndexDamaged',
  EMBEDDING_SPACE_BUSY: 'error.knowledgeIndexBusy',
  EMBEDDING_SPACE_CHANGED: 'error.knowledgeIndexChanged',
  EMBEDDING_SPACE_REINDEX_REQUIRED: 'error.knowledgeIndexReindexRequired',
  KNOWLEDGE_BASE_COPY_UNAVAILABLE: 'error.knowledgeCopyUnavailable',
  KNOWLEDGE_BASE_COPY_CHANGED: 'error.knowledgeCopyChanged',
  KNOWLEDGE_BASE_COPY_EMPTY: 'error.knowledgeCopyEmpty',
  KNOWLEDGE_BASE_TEXT_EMPTY: 'error.knowledgeTextEmpty',
  KNOWLEDGE_BASE_VOLUME_UNSUPPORTED: 'error.knowledgeVolumeUnsupported',
  KNOWLEDGE_BASE_DISK_FULL: 'error.knowledgeDiskFull',
  KNOWLEDGE_BASE_UNWRITABLE: 'error.knowledgeUnwritable',
  KNOWLEDGE_BASE_OPERATION_FAILED: 'error.knowledgeOperationFailed',
  KNOWLEDGE_BASE_CLEAR_FAILED: 'error.knowledgeClearFailed',
  KNOWLEDGE_BASE_REFERENCE_AUTHORITY_MISMATCH: 'error.knowledgeReferenceCheckFailed',
  KNOWLEDGE_BASE_REFERENCE_CLEANUP_FAILED: 'error.knowledgeReferenceCheckFailed',
  KNOWLEDGE_BASE_REFERENCE_FLIGHT_INVALID: 'error.knowledgeReferenceCheckFailed',
  KNOWLEDGE_BASE_REFERENCE_KEY_INVALID: 'error.knowledgeReferenceCheckFailed',
  KNOWLEDGE_BASE_REFERENCE_RECEIPT_CONFLICT: 'error.knowledgeReferenceCheckFailed',
  KNOWLEDGE_BASE_REFERENCE_VERIFY_FAILED: 'error.knowledgeReferenceCheckFailed',
  LLM_MODEL_CONFIG_CORRUPT: 'error.modelSettingsFileDamaged',
  LLM_GLOBAL_CONFIG_CORRUPT: 'error.configFileDamaged',
  LLM_DEFAULT_MODEL_ROLLBACK_FAILED: 'error.defaultModelRollbackFailed',
  LLM_STAGE_MODEL_UNAVAILABLE: 'error.stageModelUnavailable',
  LLM_STAGE_MODEL_REQUEST_INVALID: 'error.stageModelRequestInvalid',
  LLM_MODEL_IN_ACTIVE_GENERATION: 'error.modelInActiveGeneration',
  LLM_CONNECTION_TEST_FAILED: 'error.connectionFailed',
  WRITING_SKILL_REJECTED: 'error.writingSkillRejected',
  MODEL_ENDPOINT_INVALID: 'error.modelEndpointInvalid',
  NETWORK_PROXY_INVALID: 'error.networkProxyInvalid',
  CONFIG_FILE_DAMAGED: 'error.configFileDamaged',
  CONFIG_WRITE_FAILED: 'error.configWriteFailed',
  USAGE_STATS_NOT_ERASED: 'error.usageStatsNotErased',
  OFFICIAL_HOMEPAGE_OPEN_FAILED: 'error.officialHomepageOpenFailed',
  USER_SURVEY_OPEN_FAILED: 'error.userSurveyOpenFailed',
  MODEL_PROVIDER_RESOURCE_OPEN_FAILED: 'error.modelProviderResourceOpenFailed',
  CHARACTER_AVATAR_SENDER_INVALID: 'error.characterAvatarSenderInvalid',
  CHARACTER_AVATAR_ID_INVALID: 'error.characterAvatarIdInvalid',
  CHARACTER_AVATAR_PROJECT_NOT_OPEN: 'error.characterAvatarProjectNotOpen',
  CHARACTER_AVATAR_CHARACTER_NOT_FOUND: 'error.characterAvatarCharacterNotFound',
  CHARACTER_AVATAR_IMAGE_READ_FAILED: 'error.characterAvatarImageReadFailed',
  CHARACTER_AVATAR_IMAGE_FORMAT_INVALID: 'error.characterAvatarImageFormatInvalid',
  CHARACTER_AVATAR_IMAGE_TOO_LARGE: 'error.characterAvatarImageTooLarge',
  CHARACTER_AVATAR_SAVE_FAILED: 'error.characterAvatarSaveFailed',
  MODEL_OUTPUT_LIMIT_INVALID: 'error.modelOutputLimitInvalid',
  GENERATION_KIMI_TEMPERATURE_INVALID: 'error.kimiTemperatureInvalid',
  MCP_CONFIG_INVALID: 'error.mcpConfigInvalid',
  MCP_CONNECT_FAILED: 'error.mcpConnectFailed',
  MCP_REQUEST_TIMEOUT: 'error.mcpRequestTimeout',
  MCP_SERVER_NOT_CONNECTED: 'error.mcpServerNotConnected',
  IMPORT_RUN_EXECUTION_STALE: 'error.importRunExecutionStale',
  IMPORT_RUN_EXECUTOR_BUSY: 'error.importRunExecutorBusy',
  IMPORT_RUN_ANOTHER_RUNNING: 'error.importRunAnotherRunning',
  IMPORT_RUN_NOT_STARTABLE: 'error.importRunNotStartable',
  IMPORT_RUN_NOT_RESTARTABLE: 'error.importRunNotRestartable',
  IMPORT_RUN_AUTHOR_RESTART_FORBIDDEN: 'error.importRunAuthorRestartForbidden',
  IMPORT_RUN_CANCELLED: 'error.importRunCancelled',
  IMPORT_RUN_NOT_CANCELLABLE: 'error.importRunNotCancellable',
  IMPORT_RUN_PARSING_INCOMPLETE: 'error.importRunParsingIncomplete',
  IMPORT_RUN_REAUTHORIZE_UNAVAILABLE: 'error.importRunReauthorizeUnavailable',
  IMPORT_RUN_REAUTHORIZE_SOURCES_MISMATCH: 'error.importRunReauthorizeSourcesMismatch',
  IMPORT_RUN_REAUTHORIZE_CONTENT_CHANGED: 'error.importRunReauthorizeContentChanged',
  IMPORT_RUN_EFFECT_HISTORY_UNKNOWN: 'error.importRunEffectHistoryUnknown',
  IMPORT_INSPECTION_EXPIRED: 'error.importInspectionExpired',
  IMPORT_INSPECTION_LIMIT: 'error.importInspectionLimit',
  FINALIZED_IMPORT_PREVIEW_STALE: 'error.finalizedImportPreviewStale',
  FINALIZED_IMPORT_CHAPTER_ALREADY_FINALIZED: 'error.finalizedImportChapterAlreadyFinalized',
  IMPORT_RUN_CHECK_FAILED: 'error.importRunCheckFailedUncoded',
  IMPORT_RUN_SOURCE_OVERLAP: 'error.importRunSourceOverlap',
  IMPORT_RUN_AUTHOR_PREVIOUS_RUNNING: 'error.importRunAuthorPreviousRunning',
  IMPORT_RUN_AUTHOR_STATE_CHANGED: 'error.importRunAuthorStateChanged',
  AUTHOR_IMPORT_PREVIEW_STALE: 'error.authorImportPreviewStale',
  UPDATES_DISABLED: 'error.updatesDisabled',
  UPDATE_CONFIGURATION_MISSING: 'error.updateConfigurationMissing',
  CHECK_FAILED: 'error.updateOperationFailed',
  DOWNLOAD_NOT_READY: 'error.updateDownloadNotReady',
  DOWNLOAD_FAILED: 'error.updateDownloadFailed',
  INSTALL_NOT_READY: 'error.updateInstallNotReady',
  INSTALL_FAILED: 'error.updateInstallFailed',
  OPEN_RELEASE_FAILED: 'error.updateOpenReleaseFailed',
  REMINDER_NOT_AVAILABLE: 'error.updateReminderNotAvailable',
  REMINDER_SAVE_FAILED: 'error.updateReminderSaveFailed',
  INVALID_REMINDER_DELAY: 'error.updateReminderDelayInvalid',
} as const

type KnownErrorCode = keyof typeof ERROR_KEYS

function isKnownCode(code: unknown): code is KnownErrorCode {
  return typeof code === 'string' && Object.hasOwn(ERROR_KEYS, code)
}

const WRAPPED_CODE = /^(?:Error invoking remote method '[^']+': )?(?:[A-Za-z]*Error: )?([A-Z][A-Z0-9_]*)(?::(\S+))?$/u

const COUNTED_CODES: ReadonlySet<string> = new Set(['TASK_BUDGET_SCOPE_SPLIT_REQUIRED'])

function suffixAllowed(code: string, suffix: string, counted: boolean): boolean {
  if (code === 'GENERATION_PROMPT_INVALID') return PROMPT_FILE_NAME.test(suffix)
  return counted && COUNTED_CODES.has(code) && /^\d+$/u.test(suffix)
}

function wrappedCode(error: unknown, counted: boolean): { code: string; suffix?: string } | undefined {
  const message = typeof error === 'string' ? error : error instanceof Error ? error.message : undefined
  const match = message === undefined ? null : WRAPPED_CODE.exec(message.trim())
  if (!match || match[2] !== undefined && !suffixAllowed(match[1]!, match[2], counted)) return undefined
  return { code: match[1]!, suffix: match[2] }
}

function codeCandidates(error: unknown, counted = false): unknown[] {
  const wrapped = wrappedCode(error, counted)?.code
  if (typeof error !== 'object' || error === null) return [wrapped]
  return [wrapped, 'code' in error ? error.code : 'errorCode' in error ? error.errorCode : undefined]
}

function readCode(error: unknown): KnownErrorCode | undefined {
  return codeCandidates(error, true).find(isKnownCode)
}

export const IPC_HANDLER_FAILED = 'IPC_HANDLER_FAILED' satisfies KnownErrorCode
const IMPORT_RUN_FAILED = 'IMPORT_RUN_FAILED' satisfies KnownErrorCode

export const registeredErrorCode: (error: unknown) => string | undefined = readCode

export function registeredErrorMessage(error: unknown): string | undefined {
  const code = readCode(error)
  if (!code) return undefined
  const wrapped = wrappedCode(error, true)
  return wrapped?.code === code && wrapped.suffix !== undefined ? `${code}:${wrapped.suffix}` : code
}

const CODE_SHAPE = /^[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+$/u

export function errorCodeOf(error: unknown): string | undefined {
  return codeCandidates(error).find((code): code is string => typeof code === 'string' && CODE_SHAPE.test(code))
}

export function knownAppErrorMessage(locale: ErrorDisplayLocale, error: unknown): string | undefined {
  if (error instanceof AuthorError) return authoredText(locale, error.failure)
  const noted = failureOf(error)
  if (noted?.note) return authoredText(locale, noted)
  const code = readCode(error)
  return code ? translate(locale, ERROR_KEYS[code]) : undefined
}

export function legacyImportFailureMessage(locale: ErrorDisplayLocale, error: unknown): string {
  const copyTargetTooDeep = errorCodeOf(error) === 'PROJECT_STORAGE_PATH_UNSUPPORTED'
  const reason = copyTargetTooDeep
    ? translate(locale, 'error.legacyImportTargetTooDeep')
    : knownAppErrorMessage(locale, error) ?? translate(locale, 'error.legacyImportFailed')
  if (errorCodeOf(error) === 'LEGACY_IMPORT_NOT_LEGACY_PROJECT') return reason
  const kept = translate(locale, 'error.legacyImportNothingChanged')
  return joinSentences(locale, kept, reason)
}

const OPEN_RETRY_CODES: ReadonlySet<string> = new Set(['PROJECT_OPEN_FILES_BUSY', 'PROJECT_OPEN_IO_FAILED', 'PROJECT_OPEN_FILES_LOCKED'])

export function projectOpenFailureMessage(locale: ErrorDisplayLocale, failure: Failure | undefined, title?: string): string {
  const message = failureText(locale, failure)
  if (!OPEN_RETRY_CODES.has((failure && codeOf(failure)) ?? '')) return message
  const next = title ? translate(locale, 'error.projectOpenRetryBook', { title }) : translate(locale, 'error.projectOpenRetry')
  return joinSentences(locale, message, next)
}

const DELETE_LEFTOVER_CODES: ReadonlySet<string> = new Set(['PROJECT_DELETE_FAILED', 'PROJECT_DELETE_FILES_BUSY', 'PROJECT_DELETE_ACCESS_DENIED'])

export function projectDeleteFailureMessage(locale: ErrorDisplayLocale, failure: Failure | undefined, closedTitle?: string): string {
  const message = failureText(locale, failure)
  if (!DELETE_LEFTOVER_CODES.has((failure && codeOf(failure)) ?? '')) return message
  const next = closedTitle === undefined
    ? translate(locale, 'error.projectDeleteStillOpen')
    : translate(locale, 'error.projectDeleteClosed', { title: closedTitle })
  return joinSentences(locale, message, next)
}

const IMPORT_BLOCKED_CODES = new Set(['GENERATION_DISPATCH_BLOCKED', 'GENERATION_PARENT_INVALID'])

export function importStopFailure(
  code: string, inFlight = false, purpose: 'reference' | 'author-manuscript' = 'reference',
): Failure | undefined {
  const stop = importStopKind(code, inFlight)
  if (!stop) return undefined
  return { note: catalogNote(purpose === 'reference' ? REFERENCE_STOP_KEYS[stop] : AUTHOR_STOP_KEYS[stop]) }
}

function chapterPhrase(locale: ErrorDisplayLocale, damaged: DamagedReviewCycle & { chapterNumber: number }): string {
  const params = { number: damaged.chapterNumber, title: damaged.chapterTitle }
  const chapter = damaged.chapterTitle
    ? localize(locale, '第 {number} 章「{title}」', 'Chapter {number} "{title}"', '第{number}章「{title}」', params)
    : localize(locale, '第 {number} 章', 'Chapter {number}', '第{number}章', params)
  return damaged.inTrash ? localize(locale, '回收站里{chapter}', '{chapter} in the trash', 'ゴミ箱の{chapter}', { chapter }) : chapter
}

const located = (damaged: DamagedReviewCycle): damaged is DamagedReviewCycle & { chapterNumber: number } => damaged.chapterNumber !== null

export function damagedReviewCycleMessage(locale: ErrorDisplayLocale, damaged: DamagedReviewCycle): string {
  return located(damaged)
    ? translate(locale, 'error.damagedReviewCycle', { chapter: chapterPhrase(locale, damaged) })
    : translate(locale, 'error.portableUnsafeProjection')
}

export function archiveFailureMessage(
  locale: ErrorDisplayLocale, operation: keyof typeof ARCHIVE_FAILURE_KEYS, code: string, damaged?: DamagedReviewCycle,
): string {
  if (damaged) return damagedReviewCycleMessage(locale, damaged)
  const key = (ARCHIVE_FAILURE_KEYS[operation] as Record<string, MessageKey>)[code]
  return key ? translate(locale, key) : displayedErrorMessage(locale, code)
}

export function omittedReviewCyclesMessage(locale: ErrorDisplayLocale, omitted: readonly DamagedReviewCycle[]): string {
  const [first] = omitted
  if (!first) return ''
  if (omitted.length === 1) {
    return located(first)
      ? translate(locale, 'backup.omittedReviewCycleOne', { chapter: chapterPhrase(locale, first) })
      : translate(locale, 'backup.omittedReviewCycleUnknownOne')
  }
  const places = [...new Map(omitted.filter(located).map(item => [`${item.inTrash}:${item.chapterNumber}:${item.chapterTitle}`, item])).values()]
    .sort((a, b) => Number(a.inTrash) - Number(b.inTrash) || a.chapterNumber - b.chapterNumber || a.chapterTitle.localeCompare(b.chapterTitle))
  if (!places.length) return translate(locale, 'backup.omittedReviewCycleUnknownMany')
  const chapters = places.map(item => chapterPhrase(locale, item)).join(locale === 'en-US' ? ', ' : '、')
  return translate(locale, omitted.every(located) ? 'backup.omittedReviewCycleChapters' : 'backup.omittedReviewCycleChaptersAndOthers', { chapters })
}

function joinSentences(locale: InterfaceLocale, first: string, second: string): string {
  return locale === 'en-US' ? `${first} ${second}` : `${first}${second}`
}

type ImportStopKind = 'budget' | 'activeTime' | 'blocked' | 'storage' | 'previousAttempt'

function importStopKind(code: string, inFlight: boolean): ImportStopKind | undefined {
  if (code === 'ROOT_BUDGET_EXHAUSTED') return inFlight ? 'activeTime' : 'budget'
  if (IMPORT_BLOCKED_CODES.has(code)) return 'blocked'
  if (code === 'GENERATION_STORAGE_FAILED') return 'storage'
  if (code === 'GENERATION_IMPORT_PREVIOUS_ATTEMPT_INCOMPLETE') return 'previousAttempt'
  return undefined
}

const REFERENCE_STOP_KEYS = {
  budget: 'error.importBudgetReached',
  activeTime: 'error.importActiveTimeExhausted',
  blocked: 'error.importGenerationBlocked',
  storage: 'error.importStorageFailed',
  previousAttempt: 'error.importPreviousAttemptIncomplete',
} as const satisfies Record<ImportStopKind, MessageKey>

const AUTHOR_STOP_KEYS = {
  budget: 'error.authorInferenceBudgetReached',
  activeTime: 'error.authorInferenceActiveTimeExhausted',
  blocked: 'error.authorInferenceBlocked',
  storage: 'error.authorInferenceStorageFailed',
  previousAttempt: 'error.authorInferencePreviousAttemptIncomplete',
} as const satisfies Record<ImportStopKind, MessageKey>

export function appErrorMessage(locale: ErrorDisplayLocale, error: unknown): string {
  return displayedErrorMessage(locale, error)
}

const loggedUnregisteredCodes = new Set<string>()

function logUnregisteredCode(code: string): void {
  if (loggedUnregisteredCodes.has(code)) return
  loggedUnregisteredCodes.add(code)
  console.warn(`[app-errors] 未登记文案的错误码：${code}`)
}

const loggedValues = new Set<string>()
const loggedObjects = new WeakSet<object>()

function warnOnce(tag: string, detail: unknown): void {
  if (typeof detail === 'object' && detail !== null) {
    if (loggedObjects.has(detail)) return
    loggedObjects.add(detail)
  } else {
    const key = `${tag}\u0000${String(detail)}`
    if (loggedValues.has(key)) return
    loggedValues.add(key)
  }
  console.warn(`[app-errors] ${tag}`, detail)
}

export function catalogNote(key: MessageKey, params?: NoteParams): AuthorNote {
  return catalogKeyNote(key, params)
}

function noteText(locale: ErrorDisplayLocale, value: AuthorNote): string | undefined {
  if (!AuthorNote.minted(value)) {
    warnOnce('不是受控入口造的说明，已忽略', JSON.stringify(value))
    return undefined
  }
  if (value.key !== undefined) {
    if (!Object.hasOwn(messages['en-US'], value.key)) {
      warnOnce('说明的目录键不存在，已忽略', value.key)
      return undefined
    }
    return translate(locale, value.key as MessageKey, value.params).trim() || undefined
  }
  if (!value.copy) return undefined
  const template = locale === 'zh-CN' ? value.copy.zh : locale === 'ja-JP' ? value.copy.ja : value.copy.en
  return template.replace(/\{(\w+)\}/gu, (whole, name: string) => String(value.params?.[name] ?? whole)).trim() || undefined
}

function codeText(locale: ErrorDisplayLocale, code: string): string | undefined {
  const known = knownAppErrorMessage(locale, code)
  if (known === undefined) logUnregisteredCode(code)
  return known
}

export function failureKey(failure: Failure): MessageKey | undefined {
  if (failure.note) return failure.note.key as MessageKey | undefined
  return isKnownCode(failure.code) ? ERROR_KEYS[failure.code] : undefined
}

function explains(failure: Failure): boolean {
  return Boolean(failure.note) || hasOwnErrorCopy(failure.code)
}

export function failureOr(fallback: AuthorNote, failure: Failure | undefined): Failure {
  return failure && explains(failure) ? failure : { ...failure, note: fallback }
}

export function titledFailure(title: AuthorNote, because: Failure | undefined): Failure {
  for (let reason = because; reason; reason = reason.because) {
    if (explains(reason)) return { note: title, because }
  }
  for (let reason = because; reason; reason = reason.because) {
    if (reason.code && !isKnownCode(reason.code)) logUnregisteredCode(reason.code)
  }
  return { note: title, because: failureOr(catalogNote('error.unregisteredCode'), because) }
}

export function titledFallback(title: AuthorNote, failure: Failure | undefined): Failure {
  return failure && explains(failure) ? failure : titledFailure(title, failure)
}

function sentences(locale: ErrorDisplayLocale, failure: Failure, cause = false): string[] {
  const note = failure.note && noteText(locale, failure.note)
  const text = note ?? (failure.code ? codeText(locale, failure.code) : undefined)
  const own = cause && !explains(failure) ? undefined : text
  const rest = failure.because ? sentences(locale, failure.because, true) : []
  return own === undefined || rest[0] === own ? rest : [own, ...rest]
}

export type FailureJoin = 'sentence' | 'colon' | 'paragraph'
function joinerAfter(locale: ErrorDisplayLocale, join: FailureJoin): string {
  if (join === 'paragraph') return '\n\n'
  if (locale === 'zh-CN') return '：'
  if (locale === 'ja-JP') return join === 'colon' ? '：' : ''
  return join === 'colon' ? ': ' : ' '
}

function authoredText(locale: ErrorDisplayLocale, failure: Failure, join: FailureJoin = 'sentence'): string | undefined {
  const parts = sentences(locale, failure)
  if (parts.length === 0) return undefined
  const dropPeriodBeforeColon = (text: string, joiner: string) => (joiner === '：' ? text.replace(/。$/u, '') : text) + joiner
  return parts.slice(1).reduce((text, next, i) => dropPeriodBeforeColon(text, joinerAfter(locale, i === 0 ? join : 'sentence')) + next, parts[0])
}

function unexplained(locale: ErrorDisplayLocale, failure: Failure | undefined, fallback?: string): string {
  const code = failure && codeOf(failure)
  if (code) logUnregisteredCode(code)
  return fallback || translate(locale, 'error.unregisteredCode')
}

export function failureText(locale: ErrorDisplayLocale, failure: Failure | undefined, options: { fallback?: AuthorNote; join?: FailureJoin } = {}): string {
  const message = failure && authoredText(locale, failure, options.join)
  if (message && failure && options.fallback && !explains(failure)) return noteText(locale, options.fallback) ?? message
  return message ?? unexplained(locale, failure, options.fallback && noteText(locale, options.fallback))
}

export function authorError(locale: ErrorDisplayLocale, failure: Failure, options?: { cause?: unknown }): AuthorError {
  return new AuthorError(failure, failureText(locale, failure), options)
}

export function writtenNote(sentence: string): AuthorNote {
  return note('{sentence}', '{sentence}', '{sentence}', { sentence: authorOwned(sentence) })
}

export function authorErrorOr(locale: ErrorDisplayLocale, failure: Failure | undefined, fallback: AuthorNote): AuthorError {
  return authorError(locale, failureOr(fallback, failure))
}

export function caughtFailure(error: unknown): Failure | undefined {
  const failure = failureOf(error)
  if (!failure) warnOnce('未标记的失败：', error)
  return failure
}

export function reasonOf(error: unknown): Failure | undefined {
  const marked = failureOf(error)
  if (marked) return marked
  const code = failureCode(readCode(error) ?? errorCodeOf(error))
  return code ? { code } : caughtFailure(error)
}

type NoAny<P> = { readonly [K in keyof P]: 0 extends 1 & P[K] ? never : P[K] }
type NoAnyObject<P> = 0 extends 1 & P ? [paramsAreAny: never] : []

export function wireNote<const P extends NoteParams>(key: MessageKey, params?: P & NoAny<P>, ...anyGuard: NoAnyObject<P>): WireNote
export function wireNote(key: MessageKey, params?: NoteParams): WireNote {
  return { key: key as string as WireNoteKey, ...(params ? { params } : {}) }
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const fillsTemplates = (key: string, params: Record<string, unknown>) => Object.values(messages)
  .every(catalog => [...(catalog[key as MessageKey] ?? '').matchAll(/\{(\w+)\}/gu)].every(([, name]) => Object.hasOwn(params, name!)))

function wireNoteOf(value: unknown): WireNote | undefined {
  if (!isRecord(value) || typeof value.key !== 'string' || !Object.hasOwn(messages['en-US'], value.key)) return undefined
  const { params } = value
  if (params !== undefined && !(isRecord(params) && Object.values(params).every(v => typeof v === 'string' || Number.isFinite(v)))) return undefined
  if (!fillsTemplates(value.key, isRecord(params) ? params : {})) return undefined
  if (Object.keys(value).every(field => field === 'key' || field === 'params')) return value as unknown as WireNote
  return { key: value.key as WireNoteKey, ...(params ? { params: params as WireNote['params'] } : {}) }
}

export function publicWireFailure(value: unknown): WireFailure {
  if (!isRecord(value) || !isKnownCode(value.code)) return { code: IPC_HANDLER_FAILED }
  const note = value.note === undefined ? undefined : wireNoteOf(value.note)
  if (note === value.note && Object.keys(value).every(field => field === 'code' || field === 'note')) return value as unknown as WireFailure
  return { code: value.code, ...(note ? { note } : {}) }
}

const FAILURE_RECORD_NOTE_LIMIT = 2_000

function failureRecord(code: FailureCode, noteValue: unknown): WireFailure {
  if (!isKnownCode(code)) return { code: IMPORT_RUN_FAILED }
  const note = wireNoteOf(noteValue)
  return note && JSON.stringify(note).length <= FAILURE_RECORD_NOTE_LIMIT ? { code, note } : { code }
}

export function importFailureRecord(value: unknown): WireFailure | undefined {
  const code = isRecord(value) ? failureCode(value.code) : undefined
  return isRecord(value) && code ? failureRecord(code, value.note) : undefined
}

export function importFailureRecordOf(failure: Failure | undefined): WireFailure {
  let keyed = failure
  while (keyed && keyed.note?.key === undefined) keyed = keyed.because
  const note = keyed?.note && { key: keyed.note.key, ...(keyed.note.params ? { params: keyed.note.params } : {}) }
  return failureRecord((failure && codeOf(failure)) ?? IMPORT_RUN_FAILED, note)
}

export function wireFailure(value: unknown): Failure | undefined {
  const code = isRecord(value) ? failureCode(value.code) : undefined
  if (!isRecord(value) || !code) return undefined
  if (!isKnownCode(code)) {
    warnOnce('过 IPC 的码没登记，换成通用码：', code)
    return { code: IPC_HANDLER_FAILED }
  }
  const note = wireNoteOf(value.note)
  if (!note) {
    if (value.note !== undefined) warnOnce('过 IPC 的说明不合格，只按码说明：', value.note)
    return { code }
  }
  return { code, note: catalogNote(note.key as string as MessageKey, note.params) }
}

export function receivedIpcResult<T>(value: T): T {
  if (!isRecord(value) || value.success !== false || !('failure' in value)) return value
  const { failure: wire, ...rest } = value
  const failure = wireFailure(wire)
  return (failure ? { ...rest, failure } : rest) as T
}

export function resultFailure(result: { failure?: Failure; error?: string; errorCode?: string }): Failure | undefined {
  if (result.failure) return result.failure
  const legacy = failureOf(result.errorCode) ?? failureOf(result.error)
  if (!legacy && result.error?.trim()) warnOnce('返回值的失败不是码，原文不显示：', result.error)
  return legacy
}

const DISPLAY_PREFIX = /^(?:Error invoking remote method '[^']+': )?(?:[A-Za-z]*Error: )?/u

export function displayedErrorMessage(locale: ErrorDisplayLocale, error: unknown, fallback?: string): string {
  const known = knownAppErrorMessage(locale, error)
  if (known) {
    const failure = fallback && failureOf(error)
    return failure && !explains(failure) ? fallback : known
  }
  if (error instanceof AuthorError) return unexplained(locale, error.failure, fallback)
  const raw = strippedRaw(error)
  if (CODE_SHAPE.test(raw)) logUnregisteredCode(raw)
  else if (raw) warnOnce('未标记的失败，原文不显示：', typeof error === 'object' && error !== null ? error : raw)
  return fallback || translate(locale, 'error.unregisteredCode')
}

const strippedRaw = (error: unknown) => displayedRaw(error).trim().replace(DISPLAY_PREFIX, '')
const unknownErrorText = (locale: InterfaceLocale) => localize(locale, '未知错误', 'Unknown error', '不明なエラー')

function displayedRaw(error: unknown): string {
  if (typeof error === 'string') return error
  if (typeof error === 'object' && error !== null) {
    const message = (error as { message?: unknown }).message
    return typeof message === 'string' ? message : ''
  }
  return error == null ? '' : String(error)
}

export function containsHan(value: string): boolean {
  return /\p{Script=Han}/u.test(value)
}

export function isRegisteredErrorCode(error: unknown): boolean {
  return readCode(error) !== undefined
}

export function hasOwnErrorCopy(code: Failure['code']): boolean {
  return isKnownCode(code) && code !== IPC_HANDLER_FAILED && !Object.hasOwn(UNEXPLAINED_FAILURE_KEYS, code)
}

export function errorMessageForModel(writingLanguage: Locale, error: unknown): string {
  return knownAppErrorMessage(modelLocale(writingLanguage), error) ?? (strippedRaw(error) || unknownErrorText(writingLanguage))
}

const modelLocale = (writingLanguage: Locale) => writingLanguage as ErrorDisplayLocale

export function failureTextForModel(writingLanguage: Locale, failure: Failure): string {
  return failureText(modelLocale(writingLanguage), failure)
}
