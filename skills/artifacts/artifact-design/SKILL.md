---
name: artifact-design
description: Design rules, responsive layout standards, data API, and HTML starter template for Supabots artifact widgets.
category: artifacts
tags:
  - artifacts
  - widgets
  - ui
  - design
tools:
  - artifact_create
  - artifact_edit
  - artifact_read
  - artifact_state
  - artifact_db
  - artifact_errors
---

# Artifact design

Follow this for every widget you make with `artifact_create` or `artifact_edit` (`kind: "widget"`). A request for a specific look, or a reference the
person gives, wins over these defaults. When they give a reference or a library, read its real
source and port its tokens, sizes and motion; do not imitate it from memory or a screenshot.

## Creating and linking artifacts (all kinds)
- Always pass a fitting `icon` slug on `artifact_create` (`code`, `layout-dashboard`, `chart-line`, `chart-bar`, `table`, `checklist`, `calendar`, `users`, `wallet`, `database`, `file-text`, `world`, `terminal`, `clock`, `mail`, `briefcase`, `calculator`, `kanban`, `map`, `photo`, `sparkles`, `bulb`, `shopping-cart`, `settings`) — never emojis.
- Artifacts open directly in the channel side pane. Whenever you reference an artifact in a chat reply, link to it as `[Title](/artifacts/<id>)` (renders as an inline clickable pill). Never link raw `/api/artifacts/*` URLs or invent external URLs.

## Where a widget runs
- `window.supabots` exists only in artifact widgets, never in `generateSandboxedUi`.
- A sandboxed iframe in a side pane that can be about 360px wide or very wide, and any height.
- No network: no CDN, web font, remote image or fetch. Plain HTML, CSS, JS and inline SVG only.
  React and Tailwind do not run; port them by hand.
- No localStorage or form submission. Keep data with `window.supabots.db` and `.state`.
- Light and dark follow the system setting (`prefers-color-scheme`), not the app's theme toggle.
- Paint `html` with the page colour, or the area below short content shows a seam.

## Mobile and desktop
Every widget must work on both: a 320px phone with touch, and a wide desktop with mouse and keyboard.
- Design the narrow layout first, then widen with `@media(min-width:720px)`. Nothing scrolls
  sideways; a wide table scrolls inside its own box or becomes a list of cards on narrow screens.
- On touch (`@media(pointer:coarse)`), targets are at least 44px tall and inputs use 16px text,
  so iOS does not zoom on focus.
- Nothing depends on hover or drag and drop alone: every action also works with a tap and a key.
- Long titles truncate or wrap; they never push a button off screen.
- Use the width on desktop with a wider column or a two-column grid, not stretched rows.
- Before you say it looks right, say which widths you checked. If you could not render it, say so.

## Design rules
1. One job per screen. Show the thing to act on first. No title that repeats the pane's title.
2. Prefer tabs or a single column to side-by-side columns, which crush in a narrow pane.
3. Depth is a 1px ring plus a soft shadow. No gradients, glows or heavy glass behind content.
4. Neutral ink on neutral surfaces. One accent, for the primary action. Green, orange, red mean status.
5. Type: 13px body, 12px meta, weights 400/500, `tabular-nums` for figures. Sentence case.
6. Radii: 999px pills and controls, 14px cards, 22px collapsed rows. Spacing in steps of 4.
7. One primary button per card. Secondary actions are quiet. Destructive ones confirm.
8. Actions say what happens ("Send to Bot", "Mark done"), never "OK" or "Submit".
9. Always design loading, empty, error and saving states.
10. Motion 200-450ms, `cubic-bezier(.23,1,.32,1)`, off under `prefers-reduced-motion`.
11. Real buttons and labels, visible focus, light and dark from the same tokens.
12. No emoji as icons.

## Components to reach for
- Task row: status ring or badge, label, meta, status pill, chevron; expands to steps.
- Approval card: one question, a few choices, Cancel and a named primary action.
- Segmented tabs with counts. Inline composer (input and button in one pill).

## Data and actions
- `db.list(c,{limit,order})` returns `{records:[{id,data,revision}],nextCursor}`; follow the cursor.
- `db.update(c,id,data,revision,{merge:true})`; on error code `CONFLICT`, reload and say so.
- `db.subscribe(c,load)` refreshes on changes. Do not redraw over a field being typed in.
- `supabots.send(payload)` posts to the open chat, so only on an explicit press. Include record ids.
- Never put record text in `innerHTML`; use `textContent`.

## Starter
Start from this and change what the job needs. Tokens adapted from Beautiful UI (beautifului.dev).

