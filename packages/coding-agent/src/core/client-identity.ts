import type { ClientIdentity } from "@wyrm/ai";
import { VERSION } from "../config.ts";
export function getClientIdentity(): ClientIdentity {
	return { userAgent: "detailed", version: VERSION, client: "wyrm", attribution: null };
}
