// node scripts/workbench-perf.mjs --help
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { randomUUID } from "node:crypto";
import { setTimeout as wait } from "node:timers/promises";

const [mode = "help", file, output, authorization] = process.argv.slice(2);
const json = async (path) => JSON.parse(await readFile(path, "utf8"));
const metrics = ["firstScreen", "echo", "reconnect"];
const meters = [
	"workerRequests",
	"doRequests",
	"doDurationGbSeconds",
	"d1RowsRead",
	"d1RowsWritten",
	"d1StorageBytes",
];
const hours = 7200000;
const finite = (value) => Number.isFinite(value) && value >= 0;
function p95(values) {
	return values.length
		? [...values].sort((a, b) => a - b)[Math.ceil(values.length * 0.95) - 1]
		: null;
}

export function checkBudget(run, bill) {
	const missing = [];
	if (
		run.mode !== "stage" ||
		run.devices !== 20 ||
		run.lanes?.length !== 5 ||
		run.errors?.length !== 0 ||
		!run.lanes?.every(
			(l) => l.elapsedMs >= hours && metrics.every((m) => l[m]?.length >= 1),
		)
	)
		missing.push("20 registered / 5 active × 2h without errors");
	const latency = {};
	const observations = bill?.observations;
	const sameRun = observations?.runId === run.runId && !!observations?.evidence;
	const accepted = {
		firstScreen: 2000,
		terminalEcho: 300,
		networkRecovery: 3000,
		httpCpu: 5,
		clientCenterRtt: 100,
		centerNodeRtt: 100,
		modelFirstToken: null,
	};
	for (const [name, limit] of Object.entries(accepted)) {
		const observed = sameRun ? observations[name] : null;
		let supplied = observed;
		if (name === "terminalEcho" || name === "networkRecovery") {
			supplied = Array.isArray(observed)
				? observed.map((sample) => {
						const start =
							name === "terminalEcho"
								? sample?.inputAtMs
								: sample?.networkRestoredAtMs;
						const matched =
							name === "terminalEcho"
								? typeof sample?.inputMarker === "string" &&
									sample.inputMarker.length > 0 &&
									sample.inputMarker === sample.renderedMarker
								: Number.isSafeInteger(sample?.acknowledgedCursor) &&
									sample.acknowledgedCursor >= 0 &&
									sample.acknowledgedCursor === sample.renderedCursor;
						return matched &&
							finite(start) &&
							finite(sample?.visibleAtMs) &&
							sample.evidence
							? sample.visibleAtMs - start
							: NaN;
					})
				: [];
		}
		const samples =
			name === "firstScreen"
				? (run.lanes ?? []).flatMap((l) => l.firstScreen ?? [])
				: Array.isArray(supplied)
					? supplied
					: [];
		latency[name] = { n: samples.length, p95Ms: p95(samples), limitMs: limit };
		if (
			samples.length < 5 ||
			!samples.every(finite) ||
			(limit !== null &&
				(name.endsWith("Rtt")
					? samples.some((ms) => ms > limit)
					: latency[name].p95Ms > limit))
		)
			missing.push(name);
	}
	const start = Date.parse(run.started),
		end = Date.parse(run.ended),
		day = Date.parse(bill?.utcDay + "T00:00:00Z");
	if (
		!bill ||
		bill.source !== "Cloudflare account usage" ||
		!bill.evidence ||
		!bill.quotaEvidence ||
		!run.accountId ||
		bill.accountId !== run.accountId ||
		!(
			day <= start &&
			end < day + 86400000 &&
			Date.parse(bill.exportedAt) >= day + 86400000
		)
	)
		missing.push(
			"completed UTC billing day, matching account and usage/quota sources",
		);
	const quota = {};
	for (const meter of meters) {
		const m = bill?.meters?.[meter];
		const planLimits = {
			workerRequests: 100000,
			doRequests: 100000,
			doDurationGbSeconds: 13000,
			d1RowsRead: 5000000,
			d1RowsWritten: 100000,
			d1StorageBytes: 5000000000,
		};
		const valid = finite(m?.used) && m?.limit === planLimits[meter];
		const fraction = valid ? m.used / m.limit : null;
		quota[meter] = { ...m, fraction };
		if (!valid || fraction >= 0.7) missing.push(meter);
	}
	const diagnostics = Object.fromEntries(
		[
			["chatEcho", "echo"],
			["socketHistoryRestore", "reconnect"],
		].map(([label, key]) => {
			const samples = (run.lanes ?? []).flatMap((l) => l[key] ?? []);
			return [label, { n: samples.length, p95Ms: p95(samples) }];
		}),
	);
	return { pass: !missing.length, missing, latency, quota, diagnostics };
}

