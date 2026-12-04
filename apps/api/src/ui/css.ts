/** One small stylesheet, served from /ui/app.css (the content security policy allows no inline styles). Rem units, so text scaling works. */
export const APP_CSS = `
:root{--ink:#1a1a1a;--muted:#4a4a4a;--paper:#ffffff;--soft:#f3f5f8;--line:#b9c0cc;--accent:#0b57d0;--accent-ink:#ffffff;--ok:#0b6b2f;--warn:#8a4b00;--bad:#a50e0e;--banner:#fff3c4;--focus:#000;--radius:.5rem}
*{box-sizing:border-box}
html{font-size:100%}
body{margin:0;font-family:system-ui,-apple-system,"Segoe UI",Roboto,"Noto Sans","Noto Sans Devanagari",Arial,sans-serif;line-height:1.55;color:var(--ink);background:var(--paper)}
.skip{position:absolute;left:-999px;top:0;background:var(--paper);padding:.75rem 1rem;z-index:10}
.skip:focus{left:0;outline:3px solid var(--focus)}
.banner{background:var(--banner);border-bottom:2px solid #c9a200;padding:.5rem 1rem;font-weight:600;text-align:center}
header{border-bottom:1px solid var(--line)}
.top{display:flex;flex-wrap:wrap;gap:.5rem 1.5rem;align-items:center;justify-content:space-between;padding:.75rem 1rem}
.brand{margin:0;font-weight:700;font-size:1.15rem}
.brand span{font-weight:400;color:var(--muted);margin-left:.5rem}
nav{display:flex;flex-wrap:wrap;gap:.5rem 1rem;align-items:center}
.who{color:var(--muted)}
main{max-width:62rem;margin:0 auto;padding:1rem}
main:focus{outline:none}
footer{max-width:62rem;margin:2rem auto 1rem;padding:0 1rem;color:var(--muted);font-size:.9rem}
h1{font-size:1.6rem;margin:.5rem 0 1rem}
h2{font-size:1.3rem;margin:2rem 0 .5rem;border-top:1px solid var(--line);padding-top:1rem}
h3{font-size:1.05rem;margin:.25rem 0 .5rem}
a{color:var(--accent)}
a:focus,button:focus,input:focus,select:focus,textarea:focus,summary:focus{outline:3px solid var(--focus);outline-offset:2px}
table{border-collapse:collapse;width:100%;margin:.5rem 0 1rem}
.tablewrap{overflow-x:auto;max-width:100%}
.tablewrap:focus{outline:3px solid var(--focus);outline-offset:2px}
caption{text-align:left;font-weight:600;padding:.25rem 0}
th,td{border:1px solid var(--line);padding:.5rem .6rem;text-align:left;vertical-align:top}
th{background:var(--soft)}
.status{font-weight:600;white-space:nowrap}
.status.ready{color:var(--ok)}
.status.open{color:var(--warn)}
.status.refused{color:var(--bad)}
.item{border:1px solid var(--line);border-radius:var(--radius);padding:1rem;margin:1rem 0;background:var(--paper)}
.item.locked{background:var(--soft)}
.item p{margin:.25rem 0 .5rem}
.why{color:var(--muted)}
.path{font-family:ui-monospace,Consolas,"Courier New",monospace;font-size:.92rem;word-break:break-word}
fieldset{border:1px solid var(--line);border-radius:var(--radius);margin:.5rem 0;padding:.5rem .75rem}
legend{font-weight:600;padding:0 .25rem}
.choice{display:flex;gap:.6rem;align-items:flex-start;padding:.4rem 0;min-height:3rem}
.choice input{margin-top:.35rem;width:1.25rem;height:1.25rem;flex:none}
.choice label{flex:1}
label.field{display:block;font-weight:600;margin:.5rem 0 .2rem}
input[type=text],input[type=password],select,textarea{width:100%;max-width:40rem;min-height:3rem;padding:.5rem .6rem;font:inherit;border:2px solid var(--line);border-radius:var(--radius);background:var(--paper);color:var(--ink)}
input[type=file]{display:block;max-width:100%;min-height:3rem;padding:.6rem;font:inherit;border:2px dashed var(--line);border-radius:var(--radius);background:var(--soft);color:var(--ink)}
button{min-height:3rem;padding:.5rem 1.25rem;font:inherit;font-weight:600;border-radius:var(--radius);border:2px solid var(--accent);background:var(--accent);color:var(--accent-ink);cursor:pointer}
button.link{background:none;border:none;color:var(--accent);text-decoration:underline;padding:.5rem 0;min-height:3rem}
form.inline{display:inline;margin:0}
.flash{border:2px solid;border-radius:var(--radius);padding:.75rem 1rem;margin:0 0 1rem}
.flash.ok{border-color:var(--ok);background:#e9f6ee}
.flash.error{border-color:var(--bad);background:#fdeaea}
.bar{display:flex;gap:1rem;align-items:center;flex-wrap:wrap;margin:.5rem 0 1rem}
progress{width:min(24rem,100%);height:1.25rem}
details{margin:1rem 0}
summary{cursor:pointer;font-weight:600;min-height:3rem;display:flex;align-items:center}
.small{font-size:.9rem;color:var(--muted)}
@media (max-width:40rem){main{padding:.75rem}th,td{padding:.4rem}}
@media (prefers-reduced-motion:no-preference){html{scroll-behavior:smooth}}
.kinds{list-style:none;padding:0;margin:.75rem 0;display:flex;flex-wrap:wrap;gap:.5rem 1.5rem}
.pager{display:flex;gap:1.25rem;align-items:center;margin:1.25rem 0}
.sr{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap}
a.button{display:inline-block;min-height:3rem;padding:.75rem 1.25rem;border-radius:var(--radius);text-decoration:none;font-weight:600;background:var(--ink);color:var(--paper)}
input[type=number]{width:7rem}
select,input[type=text],input[type=number]{max-width:100%}
fieldset{min-width:0;max-width:100%}
.tablewrap{position:relative}
`;
