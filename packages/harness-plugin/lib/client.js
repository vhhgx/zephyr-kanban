import { useSyncExternalStore } from "react";
import { LayoutDashboard, X } from "lucide-react";
import { jsx, jsxs } from "react/jsx-runtime";
//#region src/client.tsx
function createOverlayStore() {
	let open = false;
	const listeners = /* @__PURE__ */ new Set();
	const publish = () => {
		for (const listener of listeners) listener();
	};
	return {
		getSnapshot: () => open,
		subscribe(listener) {
			listeners.add(listener);
			return () => {
				listeners.delete(listener);
			};
		},
		toggle() {
			open = !open;
			publish();
		},
		close() {
			open = false;
			publish();
		}
	};
}
function Launcher({ inject }) {
	const open = useSyncExternalStore(inject.store.subscribe, inject.store.getSnapshot);
	return /* @__PURE__ */ jsx("div", {
		"data-zephyr-kanban-plugin": true,
		className: "zk-entry",
		children: /* @__PURE__ */ jsxs("button", {
			className: open ? "zk-trigger zk-active" : "zk-trigger",
			type: "button",
			onClick: inject.store.toggle,
			"aria-label": "打开 zephyr-kanban",
			children: [/* @__PURE__ */ jsx(LayoutDashboard, {
				size: 17,
				"aria-hidden": "true"
			}), /* @__PURE__ */ jsx("span", { children: "zephyr-kanban" })]
		})
	});
}
function Overlay({ inject }) {
	if (!useSyncExternalStore(inject.store.subscribe, inject.store.getSnapshot)) return null;
	return /* @__PURE__ */ jsxs("section", {
		"data-zephyr-kanban-plugin": true,
		className: "zk-overlay",
		"aria-label": "zephyr-kanban",
		children: [/* @__PURE__ */ jsxs("header", { children: [/* @__PURE__ */ jsx("strong", { children: "zephyr-kanban" }), /* @__PURE__ */ jsx("button", {
			type: "button",
			onClick: inject.store.close,
			"aria-label": "关闭 zephyr-kanban",
			children: /* @__PURE__ */ jsx(X, { size: 18 })
		})] }), /* @__PURE__ */ jsx("iframe", {
			src: inject.serverUrl,
			title: "zephyr-kanban"
		})]
	});
}
const inject = ["slots", "theme"];
function apply(ctx) {
	const store = createOverlayStore();
	const serverUrl = globalThis.__ZEPHYR_KANBAN_URL__ ?? "http://127.0.0.1:4178";
	const theme = ctx.get("theme");
	ctx.effect(() => theme.overrideTokens("zephyr-kanban", { "--dsw-alias-brand-primary": {
		light: "#1f8b5b",
		dark: "#71d09e"
	} }), "zephyr-kanban: accent token");
	ctx.effect(() => {
		document.body.dataset.zephyrKanbanPlugin = "";
		return () => {
			delete document.body.dataset.zephyrKanbanPlugin;
		};
	}, "zephyr-kanban: css scope");
	ctx.slots.inject("sidebar.footer.action", () => ctx.slots.register({
		name: "sidebar.footer.action",
		id: "zephyr-kanban",
		order: 70,
		inject: () => ({ store })
	}, Launcher));
	ctx.slots.inject("shell.overlay", () => ctx.slots.register({
		name: "shell.overlay",
		id: "zephyr-kanban",
		order: 0,
		inject: () => ({
			store,
			serverUrl
		})
	}, Overlay));
}
//#endregion
export { apply, inject };

//# sourceMappingURL=client.js.map