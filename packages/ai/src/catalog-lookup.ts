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

// 精确 provider+id → 跨 provider 同 id → 规范化 id 匹配。返回首个命中。
export function catalogModel(provider: string | undefined, id: string): CatalogCapabilities | null {
	const want = norm(id)
	if (!want) return null
	const providers = Object.keys(MODELS)
	const order = provider && providers.includes(provider) ? [provider, ...providers.filter((p) => p !== provider)] : providers
	for (const p of order) {
		const group = (MODELS as any)[p] || {}
		for (const [mid, m] of Object.entries(group)) {
			if (norm(mid) === want) { const c = pick(m); if (c) return { ...c, provider: p } }
		}
	}
	// 后缀/别名宽松匹配（如 step-5 vs step-5-xxx）仅在同 provider 内。
	if (provider && (MODELS as any)[provider]) {
		for (const [mid, m] of Object.entries((MODELS as any)[provider])) {
			const n = norm(mid)
			if (n.startsWith(want + "-") || want.startsWith(n + "-")) { const c = pick(m); if (c) return { ...c, provider } }
		}
	}
	return null
}