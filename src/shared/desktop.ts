export const STATUS_CHANNEL = 'all:workspace-status';
export const REFRESH_CHANNEL = 'all:refresh-directory';
export const SEARCH_CHANNEL = 'all:search-titles';
export const ITEMS_CHANNEL = 'all:work-items';
export const CONTINUE_CHANNEL = 'all:continue-item';
export const HAND_CHANNEL = 'all:hand';
export const HAND_REQUESTED = 'all:hand-requested';
export const REVIEW_CHANNEL = 'all:review';
export const SOURCES_CHANNEL = 'all:sources-permission';
export const FLOW_CHANNEL = 'all:flow';
export const RETURN_SUGGESTIONS_CHANNEL = 'all:return-suggestions';
export const FLOW_CONTINUE_CHANNEL = 'all:continue-session';
export const FLOW_TRACK_CHANNEL = 'all:set-flow-track';
export const STEWARD_CHANNEL = 'all:steward';
export const STEWARD_FOCUS = 'all:steward-focus';
export const STEWARD_CHANGED = 'all:steward-changed';
export const STEWARD_SHORTCUT = 'Ctrl+Alt+K';
export type StewardSuggestion = { title: string; provider: Provider };
export const STEWARD_EFFORTS=['none','minimal','low','medium','high','xhigh','max','ultra'] as const;
export type StewardEffort = typeof STEWARD_EFFORTS[number];
export function isStewardEffort(value:unknown):value is StewardEffort{return STEWARD_EFFORTS.some(e=>e===value);}
export type StewardOrigin = { kind:'local'; modelPlanningFailed?:true;reviewTopicAccess?:true } | { kind:'codex'; requested?:string; reported?:string; requestedEffort?:StewardEffort }
  | {kind:'api'; provider:import('./steward-api.js').ApiProvider; requested:string; reported?:string; requestedEffort?:StewardEffort};
export type StewardModelCatalog = { defaultModel:string|null; options:{id:string;label:string;efforts?:StewardEffort[];defaultEffort?:StewardEffort|null}[]; catalogNote:string };
export type StewardModelState = StewardModelCatalog & { selected:string|null; effort:StewardEffort|null };
export type StewardDelivery='waiting'|'answered'|'failed'|'interrupted';
export type StewardMessage = { id: number; role: 'user' | 'assistant'; text: string; suggestion?: StewardSuggestion; suggestions?:StewardSuggestion[]; origin?:StewardOrigin;
  timeline?:import('./project-timeline.js').ProjectTimelineView;
  delivery?:StewardDelivery; sendToken?:string; attachments?:import('./chat-media.js').ChatAttachmentPreview[] };
