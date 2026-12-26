import { test, expect } from "bun:test";
import { parsePageRelayMessage, parseRelayReply, parseRelayRequest } from "../src/relay";

// One worker import per bun-test process: the module registry is shared
// across a run, so the top-level initialize and every listener below run
// exactly once, against this one mutable mock. Tests build on each other's
// end state in file order.
const sent: any[] = [];
const delivered: any[] = [];
const badgeTexts: string[] = [];
let connectCount = 0;
let optionsOpened = 0;
type TestHook = (...args: any[]) => any;
const hooks: Record<string, TestHook> = {};
const event = (name: string) => ({ addListener: (f: any) => (hooks[name] = f) });
type TestSettings = { automatic: boolean; selectionBubble?: boolean };
const settings: TestSettings = { automatic: false };
let origins = ["https://example.com/*"];
let fileAccess = false;
const registrations: any[] = [];
const injections: any[] = [];
let captureReply: (message: any) => object = (message) =>
  message.reader
    ? { text: "article body", document_token: "doc" }
    : { text: "selected", document_token: "doc" };
// SAFETY: the test stubs the chrome global that the worker reads; global typing cannot know it.
(globalThis as any).chrome = {
  runtime: {
    getURL: (path: string) => `chrome-extension://test/${path}`,
    connectNative: () => {
      connectCount++;
      return {
        postMessage: (x: any) => sent.push(x),
        disconnect: () => {},
        onMessage: event("native"),
        onDisconnect: event("disconnect")
      };
    },
    onMessage: event("message"),
    onStartup: event("startup"),
    onInstalled: event("installed"),
    openOptionsPage: async () => {
      optionsOpened++;
    },
    lastError: undefined
  },
  commands: { onCommand: event("command") },
  contextMenus: { create: () => {}, onClicked: event("menu") },
  action: {
    onClicked: event("click"),
    setBadgeText: async ({ text }: any) => {
      badgeTexts.push(text);
    },
    setTitle: async () => {}
  },
  tabs: {
    query: async (query: any) =>
      query.active
        ? [{ id: 7, windowId: 1 }]
        : query.url?.includes("file:///*")
          ? [{ id: 9, url: "file:///C:/notes/example.md" }]
          : [],
    sendMessage: async (id: number, m: any, opts: any) => {
      delivered.push({ id, m, opts });
      if (m.type === "capture") return captureReply(m);
    },
    onRemoved: event("removed"),
    onUpdated: event("updated")
  },
  scripting: {
    executeScript: async (script: any) => {
      injections.push(script);
      return [{ frameId: 0, documentId: "browser-doc" }];
    },
    getRegisteredContentScripts: async () => [],
    registerContentScripts: async (scripts: any[]) => {
      registrations.push(...scripts);
    },
    updateContentScripts: async () => {},
    unregisterContentScripts: async () => {}
  },
  permissions: {
    contains: async (request: any) =>
      request.origins.every((origin: string) => origins.includes(origin)),
    getAll: async () => ({ origins }),
    onRemoved: event("permissions"),
    onAdded: event("permissionsAdded")
  },
  extension: { isAllowedFileSchemeAccess: async () => fileAccess },
  storage: {
    local: {
      get: async () => ({
        automatic: settings.automatic,
        selectionBubble: settings.selectionBubble
      })
    }
  },
  windows: { getLastFocused: async () => ({ focused: true }) }
};
// Macrotask tick: drains every pending microtask before an assertion.
const settle = () => new Promise((r) => setTimeout(r, 0));
// Direct imports skip the Chrome bundle’s build-time define.
Object.assign(globalThis, { FIREFOX_BUILD: false });
await import("../src/worker");
await settle();

