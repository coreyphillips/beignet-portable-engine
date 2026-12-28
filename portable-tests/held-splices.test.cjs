const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createHeldSplices, readFundingChecks } = require('../portable/held-splices.cjs');
const { sendRoutes } = require('../portable/send-routes.cjs');

const failure = (code, message, status = 400) => {
	throw Object.assign(new Error(message), { code, status });
};

test('readFundingChecks queries the action log only for unexplained unusable channels', () => {
	let reads = 0;
	const ordinary = [{ channelId: 'ch1', state: 'NORMAL', htlcUsable: true, fundingTxid: 'aa'.repeat(32) }];
	assert.equal(readFundingChecks(ordinary, () => { reads++; return []; }).size, 0);
	assert.equal(reads, 0);

	const alreadyHeld = [{
		channelId: 'ch2', state: 'NORMAL', htlcUsable: false,
		fundingTxid: 'bb'.repeat(32), fundingConflict: { spliceTxid: 'bb'.repeat(32) }
	}];
	assert.equal(readFundingChecks(alreadyHeld, () => { reads++; return []; }).size, 0);
	assert.equal(reads, 0);

	const checking = [{ channelId: 'ch3', state: 'NORMAL', htlcUsable: false, fundingTxid: 'cc'.repeat(32) }];
	const logs = [
		{ action: 'adopted_conflict_soft', data: { channelId: 'ch3', spliceTxid: 'cc'.repeat(32), conflictTxid: 'dd'.repeat(32), depth: 2 } },
		{ action: 'adopted_conflict_soft', data: { channelId: 'ch3', spliceTxid: 'cc'.repeat(32), conflictTxid: 'dd'.repeat(32), depth: 1 } }
	];
	const found = readFundingChecks(checking, () => { reads++; return logs; });
	assert.equal(reads, 1);
	assert.deepEqual(found.get('ch3'), { spliceTxid: 'cc'.repeat(32), conflictTxid: 'dd'.repeat(32), depth: 2 });

	const cleared = [
		{ action: 'adopted_conflict_soft_cleared', data: { channelId: 'ch3', spliceTxid: 'cc'.repeat(32) } },
		...logs
	];
	assert.equal(readFundingChecks(checking, () => cleared).size, 0);
});

test('held splices persist cancelled txids across channel close and clear on reorg recovery', () => {
	let stored = [];
	const store = () => createHeldSplices({ load: () => stored, save: (entries) => { stored = JSON.parse(JSON.stringify(entries)); } });

	const first = store();
	const tx1 = '11'.repeat(32);
	const tx2 = '22'.repeat(32);
	const tx3 = '33'.repeat(32);
	first.learn([{
		channelId: 'ch1',
		state: 'NORMAL',
		previousFundingTxids: [tx1, tx2],
		fundingTxid: tx3,
		fundingConflict: { spliceTxid: tx2, conflictTxid: 'ff'.repeat(32), depth: 6 }
	}]);
	assert.deepEqual([...first.txids()].sort(), [tx2, tx3]);

	// Survives reload and closed channel rows.
	const second = store();
	second.learn([{ channelId: 'ch1', state: 'FORCE_CLOSED', previousFundingTxids: [tx1, tx2], fundingTxid: tx3 }]);
	assert.deepEqual([...second.txids()].sort(), [tx2, tx3]);

	// Reorg restores the splices when the open channel carries them without fundingConflict.
	second.learn([{ channelId: 'ch1', state: 'NORMAL', previousFundingTxids: [tx1, tx2], fundingTxid: tx3 }]);
	assert.deepEqual([...second.txids()], []);
	assert.deepEqual([...store().txids()], []);
});

test('a failed save does not poison in-memory held splices and retries on the next learn', () => {
	let fail = true;
	let persisted = [];
	const splices = createHeldSplices({
		load: () => persisted,
		save: (entries) => {
			if (fail) throw new Error('disk full');
			persisted = JSON.parse(JSON.stringify(entries));
		}
	});
	const row = {
		channelId: 'ch1',
		state: 'NORMAL',
		fundingTxid: 'aa'.repeat(32),
		fundingConflict: { spliceTxid: 'aa'.repeat(32), conflictTxid: 'bb'.repeat(32), depth: 6 }
	};
	assert.throws(() => splices.learn([row]), /disk full/);
	assert.deepEqual([...splices.txids()], []);
	fail = false;
	splices.learn([row]);
	assert.deepEqual([...splices.txids()], ['aa'.repeat(32)]);
	assert.equal(persisted.length, 1);
});

test('forceclose and earlier-signature routes forward strictly and map engine refusals', async () => {
	const calls = [];
	const api = sendRoutes({
		node: {
			forceCloseChannel: (id, ack) => {
				calls.push(['force', id, ack]);
				return id === 'ok'
					? { ok: true, commitmentTxid: 'aa'.repeat(32) }
					: { ok: false, error: 'earlier funding cannot close safely' };
			},
			exportEarlierSignature: (id) => ({ channelId: id, version: 1 }),
			importEarlierSignature: async (id, file, op) => ({ imported: true, id, file, op })
		},
		channelsWithFunding: (rows) => rows,
		failure
	});

	assert.throws(() => api['POST /channel/forceclose']({}), (e) => e.code === 'INVALID_PARAMS');
	assert.deepEqual(
		api['POST /channel/forceclose']({ channelId: 'ok', acceptStaleStateRisk: 'true' }),
		{ forceClosed: true, commitmentTxid: 'aa'.repeat(32) }
	);
	assert.deepEqual(calls[0], ['force', 'ok', false]);
	assert.throws(
		() => api['POST /channel/forceclose']({ channelId: 'blocked', acceptStaleStateRisk: true }),
		(e) => e.code === 'FORCE_CLOSE_FAILED' && /earlier funding/.test(e.message)
	);
	assert.deepEqual(calls[1], ['force', 'blocked', true]);

	assert.deepEqual(api['POST /channel/export-earlier-signature']({ channelId: 'ch1' }), { channelId: 'ch1', version: 1 });
	assert.deepEqual(
		await api['POST /channel/import-earlier-signature']({ channelId: 'ch1', file: { a: 1 }, earlierFundingSatoshis: 100000 }),
		{ imported: true, id: 'ch1', file: { a: 1 }, op: { earlierFundingSatoshis: 100000 } }
	);
});
