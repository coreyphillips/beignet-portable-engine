# Portable engine validation, 2026-12-28 addendum for 0.47.11

The fork tracks Beignet **0.47.11** at `1e8800914d1b6f5f1e43bf3952847de289c0201b`, npm's `gitHead` for the release. This addendum supersedes the baseline statement of the 2026-11-15 addendum below. Superseded backports (`commitment-builder.ts` upstream #2296, `composite-splice-engine.ts` and `spliceQuote` upstream #2162, `zero-conf.ts`, `cli/types.ts`) were dropped; four files (`channel-manager.ts`, `lightning-node.ts`, `restore-driver.ts`, `sqlite-storage.ts`) were merged by hand; `portable/held-splices.cjs` and held-channel close/signature routes were added; and asset conversion and asset/profile options are pinned off in `portable/runtime.ts`. See `PATCHES.md`.

All on Node 24.22.1:
- `npm test`: 367 of 367 pass, including the new `held-splices.test.cjs` and `no-asset-options.test.cjs` suites.
- `npm run check:types` passes, and `npm audit --omit=dev` reports 0 vulnerabilities.
- `npm run build` prints no esbuild warnings. The built bundle reports `0.47.11-portable`:
  - `dist/portable.cjs`: 10,763,143 bytes (up from 7,737,630 bytes at `5e9bbfa`, +3,025,513 bytes / +39.1%).
  - `dist/portable.mjs`: 10,762,710 bytes.
- The published `beignet@0.47.11` tarball matches npm's integrity hash (`sha512-juR5PTDW...SEdDrA==`) and its `dist/` is byte-identical to a clean local build of `1e880091`.
- Upstream's TypeScript compiler (`tsc --noEmit`) with this fork's `src/` in place of upstream's `src/` reports 0 errors.
- Upstream's offline suites ran in an upstream `1e880091` tree with this fork's `src/` in place of its own:
  - `test:cli`: 3,131 passing, 4 failing (2 expected `asset-goldens.test.ts` cases where the fork defaults `isPrivate: true`, plus 1 `porch-relay.test.ts` 2s timer timeout and 1 `payment-queue-restart.test.ts` case).
  - Targeted `#2248` and Lightning tests (`*conflict*`, `commitment-builder*`, `onion*`, `peer-pong-timeout*`, `invoice*`): 614 of 614 pass.
- Live regtest scripts ran against the Docker `bitcoin`, `electrum` and `cln` containers, with the published `beignet@0.47.11` primary, wallet-core `169406b`, and a stand-in byte relay:
  - Upgrade, downgrade, and cancelled-deposit check (`0.41.0` -> `0.47.11` -> `0.41.0` -> `0.47.11`): wallet name (`Chicory Phone 🍩`), channel, balance, payments, and open receive request survived the upgrade; going back to `0.41.0` opened the schema-21 database and paid cleanly; a cancelled 0-conf splice-in deposit (`59,253` sats on a `99,500`-sat channel) moved through `checking` (1 conf) to `held` (6 confs) with `heldSats: 99500`, persisted across restart, force closed on the earlier funding, and swept `99,137` sats back after 146 blocks with the hold cleared.
  - `test:regtest`: all checks pass (BOLT8 relay, unified receive, outbound route, capped send, external splice + restart + chain proof, stranger direct funding unpaired splice).
  - `test:regtest:channelize`: all checks pass.
  - `test:regtest:send-max`: all cases pass (including `cln`).
  - `test:regtest:porch`: all checks pass.

