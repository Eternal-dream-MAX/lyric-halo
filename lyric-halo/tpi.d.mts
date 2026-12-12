/// <reference types="node" />

// ── TPI 1.0 / 2.0 / 3.0 Author-Facing TypeScript Declarations (`@tianshu/tpi` 3.0) ──

export type TpiDataProvenance = 'trusted_user' | 'workspace_file' | 'plugin_output' | 'untrusted_external';
export type TpiUiFeaturePermission = 'webgpu' | 'autoplay' | 'clipboard-write' | 'fullscreen' | 'microphone' | 'pointer-lock';

/**
 * Opaque binary/media artifact handle (TPI 3.0).
 * Binary payloads remain on disk or streaming frames and never bloat LLM token context as base64.
 */
export interface TpiArtifactHandle {
  readonly kind: 'tianshu.artifact';
  readonly artifactId: string;
  readonly mimeType: string;
  readonly byteLength: number;
  readonly sha256: string;
  readonly filePath: string;
  readonly previewUrl?: string;
  /** CaMeL / FIDES data provenance tag carried across tools, artifacts, and workflow edges. */
  readonly provenance?: TpiDataProvenance;
  readonly sourcePluginId?: string;
  readonly metadata?: Record<string, unknown>;
}

export interface TpiToolResult {
  content: string;
  /** Optional structured JSON output (MCP 2025-06-18+ & SEP-1865 MCP Apps compatible). */
  structuredContent?: unknown;
  isError?: boolean;
  /** TPI 3.0: structured binary/media artifact handles returned alongside text content. */
  artifacts?: TpiArtifactHandle[];
  provenance?: TpiDataProvenance;
}

export interface TpiToolAnnotations {
  title?: string;
  destructiveHint?: boolean;
  idempotentHint?: boolean;
  openWorldHint?: boolean;
}

export interface TpiToolCall {
  args: Record<string, unknown>;
  cwd: string;
  sessionId?: string;
  signal?: AbortSignal;
}

export interface TpiToolDefinition {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  concurrencySafe?: boolean;
  requiresApproval?: boolean;
  /** TPI 3.0: declare read-only tool semantics (never triggers write approval prompts). */
  readOnly?: boolean;
  /** TPI 3.0: keep full schema out of frozen prefix until matched/activated (preserves KV cache). */
  deferLoading?: boolean;
  /** Optional BM25/tag discovery hints & example inputs (Anthropic Tool Search aligned). */
  tags?: string[];
  inputExamples?: Array<Record<string, unknown>>;
  /** MCP 2025-06-18+ behavioral annotations. */
  annotations?: TpiToolAnnotations;
  timeoutMs?: number;
  /** TPI 1.0: every argument used as a path must declare its access mode here. */
  pathParams?: Record<string, 'read' | 'write'>;
  execute(call: TpiToolCall): TpiToolResult | Promise<TpiToolResult>;
}

// ── TPI 1.0 In-Process Host Types (Backwards Compatible) ──────────────────────────

export interface TpiStorage {
  dataDir(): string;
  openDatabase(fileName: string): import('node:sqlite').DatabaseSync;
}

export interface TpiAccount {
  userKey(): string;
}

export interface TpiEmbeddings {
  available(): boolean;
  modelId(): string;
  embed(texts: string[], signal?: AbortSignal): Promise<number[][]>;
}

export interface TpiSidePathLLM {
  available(): boolean;
  complete(prompt: string, options: { timeoutMs: number; signal?: AbortSignal }): Promise<string>;
}

export interface TpiPromptContext {
  /** During turnStart, set one XML block with a root tag prefixed by the plugin id. */
  setBlock(block: string | null): void;
}

export interface TpiTranscripts {
  listSessions(limit?: number): string[];
  read(sessionId: string): Array<{ role: 'user' | 'assistant'; content: string }>;
}

export interface TpiLog {
  debug(message: string): void;
  warn(message: string): void;
}

export interface TpiHost {
  readonly tpiVersion: string;
  readonly pluginId: string;
  readonly cwd: string;
  readonly sessionId?: string;
  readonly isWorker: boolean;
  readonly storage?: TpiStorage;
  readonly account?: TpiAccount;
  readonly embeddings?: TpiEmbeddings;
  readonly sidePathLLM?: TpiSidePathLLM;
  readonly promptContext?: TpiPromptContext;
  readonly transcripts?: TpiTranscripts;
  readonly log: TpiLog;
}

export interface TpiTurnStartEvent {
  userInput: string;
  turnMode: string;
  turn: number;
  signal?: AbortSignal;
}

