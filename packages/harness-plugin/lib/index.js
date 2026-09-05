import { Service } from "@deepseek-ai/cordis";
//#region src/index.ts
var HarnessAgentAdapter = class {
	gateway;
	maxPromptBytes;
	type = "harness";
	constructor(gateway, maxPromptBytes = 65536) {
		this.gateway = gateway;
		this.maxPromptBytes = maxPromptBytes;
	}
	async run(task, cwd, context, onEvent) {
		const requestedId = crypto.randomUUID();
		const created = await this.gateway.create({
			sessionId: requestedId,
			cwd
		});
		return this.prompt(created.sessionId, task, context, onEvent);
	}
	async resume(sessionId, task, _cwd, context, onEvent) {
		return this.prompt(sessionId, task, context, onEvent);
	}
	async stop(sessionId) {
		if (sessionId !== void 0) await this.gateway.cancel({ sessionId });
	}
	async prompt(sessionId, _task, context, onEvent) {
		if (new TextEncoder().encode(context.prompt).byteLength > this.maxPromptBytes) throw new Error(`Harness prompt exceeds ${this.maxPromptBytes} bytes`);
		onEvent({
			type: "session",
			sessionId
		});
		onEvent({
			type: "status",
			status: "running"
		});
		await this.gateway.prompt({
			sessionId,
			requestId: `zephyr-${crypto.randomUUID()}`,
			text: context.prompt
		});
		onEvent({
			type: "status",
			status: "completed"
		});
		return {
			sessionId,
			completed: Promise.resolve({
				summary: "Prompt accepted by DeepSeek Harness; completion remains owned by the Harness session",
				exitCode: null,
				inputTokens: Math.ceil(context.prompt.length / 4),
				outputTokens: 0,
				tokenEstimated: true
			})
		};
	}
};
var ApiProxyGateway = class {
	ctx;
	constructor(ctx) {
		this.ctx = ctx;
	}
	async create(request) {
		const response = await this.ctx.apiProxy.sessions.create({
			rpcId: `zephyr-${crypto.randomUUID()}`,
			payload: {
				sessionId: request.sessionId,
				cwd: request.cwd
			}
		});
		if (!response.result.ok || response.result.value === void 0) throw new Error(response.result.error?.message ?? "Harness session creation failed");
		return response.result.value;
	}
	async prompt(request) {
		const response = await this.ctx.apiProxy.sessions.prompt({
			rpcId: request.requestId,
			payload: {
				sessionId: request.sessionId,
				mode: "queue",
				content: [{
					type: "text",
					text: request.text
				}]
			}
		});
		if (!response.result.ok) throw new Error(response.result.error?.message ?? "Harness prompt admission failed");
	}
	async cancel(request) {
		const response = await this.ctx.apiProxy.sessions.cancel({
			rpcId: `zephyr-${crypto.randomUUID()}`,
			payload: { sessionId: request.sessionId }
		});
		if (!response.result.ok) throw new Error(response.result.error?.message ?? "Harness cancellation failed");
	}
};
var ZephyrKanbanHostService = class extends Service {
	static inject = ["apiProxy"];
	adapter;
	config;
	constructor(ctx, config = {}) {
		super(ctx, "zephyrKanbanHost");
		this.config = {
			serverUrl: config.serverUrl ?? "http://127.0.0.1:4178",
			maxTitleBytes: config.maxTitleBytes ?? 4096,
			maxPromptBytes: config.maxPromptBytes ?? 65536,
			maxCommentBytes: config.maxCommentBytes ?? 32768
		};
		this.adapter = new HarnessAgentAdapter(new ApiProxyGateway(ctx), this.config.maxPromptBytes);
	}
};
async function apply(ctx, config) {
	const plugin = ctx.plugin(ZephyrKanbanHostService, config);
	await plugin.await();
	ctx.effect(() => plugin.dispose, "zephyr-kanban: host service");
}
//#endregion
export { HarnessAgentAdapter, ZephyrKanbanHostService, apply };

//# sourceMappingURL=index.js.map