Not run: the full upstream `test:lightning` suite (~10,600+ tests), the FFOR live suites (`regtest-ffor.cjs` and its worker/native variants), Tor-mode routing, and a phone/emulator build of this bundle (covered in Chicory's release PR).

# Portable engine validation, 2026-11-15 addendum for 0.41.0

The fork tracks Beignet **0.41.0** at `fbdd109ec47f7e479cc6cae9cdf9c69c1d132465`, npm's `gitHead` for the release. That is the version bump #2091, whose `src/` is the same as the merge of #2090, `c70bffb0`. This addendum supersedes the baseline statement of the 0.38.4 addendum below. Six hunks were merged by hand and one hunk is new (`decode.ts`, for saved receive requests); see `PATCHES.md`.

All on Node 24.22.1:
- `npm test`: 315 of 315 pass, the new saved-request case among them. With the `decode.ts` hunk switched off that case fails.
- `npm run check:types` passes, and `npm audit` reports no advisory.
- A full `tsc --noEmit -p .` reports 22 errors: the 0.38.4 tree's 21 and one more in `iroh-node.ts`, which the fork does not bundle.
- The built bundle reports `0.41.0-portable` and is 7,666,847 bytes. The build prints no esbuild warnings.
- The published `beignet@0.41.0` tarball matches npm's integrity hash (`sha512-Kioby+0i...pKwYbQ==`) and is byte-identical to `npm pack` of a fresh clone of `fbdd109e` after `npm ci && npm run build`, the tarball the live suites below ran.
- Upstream's offline suites ran in an upstream `fbdd109e` tree with this fork's `src/` in place of its own, after `npm run build`:
  - `test:cli` passes, 2,712 tests, as pristine 0.41.0 does.
  - `test:lightning` runs 10,593 passing and 28 failing: the 19 known failures listed in `PATCHES.md`, #2090's new forward test on the same fixture as the 13 known forwarding tests, and the eight #2055 upgrade tests that expect upstream's step-by-step migration commits where the fork rolls a failed upgrade back whole.
- The live regtest scripts ran against the Docker `bitcoin`, `electrum` and `cln` containers, with a 0.41.0 primary (the tarball packed from the publish clone of `fbdd109e`, installed with `npm install --omit=dev`), wallet-core `190854c` and a stand-in byte relay:
  - `test:regtest:porch`: all pass. A 0.41.0 node waits at its own Porch relay; the device connects by the link through the adapter (the `ws` branch guard), pays both ways, reconnects by itself after a relay restart and after its own restart, and holds a Porch primary beside a TCP one.
  - `test:regtest`: 13 checks pass, the stranger's direct funding as an unpaired splice among them.
  - `test:regtest:send-max`: 73 checks pass, the `cln` case included.
  - `test:regtest:channelize`: 19 checks pass.

Not run: the FFOR live suites (`regtest-ffor.cjs` and its worker and native variants), a phone or emulator build of the bundle (Chicory's release round covers that), and Tor-mode routing.

# Portable engine validation, 2026-11-10 addendum for 0.38.4

The fork tracks Beignet **0.38.4** at `5970f941a067b252e19214db47971260c93dcd95`, npm's `gitHead` for the release. That is the version bump #1979, whose `src/` is the same as the merge of #1977, `b346727f`. This addendum supersedes the baseline statement of the 0.38.1 addendum below. The patch reapplies with every hunk at its recorded line and no hand merge (see `PATCHES.md`).

All on Node 24.22.1:
- `npm test`: 267 of 267 pass.
- `npm run check:types` passes, and `npm audit` reports no advisory.
- A full `tsc --noEmit -p .` reports 21 errors, the same as the 0.38.1 tree.
- The built bundle reports `0.38.4-portable` and is 7,552,456 bytes. The build prints no esbuild warnings.
- The published `beignet@0.38.4` tarball matches npm's integrity hash (`sha512-arCoqiXB...qGFIUew==`), and its `dist/` and `package.json` are identical to a clean build of `5970f941`.
- Upstream's offline suites ran in an upstream `5970f941` tree with this fork's `src/` in place of its own, after `npm run build`:
  - `test:cli` passes, 2,559 tests.
  - `test:lightning` runs 10,175 passing and 19 failing: the 19 known failures listed in `PATCHES.md`. The three new pong deadline cases pass.
  - The isolated watch-only and PSBT suites (the ones upstream's CI runs apart from live Electrum) pass, 326 tests.
- Upstream's CI ran its on-chain regtest suites on bitcoinjs-lib 6.1.10 (#1978) and on the pong deadline change (#1977), both green before they merged.

Not run:
- The live regtest scripts (`regtest.cjs`, `regtest-channelize.cjs`, `regtest-send-max.cjs`, `regtest-ffor.cjs`): the stand-in byte relay the earlier runs used is no longer on this machine. The change that touches live connections, the pong deadline, is covered by its own cases above and by upstream's CI.

# Portable engine validation, 2026-11-07 addendum for 0.38.1

The fork tracks Beignet **0.38.1** at `79c6848f9d99f37881d31ea80db82b8b1178bc03`, npm's `gitHead` for the release. That is the version bump #1970, whose `src/` is the same as the merge of #1969, `bb79d9b7`. This addendum supersedes the baseline statement of the 0.38.0 addendum below; the rest of that addendum still holds, since the one upstream change is confined to `estimatePayment`.

All on Node 24.22.1:
- `npm test`: 267 of 267 pass (the 0.38.0 figure predates fork #60 and #61).
- `npm run check:types` passes, and `npm audit` reports no advisory.
- The built bundle reports `0.38.1-portable` and is 7,550,106 bytes. The build prints no esbuild warnings.
- The published `beignet@0.38.1` tarball matches npm's integrity hash, and its `dist/` and `package.json` are identical to a clean build of `79c6848f`.
- Upstream's offline suites for the change ran in an upstream `79c6848f` tree with this fork's `src/` in place of its own: `mpp-sending`, `payment-intelligence`, `mpp` and `pay-invoice-max-fee-msat`, 71 passing, the three new estimate cases among them.

Not run:
- The full `test:cli` and `test:lightning` runs, and the live regtest scripts: the change is one function of the payment estimate, which the suites above cover, and nothing in `portable/` moved.

# Portable engine validation, 2026-11-05 addendum for 0.38.0

The fork tracks Beignet **0.38.0** at `954d034b13f57b38297406dd0d30dddc1208b192`, npm's `gitHead` for the release. That is the version bump #1968, whose `src/` is the same as #1967's commit `c1288be0`. This addendum supersedes the baseline statement of the 0.37.0 addendum below. The patch reapplies with every hunk in place and no hand merge (see `PATCHES.md`).

All on Node 24.22.1:
- `npm test`: 232 of 232 pass.
- `npm run check:types` passes, and `npm audit` reports no advisory.
- A full `tsc --noEmit -p .` reports 21 errors, the same as the 0.37.0 tree.
- The built bundle reports `0.38.0-portable` and is 7,518,861 bytes. The build prints no esbuild warnings.
- The published `beignet@0.38.0` tarball matches npm's integrity hash (`sha512-f/TujKsM...KmIJatA==`), and its `dist/` and `package.json` are identical to a clean build of `954d034b`.
- Upstream's offline suites ran in an upstream `954d034b` tree with this fork's `src/` in place of its own:
  - `test:cli` passes, 2,555 tests.
  - `test:lightning` runs 10,164 passing and 19 failing: the 19 known failures listed in `PATCHES.md`.
- The live scripts ran against a regtest Bitcoin Core 31.0 (`txindex=1`) and electrs pair in Docker. The primary was the published `beignet@0.38.0` package, unpacked, with `npm install --omit=dev`. The shared client was wallet-core `d1d83e2`, which is `fdbe9dc` (what Chicory pins) plus #46. The relay was a stand-in byte relay. Both sat beside a scratch copy of this tree, whose scripts were pointed at that pair's Electrum port and `bitcoin-cli`.
  - `scripts/regtest.cjs` exits 0 with all 13 steps reporting PASS.
  - `scripts/regtest-channelize.cjs` exits 0 with 19 checks reporting PASS.
  - `scripts/regtest-send-max.cjs` exits 0 with the six cases other than `cln` passing, 69 PASS lines.
  - `scripts/regtest-ffor.cjs` exits 0 with all 17 checks reporting PASS, in 3 of 3 runs. The DISCONNECT race of the 0.37.0 runs did not occur.
- A scratch script checked #1967 on the phone path. Bitcoin Core paid a device wallet, the device listed the payment unconfirmed, and `bumpfee` replaced it.
  - `GET /transactions`, read through `runtime.request`, then listed the replaced txid with `dropped: true` and the replacement without it.
  - Wallet-core's `snapshot()` showed the replaced payment as `failed` and the replacement as `pending`.
  - Once a block confirmed the replacement, the replaced row was still `dropped: true`.

Not run:
- The `cln` case of `regtest-send-max.cjs`: the local Core Lightning container follows a different bitcoind.
- `smoke-regtest.cjs`: it dials a fixed Core Lightning identity (`028c6651...`) that is not on this chain.
- `regtest-ffor-worker.cjs`, `regtest-ffor-native.cjs`, and a start of the production app on a device.

# Portable engine validation, 2026-11-04 addendum for 0.37.0

The fork tracks Beignet **0.37.0** at `0512b5f6271fd1d56f821abdae14b6e23a4b5878`, npm's `gitHead` for the release. That is the version bump #1964, whose `src/` is the same as #1963's merge `f0c1f03b`. This addendum supersedes the baseline statement of the 0.36.1 addendum below. Two hunks were merged by hand, on context upstream rewrote, and the diagnostic hook gains `peer:warning` and `htlc:forward-refused` (see `PATCHES.md`).

All on Node 24.22.1:
- `npm test`: 232 of 232 pass. That is the 0.36.1 tree's 230 plus the two new `peer-diagnostics` tests.
- `npm run check:types` passes, and `npm audit` reports no advisory.
- A full `tsc --noEmit -p .` reports 21 errors, in the same files as the 0.36.1 tree.
- The built bundle reports `0.37.0-portable` and is 7,518,356 bytes. The build prints no esbuild warnings.
- The published `beignet@0.37.0` tarball matches npm's integrity hash (`sha512-nenG94Go...08KOA==`), and its `dist/` and `package.json` are identical to a clean build of `0512b5f6`.
- Upstream's offline suites ran in an upstream `0512b5f6` tree with this fork's `src/` in place of its own:
  - `test:cli` passes, 2,551 tests.
  - `test:lightning` runs 10,163 passing and 20 failing: the 19 known failures listed in `PATCHES.md`, and one timing test that passes alone.
- The live scripts ran against the local Bitcoin and Electrum containers. The primary was the published `beignet@0.37.0` package, unpacked, with `npm install --omit=dev`. The shared client was wallet-core `fdbe9dc`, which Chicory 0.7.12 ships. The relay was a stand-in byte relay. Both sat beside a scratch copy of this tree.
  - `scripts/regtest.cjs` exits 0 with all 13 steps reporting PASS.
  - `scripts/regtest-channelize.cjs` exits 0 with 19 checks reporting PASS.
  - `scripts/regtest-send-max.cjs` exits 0 with every case passing, 73 PASS lines. That includes the `cln` case, against the local Core Lightning v26.06.1 on port 19846.
  - `scripts/regtest-ffor.cjs` exits 0 with all 17 checks reporting PASS, but in only 2 of 7 runs: one with wallet-core `fdbe9dc` (of 5) and one with `9151e30` (of 2).
    - In the other five runs, the first concurrent epoch (`receive()` in offline mode) ended ABORTED with reason 6 (DISCONNECT) on both sides before it went ACTIVE. The client answered `RECEIVE_UNAVAILABLE`.
    - The 0.36.1 fork, with a 0.36.1 primary, failed the same way in its one run on this machine. With all 17 passing for 0.36.1 on 2026-10-28, the race predates 0.37.0 and depends on the machine's timing.

Not run:
- `smoke-regtest.cjs`: it dials a fixed Core Lightning identity (`028c6651...`), and the local container is a different node (`0377f2c7...`).
- `regtest-ffor-worker.cjs`, `regtest-ffor-native.cjs`, and a start of the production app on a device.

# Portable engine validation, 2026-10-28 addendum for 0.36.1

The fork tracks Beignet **0.36.1** at `23a52a3e9525d7de993e143919930d60f5260dc4`, npm's `gitHead` for the release (the version bump #1912, whose `src/` is the same as #1911's merge `94f1a3f0`). This addendum supersedes the baseline statement of the 0.36.0 addendum below. The patch reapplies with every hunk in place and no hand merge (see `PATCHES.md`).

All on Node 24.22.1:
- `npm test`: 230 of 230 pass, the same tests as the 0.36.0 tree.
- `npm run check:types` passes, and `npm audit` reports no advisory.
- A full `tsc --noEmit -p .` reports 21 errors, the same as the 0.36.0 tree.
- The built bundle reports `0.36.1-portable` and is 7,361,130 bytes. The build prints no esbuild warnings.
- The published `beignet@0.36.1` tarball matches npm's integrity hash, and its `dist/` is identical to a clean build of `23a52a3e`.
- Upstream's offline suites, run in an upstream `23a52a3e` tree with this fork's `src/` in place of its own: the two test files #1910 and #1911 change pass, 51 tests.
- The live scripts ran against the local Bitcoin and Electrum containers. The primary was the published `beignet@0.36.1` package, unpacked, with `npm install --omit=dev`. The shared client was wallet-core `9151e30` (what Chicory 0.7.9 ships), and the relay the stand-in byte relay, both beside a scratch copy of this tree.
  - `scripts/regtest.cjs` exits 0 with all 13 steps reporting PASS.
  - `scripts/regtest-channelize.cjs` exits 0 with 19 checks reporting PASS.
  - `scripts/regtest-ffor.cjs` exits 0 with all 17 checks reporting PASS.

Not run:
- `regtest-send-max.cjs` and `smoke-regtest.cjs`: 0.36.1 changes nothing on the send path, and no Core Lightning container was running.
- `regtest-ffor-worker.cjs`, `regtest-ffor-native.cjs`, and a start of the production app on a device.

# Portable engine validation, 2026-10-28 addendum for 0.36.0

The fork tracks Beignet **0.36.0** at `14cdfbbdf4638277acfb1d37e7f41880caecd1b0`, npm's `gitHead` for the release (the version bump #1908, whose `src/` is the same as #1907's merge `56a38c82`). This addendum supersedes the baseline statement of the 0.35.1 addendum below. The patch reapplies with every hunk in place and no hand merge (see `PATCHES.md`).

All on Node 24.22.1:
- `npm test`: 230 of 230 pass, the same tests as the 0.35.1 tree.
- `npm run check:types` passes, and `npm audit` reports no advisory.
- A full `tsc --noEmit -p .` reports 21 errors, the same as the 0.35.1 tree.
- The built bundle reports `0.36.0-portable` and is 7,360,379 bytes. The build prints no esbuild warnings.
- The published `beignet@0.36.0` tarball matches npm's integrity hash, and its `dist/` and `package.json` are byte-identical to a clean build of `14cdfbbd`.
- Upstream's offline suites, run in an upstream `14cdfbbd` tree with this fork's `src/` in place of its own:
  - The seven test files #1907 changes or adds pass, 455 tests.
  - `test:lightning`: 10,056 passing and the same 21 failing as the 0.33.0 record.
  - `test:cli`: 2,432 passing and none failing.
- The live scripts ran against the local Bitcoin and Electrum containers. The primary was the published `beignet@0.36.0` package, unpacked, with `npm install --omit=dev`. The shared client was wallet-core `f1cae26`, and the relay the stand-in byte relay, both beside a scratch copy of this tree.
  - `scripts/regtest.cjs` exits 0 with all 13 steps reporting PASS.
  - `scripts/regtest-channelize.cjs` exits 0 with 19 checks reporting PASS.
  - `scripts/regtest-ffor.cjs` exits 0 with all 17 checks reporting PASS.

Not run:
- `regtest-send-max.cjs` and `smoke-regtest.cjs`: 0.36.0 changes nothing on the send path, and no Core Lightning container was running.
- `regtest-ffor-worker.cjs`, `regtest-ffor-native.cjs`, and a start of the production app on a device.

# Portable engine validation, 2026-10-28 addendum for 0.35.1

The fork tracks Beignet **0.35.1** at `b4117016482ccaeec014f055f544b2b8781fde12`, upstream's version bump #1906. Its `src/` is the same as `345f59e1` (#1904, the `v0.35.0` tag). This addendum supersedes the baseline statement of the 0.34.0 addendum below. The patch reapplies with every hunk in place and no hand merge. 0.35.0 is skipped, because its npm tarball carried unreleased modules (see `PATCHES.md`).

All on Node 24.22.1:
- `npm test`: 230 of 230 pass. That is the 0.34.0 tree's 226 plus the four of `portable-tests/peer-diagnostics.test.cjs` (#52).
- `npm run check:types` passes, and `npm audit` reports no advisory.
- A full `tsc --noEmit -p .` reports 21 errors, the same as the 0.34.0 tree.
- The built bundle reports `0.35.1-portable` and is 7,353,290 bytes. The build prints no esbuild warnings.
- The published `beignet@0.35.1` tarball matches npm's integrity hash. Its `dist/` is byte-identical to a local `tsc` build of `345f59e1` (1,053 files), and its `package.json`, README, LICENSE and docs match `b4117016`. npm recorded no `gitHead`, because the package was published from a git worktree.
- Upstream's offline suites, run in an upstream `b4117016` tree with this fork's `src/` in place of its own:
  - The four test files 0.35.1's PRs change or add (`tests/lightning/errored-channel-backstops`, `disconnect-reason`, `tests/cli/channel-diagnostics-stale-wrap`, `beignet-node`) pass, 177 tests.
  - `test:lightning`: 10,025 passing and 21 failing. The failures are the 0.33.0 record's 21: four `agent-review` tests that expect a public channel, two `doc-tables` README checks, `comment-paths` (this tree is not a git checkout), the thirteen forwarding and policy tests whose fixtures write SCID aliases behind the private-channel index, and mocha's BigInt serialization error reporting one of those.
  - `test:cli`: 2,431 passing and none failing.
  - `test:api` fails on `beignet-lightning.txt` only. The fork's own patch adds `IDfReceiverDeps.newFundingRefused` and makes `IDirectFundingPolicy.liquidityHost` and `liquidityPort` nullable.
- The live scripts ran against the local Bitcoin and Electrum containers. The primary was the published `beignet@0.35.1` package, unpacked, with `npm install --omit=dev`, through `BEIGNET_SOURCE_DIR`. The shared client was wallet-core `f1cae26`, and the relay a stand-in byte relay with the same `createRelay` surface as `beignet-relay`. The scripts ran from a scratch copy of this tree with those two beside it.
  - `scripts/regtest.cjs` exits 0 with all 13 steps reporting PASS.
  - `scripts/regtest-channelize.cjs` exits 0 with 19 checks reporting PASS.
  - `scripts/regtest-ffor.cjs` exits 0 with all 17 checks reporting PASS.
  - `scripts/regtest-send-max.cjs` passes the six cases that need no Core Lightning (jit, the three address types, unconfirmed address and phone), with 69 PASS lines.

Not run:
- `regtest-send-max.cjs`'s `cln` case and `scripts/smoke-regtest.cjs`: no Core Lightning container was running on this machine.
- `scripts/regtest-ffor-worker.cjs` and `scripts/regtest-ffor-native.cjs`: no `beignet-web` checkout or emulator was set up.
- A start of the production app on a device.

# Portable engine validation, 2026-10-27 addendum for 0.34.0

The fork tracks Beignet **0.34.0** at `1e398e97ac121dd31d011bfd279509e8bef53472`, npm's `gitHead` for the release (the merge of #1900, after the version bump #1895). This addendum supersedes the baseline statement of the 0.33.0 addendum below. The patch reapplies with every hunk in place, no hand merge, and the runtime gains `GET /direct-funding/received` (see `PATCHES.md`).

- `npm test`: 226 of 226 pass on Node 24.22.1 and on 24.19.0, the same tests as the 0.33.0 tree.
- `npm run check:types` passes.
- A full `tsc --noEmit -p .` reports 21 errors, the same as the 0.33.0 tree.
- The built bundle reports `0.34.0-portable` and is 7,351,917 bytes. The build prints no esbuild warnings.
- The published `beignet@0.34.0` tarball matches npm's integrity hash, and its `dist/` is byte-identical to a local `tsc` build of `1e398e97` (1,053 files).
- Upstream's offline suites, run on Node 24.19.0 in an upstream `1e398e97` tree with this fork's `src/` in place of its own:
  - The nine test files outside the eclair interop tier that 0.34.0 changes or adds (`tests/cli/agent-phase4`, `balance-visibility`, `webhooks`, `tests/lightning/channel-list-pre-reestablish`, `direct-funding-receiver`, `direct-funding-requests`, `disconnect-reason`, `resolve-node-config`, `splice-input-conflict`) pass, 383 tests.
  - `test:lightning`: 10,024 passing and 20 failing. The 20 are the 0.33.0 record's 21 without `comment-paths.test.ts`, which passes here because this tree is a git worktree: four `agent-review` tests that expect a public channel, two `doc-tables` README checks, the thirteen forwarding and policy tests whose fixtures write SCID aliases behind the private-channel index (see `PATCHES.md`), and mocha's BigInt serialization error reporting one of those.
  - A first run of `test:lightning` also failed `own-channel-gossip-index.test.ts`'s "holds a channel peer's unknown private updates", counting 501 channel state reads where it expects 500. The test counts every `Channel.prototype.getFullState` call in its process, so a channel another file left behind in the same parallel worker adds to it. It passes alone five times out of five, after each of the five failing forwarding files in one process, and in the second full run.
  - `test:cli`: 2,428 passing and none failing.
- The live scripts ran on Node 24.19.0 against the local Bitcoin, Electrum and CLN containers. The primary was upstream `1e398e97`'s `dist/`, byte-identical to the published package's, through `BEIGNET_SOURCE_DIR`. The relay was the sibling `beignet-relay` checkout, and the shared client wallet-core `f1cae26`.
  - `scripts/regtest.cjs` exits 0 with all 13 steps reporting PASS.
  - `scripts/regtest-send-max.cjs` passes all seven cases, with 73 PASS lines: jit, the three address types, unconfirmed address, phone and, for the first time, cln (its retained balance is explained as the 1,938-sat reserve).
  - `scripts/regtest-channelize.cjs` exits 0 with 19 checks reporting PASS. The new one: after a stranger's direct funding of a unified request locks, the recipient's `GET /direct-funding/received` lists it as `PAID` for 15,000 sats, and wallet-core reads the request as completed by direct funding, with a completed received row.
  - `scripts/regtest-ffor.cjs` and `scripts/regtest-ffor-worker.cjs` (`beignet-web` `57449f6`) each exit 0 with all 17 checks reporting PASS.
  - `scripts/smoke-regtest.cjs` exits 0, its onion-routed handshake, invoice and identity restored across a full engine restart. It had not run on this machine before.

Not run: `scripts/regtest-ffor-native.cjs` (no emulator was started) and a start of the production app on a device.

# Portable engine validation, 2026-10-26 addendum for 0.33.0

The fork tracks Beignet **0.33.0** at `b0b65167f94c652727b8a0b4b68541840ab7ae02`, npm's `gitHead` for the release. Its `src/` is the same as `c0a79ca3` (#1888): the version bump changes only `package.json` and `package-lock.json`. This addendum supersedes the baseline statement of the 0.32.1 addendum below. The patch reapplies with every hunk in place, no hand merge and no portable change (see `PATCHES.md`).

All on Node 24.22.1:
- `npm test`: 226 of 226 pass, the same tests as the 0.32.1 tree.
- `npm run check:types` passes.
- A full `tsc --noEmit -p .` reports 21 errors, up from the 0.32.1 tree's 19. The two new ones are `Buffer<ArrayBufferLike>` argument type errors (TS2345) in `src/lightning/message/channel-update.ts`, a kind the baseline already had, in a file the fork does not patch. The other 19 are the same by file and message.
- The built bundle reports `0.33.0-portable` and is 7,327,543 bytes. The build prints no esbuild warnings.
- The published `beignet@0.33.0` tarball matches npm's integrity hash, and its `dist/` is byte-identical to a local `tsc` build of `b0b65167`.
- Upstream's offline suites, run in an upstream `b0b65167` tree with this fork's `src/` in place of its own:
  - The seven test files 0.33.0 adds (`tests/cli/old-address-notification-requests`, `payment-queue-history`, `refresh-data-copies`, `tests/lightning/feature-bit-collisions`, `jit-skim-receive-amount`, `recovery-guardian-frame-reads`, `startup-history-batches`) pass, 62 tests.
  - `test:lightning`: 9994 passing and 21 failing. `test:cli`: 2427 passing and none failing (the `daemon-http-limits` connection cap now passes under the parallel run, #1888).
  - The 21 break down as follows:
    - Four in `agent-review.test.ts` expect a channel the node opens to be public: the three the 0.32.1 fork failed, plus `isPrivate=false for announced channels`, the same expectation. The fork keeps a wallet's new channels private.
    - Two are `doc-tables.test.ts` README checks, which the fork's added options make stale.
    - One is `comment-paths.test.ts`, which runs `git ls-files` and so fails in any tree that is not a git checkout.
    - Thirteen are in `channel-policy`, `forwarding-history`, `forward-fail-deferral`, `forward-fail-replay` and `forward-fulfill-replay`. Pristine 0.33.0 passes all 64 tests of those five files in the same tree, as did the 0.32.1 fork. Their fixtures write SCID aliases into channel state after the channel is ready; the fork's private channels send their policy at ready (#1880), which caches the channel-by-SCID index before that write (see `PATCHES.md`). Reverting either of the fork's two private-channel hunks makes them pass; the engine's own alias assignment bumps the index, so the phone does not meet this.
    - The one "Uncaught error outside test suite" is mocha's parallel worker failing to serialize a BigInt inside one of those thirteen failure reports (`workerpool` IPC), not a test.
- `scripts/regtest.cjs` exits 0 with all 13 steps reporting PASS.
  - It ran against the local Bitcoin and Electrum containers, with the primary the published `beignet@0.33.0` package through `BEIGNET_SOURCE_DIR`.
  - The relay was a local stand-in for `beignet-relay`: a WebSocket byte relay with the same `beignet.v1` and `auth.<token>` handshake and fixed `/electrum` and `/peer` upstreams. The shared client was wallet-core `cc544e6`, the commit Chicory pins.
- `scripts/regtest-send-max.cjs` passes all six cases asked of it against the same primary, with 69 PASS lines: jit, the three address types, unconfirmed address and phone.

Later on 2026-10-26 the remaining live scripts ran against the same primary (`beignet@0.33.0` through `BEIGNET_SOURCE_DIR`), the same containers and stand-in relay, and wallet-core `cc544e6`:
- `scripts/regtest-channelize.cjs` exits 0 with all 18 checks reporting PASS: a confirmed deposit splices into the home channel and raises the sendable balance, a stranger's direct funding of a unified request lands as an unpaired splice in one transaction, and a confirmed deposit into a wallet with no channel opens one that becomes usable once its funding confirms.
- `scripts/regtest-ffor.cjs` exits 0 with all 17 checks reporting PASS. The balances match the concurrent receive record in `FFOR-VALIDATION.md`: 121,000 sats total and 116,000 available after each of the two cold starts, then 147,000 and 142,000 with the 17,000-sat unknown reservation retained in DRAINING.
- `scripts/regtest-ffor-worker.cjs` exits 0 with the same 17 checks, running the production web worker (`beignet-web` `57449f6`, `lib/local/wallet.worker.mjs`) bundled against this engine's `dist/` in three encrypted worker-thread realms.
- `scripts/regtest-ffor-native.cjs`, with Chicory 0.7.5's `native-tests/OfflineReceive.tsx` built as `com.chicory.offlinereceivetest` on an arm64 Android 16 (API 36) emulator over native TCP, passes the first 14 checks (funding, the automatic book, both cold starts, the manual two-voucher book and its close) and fails the 15th in three of four runs: the 17,000-sat offline receive requested right after the manual book's close is refused with `RECEIVE_UNAVAILABLE`, "Your node could not prepare this payment request." Both sides then hold that fresh epoch as ABORTED with abort reason 6 (DISCONNECT), never activated, while the channel is idle with inbound capacity to spare and the primary lists the phone as a ready peer again. The one run that passed all 17 checks made four status calls between the close and the new quote. Chicory 0.7.4 on the 0.32.1 engine against a 0.32.1 primary fails the same check the same way, so this is a pre-existing timing race on the native transport path and not a 0.33.0 change; upstream's FFOR code differs between the two releases only in the feature-bit numbers.

Not run: the `cln` send-max case and `smoke-regtest.cjs` (this machine has no CLN on 19846), and a start of the production app on a device.

# Portable engine validation, 2026-10-23 addendum for 0.32.1

The fork tracks Beignet **0.32.1** at `daed636187e42bfbd156e5f5b74fda9c7a6379cd`, npm's `gitHead` for the release. Its `src/` is the same as `82c9170d` (#1848), the source of 0.32.0, whose published `gitHead` is `33f5e8eb`. 0.32.1 adds only #1851, which moves the `@noble/hashes` and `@noble/secp256k1` pins. This addendum supersedes the baseline statement of the 0.31.1 addendum below. The patch reapplies with 14 hunks merged by hand, one rework and three portable changes. The tree's change is upstream's own, line for line, apart from those (see `PATCHES.md`).

All on Node 24.22.1:
- `npm test`: 225 of 225 pass. That is the 224 before plus one new test: the engine's crypto provider running over `portable/crypto.ts`.
  - Without the ChaCha20 `final()` fix, that test fails with `The platform's chacha20 failed its self-test`, and the ChaCha20 stream test with `Cipher already finalized`.
  - Without `portable/better-sqlite3.ts`, all eight `sqlite-surface` tests fail.
  - Without the test persistence, all twelve `private-home-channel` tests fail.
- `npm run check:types` passes.
- A full `tsc --noEmit -p .` reports 19 errors, down from the 0.31.1 tree's 27.
  - Ten are gone: the transport typing errors in `peer.ts`, `peer-manager.ts`, `websocket-server.ts` and `beignet-node.ts`, which upstream's `IDuplexTransport.write` widening (#1836) fixes.
  - Two are new, of kinds the baseline already had: a `Buffer<ArrayBufferLike>` assignment in `src/lightning/onion/construct.ts`, and the missing better-sqlite3 types in the new `src/lightning/storage/sqlite-binding.ts`. Neither file is patched.
- The built bundle reports `0.32.1-portable`. The build prints no esbuild warnings (the 0.31.1 tree's eight are gone with upstream's lazy `require` calls).
- The published `beignet@0.32.1` tarball matches npm's integrity hash, and its `dist/` is byte-identical to a local `tsc` build of `daed6361`.
- Upstream's offline suites, run in an upstream `82c9170d` tree with this fork's `src/` in place of its own:
  - `test:lightning`: 9941 passing and 6 failing.
  - `test:cli`: 2374 passing and 1 failing.
  - Rerun alone, pristine upstream passes the six that can run outside a git checkout. They break down as follows:
    - Three in `agent-review.test.ts` expect a channel the node opens to be public. The fork keeps a wallet's new channels private, and the 0.31.1 fork fails the same three.
    - Two are `doc-tables.test.ts` README checks, which the fork's added options make stale.
    - One is `comment-paths.test.ts`, which runs `git ls-files` and so fails in any tree that is not a git checkout. It passes in upstream's CI.
    - One is `daemon-http-limits.test.ts`, which timed out under the parallel run and passes alone.
- `scripts/regtest.cjs` exits 0 with all 13 steps reporting PASS.
  - It ran against the local Bitcoin and Electrum containers, with the primary built from upstream `33f5e8eb` through `BEIGNET_SOURCE_DIR` and `@noble/hashes` 1.8.0 and `@noble/secp256k1` 1.7.2 installed.
  - The relay was a local stand-in for `beignet-relay`: a WebSocket byte relay with the same `beignet.v1` and `auth.<token>` handshake and fixed `/electrum` and `/peer` upstreams. The shared client was wallet-core `cc544e6`, the commit Chicory pins.
- `scripts/regtest-send-max.cjs` passes six of its seven cases against the same primary, with 69 PASS lines: jit, the three address types, unconfirmed address and phone.

Not run: the `cln` send-max case, `smoke-regtest.cjs`, `test:regtest:channelize` and the FFOR regtests (this machine has no CLN on 19846), and a device start.

# Portable engine validation, 2026-10-21 addendum for 0.31.1

The fork tracks Beignet **0.31.1** at `04a2d925b720540a433aebb1dd4f28d6de69a8e0`, npm's `gitHead` for the release. Its `src/` is the same as `514d5680` (#1784), two commits after 0.31.0, whose published `gitHead` is `9288fa9a`. This addendum supersedes the baseline statement of the 0.31.0 addendum below; the rest of that addendum still describes the code this resync did not touch. The patch reapplies with no rejection, fuzz or offset, and the tree's change is upstream's own, line for line (see `PATCHES.md`).

All on Node 24.22.1:
- `npm test`: 224 of 224 pass.
- `npm run check:types` passes. A full `tsc --noEmit -p .` reports the same 27 errors as the 0.31.0 tree, by file and message.
- The built bundle reports `0.31.1-portable`. Its esbuild warnings are the same eight.
- The published `beignet@0.31.1` tarball matches npm's integrity hash, and its `dist/` is byte-identical to a local `tsc` build of `514d5680`.
- Upstream's new offline suites, run in an upstream `514d5680` tree with this fork's `src/` in place of its own: `tests/cli/address-before-first-refresh.test.ts` (#1784) and `tests/cli/block-refresh-requests.test.ts` (#1769) pass, 23 tests.
- The send-max payer without its removed refresh, recreated in a scratch script against the local Electrum: a primary created as `regtest-harness.cjs` creates it, then two more `BeignetNode`s in the same process, each asking for an address straight after `create`. With upstream built from `9288fa9a` as the primary package, both fail with `Reduce of empty array with no initial value`. Built from `514d5680`, and with the published `beignet@0.31.1` tarball, both get a `bcrt1` address.

Not run for this resync:
- `scripts/regtest.cjs`, `smoke-regtest.cjs` and `regtest-send-max.cjs`. This machine has no shared wallet client or `beignet-relay` checkout for the harness and no CLN on port 19846, and its regtest bitcoind has no `default` wallet to fund from, so the payer's funding step past its address was not run either;
- `tests/electrum-server-failover.test.ts`, which #1769 also touched;
- the shared client's `npm test`, `test:regtest:channelize`, the FFOR regtests and a device start.

# Portable engine validation, 2026-10-21 addendum

The fork tracks Beignet **0.31.0** at `9288fa9a127e5d0433aa35ffb6a690d427b9257d`, upstream's version bump on `master`. 0.31.0 is not on npm yet, so this is the git commit, not a published tarball's `gitHead`. This addendum supersedes the prior baseline statements below. The portable patch reapplies to pristine upstream source with no fuzz except for three hunks that upstream added lines beside, merged by hand with their content unchanged. The recaptured patch has the same added and removed lines as the 0.30.2 patch (see `PATCHES.md`). The SQLite adapters gain `pluck()` and `inTransaction`, which 0.31.0 storage reads.

All on Node 24.22.1:
- `npm test`: all 224 unit tests pass, including the eight new `portable-tests/sqlite-surface.test.cjs` tests. Without the adapter change all fail but the control, an adapter whose `inTransaction` is always false, which loses the rolled-back snapshot either way.
- `npm run check:types` passes. A full `tsc --noEmit -p .` reports the same 27 errors as the 0.30.2 tree, by file and message.
- The built bundle reports `0.31.0-portable`. Its esbuild warnings are the same eight as the 0.30.2 tree's.
- Upstream suites, bundled with this fork's `src/` and `better-sqlite3` aliased to `portable/sqlite.ts` over the SQL.js adapter:
  - `tests/lightning/revoked-htlc-history-store.test.ts` passes all 17 tests, both on the SQL.js adapter and on one stripped of `pluck()` and `inTransaction`. On the stripped adapter without the shim, five rollback tests fail.
  - `storage`, `storage-resilience`, `action-log`, `forwarding-history`, `recovery-phase2`, `recovery-phase3`, `persistence-crash-safety`, `revoked-sweep-retry`, `penalty-deadline-split`, `prune-liveness-scan` and `tests/cli/durable-payment-reads` pass, 315 tests. `durable-payment-reads` also passes on the stripped adapter.
  - Failures that come from the harness, not the fork: `storage-encryption` reads the database file from disk, where SQL.js keeps none; `recovery-phase5-restore` opens the reference guardian's store, which uses better-sqlite3's `transaction.immediate`; `agent-ergonomics` reads upstream's `package.json`; four `tests/cli/node-storage-view` tests read better-sqlite3's `open` property and error text, or a TEMP table that SQL.js drops each time it exports the database.
- `scripts/regtest.cjs` exits 0 with all 13 steps reporting PASS. It ran against the local Bitcoin and Electrum containers, with the primary taken from a tarball `npm pack`ed from upstream `9288fa9a` through `BEIGNET_SOURCE_DIR`. The log has no teardown stacks this time.
- `scripts/smoke-regtest.cjs` passes against the local CLN at port 19846. Three invoices are listed before and after a full engine restart, so `GET /invoices` reads paid status through `pluck()`.
- `scripts/regtest-send-max.cjs` passes all seven cases against the same primary, with 73 PASS lines: jit, the three address types, unconfirmed address, phone and cln. That includes repeated drains and drains across restarts. Its payer now refreshes before asking for an address (see `PATCHES.md`); without that, the first case fails at the payer's first address. The log carries six `close connect` teardown stacks and two `Connection to server lost` messages from the primary's Electrum client as cases end.
- The shared client's `npm test` passes (162 tests).

Not run for this resync:
- `test:regtest:channelize` and the FFOR regtests;
- a device start;
- upstream's full suites beyond those named above (its CI ran on the merged PRs);
- `beignet-web`, which pins its own fork commit from GitHub.

# Portable engine validation, 2026-10-11 addendum

The fork tracks Beignet **0.30.2** at `af2f13d4ad782c65204fab962788c7dcdb80e5ef`, the published tarball's `gitHead`. This addendum supersedes the prior baseline statements below. The portable patch reapplies to pristine upstream source with no fuzz except for four `sqlite-storage.ts` hunks, which were merged by hand: the scrub's `VACUUM` stays outside `open()`'s transaction. The recaptured patch differs from the 0.30.1 patch only by that merge (see `PATCHES.md`).

- `npm test`: all 216 unit tests pass, including the three new `portable-tests/storage-scrub.test.cjs` tests. With the scrub moved inside the transaction, two of them fail.
- `npm run check:types` passes. A full `tsc --noEmit -p .` reports the same 27 errors as the 0.30.1 tree, by file and message.
- The built bundle reports `0.30.2-portable`.
- `scripts/regtest.cjs` exits 0 with all 13 steps reporting PASS. It ran against the local Bitcoin and Electrum containers, with the primary taken from the published `beignet@0.30.2` npm tarball through `BEIGNET_SOURCE_DIR`.
- `scripts/smoke-regtest.cjs` passes against the local CLN at port 19846.
- `scripts/regtest-send-max.cjs` passes all seven cases against the same primary, with 73 PASS lines: jit, the three address types, unconfirmed address, phone and cln. That includes repeated drains and drains across restarts, whose on-chain sweep spends the coins it froze for itself under 0.30.2's frozen-coin rule.
- The shared client's `npm test` passes (162 tests).

Not run for this resync:
- `test:regtest:channelize` and the FFOR regtests;
- a device start;
- upstream's own suites (its CI ran on the merged PRs);
- `beignet-web`, which pins its own fork commit from GitHub.

# Portable engine validation, 2026-10-08 addendum

The fork tracks Beignet **0.30.1** at `4a1006c67841ce84a3e527cd21f17053cf6b7ede`. This addendum supersedes the prior baseline statements below. The existing portable patch reapplies to pristine upstream source without rejection or fuzz, and the resynced tree differs from the 0.30.0 fork by upstream's own change only (see `PATCHES.md`).

- `npm test`: all 213 unit tests pass. `npm run check:types` passes. A full `tsc --noEmit -p .` reports the same 27 errors as the 0.30.0 tree, by file and message.
- The built bundle reports `0.30.1-portable`.
- `scripts/regtest.cjs` exits 0 with all 13 steps reporting PASS against the local Bitcoin and Electrum containers, with the primary taken from the published `beignet@0.30.1` npm tarball through `BEIGNET_SOURCE_DIR`. The teardown keeps the three known `close connect` messages.
- `scripts/smoke-regtest.cjs` passes against the local CLN at port 19846.

Not run for this resync: `test:regtest:channelize`, `test:regtest:send-max`, the FFOR regtests, a device start, and upstream's own suites (its CI ran on the merged PRs).

# Portable engine validation, 2026-10-07 addendum

The fork tracks Beignet **0.30.0** at `966a7e1099b2ac04db05d4359a1a453f493a5e1b`. This addendum supersedes the prior baseline statements below. The existing portable patch reapplies to pristine upstream source without rejection, and the resulting source matches the combined candidate used for the device and funded-regtest checks.

- The 0.30.0 portable build passes all 213 unit tests, the public type checks, its build, and syntax checks over 57 JavaScript files. Its CommonJS and ESM bundles differ from the phone-tested candidate only in the reported version string.
- The same source passes all 13 funded regtest steps against the local Bitcoin and Electrum containers. The CLN smoke checks pass, including the onion handshake and restored invoice and identity. The regtest teardown retains the three known `close connect` messages.
- The matching upstream source passes 9,443 Lightning tests and its source type check.
- Eleven release-build cold starts on a Pixel 10 Pro XL, with the Chicory startup fixes, paint the wallet in 2.62 to 2.91 seconds and restore the network map in 15.58 to 18.51 seconds. The longest task after paint is 440 to 483 ms. No task of at least 250 ms occurs after eight seconds, no entrance stalls, and no tap is refused. Tap wait median and maximum are 19 and 221 ms. The 200 ms maximum target was narrowly missed, so this is not a claim of zero remaining latency.

These device checks use the reviewed source with local timing instrumentation. They perform navigation only and do not make a mainnet payment. A full final app artifact and its engine pin are recorded in Chicory's release validation.

# Portable engine validation, 2026-10-06 addendum

The fork now tracks upstream Beignet **0.29.0** (`45f8ff9d`, npm's `gitHead` for the release and the merge of the version bump #1347, whose `src/` is the same as `193c43b2`), resynced from 0.28.0 on 2026-10-06; this addendum supersedes the "tracks" line of the 2026-10-05 section below, and `PATCHES.md` carries the method and what the release changes for this fork. A tarball of the 0.28.0 fork was written first (`beignet-engine-backup-0.28.0-2026-10-06.tar.gz` at the workspace root: the tracked tree at `19a2f4a`, by `git archive`). Upstream had changed five of the twenty-two patched files; all 69 hunks reapplied to pristine `193c43b2` with no rejection, the resynced tree's change from the 0.28.0 fork is upstream's own 0.28.0 to 0.29.0 change (1,101 added and 104 removed lines, compared sorted) plus two added lines for the new paged gossip reads (see `PATCHES.md`). Nothing was ported by hand. The same branch passes `deferGraphRestore` to the engine, makes the route-finding requests wait for the stored network map, and reports a deferred restore through the diagnostic hook.

Checks, all on 2026-10-06:

- `npm test`: 211 of 211 unit tests pass, including the new deferred restore report (`portable-tests/engine-diagnostics.test.cjs`) and the runtime's `deferGraphRestore`, its waits, and a close, a stop or a failed start ending them (`portable-tests/recovery.test.cjs`).
- `npm run check:types` passes, and the built `dist/portable.mjs` and `dist/portable.cjs` report `0.29.0-portable`; `dist/meta.json` builds `lightning-node.ts` and the new `graph-restore.ts` with the injected `portable/globals.ts`, whose `setImmediate` is a `setTimeout` of 0, as the restore's slices need.
- `node --check` passes over the JavaScript files in `portable/`, `portable-tests/` and `scripts/`.
- `scripts/regtest.cjs` exits 0 with all 13 steps reporting PASS against the Docker `bitcoin` and `electrum` containers, the disposable primary and the stranger a `git archive` of `193c43b2` built with `npm run build` in a scratch directory and named through `BEIGNET_SOURCE_DIR`. Its teardown logs three `Error: close connect` lines; a run from the 0.28.0 fork's checkout logs the same three.
- `scripts/smoke-regtest.cjs` passes against the local CLN fixture: both PASS lines and the onion-routed handshake, invoice and identity restored across a full engine restart.
- On a Pixel 10 Pro XL with Chicory 0.7.0, a local build of this engine's changes (before the release, with temporary timing marks) showed the longest hold after the wallet page painted fall from 4.9 to about 0.85 seconds, the primary connect at about 6 seconds instead of 9.8, and the first live read at about 8.5 seconds instead of 13.7, with the stored map of about 20,000 channel and 8,000 node rows back in slices about 15 to 20 seconds after start.

Not run for this resync: `test:regtest:channelize`, `test:regtest:send-max`, the FFOR regtests, a mainnet start of this exact build, and the shared, browser and React Native suites.

# Portable engine validation, 2026-10-05 addendum

The fork now tracks upstream Beignet **0.28.0** (`5a8a79f8`, npm's `gitHead` for the release and the merge of the version bump `19af5744`, whose `src/` is the same), resynced from 0.27.0 on 2026-10-05; this addendum supersedes the "tracks" line of the 2026-10-03 section below (the 0.27.0 resync between them recorded its validation in `PATCHES.md` and the README), and `PATCHES.md` carries the method and what the release changes for this fork. A tarball of the 0.27.0 fork was written first (`beignet-engine-backup-0.27.0-2026-10-05.tar.gz` at the workspace root: the tracked tree at `c4f3ac3`, `node_modules`, `dist` and `.spar-worktrees` excluded, taken from the resync worktree and so without `.git`). Upstream had changed four of the twenty-two patched files; all 69 hunks reapplied to pristine `5a8a79f8` with no rejection and no fuzz, 38 by an offset only (the largest 84 lines in `beignet-node.ts`), and all 69 hunk bodies are byte-identical to the recaptured patch's. Nothing was ported by hand. The reapplied tree's added and removed lines are identical to the recaptured patch's, the 0.27.0 fork to resynced tree diff's sorted added and removed lines are identical to upstream's own 0.27.0 to 0.28.0 diff (1,076 lines each), and the fork-only `reconstructable-batch.ts` is unchanged. The esbuild input graph is unchanged by the resync at 569 inputs. Nothing in `portable/` had to change for the resync; the same branch adds the engine boot diagnostics (`portable/engine-diagnostics.cjs`, phase `engine-perf`, 570 inputs) and a test of the sliced snapshot import in the portable build, both recorded in `PATCHES.md`.

Checks, all on 2026-10-05:

- `npm test`: 196 of 196 unit tests pass on the 0.27.0 tree and on the resynced tree, and 204 of 204 with the five diagnostics tests (`portable-tests/engine-diagnostics.test.cjs`) and three sliced-import tests (`portable-tests/rgs-apply.test.cjs`) added on the same branch.
- `tsc --noEmit` with the repository's `tsconfig.json`, on the 0.27.0 tree and on the final tree: 27 errors before and 27 after, the identical set by file and message. A scratch compile that adds `portable/**/*.ts` to the same configuration reports 51 errors (24 of them in `portable/`) against both trees, again the identical set, so the runtime wiring adds none.
- `npm run check:types` passes, and the built `dist/portable.mjs` and `dist/portable.cjs` report `0.28.0-portable`.
- `node --check` passes over the 57 JavaScript files in `portable/`, `portable-tests/` and `scripts/`.
- `npm audit` reports 0 vulnerabilities, so `--audit-level=high` passes.
- `scripts/regtest.cjs`, the script behind `npm run test:regtest`, exits 0 with all 13 steps reporting PASS against the Docker `bitcoin` and `electrum` containers. The disposable primary and the stranger were a `git archive` of `5a8a79f8` built with `npm run build` (`tsc`) in a scratch directory, with the upstream checkout's `node_modules` linked in, and named through `BEIGNET_SOURCE_DIR`. The script reaches `shared` and `beignet-relay` by fixed sibling paths that a worktree outside the workspace lacks, so it ran from a scratch copy of the worktree's built `dist/` and `scripts/` placed beside links to those two checkouts; the bundle was byte-identical to the worktree's build. The log carries the three `close connect` teardown stacks earlier runs recorded and nothing else.
- `scripts/smoke-regtest.cjs` (`npm run test:smoke`) passes against the local CLN fixture from the same layout: both PASS lines and the onion-routed handshake, invoice and identity restored across a full engine restart.
- A scratch run through `scripts/regtest-harness.cjs` with a diagnostic hook received exactly two `engine-perf` messages per start: `create 640ms` and `initial-sync 2371ms` on the first start, `create 459ms` and `initial-sync 1665ms` after a restart. Regtest has no Rapid Gossip Sync, so `gossip-synced` is covered by the unit tests only.

Not run for this resync: `test:regtest:channelize`, `test:regtest:send-max`, the FFOR regtests (including the `regtest-ffor.cjs` version fix), a mainnet start (so no live `gossip-synced` timing), and the shared, browser and React Native suites; neither app was rebuilt, so no app artifact yet carries `0.28.0-portable`.

# Portable engine validation, 2026-10-03

The fork tracks Beignet **0.26.0** at `026d202b96ada2d88f7cf0a206f36697fcf6b3fe`. The source resync retains the existing fork patches and adds host-injected Iroh endpoints, validated primary pairing URIs, same-key onion fallback, transport-aware channel opening, and destination routing for the fallback. See `PATCHES.md`.

- `npm test`: 117 tests pass, including primary parsing, native-factory opt-in, fallback forwarding, clearing persisted funding addresses, avoiding unnecessary engine restarts, refusal before wallet persistence on unsupported hosts, and bundle input checks.
- `npm run check:types`: passes for the public portable declarations.
- The broader mirrored-source `tsc --noEmit` remains outside that check: 22 existing errors on the baseline and 27 after sync, with four additional errors from the intentionally uninstalled Node Iroh binding and one more instance of the existing Node socket callback variance mismatch in the fallback. The native and browser bundles exclude that binding.
- The bundle reports `0.26.0-portable` and excludes the Node Iroh binding. Existing unreachable filesystem helper warnings remain.
- Consumer native integration results are recorded in Chicory's Iroh validation document. Physical-device network handover, battery, UDP-blocked and relay-outage checks remain release qualifications.

# Portable engine validation, 2026-09-30 addendum

The fork now tracks upstream Beignet **0.24.1** (`d71fa287`, npm's `gitHead` for the release; the bump to 0.24.1 was published without being committed, so the commit's `package.json` still reads 0.24.0 while its `src/` is the released source), resynced from 0.24.0 on 2026-09-30; this addendum supersedes the "now tracks" line of the one below, and `PATCHES.md` carries the method and what the release changes for this fork. A tarball of the 0.24.0 fork was written first (`beignet-engine-backup-0.24.0-2026-09-30.tar.gz` at the workspace root, `node_modules` excluded). Upstream had changed six of the nineteen patched files; all 52 hunks reapplied to pristine `d71fa287` with no rejection and no fuzz, 23 by an offset only (the largest 163 lines in `lightning-node.ts`), and all 52 hunk bodies are byte-identical to the recaptured patch's. Nothing was ported by hand. The reapplied tree's sorted added and removed lines are identical to the recaptured patch's, and the fork-only `reconstructable-batch.ts` is unchanged. The esbuild input graph grows from 551 to 552 inputs, `src/cli/backup-mac.ts`, which the bundle carries but never calls. Nothing in `portable/` had to change for the resync.

Checks, all on 2026-09-30:

- `npm test`: 97 of 97 unit tests pass on the resynced tree.
- `tsc --noEmit` with the repository's `tsconfig.json`, on `main` and on the resynced tree: 22 errors before and 22 after, the identical set by file and message.
- `npm run check:types` passes, and the built `dist/portable.mjs` and `dist/portable.cjs` report `0.24.1-portable`.
- `node --check` passes over the 31 JavaScript files in `portable/`, `portable-tests/` and `scripts/`.
- `npm audit --audit-level=high` passes. It still reports the one moderate `ip-address` advisory, below the CI gate and not addressed here.
- `npm run test:regtest` exits 0 with all 13 steps reporting PASS against the Docker `bitcoin` and `electrum` containers, run twice. The first run used the upstream checkout's own `dist/` as the disposable primary; the second, the one this record rests on, used the published `beignet@0.24.1` tarball, unpacked in a scratch directory with the upstream checkout's `node_modules` linked in and named through `BEIGNET_SOURCE_DIR`, so the primary and the stranger both ran the release. The log carries the three `close connect` teardown stacks earlier runs recorded and nothing else.
- `npm run test:smoke` passes against the local CLN fixture: both PASS lines and the onion-routed handshake, invoice and identity restored across a full engine restart.

Not run for this resync: `test:regtest:channelize`, the FFOR regtests, and the shared, browser and React Native suites.

# Portable engine validation, 2026-09-29 addendum

The fork now tracks upstream Beignet **0.24.0** (`b9394289`, the version bump commit; npm's `gitHead` for the release is the commit before it, `ec394877`, whose `src/` is identical), resynced from 0.23.1 on 2026-09-29; this addendum supersedes the "now tracks" line of the one below, and `PATCHES.md` carries the method and what the release changes for this fork. A tarball of the 0.23.1 fork was written first (`beignet-engine-backup-0.23.1-2026-09-29.tar.gz` at the workspace root, `node_modules` and `dist` excluded). Upstream had changed fifteen of the nineteen patched files; all 52 hunks reapplied to pristine `b9394289` with no rejection, 33 by an offset only (the largest 544 lines in `lightning-node.ts`) and two with fuzz 2, the one-line `unref?.()` hunks on `idempotencyCleanupTimer` in `daemon.ts` and on the `teardown()` timer in `websocket-server.ts`, whose leading context upstream rewrote and which each landed on the line it always changed. Nothing was ported by hand. The reapplied tree's sorted added and removed lines are identical to the recaptured patch's, and the fork-only `reconstructable-batch.ts` came back byte-identical. The esbuild input graph grows from 549 to 551 inputs, `src/utils/tls-verification.ts` and `src/cli/webhooks.ts`, whose `http` and `https` imports resolve to `portable/unsupported.ts`. Nothing in `portable/` had to change for the resync. Direct funding now works only when both ends run 0.24.0 or later (#1181, see `PATCHES.md`).

Checks, all on 2026-09-29:

- `npm test`: 97 of 97 unit tests pass on `main` and on the resynced tree.
- `tsc --noEmit` with the repository's `tsconfig.json`, on `main` and on the resynced tree: 22 errors before and 22 after, the identical set by file and message.
- `npm run check:types` passes, and the built `dist/portable.mjs` and `dist/portable.cjs` report `0.24.0-portable`.
- `node --check` passes over the 31 JavaScript files in `portable/`, `portable-tests/` and `scripts/`, as the syntax-check workflow runs it.
- `npm audit --audit-level=high` passes. It still reports one moderate advisory, `ip-address` (GHSA-rpw4-54j3-4h4q and GHSA-2vr4-cq9g-pvrc), below the CI gate and not addressed here.
- `npm run test:regtest` exits 0 with all 13 steps reporting PASS against the Docker `bitcoin` and `electrum` containers, run twice, once before and once after the baseline records were updated. The disposable primary was a `git archive` of `b9394289` built with `npm run build` (`tsc`) in a scratch directory, with the upstream checkout's `node_modules` linked in, and named through `BEIGNET_SOURCE_DIR`; the stranger that funds the home channel is a second node from the same build, so the direct-funding step signs and verifies the new ownership digest on both ends. The log carries the three `close connect` teardown stacks the 2026-09-23 run recorded and nothing else.
- `npm run test:smoke` passes against the local CLN fixture, run twice as well: both PASS lines and the onion-routed handshake, invoice and identity restored across a full engine restart.

Not run for this resync: `test:regtest:channelize`, the FFOR regtests, and the shared, browser and React Native suites; neither app was rebuilt, so no app artifact yet carries `0.24.0-portable`.

# Portable engine validation, 2026-09-26 addendum

The fork now tracks upstream Beignet **0.23.1** (`4905cee7`, the version bump commit the npm release is built from), resynced from 0.23.0 on 2026-09-26; this addendum supersedes the "now tracks" line of the one below, and `PATCHES.md` carries the method and what the release changes for this fork. A tarball of the 0.23.0 fork was written first (`beignet-engine-backup-0.23.0-2026-09-26.tar.gz` at the workspace root, `node_modules` and `dist` excluded). Upstream had changed six of the nineteen patched files; all 52 hunks reapplied to pristine `4905cee7` with no rejection and no fuzz (22 by an offset only, the largest 315 lines in `lightning-node.ts`), and nothing was ported by hand. The reapplied tree's sorted added and removed lines are identical to the recaptured patch's, and the fork-only `reconstructable-batch.ts` came back byte-identical. The esbuild input graph is unchanged at 548 inputs. Nothing in `portable/` had to change for the resync; the same branch then implements fork issue #7 on top, a refused splice-out broadcast explained on its journal row (`portable/splice-status.cjs`), recorded in `PATCHES.md`.

Checks, all on 2026-09-26:

- `npm test`: 89 of 89 unit tests pass on the resynced tree, and 97 of 97 with the eight issue #7 tests (`portable-tests/splice-status.test.cjs`) added on the same branch.
- `tsc --noEmit` with the repository's `tsconfig.json`, on `main` and on the resynced tree: 22 errors before and 22 after, the identical set by file and message.
- `npm run check:types` passes on both trees, `tsc --noEmit` on the issue #7 tree still reports the same 22 errors, and the built `dist/portable.mjs` and `dist/portable.cjs` report `0.23.1-portable`.
- `npm run test:regtest` exits 0 with all 13 steps reporting PASS against the Docker `bitcoin` and `electrum` containers, once on the resynced tree and once on the issue #7 tree (whose reconciliation now verifies the external splice through the channel's `pendingSpliceTxid`). The disposable primary was a `git archive` of `4905cee7` built with `tsc` in a scratch directory and named through `BEIGNET_SOURCE_DIR`, because the upstream checkout's own `dist` was still its 0.23.0 build and a resync does not modify that checkout. The log carries the three `close connect` teardown stacks the 2026-09-23 run recorded and nothing else.
- `npm run test:smoke` passes against the local CLN fixture: both PASS lines and the onion-routed handshake, invoice and identity restored across a full engine restart.

Not run for this resync: `test:regtest:channelize`, the FFOR regtests, and the shared, browser and React Native suites; neither app was rebuilt, so no app artifact yet carries `0.23.1-portable`.

# Portable engine validation, 2026-09-25 addendum

The fork now tracks upstream Beignet **0.23.0** (`b884425c`, the version bump commit the npm release is built from), resynced from 0.22.0 on 2026-09-25; this addendum supersedes the "now tracks" line of the one below, and `PATCHES.md` carries the method and what the release changes for this fork. A tarball of the 0.22.0 fork was written first (`beignet-engine-backup-0.22.0-2026-09-25.tar.gz` at the workspace root, `node_modules` and `dist` excluded). Upstream had changed seven of the nineteen patched files; 48 of the 51 hunks reapplied to pristine `b884425c` with no fuzz (29 by an offset only, the largest 196 lines in `channel.ts`), and the three that did not were all in `sqlite-storage.ts`, displaced by the owner-only file work of #1004 and ported by hand with the fork's lines unchanged. The reapplied tree's sorted added and removed lines are identical to the recaptured patch's (one hunk more only because upstream's new lines split the open, checkpoint and close hunk in two), and the fork-only `reconstructable-batch.ts` was restored. The esbuild input graph grows from 547 to 548 inputs, the new `src/cli/fs-utils.ts`. `portable/runtime.ts` forwards `maxFeeMsat` on `POST /invoice/pay-safe`.

Checks, all on 2026-09-25:

- `npm test`: 82 of 82 unit tests pass.
- `tsc --noEmit` with the repository's `tsconfig.json`, on `main` and on the resynced tree: 22 errors before and 22 after, the identical set by file and message.
- `npm run check:types` passes, and the built `dist/portable.mjs` and `dist/portable.cjs` report `0.23.0-portable`.
- `npm run test:regtest` exits 0 with all 13 steps reporting PASS against the Docker `bitcoin` and `electrum` containers, with the upstream checkout's built `dist` at 0.23.0 as the disposable primary; the capped Lightning send settles under the new fee handling. The log carries the three `close connect` teardown stacks the 2026-09-23 run recorded and nothing else.
- `npm run test:smoke` passes against the local CLN fixture: both PASS lines and the onion-routed handshake, invoice and identity restored across a full engine restart.

Not run for this resync: `test:regtest:channelize`, the FFOR regtests, and the shared, browser and React Native suites; neither app was rebuilt, so no app artifact yet carries `0.23.0-portable`.

# Portable engine validation, 2026-09-24 addendum

The fork now tracks upstream Beignet **0.22.0** (`7f53b7a`, the version bump commit the npm release was built from), resynced from 0.21.12 on 2026-09-24; this addendum supersedes the "now tracks" line of the one below, and `PATCHES.md` carries the method and what the release changes for this fork. A tarball of the 0.21.12 fork was written first (`beignet-engine-backup-0.21.12-2026-09-24.tar.gz` at the workspace root, `node_modules` and `dist` excluded). Upstream had changed seven of the nineteen patched files; 50 of the 51 hunks reapplied to pristine `7f53b7a` with no fuzz (26 by an offset only, the largest 288 lines in `beignet-node.ts`), and the one that did not was the destination-routing hunk in `peer-manager.ts`, ported by hand onto upstream's new `selectOutboundProxy` call (#963). The reapplied tree's sorted added and removed lines are identical to the recaptured patch's except in that hunk, and the fork-only `reconstructable-batch.ts` was restored. The esbuild input graph grows from 546 to 547 inputs, the new `src/cli/node-storage-view.ts`.

Checks, all on 2026-09-24:

- `npm test`: 82 of 82 unit tests pass.
- `tsc --noEmit` with the repository's `tsconfig.json`, on `main` and on the resynced tree: 22 errors before and 22 after, the identical set by file and message.
- `npm run check:types` passes, and the built `dist/portable.mjs` and `dist/portable.cjs` report `0.22.0-portable`.
- `npm run test:regtest:channelize` exits 0 with all 18 checks passing against the Docker `bitcoin` and `electrum` containers and the local CLN: deposit spliced into the home channel, a second wallet paying this wallet's request by direct funding in one transaction, and a deposit that opens a channel. The direct-funding payer child logged `invalid tag (chacha20-poly1305, 65535 bytes, aad 0)` from its peer twice, disconnected and redialled the primary, and the step passed; `channelize` was not run on 0.21.12, so whether that is new is not known.

Not run for this resync: `test:regtest`, `test:smoke`, the FFOR regtests, and the shared and browser suites.

# Portable engine validation, 2026-09-23 addendum

The fork now tracks upstream Beignet **0.21.12** (`79bfc46`, the version bump commit, taken before it was published to npm), resynced from 0.21.10 on 2026-09-23 with 0.21.11 taken in the same step; this addendum supersedes the "now tracks" line of the one below, and `PATCHES.md` carries the method and what the two releases change for this fork. A tarball of the 0.21.10 fork was written first (`beignet-engine-backup-0.21.10-2026-09-23.tar.gz` at the workspace root, `node_modules` and `dist` excluded). Upstream had changed three of the nineteen patched files; 50 of the 51 hunks reapplied to pristine `79bfc46` with no fuzz (21 by an offset only, the largest 64 lines in `lightning-node.ts`), and the one that did not was a formatting-only quote change in `src/cli/beignet-node.ts` whose line upstream replaced with a typed refusal (#920), so it was dropped. The reapplied tree's sorted added and removed lines are identical to the recaptured patch's less that reflow, and the fork-only `reconstructable-batch.ts` was restored. The esbuild input graph is unchanged at 544 inputs.

Checks, all on 2026-09-23:

- `npm test`: 68 of 68 unit tests pass.
- `tsc --noEmit` with the repository's `tsconfig.json` (`./node_modules/.bin/tsc --noEmit`, run on a copy of `main` and on the resynced tree): 22 errors before and 22 after, the identical set by file and message.
- `npm run check:types` passes, and the built `dist/portable.mjs` and `dist/portable.cjs` report `0.21.12-portable`.
- `npm run test:regtest` exits 0 with all 13 steps (listed in the 2026-09-09 section below) reporting PASS against the Docker `bitcoin` (bitcoind 31.0) and `electrum` (`getumbrel/electrs:v0.10.10`) containers, with the upstream checkout at `79bfc46` built by `npm run build` as the disposable primary. It was run three times, 13 PASS each. The first run printed one extra `Error: close connect` stack and `Can't get callback in response in client.js` from the Electrum client at the engine restart step, before "channel state restored after engine restart" passed; the second and third printed only the three teardown stacks, as did a same-day run of the 0.21.10 bundle against the same primary. No step was affected.
- `npm run test:smoke` passes against the local CLN fixture: both PASS lines and the onion-routed handshake, invoice and identity restored across a full engine restart.
- A scratch check against the same CLN fixture read the `zero_conf_trusted_peers` metadata row (#926) from the sql.js database as the primary's pubkey after the first close and after a full restart, and as an empty set after `PATCH` with `trusted: false`; on the 0.21.10 bundle the row was never written. `runtime.close()` took about 0.5s on both bundles, so the #946 wallet stop adds no measurable time here.

Not run for this resync: `test:regtest:channelize`, the FFOR regtests, and the shared, browser and React Native suites; neither app was rebuilt, so no app artifact yet carries `0.21.12-portable`.

# Portable engine validation, 2026-09-14 addendum

The fork now tracks upstream Beignet **0.21.10** (`83df243`, the version bump commit the npm release was built from), resynced from 0.21.8 on 2026-09-20 by the procedure below; the paragraph that follows records the 0.21.0 to 0.21.2 resync of 2026-09-14, and `PATCHES.md` carries every resync since. For 0.21.10: upstream had changed seven of the twenty patched files; 52 of the 53 hunks reapplied to pristine `83df243` with no rejection, no fuzz and no offset, and the one that did not was a formatting-only reflow in `src/cli/beignet-node.ts` that the fork no longer needs (upstream added lines directly under it), so it was dropped. The fork-only `reconstructable-batch.ts` was restored. Unit suite 68 passing; `tsc --noEmit` reports the same 21 errors as before plus one more of the same `Buffer<ArrayBufferLike>` class in upstream's new `channel_reestablish` secret handling (`channel.ts`, not in any fork hunk), which the fork's stricter `@types/node` flags and upstream's own toolchain does not. Upstream had changed seven of the sixteen patched files; all 44 hunks reapplied to pristine `3e4d16b` with no rejection and no fuzz (21 moved by an offset only, the largest 67 lines in `peer-manager.ts`), the fork-only `reconstructable-batch.ts` was restored, and the result's diff against `3e4d16b` is line-for-line identical in added and removed content to the fork's own 0.21.0 diff, at the same 20,533 bytes, 44 hunks and 141 changed lines. `tsc --noEmit` reports the same set of pre-existing errors before and after, so the resync introduced none. On the 0.21.2 engine all **50 portable tests** pass, the 13-step live `test:regtest` passes with the upstream checkout at `3e4d16b` rebuilt to 0.21.2 as the disposable primary, the 18-check live `test:regtest:channelize` passes and exits 0, and `test:smoke` passes against the local CLN fixture. The channelize run is the one that matters for this release: its direct-funding leg ends with the payer's coin reaching the recipient's channel in one transaction and the payer's history settling to completed. After the last regtest step the teardown printed the same three `Error: close connect` stacks from the Electrum client rejecting calls still queued as its sockets closed as it did on 0.21.0; no step was affected. The built bundle reports `0.21.2-portable`.

# Portable engine validation, 2026-09-13 addendum

The fork now tracks upstream Beignet **0.20.0** (`3303eb4`), resynced from 0.19.5 on 2026-09-13 by the procedure below, with the same 16 patched files, 44 hunks and line-for-line identical fork content against the new pristine tree. On the 0.20.0 engine all **50 portable tests**, the 13-step live `test:regtest` (upstream primary built at `3303eb4`) and `test:smoke` against the local CLN fixture pass. The workspace validation document records the per-release detail and the app builds. Later the same day the fork took upstream #805 (`880b1e7`) ahead of its baseline, the in-flight dial join that stops a cold-starting phone from opening two sockets to its primary, and the runtime gained the setup retry backoff, early diagnostic listeners and the reestablish watchdog described in PATCHES.md; the 50 portable tests pass on that tree.

# Portable engine validation, 2026-09-09

The fork now tracks upstream Beignet **0.19.0** (`f352119`, tag `v0.19.0`); it was resynced from 0.17.0 on 2026-09-10, from 0.16.0 and 0.15.0 on 2026-09-09, and from 0.14.0 on 2026-09-07. Each patched tree was verified to differ from its pristine tag by exactly the fork's own patch set. For 0.19.0 that check compared the reapplied tree's diff against pristine `v0.19.0` with the fork's own diff against pristine `v0.17.0`: the same 16 patched files plus the fork-only batch module, 44 hunks, and line-for-line identical added and removed content, with every hunk applying without rejection or fuzz, which is what shows that no fork hunk overlapped an upstream one and that reapplication reverted nothing upstream, even though upstream rewrote much of the chain watcher around the fork's one timer hunk there. 0.18.0 and 0.19.0 were taken for their splice-safety fixes; they add no dependency, route, config flag or storage migration. 0.17.0 was taken for its durable zero-conf splice rebroadcast obligation (upstream #756), the defect this fork had previously recorded as belonging upstream; its other change, `cltvLimit` on the pay routes, is a swap-provider need the wallet does not use. 0.16.0 was taken for four payment-integrity fixes in `lightning-node.ts` (MPP records journaled before their HTLCs, a preimage still reported when the outgoing record is gone, a keysend on a hash this node is paying refused, and no pruning of records with live HTLCs), not for its submarine swap provider, which, like the reverse provider, stays gated behind a flag this runtime never sets. 0.16.0 adds no runtime dependency. The current build and all **42 portable tests** pass. They cover the direct-funding policy (a stranger's confirmed coin may splice the home channel, the depth left to the engine) and the `base64url` encoding the direct-funding envelope needs, byte for byte against Node; AES-256-GCM and ChaCha20-Poly1305 interoperability with Node and authentication failures; onion ChaCha20/HKDF/hash/HMAC parity; Hermes-style Buffer subarrays retaining zero-copy views and integer readers; SQLite transactions, rollback, durable failure poisoning and BLOB compatibility; runtime ownership, corrupt-registry handling and explicit offline backup access; every supported network's genesis and mismatches, including the actual runtime before database/peer access; exact splice transaction binding; and bounded gossip persistence batching.

Connection diagnostics additionally cover a real authenticated relay upgrade followed by TCP refusal reaching the compiled portable socket as an actionable error before its close event. Fixed refusal/DNS/timeout/TLS/unreachable categories, arbitrary payload redaction, endpoint sanitization, and explicit shutdown without duplicate errors are tested. The sibling relay's 16 tests and host's 39 tests also pass. The test runner needs permission to bind ephemeral loopback sockets; the initial restricted run failed with `EPERM`, and the network-enabled reruns passed.

`node scripts/regtest.cjs` completed with exit code 0 against the existing local Docker regtest chain, rerun on the 0.19.0 engine with the upstream checkout built at `v0.19.0` as the disposable primary, as did `node scripts/smoke-regtest.cjs` against the local CLN fixture. Its output was:

```text
PASS disposable primary funded with regtest coins
PASS real portable engine channel ready over BOLT8 relay
PASS portable unified receive settles
PASS portable outbound route after settlement
PASS portable capped Lightning send settles
PASS durable external splice submission visible
PASS external splice transaction verified before restart
PASS channel state restored after engine restart
PASS external splice payment has exact chain proof
PASS committed channel state, payment history and durable journal survive full embedded restart
PASS stranger funded with a confirmed regtest coin
PASS stranger's direct funding accepted as an unpaired splice of the home channel
PASS unpaired splice locks at depth and the single home channel is larger
```

The last three, added on 10 September, drive a second upstream node with no pairing to pay the wallet's unified request by direct funding and check that the wallet still has exactly one channel with its primary, larger than before, once the splice locks at depth. Adding them exposed that the portable bundle had never minted a direct-funding envelope (no `base64url` in the bundled Buffer polyfill); the globals now supply it.

This uses the real bundled portable engine, shared `EmbeddedWalletClient`, SQL.js durable snapshots and the sibling byte relay. A disposable original Beignet primary receives 5,000,000 regtest satoshis, opens the channel, pays a 12,000-satoshi portable invoice, receives a 3,000-satoshi payment, and participates in a 2,000-satoshi external splice. The test verifies the splice's actual transaction before restarting the engine, then confirms its exact output and original funding input on-chain. After restart, channel reestablishment and prior settled payment history are checked. Wallets, relay and primary are shut down and the temporary directory is removed in `finally`. No funded integration processes remain running.

The initial experiment that closed the wallet immediately after asynchronous splice acceptance did **not** establish a completed external payment; its durable submission remained pending. The passing restart test waits for verified broadcast first. Acceptance alone is deliberately never reported as completed. Keep a wallet open while a pending operation negotiates; an interrupted operation with no conclusive chain evidence remains pending/uncertain until resolved.

`node scripts/smoke-regtest.cjs` also passed an unfunded real CLN connection through the relay, address derivation, BOLT11 signing, shared snapshot, and invoice/identity persistence across a complete engine restart. Its logical peer hostname is now `cln-transport-fixture.onion` while the relay targets local CLN. This verifies that injected destination routing carries BOLT 8 directly and does not insert a second SOCKS handshake inside the relay tunnel.

The final production browser worker also passed a bounded **unfunded mainnet setup** check against `ssl://bitkit.to:9999` and the supplied onion primary. It used a fresh temporary filesystem-backed OPFS directory in an isolated worker, called passwordless `unlock` with `automatic: true`, created its own temporary mainnet wallet, and reached LFBW setup `ready`. A valid public node identity, live Electrum connection and zero channels were verified. No invoices, funding requests, channels or payments were created. Graceful engine closure and deletion of the temporary wallet directory both passed. The user's existing browser data and host wallets were not accessed. The initial attempt exposed duplicate SOCKS wrapping for onion peers; the portable routing fix is covered by the logical-onion CLN regression and the successful final mainnet check.

Dependency installation/audit completed with **0 reported vulnerabilities**, including patched `fflate` 0.8.3 and `qs`. The browser and native projects record their separate platform validation in the project-level validation document.

Scope: these are local regtest, automated compatibility and isolated unfunded mainnet setup checks. They do not establish funded mainnet operation, production security review, large-mainnet-gossip performance, browser background execution, or mobile background wake support. No mainnet wallet was funded, and no existing wallet seed was read. The original Beignet checkout retains only its preexisting untracked `plan.json` and `spar.toml`; original source files were unchanged.