export interface TpiTurnEndEvent {
  turn: number;
  userInput: string | null;
  assistantText: string;
  signal?: AbortSignal;
}

export interface TpiToolEndEvent {
  turn: number;
  tool: string;
  success: boolean;
  target?: string;
  resultPreview?: string;
}

export interface TpiSessionEndEvent {
  signal?: AbortSignal;
}

export interface TpiLifecycleHandlers {
  turnStart?(event: TpiTurnStartEvent): Promise<void> | void;
  turnEnd?(event: TpiTurnEndEvent): Promise<void> | void;
  toolEnd?(event: TpiToolEndEvent): Promise<void> | void;
  sessionEnd?(event: TpiSessionEndEvent): Promise<void> | void;
}

export interface TpiSessionContribution {
  tools?: TpiToolDefinition[];
  lifecycle?: TpiLifecycleHandlers;
  dispose?(): Promise<void> | void;
}

export interface TpiPluginSpec {
  id: string;
  activate(host: TpiHost): TpiSessionContribution | Promise<TpiSessionContribution>;
}

// ── TPI 3.0 Persistent Daemon, Streaming Net, 4-Tier Auth & AI-Native Host Types ──

export type TpiProviderKind = 'llm' | 'embedding' | 'rerank' | 'image' | 'video' | 'tts' | 'stt';
export type TpiWorkflowPortType = 'text' | 'number' | 'boolean' | 'json' | 'image' | 'audio' | 'video' | 'file' | 'artifact' | 'any';

export interface Tpi3FetchInit {
  method?: 'GET' | 'HEAD' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  headers?: Record<string, string>;
  body?: string | Uint8Array | AsyncIterable<Uint8Array> | null;
  timeoutMs?: number;
  signal?: AbortSignal;
}

export interface Tpi3FetchResponse {
  status: number;
  url: string;
  headers: Record<string, string>;
  body: string;
  bytes?: Uint8Array;
}

export interface Tpi3StreamResponse {
  status: number;
  url: string;
  headers: Record<string, string>;
  chunks: AsyncIterable<Uint8Array>;
  textChunks(): AsyncIterable<string>;
}

export interface Tpi3WebSocket {
  readonly url: string;
  send(data: string | Uint8Array): Promise<void>;
  close(code?: number, reason?: string): Promise<void>;
  messages: AsyncIterable<{ data: string | Uint8Array; binary: boolean }>;
}

export interface Tpi3Net {
  fetch(url: string, init?: Tpi3FetchInit): Promise<Tpi3FetchResponse>;
  /** Streams SSE or large binary media chunks up to 1 GiB over TWF3 without buffering in RAM or base64 encoding. */
  fetchStream(url: string, init?: Tpi3FetchInit): Promise<Tpi3StreamResponse>;
  /** Bidirectional WebSocket over host proxy or authorized loopback port. */
  connectWebSocket(url: string, options?: { protocols?: string[]; headers?: Record<string, string>; signal?: AbortSignal }): Promise<Tpi3WebSocket>;
  /** Allocates an ephemeral `127.0.0.1` loopback port managed by the host and auto-reclaimed on dispose. */
  allocateLoopbackPort(options?: { label?: string }): Promise<{ port: number; host: '127.0.0.1' }>;
}

export interface Tpi3WorkspaceStat {
  type: 'file' | 'directory' | 'other';
  size: number;
  mtimeMs: number;
}

export interface Tpi3Workspace {
  read(path: string): Promise<string>;
  write(path: string, content: string): Promise<null>;
  readBytes(path: string): Promise<Uint8Array>;
  writeBytes(path: string, data: Uint8Array): Promise<null>;
  list(path: string): Promise<Array<{ name: string; type: 'file' | 'directory' | 'other' }>>;
  stat(path: string): Promise<Tpi3WorkspaceStat | null>;
}

/** L0 Powerbox handle minted by user selection in the native OS file/folder dialog (0 secondary prompts). */
export interface TpiFileHandle {
  readonly handleId: string;
  readonly name: string;
  readonly kind: 'file' | 'directory';
  readBytes(relativePath?: string): Promise<Uint8Array>;
  readText(relativePath?: string): Promise<string>;
  writeBytes(data: Uint8Array, relativePath?: string): Promise<null>;
  writeText(text: string, relativePath?: string): Promise<null>;
}

