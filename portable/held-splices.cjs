'use strict';

/**
 * A channel held because a splice it had taken in at zero confirmations can no
 * longer confirm: its coins were spent elsewhere (coreyphillips/beignet#2248).
 * The engine names such a channel in GET /channels and GET /balance. Two things
 * it does not say are added here, mirroring chicory-umbrel/server/held-splices.js:
 *
 * The check. From the first to the fifth confirmation of the other spend the
 * engine only refuses new payments over the channel. Its row then reads
 * `htlcUsable: false` with no reason beside it, and the reason is in the action
 * log alone (coreyphillips/beignet#2412). The row gets it as `fundingCheck`.
 *
 * The memory. The engine's receipt of a direct funding says PAID for good, also
 * when the splice it paid into was cancelled, and with the channel closed
 * nothing else says so. The cancelled splices are kept in the wallet volume,
 * and their receipts are marked `cancelled`.
 */

const OVER = new Set(['CLOSED', 'FORCE_CLOSED']);
// What a row says when the channel takes no payments for some other reason.
const REASONS = [
	'fundingConflict',
	'fundingCheck',
	'conversion',
	'auxiliary',
	'fundingUnaccounted',
	'restoreRevokedRisk',
	'restoreRecencyUnproven',
	'reestablishRecencyUnproven',
	'reestablishSecretMissing'
];

/** A channel's fundings, oldest first: each splice spends the output of the one before it. */
const fundingsOf = (row) =>
	[...(row.previousFundingTxids ?? []), row.fundingTxid, row.pendingSpliceTxid].filter(Boolean);

const unexplained = (row) =>
	row.htlcUsable === false &&
	(row.state === 'NORMAL' || (row.state === 'SPLICING' && row.payThroughSplice !== false)) &&
	!(row.ffor && !row.ffor.concurrent) &&
	!REASONS.some((reason) => row[reason]);

/**
 * The checks of `rows` by channel, read from the engine's action log. This is
 * the one place that reads it, and only for a channel that takes no payments
 * without saying why, so an ordinary wallet is asked nothing more. An engine
 * that puts `fundingCheck` on the row itself leaves nothing to do here.
 */
function readFundingChecks(rows, getLogs) {
	const checks = new Map();
	const asked = rows.filter(unexplained);
	if (!asked.length) return checks;
	const entries = getLogs();
	if (!Array.isArray(entries)) return checks;
	for (const row of asked) {
		// Newest first, so the first word on a splice is the last one said.
		const said = new Map();
		for (const { action, data } of entries) {
			if (data?.channelId !== row.channelId || said.has(data.spliceTxid)) continue;
			if (action === 'adopted_conflict_soft') said.set(data.spliceTxid, data);
			if (action === 'adopted_conflict_soft_cleared') said.set(data.spliceTxid, null);
		}
		const spliceTxid = fundingsOf(row).find((txid) => said.get(txid));
		if (!spliceTxid) continue;
		const { conflictTxid, depth } = said.get(spliceTxid);
		checks.set(row.channelId, { spliceTxid, conflictTxid, depth });
	}
	return checks;
}

/** A wallet's cancelled splices, which outlive the channel and the runtime. */
function createHeldSplices({ load, save }) {
	const raw = load();
	const entries = Array.isArray(raw) ? raw.slice() : [];

	const txids = () => {
		const set = new Set();
		for (const { cancelled = [], restored = [] } of entries) {
			for (const txid of cancelled) set.add(txid);
			for (const txid of restored) set.delete(txid);
		}
		return set;
	};

	/**
	 * Takes in the engine's channels: a held splice and what was taken in on top
	 * of it are cancelled, and an open channel that took one in without a hold
	 * shows that it confirmed after all. A splice it still waits for shows nothing.
	 */
	const learn = (rows) => {
		if (!Array.isArray(rows) || !rows.length) return;
		const known = txids();
		const added = [];
		for (const row of rows) {
			const fundings = fundingsOf(row);
			const held = row.fundingConflict?.spliceTxid;
			const at = fundings.indexOf(held);
			const cancelled = held
				? (at < 0 ? [held] : fundings.slice(at)).filter((txid) => !known.has(txid))
				: [];
			const restored =
				held || OVER.has(row.state)
					? []
					: fundings.filter((txid) => txid !== row.pendingSpliceTxid && known.has(txid));
			if (cancelled.length || restored.length) {
				for (const txid of cancelled) known.add(txid);
				for (const txid of restored) known.delete(txid);
				added.push({
					timestamp: Date.now(),
					channelId: row.channelId,
					...(held ? { cancelled } : { restored })
				});
			}
		}
		if (added.length) {
			save(entries.concat(added));
			entries.push(...added);
		}
	};

	return { txids, learn };
}

module.exports = { createHeldSplices, readFundingChecks };