test("worker routes one accepted reading to captured document and ignores forged controls", async () => {
  await Promise.resolve(hooks.click({ id: 7 }));
  expect(sent.filter((x) => x.type === "start").length).toBe(1);
  const request = sent.find((x) => x.type === "start");
  await Promise.resolve(
    hooks.native({
      v: 1,
      type: "accepted",
      request_id: request.request_id,
      reading_id: "reading"
    })
  );
  expect(delivered.at(-1).opts.documentId).toBe("browser-doc");
  expect(delivered.at(-1).m.document_token).toBe("doc");
  hooks.message(
    { type: "control", reading_id: "reading", document_token: "doc", action: "stop" },
    { tab: { id: 8 }, frameId: 0, documentId: "browser-doc" },
    () => {}
  );
  expect(sent.filter((x) => x.type === "control").length).toBe(0);
  hooks.message(
    { type: "control", reading_id: "reading", document_token: "doc", action: "pause" },
    { tab: { id: 7 }, frameId: 0, documentId: "browser-doc" },
    () => {}
  );
  expect(sent.at(-1).action).toBe("pause");
  await Promise.resolve(hooks.click({ id: 7 }));
  const replacement = delivered.slice(-2).map((entry) => entry.m.type);
  expect(replacement).toEqual(["disconnect", "capture"]);
  expect(sent.filter((entry) => entry.type === "start").length).toBe(2);
  await Promise.resolve(hooks.disconnect());
  expect(delivered.at(-1).m.type).toBe("disconnect");
  await Promise.resolve(hooks.menu({ menuItemId: "read-selection" }, { id: 7 }));
  expect(sent.filter((x) => x.type === "start").length).toBe(3);
});

test("a page-copy wake revives the native-host port a disconnect killed", async () => {
  // Test 1 ended mid-reading with a live port and automatic=false. The ping
  // arrives on a worker whose applySettings never ran with the setting on:
  // initialize re-reads storage, flips automatic on, and posts a fresh hello
  // on the port it already holds.
  settings.automatic = true;
  hooks.message({ type: "wake" }, { tab: { id: 7 }, frameId: 0, documentId: "d" }, () => {});
  await settle();
  expect(connectCount).toBe(3);
  expect(sent.filter((x) => x.type === "hello")).toHaveLength(4);
  // The app quits: the port dies, the worker badges "!" and by design does
  // not reconnect on its own — the state a double-copy used to find.
  await Promise.resolve(hooks.disconnect());
  await settle();
  expect(badgeTexts.at(-1)).toBe("!");
  expect(connectCount).toBe(3);
  // Reconnecting must leave registered scripts and already open pages alone.
  const before = [registrations.length, injections.length, delivered.length];
  hooks.message({ type: "wake" }, { tab: { id: 7 }, frameId: 0, documentId: "d" }, () => {});
  await settle();
  expect([registrations.length, injections.length, delivered.length]).toEqual(before);
  expect(connectCount).toBe(4);
  expect(sent.filter((x) => x.type === "hello")).toHaveLength(5);
  // A live connection heals the stale badge.
  expect(badgeTexts.at(-1)).toBe("");
  // A wake with the port alive is free: no duplicate connection.
  hooks.message({ type: "wake" }, { tab: { id: 7 }, frameId: 0, documentId: "d" }, () => {});
  await settle();
  expect(connectCount).toBe(4);
});

test("double-copy follows a local Markdown tab when file access is enabled", async () => {
  origins = ["file:///*"];
  fileAccess = true;
  const before = registrations.length;
  hooks.permissionsAdded();
  await settle();
  expect(sent.at(-1)).toEqual({ v: 1, type: "hello", automatic: true });
  expect(registrations.slice(before)).toHaveLength(1);
  expect(registrations.at(-1).matches).toEqual(["file:///*"]);
  expect(injections.at(-1).target).toEqual({ tabId: 9, allFrames: true });

  let allowed: boolean | undefined;
  hooks.message(
    { type: "site-access" },
    { url: "file:///C:/notes/example.md" },
    (value: boolean) => (allowed = value)
  );
  await settle();
  expect(allowed).toBe(true);

  const event = {
    v: 1,
    type: "trigger-started",
    trigger_id: "local-trigger",
    source: "double_copy",
    raw_text: "selected"
  };
  await Promise.resolve(hooks.native(event));
  expect(delivered.at(-1)).toMatchObject({ id: 9, m: { type: "trigger", event } });

  let claimed: boolean | undefined;
  hooks.message(
    { type: "trigger-claim", trigger_id: "local-trigger", document_token: "local-token" },
    { tab: { id: 9 }, frameId: 0, documentId: "local-doc" },
    (value: boolean) => (claimed = value)
  );
  expect(claimed).toBe(true);
  const state = {
    v: 1,
    type: "state",
    trigger_id: "local-trigger",
    seq: 1,
    status: "playing",
    word_available: true,
    word: { start: 0, end: 8 }
  };
  await Promise.resolve(hooks.native(state));
  expect(delivered.at(-1)).toEqual({
    id: 9,
    m: { type: "native", event: state, document_token: "local-token" },
    opts: { documentId: "local-doc" }
  });
});

