export type { AcpAuthLogin, AcpAuthView } from '../../protocol/src/acp-controls.mjs'
export {
  MODEL_RANKING_ENABLED,
  type ModelLimitFailure,
  type ModelRankingConfig,
  type ModelRankingSnapshot,
  type ModelRankingWrite,
  moveRankedModel,
  type RankedModel,
} from '../../protocol/src/model-ranking.mjs'
export {
  RESTRICTED_AUTHORIZER_EXTENSION,
  RESTRICTED_AUTHORIZER_METHOD,
  type TurnAuthorization,
  type TurnAuthorizationRequest,
} from '../../protocol/src/restricted-authorizer.mjs'
export {
  type ModelLimitContext,
  modelLimitPreview,
  modelLimitView,
  rankedModelSelection,
} from './model-limit.mjs'
// 核心包的入口。界面和外壳只从这里引用。

export type {
  ChromeSettingsRequest,
  ChromeSettingsState,
} from '../../protocol/src/chrome-browser.mjs'
export type { DeviceAutostartStatus } from '../../protocol/src/device-autostart.mjs'
// 扫码绑定手机：界面拼二维码文本、外壳造一次性私钥文件要用（和设备进程、手机用的是同一份）
export {
  base64UrlDecode,
  decodePairPayload,
  encodePairPayload,
  isTailnetHost,
  PAIR_PAYLOAD_PREFIX,
  PAIR_TTL_MS,
  type PairPayload,
  possibleTailnetHost,
  tailscaleVerifyUrl,
} from '../../protocol/src/device-pairing.mjs'
export type {
  ExternalAccess,
  ExternalAgentGhIdentity,
  ExternalAnswerSource,
  ExternalConfiguration,
  ExternalCredential,
  ExternalDiagnostic,
  ExternalEventKind,
  ExternalIdentity,
  ExternalIdentityAuthorization,
  ExternalIdentityLogin,
  ExternalIdentityRepository,
  ExternalIdentityScope,
  ExternalInboxDelivery,
  ExternalInboxEvent,
  ExternalIssueFields,
  ExternalIssueId,
  ExternalLabelRoute,
  ExternalManagerAssignment,
  ExternalManagerRecovery,
  ExternalMissingResultReply,
  ExternalOutboxSummary,
  ExternalOwnerIdentity,
  ExternalReadiness,
  ExternalReadinessArea,
  ExternalRepo,
  ExternalResolvedRepo,
  ExternalRoute,
  ExternalSourceDraft,
  ExternalSourceStatus,
  ExternalTriageAction,
} from '../../protocol/src/external-sources.mjs'
export {
  EXTERNAL_IDENTITY_OPTIONAL_SCOPES,
  EXTERNAL_IDENTITY_REQUIRED_SCOPES,
  EXTERNAL_IDENTITY_VERIFICATION_URL,
  isGithubCliSetupFailure,
} from '../../protocol/src/external-sources.mjs'
export type { AttachmentState } from '../../protocol/src/file-attachments.mjs'
export { attachmentDetail, MAX_ATTACHMENT_BYTES } from '../../protocol/src/file-attachments.mjs'
export { SHORT_MEDIA_BYTES } from '../../protocol/src/file-preview.mjs'
export type {
  PermissionLevel,
  ProjectPermission,
} from '../../protocol/src/harness-project-permissions.mjs'
export {
  PERMISSION_LEVELS,
  permissionLevel,
  permissionRank,
} from '../../protocol/src/harness-project-permissions.mjs'
export { managerRequestStatus } from '../../protocol/src/manager.mjs'
export { managerBoardHref, parseManagerBoardHref } from '../../protocol/src/manager-board-link.mjs'
export {
  DEFAULT_MANAGER_IDLE_COMPACT,
  IDLE_COMPACT_MINUTES,
  IDLE_COMPACT_PERCENT,
  idleCompactInteger,
  idleCompactSupports,
  type ManagerIdleCompactRecord,
  type ManagerIdleCompactSettings,
} from '../../protocol/src/manager-idle-compact.mjs'
// 输入框里 @ 的会话：正文里的写法、对上、切段（协议包里的同一份，设备进程也用）
export {
  type MentionSegment,
  type MentionSpot,
  matchMentions,
  mentionSegments,
  mentionSpots,
  mentionTitle,
  type ParsedSessionMention,
  SENT_SIGIL,
  SESSION_MENTION_LIMITS,
  type SessionMentionRef,
} from '../../protocol/src/session-mentions.mjs'
// 设备设置里“任务卡”按 harness 的键：设置页那棵树、提案卡上的“对这个 harness 关闭任务卡”都写它
export { taskCardsSettingKey } from '../../protocol/src/session-tree.mjs'
export {
  SHORT_MEDIA_PIXELS,
  SHORT_MEDIA_SECONDS,
  type ShortMediaType,
  shortMediaType,
} from '../../protocol/src/short-media.mjs'
// 日程怎么算：界面的表单拿它预览“下一次”、先查时区（和设备进程用的是同一份）
export {
  isTaskTimeZone,
  localTaskTimeZone,
  MIN_TASK_INTERVAL_MINUTES,
  nextTaskRun,
  type TaskScheduleProblem,
  validateTaskSchedule,
} from '../../protocol/src/task-schedule.mjs'
export {
  MANAGER_TIMED_APPROVAL_MAX_HOURS,
  timedApprovalCovers,
} from '../../protocol/src/timed-approvals.mjs'
export {
  TOOL_IMAGE_PREFIX,
  TOOL_IMAGES_SETTING,
  type ToolImage,
  toolImagesOf,
} from '../../protocol/src/tool-images.mjs'
export { attachmentState } from './attachment-state.mjs'
export { withAutomationPreview } from './automation-preview/host.mjs'
export type {
  AutomationPreviewCommand,
  AutomationPreviewFrame,
  AutomationPreviewOwner,
  AutomationPreviewPort,
  AutomationPreviewView,
} from './automation-preview/model.mjs'
export { previewOwnerKey } from './automation-preview/model.mjs'
export { type Cancel, createCancel } from './channel/cancel.mjs'
export { type CoreChannel, connectChannel, type TopicSink } from './channel/client.mjs'
export { createPortPair } from './channel/memory-port.mjs'
export {
  type AbortSignalLike,
  type AccountLimitsOp,
  type AppOp,
  type ApprovalsOp,
  ChannelError,
  type ChannelErrorExtra,
  type ChannelErrorShape,
  type ClientMessage,
  type Clock,
  type CommandName,
  type Commands,
  type DiffOp,
  type HarnessConfigOp,
  type InstallOp,
  type ManageOp,
  type PairingOp,
  type Port,
  type ServerMessage,
  type SessionOp,
  type SidebarOp,
  type TasksOp,
  type Topic,
  type TopicData,
  type TopicKind,
  type TopicOp,
  toChannelError,
  type WorktreesOp,
} from './channel/protocol.mjs'
export {
  type CoreHost,
  createOpQueue,
  type HostSink,
  type OpQueue,
  type ServeOptions,
  serveChannel,
} from './channel/server.mjs'
export {
  type ConnectFailure,
  createLink,
  type Link,
  type LinkOptions,
  type LinkState,
} from './connection/link.mjs'
export {
  createRpc,
  type Rpc,
  RpcAbortError,
  RpcError,
  type RpcOptions,
  type RpcRequestOptions,
} from './connection/rpc.mjs'
export {
  type ClientCloseSource,
  ConnectError,
  createTransportPair,
  type Transport,
  type TransportCloseSummary,
  type TransportHandlers,
  type TransportOpener,
  toConnectError,
} from './connection/transport.mjs'
export {
  type Core,
  type CoreConfigOptions,
  type CoreMachineOptions,
  type CoreOptions,
  createCore,
} from './core.mjs'
export {
  type CodexThreadNotes,
  type CodexThreadNotesStore,
  checkCodexThreadNotes,
} from './device/codex-instructions.mjs'
export {
  createDevice,
  type Device,
  type DeviceConfig,
  type DeviceHooks,
  type DeviceOptions,
} from './device/device.mjs'
export {
  createDiffs,
  DIFF_BUNDLE_FILES,
  DIFF_LINGER_MS,
  DIFF_LIST_MAX,
  DIFF_UNTRACKED_COUNTED,
  DIFF_WATCH_DELAY_MS,
  DIFF_WATCH_GAP_MS,
  type Diffs,
  type DiffsHost,
} from './device/diffs.mjs'
export {
  githubNumericId,
  githubProfileLogin,
  isExternalOwnerIdentity,
} from './device/external-owner.mjs'
export { createFiles, type Files, type FilesHost, LIST_TTL_MS } from './device/files.mjs'
export { GIT_CAPS } from './device/git.mjs'
export {
  codexHarness,
  harnessFromInfo,
  harnessFromRuntimeInfo,
  isDeviceRuntime,
} from './device/harness.mjs'
export type { AuthForwardPlatform } from './device/harness-config.mjs'
export {
  hostKeyTrusted,
  type PairEnrollTestInput,
  type PairHostInspection,
  type PairingApprovalKey,
  type PairingHostAddress,
  type PairingPlatform,
  type PairSelfTestInput,
  type PairSelfTestResult,
  pairingHostHint,
  pairingPayload,
} from './device/pairing.mjs'
export { createPendingInputStore, type PendingInputStore } from './device/pending-inputs.mjs'
export { restorePendingView } from './device/pending-projection.mjs'
export type { ProjectPermissionView } from './device/project-permissions.mjs'
export { projectPermissionChoice } from './device/project-permissions.mjs'
export {
  changeToolSwitches,
  checkPairingAddress,
  checkSaved,
  checkTarget,
  type DeviceStore,
  defaultName,
  hostLabel,
  type MachineLogStore,
  PAIRING_NAME_MAX,
  type RemotePlatform,
  type RemoteUpgradePlatform,
  type SavedDevices,
  type SavedRemote,
  type SavedToolSwitches,
  sameTarget,
  toolSwitchesOf,
  WIRES,
} from './device/remote.mjs'
export {
  downloadBody,
  executeInstallBody,
  firstInstallBody,
  firstInstallCommand,
  installBlocked,
  installCapture,
  installProbeBody,
  installStop,
  installVersion,
  REMOTE_RELEASES,
  readInstall,
  verifyInstallBody,
} from './device/remote-installer.mjs'
export {
  type RemoteSetupPlan,
  type RemoteSetupPlatform,
  type RemoteSetupRunner,
  type RemoteSetupStep,
  runRemoteSetup,
} from './device/remote-setup.mjs'
export { checkSnapshot, type DeviceSnapshot, type SnapshotStore } from './device/snapshot.mjs'
export {
  checkNotes,
  LAUNCH_SCRIPT,
  type LaunchPlan,
  launchPlan,
  type TerminalNotes,
  type TerminalNotesStore,
  WINDOWS_DIRS_ENV,
  WINDOWS_LAUNCH_SCRIPT,
} from './device/terminal-launch.mjs'
export {
  STREAM_LIMITS,
  type StreamLimits,
  type StreamSink,
  TerminalStream,
} from './device/terminal-stream.mjs'
export {
  createTerminals,
  PARK_BYTES,
  type Terminals,
  type TerminalsHost,
} from './device/terminals.mjs'
export { CALL_TIMEOUT_MS } from './device/tool-calls.mjs'
export {
  checkView,
  staleView,
  trimView,
  VIEW_KEEP_TURNS,
  type ViewStore,
} from './device/view-store.mjs'
export { projectWorkspaces, resolveWorkspace } from './device/workspaces.mjs'
export { stageAttachment, uploadDraftAttachments } from './draft-attachments.mjs'
export {
  DRAFT_IMAGE_LIMIT,
  type DraftImageEntries,
  type DraftImageError,
  DraftImages,
} from './draft-images.mjs'
export {
  fileBrowserKey,
  fileBrowserLink,
  fileBrowserRoot,
  fileBrowserVersion,
  setFileBrowserRoot,
  subscribeFileBrowser,
} from './file-browser.mjs'
export { observeFileChanges } from './file-changes.mjs'
export {
  managerReferenceIds,
  managerReferencePattern,
  managerReferencesResolver,
  mapManagerMarkdown,
} from './manager-references.mjs'
export { type ImageTarget, transcriptImageTarget } from './media.mjs'
export { createMockCore, type MockCore, type MockCoreOptions } from './mock/mock-core.mjs'
export { type SampleModelRankingScenario, sampleModelRanking } from './mock/sample-data.mjs'
export { ISSUE_CHAT_SAMPLE } from './mock/sample-issue-v2.mjs'
export type { SampleLang } from './mock/sample-text.mjs'
export type * from './model.mjs'
export type * from './model-approvals.mjs'
export type * from './model-background.mjs'
export type * from './model-client-tools.mjs'
export { CLIENT_TOOL } from './model-client-tools.mjs'
export type * from './model-config.mjs'
export type * from './model-diff.mjs'
export { DIFF_SCOPES } from './model-diff.mjs'
export type * from './model-file-save.mjs'
export type * from './model-files.mjs'
export type * from './model-goal.mjs'
export type * from './model-harness-config.mjs'
export { harnessConfigParts } from './model-harness-config.mjs'
export type * from './model-install.mjs'
export type * from './model-limits.mjs'
export type * from './model-machine.mjs'
export type * from './model-manage.mjs'
export type * from './model-manager.mjs'
export {
  isManagerIssueOrigin,
  MANAGER_ISSUE_ORIGINS,
  type ManagerChatMark,
  type ManagerChatMarksView,
  type ManagerChatMessageRef,
  type ManagerChatTarget,
  type ManagerIssueDetailView,
  type ManagerIssueDiscussionRow,
  type ManagerIssueFilter,
  type ManagerIssueGroup,
  type ManagerIssueGroupView,
  type ManagerIssueHeadV2,
  type ManagerIssueListCounts,
  type ManagerIssueListView,
  type ManagerIssueNumber,
  type ManagerIssueOpenState,
  type ManagerIssueOrigin,
  type ManagerIssueOutcome,
  type ManagerIssueSource,
  type ManagerIssueState,
  type ManagerIssueStateWhy,
  type ManagerIssueV2View,
} from './model-manager-issue-v2.mjs'
export * from './model-manager-issues.mjs'
export type * from './model-pairing.mjs'
export type * from './model-preview.mjs'
export { PREVIEW_LIMIT, previewKind } from './model-preview.mjs'
export type * from './model-service.mjs'
export type { SuggestionEntry, SuggestionsView, SuggestionView } from './model-suggestions.mjs'
export {
  filterSuggestions,
  groupSuggestions,
  reviewedSuggestion,
  suggestionCount,
} from './model-suggestions.mjs'
export type * from './model-tasks.mjs'
export type * from './model-terminal.mjs'
export type * from './model-tree.mjs'
export {
  AGENT_RUN_STATE,
  agentSettled,
  proposalAsksUser,
  proposalOpen,
  proposalShape,
  proposalStatus,
  proposedBy,
} from './model-tree.mjs'
export type * from './model-worktrees.mjs'
// 本机整理：本机分组、全局置顶的本机先后（只存在这台客户端上）
export {
  applyOrganizer,
  type OrganizerAction,
  OrganizerRefusal,
} from './organizer/actions.mjs'
export {
  emptyOrganizer,
  GROUP_NAME_MAX,
  GROUPS_FOLD,
  groupName,
  type LocalGroup,
  type MemberRef,
  ORGANIZER_VERSION,
  type OrganizerFile,
  type OrganizerLoad,
  PINS_FOLD,
  type PinRef,
  parseOrganizer,
  pinKey,
  refKey,
  type SessionRef,
  sameRef,
} from './organizer/file.mjs'
export {
  createOrganizerHost,
  memoryOrganizerStore,
  type OrganizerHost,
  type OrganizerOp,
  type OrganizerStore,
  type OrganizerView,
} from './organizer/host.mjs'
export {
  type LocalCatalog,
  type LocalLayout,
  localLayout,
  type MemberTree,
} from './organizer/local.mjs'
export { type MergedPins, mergePins, movePin, type PinSource } from './organizer/pins.mjs'
export {
  catalogSettled,
  type MemberFacts,
  type MemberState,
  memberState,
  pinCover,
  pinSourceOf,
} from './organizer/shortcuts.mjs'
export {
  type PathPickerKind,
  type PathPickerListing,
  pathPickerChild,
  pathPickerDirectory,
  pathPickerStart,
  readPathPicker,
} from './path-picker.mjs'
export {
  describeText,
  type Phrase,
  type PhraseArgs,
  type PhraseKey,
  phrase,
  sameText,
  type Text,
} from './phrase.mjs'
export { adjacentAskReply, askReplySource, firstWrapAsk } from './projection/ask-reply.mjs'
export {
  ASK_TOOL,
  type AskAnswers,
  type AskReply,
  type AskState,
  askQuestionId,
  askReplyText,
  askState,
  distinctReplies,
  gatherAnswers,
  parseAskReply,
} from './projection/asks.mjs'
export {
  backgroundEntries,
  backgroundHint,
  backgroundStoppable,
  deriveBackground,
  nativeBackgroundHint,
  runningFromTurn,
  sessionBackground,
  taskOfItem,
  wokenBy,
} from './projection/background.mjs'
export {
  answerOf,
  type Block,
  type BlockInput,
  type BucketOptions,
  blockInput,
  bucketItems,
  type CardPlace,
  cardOf,
  cardPlace,
  type ProcessPart,
  type ProcessSegment,
  type ProcessTally,
  type ProgressThoughtOptions,
  processDuration,
  processFolded,
  processItemIds,
  processSegments,
  processSettled,
  processTally,
  quietOf,
  type StepKind,
  type StepsTally,
  stepFailed,
  stepKindOf,
  stepsTally,
  thoughtShown,
  toolKind,
  turnAddition,
  visibleProcessParts,
} from './projection/blocks.mjs'
export {
  type CommentExtra,
  clipQuote,
  MAX_COMMENTS,
  MAX_QUOTE,
  type ParsedComment,
  type ParsedComments,
  parseComments,
} from './projection/comments.mjs'
export { type EditableMessage, editableOf, resendOf } from './projection/edit.mjs'
export {
  type ExternalDeviceView,
  type ExternalIdentityLoginView,
  type ExternalInboxFilter,
  type ExternalInboxView,
  type ExternalOutboxFilter,
  type ExternalOutboxView,
  type ExternalOwnerInput,
  type ExternalOwnerSyncRow,
  type ExternalSnapshot,
  externalFilterKey,
  externalSourceDraft,
  type GlobalExternalOwner,
  githubExternalUrl,
} from './projection/external.mjs'
export {
  explicitFileRef,
  type FileRef,
  type FileRefMode,
  type FileRefSpan,
  type FileScope,
  fileRefOf,
  findFileRefs,
  knownFileRef,
  sessionFileScope,
  unrecognizedFileLink,
} from './projection/file-refs.mjs'
export {
  flattenTree,
  languageOf,
  MAX_ENTRIES,
  MAX_TEXT_BYTES,
  projectDirectory,
  projectFile,
  sortEntries,
  type TreeListing,
  unreadableGroup,
} from './projection/files.mjs'
export {
  discardKindOf,
  expectedDiscard,
  parseGrepCounts,
  parseRawNumstat,
  parseStatus,
  summarize,
} from './projection/git-output.mjs'
export { goalPursuing, goalReachedIn, goalStalled, projectGoal } from './projection/goal.mjs'
export { countDiffLines, isInlineImage, projectItem, showJson } from './projection/items.mjs'
export {
  bilingual,
  changedKeys,
  looksSecret,
  projectManage,
  projectSnapshot,
} from './projection/manage.mjs'
export {
  type ManagerBoardPages,
  type ManagerLineRow,
  type ManagerLineState,
  type ManagerSessionSummary,
  managerAttentionCount,
  managerBoardPages,
  managerLineRows,
  managerMark,
  managerReopen,
  managerSessionIds,
  projectManager,
  projectManagerAnswers,
  projectManagerBoard,
  projectManagerDecision,
  reopenedClosure,
} from './projection/manager.mjs'
export {
  decisionDraftState,
  liveManagerDrafts,
  type ManagerDraftBoard,
  type ManagerDraftHead,
  type ManagerDraftMark,
  type ManagerDraftState,
  managerDraftMark,
  pagedDraftBoard,
  postDraftState,
  requestDraftState,
  resetDecisionSelection,
} from './projection/manager-drafts.mjs'
export {
  managerChatMarksByItem,
  resolveManagerChatMessage,
} from './projection/manager-issue-chat.mjs'
export {
  activeIssueFilterCount,
  hasLegacyIssueFilters,
  type IssueListFilterPatch,
  type IssueOriginCounts,
  isExternalIssue,
  isIssueExcludedByListFilter,
  isManagerProxyIssue,
  issueFilterKey,
  issueFilterMatch,
  issueListParams,
  issueOriginOf,
  issueOriginTotal,
  issueSearchText,
  isUnsupportedOriginError,
  managerIssueRowBadge,
  managerIssueRowNote,
  managerIssueRowTags,
  managerIssueRowTime,
  normalizeIssueFilter,
  normalizeIssueOrigins,
  patchIssueListFilter,
  placeIssueHead,
  readIssueOriginCounts,
  sanitizeIssueListFilter,
  splitExternalIssues,
  toggleIssueOrigin,
  verifyIssueOriginUpdate,
  visibleOpenGroups,
} from './projection/manager-issue-v2-list.mjs'
export { expandManagerIssueDiscussion } from './projection/manager-issue-v2-rows.mjs'
export {
  DEFAULT_MANAGER_ISSUE_ORDER,
  type DecisionAnswerParts,
  decisionAnswerParts,
  MANAGER_ISSUE_ORDERS,
  type ManagerIssueOrder,
  parseManagerIssueOrder,
  sortManagerIssues,
} from './projection/manager-issues.mjs'
export {
  managerIssuePending,
  projectManagerIssue,
  projectManagerIssuePage,
} from './projection/manager-public-issues.mjs'
export { type CopyMessage, messageCopyText } from './projection/message-copy.mjs'
export { localUserMessage, MAX_EXTRA_TEXT, MAX_IMAGES } from './projection/outgoing.mjs'
export {
  changesQuestions,
  type PendingQuestion,
  pendingQuestions,
  pendingReplyText,
  questionsOfView,
  wrapQuestionId,
} from './projection/pending-asks.mjs'
export {
  collectAnswers,
  type QuestionEntries,
  type QuestionEntry,
  type QuestionState,
  questionState,
} from './projection/questions.mjs'
export { reduceSession } from './projection/reduce.mjs'
export type { RequestChoice } from './projection/requests.mjs'
export { projectService, projectUpgrade } from './projection/service.mjs'
export {
  itemKey,
  projectSummary,
  projectThread,
  projectTurn,
  sessionStatus,
  threadTitle,
} from './projection/session.mjs'
export {
  catalogUnread,
  projectSessionCatalog,
  type SessionCatalog,
  type SessionCatalogEntry,
  type SessionKind,
} from './projection/session-catalog.mjs'
export {
  newSessionSettings,
  projectDefaults,
  STANDARD_SPEED,
  shownEffort,
  shownSpeed,
} from './projection/settings.mjs'
export {
  type ActivityStorage,
  createSidebarActivity,
  type SessionInteraction,
  type SidebarActivity,
} from './projection/sidebar-activity.mjs'
export {
  type OpenedUnread,
  pageSidebarProjection,
  projectSidebarGroups,
  retainOpenedUnread,
  type SidebarProjectionBlock,
  type SidebarProjectionKind,
  type SidebarProjectionRow,
  type SidebarProjections,
} from './projection/sidebar-groups.mjs'
export { spanFrom, spanned, spanOf, spanOp } from './projection/span.mjs'
// 系统回合各收成一个收起块
export {
  type FoldTurn,
  foldTurnOf,
  type SystemRun,
  sameRun,
  systemRuns,
} from './projection/system-fold.mjs'
export {
  type SystemMessageCount,
  type SystemMessageKind,
  systemMessageCounts,
  systemMessageOf,
} from './projection/system-message.mjs'
export { todoKey } from './projection/todo.mjs'
// 子代理的状态：对话流的那一行、子代理页、信息卡，和“这个回合里还有没做完的子代理”（回合收起的判定）
export {
  agentRowShown,
  agentRunState,
  agentStatesOf,
  agentsUnfinished,
  firstSentence,
  isAgentSpawn,
} from './projection/tree.mjs'
// 回合末尾“正在工作”那一行只在空档出
export { workingShown } from './projection/working.mjs'
export { type FileTrees, fileKeys } from './replica/file-trees.mjs'
export { KeyedStore } from './replica/keyed-store.mjs'
export {
  createReplica,
  type DeviceActivity,
  type GroupTallies,
  type GroupTally,
  groupOfSection,
  keys,
  LOOSE,
  type ManageRevisions,
  type ManageSchema,
  PINNED,
  type ProposalStarts,
  type Replica,
  type SessionChildren,
  type SessionGroups,
  type SessionHarnesses,
  type SessionMeta,
  type SessionNotes,
  type TaskRunsPage,
  type TerminalGroups,
} from './replica/replica.mjs'
export {
  openSessionWhenKnown,
  type SessionDestination,
  sessionDestination,
  subscribeSessionDestination,
} from './replica/session-destination.mjs'
export { searchCardItem, searchProposalItem } from './search/cards.mjs'
export { ConversationSearch } from './search/index.mjs'
export { itemSearchParts, type SearchPart } from './search/items.mjs'
export type {
  SearchHit,
  SearchResult,
  SearchSource,
  SearchWorkerInput,
  SearchWorkerOutput,
  TitleHit,
  TitleSearchResult,
} from './search/model.mjs'
export {
  occurrences,
  originalRanges,
  SEARCH_LIMIT,
  SEARCH_QUERY_LIMIT,
  type SearchRange,
  searchQuery,
  searchText,
} from './search/text.mjs'
export { matchTitles } from './search/titles.mjs'
export { searchTransferItem } from './search/transfer.mjs'
export { searchableItems } from './search/visible.mjs'
export { submitManagerRequest } from './submit-manager-request.mjs'
export {
  base64Bytes,
  decodeBase64,
  decodeUtf8,
  encodeBase64,
  encodeUtf8,
  textToBase64,
} from './text/bytes.mjs'
export {
  type CappedDiff,
  capDiff,
  type DiffCursor,
  type DiffElision,
  type DiffLine,
  diffLines,
} from './text/diff.mjs'
export { hunksOf, type LineOp, lineDiff } from './text/line-diff.mjs'
export { repairStreamingMarkdown } from './text/markdown-repair.mjs'
export {
  appendOutput,
  appendSkipping,
  type CappedOutput,
  capOutput,
  cutPoints,
  extendSkipping,
  OUTPUT_HEAD,
  OUTPUT_KEEP,
  OUTPUT_REACH,
  OUTPUT_STEP,
  OUTPUT_TAIL,
  type OutputElision,
  outputLength,
  SKIP_AT,
  type SkippingOutput,
  skipOutput,
  utf8Length,
} from './text/output-cap.mjs'
export { type PatchFile, parsePatch, unquotePath } from './text/patch.mjs'
export {
  baseName,
  extensionOf,
  insideRoot,
  isAbsolutePath,
  joinPath,
  normalizePath,
  noTwin,
  type PathTwin,
  parentPath,
  pathTwin,
  privateTwin,
  relativeTo,
  samePath,
  withinRoot,
} from './text/paths.mjs'
export { parseSpans, type SpanNode, spanText, splitSpanLines } from './text/spans.mjs'
export { capParts, PART_CHARS } from './text/tool-cap.mjs'
export {
  type AdapterInstallMethod,
  compareVersions,
  installMethodOf,
} from './text/versions.mjs'
export {
  TIMED_APPROVAL_MAX_HOURS,
  TIMED_APPROVAL_MIN_HOURS,
  TIMED_APPROVAL_PRESETS,
  type TimedApproval,
  type TimedApprovalCategory,
  type TimedApprovalsView,
  timedRemaining,
  timedTargetOf,
  validTimedApprovalHours,
} from './timed-approval-view.mjs'
export { createToolHub, type ToolCallHandlers, type ToolHub } from './tool-hub.mjs'
export { type CoreTrace, type TraceLevel, traceError, traceParams } from './trace.mjs'
export {
  parseUpdateFeed,
  UPDATE_CHECK_INTERVAL_MS,
  UPDATE_FEED_URL,
  type UpdateAsset,
  type UpdateFeed,
  type UpdateOffer,
  type UpdatePlatform,
  type UpdateState,
  updateFor,
} from './update-feed.mjs'