async function run() {
	const config = await json(file);
	const stage = mode === "stage";
	const url = new URL(config.origin);
	assert.equal(
		config.origin,
		url.origin,
		"origin must have no path, credentials or query",
	);
	if (stage) {
		assert.equal(url.protocol, "https:");
		assert.equal(authorization, `--authorized-staging=${url.origin}`);
		assert.equal(config.environment, "staging");
		assert.match(config.accountId, /^[a-f0-9]{32}$/i);
		assert(config.approvalReference, "supply authorization reference");
	} else
		assert(
			["127.0.0.1", "[::1]", "localhost"].includes(url.hostname),
			"smoke is loopback only",
		);
	const flows = config.active;
	assert(Array.isArray(flows) && flows.length === (stage ? 5 : 1));
	assert.equal(new Set(flows.map((f) => f.device_id)).size, flows.length);
	const require = createRequire(import.meta.url);
	const { chromium } = require(process.env.PLAYWRIGHT_LIB || "playwright");
	const browser = await chromium.launch({
		executablePath: process.env.CHROMIUM_PATH,
	});
	const report = {
		runId: randomUUID(),
		mode,
		accountId: config.accountId,
		origin: url.origin,
		started: new Date().toISOString(),
		sloMs: config.sloMs,
		devices: 0,
		lanes: [],
		errors: [],
	};
	try {
		const inventory = await fetch(`${url.origin}/api/remote/v1/devices`, {
			headers: { authorization: `Bearer ${process.env.SAHAYI_PERF_TOKEN || ""}` },
			redirect: "error",
			signal: AbortSignal.timeout(10000),
		});
		assert(inventory.ok, "device list unavailable");
		const { devices } = await inventory.json();
		report.devices = new Set(devices.map((d) => d.id)).size;
		if (stage)
			assert.equal(
				report.devices,
				20,
				"use a dedicated test account with 20 registered devices",
			);
		for (const f of flows)
			assert(
				devices.some((d) => d.id === f.device_id),
				"active device not registered",
			);
		await Promise.all(
			flows.map(async (f, index) => {
				const lane = {
					index,
					elapsedMs: 0,
					firstScreen: [],
					echo: [],
					reconnect: [],
				};
				report.lanes.push(lane);
				const context = await browser.newContext({
					serviceWorkers: "block",
					viewport: { width: index % 2 ? 390 : 1440, height: 900 },
				});
				try {
					// Each request and socket stays on the explicitly approved origin. Redirects are blocked.
					await context.route("**/*", (route) => {
						const r = route.request();
						if (r.redirectedFrom() || new URL(r.url()).origin !== url.origin)
							return route.abort();
						if (!stage && r.isNavigationRequest()) return route.continue();
						return route
							.fetch({ maxRedirects: 0 })
							.then((response) =>
								response.status() >= 300 && response.status() < 400
									? route.abort()
									: route.fulfill({ response }),
							)
							.catch(() => route.abort());
					});
					await context.routeWebSocket("**/*", (ws) => {
						if (new URL(ws.url().replace(/^ws/, "http")).origin !== url.origin)
							return ws.close();
						ws.connectToServer();
					});
					await context.addInitScript(
						({ origin, userId, token }) => {
							if (location.origin !== origin) return;
							localStorage.setItem(
								"auth-storage",
								JSON.stringify({
									state: {
										user: {
											id: userId,
											username: "perf",
											email: "perf@example.test",
										},
										token,
									},
									version: 0,
								}),
							);
							const Original = WebSocket;
							window.WebSocket = class extends Original {
								constructor(...args) {
									super(...args);
									if (args[1] === "sahayi-remote-v1") {
										window.__sahayiPerfSocket = this;
										const history = new Set();
										const write = this.send.bind(this);
										this.send = (raw) => {
											const msg = JSON.parse(raw);
											if (msg.type === "session_history")
												history.add(msg.request_id);
											write(raw);
										};
										this.addEventListener("message", (event) => {
											const msg = JSON.parse(event.data);
											if (
												msg.type === "file_result" &&
												history.delete(msg.request_id) &&
												Array.isArray(msg.messages) &&
												!msg.error
											)
												window.__sahayiHistoryGeneration =
													(window.__sahayiHistoryGeneration || 0) + 1;
										});
									}
								}
							};
						},
						{
							origin: url.origin,
							userId: config.userId,
							token: process.env.SAHAYI_PERF_TOKEN,
						},
					);
					const page = await context.newPage();
					if (!stage && process.env.SAHAYI_PERF_DEBUG) {
						page.on("pageerror", (e) => console.error(e.message));
						page.on("console", (m) => console.error(m.type(), m.text()));
						page.on("requestfailed", (r) =>
							console.error(r.url(), r.failure()),
						);
					}
					page.setDefaultTimeout(15000);
					const target = new URL("/devices", url);
					for (const k of [
						"device_id",
						"workspace_id",
						"runtime_id",
						"session_id",
					]) {
						assert(typeof f[k] === "string" && f[k].length);
						target.searchParams.set(k, f[k]);
					}
					const recovered = page.getByText("已恢复设备对话", { exact: true });
					const start = performance.now();
					await page.goto(target.href, { waitUntil: "commit" });
					await recovered.waitFor();
					lane.firstScreen.push(performance.now() - start);
					const activeStart = performance.now();
					let turns = 0;
					do {
						const marker = `perf-${report.runId.slice(0, 8)}-${index}-${turns}`;
						await page.getByLabel("对话草稿").fill(marker);
						let t = performance.now();
						await page
							.getByRole("button", { name: "发送", exact: true })
							.click();
						await page
							.getByRole("log", { name: "对话历史" })
							.getByText(marker, { exact: true })
							.first()
							.waitFor({ timeout: 135000 });
						lane.echo.push(performance.now() - t);
						if (turns % 10 === 0) {
							const generation = await page.evaluate(
								() => window.__sahayiHistoryGeneration || 0,
							);
							t = performance.now();
							await page.evaluate(() => {
								if (!window.__sahayiPerfSocket)
									throw Error("no relay connection");
								window.__sahayiPerfSocket.close(4000, "staging reconnect probe");
							});
							await page
								.getByText("连接已断开，正在重连…", { exact: true })
								.waitFor();
							await page.waitForFunction(
								(previous) => window.__sahayiHistoryGeneration > previous,
								generation,
							);
							await recovered.waitFor();
							lane.reconnect.push(performance.now() - t);
						}
						turns++;
						if (stage) await wait(60000);
					} while (stage && performance.now() - activeStart < hours);
					lane.elapsedMs = performance.now() - activeStart;
				} catch (error) {
					report.errors.push(`lane ${index}: ${error.message.split("\n")[0]}`);
				} finally {
					await context.close();
				}
			}),
		);
	} catch (error) {
		report.errors.push(error.message.split("\n")[0]);
	} finally {
		await browser.close();
		report.ended = new Date().toISOString();
		await writeFile(output, JSON.stringify(report, null, 2), { flag: "wx" });
	}
	console.log(
		JSON.stringify({
			mode,
			devices: report.devices,
			errors: report.errors,
			latency: checkBudget(report, null).latency,
		}),
	);
	if (report.errors.length) process.exitCode = 1;
}
if (mode === "evaluate") {
	const result = checkBudget(
		await json(file),
		output ? await json(output) : null,
	);
	console.log(JSON.stringify(result, null, 2));
	if (!result.pass) process.exitCode = 1;
} else if (["smoke", "stage"].includes(mode)) {
	await run();
} else if (
	import.meta.url ===
	(await import("node:url")).pathToFileURL(process.argv[1] ?? "").href
)
	console.log(`smoke CONFIG RUN.json | stage CONFIG RUN.json --authorized-staging=https://approved-host | evaluate RUN.json [ACCOUNT-USAGE.json]
CONFIG: origin,userId,accountId,environment,approvalReference,active:[{device_id,workspace_id,runtime_id,session_id}]. Stage requires 20 already paired devices in one dedicated Sahayi account, five distinct active nodes and disposable sessions with an authorized lightweight echo runtime. Use an isolated Cloudflare staging account, valid SAHAYI_PERF_TOKEN for the entire run and a single UTC day. Install Playwright Chromium (or set PLAYWRIGHT_LIB / CHROMIUM_PATH). Smoke takes 1 turn on 1 local node. Stage sends 1 message/minute/node for 2h, reconnects every 10 turns. Samples include browser automation and network interception overhead. First screen is navigation to rendered restored history, echo is Send to matching rendered user message including runtime completion, reconnect is close to restored history. Stage runner does not create or revoke devices.
ACCOUNT-USAGE: {accountId,utcDay:'YYYY-MM-DD',source:'Cloudflare account usage',evidence,quotaEvidence,exportedAt,meters:{workerRequests:{used,limit},doRequests:{used,limit},doDurationGbSeconds:{used,limit},d1RowsRead:{used,limit},d1RowsWritten:{used,limit},d1StorageBytes:{used,limit}}}. Export actual full-account totals from Cloudflare usage/billing after UTC day closes. Use billable DO requests with the provider's message conversion and peak D1 stored bytes across the account. Supply evidence references and the applicable official quota source. Include other applications on the same account. Run evaluate separately for each load/account. Usage must be strictly below 70% of the approved Free limits (100000 requests, 100000 DO requests, 13000 GB-s, 5000000 rows read, 100000 rows written, 5000000000 bytes). Add observations:{runId,evidence,terminalEcho,networkRecovery,httpCpu,clientCenterRtt,centerNodeRtt,modelFirstToken} from the same run. RTT, CPU and first-token observations are raw millisecond arrays. Each terminalEcho entry requires {inputAtMs,visibleAtMs,inputMarker,renderedMarker,evidence}; each networkRecovery entry requires {networkRestoredAtMs,visibleAtMs,acknowledgedCursor,renderedCursor,evidence}. Use a single monotonic timebase for each pair. Capture terminalEcho from real terminal input until its marker renders. For networkRecovery, record last acknowledged event before dropping the network, restore it, and time until that cursor is rendered. Record HTTP CPU from Worker invocation traces, RTT probes from both hops throughout the test, and model request to first streamed content token independently. Attach timestamped traces as evidence. Every RTT sample must be ≤100 ms. P95 targets are 2000/300/3000/5 ms for recent-session first screen, terminal echo, acknowledged-event recovery and HTTP CPU. Model first token has no ceiling. Browser chat echo and socket reopen timings are diagnostic only.`);