test("file tabs stay excluded when browser file access is disabled", async () => {
  fileAccess = false;
  origins = ["https://example.com/*", "file:///*"];
  const before = registrations.length;
  hooks.permissions();
  await settle();
  expect(registrations.slice(before)).toHaveLength(1);
  expect(registrations.at(-1).matches).toEqual(["https://example.com/*"]);
  let allowed: boolean | undefined;
  hooks.message(
    { type: "site-access" },
    { url: "file:///C:/notes/example.md" },
    (value: boolean) => (allowed = value)
  );
  await settle();
  expect(allowed).toBe(false);
  const deliveredBefore = delivered.length;
  await Promise.resolve(
    hooks.native({
      v: 1,
      type: "trigger-started",
      trigger_id: "blocked-local-trigger",
      source: "double_copy",
      raw_text: "selected"
    })
  );
  expect(delivered.slice(deliveredBefore).some((entry) => entry.m.type === "trigger")).toBe(false);
});

test("read-bubble captures the clicked frame's selection only while the setting is on", async () => {
  const sender = {
    tab: { id: 11 },
    frameId: 0,
    documentId: "bubble-doc",
    url: "https://example.com/page"
  };
  const injectionsBefore = injections.length;
  const deliveredBefore = delivered.length;
  settings.selectionBubble = false;
  hooks.message({ type: "read-bubble" }, sender, () => {});
  await settle();
  expect(injections.length).toBe(injectionsBefore);
  settings.selectionBubble = true;
  hooks.message({ type: "read-bubble" }, sender, () => {});
  await settle();
  expect(injections.length).toBe(injectionsBefore + 1);
  expect(injections.at(-1).target).toEqual({ tabId: 11, documentIds: ["bubble-doc"] });
  const capture = delivered.slice(deliveredBefore).find((entry) => entry.m.type === "capture");
  expect(capture?.id).toBe(11);
});

test("toolbar reads an article only when there is no selection", async () => {
  captureReply = (message) =>
    message.reader ? { text: "article body", document_token: "doc" } : { empty: true };
  const before = delivered.length;
  await Promise.resolve(hooks.click({ id: 7 }));
  const captures = delivered.slice(before).filter((entry) => entry.m.type === "capture");
  expect(captures).toHaveLength(2);
  expect(captures[1].m.reader).toBe(true);
  expect(sent.at(-1)).toMatchObject({ type: "start", text: "article body" });

  captureReply = () => ({ text: "selected", document_token: "doc" });
  const selectedBefore = delivered.length;
  await Promise.resolve(hooks.click({ id: 7 }));
  const selectionCaptures = delivered
    .slice(selectedBefore)
    .filter((entry) => entry.m.type === "capture");
  expect(selectionCaptures).toHaveLength(1);
  expect(sent.at(-1)).toMatchObject({ type: "start", text: "selected" });
});

test("an invalid selection does not fall back to article reading", async () => {
  captureReply = () => ({ error: "Invalid selection" });
  const before = delivered.length;
  const starts = sent.filter((entry) => entry.type === "start").length;
  await Promise.resolve(hooks.click({ id: 7 }));
  expect(delivered.slice(before).filter((entry) => entry.m.type === "capture")).toHaveLength(1);
  expect(sent.filter((entry) => entry.type === "start")).toHaveLength(starts);
});

