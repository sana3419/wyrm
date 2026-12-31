import * as bundledPiAgentCore from "@wyrm/agent-core";
import * as bundledPiAiModels from "@wyrm/ai/models";
import * as bundledPiAiOauth from "@wyrm/ai/oauth";
import * as bundledPiAiProviders from "@wyrm/ai/providers/all";
import * as bundledPiTui from "@wyrm/tui";
import * as bundledTypebox from "typebox";
import * as bundledTypeboxCompile from "typebox/compile";
import * as bundledTypeboxValue from "typebox/value";
// This import is safe because loader.ts exports are not re-exported from index.ts.
// Extensions can therefore import from @wyrm/coding-agent.
import * as bundledPiCodingAgent from "../../index.ts";
import * as bundledPiAiExtensionView from "./pi-ai-extension-view.ts";

/** Modules available to extensions in source and compiled binary runtimes. */
export const VIRTUAL_MODULES: Record<string, unknown> = {
	typebox: bundledTypebox,
	"typebox/compile": bundledTypeboxCompile,
	"typebox/value": bundledTypeboxValue,
	"@sinclair/typebox": bundledTypebox,
	"@sinclair/typebox/compile": bundledTypeboxCompile,
	"@sinclair/typebox/value": bundledTypeboxValue,
	"@wyrm/agent-core": bundledPiAgentCore,
	"@wyrm/tui": bundledPiTui,
	// Extensions resolve the pi-ai root to the compat entrypoint (a strict
	// superset of the core entrypoint) plus TypeBox's Type, Static and TSchema:
	// existing extensions using the old global API and pi-ai's former TypeBox
	// re-exports keep working.
	"@wyrm/ai": bundledPiAiExtensionView,
	"@wyrm/ai/compat": bundledPiAiExtensionView,
	"@wyrm/ai/models": bundledPiAiModels,
	"@wyrm/ai/oauth": bundledPiAiOauth,
	"@wyrm/ai/providers/all": bundledPiAiProviders,
	"@wyrm/coding-agent": bundledPiCodingAgent,
};
