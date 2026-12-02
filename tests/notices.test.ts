/**
 * A Notice is one line of the watched file, delivered into the conversation as a message
 * of its own, never through the text box. These tests drive the extension's seam: pi in
 * RPC mode with the Notices extension, `PI_NOTICES_FILE` naming a temporary file the test
 * writes to, and a test provider at the edge that records the conversation each request
 * carried.
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

const repoRoot = path.resolve(import.meta.dirname, "..");
const noticesExtension = path.join(repoRoot, "extensions", "notices.ts");
const testProvider = path.join(repoRoot, "tests", "fixtures", "notices-test-provider.ts");

/** One model request the test provider answered: when it started, and what it was sent. */
type Request = { at: number; messages: Array<string> };

/** One pi RPC record: the envelope the tests read, with its payload left for a later check. */
type ProtocolRecord = { type: string; id?: string; data?: unknown };

/** A command the tests send pi: the envelope pi reads, with only the fields the tests use. */
type RpcCommand = { type: string; command?: string; message?: string };

/** A Notice message pi holds in the conversation: the fields the tests read. */
type NoticeMessage = { role: string; customType?: string; display?: boolean; content?: unknown };

/** The payload of a get_messages answer: the conversation the tests filter for Notices. */
type MessagesPayload = { messages: Array<NoticeMessage> };

/** The payload of a bash answer: the shell output the tests read. */
type BashPayload = { output: string };

const isString = (value: unknown): value is string => typeof value === "string";

const isNumber = (value: unknown): value is number => typeof value === "number";

const isBoolean = (value: unknown): value is boolean => typeof value === "boolean";

const isObject = (value: unknown): value is object =>
	typeof value === "object" && value !== null;

const isRequest = (value: unknown): value is Request => {
	if (!isObject(value)) {
		return false;
	}

	if (!("at" in value) || !("messages" in value)) {
		return false;
	}

	const { at, messages } = value;

	if (!isNumber(at)) {
		return false;
	}

	if (!Array.isArray(messages)) {
		return false;
	}

	return messages.every(isString);
};

const isProtocolRecord = (value: unknown): value is ProtocolRecord => {
	if (!isObject(value)) {
		return false;
	}

	if (!("type" in value)) {
		return false;
	}

	if (!isString(value.type)) {
		return false;
	}

	if ("id" in value && value.id !== undefined && !isString(value.id)) {
		return false;
	}

	return true;
};

const isNoticeMessage = (value: unknown): value is NoticeMessage => {
	if (!isObject(value)) {
		return false;
	}

	if (!("role" in value) || !isString(value.role)) {
		return false;
	}

	if ("customType" in value && value.customType !== undefined && !isString(value.customType)) {
		return false;
	}

	if ("display" in value && value.display !== undefined && !isBoolean(value.display)) {
		return false;
	}

	return true;
};

const isMessagesPayload = (value: unknown): value is MessagesPayload => {
	if (!isObject(value)) {
		return false;
	}

	if (!("messages" in value)) {
		return false;
	}

	if (!Array.isArray(value.messages)) {
		return false;
	}

	return value.messages.every(isNoticeMessage);
};

const isBashPayload = (value: unknown): value is BashPayload => {
	if (!isObject(value)) {
		return false;
	}

	if (!("output" in value)) {
		return false;
	}

	return isString(value.output);
};

type Workspace = {
	dir: string;
	home: string;
	agentDir: string;
	noticeFile: string;
	log: string;
	delayMs: number;
};

/** One temporary machine, whose Notice file lives at a path of the test's own choosing. */
function makeWorkspace(delayMs = 0): Workspace {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pi-notices-"));
	const home = path.join(dir, "home");
	const agentDir = path.join(dir, "pi-agent");
	fs.mkdirSync(home, { recursive: true });
	fs.mkdirSync(agentDir, { recursive: true });

	return {
		dir,
		home,
		agentDir,
		noticeFile: path.join(dir, "notices", "notices.md"),
		log: path.join(dir, "requests.jsonl"),
		delayMs,
	};
}

const readRequests = (log: string): Array<Request> => {
	if (!fs.existsSync(log)) {
		return [];
	}

	return fs
		.readFileSync(log, "utf8")
		.split("\n")
		.filter(Boolean)
		.map((line) => {
			const parsed: unknown = JSON.parse(line);

			if (!isRequest(parsed)) {
				throw new Error(`the test provider wrote a malformed request line: ${line}`);
			}

			return parsed;
		});
};

const appendNotice = (workspace: Workspace, line: string): void => {
	fs.mkdirSync(path.dirname(workspace.noticeFile), { recursive: true });
	fs.appendFileSync(workspace.noticeFile, `${line}\n`);
};