test("seek controls relay their bounded offset, and bad offsets never reach the host", async () => {
  captureReply = () => ({ text: "selected", document_token: "doc" });
  await Promise.resolve(hooks.click({ id: 7 }));
  const request = sent.filter((x: any) => x.type === "start").at(-1);
  await Promise.resolve(
    hooks.native({
      v: 1,
      type: "accepted",
      request_id: request.request_id,
      reading_id: "seek-reading"
    })
  );
  const sender = { tab: { id: 7 }, frameId: 0, documentId: "browser-doc" };
  hooks.message(
    {
      type: "control",
      reading_id: "seek-reading",
      document_token: "doc",
      action: "seek",
      offset: 42
    },
    sender,
    () => {}
  );
  expect(sent.at(-1)).toEqual({
    v: 1,
    type: "control",
    reading_id: "seek-reading",
    action: "seek",
    offset: 42
  });
  // Out of bounds, fractional, or missing offsets would make the native
  // host's deny_unknown_fields parser drop the relay: none may be forwarded.
  for (const offset of [65537, -1, 4.2, "42", undefined]) {
    hooks.message(
      {
        type: "control",
        reading_id: "seek-reading",
        document_token: "doc",
        action: "seek",
        offset
      },
      sender,
      () => {}
    );
    expect(sent.at(-1).action).toBe("seek");
    expect(sent.at(-1).offset).toBe(42);
  }
  // Ordinary controls still relay without an offset field.
  hooks.message(
    { type: "control", reading_id: "seek-reading", document_token: "doc", action: "pause" },
    sender,
    () => {}
  );
  expect(sent.at(-1)).toEqual({
    v: 1,
    type: "control",
    reading_id: "seek-reading",
    action: "pause"
  });
});

test("onInstalled sends a one-shot hello handshake even with zero permitted origins and stays silent on idle disconnect", async () => {
  hooks.removed(7);
  await settle();
  origins = [];
  settings.automatic = false;
  hooks.permissions();
  await settle();
  const beforeConnects = connectCount;
  const beforeBadges = badgeTexts.length;
  hooks.installed({ reason: "update" });
  await new Promise((r) => setTimeout(r, 10));
  expect(connectCount).toBe(beforeConnects + 1);
  expect(sent.at(-1)).toEqual({ v: 1, type: "hello", automatic: false });
  hooks.disconnect();
  await settle();
  expect(badgeTexts.slice(beforeBadges)).not.toContain("!");
  expect(optionsOpened).toBe(0);
  origins = ["https://example.com/*"];
});

test("onInstalled opens the options page on install only", async () => {
  hooks.installed({ reason: "install" });
  await settle();
  expect(optionsOpened).toBe(1);
  hooks.installed({ reason: "update" });
  hooks.installed({ reason: "chrome_update" });
  await settle();
  expect(optionsOpened).toBe(1);
});

test("toolbar reads a PDF tab by injecting pdf.js into its document before the reader capture", async () => {
  const defaultReply = captureReply;
  let readerHadPdfJs = false;
  captureReply = (message) => {
    if (!message.reader) return { empty: true, pdf: true };
    readerHadPdfJs = injections.some((s) => s.files?.[0] === "pdf.js");
    return { text: "pdf article", document_token: "doc" };
  };
  const before = injections.length;
  await Promise.resolve(hooks.click({ id: 7 }));
  captureReply = defaultReply;
  const started = injections.slice(before);
  expect(started.map((s) => s.files)).toEqual([["content.js"], ["pdf.js"]]);
  expect(started[1].target).toEqual({ tabId: 7, documentIds: ["browser-doc"] });
  expect(readerHadPdfJs).toBe(true);
  expect(sent.at(-1)).toMatchObject({ type: "start", text: "pdf article" });
});

