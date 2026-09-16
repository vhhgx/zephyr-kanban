import { Service } from "@deepseek-ai/cordis";
//#region src/bridge.ts
const HARNESS_BRIDGE_PREFIX = "/api/zephyr-kanban/agent-bridge";
function writeJson(response, status, body) {
	response.writeHead(status, {
		"content-type": "application/json; charset=utf-8",
		"cache-control": "no-store",
		"referrer-policy": "no-referrer"
	});
	response.end(JSON.stringify(body));
}
function sameSecret(candidate, expected) {
	if (candidate === void 0 || candidate.length !== expected.length) return false;
	let mismatch = 0;
	for (let index = 0; index < candidate.length; index += 1) mismatch |= candidate.charCodeAt(index) ^ expected.charCodeAt(index);
	return mismatch === 0;
}
function isLoopback(address) {
	if (address === void 0) return false;
	const normalized = address.toLowerCase();
	return normalized === "::1" || normalized.startsWith("127.") || normalized.startsWith("::ffff:127.");
}
function loopbackHost(request) {
	if (!isLoopback(request.socket.remoteAddress)) return false;
	const host = request.headers.host;
	if (typeof host !== "string") return false;
	try {
		const hostname = new URL(`http://${host}`).hostname.toLowerCase().replace(/^\[|\]$/g, "");
		return hostname === "localhost" || hostname === "::1" || hostname.startsWith("127.");
	} catch {
		return false;
	}
}
function authorized(request, secret) {
	if (!loopbackHost(request)) return false;
	const authorization = request.headers.authorization;
	return typeof authorization === "string" && sameSecret(/^Bearer\s+(.+)$/i.exec(authorization)?.[1], secret);
}
async function readJson(request, maximumBytes) {
	const chunks = [];
	let size = 0;
	for await (const value of request) {
		const chunk = value;
		size += chunk.byteLength;
		if (size > maximumBytes) throw new Error("body-too-large");
		chunks.push(chunk);
	}
	const joined = new Uint8Array(size);
	let offset = 0;
	for (const chunk of chunks) {
		joined.set(chunk, offset);
		offset += chunk.byteLength;
	}
	return JSON.parse(new TextDecoder().decode(joined));
}
function object(value) {
	return typeof value === "object" && value !== null && !Array.isArray(value) ? value : null;
}
function byteLength(value) {
	return new TextEncoder().encode(value).byteLength;
}
function executeRequest(value, config) {
	const input = object(value);
	const task = object(input?.task);
	const context = object(input?.context);
	if (input?.operation !== "run" && input?.operation !== "resume" || typeof input.cwd !== "string" || input.cwd === "" || !input.cwd.startsWith("/") || typeof task?.cardId !== "string" || task.cardId === "" || ![
		"project",
		"requirement",
		"bug",
		"task",
		"acceptance"
	].includes(String(task.type)) || typeof task.title !== "string" || byteLength(task.title) > config.maxTitleBytes || typeof task.instruction !== "string" || byteLength(task.instruction) > config.maxCommentBytes || typeof task.acceptanceCriteria !== "string" || task.permissionMode !== void 0 && task.permissionMode !== "default" || typeof context?.prompt !== "string" || byteLength(context.prompt) > config.maxPromptBytes || typeof context.frozenContext !== "string" || byteLength(context.frozenContext) > config.maxPromptBytes || input.operation === "resume" && (typeof input.sessionId !== "string" || input.sessionId === "")) return null;
	return {
		operation: input.operation,
		...typeof input.sessionId === "string" ? { sessionId: input.sessionId } : {},
		cwd: input.cwd,
		task,
		context
	};
}
function writeLine(response, value) {
	if (!response.destroyed && !response.writableEnded) response.write(`${JSON.stringify(value)}\n`);
}
function makeHarnessBridgeRoutes(adapter, config, secret) {
	const guard = (request, response) => {
		if (authorized(request, secret)) return true;
		writeJson(response, 403, { error: "forbidden" });
		return false;
	};
	return [
		{
			kind: "exact",
			path: `${HARNESS_BRIDGE_PREFIX}/health`,
			handler(request, response) {
				if (request.method !== "GET") return writeJson(response, 405, { error: "method-not-allowed" });
				if (!guard(request, response)) return;
				writeJson(response, 200, {
					service: "zephyr-kanban-harness-bridge",
					adapterType: adapter.type
				});
			}
		},
		{
			kind: "exact",
			path: `${HARNESS_BRIDGE_PREFIX}/execute`,
			async handler(request, response) {
				if (request.method !== "POST") return writeJson(response, 405, { error: "method-not-allowed" });
				if (!guard(request, response)) return;
				if (!(request.headers["content-type"] ?? "").toLowerCase().startsWith("application/json")) return writeJson(response, 415, { error: "json-required" });
				let input;
				try {
					input = executeRequest(await readJson(request, config.maxPromptBytes * 2 + config.maxCommentBytes + config.maxTitleBytes + 32768), config);
				} catch (error) {
					return writeJson(response, error instanceof Error && error.message === "body-too-large" ? 413 : 400, { error: "invalid-request" });
				}
				if (input === null) return writeJson(response, 400, { error: "invalid-request" });
				response.writeHead(200, {
					"content-type": "application/x-ndjson; charset=utf-8",
					"cache-control": "no-store",
					"referrer-policy": "no-referrer"
				});
				let settled = false;
				let activeSessionId = input.sessionId;
				response.once("close", () => {
					if (!settled && activeSessionId !== void 0) adapter.stop(activeSessionId).catch(() => void 0);
				});
				const onEvent = (event) => {
					if (event.type === "session") activeSessionId = event.sessionId;
					writeLine(response, {
						kind: "event",
						event
					});
				};
				try {
					const handle = input.operation === "resume" ? await adapter.resume(input.sessionId, input.task, input.cwd, input.context, onEvent) : await adapter.run(input.task, input.cwd, input.context, onEvent);
					activeSessionId = handle.sessionId;
					writeLine(response, {
						kind: "result",
						result: await handle.completed
					});
				} catch (error) {
					writeLine(response, {
						kind: "error",
						message: error instanceof Error ? error.message : String(error)
					});
				} finally {
					settled = true;
					response.end();
				}
			}
		},
		{
			kind: "exact",
			path: `${HARNESS_BRIDGE_PREFIX}/stop`,
			async handler(request, response) {
				if (request.method !== "POST") return writeJson(response, 405, { error: "method-not-allowed" });
				if (!guard(request, response)) return;
				let sessionId;
				try {
					const value = object(await readJson(request, 4096));
					if (value === null || value.sessionId !== void 0 && typeof value.sessionId !== "string") return writeJson(response, 400, { error: "invalid-request" });
					sessionId = typeof value.sessionId === "string" && value.sessionId !== "" ? value.sessionId : void 0;
				} catch {
					return writeJson(response, 400, { error: "invalid-request" });
				}
				await adapter.stop(sessionId);
				writeJson(response, 200, { stopped: true });
			}
		}
	];
}
function loopbackServerUrl(value) {
	try {
		const url = new URL(value);
		const hostname = url.hostname.toLowerCase().replace(/^\[|\]$/g, "");
		if (url.protocol !== "http:" && url.protocol !== "https:" || hostname !== "localhost" && hostname !== "::1" && !hostname.startsWith("127.") || url.username !== "" || url.password !== "") return null;
		return url;
	} catch {
		return null;
	}
}
async function registerWithStandalone(serverUrl, registration, signal) {
	const url = loopbackServerUrl(serverUrl);
	if (url === null) return false;
	url.pathname = "/api/v1/internal/adapters/harness/register";
	url.search = "";
	url.hash = "";
	return (await fetch(url, {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify(registration),
		signal
	})).ok;
}
async function unregisterFromStandalone(serverUrl, registrationId, signal) {
	const url = loopbackServerUrl(serverUrl);
	if (url === null) return;
	url.pathname = "/api/v1/internal/adapters/harness/unregister";
	url.search = "";
	url.hash = "";
	await fetch(url, {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({ registrationId }),
		signal
	});
}
//#endregion
//#region src/index.ts
function delay(ms, signal) {
	return new Promise((resolve, reject) => {
		let timer;
		const abort = () => {
			if (timer !== void 0) clearTimeout(timer);
			reject(signal.reason instanceof Error ? signal.reason : /* @__PURE__ */ new Error("Harness execution cancelled"));
		};
		if (signal.aborted) {
			abort();
			return;
		}
		timer = setTimeout(() => {
			signal.removeEventListener("abort", abort);
			resolve();
		}, ms);
		signal.addEventListener("abort", abort, { once: true });
	});
}
function eventText(event) {
	if (event.type === "assistant/chunk") {
		const chunk = event.data?.chunk;
		return chunk?.type === "text-delta" && typeof chunk.text === "string" ? chunk.text : "";
	}
	if (event.type !== "assistant/message") return "";
	const content = event.data?.message?.content;
	if (!Array.isArray(content)) return "";
	return content.flatMap((block) => typeof block === "object" && block !== null && block.type === "text" && typeof block.text === "string" ? [block.text] : []).join("\n");
}
function summarizeHarnessEvents(events) {
	const messages = events.filter((event) => event.type === "assistant/message").map(eventText).filter(Boolean);
	if (messages.length > 0) return messages.at(-1)?.trim() ?? "";
	return events.filter((event) => event.type === "assistant/chunk").map(eventText).join("").trim();
}
var HarnessAgentAdapter = class {
	gateway;
	maxPromptBytes;
	type = "harness";
	permissionModes = ["default"];
	defaultPermissionMode = "default";
	active = /* @__PURE__ */ new Map();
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
		const sessionIds = sessionId === void 0 ? [...this.active.keys()] : [sessionId];
		await Promise.all(sessionIds.map(async (id) => {
			this.active.get(id)?.abort(/* @__PURE__ */ new Error("Harness execution cancelled"));
			await this.gateway.cancel({ sessionId: id });
		}));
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
		const startedAt = Date.now();
		await this.gateway.prompt({
			sessionId,
			requestId: `zephyr-${crypto.randomUUID()}`,
			text: context.prompt
		});
		const controller = new AbortController();
		this.active.set(sessionId, controller);
		return {
			sessionId,
			completed: this.gateway.completion({
				sessionId,
				startedAt,
				signal: controller.signal
			}).then((result) => {
				const settled = {
					...result,
					inputTokens: result.inputTokens || Math.ceil(context.prompt.length / 4)
				};
				if (settled.summary) onEvent({
					type: settled.exitCode === 0 ? "stdout" : "stderr",
					text: settled.summary
				});
				onEvent({
					type: "status",
					status: settled.exitCode === 0 ? "completed" : settled.exitCode === null ? "cancelled" : "failed"
				});
				return settled;
			}).finally(() => {
				if (this.active.get(sessionId) === controller) this.active.delete(sessionId);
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
	async completion(request) {
		while (true) {
			request.signal.throwIfAborted();
			const response = await this.ctx.apiProxy.sessions.history({
				rpcId: `zephyr-${crypto.randomUUID()}`,
				payload: {
					sessionId: request.sessionId,
					maxMessages: 200
				}
			});
			if (!response.result.ok || response.result.value === void 0) throw new Error(response.result.error?.message ?? "Harness session history failed");
			const events = response.result.value.events.map((entry) => entry.event).filter((event) => typeof event.time !== "number" || event.time >= request.startedAt).sort((left, right) => Number(left.seq ?? 0) - Number(right.seq ?? 0));
			const end = events.find((event) => event.type === "turn/end");
			if (end !== void 0) {
				const reason = end.data?.reason?.kind;
				const summary = summarizeHarnessEvents(events) || "Harness Agent completed without text output";
				return {
					summary,
					exitCode: reason === "error" ? 1 : reason === "cancelled" || reason === "abort" ? null : 0,
					inputTokens: 0,
					outputTokens: Math.ceil(summary.length / 4),
					tokenEstimated: true
				};
			}
			await delay(1e3, request.signal);
		}
	}
};
var ZephyrKanbanHostService = class extends Service {
	static inject = ["apiProxy", "webServer"];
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
	async mountBridge() {
		const registrationId = crypto.randomUUID();
		const token = [...crypto.getRandomValues(/* @__PURE__ */ new Uint8Array(32))].map((value) => value.toString(16).padStart(2, "0")).join("");
		const registration = {
			registrationId,
			bridgeUrl: `http://127.0.0.1:${this.ctx.webServer.port}${HARNESS_BRIDGE_PREFIX}`,
			token
		};
		const routeDisposers = makeHarnessBridgeRoutes(this.adapter, this.config, token).map((route) => this.ctx.webServer.register(route));
		let disposed = false;
		let registered = false;
		const heartbeat = async () => {
			if (disposed) return;
			const controller = new AbortController();
			const timer = setTimeout(() => controller.abort(), 3e3);
			try {
				registered = await registerWithStandalone(this.config.serverUrl, registration, controller.signal);
			} catch {
				registered = false;
			} finally {
				clearTimeout(timer);
			}
		};
		await heartbeat();
		const interval = setInterval(() => {
			heartbeat();
		}, 5e3);
		return async () => {
			disposed = true;
			clearInterval(interval);
			if (registered) {
				const controller = new AbortController();
				const timer = setTimeout(() => controller.abort(), 2e3);
				try {
					await unregisterFromStandalone(this.config.serverUrl, registrationId, controller.signal);
				} catch {} finally {
					clearTimeout(timer);
				}
			}
			for (const dispose of routeDisposers.reverse()) dispose();
			await this.adapter.stop().catch(() => void 0);
		};
	}
};
async function apply(ctx, config) {
	const plugin = ctx.plugin(ZephyrKanbanHostService, config);
	await plugin.await();
	ctx.effect(() => plugin.dispose, "zephyr-kanban: host service");
	await ctx.effect(() => ctx.zephyrKanbanHost.mountBridge(), "zephyr-kanban: Harness bridge");
}
//#endregion
export { HarnessAgentAdapter, ZephyrKanbanHostService, apply, summarizeHarnessEvents };

//# sourceMappingURL=index.js.map