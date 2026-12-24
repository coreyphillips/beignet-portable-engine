/** Import intent is vault metadata, separate from the public wallet record. */
export type RecoveryImport = { autoApply: boolean; complete: boolean };

export type RecoveryMode = 'off' | 'peer-storage' | 'async-remote' | 'quorum';

export type GuardianConfigEntry = {
	guardianId: string;
	url: string;
	auth?: Record<string, unknown>;
};

export type GuardianEntryInput = string | GuardianConfigEntry;

export type RecoveryConfig = {
	mode: RecoveryMode;
	guardians: GuardianConfigEntry[];
	autoApply: boolean;
};

export const RECOVERY_MODES: readonly RecoveryMode[] = Object.freeze([
	'off',
	'peer-storage',
	'async-remote',
	'quorum'
]);

export const GUARDIAN_SET_SIZE = 3;

export function isRecoveryMode(value: unknown): value is RecoveryMode {
	return typeof value === 'string' && (RECOVERY_MODES as readonly string[]).includes(value);
}

export function isGuardianMode(mode: unknown): mode is 'async-remote' | 'quorum' {
	return mode === 'async-remote' || mode === 'quorum';
}

function badRequest(code: string, message: string): never {
	throw Object.assign(new Error(message), { code, status: 400 });
}

function normalizeGuardianUrl(url: string): string {
	let parsed: URL;
	try {
		parsed = new URL(url);
	} catch {
		badRequest('BAD_GUARDIANS', `guardian URL "${url}" is not a valid URL`);
	}
	if (parsed.protocol === 'bolt8:') {
		if (!/^[0-9a-fA-F]{66}$/.test(parsed.username) || parsed.password !== '') {
			badRequest(
				'BAD_GUARDIANS',
				`bolt8 guardian URL "${url}" must carry a 66-hex node id before the @, and nothing else`
			);
		}
		if (!parsed.hostname || parsed.port === '') {
			badRequest('BAD_GUARDIANS', `bolt8 guardian URL "${url}" needs a host and a port`);
		}
		if (parsed.pathname && parsed.pathname !== '/') {
			badRequest('BAD_GUARDIANS', `bolt8 guardian URL "${url}" must not carry a path`);
		}
		return `bolt8://${parsed.username.toLowerCase()}@${parsed.hostname.toLowerCase()}:${parsed.port}`;
	}
	if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
		badRequest('BAD_GUARDIANS', `guardian URL "${url}" must use http, https or bolt8`);
	}
	if (parsed.username !== '' || parsed.password !== '') {
		badRequest('BAD_GUARDIANS', `guardian URL "${url}" must not carry credentials in the URL`);
	}
	return url;
}

export function parseGuardianConfigEntry(input: unknown): GuardianConfigEntry {
	if (typeof input === 'string') {
		const trimmed = input.trim();
		const at = trimmed.indexOf('@');
		if (at < 0) {
			badRequest(
				'BAD_GUARDIANS',
				`guardian entry "${trimmed}" is missing the pubkey@url separator; expected <64-hex-x-only-pubkey>@<url>`
			);
		}
		const guardianId = trimmed.slice(0, at);
		const rawUrl = trimmed.slice(at + 1);
		if (!/^[0-9a-fA-F]{64}$/.test(guardianId)) {
			badRequest(
				'BAD_GUARDIANS',
				`guardian entry "${trimmed}" does not start with a 64-hex-character x-only pubkey`
			);
		}
		return {
			guardianId: guardianId.toLowerCase(),
			url: normalizeGuardianUrl(rawUrl)
		};
	}
	if (input && typeof input === 'object') {
		const candidate = input as Record<string, unknown>;
		const guardianId = typeof candidate.guardianId === 'string' ? candidate.guardianId.trim() : '';
		const rawUrl = typeof candidate.url === 'string' ? candidate.url.trim() : '';
		if (!/^[0-9a-fA-F]{64}$/.test(guardianId)) {
			badRequest('BAD_GUARDIANS', 'guardian entry must include a 64-hex x-only guardianId');
		}
		const url = normalizeGuardianUrl(rawUrl);
		const entry: GuardianConfigEntry = { guardianId: guardianId.toLowerCase(), url };
		if (candidate.auth !== undefined) {
			if (!candidate.auth || typeof candidate.auth !== 'object' || Array.isArray(candidate.auth)) {
				badRequest('BAD_GUARDIANS', 'guardian auth must be an object');
			}
			entry.auth = { ...(candidate.auth as Record<string, unknown>) };
		}
		return entry;
	}
	badRequest('BAD_GUARDIANS', 'guardian entry must be a <pubkey>@<url> string or { guardianId, url } object');
}