/** A pi session in RPC mode: commands out, protocol records back. */
function startPi(workspace: Workspace, { watch = true }: { watch?: boolean } = {}) {
	const env: NodeJS.ProcessEnv = {
		...process.env,
		HOME: workspace.home,
		PI_CODING_AGENT_DIR: workspace.agentDir,
		PI_SKIP_VERSION_CHECK: "1",
		PI_OFFLINE: "1",
		PI_TELEMETRY: "0",
		NOTICES_TEST_LOG: workspace.log,
		NOTICES_TEST_DELAY_MS: String(workspace.delayMs),
	};

	if (watch) {
		env.PI_NOTICES_FILE = workspace.noticeFile;
	} else {
		delete env.PI_NOTICES_FILE;
	}

	const child: ChildProcess = spawn(
		"pi",
		[
			"--mode",
			"rpc",
			"-ns",
			"-ne",
			"-e",
			noticesExtension,
			"-e",
			testProvider,
			"--model",
			"notices-test/reply",
		],
		{
			cwd: workspace.dir,
			stdio: ["pipe", "pipe", "pipe"],
			env,
		},
	);

	const events: Array<ProtocolRecord> = [];
	const waiters = new Set<() => void>();
	const pending = new Map<string, (response: ProtocolRecord) => void>();
	let buffer = "";
	let stderr = "";
	let nextId = 0;

	child.stdout!.setEncoding("utf8");
	child.stdout!.on("data", (chunk: string) => {
		buffer += chunk;
		let newline = buffer.indexOf("\n");

		while (newline >= 0) {
			const line = buffer.slice(0, newline).replace(/\r$/, "");
			buffer = buffer.slice(newline + 1);
			newline = buffer.indexOf("\n");

			if (!line) {
				continue;
			}

			const parsed: unknown = JSON.parse(line);

			if (!isProtocolRecord(parsed)) {
				continue;
			}

			const id = parsed.id;

			if (parsed.type === "response" && id && pending.has(id)) {
				const resolve = pending.get(id)!;
				pending.delete(id);
				resolve(parsed);
				continue;
			}

			events.push(parsed);

			for (const wake of waiters) {
				wake();
			}
		}
	});
	child.stderr!.setEncoding("utf8");
	child.stderr!.on("data", (chunk: string) => {
		stderr += chunk;
	});

	const request = (command: RpcCommand): Promise<ProtocolRecord> => {
		const id = `req-${++nextId}`;

		return new Promise((resolve, reject) => {
			const timer = setTimeout(() => {
				pending.delete(id);
				reject(new Error(`pi did not answer ${String(command.type)}\n${stderr}\n${JSON.stringify(events)}`));
			}, 15_000);

			pending.set(id, (response) => {
				clearTimeout(timer);
				resolve(response);
			});
			child.stdin!.write(`${JSON.stringify({ ...command, id })}\n`);
		});
	};

	/** Wait for a protocol record matching `pick`, looking only at records after `after`. */
	const waitFor = <T>(pick: () => T | undefined, what: string, after = 0): Promise<T> => {
		const found = pick();

		if (found !== undefined) {
			return Promise.resolve(found);
		}

		return new Promise<T>((resolve, reject) => {
			const timer = setTimeout(() => {
				cleanup();
				reject(new Error(`timed out waiting for ${what}\n${stderr}\n${JSON.stringify(events.slice(after))}`));
			}, 15_000);

			const check = () => {
				const value = pick();

				if (value === undefined) {
					return;
				}

				cleanup();
				resolve(value);
			};

			const cleanup = () => {
				clearTimeout(timer);
				waiters.delete(check);
			};

			waiters.add(check);
		});
	};

	const stop = async (): Promise<void> => {
		child.stdin!.end();
		await new Promise<void>((resolve) => {
			const timer = setTimeout(() => {
				child.kill("SIGKILL");
				resolve();
			}, 5000);

			child.once("exit", () => {
				clearTimeout(timer);
				resolve();
			});
		});
	};

	/** Wait for the turn that begins after record `after` to end. */
	const waitForSettled = (after: number): Promise<ProtocolRecord> =>
		waitFor(
			() => events.slice(after).find((event) => event.type === "agent_settled"),
			"the turn the Notice started",
			after,
		);

	/** The Notice messages the conversation holds: the custom messages the extension added. */
	const notices = async (): Promise<Array<NoticeMessage>> => {
		const { data } = await request({ type: "get_messages" });

		if (!isMessagesPayload(data)) {
			throw new Error(`get_messages returned a malformed payload: ${JSON.stringify(data)}`);
		}

		return noticeMessages(data.messages);
	};

	return { child, events, request, waitForSettled, notices, stop, stderr: () => stderr };
}

