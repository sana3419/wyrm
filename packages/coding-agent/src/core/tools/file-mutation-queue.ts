import { realpath } from "node:fs/promises";
import { resolve } from "node:path";
import { getPathComparisonKey, inferPathApi } from "../../utils/paths.ts";

const fileMutationQueues = new Map<string, Promise<void>>();
let registrationQueue = Promise.resolve();

// A key, not a lookup (path-utils' `isAbsence`): a path under a file (ENOTDIR) has no real path either.
function isMissingPathError(error: unknown): boolean {
	return (
		typeof error === "object" &&
		error !== null &&
		"code" in error &&
		(error.code === "ENOENT" || error.code === "ENOTDIR")
	);
}

// Platform casing too: a file that does not exist yet has no real path, so on
// Windows `a.txt` and `A.txt` would otherwise get separate queues for one file.
async function getMutationQueueKey(filePath: string, scope?: string): Promise<string> {
	if (scope) {
		// Remote environment: never realpath on the host. Key by environment + lexical place
		// with the target environment's path rules (symlink aliasing across spellings is not
		// resolved remotely; the mutation itself still goes through the provider).
		const api = inferPathApi(filePath);
		const resolved = api.resolve(filePath);
		return scope + "|" + (api === inferPathApi("C:\\") ? resolved.toLowerCase() : resolved);
	}
	const resolvedPath = resolve(filePath);
	try {
		return getPathComparisonKey(await realpath(resolvedPath));
	} catch (error) {
		if (isMissingPathError(error)) {
			return getPathComparisonKey(resolvedPath);
		}
		throw error;
	}
}

/**
 * Serialize file mutation operations targeting the same file.
 * Operations for different files still run in parallel.
 * `scope` (environment id) keys remote files without touching the host filesystem.
 */
export async function withFileMutationQueue<T>(filePath: string, fn: () => Promise<T>, scope?: string): Promise<T> {
	return withFileMutationQueues([filePath], fn, scope);
}

/**
 * Serialize a mutation with every mutation of any of `filePaths` requested before it, in request order: for a tool
 * that picks its file among a path's spellings (`readCandidates`) inside `fn`. The first is the path as written; the
 * others are places the lookup may pick, and one that doesn't resolve (a link loop, a name too long) is queued by its
 * lexical place, so it never fails the mutation: the lookup reports what is wrong with the place it picks. Operations
 * whose files share none of these still run in parallel.
 */
export async function withFileMutationQueues<T>(filePaths: readonly string[], fn: () => Promise<T>, scope?: string): Promise<T> {
	const registration = registrationQueue.then(async () => {
		const [written, ...others] = filePaths;
		const keys = [
			...new Set(
				await Promise.all([
					getMutationQueueKey(written, scope),
					...others.map((filePath) =>
						getMutationQueueKey(filePath, scope).catch(() => scope ? scope + "|" + filePath : getPathComparisonKey(resolve(filePath))),
					),
				]),
			),
		];
		const currentQueues = keys.map((key) => fileMutationQueues.get(key) ?? Promise.resolve());

		let releaseNext!: () => void;
		const nextQueue = new Promise<void>((resolveQueue) => {
			releaseNext = resolveQueue;
		});
		const currentQueue = Promise.all(currentQueues);
		const chainedQueue = currentQueue.then(() => nextQueue);
		for (const key of keys) fileMutationQueues.set(key, chainedQueue);

		return { keys, currentQueue, chainedQueue, releaseNext };
	});
	registrationQueue = registration.then(
		() => undefined,
		() => undefined,
	);

	const { keys, currentQueue, chainedQueue, releaseNext } = await registration;
	await currentQueue;
	try {
		return await fn();
	} finally {
		releaseNext();
		for (const key of keys) {
			if (fileMutationQueues.get(key) === chainedQueue) {
				fileMutationQueues.delete(key);
			}
		}
	}
}
