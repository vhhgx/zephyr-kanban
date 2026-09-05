import { Context, Service } from "@deepseek-ai/cordis";
import { AgentAdapter, AgentContext, AgentEventHandler, AgentSessionHandle, AgentTask } from "@zephyr-kanban/core";
//#region src/index.d.ts
export interface Config {
  readonly serverUrl?: string;
  readonly maxTitleBytes?: number;
  readonly maxPromptBytes?: number;
  readonly maxCommentBytes?: number;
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
}
declare module '@deepseek-ai/cordis' {
  interface Context {
    zephyrKanbanHost: ZephyrKanbanHostService;
  }
}
export declare class HarnessAgentAdapter implements AgentAdapter {
  private readonly gateway;
  private readonly maxPromptBytes;
  readonly type = "harness";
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
}
export declare function apply(ctx: Context, config: Config): Promise<void>;
//#endregion
//# sourceMappingURL=index.d.ts.map