```html
<!doctype html>
<meta name="viewport" content="width=device-width,initial-scale=1">
<style>
:root{color-scheme:light dark;--page:#fafafa;--surface:#fff;--hover:#f4f5f7;--ink:#1f2124;--ink2:#62666d;--line:#ececef;--accent:#1a7cf0;--card:0 0 0 1px var(--line),0 1px 3px rgb(0 0 0/.06)}
@media(prefers-color-scheme:dark){:root{--page:#17181a;--surface:#222327;--hover:#2a2b30;--ink:#f1f2f4;--ink2:#a7abb3;--line:#34353b;--accent:#4c9dff;--card:0 0 0 1px rgb(255 255 255/.11),0 2px 6px rgb(0 0 0/.2)}}
*{box-sizing:border-box;margin:0;font:inherit;color:inherit}
html{background:var(--page)}
body{font:13px/1.5 system-ui,sans-serif;padding:16px}
main{max-width:480px;margin:auto;display:flex;flex-direction:column;gap:8px}
button{border:0;background:none;cursor:pointer;border-radius:999px;padding:5px 12px;font-weight:500}
:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
.bar,.row{background:var(--surface);box-shadow:var(--card);border-radius:22px}
.bar{display:flex;padding:6px 6px 6px 16px;gap:8px}
.bar input{flex:1;min-width:0;border:0;background:none;outline:0}
.bar:focus-within{outline:2px solid var(--accent);outline-offset:2px}
.primary{background:var(--accent);color:#fff}
.row{overflow:hidden;animation:up .4s cubic-bezier(.23,1,.32,1) both}
.row>button{display:flex;width:100%;gap:10px;padding:11px 14px;text-align:left;border-radius:0}
.row>button span{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.row>button small,.note{color:var(--ink2)}
.row.open{border-radius:14px}
.body{padding:0 14px 10px;display:flex;justify-content:flex-end;gap:6px}
.body[hidden]{display:none}
.note{text-align:center;padding:20px}.note:empty{display:none}
@keyframes up{from{opacity:0;transform:translateY(8px)}}
@media(min-width:720px){body{padding:24px}main{max-width:640px}}
@media(pointer:coarse){button{min-height:44px}input{font-size:16px}}
@media(prefers-reduced-motion:reduce){*{animation:none!important}}
</style>
<main>
  <div class="bar"><input id="new" placeholder="Add an item" aria-label="New item"><button id="add" class="primary">Add</button></div>
  <div id="list"></div><p id="msg" class="note" role="status">Loading</p>
</main>
<script>
const db=window.supabots.db,$=s=>document.querySelector(s),list=$("#list");
let items=[],open=null;
const el=(tag,cls,text)=>{const e=document.createElement(tag);if(cls)e.className=cls;if(text!=null)e.textContent=text;return e};
const say=t=>$("#msg").textContent=t;
async function run(work){try{await work();await load()}catch(e){if(e.code==="CONFLICT"){await load();say("Changed elsewhere. Try again.")}else say("Not saved: "+e.message)}}
async function load(){try{const all=[];let cursor;
  do{const page=await db.list("items",{limit:200,sort:"created_at",order:"asc",cursor});all.push(...page.records);cursor=page.nextCursor}while(cursor);
  items=all;draw()}catch(e){say("Could not load: "+e.message)}}
const rows=new Map();
function makeRow(id){
  const row=el("article","row"),head=el("button"),title=el("span"),status=el("small"),body=el("div","body"),go=el("button","primary");
  row.style.marginBottom="8px";head.append(title,status);body.append(go);row.append(head,body);
  head.onclick=()=>{open=open===id?null:id;draw()};
  go.onclick=()=>{const item=items.find(i=>i.id===id);run(()=>db.update("items",id,{done:!item.data.done},item.revision,{merge:true}))};
  return {row,head,title,status,body,go}}
function draw(){
  for(const [id,r] of rows)if(!items.some(i=>i.id===id)){r.row.remove();rows.delete(id)}
  items.forEach((item,n)=>{let r=rows.get(item.id);if(!r){r=makeRow(item.id);rows.set(item.id,r)}
    r.title.textContent=item.data.title;r.status.textContent=item.data.done?"Done":"Open";
    r.go.textContent=item.data.done?"Reopen":"Mark done";r.body.hidden=open!==item.id;
    r.row.classList.toggle("open",open===item.id);r.head.setAttribute("aria-expanded",open===item.id);
    if(list.children[n]!==r.row)list.insertBefore(r.row,list.children[n]||null)});
  say(items.length?"":"Nothing here yet. Add the first item above.")}
function add(){const title=$("#new").value.trim();if(!title)return;run(async()=>{await db.insert("items",{title,done:false});$("#new").value=""})}
$("#add").onclick=add;$("#new").onkeydown=e=>{if(e.key==="Enter")add()};
db.subscribe("items",load);load();
</script>
```
The `items` collection must exist: pass it in `collections` when creating the artifact.
