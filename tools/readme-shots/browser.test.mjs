import { PassThrough } from "node:stream";
import { describe, expect, it } from "vitest";

import { BROWSER_STDIO, browserArguments, connectPipe, splitMessages } from "./browser.mjs";

describe("browser launch", () => {
  it("talks over a pipe and opens no debugging port", () => {
    const args = browserArguments("profile");
    expect(args).toContain("--remote-debugging-pipe");
    expect(args.some((arg) => arg.startsWith("--remote-debugging-port"))).toBe(false);
    expect(args).toContain("--user-data-dir=profile");
  });

  it("hands the browser the pipes on descriptors 3 and 4 and nothing else", () => {
    expect(BROWSER_STDIO).toEqual(["ignore", "ignore", "ignore", "pipe", "pipe"]);
  });
});

describe("splitMessages", () => {
  it("cuts at NUL and keeps the unfinished rest", () => {
    const first = splitMessages(Buffer.alloc(0), Buffer.from('{"a":1}\0{"b":'));
    expect(first.messages).toEqual(['{"a":1}']);
    const second = splitMessages(first.rest, Buffer.from('2}\0{"c":3}\0'));
    expect(second.messages).toEqual(['{"b":2}', '{"c":3}']);
    expect(second.rest.length).toBe(0);
  });
});

describe("connectPipe", () => {
  function pair() {
    const input = new PassThrough();
    const output = new PassThrough();
    return { input, output, connection: connectPipe(input, output) };
  }

  it("writes NUL terminated JSON and resolves the answer with the same id", async () => {
    const { input, output, connection } = pair();
    const result = connection.send("Target.getTargets");
    const written = String(input.read());
    expect(written.endsWith("\0")).toBe(true);
    const message = JSON.parse(written.slice(0, -1));
    expect(message.method).toBe("Target.getTargets");
    output.write(`${JSON.stringify({ id: message.id, result: { ok: true } })}\0`);
    await expect(result).resolves.toEqual({ ok: true });
  });

  it("rejects an error answer and every open request when the pipe closes", async () => {
    const { input, output, connection } = pair();
    const failing = connection.send("Bad.method");
    const message = JSON.parse(String(input.read()).slice(0, -1));
    output.write(`${JSON.stringify({ id: message.id, error: { message: "nope", code: -1 } })}\0`);
    await expect(failing).rejects.toThrow("nope (-1)");
    const open = connection.send("Slow.method");
    output.end();
    await expect(open).rejects.toThrow("closed the pipe");
  });

  it("sends page commands with the session id and delivers only that session's events", async () => {
    const { input, output, connection } = pair();
    const session = connection.session("S1");
    const seen = [];
    session.on("Runtime.consoleAPICalled", (params) => seen.push(params.type));
    const loaded = session.once("Page.loadEventFired");
    void session.send("Page.enable");
    expect(JSON.parse(String(input.read()).slice(0, -1)).sessionId).toBe("S1");
    output.write(
      `${JSON.stringify({ method: "Runtime.consoleAPICalled", params: { type: "log" }, sessionId: "S2" })}\0`,
    );
    output.write(
      `${JSON.stringify({ method: "Runtime.consoleAPICalled", params: { type: "warn" }, sessionId: "S1" })}\0`,
    );
    output.write(
      `${JSON.stringify({ method: "Page.loadEventFired", params: { timestamp: 1 }, sessionId: "S1" })}\0`,
    );
    await expect(loaded).resolves.toEqual({ timestamp: 1 });
    expect(seen).toEqual(["warn"]);
  });
});