test("pdf-bytes returns a permitted file tab's bytes and refuses every other sender", async () => {
  const savedOrigins = origins;
  const savedFileAccess = fileAccess;
  const realFetch = globalThis.fetch;
  const fetched: string[] = [];
  // SAFETY: the stub answers only the worker's string-URL fetch; it returns a Response, as fetch does.
  globalThis.fetch = (async (url: string) => {
    fetched.push(url);
    return new Response(new Uint8Array([37, 80, 68, 70]));
  }) as typeof fetch;
  const replies: any[] = [];
  const respond = (value: any) => replies.push(value);
  const file = {
    tab: { id: 9 },
    url: "file:///C:/notes/paper.pdf",
    documentId: "doc-file",
    frameId: 0
  };
  try {
    origins = ["file:///*"];
    fileAccess = true;
    hooks.message({ type: "pdf-bytes" }, file, respond);
    await settle();
    expect(fetched).toEqual(["file:///C:/notes/paper.pdf"]);
    // "%PDF" in base64.
    expect(replies).toEqual([{ data: "JVBERg==" }]);

    const web = {
      tab: { id: 8 },
      url: "https://example.com/paper.pdf",
      documentId: "doc-web",
      frameId: 0
    };
    hooks.message({ type: "pdf-bytes" }, web, respond);
    await settle();
    expect(replies.at(-1)).toEqual({ error: "Could not read this PDF." });
    expect(fetched).toHaveLength(1);

    fileAccess = false;
    hooks.message({ type: "pdf-bytes" }, file, respond);
    await settle();
    expect(replies.at(-1)).toEqual({ error: "Could not read this PDF." });
    expect(fetched).toHaveLength(1);
  } finally {
    globalThis.fetch = realFetch;
    origins = savedOrigins;
    fileAccess = savedFileAccess;
  }
});

test("read-pdf next continues the PDF reading with one reader capture in that document", async () => {
  const defaultReply = captureReply;
  captureReply = (message) =>
    message.reader
      ? { text: "next chunk", document_token: "pdf-token" }
      : { text: "selected", document_token: "doc" };
  const before = delivered.length;
  const injectionsBefore = injections.length;
  const startsBefore = sent.filter((x) => x.type === "start").length;
  hooks.message(
    { type: "read-pdf", next: true },
    { tab: { id: 9 }, frameId: 0, documentId: "pdf-doc" },
    () => {}
  );
  await settle();
  captureReply = defaultReply;
  // The continuation skips the selection pass: one reader capture, sent only to the PDF document.
  const captures = delivered.slice(before).filter((entry) => entry.m.type === "capture");
  expect(captures).toHaveLength(1);
  expect(captures[0]).toMatchObject({
    id: 9,
    opts: { documentId: "pdf-doc" },
    m: { type: "capture", reader: true, next: true }
  });
  expect(injections.slice(injectionsBefore).map((s) => s.target)).toEqual([
    { tabId: 9, documentIds: ["pdf-doc"] }
  ]);
  expect(sent.filter((x) => x.type === "start")).toHaveLength(startsBefore + 1);
  expect(sent.at(-1)).toMatchObject({ type: "start", text: "next chunk" });
});

test("read-pdf from a sub-frame, without a document, or with a bad flag is ignored", async () => {
  const before = delivered.length;
  const injectionsBefore = injections.length;
  const startsBefore = sent.filter((x) => x.type === "start").length;
  const pdf = { tab: { id: 9 }, frameId: 0, documentId: "pdf-doc" };
  hooks.message({ type: "read-pdf", next: true }, { ...pdf, frameId: 3 }, () => {});
  hooks.message({ type: "read-pdf", next: true }, { tab: { id: 9 }, frameId: 0 }, () => {});
  hooks.message({ type: "read-pdf", next: true }, { frameId: 0, documentId: "pdf-doc" }, () => {});
  hooks.message({ type: "read-pdf", next: "yes" }, pdf, () => {});
  await settle();
  expect(delivered.length).toBe(before);
  expect(injections.length).toBe(injectionsBefore);
  expect(sent.filter((x) => x.type === "start")).toHaveLength(startsBefore);
});