export function validateGuardianSet(list: unknown): GuardianConfigEntry[] {
	if (!Array.isArray(list)) badRequest('BAD_GUARDIANS', 'recoveryGuardians must be a list');
	const entries = list
		.filter((item) => !(typeof item === 'string' && item.trim() === ''))
		.map(parseGuardianConfigEntry);
	if (entries.length === 0) return [];
	if (entries.length !== GUARDIAN_SET_SIZE) {
		badRequest(
			'BAD_GUARDIANS',
			`a guardian set is exactly ${GUARDIAN_SET_SIZE} entries (crash-v1 is 2-of-3); got ${entries.length}`
		);
	}
	const seen = new Set(entries.map((entry) => entry.guardianId));
	if (seen.size !== entries.length) {
		badRequest('BAD_GUARDIANS', 'guardian entries must have distinct pubkeys');
	}
	return entries;
}

function sameGuardianSet(a: GuardianConfigEntry[], b: GuardianConfigEntry[]): boolean {
	if (a.length !== b.length) return false;
	const key = (g: GuardianConfigEntry) => `${g.guardianId}@${g.url}`;
	const left = a.map(key).sort();
	const right = b.map(key).sort();
	return left.every((entry, idx) => entry === right[idx]);
}

function mergeExistingGuardianAuth(
	incoming: GuardianConfigEntry[],
	existing?: GuardianConfigEntry[]
): GuardianConfigEntry[] {
	if (!existing || existing.length === 0) return incoming;
	const byKey = new Map(existing.map((g) => [`${g.guardianId}@${g.url}`, g]));
	return incoming.map((entry) => {
		if (entry.auth !== undefined) return entry;
		const match = byKey.get(`${entry.guardianId}@${entry.url}`);
		return match?.auth !== undefined ? { ...entry, auth: { ...match.auth } } : entry;
	});
}

export function normalizeRecoveryConfig(
	input: {
		recoveryMode?: unknown;
		recoveryGuardians?: unknown;
		recoveryAutoApply?: unknown;
	},
	existing?: RecoveryConfig,
	options: { allowReplaceGuardians?: boolean } = {}
): RecoveryConfig {
	const mode = input.recoveryMode === undefined
		? (existing?.mode ?? 'peer-storage')
		: input.recoveryMode;
	if (!isRecoveryMode(mode)) {
		badRequest(
			'INVALID_RECOVERY_MODE',
			`Unsupported recoveryMode "${String(mode)}"; expected off, peer-storage, async-remote or quorum`
		);
	}
	if (existing?.mode === 'quorum' && mode !== 'quorum') {
		badRequest(
			'RECOVERY_QUORUM_STICKY',
			'Quorum recovery cannot be downgraded once enabled on this wallet.'
		);
	}
	const autoApply = input.recoveryAutoApply === undefined
		? (mode === 'peer-storage' ? (existing?.autoApply ?? false) : false)
		: input.recoveryAutoApply;
	if (typeof autoApply !== 'boolean') {
		badRequest('INVALID_PARAMS', 'recoveryAutoApply must be a boolean');
	}
	if (autoApply && mode !== 'peer-storage') {
		badRequest('INVALID_PARAMS', 'recoveryAutoApply is only valid in peer-storage mode');
	}
	const rawGuardians = input.recoveryGuardians !== undefined
		? input.recoveryGuardians
		: (isGuardianMode(mode) ? (existing?.guardians ?? []) : []);
	if (isGuardianMode(mode)) {
		const guardians = mergeExistingGuardianAuth(
			validateGuardianSet(rawGuardians),
			existing?.guardians
		);
		if (guardians.length !== GUARDIAN_SET_SIZE) {
			badRequest(
				'BAD_GUARDIANS',
				`recoveryMode "${mode}" requires ${GUARDIAN_SET_SIZE} distinct guardians`
			);
		}
		if (
			!options.allowReplaceGuardians &&
			existing &&
			isGuardianMode(existing.mode) &&
			existing.guardians.length === GUARDIAN_SET_SIZE &&
			!sameGuardianSet(existing.guardians, guardians)
		) {
			badRequest(
				'GUARDIANS_PINNED',
				'This wallet already has a pinned guardian set. Use guardian rotation to move to new guardians.'
			);
		}
		return { mode, guardians, autoApply: false };
	}
	if (input.recoveryGuardians !== undefined) {
		const parsed = validateGuardianSet(input.recoveryGuardians);
		if (parsed.length > 0) {
			badRequest('BAD_GUARDIANS', `recoveryGuardians cannot be configured in "${mode}" mode`);
		}
	}
	return { mode, guardians: [], autoApply: mode === 'peer-storage' ? autoApply : false };
}

