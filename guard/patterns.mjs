// Rules that are safe to act on. Every other rule is recorded only, so a
// legitimate link is never removed.
export const HIGH_RULES = new Set(["powershell-download-exec", "powershell-encoded", "shell-pipe-exec", "lolbin"]);

export function scan(text, { repo } = {}) {
  if (!text || typeof text !== "string") return [];

  const normalized = text
    .replace(/[\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF]/gu, "")
    .replace(/\s+/gu, " ")
    .trim();
  const hits = new Map();
  const add = (rule, match) => {
    if (!hits.has(rule)) hits.set(rule, match);
  };

  // iex only counts with a fetch word or string building close to it, so a
  // plain mention (Elixir's `iex -S mix`, a link elsewhere) does not match.
  const fetchWord = /\b(?:irm|iwr|invoke-restmethod|invoke-webrequest|webclient|downloadstring|downloadfile)\b/i;
  const stringBuild = /["']\s*-f\s*["']|\[char\]|-join\b/i;
  for (const exec of normalized.matchAll(/\b(?:iex|invoke-expression)\b/gi)) {
    const near = normalized.slice(Math.max(0, exec.index - 200), exec.index + 200);
    if (fetchWord.test(near) || stringBuild.test(near)) {
      add("powershell-download-exec", normalized.slice(exec.index, exec.index + 160));
      break;
    }
  }

  const encoded = /(?:-enc(?:odedcommand)?|frombase64string)\b/i.test(normalized);
  const ps = /\b(?:powershell|pwsh)\b/i.test(normalized) || /\biex\b/i.test(normalized);
  if (encoded && ps) add("powershell-encoded", normalized.match(/.{0,80}(?:-enc(?:odedcommand)?|frombase64string).{0,80}/i)?.[0] || "-enc");

  // Whitespace is already collapsed, so these also match a command split over lines.
  const shell = "(?:sudo\\s+(?:-\\S+\\s+)*)?(?:sh|bash|zsh|python[\\d.]*|node|perl)\\b";
  const pipeShell = [
    new RegExp(`\\b(?:curl|wget)\\b[^|]{0,300}\\|\\s*${shell}`, "i"),
    new RegExp(`\\bfetch\\b[^|]{0,300}https?:\\/\\/[^|]{0,300}\\|\\s*${shell}`, "i"),
    /\b(?:curl|wget|irm|iwr|invoke-restmethod|invoke-webrequest)\b[^|]{0,300}\|\s*(?:iex|invoke-expression)\b/i,
    /bash\s+<\s*\(\s*(?:curl|wget)\b.{0,160}/i,
    /sh\s+-c\s*["']?\$\(\s*(?:curl|wget)\b.{0,160}/i,
  ];
  for (const pattern of pipeShell) {
    const match = normalized.match(pattern);
    if (match) {
      add("shell-pipe-exec", match[0].slice(0, 160));
      break;
    }
  }

  const lolbins = [
    /mshta\s+https?:/i,
    /certutil\s+-urlcache/i,
    /rundll32(?:\.exe)?\s+[^\n]*https?:/i,
    /regsvr32(?:\.exe)?\s+\/i:https?:/i,
    /bitsadmin(?:\.exe)?\s+\/transfer/i,
  ];
  for (const pattern of lolbins) {
    const match = normalized.match(pattern);
    if (match) {
      add("lolbin", match[0]);
      break;
    }
  }

  const shorteners = ["bit.ly", "tinyurl.com", "t.co", "goo.gl", "is.gd", "cutt.ly", "rebrand.ly", "shorturl.at", "rb.gy"];
  const hostIs = (host, name) => host === name || host === `www.${name}`;
  const urlPattern = /https?:\/\/[^\s<>)\]}"']+/gi;
  for (const match of normalized.matchAll(urlPattern)) {
    let url = match[0].replace(/[.,;!?]+$/g, "");
    try {
      const parsed = new URL(url);
      const host = parsed.hostname.toLowerCase();
      const path = parsed.pathname.toLowerCase();
      const extMatch = /\.(?:exe|msi|scr|bat|cmd|ps1|vbs|jar|apk|dmg|zip|rar|7z|tar\.gz|iso)(?:$|[?#])/i.test(url);
      if (extMatch) {
        const isReleaseAsset = repo && /github\.com\//i.test(url) &&
          url.toLowerCase().includes(`${repo.toLowerCase()}/releases/`);
        if (!isReleaseAsset) add("exe-or-archive-link", url);
      }

      const fileHosts = [
        "mediafire.com", "mega.nz", "gofile.io", "anonfiles.com", "transfer.sh",
        "pixeldrain.com", "pastebin.com", "paste.ee", "hastebin.com",
      ];
      const topDomains = ["sbs", "top", "xyz", "click"];
      const isFileHost = fileHosts.includes(host) ||
        host.endsWith(".mediafire.com") ||
        (host === "dropbox.com" && /^\/s\//.test(path)) ||
        (host === "drive.google.com" && /^\/file\//.test(path)) ||
        ((host === "pastebin.com" || host === "paste.ee") && /\/raw(?:\/|$)/.test(path)) ||
        topDomains.includes(host.split(".").pop());
      if (isFileHost) add("file-host", url);

      if (shorteners.some((name) => hostIs(host, name))) add("shortener", url);
      if (["discord.gg", "t.me", "telegram.me"].some((name) => hostIs(host, name)) ||
        (hostIs(host, "discord.com") && path.startsWith("/invite/"))) add("invite", url);
    } catch {}
  }

  // Links written without a scheme. The left boundary keeps react.co or art.me from matching t.co or t.me.
  const bare = normalized.replace(urlPattern, " ");
  const bareLink = (names) => bare.match(new RegExp(`(?<![\\w.-])(?:www\\.)?(?:${names.join("|").replace(/\./g, "\\.")})\\/\\S*`, "i"))?.[0];
  const bareShortener = bareLink(shorteners);
  if (bareShortener) add("shortener", bareShortener);
  const bareInvite = bareLink(["discord.gg", "discord.com/invite", "t.me", "telegram.me"]);
  if (bareInvite) add("invite", bareInvite);

  return [...hits].map(([rule, match]) => ({ rule, match }));
}