test("worker relays a webapp page's control calls to CopySpeech and rejects bad relay requests", async () => {
  const realFetch = globalThis.fetch;
  const calls: { url: string; init: RequestInit | undefined }[] = [];
  // SAFETY: the stub accepts the same inputs and returns real Response values like fetch.
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    calls.push({ url: String(url), init });
    if (String(url).endsWith("/status")) return new Response('{"active":false}', { status: 200 });
    return new Response(null, { status: 200 });
  }) as typeof fetch;
  const replies: any[] = [];
  const respond = (value: any) => replies.push(value);
  const sender = {
    tab: { id: 7 },
    frameId: 0,
    documentId: "relay-doc",
    url: "https://example.com/"
  };
  try {
    expect(
      hooks.message({ type: "relay", method: "GET", path: "/status", body: "" }, sender, respond)
    ).toBe(true);
    await settle();
    expect(calls.at(-1)?.url).toBe("http://127.0.0.1:43117/status");
    expect(calls.at(-1)?.init).toMatchObject({ mode: "cors", cache: "no-store" });
    expect(replies.at(-1)).toEqual({ ok: true, status: 200, body: '{"active":false}' });

    hooks.message(
      { type: "relay", method: "POST", path: "/speak", body: '{"text":"hi"}' },
      sender,
      respond
    );
    await settle();
    expect(calls.at(-1)?.url).toBe("http://127.0.0.1:43117/speak");
    expect(calls.at(-1)?.init).toMatchObject({
      method: "POST",
      mode: "no-cors",
      cache: "no-store",
      headers: { "content-type": "text/plain" },
      body: '{"text":"hi"}'
    });
    expect(replies.at(-1)).toEqual({ ok: true, status: 0, body: "" });

    const allowedOrigins = origins;
    origins = [];
    const beforeUnauthorized = calls.length;
    hooks.message(
      { type: "relay", method: "POST", path: "/speak", body: '{"text":"no grant"}' },
      sender,
      respond
    );
    await settle();
    expect(calls.length).toBe(beforeUnauthorized);
    expect(replies.at(-1)).toEqual({
      ok: false,
      status: 0,
      body: "",
      error: "site access required"
    });
    origins = allowedOrigins;

    const before = calls.length;
    hooks.message({ type: "relay", method: "GET", path: "/evil", body: "" }, sender, respond);
    hooks.message(
      { type: "relay", method: "POST", path: "/speak", body: "x".repeat(200001) },
      sender,
      respond
    );
    hooks.message(
      { type: "relay", method: "POST", path: "/speak", body: "\u00e9".repeat(100000) },
      sender,
      respond
    );
    hooks.message(
      { type: "relay", method: "POST", path: "/speak", body: "\u00e9".repeat(100001) },
      sender,
      respond
    );
    await settle();
    expect(calls.length).toBe(before + 1);
    expect(calls.at(-1)?.init?.body).toBe("\u00e9".repeat(100000));
    expect(replies.slice(-4)).toContainEqual({
      ok: false,
      status: 0,
      body: "",
      error: "invalid relay request"
    });
    expect(replies.slice(-4)).toContainEqual({ ok: true, status: 0, body: "" });
    expect(
      replies.slice(-4).filter((reply) => reply.error === "invalid relay request")
    ).toHaveLength(3);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("relay parsers restrict page messages, control routes and worker replies", () => {
  expect(
    parsePageRelayMessage({
      __copyspeechRelay: 1,
      type: "request",
      id: "status-1",
      method: "GET",
      path: "/status",
      body: ""
    })
  ).toEqual({
    type: "request",
    id: { kind: "string", value: "status-1" },
    request: { method: "GET", path: "/status", body: "" }
  });
  for (const message of [
    null,
    [],
    { __copyspeechRelay: 2, type: "ping", id: "x" },
    { __copyspeechRelay: 1, type: "ping", id: {} },
    { __copyspeechRelay: 1, type: "request", id: "x", method: "GET", path: "/speak", body: "" },
    { __copyspeechRelay: 1, type: "request", id: "x", method: "POST", path: "/status", body: "" },
    {
      __copyspeechRelay: 1,
      type: "request",
      id: "x",
      method: "POST",
      path: "/speak",
      body: "x".repeat(200001)
    }
  ])
    expect(parsePageRelayMessage(message)).toBeNull();

  expect(parseRelayRequest({ type: "relay", method: "POST", path: "/speak", body: "{}" })).toEqual({
    method: "POST",
    path: "/speak",
    body: "{}"
  });
  expect(
    parseRelayRequest({ type: "relay", method: "POST", path: "/render", body: "{}" })
  ).toBeNull();
  expect(parseRelayReply({ ok: true, status: 200, body: "ok" })).toEqual({
    ok: true,
    status: 200,
    body: "ok"
  });
  expect(parseRelayReply({ ok: true, status: 600, body: "bad" })).toBeNull();
  expect(parseRelayReply({ ok: true, status: 200, body: "ok", error: 7 })).toBeNull();
});