/** Wait until the test provider has written `count` requests to its log. */
async function waitForRequests(log: string, count: number, timeoutMs = 10_000): Promise<Array<Request>> {
	const start = Date.now();

	while (readRequests(log).length < count) {
		if (Date.now() - start > timeoutMs) {
			throw new Error(`the test provider saw ${readRequests(log).length} requests, not ${count}`);
		}

		await new Promise((resolve) => {
			setTimeout(resolve, 20);
		});
	}

	return readRequests(log);
}

/** The Notice messages pi holds in the conversation: custom messages the extension added. */
const noticeMessages = (messages: Array<NoticeMessage>): Array<NoticeMessage> =>
	messages.filter((message) => message.role === "custom" && message.customType === "notice");

const contentOf = (message: NoticeMessage): string =>
	isString(message.content) ? message.content : JSON.stringify(message.content);

type RunningPi = ReturnType<typeof startPi>;

/**
 * Wait for the one turn the new session runs on `notice`, and check what reached it: the
 * turn was sent the line, and the conversation holds that one Notice, carrying the line.
 * `before` is how many requests the test provider had answered when the line was written,
 * and `where` names the session in a failure message.
 */
async function assertOneNoticeTurn(
	pi: RunningPi,
	workspace: Workspace,
	before: number,
	notice: string,
	where: string,
): Promise<Array<Request>> {
	const requests = (await waitForRequests(workspace.log, before + 1)).slice(before);
	assert.equal(requests.length, 1, `the Notice started one turn in ${where}`);
	assert.ok(
		requests[0].messages.some((text) => text.includes(notice)),
		`the turn in ${where} was sent the Notice: ${JSON.stringify(requests[0].messages)}`,
	);
	const notices = await pi.notices();
	assert.equal(notices.length, 1, `the Notice arrives once in ${where}`);
	assert.equal(contentOf(notices[0]), `Notice: ${notice}`, "the Notice carries the line the test wrote");

	return requests;
}

test("a Notice written while the session is idle arrives once, visible, and starts a turn", async () => {
	const workspace = makeWorkspace();
	const pi = startPi(workspace);

	try {
		await pi.request({ type: "get_state" });
		const after = pi.events.length;
		const notice = "Run 50ae54e5 for Bead pi-notices-ac6 ended failed.";
		appendNotice(workspace, notice);

		await pi.waitForSettled(after);

		const requests = readRequests(workspace.log);
		assert.equal(requests.length, 1, "the Notice started one turn");
		assert.ok(
			requests[0].messages.some((text) => text.includes(notice)),
			`the turn was sent the Notice: ${JSON.stringify(requests[0].messages)}`,
		);

		const notices = await pi.notices();
		assert.equal(notices.length, 1, "the Notice arrives once");
		assert.equal(notices[0].display, true, "the Notice is visible in the conversation");
		assert.match(contentOf(notices[0]), /Run 50ae54e5 .* ended failed\./);
	} finally {
		await pi.stop();
	}
});

test("a Notice written while a turn is running waits for that turn to end", async () => {
	const workspace = makeWorkspace(600);
	const pi = startPi(workspace);

	try {
		await pi.request({ type: "get_state" });
		const after = pi.events.length;
		const prompt: RpcCommand = { type: "prompt", message: "what is running?" };
		pi.child.stdin!.write(`${JSON.stringify(prompt)}\n`);
		await waitForRequests(workspace.log, 1);

		const notice = "Run 61bf65f6 for Bead pi-notices-ac7 ended merged.";
		appendNotice(workspace, notice);

		const requests = await waitForRequests(workspace.log, 2);
		await pi.waitForSettled(after);

		assert.equal(requests.length, 2, "the Notice started one turn of its own");
		assert.ok(
			!requests[0].messages.some((text) => text.includes(notice)),
			"the running turn never saw the Notice",
		);
		assert.ok(
			requests[1].messages.some((text) => text.includes(notice)),
			"the turn after it was sent the Notice",
		);
		assert.ok(
			requests[1].at - requests[0].at >= 500,
			"the Notice's turn began only after the running turn's answer came back",
		);
	} finally {
		await pi.stop();
	}
});

