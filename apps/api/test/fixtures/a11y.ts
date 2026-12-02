// Automated accessibility checks for the screens (the design pack asks for these on every build; WCAG 2.2 AA is the target).
export function a11yProblems(html: string): string[] {
  const out: string[] = [];
  if ((html.match(/<h1[\s>]/g) ?? []).length !== 1) out.push('there must be exactly one h1');
  if (!/<html lang="[A-Za-z-]+"/.test(html)) out.push('no page language');
  if (!/<title>[^<]+<\/title>/.test(html)) out.push('no title');
  if (!/<main id="main"/.test(html)) out.push('no main landmark');
  if (!/<a class="skip" href="#main">/.test(html)) out.push('no skip link');
  const ids = [...html.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]!);
  const dupes = ids.filter((x, i) => ids.indexOf(x) !== i);
  if (dupes.length) out.push(`duplicate ids: ${[...new Set(dupes)].slice(0, 3).join(', ')}`);
  const labelled = new Set([...html.matchAll(/<label[^>]*\sfor="([^"]+)"/g)].map((m) => m[1]!));
  for (const m of html.matchAll(/<(input|select|textarea)\b([^>]*)>/g)) {
    const attrs = m[2]!; const type = /type="([^"]+)"/.exec(attrs)?.[1] ?? 'text';
    if (type === 'hidden' || type === 'submit') continue;
    const cid = /\sid="([^"]+)"/.exec(attrs)?.[1];
    if (!cid || !labelled.has(cid)) out.push(`a ${m[1]} (${type}${cid ? ` ${cid}` : ''}) has no label`);
  }
  for (const t of html.split('<table').slice(1)) if (!/^[^>]*>\s*<caption/.test(t)) out.push('a table has no caption');
  if (html.includes('<table') && !/<th scope="(col|row)"/.test(html)) out.push('table headers have no scope');
  for (const f of html.split('<fieldset').slice(1)) if (!/^[^>]*>\s*<legend/.test(f)) out.push('a fieldset has no legend');
  for (const f of html.matchAll(/<form\b([^>]*)>([\s\S]*?)<\/form>/g)) { if (!/method="post"/.test(f[1]!)) out.push('a form does not post'); // The sign-in form has no token because there is no session to tie one to yet; the same-site check covers it (tested above).
    if (!/action="\/ui\/signin"/.test(f[1]!) && !/name="_csrf"/.test(f[2]!)) out.push('a form has no form token'); }
  for (const b of html.matchAll(/<button\b[^>]*>([\s\S]*?)<\/button>/g)) if (b[1]!.replace(/<[^>]+>/g, '').trim() === '') out.push('a button has no text');
  // Several items on a page share headings, so an item must not be a named landmark (that gives duplicate landmarks).
  if (/<section\b[^>]*aria-labelledby/.test(html)) out.push('a section with aria-labelledby makes a landmark; use a group');
  const regions = [...html.matchAll(/role="region"[^>]*aria-label="([^"]*)"/g)].map((m) => m[1]!);
  const dupRegions = regions.filter((x, i) => regions.indexOf(x) !== i);
  if (dupRegions.length) out.push(`duplicate landmark names: ${[...new Set(dupRegions)].join(', ')}`);
  if (/<img\b/.test(html)) out.push('an image is present (none expected)');
  return out;
}
