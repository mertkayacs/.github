export function scan(text, { repo } = {}) {
  if (!text || typeof text !== "string") return [];

  const normalized = text
    .replace(/[\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF]/gu, "")
    .replace(/\s+/gu, " ")
    .trim();
  const lower = normalized.toLowerCase();
  const hits = new Map();
  const add = (rule, match) => {
    if (!hits.has(rule)) hits.set(rule, match);
  };

  const execWord = /\b(?:iex|invoke-expression)\b/i.test(normalized);
  const fetchWord = /\b(?:irm|iwr|invoke-restmethod|invoke-webrequest)\b/i.test(normalized) ||
    /\b(?:system\.net\.)?webclient\b/i.test(normalized) ||
    /\b(?:downloadstring|downloadfile)\b/i.test(normalized);
  const hasFormatTrick = /\$?\(\s*"[^"]*"\s+-f\s*["'][^"']+["']\s*,/i.test(normalized) ||
    /\["[^"]*"\s*\+\s*"[^"]*"\]/i.test(normalized);
  if (execWord && (fetchWord || /syscache|https?:|\"?\{0\}/i.test(normalized) || hasFormatTrick)) {
    add("powershell-download-exec", normalized.match(/\b(?:iex|invoke-expression)\b.{0,160}/i)?.[0] || "iex");
  }

  const encoded = /(?:-enc(?:odedcommand)?|frombase64string)\b/i.test(normalized);
  const ps = /\b(?:powershell|pwsh)\b/i.test(normalized) || /\biex\b/i.test(normalized);
  if (encoded && ps) add("powershell-encoded", normalized.match(/.{0,80}(?:-enc(?:odedcommand)?|frombase64string).{0,80}/i)?.[0] || "-enc");

  const pipeShell = /\b(?:curl|wget|fetch)\b[^\\n|]*\|\s*(?:sh|bash|zsh|python|node|perl)\b/i.test(normalized) ||
    /\b(?:curl|wget)\b[\s\S]*\|\s*iex\b/i.test(normalized) ||
    /(?:bash\s+<\s*\(\s*(?:curl|wget)\b|sh\s+-c\s*["']?\$\(\s*(?:curl|wget)\b)/i.test(normalized) ||
    /\|\s*iex\b/i.test(normalized);
  if (pipeShell) add("shell-pipe-exec", normalized.match(/(?:bash\s+<\s*\([^\\n]{0,160}|sh\s+-c\s*["']?\$\([^\\n]{0,160}|(?:curl|wget|fetch)[^\\n|]{0,160}\|[^\\n]{0,160}|\|\s*iex)/i)?.[0] || "| sh");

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
    } catch {}
  }

  const shorteners = ["bit.ly", "tinyurl.com", "t.co", "goo.gl", "is.gd", "cutt.ly", "rebrand.ly", "shorturl.at", "rb.gy"];
  for (const host of shorteners) {
    if (new RegExp(`(?:https?:\\/\\/)?(?:www\\.)?${host.replace(".", "\\.")}(?:\\/|$)`, "i").test(normalized)) {
      add("shortener", normalized.match(new RegExp(`(?:https?:\\/\\/)?(?:www\\.)?${host.replace(".", "\\.")}[^\\s]*`, "i"))?.[0] || host);
      break;
    }
  }

  const invites = [
    /(?:https?:\/\/)?(?:www\.)?discord\.gg\//i,
    /(?:https?:\/\/)?(?:www\.)?discord\.com\/invite\//i,
    /(?:https?:\/\/)?(?:www\.)?t\.me\//i,
    /(?:https?:\/\/)?(?:www\.)?telegram\.me\//i,
  ];
  if (invites.some((pattern) => pattern.test(normalized))) {
    add("invite", normalized.match(/(?:https?:\/\/)?(?:www\.)?(?:discord\.gg\/|discord\.com\/invite\/|t\.me\/|telegram\.me\/)[^\s]*/i)?.[0] || "invite");
  }

  return [...hits].map(([rule, match]) => ({ rule, match }));
}