test("lines written before the session started are not delivered", async () => {
	const workspace = makeWorkspace();
	appendNotice(workspace, "2026-11-07 22:00 Run 11111111 for Bead pi-notices-ac5 ended merged.");
	const pi = startPi(workspace);

	try {
		await pi.request({ type: "get_state" });
		const after = pi.events.length;
		const notice = "Run 50ae54e5 for Bead pi-notices-ac6 ended failed.";
		appendNotice(workspace, notice);

		await pi.waitForSettled(after);

		const requests = readRequests(workspace.log);
		assert.equal(requests.length, 1, "only the new line started a turn");
		assert.ok(requests[0].messages.some((text) => text.includes(notice)));
		assert.ok(
			!requests[0].messages.some((text) => text.includes("11111111")),
			"the line written before the session started was not delivered",
		);

		const notices = await pi.notices();
		assert.equal(notices.length, 1, "only the new line became a Notice");
		assert.match(contentOf(notices[0]), /Run 50ae54e5/);
	} finally {
		await pi.stop();
	}
});

// The session's own reception with the setting still passed in is covered by the idle-Notice
// test above, which starts pi the same way; this test checks only what a child process sees.
test("a child process started from the session is not handed PI_NOTICES_FILE", async () => {
	const workspace = makeWorkspace();
	const pi = startPi(workspace);

	try {
		await pi.request({ type: "get_state" });

		const { data } = await pi.request({ type: "bash", command: "printenv PI_NOTICES_FILE || true" });

		if (!isBashPayload(data)) {
			throw new Error(`bash returned a malformed payload: ${JSON.stringify(data)}`);
		}

		assert.equal(data.output, "", "the child process was not handed the session's inbox");
	} finally {
		await pi.stop();
	}
});

test("the extension does nothing when PI_NOTICES_FILE is unset", async () => {
	const workspace = makeWorkspace();
	const pi = startPi(workspace, { watch: false });

	try {
		await pi.request({ type: "get_state" });
		appendNotice(workspace, "Run 72c07607 for Bead pi-notices-ac6 ended merged.");
		await new Promise((resolve) => {
			setTimeout(resolve, 700);
		});

		assert.deepEqual(readRequests(workspace.log), [], "no turn was started");
		assert.equal(
			pi.events.filter((event) => event.type === "agent_settled").length,
			0,
			"no turn ran",
		);
		assert.deepEqual(await pi.notices(), [], "no Notice reached the conversation");
	} finally {
		await pi.stop();
	}
});

test("a Notice written after new_session arrives in the new session", async () => {
	const workspace = makeWorkspace();
	const pi = startPi(workspace);

	try {
		await pi.request({ type: "get_state" });
		const before = readRequests(workspace.log).length;
		const after = pi.events.length;
		await pi.request({ type: "new_session" });

		const notice = "Run 83d18718 for Bead pi-notices-ac8 ended merged.";
		appendNotice(workspace, notice);

		await pi.waitForSettled(after);

		await assertOneNoticeTurn(pi, workspace, before, notice, "the new session");
	} finally {
		await pi.stop();
	}
});

test("a Notice written after two new_sessions arrives in the session that followed", async () => {
	const workspace = makeWorkspace();
	const pi = startPi(workspace);

	try {
		await pi.request({ type: "get_state" });
		await pi.request({ type: "new_session" });
		await pi.request({ type: "new_session" });
		const before = readRequests(workspace.log).length;
		const after = pi.events.length;

		const notice = "Run 94e29829 for Bead pi-notices-ac9 ended failed.";
		appendNotice(workspace, notice);

		await pi.waitForSettled(after);

		await assertOneNoticeTurn(pi, workspace, before, notice, "the session after two rebuilds");
	} finally {
		await pi.stop();
	}
});

test("lines written before a new session started are not replayed into it", async () => {
	const workspace = makeWorkspace();
	const pi = startPi(workspace);

	try {
		await pi.request({ type: "get_state" });
		const first = pi.events.length;
		const earlier = "Run 15a3b94c for Bead pi-notices-aca ended merged.";
		appendNotice(workspace, earlier);
		await pi.waitForSettled(first);
		assert.equal(
			(await pi.notices()).length,
			1,
			"the first session took the line written while it ran",
		);

		await pi.request({ type: "new_session" });
		const before = readRequests(workspace.log).length;
		const after = pi.events.length;

		const notice = "Run 26b4c05d for Bead pi-notices-acb ended failed.";
		appendNotice(workspace, notice);
		await pi.waitForSettled(after);

		const requests = await assertOneNoticeTurn(pi, workspace, before, notice, "the new session");
		assert.ok(
			!requests[0].messages.some((text) => text.includes("15a3b94c")),
			"the new session was not sent the line its predecessor had already taken",
		);
	} finally {
		await pi.stop();
	}
});
