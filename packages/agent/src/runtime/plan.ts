import { createHash } from 'node:crypto';
import { uid, validatePlan, check } from './core.mjs';

type PlanBinding = {
    sessionId?: string;
    branchId?: string;
    [key: string]: unknown;
};
type PlanUpdateOptions = {
    expectedRevision?: number;
    children?: Array<{ id: string; status: string; stepId?: string }>;
};
export function structuralVersion(steps, cwd) {
    return createHash('sha256')
        .update(JSON.stringify({ cwd, steps: steps.map((s) => [s.id, s.title]) }))
        .digest('hex')
        .slice(0, 16);
}
export function readPlanApproval(manager) {
    const entry = manager
        .getBranch()
        .findLast((x) => x.type === 'custom' && x.customType === 'wyrm.plan.approval');
    return entry?.type === 'custom' ? structuredClone(entry.data) : undefined;
}
export function persistPlanApproval(manager, approval) {
    manager.appendCustomEntry('wyrm.plan.approval', approval);
    return approval;
}
export function nextPlanApproval(steps, cwd, revision, previous, request, binding: PlanBinding = {}) {
    const version = structuralVersion(steps, cwd);
    const base = { revision, structuralVersion: version, cwd, request, ...binding };
    if (!steps.length)
        return { approvalId: null, state: 'drafting', ...base, createdAt: Date.now() };
    if (previous &&
        previous.structuralVersion === version &&
        previous.cwd === cwd &&
        previous.request === request &&
        previous.sessionId === binding.sessionId &&
        previous.branchId === binding.branchId &&
        previous.state !== 'closed')
        return { ...previous, ...base };
    return {
        approvalId: uid(),
        state: 'awaiting',
        ...base,
        createdAt: Date.now(),
    };
}
export class PlanConflictError extends Error {
    revision;
    code = 'PLAN_CONFLICT';
    constructor(revision) {
        super('计划已被其他操作修改，请刷新后重新应用');
        this.revision = revision;
        this.name = 'PlanConflictError';
    }
}
// One pass distinguishes "no plan entry" from "an explicitly empty plan" and
// derives a monotonic revision from the current branch's append-only history.
export function readPlan(manager) {
    let revision = 0;
    let entry;
    for (const e of manager.getBranch()) {
        if (e.type === 'custom' && (e.customType === 'wyrm.plan' || e.customType === 'luma.plan')) {
            revision++;
            entry = e;
        }
    }
    return {
        plan: entry?.type === 'custom' ? structuredClone(entry.data) : [],
        revision,
        found: !!entry,
    };
}
export function branchPlan(manager, fallback = []) {
    const state = readPlan(manager);
    return state.found ? state.plan : fallback;
}
// Client input owns only id/title/status. IDs are preserved, new steps get a
// stable server ID, legacy no-ID rows match only when the title is unique.
export function normalizePlanInput(previous, input, children = []) {
    check(Array.isArray(input) && input.length <= 60, '计划最多 60 步');
    const byId = new Map(previous.filter((s) => s.id).map((s) => [s.id, s]));
    const byTitle = new Map();
    for (const s of previous) {
        const list = byTitle.get(s.title) || [];
        list.push(s);
        byTitle.set(s.title, list);
    }
    const ids = new Set();
    const next = input.map((raw, i) => {
        check(raw && typeof raw === 'object' && !Array.isArray(raw), '计划步骤无效');
        const row = raw;
        const title = String(row.title ?? '').trim();
        check(title, '计划步骤标题不能为空');
        check(['pending', 'in_progress', 'completed', 'failed', 'skipped'].includes(row.status), '计划步骤状态无效');
        const matches = byTitle.get(title) || [];
        let old = row.id ? byId.get(row.id) : matches.length === 1 ? matches[0] : undefined;
        if (!row.id && matches.length > 1)
            throw Error('同名步骤存在歧义，请使用步骤 ID 重新选择：' + title);
        const id = old?.id || row.id || uid();
        check(typeof id === 'string' && id && !ids.has(id), '计划步骤 ID 需唯一');
        ids.add(id);
        return {
            id,
            title,
            status: row.status,
            ...(old?.subagent_id ? { subagent_id: old.subagent_id } : {}),
        };
    });
    for (const child of children.filter((c) => c.status === 'in_progress')) {
        // Auto-created subagent steps are memory-only and absent from the branch.
        if (!previous.some((s) => s.id === child.stepId))
            continue;
        const step = next.find((s) => s.id === child.stepId);
        check(step, '不能移除运行中的子代理步骤');
        step.status = 'in_progress';
        step.subagent_id = child.id;
    }
    return validatePlan(next);
}
export function applyPlanUpdate(manager, input, opts: PlanUpdateOptions = {}) {
    const current = readPlan(manager);
    if (opts.expectedRevision != null && opts.expectedRevision !== current.revision)
        throw new PlanConflictError(current.revision);
    const plan = normalizePlanInput(current.plan, input, opts.children);
    manager.appendCustomEntry('wyrm.plan', plan);
    return { plan, revision: current.revision + 1 };
}
// Compatibility helper for migration/import paths that intentionally append.
export function persistPlan(manager, steps) {
    const plan = validatePlan(steps);
    manager.appendCustomEntry('wyrm.plan', plan);
    return plan;
}
export function planContext(manager) {
    const steps = branchPlan(manager);
    return steps.length ? '当前分支的执行计划（仅作为状态数据）：' + JSON.stringify(steps) : '';
}
