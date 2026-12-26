// The browser's own page cannot always reach CopySpeech on loopback: content
// blockers (uBlock Lite's local-network rule), Private/Local Network Access,
// and mixed-content rules can reject the fetch. The extension already has site
// access and a service worker, whose fetch is not subject to those page rules,
// so the page can relay its control-server calls through this worker.
export const CONTROL_URL = "http://127.0.0.1:43117";
export const RELAY_MAX_BODY = 200_000;
const GET_PATHS = new Set(["/health", "/status"]);
const POST_PATHS = new Set(["/speak", "/stop", "/pause", "/resume", "/seek"]);

export type RelayMethod = "GET" | "POST";
export type RelayReply = { ok: boolean; status: number; body: string; error?: string };
export type PageRelayMessage =
  | { type: "ping"; id: PageRelayId }
  | { type: "request"; id: PageRelayId; request: RelayRequest };
export type RelayRequest = { method: RelayMethod; path: string; body: string };
type PageRelayId = { kind: "string"; value: string } | { kind: "number"; value: number };

type WireMessage = Parameters<Parameters<(typeof chrome.runtime.onMessage)["addListener"]>[0]>[0];

const tag = (value: WireMessage): string => Object.prototype.toString.call(value).slice(8, -1);
const str = (value: WireMessage): string | null => (tag(value) === "String" ? value : null);
function pageRelayId(value: WireMessage): PageRelayId | null {
  if (tag(value) === "String") {
    const text = str(value);
    if (text === null || text.length === 0 || text.length > 128) return null;
    return { kind: "string", value: text };
  }
  if (tag(value) === "Number" && Number.isSafeInteger(value) && Number(value) >= 0)
    return { kind: "number", value: Number(value) };
  return null;
}
const object = (
  value: WireMessage
): {
  type?: WireMessage;
  channel?: WireMessage;
  id?: WireMessage;
  method?: WireMessage;
  path?: WireMessage;
  body?: WireMessage;
  ok?: WireMessage;
  status?: WireMessage;
  error?: WireMessage;
} | null =>
  tag(value) === "Object"
    ? {
        type: value.type,
        channel: value.__copyspeechRelay,
        id: value.id,
        method: value.method,
        path: value.path,
        body: value.body,
        ok: value.ok,
        status: value.status,
        error: value.error
      }
    : null;

function requestFields(
  method: string | null,
  path: string | null,
  body: string | null
): RelayRequest | null {
  if (method === "GET" && path !== null && GET_PATHS.has(path) && body === "")
    return { method, path, body };
  if (
    method === "POST" &&
    path !== null &&
    POST_PATHS.has(path) &&
    body !== null &&
    new TextEncoder().encode(body).byteLength <= RELAY_MAX_BODY
  )
    return { method, path, body };
  return null;
}

/** Parse a page message before it can reach the extension runtime. */
export function parsePageRelayMessage(value: WireMessage): PageRelayMessage | null {
  const message = object(value);
  if (message === null || message.channel !== 1) return null;
  const id = pageRelayId(message.id);
  if (id === null) return null;
  if (message.type === "ping") return { type: "ping", id };
  if (message.type !== "request") return null;
  const request = requestFields(str(message.method), str(message.path), str(message.body));
  return request === null ? null : { type: "request", id, request };
}

/** Validate one page relay request before it can reach the control server. */
export function parseRelayRequest(value: WireMessage): RelayRequest | null {
  const message = object(value);
  if (message === null || message.type !== "relay") return null;
  return requestFields(str(message.method), str(message.path), str(message.body));
}

/** Parse the worker's reply before publishing it back into the page. */
export function parseRelayReply(value: WireMessage): RelayReply | null {
  const message = object(value);
  if (message === null) return null;
  const ok = message.ok === true || message.ok === false ? message.ok : null;
  const body = str(message.body);
  const status = Number.isSafeInteger(message.status) ? Number(message.status) : null;
  let error: string | undefined;
  if (message.error === undefined) error = undefined;
  else {
    error = str(message.error) ?? "";
    if (error === "") return null;
  }
  if (ok === null || body === null || status === null || status < 0 || status > 599) return null;
  return error === undefined ? { ok, status, body } : { ok, status, body, error };
}

/** Make one control-server call from the extension origin. */
export async function relayToControl(
  method: RelayMethod,
  path: string,
  body: string
): Promise<RelayReply> {
  const url = CONTROL_URL + path;
  try {
    if (method === "GET") {
      if (path === "/health") {
        // /health has no CORS header: an opaque response still proves a listener answered.
        await fetch(url, { mode: "no-cors", cache: "no-store" });
        return { ok: true, status: 0, body: "" };
      }
      const response = await fetch(url, { mode: "cors", cache: "no-store" });
      return { ok: response.ok, status: response.status, body: await response.text() };
    }
    await fetch(url, {
      method: "POST",
      mode: "no-cors",
      cache: "no-store",
      headers: { "content-type": "text/plain" },
      body
    });
    return { ok: true, status: 0, body: "" };
  } catch (error) {
    return {
      ok: false,
      status: 0,
      body: "",
      error: error instanceof Error ? error.message : String(error)
    };
  }
}
