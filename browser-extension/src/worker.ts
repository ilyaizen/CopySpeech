import {
  parseEvent,
  parseCaptureReply,
  ReadingOwner,
  TriggerOwner,
  type CaptureReply,
  type CopyCommand,
  type NativeEvent,
  type TriggerStarted
} from "./protocol";
import { parseRelayRequest, relayToControl, type RelayReply } from "./relay";

declare const FIREFOX_BUILD: boolean;

// Deliverables are worker-built objects given to chrome.tabs.sendMessage, which
// types its payload through an unresolved generic; hand-roll the variants it
// actually sends and let deliver() stamp the document token.
type DeliverableMessage =
  | { type: "disconnect"; trigger_id?: string }
  | { type: "native"; event: NativeEvent };
type Frame = { tabId: number; frameId: number; documentId: string; token: string };
type Route = Frame & {
  owner: ReadingOwner;
  timer: ReturnType<typeof setTimeout> | null;
};
// A desktop trigger speak (double-copy / hotkey) being followed: the frames
// whose selection matched its text, and its latest state for late claimers.
type Trigger = { owner: TriggerOwner; claims: Frame[]; last: NativeEvent | null };
let route: Route | null = null;
let trigger: Trigger | null = null;
let port: chrome.runtime.Port | null = null;
let automatic = false;
let invocation = 0;
const badge = (text: string, title: string) =>
  Promise.all([chrome.action.setBadgeText({ text }), chrome.action.setTitle({ title })]);
async function deliver(r: Frame, message: DeliverableMessage) {
  await chrome.tabs.sendMessage(
    r.tabId,
    { ...message, document_token: r.token },
    { documentId: r.documentId }
  );
}
async function permittedOrigins() {
  const origins = (await chrome.permissions.getAll()).origins ?? [];
  const fileAccess = await chrome.extension.isAllowedFileSchemeAccess();
  return origins.filter(
    (origin) => /^https?:\/\//.test(origin) || (origin === "file:///*" && fileAccess)
  );
}
async function hasSiteAccess(url: string) {
  if (url.startsWith("file://"))
    return (
      (await chrome.extension.isAllowedFileSchemeAccess()) &&
      (await chrome.permissions.contains({ origins: ["file:///*"] }))
    );
  return (
    /^https?:/.test(url) &&
    (await chrome.permissions.contains({ origins: [new URL(url).origin + "/*"] }))
  );
}
/** A local PDF's bytes, base64, read for a file: tab the user allowed. */
async function localPdfBase64(url: string): Promise<string> {
  if (!(await hasSiteAccess(url))) throw new Error("No file access for this PDF.");
  const response = await fetch(url);
  if (!response.ok) throw new Error(`PDF fetch failed with ${response.status}.`);
  const bytes = new Uint8Array(await response.arrayBuffer());
  let binary = "";
  // Chunks keep String.fromCharCode's argument list short for large PDFs.
  for (let i = 0; i < bytes.length; i += 0x8000)
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}
/** Offer a new trigger speak to every frame of every permitted tab; frames whose selection matches claim it. */
async function announce(e: TriggerStarted) {
  dropTrigger();
  trigger = { owner: new TriggerOwner(e.trigger_id), claims: [], last: null };
  const origins = await permittedOrigins();
  if (!automatic || !origins.length) return;
  const tabs = await chrome.tabs.query({ url: origins });
  await Promise.all(
    tabs.map(async (tab) => {
      if (tab.id === undefined) return;
      await chrome.tabs.sendMessage(tab.id, { type: "trigger", event: e }).catch(() => {});
    })
  );
}
/** Forget the followed trigger; its frames clear their highlights. */
function dropTrigger() {
  const old = trigger;
  trigger = null;
  if (!old) return;
  for (const claim of old.claims)
    void deliver(claim, { type: "disconnect", trigger_id: old.owner.triggerId }).catch(() => {});
}
/** Relay a trigger state to every frame that claimed it. */
function relayTrigger(e: NativeEvent) {
  const t = trigger;
  if (!t || !t.owner.apply(e)) return;
  t.last = e;
  for (const claim of t.claims) void deliver(claim, { type: "native", event: e }).catch(() => {});
  if (t.owner.ended) trigger = null;
}
async function release(disconnected = false) {
  const old = route;
  route = null;
  if (old?.timer) clearTimeout(old.timer);
  if (old) await deliver(old, { type: "disconnect" }).catch(() => {});
  if (!automatic && port) {
    const p = port;
    port = null;
    p.disconnect();
  }
  if (disconnected)
    await badge(
      "!",
      "Open CopySpeech and check native-host installation. Invoke CopySpeech to retry."
    );
}
function connect(silentDisconnect = false) {
  if (port) return port;
  const p = chrome.runtime.connectNative("com.copyspeech.browser");
  port = p;
  // A fresh connection heals the "!" a dead port left behind: the badge
  // text persists across worker restarts, long after the app it blamed for
  // "native-host installation" came back.
  void badge("", "Read with CopySpeech");
  p.onDisconnect.addListener(() => {
    if (port !== p) return;
    port = null;
    dropTrigger();
    void release(!silentDisconnect || route !== null);
  });
  p.onMessage.addListener(async (value) => {
    if (port !== p) return;
    const e = parseEvent(value);
    if (!e) {
      p.disconnect();
      port = null;
      dropTrigger();
      await release(!silentDisconnect || route !== null);
      return;
    }
    if (e.type === "trigger-started") {
      await announce(e);
      return;
    }
    if (e.type === "state" && "trigger_id" in e) {
      relayTrigger(e);
      return;
    }
    const r = route;
    if (!r || !r.owner.apply(e)) return;
    if (r.timer) {
      clearTimeout(r.timer);
      r.timer = null;
    }
    await deliver(r, { type: "native", event: e }).catch(() => {
      if (r.owner.readingId)
        p.postMessage({ v: 1, type: "control", reading_id: r.owner.readingId, action: "stop" });
    });
    if (route !== r) return;
    if (r.owner.ended) {
      await release();
      if (e.type === "rejected") await badge("!", `CopySpeech refused the text: ${e.reason}`);
      else if (e.type === "state" && e.status === "error")
        await badge("!", "CopySpeech could not read the text. Check the app for the error.");
    } else await badge("", "CopySpeech · Reading");
  });
  p.postMessage({ v: 1, type: "hello", automatic });
  return p;
}
/**
 * Read the page's text. A target document limits capture to that frame.
 * `next` continues a PDF reading in the target document: no selection pass, and no pdf.js injection.
 */