export type StewardProfile = { address: string; about: string; share: boolean };
export const personFacets=['background','strength','goal','longGoal','preference'] as const;
export type PersonFacet=typeof personFacets[number];
export type PersonCard={rows:{id:number;facet:PersonFacet;text:string;source:string}[];pending:number};
export type PersonCardEdit={facet:PersonFacet;text:string;id?:number;expected?:string};
export const memoryLabels:Record<string,string>={strength:'擅长的事',background:'个人背景',preference:'做事偏好',goal:'目标',motivation:'为什么做',shortGoal:'近期目标',longGoal:'长期目标',progress:'进展',requirement:'产品要求',constraint:'约束',decision:'取舍'};
export type MemoryFact={id:number;kind:'person'|'project';project:string;facet:string;text:string;evidence:string;source:string;status:'pending'|'confirmed'};
export type MemoryPage={group:'pending'|'confirmed';page:number;pages:number;rows:MemoryFact[]};
export type CoverageRow={provider:Provider|'steward';total:number;unread:number;done:number;partial:number;excluded:number;failed:number};
export type LocalLearning={enabled:boolean;running:boolean;total:number;unread:number;done:number;partial:number;excluded:number;failed:number;statements:number;candidates:number;updatedAt:number|null;error:string|null;permitted:string[];providers:CoverageRow[];gaps:{provider:Provider|'steward';reason:string;count:number}[]};
export type Followup={id:number;project:string;facet:string;question:string;reason:string;askedAt:number;mode?:'portrait';choices?:{label:string;answer:string}[]};
export type StewardLayout={focus:boolean;share:number};
export type StewardState = { remembersTopicMetadata?:boolean; artifactAccess?:StewardArtifactAccess; openLoopsRequested?:true; handoffUpdated?:boolean; nickname: string; model:StewardModelState; api?:import('./steward-api.js').ApiSettings; apiNotice?:string; profile: StewardProfile; personCard?:PersonCard; projectContext: boolean; pending: boolean; shortcut: boolean; demo: boolean; messages: StewardMessage[]; memory:{pending:number;confirmed:number;share:boolean}; memoryPage?:MemoryPage; memoryNotice?:string; sendNotice?:string; learning:LocalLearning; registry:{projects:number;docs:number;skipped:number}; sourceCoverage:{provider:Provider;available:boolean;files:number;skipped:number;failed:number}[]; inquiry:Followup|null; askEnabled:boolean; portraitTask?:{active:boolean;answered:number;limit:number};portraitOpened?:boolean };
export type StewardArtifactAccess={available:boolean;enabled:boolean;prompt:boolean;files:{id:string;name:string}[];detail?:string};
export type StewardCommand =
  | import('./project-timeline.js').TimelineCommand
  | { op: 'state' | 'hide' }
  | { op:'local-report';report:'handoff'|'scope' }
  | { op: 'project-context'; enabled: boolean }
  | { op:'forget-topic-metadata-grant' }
  | { op:'artifact-access'; enabled:boolean }
  | { op:'artifact-recheck' }
  | { op:'artifact-reveal'; id:string }
  | { op: 'rename'; nickname: string }
  | { op: 'profile'; profile: StewardProfile; expected?:StewardProfile }
  | { op:'person-card' }
  | { op:'edit-person-card'; edit:PersonCardEdit }
  | { op: 'set-model'; model:string|null; effort?:StewardEffort|null }
  | { op:'memories';group:'pending'|'confirmed';page:number;personOnly?:boolean }
  | { op:'review-memory';id:number;action:'accept'|'forget';text?:string;project?:string }
  | { op:'share-memory';enabled:boolean }
  | { op:'learning'|'ask-enabled';enabled:boolean }
  | { op:'next-inquiry' }
  | { op:'pause-portrait'; id:number }
  | { op:'respond-inquiry';id:number;action:'answer'|'skip'|'never';text?:string }
  | { op: 'dock'; collapsed: boolean }
  | ({op:'layout'} & StewardLayout)
  | import('./steward-api.js').ApiCommand
  | { op: 'send'; text: string; sendToken?:string; destination?:import('./steward-api.js').ModelDestination; attachments?:import('./chat-media.js').ChatAttachment[] }
  | { op: 'stop' }
  | { op: 'copy-chat-text'; text:string }
  | { op: 'continue'; id: number; index?:number };

export const SHORTCUTS = ['Ctrl+Alt+Space', 'Ctrl+Alt+J', 'Ctrl+Shift+Space'] as const;
export type Shortcut = typeof SHORTCUTS[number];
export type ShortcutStatus = { active: Shortcut | null; preferred: Shortcut; conflict: boolean };

export const PROVIDERS=['codex','dsh','grokbot','antigravity','claude'] as const;
export type Provider=typeof PROVIDERS[number];
export const PROVIDER_NAMES:Record<Provider,string>={codex:'Codex',dsh:'DSH',grokbot:'Grok Bot',antigravity:'Antigravity（反重力）',claude:'Claude 桌面版'};
export function metadataOnly(provider:Provider){return provider==='antigravity'||provider==='claude';}
export type SourcePermission = { provider: Provider; directory: string };
export type SourceDraft = SourcePermission & { token: string };
export type SourceCommand =
  | { op: 'list' }
  | { op: 'set-tray-refresh'; enabled: boolean }
  | { op: 'discover-defaults' }
  | { op: 'prepare-default'; provider: Provider }
  | { op: 'dsh-bridge'; mode: 'Install' | 'Remove' }
  | { op: 'pick' | 'disable' | 'cancel'; provider: Provider }
  | { op: 'enable'; provider: Provider; token: string };
