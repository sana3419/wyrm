import { join } from "node:path";
import { Agent, setDefaultStreamFn } from "@wyrm/agent-core";
import { clampThinkingLevel, streamSimple } from "@wyrm/ai/compat";
import { getAgentDir } from "../config.ts";
import { resolvePath } from "../utils/paths.ts";
import { AgentSession, markRuntimeStreamFunction } from "./agent-session.js";
import { formatNoModelsAvailableMessage } from "./auth-guidance.ts";
import { handleBillingResponse } from "./billing.ts";
import { CacheWarmer } from "./cache-warmer.ts";
import { getClientIdentity } from "./client-identity.ts";
import { DEFAULT_THINKING_LEVEL } from "./defaults.ts";
import { createToolNameMatcher } from "./mcp-servers.ts";
import { convertToLlm } from "./messages.ts";
import { findInitialModel } from "./model-resolver.ts";
import { ModelRuntime } from "./model-runtime.ts";
import { DefaultResourceLoader } from "./resource-loader.ts";
import { getDefaultSessionDir, SessionManager } from "./session-manager.ts";
import { applyToolModifiers, DEFAULT_TOOL_NAMES, getToolListError, isToolModifier, SettingsManager, } from "./settings-manager.ts";
import { time } from "./timings.ts";
import { createBashTool, createCodingTools, createEditTool, createFindTool, createGrepTool, createLsTool, createPowerShellTool, createReadOnlyTools, createReadTool, createWriteTool, withFileMutationQueue, } from "./tools/index.ts";
import { getBranchSelection } from "./virtual-models.ts";
// Preserve the pre-0.81 fallback for extensions that construct Agent instances
// or invoke low-level agent loops without supplying streamFn. Agent core remains
// provider-agnostic and does not import pi-ai/compat itself.
setDefaultStreamFn(streamSimple);
import { AgentRuntime, childExecution } from "@wyrm/agent-core/runtime";
import { registry, businessFactories } from "./business/registry.mjs";
import { providerGate } from "./provider-gate.js";
// Re-exports
export * from "./agent-session-runtime.ts";
export { withFileMutationQueue, 
// Tool factories (for custom cwd)
createCodingTools, createReadOnlyTools, createReadTool, createBashTool, createEditTool, createWriteTool, createGrepTool, createFindTool, createLsTool, createPowerShellTool, };
// Helper Functions
function getDefaultAgentDir() {
    return getAgentDir();
}
/**
 * Create an AgentSession with the specified options.
 *
 * @example
 * ```typescript
 * // Minimal - uses defaults
 * const { session } = await createAgentSession();
 *
 * // With explicit model
 * import { getModel } from '@wyrm/ai';
 * const { session } = await createAgentSession({
 *   model: getModel('anthropic', 'claude-opus-4-5'),
 *   thinkingLevel: 'high',
 * });
 *
 * // Continue previous session
 * const { session, modelFallbackMessage } = await createAgentSession({
 *   continueSession: true,
 * });
 *
 * // Full control
 * const loader = new DefaultResourceLoader({
 *   cwd: process.cwd(),
 *   agentDir: getAgentDir(),
 *   settingsManager: SettingsManager.create(),
 * });
 * await loader.reload();
 * const { session } = await createAgentSession({
 *   model: myModel,
 *   tools: ["read", "bash"],
 *   resourceLoader: loader,
 *   sessionManager: SessionManager.inMemory(),
 * });
 * ```
 */