export interface Tpi3Dialog {
  openFile(options?: { title?: string; filters?: Array<{ name: string; extensions: string[] }> }): Promise<TpiFileHandle | null>;
  saveFile(options?: { title?: string; defaultName?: string; filters?: Array<{ name: string; extensions: string[] }> }): Promise<TpiFileHandle | null>;
  openDirectory(options?: { title?: string }): Promise<TpiFileHandle | null>;
}

export interface Tpi3ShellResult {
  exitCode: number | null;
  stdout: string;
  stderr: string;
  output: string;
}

export interface Tpi3Shell {
  /** L2 parameterized execution (`shell: false`, immune to shell metacharacter injection, supports project grants). */
  exec(program: string, args?: string[], options?: { cwd?: string; timeoutMs?: number; stdin?: string | Uint8Array; signal?: AbortSignal }): Promise<Tpi3ShellResult>;
  /** L3 arbitrary shell command (`official_reviewed` and `tianshu dev` only). */
  run?(command: string, options?: { timeoutMs?: number; signal?: AbortSignal }): Promise<{ exitCode: number | null; output: string }>;
}

export interface TpiDynamicToolSpec {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  readOnly?: boolean;
  requiresApproval?: boolean;
  concurrencySafe?: boolean;
  timeoutMs?: number;
  /** Keep out of frozen prefix until matched/activated (protects 95%+ KV cache hit rate). */
  deferLoading?: boolean;
  /** Optional BM25/tag discovery hints & example inputs. */
  tags?: string[];
  inputExamples?: Array<Record<string, unknown>>;
  /** MCP 2025-06-18+ behavioral annotations. */
  annotations?: TpiToolAnnotations;
  /** Host-computed SHA-256 hash pinned at registration to detect runtime Rug-Pull mutations. */
  readonly definitionHash?: string;
  execute(call: TpiToolCall): TpiToolResult | Promise<TpiToolResult>;
}

/** MCP 2025-11-25 Sampling request reusing the user's configured Tianshu LLM (`permissions.ai.sampling`). */
export interface TpiSamplingRequest {
  messages: Array<{ role: 'system' | 'user' | 'assistant'; content: string }>;
  systemPrompt?: string;
  maxTokens?: number;
  temperature?: number;
  /** Optional JSON Schema for structured JSON output. */
  jsonSchema?: Record<string, unknown>;
  modelHint?: string;
}

export interface TpiSamplingResult {
  text: string;
  structured?: unknown;
  model?: string;
  usage?: { inputTokens?: number; outputTokens?: number; cacheReadInputTokens?: number };
}

/** MCP 2025-06-18 / 2025-11-25 Elicitation request (Form mode or out-of-band HTTPS URL mode, `permissions.ai.elicitation`). */
export interface TpiElicitRequest {
  mode: 'form' | 'url';
  title: string;
  message?: string;
  /** JSON Schema (object with primitive properties) for `mode: 'form'`. */
  requestedSchema?: Record<string, unknown>;
  /** HTTPS URL for `mode: 'url'` (credentials never enter LLM context). */
  url?: string;
}

export interface TpiElicitResult {
  action: 'accept' | 'decline' | 'cancel';
  content?: Record<string, unknown>;
}

export interface Tpi3AiHost {
  /** Invokes the user's active Tianshu LLM without requiring a separate plugin API key. */
  sample(request: TpiSamplingRequest, signal?: AbortSignal): Promise<TpiSamplingResult>;
}

export interface Tpi3ToolsRegistry {
  /** Registers a dynamic tool; buffered and adopted atomically at the next User Turn boundary. */
  register(spec: TpiDynamicToolSpec): Promise<void>;
  unregister(name: string): Promise<void>;
  update(name: string, patch: Partial<Omit<TpiDynamicToolSpec, 'name'>>): Promise<void>;
}

export interface Tpi3Ui {
  setStatus(item: string, text: string | null): Promise<null>;
  post(view: string, message: unknown, binary?: Uint8Array): Promise<null>;
}

export interface Tpi3Sidecars {
  spawn(sidecarId: string, args?: string[], options?: { env?: Record<string, string>; signal?: AbortSignal }): Promise<{
    pid: number;
    writeStdin(chunk: string | Uint8Array): Promise<void>;
    stdout: AsyncIterable<Uint8Array>;
    stderr: AsyncIterable<Uint8Array>;
    wait(): Promise<{ exitCode: number | null }>;
    kill(): Promise<void>;
  }>;
}

export interface Tpi3Storage {
  dataDir(): Promise<string>;
  openDatabase(fileName: string): Promise<import('node:sqlite').DatabaseSync> | import('node:sqlite').DatabaseSync;
}