export type SourcePermissionsResult = { enabled: SourcePermission[]; draft: SourceDraft | null; defaults?: SourcePermission[]; bridgeNote?: string; trayRefresh?: boolean };
export type SourceStatus = {
  provider: Provider;
  profile: string;
  status: 'ready' | 'partial' | 'unavailable';
  scope: 'local-log-files' | 'desktop-cache-only' | 'desktop-index' | 'desktop-export';
  lastScan: number;
  issues: { code: string; count: number }[];
  files: { discovered: number; parsed: number; skipped: number; failed: number };
  observed: number;
};

export type SessionRef = {
  provider: Provider;
  profile: string;
  nativeId: string;
};
export type IndexedSession = SessionRef & {
  title: string | null;
  updatedAt: string | null;
  visibility: 'local-log' | 'local-visible' | 'local-partial';
  stale: boolean;
  archived: boolean;
  compressed: boolean;
};

export type Track = 'life' | 'software' | 'metacognition';
export const TRACK_NAMES: Record<Track, string> = {
  life: '现实世界活动', software: '软件开发', metacognition: '元认知',
};
export type FlowLaneId = Track | 'unassigned';
export type FlowSession = IndexedSession & {
  id: string;
  /** Every established membership; an empty list has no assigned main line. */
  tracks: Track[];
  reason: 'bound' | 'cwd' | 'name' | 'semantic' | 'manual' | 'unassigned' | 'conflict';
  corrected: boolean;
};
export type FlowProject = {
  id: string; canonicalId?: string; name: string; itemId: string | null; intent: string; progress: string;
  takeover: SessionRef | null; sessions: FlowSession[];
};
export type FlowSnapshot = { lanes: { id: FlowLaneId; projects: FlowProject[] }[] };
export type ItemFields = {
  name: string;
  intent: string;
  progress: string;
  nextStep?: string;
  blocker?: string;
  tracks: Track[];
};
export type ItemSession = IndexedSession & { inactive: boolean };
export type WorkItem = ItemFields & {
  nextStep: string;
  blocker: string;
  id: string;
  updatedAt: number;
  takeover: SessionRef | null;
  sessions: ItemSession[];
  related: { id: string; name: string }[];
  atHand: boolean;
  closed: boolean;
  notes: { id: string; body: string; kept: boolean; review: 'none' | 'pending' | 'rejected' }[];
};
export type ItemCommand =
  | { op: 'list'; query: string; track: Track | null; onlyAtHand?: boolean }
  | { op: 'create'; fields: ItemFields }
  | { op: 'update'; id: string; fields: ItemFields }
  | { op: 'remove'; id: string }
  | { op: 'bind' | 'unbind'; id: string; session: SessionRef }
  | { op: 'takeover'; id: string; session: SessionRef | null }
  | { op: 'link' | 'unlink'; id: string; other: string }
  | { op: 'hand' | 'closed'; id: string; enabled: boolean }
  | { op: 'note'; id: string; body: string; kept: boolean };

export type Review = {
  id: string; kind: 'note' | 'session'; label: string; reason: string;
  affected: { itemId: string; name: string; takeover: boolean }[];
  version: string;
};
export type ReviewCommand =
  | { op: 'list' }
  | { op: 'propose'; session: SessionRef }
  | { op: 'approve' | 'reject'; id: string; kind: Review['kind']; version: string };
export type HandCommand =
  | { op: 'status' | 'hide' | 'quit' | 'demo' }
  | { op: 'shortcut'; value: Shortcut };

