import test from "node:test";
import assert from "node:assert/strict";
import { checkBudget } from "./workbench-perf.mjs";
const five = (x) => Array.from({ length: 5 }, () => structuredClone(x));
function fixture() {
	const run = {
		runId: "r",
		accountId: "a",
		mode: "stage",
		devices: 20,
		errors: [],
		started: "2026-01-01T03:00Z",
		ended: "2026-01-01T05:00Z",
		lanes: five({
			elapsedMs: 7200000,
			firstScreen: [2000],
			echo: [12],
			reconnect: [9],
		}),
	};
	const observations = {
		runId: "r",
		evidence: "fixture",
		terminalEcho: five({
			inputMarker: "a",
			renderedMarker: "a",
			inputAtMs: 100,
			visibleAtMs: 400,
			evidence: "terminal-trace",
		}),
		networkRecovery: five({
			acknowledgedCursor: 12,
			renderedCursor: 12,
			networkRestoredAtMs: 100,
			visibleAtMs: 3100,
			evidence: "cursor-trace",
		}),
		httpCpu: five(5),
		clientCenterRtt: five(100),
		centerNodeRtt: five(100),
		modelFirstToken: five(4000),
	};
	const limits = {
		workerRequests: 100000,
		doRequests: 100000,
		doDurationGbSeconds: 13000,
		d1RowsRead: 5000000,
		d1RowsWritten: 100000,
		d1StorageBytes: 5000000000,
	};
	const bill = {
		accountId: "a",
		utcDay: "2026-01-01",
		exportedAt: "2026-01-02T01:00Z",
		source: "Cloudflare account usage",
		evidence: "fixture",
		quotaEvidence: "fixture",
		observations,
		meters: Object.fromEntries(
			Object.entries(limits).map(([k, limit]) => [k, { limit, used: 0 }]),
		),
	};
	return { run, bill };
}
test("threshold equality for latency with complete evidence passes", () => {
	const { run, bill } = fixture();
	assert.deepEqual(checkBudget(run, bill).missing, []);
});
test("user overrides cannot relax latency limits", () => {
	for (const metric of [
		"firstScreen",
		"terminalEcho",
		"networkRecovery",
		"httpCpu",
		"clientCenterRtt",
		"centerNodeRtt",
	]) {
		const { run, bill } = fixture();
		run.sloMs = { [metric]: 99999 };
		if (metric === "firstScreen") run.lanes[0].firstScreen = [2001];
		else if (["terminalEcho", "networkRecovery"].includes(metric))
			bill.observations[metric][0].visibleAtMs++;
		else bill.observations[metric][0]++;
		assert(checkBudget(run, bill).missing.includes(metric));
	}
});
test("individual missing observations fail, even with successful proxies", () => {
	for (const metric of [
		"terminalEcho",
		"networkRecovery",
		"httpCpu",
		"clientCenterRtt",
		"centerNodeRtt",
		"modelFirstToken",
	]) {
		const { run, bill } = fixture();
		delete bill.observations[metric];
		const r = checkBudget(run, bill);
		assert.equal(r.pass, false);
		assert(r.missing.includes(metric));
		assert.equal(r.diagnostics.chatEcho.n, 5);
	}
});
test("unmatched terminal marker and unconfirmed cursor fail", () => {
	const { run, bill } = fixture();
	bill.observations.terminalEcho[0].renderedMarker = "wrong";
	bill.observations.networkRecovery[0].renderedCursor = 11;
	assert.deepEqual(checkBudget(run, bill).missing, [
		"terminalEcho",
		"networkRecovery",
	]);
});
test("every meter fails at exactly 70%, if missing or if ceiling inflated", () => {
	const { bill: b } = fixture();
	for (const meter of Object.keys(b.meters)) {
		for (const variant of ["equal", "missing", "inflated"]) {
			const { run, bill } = fixture();
			const m = bill.meters[meter];
			if (variant === "equal") m.used = (m.limit * 7) / 10;
			else if (variant === "inflated") m.limit++;
			else delete bill.meters[meter];
			assert(checkBudget(run, bill).missing.includes(meter));
		}
	}
});