export interface Tpi3Host {
  readonly tpiVersion: '3.0';
  readonly pluginId: string;
  readonly workspaceRoot: string;
  readonly accountKey: string;
  readonly devMode: boolean;
  readonly sessionId?: string;
  readonly isWorker: boolean;
  readonly log: TpiLog;
  readonly storage?: Tpi3Storage;
  readonly account?: { userKey(): Promise<string> | string };
  readonly net?: Tpi3Net;
  readonly workspace?: Tpi3Workspace;
  readonly dialog?: Tpi3Dialog;
  readonly shell?: Tpi3Shell;
  readonly tools?: Tpi3ToolsRegistry;
  readonly secrets?: { get(name: string): Promise<string | null>; set(name: string, value: string): Promise<null>; delete(name: string): Promise<null> };
  readonly ui?: Tpi3Ui;
  /** MCP 2025-11-25 host AI sampling (`permissions.ai.sampling`). */
  readonly ai?: Tpi3AiHost;
  /** MCP 2025-11-25 structured user elicitation (`permissions.ai.elicitation`). */
  elicit?(request: TpiElicitRequest, signal?: AbortSignal): Promise<TpiElicitResult>;
  readonly models?: { complete(prompt: string, options?: { maxTokens?: number; signal?: AbortSignal }): Promise<string> };
  readonly sidePathLLM?: { available(): Promise<boolean>; complete(prompt: string, options: { timeoutMs: number; signal?: AbortSignal }): Promise<string> };
  readonly embeddings?: { available(): Promise<boolean>; modelId?(): Promise<string>; embed(texts: string[], signal?: AbortSignal): Promise<number[][]> };
  readonly promptContext?: { setBlock(block: string | null): Promise<null> };
  readonly sessions?: { messages(limit?: number): Promise<Array<{ role: string; content: string }>> };
  readonly transcripts?: {
    listSessions(limit?: number): Promise<string[]>;
    read(sessionId: string): Promise<Array<{ role: 'user' | 'assistant'; content: string }>>;
  };
  readonly notifications?: { show(message: string, options?: { level?: 'info' | 'warning' | 'error' }): Promise<null> };
  readonly sidecars?: Tpi3Sidecars;
}

export interface TpiProviderInvokeRequest {
  providerId: string;
  kind: TpiProviderKind;
  model?: string;
  input: Record<string, unknown>;
  artifacts?: TpiArtifactHandle[];
  providerOptions?: Record<string, unknown>;
  signal?: AbortSignal;
}

export interface TpiProviderUsage {
  inputTokens?: number;
  outputTokens?: number;
  reasoningTokens?: number;
  cacheReadInputTokens?: number;
  cacheCreationInputTokens?: number;
}

export interface TpiProviderStreamEvent {
  type: 'text-delta' | 'reasoning-delta' | 'tool-call' | 'tool-call-delta' | 'binary-chunk' | 'progress' | 'artifact' | 'usage';
  delta?: string;
  stage?: string;
  percent?: number;
  toolCall?: { id: string; name: string; args: Record<string, unknown> };
  toolCallDelta?: { id: string; name?: string; argsDelta: string };
  binaryChunk?: { mimeType: string; chunk: Uint8Array; seq: number; final?: boolean };
  artifact?: TpiArtifactHandle;
  usage?: TpiProviderUsage;
}

export interface TpiProviderInvokeResult {
  text?: string;
  embeddings?: number[][];
  scores?: Array<{ index: number; score: number }>;
  artifacts?: TpiArtifactHandle[];
  /** Raw generated media bytes that the host persists into confined `TpiArtifactHandle` files. */
  rawMedia?: Array<{ mimeType: string; bytes: Uint8Array; fileName?: string; metadata?: Record<string, unknown> }>;
  metadata?: Record<string, unknown>;
  usage?: TpiProviderUsage;
}

export interface TpiProviderHandler {
  invoke(request: TpiProviderInvokeRequest, emit: (event: TpiProviderStreamEvent) => void): Promise<TpiProviderInvokeResult>;
}

export interface TpiCustomEditorRequest {
  editorId: string;
  action: 'open' | 'save' | 'revert' | 'undo' | 'redo' | 'edit';
  filePath: string;
  payload: Record<string, unknown>;
  binary?: Uint8Array;
  signal?: AbortSignal;
}

export interface TpiCustomEditorHandler {
  dispatch(request: TpiCustomEditorRequest): Promise<{ result?: unknown; binary?: Uint8Array }>;
}

export interface TpiWorkflowNodeProgressEvent {
  stage?: string;
  percent?: number;
  message?: string;
  previewArtifact?: TpiArtifactHandle;
}

