export const UTM = "utm_source=herdr&utm_medium=gallery&utm_campaign=lusor-phones";
export const PHONES_URL = `https://app.lusor.ai/phones?${UTM}`;
export const API_KEYS_URL = `https://app.lusor.ai/settings/api-keys?${UTM}`;
export const DEFAULT_WDA_URL = "http://127.0.0.1:8100";
export const SELECTED = "lusor-phones.selected";
export const USER_AGENT = "lusor-herdr/0.1.0";

export const FIND_ADB = [
  "command -v adb && exit 0",
  'for d in "$ANDROID_HOME" "$ANDROID_SDK_ROOT" "$HOME/Library/Android/sdk" "$HOME/Android/Sdk"; do',
  '  [ -n "$d" ] && [ -x "$d/platform-tools/adb" ] && echo "$d/platform-tools/adb" && exit 0',
  "done",
  "exit 1",
].join("\n");

export const NODE_IN_LOGIN_SHELL = [
  'case "${SHELL##*/}" in',
  "  fish) exec \"$SHELL\" -lic 'exec node $argv' \"$@\" ;;",
  "  sh|bash|zsh|dash|ksh) exec \"$SHELL\" -lic 'exec node \"$@\"' node \"$@\" ;;",
  '  *) exec node "$@" ;;',
  "esac",
].join("\n");

const LINKS = {
  usb: "USB",
  wifi: "Wi-Fi",
  emulator: "Emulator",
  simulator: "Simulator",
  cloud: "Lusor Cloud Phone",
  paired: "Paired phone",
};
const PLATFORMS = { android: "Android", ios: "iPhone" };
const ADB_STATES = { device: "Ready", unauthorized: "Allow debugging on the phone", offline: "Offline", authorizing: "Authorizing", "no permissions": "Allow USB access on this computer" };

export function lastJson(stdout) {
  const line = stdout.trim().split("\n").findLast((l) => l.trim().startsWith("{"));
  try {
    return line ? JSON.parse(line) : null;
  } catch {
    return null;
  }
}

export function androidLink(serial) {
  if (/^emulator-\d+$/.test(serial)) return "emulator";
  if (/:\d+$/.test(serial) || serial.includes("._adb-tls-")) return "wifi";
  return "usb";
}

export function androidPhones(stdout, adb) {
  return stdout.split("\n").flatMap((line) => {
    const [serial, word, ...rest] = line.trim().split(/\s+/);
    // adb writes "no permissions" as a two-word state, followed by a parenthesised hint.
    const state = word === "no" && rest[0] === "permissions" ? "no permissions" : word;
    if (!serial || !state || serial === "List" || serial.startsWith("*") || !/^[\w.:@%-]+$/.test(serial)) return [];
    const model = rest.find((part) => part.startsWith("model:"))?.slice(6).replaceAll("_", " ");
    return [{
      key: `adb:${serial}`,
      route: "adb",
      platform: "android",
      link: androidLink(serial),
      name: model || serial,
      detail: serial,
      ready: state === "device",
      state: ADB_STATES[state] ?? state,
      serial,
      adb,
    }];
  });
}

export function wdaUrl(raw) {
  let url;
  try {
    url = new URL(String(raw ?? "").trim());
  } catch {
    return null;
  }
  if ((url.protocol !== "http:" && url.protocol !== "https:") || url.username || url.password || url.search || url.hash) return null;
  return `${url.origin}${url.pathname.replace(/\/+$/, "")}`;
}

export function iphone(url, status) {
  const value = status?.value;
  if (!value || value.ready !== true || typeof value.ios !== "object") return null;
  const host = new URL(url).hostname;
  const loopback = host === "127.0.0.1" || host === "localhost" || host === "[::1]";
  const version = typeof value.os?.version === "string" ? value.os.version : null;
  return {
    key: `wda:${url}`,
    route: "wda",
    platform: "ios",
    link: value.ios.simulatorVersion ? "simulator" : loopback ? "usb" : "wifi",
    name: version ? `iPhone, iOS ${version}` : "iPhone",
    detail: url.replace(/^https?:\/\//, ""),
    ready: true,
    state: "Ready",
    url,
  };
}

export function cloudPhone(d) {
  return {
    key: `cloud:${d.id}`,
    route: "cloud",
    platform: d.platform === "ios" ? "ios" : "android",
    link: d.tier === "cloud" ? "cloud" : "paired",
    name: d.name,
    detail: d.id,
    ready: d.connected,
    state: d.connected ? "Online" : "Offline",
    id: d.id,
  };
}

export function label(phone) {
  return `${PLATFORMS[phone.platform]} · ${LINKS[phone.link]}`;
}

export function commandArgv(verb, phone, typed, record) {
  const value = typed.trim();
  const positional = [];
  if (verb === "run") {
    if (!value) return { error: "Type a task first, such as: Open Settings and turn on dark mode." };
    if (value.startsWith("-")) return { error: "A task can't start with a dash." };
    positional.push(value);
  } else if (verb === "scrape" || verb === "crawl") {
    if (!/^app:\/\/\S+$/.test(value)) return { error: "Scrape and Crawl take an app:// address, such as app://settings." };
    positional.push(value);
  } else if (verb === "browser") {
    if (phone.platform !== "android") return { error: "Browser opens Chrome on an Android phone." };
  } else {
    return { error: `Unknown action ${verb}.` };
  }
  const target = phone.route === "adb" ? ["--device", phone.serial]
    : phone.route === "wda" ? ["--wda-url", phone.url]
    : ["--cloud", "--device", phone.id];
  const recording = record && phone.route !== "cloud" && verb !== "browser" ? ["--record"] : [];
  const launcher = phone.route === "cloud" ? ["env", `LUSOR_USER_AGENT=${USER_AGENT}`] : [];
  return { argv: [...launcher, "npx", "--yes", "lusor-ai", verb, ...positional, ...target, ...recording] };
}
