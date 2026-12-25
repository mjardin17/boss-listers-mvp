// Remembers which page Josh was on before this one, so "go back" works from chat.
// Kept for this app session only; it holds page paths, nothing else.
const KEY = "boss_page_trail";
const MAX = 20;

function read() {
  try {
    const list = JSON.parse(sessionStorage.getItem(KEY) || "[]");
    return Array.isArray(list) ? list.filter((path) => typeof path === "string") : [];
  } catch {
    return [];
  }
}

const clean = (path) => String(path || "").split(/[?#]/)[0];

export function recordPage(path) {
  const page = clean(path);
  if (!page || page === "/login") return;
  const list = read();
  if (list[list.length - 1] === page) return;
  // Going back steps the trail back, so "go back" twice does not bounce.
  if (list[list.length - 2] === page) list.pop();
  else list.push(page);
  try { sessionStorage.setItem(KEY, JSON.stringify(list.slice(-MAX))); } catch {}
}

export function previousPage(current) {
  return read().reverse().find((page) => page !== clean(current)) || "";
}

/** Same-site paths and the explicitly approved Pinterest developer fix page. */
export function safePath(path) {
  if (path === "https://developers.pinterest.com/apps/") return path;
  return typeof path === "string" && path.startsWith("/") && !path.startsWith("//") && !path.includes("\\") ? path : "";
}