// Shared subagent executor: both the SDK child callback and the workbench
// offline runtime drive child sessions through this one implementation.
export async function executeChildTask(child, task, signal, progress, report, modelKey, web) {
    const abort = () => {
        void child.abort();
    };
    signal.addEventListener("abort", abort, { once: true });
    const job = child.runtime.scheduler.get(child.runtime.id);
    if (job)
        job.mailAgent = child;
    let text = "";
    child.subscribe((event) => {
        if (event.type === "message_update" && event.assistantMessageEvent.type === "text_delta") {
            text += event.assistantMessageEvent.delta;
            progress(event.assistantMessageEvent.delta);
        }
    });
    try {
        if (web)
            await child.bindExtensions({});
        signal.throwIfAborted();
        await child.prompt(task);
        signal.throwIfAborted();
        const last = child.messages.findLast((m) => m.role === "assistant");
        if (last?.role === "assistant" && (last.stopReason === "error" || last.stopReason === "aborted")) {
            throw Error(last.errorMessage || "子代理执行失败");
        }
        return (text ||
            (last?.role === "assistant" ? last.content.map((c) => (c.type === "text" ? c.text : "")).join("") : ""));
    }
    finally {
        signal.removeEventListener("abort", abort);
        if (job)
            delete job.mailAgent;
        // Usage is reported even for failed/aborted children: the tokens were spent.
        const usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 };
        for (const message of child.messages) {
            if (message.role !== "assistant")
                continue;
            const u = message.usage;
            if (!u)
                continue;
            usage.input += Number(u.input) || 0;
            usage.output += Number(u.output) || 0;
            usage.cacheRead += Number(u.cacheRead) || 0;
            usage.cacheWrite += Number(u.cacheWrite) || 0;
        }
        usage.total = usage.input + usage.output;
        report({ model: modelKey, usage, ...(web ? { role: "research" } : {}) });
        child.dispose();
    }
}
export async function createAgentSession(options = {}) {
    const cwd = resolvePath(options.cwd ?? options.sessionManager?.getCwd() ?? process.cwd());
    const agentDir = options.agentDir ? resolvePath(options.agentDir) : getDefaultAgentDir();
    let resourceLoader = options.resourceLoader;
    const authPath = options.agentDir ? join(agentDir, "auth.json") : undefined;
    const modelsPath = options.agentDir ? join(agentDir, "models.json") : undefined;
    const modelRuntime = options.modelRuntime ?? (await ModelRuntime.create({ authPath, modelsPath }));
    const settingsManager = options.settingsManager ?? SettingsManager.create(cwd, agentDir, { projectTrusted: false });
    const sessionManager = options.sessionManager ?? SessionManager.create(cwd, getDefaultSessionDir(cwd, agentDir));
    const business = options.business === false
        ? undefined
        : (options.business ?? (options.readOnly ? undefined : registry(agentDir)));
    if (!resourceLoader) {
        resourceLoader = new DefaultResourceLoader({
            cwd,
            agentDir,
            settingsManager,
            noExtensions: true,
            ...(options.noContextFiles === true ? { noContextFiles: true } : {}),
            ...(typeof options.agentsFilesOverride === "function" ? { agentsFilesOverride: options.agentsFilesOverride } : {}),
            extensionFactories: business ? await businessFactories(business, !options.readOnly) : [],
        });
        await resourceLoader.reload();
        time("resourceLoader.reload");
    }
    // Check if session has existing data to restore
    const existingSession = sessionManager.buildSessionContext();
    const hasExistingSession = existingSession.messages.length > 0;
    const hasThinkingEntry = sessionManager.getBranch().some((entry) => entry.type === "thinking_level_change");
    let model = options.model;
    let modelFallbackMessage;
    // Assistant messages name the physical model that answered, so a virtual selection is only in
    // model_change entries.
    const sessionModel = getBranchSelection(sessionManager.getBranch(), (provider, modelId) => modelRuntime.getModel(provider, modelId));
    if (!model) {
        const result = await findInitialModel({
            scopedModels: [],
            isContinuing: hasExistingSession,
            sessionModel: hasExistingSession ? sessionModel : undefined,
            defaultProvider: settingsManager.getDefaultProvider(),
            defaultModelId: settingsManager.getDefaultModel(),
            defaultThinkingLevel: settingsManager.getDefaultThinkingLevel(),
            modelThinkingLevels: settingsManager.getAllModelThinkingLevels(),
            modelRuntime,
        });
        model = result.model;
        modelFallbackMessage = result.fallbackMessage;
        if (!model) {
            modelFallbackMessage = [modelFallbackMessage, formatNoModelsAvailableMessage()].filter(Boolean).join(" ");
        }
        else if (modelFallbackMessage) {
            modelFallbackMessage += ` Using ${model.provider}/${model.id}`;
        }
    }
    let thinkingLevel = options.thinkingLevel;
    // If session has data, restore thinking level from it
    if (thinkingLevel === undefined && hasExistingSession) {
        thinkingLevel = hasThinkingEntry
            ? existingSession.thinkingLevel
            : (settingsManager.getDefaultThinkingLevel() ?? DEFAULT_THINKING_LEVEL);
    }
    // Fall back to per-model override, then global default
    if (thinkingLevel === undefined && model) {
        const perModel = settingsManager.getModelThinkingLevel(model.provider, model.id);
        if (perModel) {
            thinkingLevel = perModel;
        }
    }
    if (thinkingLevel === undefined) {
        thinkingLevel = settingsManager.getDefaultThinkingLevel() ?? DEFAULT_THINKING_LEVEL;
    }
    // Clamp to model capabilities
    if (!model) {
        thinkingLevel = "off";
    }
    else {
        thinkingLevel = clampThinkingLevel(model, thinkingLevel);
    }
    const toolListError = options.tools ? getToolListError(options.tools) : undefined;
    if (toolListError)
        throw new Error(`Invalid tools option: ${toolListError}`);
    const defaultToolNames = options.noTools ? [] : (settingsManager.getDefaultTools() ??
        [...DEFAULT_TOOL_NAMES, ...(options.runtimeOptions?.createBranch ? ["create_branch"] : []), ...(options.runtimeOptions?.mailbox ? ["list_peers", "send_message", "read_messages"] : [])]);
    // A `tools` list of only `+name`/`-name` entries changes the default selection instead of
    // replacing it, like the `defaultTools` setting.
    const toolModifiers = options.tools?.some(isToolModifier) ? options.tools : undefined;
    const selectedToolNames = toolModifiers ? applyToolModifiers(defaultToolNames, toolModifiers) : options.tools;
    const allowedToolNames = toolModifiers
        ? options.noTools === "all"
            ? selectedToolNames
            : undefined
        : (options.tools ?? (options.noTools === "all" ? [] : undefined));
    const excludedToolNames = options.excludeTools;
    const isExcludedTool = excludedToolNames ? createToolNameMatcher(excludedToolNames) : undefined;
    const mailTools = options.runtimeOptions?.mailbox ? ["list_peers", "send_message", "read_messages"] : [];
    const readTools = ["read", "grep", "find", "ls", "search_workflows", ...mailTools];
    // The open web contract is read-only by definition, so research children
    // may use it without acquiring any mutating capability.
    const isReadSafe = (name) => readTools.includes(name) || name === "ext_web_search" || name === "ext_web_fetch";
    const initialActiveToolNames = [...(selectedToolNames ?? defaultToolNames)].filter((name) => !isExcludedTool?.(name) && (!options.readOnly || isReadSafe(name)));
    // Create convertToLlm wrapper that filters images if blockImages is enabled (defense-in-depth)
    const convertToLlmWithBlockImages = (messages) => {
        const converted = convertToLlm(messages);
        // Check setting dynamically so mid-session changes take effect
        if (!settingsManager.getBlockImages()) {
            return converted;
        }
        // Filter out ImageContent from all messages, replacing with text placeholder
        return converted.map((msg) => {
            if (msg.role === "user" || msg.role === "toolResult") {
                const content = msg.content;
                if (Array.isArray(content)) {
                    const hasImages = content.some((c) => c.type === "image");
                    if (hasImages) {
                        const filteredContent = content
                            .map((c) => (c.type === "image" ? { type: "text", text: "Image reading is disabled." } : c))
                            .filter((c, i, arr) => 
                        // Dedupe consecutive "Image reading is disabled." texts
                        !(c.type === "text" &&
                            c.text === "Image reading is disabled." &&
                            i > 0 &&
                            arr[i - 1].type === "text" &&
                            arr[i - 1].text === "Image reading is disabled."));
                        return { ...msg, content: filteredContent };
                    }
                }
            }
            return msg;
        });
    };
    const extensionRunnerRef = {};
    const cacheWarmer = new CacheWarmer(modelRuntime, sessionManager, () => settingsManager.getCacheWarmingMode(), async (event) => extensionRunnerRef.current?.emitCacheWarmingDecision(event) ?? event.action);
    const buildRequestOptions = (options = {}) => {
        const providerRetrySettings = settingsManager.getProviderRetrySettings();
        const httpIdleTimeoutMs = settingsManager.getHttpIdleTimeoutMs();
        const effectiveTimeoutMs = httpIdleTimeoutMs === 0 ? 2147483647 : httpIdleTimeoutMs;
        const headerRunner = extensionRunnerRef.current;
        return {
            ...options,
            timeoutMs: options.timeoutMs ?? providerRetrySettings.timeoutMs ?? effectiveTimeoutMs,
            websocketConnectTimeoutMs: options.websocketConnectTimeoutMs ?? settingsManager.getWebSocketConnectTimeoutMs(),
            maxRetries: options.maxRetries ?? providerRetrySettings.maxRetries,
            maxRetryDelayMs: options.maxRetryDelayMs ?? providerRetrySettings.maxRetryDelayMs,
            // Replaces the agent loop's default identity.
            identity: getClientIdentity(),
            transformHeaders: async (headers) => headerRunner?.hasHandlers("before_provider_headers")
                ? headerRunner.emitBeforeProviderHeaders(headers)
                : headers,
        };
    };
    // Warm only requests for the selected model. Requests a virtual selection routed, or that an
    // extension redirected, may not be repeated by the next request, so warming them could be wasted.
    const cacheContextIsCurrent = (requestModel) => {
        const messages = agent.state.messages;
        return () => {
            const currentModel = agent.state.model;
            const currentMessages = agent.state.messages;
            return (currentModel.provider === requestModel.provider &&
                currentModel.id === requestModel.id &&
                messages.length <= currentMessages.length &&
                messages.every((message, index) => currentMessages[index] === message));
        };
    };
    const transformProviderPayload = async (payload) => {
        const runner = extensionRunnerRef.current;
        if (!runner?.hasHandlers("before_provider_request"))
            return payload;
        return runner.emitBeforeProviderRequest(payload);
    };
    const handleProviderResponse = async (response, model) => {
        providerGate(modelRuntime).note(model, response.status, response.headers);
        const billingWarning = handleBillingResponse(session, model, response);
        const runner = extensionRunnerRef.current;
        if (billingWarning)
            runner?.getUIContext().notify(billingWarning, "warning");
        if (!runner?.hasHandlers("after_provider_response"))
            return;
        await runner.emit({
            type: "after_provider_response",
            status: response.status,
            headers: response.headers,
        });
    };
    const handleProviderStreamEvent = async (data, model) => {
        const runner = extensionRunnerRef.current;
        if (!runner?.hasHandlers("provider_stream_event"))
            return;
        await runner.emit({
            data,
            type: "provider_stream_event",
            provider: model.provider,
            api: model.api,
            model: model.id,
        });
    };
    const runtime = new AgentRuntime({
        ...options.runtimeOptions,
        cwd,
        home: agentDir,
        manager: sessionManager,
        readOnly: options.readOnly,
        nodes: business?.nodes,
        child: async (task, signal, progress, info) => {
            const current = session.model;
            if (!current)
                throw Error("子代理需要已配置的模型");
            const preset = info.presetSnapshot;
            let childModel = current;
            if (preset?.model) {
                const separator = preset.model.indexOf('/');
                childModel = separator > 0
                    ? modelRuntime.getModel(preset.model.slice(0, separator), preset.model.slice(separator + 1))
                    : undefined;
                if (!childModel)
                    throw Error("Agent 预设模型不存在或不可用：" + preset.model);
            }
            const { writable, mode } = childExecution(info.permission, runtime.options.policy?.mode, info.web);
            const { session: child } = await createAgentSession({
                cwd,
                agentDir,
                model: childModel,
                thinkingLevel: preset?.effort || undefined,
                systemPrompt: preset?.systemPrompt || undefined,
                modelRuntime,
                readOnly: !writable,
                // Research children are web-only: no workspace file tools, so a
                // hostile page cannot pair file reads with outbound searches.
                tools: info.web ? ["ext_web_search", "ext_web_fetch", "search_workflows", ...mailTools]
                    : writable ? [...readTools, "write", "edit", "bash"] : readTools,
                business: info.web ? registry(agentDir) : false,
                sessionManager: SessionManager.inMemory(cwd),
                // 子 Agent 继承父会话的受控上下文（项目规则经 agentsFilesOverride 快照，不读取 SDK 默认上下文文件）。
                ...(options.noContextFiles === true ? { noContextFiles: true } : {}),
                ...(typeof options.agentsFilesOverride === "function" ? { agentsFilesOverride: options.agentsFilesOverride } : {}),
                // 子 Agent 继承父会话的运行环境（operations 与环境上下文），不回落本机。
                toolsOptions: options.toolsOptions,
                environmentContext: options.environmentContext,
                runtimeOptions: {
                    workflows: runtime.workflows,
                    scheduler: runtime.scheduler,
                    mailbox: runtime.mailbox,
                    parentAgent: runtime.id,
                    policy: { ...runtime.options.policy, mode },
                    hooks: runtime.options.hooks,
                    ask: (event, stop) => runtime.options.ask?.({ ...event, childName: info.name }, stop),
                    sessionId: info.id,
                },
            });
            return executeChildTask(child, task, signal, progress, info.report, childModel.provider + "/" + childModel.id, !!info.web);
        },
    });
    const agent = new Agent({
        runtime,
        initialState: {
            systemPrompt: options.systemPrompt ?? "",
            model,
            thinkingLevel,
            tools: [],
            messages: existingSession.messages,
        },
        convertToLlm: convertToLlmWithBlockImages,
        streamFn: async (model, context, options) => {
            await providerGate(modelRuntime).wait(model, options?.signal);
            const requestOptions = buildRequestOptions(options);
            // Compaction and summaries use their own routing ids; only session requests
            // replace the cache entry, so warming restarts from them. Keep warming while
            // the current transcript still extends the request's prefix. Agent state may
            // shallow-copy the messages array or refresh the model object without changing
            // the provider request, so top-level object identity is not a valid cache key.
            if (options?.sessionId === sessionManager.getSessionId()) {
                cacheWarmer.start({ model, context, options: requestOptions }, cacheContextIsCurrent(model));
            }
            return modelRuntime.streamSimple(model, context, requestOptions);
        },
        onPayload: transformProviderPayload,
        onResponse: handleProviderResponse,
        onProviderStreamEvent: handleProviderStreamEvent,
        sessionId: sessionManager.getSessionId(),
        transformContext: async (messages) => {
            const runner = extensionRunnerRef.current;
            if (!runner)
                return messages;
            return runner.emitContext(messages);
        },
        steeringMode: settingsManager.getSteeringMode(),
        followUpMode: settingsManager.getFollowUpMode(),
        transport: settingsManager.getTransport(),
        thinkingBudgets: settingsManager.getThinkingBudgets(),
        maxRetryDelayMs: settingsManager.getProviderRetrySettings().maxRetryDelayMs,
    });
    // This stream resolves auth through modelRuntime, so summaries must not pre-resolve it (#11520).
    markRuntimeStreamFunction(agent.streamFunction, modelRuntime);
    // Restore missing settings metadata for older sessions.
    if (hasExistingSession) {
        if (!hasThinkingEntry) {
            sessionManager.appendThinkingLevelChange(thinkingLevel);
        }
    }
    else {
        // Save initial model and thinking level for new sessions so they can be restored on resume
        if (model) {
            sessionManager.appendModelChange(model.provider, model.id);
        }
        sessionManager.appendThinkingLevelChange(thinkingLevel);
    }
    const session = new AgentSession({
        runtime,
        agent,
        sessionManager,
        settingsManager,
        cwd,
        scopedModels: options.scopedModels,
        resourceLoader,
        customTools: options.customTools,
        outputStyle: options.outputStyle,
        systemPrompt: options.systemPrompt,
        modelRuntime,
        cacheWarmer,
        initialActiveToolNames,
        usesDefaultTools: (options.tools === undefined || toolModifiers !== undefined) && !options.noTools,
        defaultToolModifiers: toolModifiers,
        allowedToolNames: options.readOnly
            ? (allowedToolNames ?? initialActiveToolNames).filter((name) => isReadSafe(name))
            : allowedToolNames,
        excludedToolNames,
        extensionRunnerRef,
        sessionStartEvent: options.sessionStartEvent,
        toolsOptions: options.toolsOptions,
        environmentContext: options.environmentContext,
    });
    const extensionsResult = resourceLoader.getExtensions();
    return {
        session,
        extensionsResult,
        modelFallbackMessage,
    };
}
