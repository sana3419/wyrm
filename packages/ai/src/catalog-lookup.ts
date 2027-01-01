// 内置模型目录（models.dev 生成的 1767+ 条记录）按 provider + upstream_model 精确匹配。
// 供工作台能力解析器复用，避免依靠 display_name 猜测。
import { MODELS } from "./models.generated.ts"

export interface CatalogCapabilities {
	name?: string
	contextWindow?: number
	maxTokens?: number
	reasoning?: boolean
	input?: string[]
	thinkingLevelMap?: Record<string, string | null>
	provider?: string
}

function pick(m: any): CatalogCapabilities | null {
	if (!m || typeof m !== "object") return null
	const out: CatalogCapabilities = {}
	if (typeof m.name === "string") out.name = m.name
	if (typeof m.contextWindow === "number" && m.contextWindow > 0) out.contextWindow = m.contextWindow
	if (typeof m.maxTokens === "number" && m.maxTokens > 0) out.maxTokens = m.maxTokens
	if (typeof m.reasoning === "boolean") out.reasoning = m.reasoning
	if (Array.isArray(m.input)) out.input = m.input
	if (m.thinkingLevelMap && typeof m.thinkingLevelMap === "object") out.thinkingLevelMap = m.thinkingLevelMap
	if (typeof m.provider === "string") out.provider = m.provider
	return Object.keys(out).length ? out : null
}

const norm = (s: string) => String(s || "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "")

// 供应商别名 → 目录标准 provider。渠道名/开发商/目录标识可能不同，不假设三者相同。
const PROVIDER_ALIAS: Record<string, string> = {
	step: "stepfun", stepfun: "stepfun", "step-ai": "stepfun",
	qwen: "qwen", alibaba: "qwen", "alibaba-cloud": "qwen", dashscope: "qwen",
	deepseek: "deepseek", "deep-seek": "deepseek",
	anthropic: "anthropic", claude: "anthropic",
	openai: "openai", "open-ai": "openai",
	google: "google", gemini: "google", "google-ai": "google",
	zhipu: "zhipuai", glm: "zhipuai", zhipuai: "zhipuai",
	moonshot: "moonshotai", kimi: "moonshotai", moonshotai: "moonshotai",
}
export function normalizeProvider(p?: string): string | undefined {
	if (!p) return undefined
	const n = norm(p)
	return PROVIDER_ALIAS[n] || n
}

// 精确匹配优先：给定 provider 时仅在该 provider（含别名）内匹配，绝不跨供应商取首个命中。
// 未给 provider 时才跨目录按标准 ID 精确匹配（低置信，调用方标注）。
export function catalogModel(provider: string | undefined, id: string): CatalogCapabilities | null {
	const want = norm(id)
	if (!want) return null
	const std = normalizeProvider(provider)
	const providers = Object.keys(MODELS)
	const search = std && providers.includes(std) ? [std] : std ? [] : providers
	for (const p of search) {
		const group = (MODELS as any)[p] || {}
		for (const [mid, m] of Object.entries(group)) {
			if (norm(mid) === want) { const c = pick(m); if (c) return { ...c, provider: p } }
		}
	}
	return null
}