async function capture(
  tab?: chrome.tabs.Tab,
  targetDocument?: string,
  allowReader = false,
  next = false
) {
  const generation = ++invocation;
  try {
    if (!tab) tab = (await chrome.tabs.query({ active: true, lastFocusedWindow: true }))[0];
    if (tab?.id === undefined) return;
    const tabId = tab.id;
    const requestId = crypto.randomUUID();
    const frames = await chrome.scripting.executeScript({
      target: targetDocument
        ? { tabId, documentIds: [targetDocument] }
        : { tabId, allFrames: true },
      files: ["content.js"]
    });
    if (generation !== invocation) return;
    if (route?.owner.readingId)
      port?.postMessage({
        v: 1,
        type: "control",
        reading_id: route.owner.readingId,
        action: "stop"
      });
    // Disconnect before capture installs a replacement anchor in the same document.
    await release();
    if (generation !== invocation) return;
    // Ask one frame for its reader article. Null means stop: a stale call, or an error already badged.
    const readArticle = async (documentId: string, continuing: boolean) => {
      const response = await chrome.tabs
        .sendMessage(
          tabId,
          { type: "capture", request_id: requestId, reader: true, next: continuing },
          { documentId }
        )
        .catch(() => null);
      if (generation !== invocation) return null;
      const article = parseCaptureReply(response);
      if (article) return article;
      const reason = response?.error;
      await badge(
        "!",
        Object.prototype.toString.call(reason) === "[object String]"
          ? reason
          : "No readable article found. Select text to read it."
      );
      return null;
    };
    let eligible: { frameId: number; documentId: string; result: CaptureReply }[] = [];
    if (next && targetDocument !== undefined) {
      // A continuation skips the selection pass: its target is the PDF reader document.
      const article = await readArticle(targetDocument, true);
      if (article === null) return;
      eligible = [{ frameId: 0, documentId: targetDocument, result: article }];
    } else {
      const candidates = await Promise.all(
        frames.map(async (frame) => {
          const documentId = frame.documentId;
          if (!documentId) return null;
          const result = await chrome.tabs
            .sendMessage(tabId, { type: "capture", request_id: requestId }, { documentId })
            .catch(() => null);
          if (result === null || result === undefined) return null;
          const reply = parseCaptureReply(result);
          return {
            frameId: frame.frameId,
            documentId,
            result: reply,
            empty: result.empty === true,
            pdf: result.pdf === true,
            error:
              Object.prototype.toString.call(result.error) === "[object String]"
                ? result.error
                : null
          };
        })
      );
      eligible = candidates.flatMap((candidate) =>
        candidate?.result
          ? [
              {
                frameId: candidate.frameId,
                documentId: candidate.documentId,
                result: candidate.result
              }
            ]
          : []
      );
      if (generation !== invocation) return;
      if (
        allowReader &&
        eligible.length === 0 &&
        !candidates.some((candidate) => candidate?.error)
      ) {
        const main = candidates.find((candidate) => candidate?.frameId === 0 && candidate.empty);
        if (main) {
          // pdf: true means the page's PDF reader hook is not loaded: inject pdf.js before the reader
          // capture asks for it. A failed injection leaves no hook, and the capture reports that.
          if (main.pdf && !FIREFOX_BUILD)
            await chrome.scripting
              .executeScript({
                target: { tabId, documentIds: [main.documentId] },
                files: ["pdf.js"]
              })
              .catch(() => null);
          if (generation !== invocation) return;
          const article = await readArticle(main.documentId, false);
          if (article === null) return;
          eligible = [{ frameId: main.frameId, documentId: main.documentId, result: article }];
        }
      }
    }
    if (generation !== invocation) return;
    if (eligible.length !== 1) {
      await badge("!", "Select text in one permitted, ordinary HTML frame.");
      return;
    }
    const { frameId, documentId, result } = eligible[0]!;
    const r: Route = {
      tabId,
      frameId,
      documentId,
      token: result.document_token,
      owner: new ReadingOwner(requestId),
      timer: null
    };
    route = r;
    r.timer = setTimeout(() => {
      if (route === r) void release(true);
    }, 15000);
    connect().postMessage({
      v: 1,
      type: "start",
      request_id: requestId,
      text: result.text
    });
  } catch {
    await release(true);
  }
}
chrome.action.onClicked.addListener((tab) => capture(tab, undefined, true));
chrome.commands.onCommand.addListener(async (command) => {
  if (command === "read-selection") await capture(undefined, undefined, true);
});
chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  if (info.menuItemId === "read-selection") await capture(tab);
  if (info.menuItemId === "companion-settings") await chrome.runtime.openOptionsPage();
});
let pendingRelays = 0;
let relayKeepAlive: ReturnType<typeof setInterval> | null = null;
/** Keep the service worker alive while a long `/speak wait` request is pending. */
async function relayRequest(message: CopyCommand): Promise<RelayReply> {
  const request = parseRelayRequest(message);
  if (request === null) return { ok: false, status: 0, body: "", error: "invalid relay request" };
  pendingRelays += 1;
  if (pendingRelays === 1) {
    relayKeepAlive = setInterval(() => {
      void chrome.runtime.getPlatformInfo().catch(() => {});
    }, 20000);
    // SAFETY: in Node tests setInterval returns a Timer with unref(); in browsers it is a number.
    (relayKeepAlive as { unref?: () => void }).unref?.();
  }
  try {
    return await relayToControl(request.method, request.path, request.body);
  } finally {
    pendingRelays -= 1;
    if (pendingRelays === 0 && relayKeepAlive !== null) {
      clearInterval(relayKeepAlive);
      relayKeepAlive = null;
    }
  }
}
chrome.runtime.onMessage.addListener((message: CopyCommand, sender, respond) => {
  if (message.type === "relay") {
    const url = sender.url;
    if (sender.tab?.id === undefined || url === undefined) {
      respond({ ok: false, status: 0, body: "", error: "site access required" });
      return;
    }
    void hasSiteAccess(url).then(
      (allowed) => {
        if (!allowed) {
          respond({ ok: false, status: 0, body: "", error: "site access required" });
          return;
        }
        void relayRequest(message).then(respond);
      },
      () => respond({ ok: false, status: 0, body: "", error: "site access required" })
    );
    return true;
  }
  // A page copy pings us (content.ts): a clipboard copy fires no extension
  // event, so without this the worker — and its native-host port — stay
  // asleep exactly when a double-copy trigger needs them. A cold worker runs
  // the full initialize for the real `automatic` value; a warm worker only
  // reconnects a port that died and nothing else has revived.
  if (message.type === "wake") {
    if (!automatic || !port) void initialize(false);
    return;
  }
  const r = route;
  if (message.type === "pdf-bytes") {
    // Only the file: tab that asked. Any other sender is refused, never fetched.
    const url = sender.url;
    if (url === undefined || !url.startsWith("file:") || !sender.documentId) {
      respond({ error: "Could not read this PDF." });
      return;
    }
    void localPdfBase64(url).then(
      (data) => respond({ data }),
      () => respond({ error: "Could not read this PDF." })
    );
    return true;
  }
  if (message.type === "site-access") {
    if (!sender.url) {
      respond(false);
      return;
    }
    void hasSiteAccess(sender.url).then(respond, () => respond(false));
    return true;
  }
  if (message.type === "settings" && sender.url === chrome.runtime.getURL("options.html")) {
    void initialize().then(
      () => respond({ ok: true }),
      () => respond({ error: "Could not apply settings. Try again." })
    );
    return true;
  }
  if (message.type === "read-pdf") {
    // Only the PDF's top frame reads its own reader. Any other sender, or a bad flag, is ignored.
    const tab = sender.tab;
    const documentId = sender.documentId;
    if (tab?.id === undefined || !documentId || sender.frameId !== 0) return;
    if (message.next !== true && message.next !== false) return;
    void capture(tab, documentId, true, message.next);
    return;
  }
  if (message.type === "read-bubble") {
    if (sender.tab?.id === undefined || !sender.documentId || !sender.url) return;
    const tab = sender.tab;
    const documentId = sender.documentId;
    void chrome.storage.local.get("selectionBubble").then(async (settings) => {
      if (settings.selectionBubble === false || !(await hasSiteAccess(sender.url!))) return;
      // The click's frame holds the selection: read that frame.
      await capture(tab, documentId);
    });
    return;
  }
  if (message.type === "trigger-claim") {
    const t = trigger;
    const tabId = sender.tab?.id;
    const { frameId, documentId } = sender;
    if (
      !t ||
      t.owner.ended ||
      message.trigger_id !== t.owner.triggerId ||
      tabId === undefined ||
      frameId === undefined ||
      !documentId
    ) {
      respond(false);
      return;
    }
    const frame: Frame = { tabId, frameId, documentId, token: message.document_token };
    t.claims.push(frame);
    // States sent before the claim landed: catch the frame up.
    if (t.last) void deliver(frame, { type: "native", event: t.last }).catch(() => {});
    respond(true);
    return;
  }
  if (message.type !== "control") return;
  if ("trigger_id" in message) {
    // Trigger speaks never seek: the content script sends seek controls only
    // for page-started reader readings, so an offset here is not expected.
    if (message.action === "seek") return;
    const t = trigger;
    const claimant = t?.claims.some(
      (c) =>
        c.tabId === sender.tab?.id &&
        c.frameId === sender.frameId &&
        c.documentId === sender.documentId &&
        c.token === message.document_token
    );
    if (!t || !claimant || message.trigger_id !== t.owner.triggerId) return;
    port?.postMessage({
      v: 1,
      type: "control",
      trigger_id: t.owner.triggerId,
      action: message.action
    });
    return;
  }
  if (
    !r ||
    sender.tab?.id !== r.tabId ||
    sender.frameId !== r.frameId ||
    sender.documentId !== r.documentId ||
    message.document_token !== r.token ||
    message.reading_id !== r.owner.readingId
  )
    return;
  // A seek frame must carry a bounded offset: the native host's protocol is
  // deny_unknown_fields and an unbounded or missing one would drop the relay.
  if (message.action === "seek") {
    const { offset } = message;
    if (offset === undefined || !Number.isSafeInteger(offset) || offset < 0 || offset > 65536)
      return;
    port?.postMessage({
      v: 1,
      type: "control",
      reading_id: r.owner.readingId,
      action: "seek",
      offset
    });
    return;
  }
  port?.postMessage({
    v: 1,
    type: "control",
    reading_id: r.owner.readingId,
    action: message.action
  });
});
chrome.tabs.onRemoved.addListener((tabId) => {
  if (route?.tabId === tabId) {
    if (route.owner.readingId)
      port?.postMessage({
        v: 1,
        type: "control",
        reading_id: route.owner.readingId,
        action: "stop"
      });
    void release();
  }
});
chrome.tabs.onUpdated.addListener((tabId, change) => {
  if (route?.tabId === tabId && change.status === "loading") {
    if (route.owner.readingId)
      port?.postMessage({
        v: 1,
        type: "control",
        reading_id: route.owner.readingId,
        action: "stop"
      });
    void release();
  }
});
chrome.permissions.onRemoved.addListener(() => {
  void initialize();
});
chrome.permissions.onAdded.addListener(() => {
  void initialize();
});
// Serialize registration updates when permission and settings events arrive together.
let initialization = Promise.resolve();
function initialize(refreshScripts = true) {
  initialization = initialization.catch(() => {}).then(() => applySettings(refreshScripts));
  return initialization;
}
async function applySettings(refreshScripts: boolean) {
  const settings = await chrome.storage.local.get(["automatic", "selectionBubble"]);
  const origins = await permittedOrigins();
  // On unless turned off; it still needs at least one permitted website.
  automatic = settings.automatic !== false && origins.length > 0;
  port?.postMessage({ v: 1, type: "hello", automatic });
  if (automatic) connect();
  else if (!route) await release();
  // A copy can revive the port without reinjecting every permitted frame.
  if (!refreshScripts) return;
  // "paragraph-hover" is a legacy id: installed browsers keep this registration across updates.
  const scripts = await chrome.scripting.getRegisteredContentScripts({ ids: ["paragraph-hover"] });
  // The Read aloud bubble and trigger highlighting need the content script
  // already present in permitted pages (a trigger arrives with no user gesture).
  if ((settings.selectionBubble !== false || automatic) && origins.length) {
    const script = {
      id: "paragraph-hover",
      matches: origins,
      js: ["content.js"],
      allFrames: true,
      runAt: "document_idle" as const
    };
    if (scripts.length) await chrome.scripting.updateContentScripts([script]);
    else await chrome.scripting.registerContentScripts([script]);
    // Apply immediately to already-open permitted pages; future pages use registration.
    const tabs = await chrome.tabs.query({ url: origins });
    await Promise.all(
      tabs.map(async (tab) => {
        if (tab.id === undefined) return;
        await chrome.scripting
          .executeScript({
            target: { tabId: tab.id, allFrames: true },
            files: ["content.js"]
          })
          .catch(() => {});
      })
    );
  } else if (scripts.length) {
    await chrome.scripting.unregisterContentScripts({ ids: ["paragraph-hover"] });
  }
  const tabs = await chrome.tabs.query({});
  await Promise.all(
    tabs.map(async (tab) => {
      if (tab.id === undefined) return;
      // Ask each injected frame about its own origin; cross-origin frames can have
      // different grants from their containing tab.
      await chrome.tabs.sendMessage(tab.id, { type: "refresh-site-access" }).catch(() => {});
    })
  );
}
chrome.runtime.onStartup.addListener(() => {
  void initialize();
});
chrome.runtime.onInstalled.addListener((details) => {
  // Website access starts empty and needs a click, so show the options page first.
  if (details.reason === "install") void chrome.runtime.openOptionsPage();
  // Menus persist across worker restarts; reading lastError silences the
  // duplicate-id error an extension reload can raise.
  chrome.contextMenus.create(
    { id: "read-selection", title: "Read with CopySpeech", contexts: ["selection"] },
    () => chrome.runtime.lastError
  );
  chrome.contextMenus.create(
    { id: "companion-settings", title: "CopySpeech Companion settings", contexts: ["action"] },
    () => chrome.runtime.lastError
  );
  void initialize().then(() => {
    if (port || automatic || route) return;
    const p = connect(true);
    const timer = setTimeout(() => {
      if (port === p && !automatic && !route) void release();
    }, 1500);
    // SAFETY: In Node.js/bun, setTimeout returns a Timer with unref(); in browsers it's a number.
    // The optional chaining guards the call; no-op when unref is absent.
    (timer as { unref?: () => void }).unref?.();
  });
});
void initialize();