/** LangGraph-inspired human-in-the-loop interrupt payload returned by a workflow DAG node. */
export interface TpiWorkflowInterruptRequest {
  interruptId: string;
  kind: 'confirm' | 'form' | 'select';
  title: string;
  message?: string;
  schema?: Record<string, unknown>;
  payload?: unknown;
}

export interface TpiWorkflowNodeContext {
  /** Emits live progress stages and optional preview artifacts during long-running DAG node execution. */
  onProgress(event: TpiWorkflowNodeProgressEvent): void;
  /** Pauses execution at a durable checkpoint until the user resumes with `resumeValue`. */
  interrupt(request: Omit<TpiWorkflowInterruptRequest, 'interruptId'> & { interruptId?: string }): { interrupted: TpiWorkflowInterruptRequest };
}

export interface TpiWorkflowNodeExecuteInput {
  nodeId: string;
  inputs: Record<string, unknown>;
  artifacts: Record<string, TpiArtifactHandle>;
  cwd: string;
  /** Value supplied by the user when resuming from a previous `interrupted` checkpoint. */
  resumeValue?: unknown;
  /** Optional content-addressed cache key computed by the DAG runner. */
  cacheKey?: string;
  /** Live progress emitter (also available on the second `ctx` argument). */
  onProgress?(event: TpiWorkflowNodeProgressEvent): void;
  /** Human-in-the-loop interrupt helper (also available on the second `ctx` argument). */
  interrupt?(request: Omit<TpiWorkflowInterruptRequest, 'interruptId'> & { interruptId?: string }): { interrupted: TpiWorkflowInterruptRequest };
  signal?: AbortSignal;
}

export interface TpiWorkflowNodeExecuteOutput {
  outputs: Record<string, unknown>;
  artifacts?: Record<string, TpiArtifactHandle>;
  /** When set, the DAG runner persists a durable checkpoint and pauses until resumed with `resumeValue`. */
  interrupted?: TpiWorkflowInterruptRequest;
  /** True when served directly from the ComfyUI-style content-addressed node cache. */
  cached?: boolean;
}

export interface TpiWorkflowNodeHandler {
  execute(input: TpiWorkflowNodeExecuteInput, ctx?: TpiWorkflowNodeContext): Promise<TpiWorkflowNodeExecuteOutput>;
}

export interface Tpi3PluginContribution {
  tools?: TpiToolDefinition[];
  lifecycle?: TpiLifecycleHandlers;
  ui?: {
    onMessage?(view: string, message: unknown, binary?: Uint8Array): unknown | { reply?: unknown; binary?: Uint8Array } | Promise<unknown | { reply?: unknown; binary?: Uint8Array }>;
    onCommand?(command: string, args?: unknown): unknown | Promise<unknown>;
  };
  customEditors?: Record<string, TpiCustomEditorHandler | TpiCustomEditorHandler['dispatch']>;
  providers?: Record<string, TpiProviderHandler | TpiProviderHandler['invoke']>;
  workflowNodes?: Record<string, TpiWorkflowNodeHandler | TpiWorkflowNodeHandler['execute']>;
  dispose?(): Promise<void> | void;
}

export interface Tpi3PluginSpec {
  id: string;
  activate(host: Tpi3Host): Tpi3PluginContribution | Promise<Tpi3PluginContribution>;
}

declare const tpiBrand: unique symbol;
export interface TpiPluginDefinition<TSpec = TpiPluginSpec> {
  readonly id: string;
  readonly activate: TSpec extends { activate: infer F } ? F : never;
  readonly [tpiBrand]: { tpi: string };
}

export declare const TPI_BRAND: symbol;
export declare const tpiVersion: string;

export function defineTianshuPlugin(spec: Tpi3PluginSpec): TpiPluginDefinition<Tpi3PluginSpec>;
export function defineTianshuPlugin(spec: TpiPluginSpec): TpiPluginDefinition<TpiPluginSpec>;
export function defineTianshuPluginV3(spec: Tpi3PluginSpec): TpiPluginDefinition<Tpi3PluginSpec>;
export function defineProvider(handler: TpiProviderHandler | TpiProviderHandler['invoke']): TpiProviderHandler;
export function defineWorkflowNode(handler: TpiWorkflowNodeHandler | TpiWorkflowNodeHandler['execute']): TpiWorkflowNodeHandler;
export function defineCustomEditor(handler: TpiCustomEditorHandler | TpiCustomEditorHandler['dispatch']): TpiCustomEditorHandler;
