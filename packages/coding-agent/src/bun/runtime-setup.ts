import { bedrockProviderModule } from "@wyrm/ai/bedrock-provider";
import { registerBunOAuthFlows } from "@wyrm/ai/bun-oauth";
import { setBedrockProviderModule } from "@wyrm/ai/compat";
import { APP_NAME } from "../config.ts";

process.title = APP_NAME;
process.emitWarning = (() => {}) as typeof process.emitWarning;
registerBunOAuthFlows();
setBedrockProviderModule(bedrockProviderModule);