export type ContinuationAction = 'open' | 'terminal' | 'copy' | 'copy-title' | 'reveal';
export type ContinuationResult = {
  outcome: 'requested' | 'manual' | 'unavailable' | 'selected';
  reason: 'desktop_requested' | 'desktop_unavailable' | 'terminal_requested' | 'preview_only' | 'missing_takeover' | 'inactive_account'
    | 'grok_bot_requested' | 'grok_bot_unavailable' | 'dsh_session_requested' | 'dsh_session_unavailable' | 'dsh_file_selected_requested'
    | 'dsh_selected' | 'dsh_bridge_needed' | 'dsh_bridge_not_ready' | 'dsh_target_unverified'
    | 'stale_source' | 'missing_source' | 'invalid_location' | 'invalid_thread_id'
    | 'codex_unavailable' | 'terminal_unavailable' | 'launch_failed' | 'grok_reference' | 'dsh_reference' | 'desktop_reference' | 'claude_web_requested' | 'manual_command';
  fallback: string | null;
  fallbackKind?: 'command' | 'reference';
  desktopForeground?: boolean;
  canRevealDsh?: boolean;
};

export type WorkspaceStatus = {
  demoAvailable?: boolean;
  sources: number;
  sessions: number;
  fixture: boolean;
  details: SourceStatus[];
  lastRefresh: number | null;
  refreshing: boolean;
  refreshFailed: boolean;
  stewardCollapsed?: boolean;
  stewardLayout?: StewardLayout;
  pendingSettlementRatings?:number;
};

export type DesktopBridge = {
  openLoopCount?:()=>Promise<number>;
  openLoops:(command:import('./open-loops.js').OpenLoopCommand)=>Promise<import('./open-loops.js').OpenLoopState>;
  dispatch:(command:import('./delegation.js').DispatchCommand)=>Promise<import('./delegation.js').DispatchState|import('./delegation.js').FolderChoice>;
  broadcast:(command:import('./broadcast.js').BroadcastCommand)=>Promise<import('./broadcast.js').BroadcastView|null>;
  grokSetup:(op:import('./grok-provision.js').GrokSetupOp)=>Promise<import('./grok-provision.js').GrokSetupView>;
  stewardIntent:(text:string)=>Promise<import('./steward-intent.js').StewardIntent>;
  desktopTask:(command:import('./desktop-task.js').DesktopTaskCommand)=>Promise<import('./desktop-task.js').DesktopTaskView>;
  settlements:(command:import('./settlements.js').SettlementCommand)=>Promise<import('./settlements.js').SettlementPageState>;
  getWorkspaceStatus: () => Promise<WorkspaceStatus>;
  refreshDirectory: () => Promise<WorkspaceStatus>;
  searchTitles: (query: string) => Promise<IndexedSession[]>;
  workItems: (command: ItemCommand) => Promise<WorkItem[]>;
  continueItem: (id: string, action: ContinuationAction) => Promise<ContinuationResult>;
  hand: (command: HandCommand) => Promise<ShortcutStatus>;
  review: (command: ReviewCommand) => Promise<Review[]>;
  onHandRequested: (listener: () => void) => () => void;
  sourcePermissions: (command: SourceCommand) => Promise<SourcePermissionsResult>;
  flow: () => Promise<FlowSnapshot>;
  returnSuggestions: (command:import('./return-suggestions.js').ReturnSuggestionsCommand)=>Promise<import('./return-suggestions.js').ReturnSuggestionsState>;
  continueSession: (ref: SessionRef, action: ContinuationAction) => Promise<ContinuationResult>;
  setFlowTrack: (ref: SessionRef, track: FlowLaneId | Track[] | null) => Promise<FlowSnapshot>;
  steward: (command: StewardCommand) => Promise<StewardState | ContinuationResult>;
  onStewardFocus: (listener: () => void) => () => void;
  onStewardChanged: (listener: () => void) => () => void;
};
