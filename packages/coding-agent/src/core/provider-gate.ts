export class ProviderGate {
    cooldowns = new Map();
    key(model) {
        return model.provider + "|" + (model.baseUrl ?? "");
    }
    note(model, status, headers) {
        if (status !== 429 && status !== 503)
            return;
        const raw = headers?.["retry-after"] ?? headers?.["Retry-After"];
        let ms = 1000;
        if (raw) {
            const seconds = Number(raw);
            ms = Number.isFinite(seconds) ? seconds * 1000 : Date.parse(raw) - Date.now();
        }
        if (!Number.isFinite(ms))
            ms = 1000;
        ms = Math.min(Math.max(ms, 500), 60000);
        const key = this.key(model);
        this.cooldowns.set(key, Math.max(this.cooldowns.get(key) ?? 0, Date.now() + ms));
    }
    async wait(model, signal) {
        const delay = (this.cooldowns.get(this.key(model)) ?? 0) - Date.now();
        if (delay <= 0)
            return;
        await new Promise((resolve, reject) => {
            const timer = setTimeout(() => {
                signal?.removeEventListener("abort", onAbort);
                resolve();
            }, delay);
            const onAbort = () => {
                clearTimeout(timer);
                reject(signal?.reason);
            };
            signal?.addEventListener("abort", onAbort, { once: true });
        });
    }
}
// One gate per ModelRuntime, shared by every session and subagent using it.
const gates = new WeakMap();
export function providerGate(runtime) {
    let gate = gates.get(runtime);
    if (!gate)
        gates.set(runtime, (gate = new ProviderGate()));
    return gate;
}
