import { Context, Service } from "@deepseek-ai/cordis";
//#region src/index.d.ts
export interface Config {
  readonly serverUrl?: string;
  readonly maxTitleBytes?: number;
  readonly maxPromptBytes?: number;
  readonly maxCommentBytes?: number;
}
export type ZephyrCardType = 'project' | 'requirement' | 'bug' | 'task' | 'acceptance';
export interface AgentTask {
  readonly cardId: string;
  readonly type: ZephyrCardType;
  readonly title: string;
  readonly instruction: string;
  readonly acceptanceCriteria: string;
  readonly permissionMode?: string;
}
export interface AgentContext {
  readonly prompt: string;
  readonly frozenContext: string;
}
export type AgentEvent = {
  readonly type: 'session';
  readonly sessionId: string;
} | {
  readonly type: 'stdout' | 'stderr';
  readonly text: string;
} | {
  readonly type: 'status';
  readonly status: 'running' | 'completed' | 'failed' | 'cancelled';
};
export interface AgentResult {
  readonly summary: string;
  readonly exitCode: number | null;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly tokenEstimated: boolean;
}
export interface AgentSessionHandle {
  readonly sessionId: string;
  readonly completed: Promise<AgentResult>;
}
export type AgentEventHandler = (event: AgentEvent) => void;
export interface AgentAdapter {
  readonly type: string;
  readonly permissionModes?: readonly string[];
  readonly defaultPermissionMode?: string;
  run(task: AgentTask, cwd: string, context: AgentContext, onEvent: AgentEventHandler): Promise<AgentSessionHandle>;
  resume(sessionId: string, task: AgentTask, cwd: string, context: AgentContext, onEvent: AgentEventHandler): Promise<AgentSessionHandle>;
  stop(sessionId?: string): Promise<void>;
}
export interface HarnessSessionGateway {
  create(request: {
    sessionId: string;
    cwd: string;
  }): Promise<{
    sessionId: string;
  }>;
  prompt(request: {
    sessionId: string;
    requestId: string;
    text: string;
  }): Promise<void>;
  cancel(request: {
    sessionId: string;
  }): Promise<void>;
  completion(request: {
    sessionId: string;
    startedAt: number;
    signal: AbortSignal;
  }): Promise<AgentResult>;
}
export declare function summarizeHarnessEvents(events: readonly {
  type?: unknown;
  data?: unknown;
}[]): string;
declare module '@deepseek-ai/cordis' {
  interface Context {
    zephyrKanbanHost: ZephyrKanbanHostService;
  }
}
export declare class HarnessAgentAdapter implements AgentAdapter {
  private readonly gateway;
  private readonly maxPromptBytes;
  readonly type = "harness";
  readonly permissionModes: readonly ["default"];
  readonly defaultPermissionMode = "default";
  private readonly active;
  constructor(gateway: HarnessSessionGateway, maxPromptBytes?: number);
  run(task: AgentTask, cwd: string, context: AgentContext, onEvent: AgentEventHandler): Promise<AgentSessionHandle>;
  resume(sessionId: string, task: AgentTask, _cwd: string, context: AgentContext, onEvent: AgentEventHandler): Promise<AgentSessionHandle>;
  stop(sessionId?: string): Promise<void>;
  private prompt;
}
export declare class ZephyrKanbanHostService extends Service {
  static inject: string[];
  readonly adapter: HarnessAgentAdapter;
  readonly config: Required<Config>;
  constructor(ctx: Context, config?: Config);
  mountBridge(): Promise<() => Promise<void>>;
}
export declare function apply(ctx: Context, config: Config): Promise<void>;
//#endregion
//# sourceMappingURL=index.d.ts.map