export function readRecoveryConfig(value: unknown, legacyImport?: RecoveryImport): RecoveryConfig {
	if (value === undefined) {
		return {
			mode: 'peer-storage',
			guardians: [],
			autoApply: legacyImport?.autoApply === true
		};
	}
	if (!value || typeof value !== 'object') {
		throw new Error('Invalid recovery configuration metadata');
	}
	const raw = value as Record<string, unknown>;
	return normalizeRecoveryConfig({
		recoveryMode: raw.mode,
		recoveryGuardians: raw.guardians,
		recoveryAutoApply: raw.autoApply
	});
}

/** Public view of recovery config: never exposes guardian transport credentials. */
export function publicRecoveryConfig(config: RecoveryConfig): {
	mode: RecoveryMode;
	guardians: string[];
	autoApply: boolean;
} {
	return {
		mode: config.mode,
		guardians: config.guardians.map((g) => `${g.guardianId}@${g.url}`),
		autoApply: config.autoApply
	};
}

export function readRecoveryImport(value: any): RecoveryImport {
	if (value === undefined) return { autoApply: false, complete: false };
	if (
		!value ||
		typeof value.autoApply !== 'boolean' ||
		typeof value.complete !== 'boolean' ||
		(value.complete && !value.autoApply)
	)
		throw new Error('Invalid recovery import metadata');
	return { autoApply: value.autoApply, complete: value.complete };
}

export function validateRecoveryImport(body: any): RecoveryConfig {
	if (
		body.recoveryAutoApply !== undefined &&
		typeof body.recoveryAutoApply !== 'boolean'
	)
		badRequest('INVALID_PARAMS', 'recoveryAutoApply must be a boolean');
	if (body.recoveryAutoApply === true && typeof body.mnemonic !== 'string')
		throw Object.assign(new Error('Peer recovery requires an explicit recovery phrase'), {
			code: 'INVALID_MNEMONIC', status: 400
		});
	return normalizeRecoveryConfig({
		recoveryMode: body.recoveryMode,
		recoveryGuardians: body.recoveryGuardians,
		recoveryAutoApply: body.recoveryAutoApply
	});
}

/** These holds supplement the engine's channel recency and writer fences. */
export function recoveryRefusal(node: any, importPending: boolean) {
	const status = node.getRecoverySurfaceStatus();
	if (node.restartRequired || status.state === 'restart-required')
		return { code: 'NODE_RESTART_REQUIRED', message: 'Recovery installed wallet state. Close and reopen the wallet to continue.' };
	if (status.state === 'fenced' || status.node?.fenced || status.node?.gate === 'fenced')
		return { code: 'NODE_FENCED', message: 'This wallet was superseded by another recovery and cannot change channel state.' };
	if (node.resuming || node.restorePending || status.restore?.inProgress ||
		['restore-required', 'restoring'].includes(status.state))
		return { code: 'NODE_RESTORE_PENDING', message: 'Wallet recovery is in progress. Wait for recovery to finish.' };
	if (importPending) {
		if (status.autoApply?.phase === 'refused')
			return { code: 'RECOVERY_UNAVAILABLE', message: 'Peer recovery could not safely restore this wallet. Check recovery status before continuing.' };
		return { code: 'NODE_RESTORE_PENDING', message: 'Waiting for the primary node to return a wallet backup. Check recovery status.' };
	}
	return null;
}

/** A completed native install can outlive a crash before its completion event. */
export function hasInstalledRecovery(node: any): boolean {
	if (node.restorePending) return false;
	return node.getStorage().loadAllChannels().some((row: any) =>
		row.state.restoreRecencyUnproven === true || row.state.dataLossDetected === true
	);
}
