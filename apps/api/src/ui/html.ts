/** HTML helpers for the screens. There is no JavaScript anywhere: pages are plain forms. Every dynamic value is escaped. */
export const esc = (s: unknown): string =>
  String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');

/** Text taken from an uploaded file, made safe to show: control and direction characters are replaced, it is shortened, then escaped. */
export const disp = (s: string, max = 200): string => {
  const t = s.replace(/[\u0000-\u001f\u007f-\u009f\u061c\u200b-\u200f\u202a-\u202e\u2060-\u2064\u2066-\u2069\ufeff]/g, ' ');
  return esc(t.length > max ? `${t.slice(0, max)}...` : t);
};

export interface Flash { readonly kind: 'ok' | 'error'; readonly text: string; /** Bold word before the text; defaults to "Saved." or "Not saved." */ readonly label?: string }
export interface LayoutOptions {
  readonly title: string;
  /** The environment banner (permanent in test environments; none in production). */
  readonly banner: string | null;
  readonly body: string;
  /** Present when someone is signed in: shows who, and a sign-out button. */
  readonly user?: { readonly label: string; readonly csrf: string; readonly rules?: boolean };
  readonly flash?: Flash;
}

export function layout(o: LayoutOptions): string {
  const flash = o.flash
    ? `<div class="flash ${o.flash.kind}" role="${o.flash.kind === 'error' ? 'alert' : 'status'}"><strong>${esc(o.flash.label ?? (o.flash.kind === 'error' ? 'Not saved.' : 'Saved.'))}</strong> ${esc(o.flash.text)}</div>`
    : '';
  const nav = o.user
    ? `<nav aria-label="Main"><a href="/ui/imports">Imports</a>${o.user.rules ? '<a href="/ui/rules">Rules</a>' : ''}
        <span class="who">Signed in as ${esc(o.user.label)}</span>
        <form method="post" action="/ui/signout" class="inline"><input type="hidden" name="_csrf" value="${esc(o.user.csrf)}"><button type="submit" class="link">Sign out</button></form></nav>`
    : '';
  return `<!doctype html>
<html lang="en-IN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<title>${esc(o.title)} | Care Pathway</title>
<link rel="stylesheet" href="/ui/app.css">
</head>
<body>
<a class="skip" href="#main">Skip to the content</a>
<header>
${o.banner ? `<div class="banner" role="note">${esc(o.banner)}</div>` : ''}
<div class="top"><p class="brand">Care Pathway <span>Import review</span></p>${nav}</div>
</header>
<main id="main" tabindex="-1">
${flash}
${o.body}
</main>
<footer><p>Test environment. This screen stores pathway documents; it holds no patient data. Sign-in here is a test sign-in with no real authentication.</p></footer>
</body>
</html>`;
}

export const fmtTime = (iso: string): string => `${iso.slice(0, 10)} ${iso.slice(11, 16)} UTC`;
export const baseName = (p: string): string => p.split('/').pop() ?? p;
export const folderOf = (p: string): string => (p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '(top of the ZIP)');
