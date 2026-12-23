// SnagList: Claude writes the defect list over MCP; contractor edits, workers fix, client approves. No AI inside.
const http = require('http'), fs = require('fs'), crypto = require('crypto');
const KEY = process.env.ADMIN_KEY, PORT = process.env.PORT || 3000, FILE = process.env.DATA_FILE || './data.json';
if (!KEY || KEY.length < 12) { console.error('Set ADMIN_KEY (12+ characters)'); process.exit(1); }
const db = fs.existsSync(FILE) ? JSON.parse(fs.readFileSync(FILE, 'utf8')) : { lists: [] };
const save = () => { fs.writeFileSync(FILE + '.tmp', JSON.stringify(db)); fs.renameSync(FILE + '.tmp', FILE); };
const rand = () => crypto.randomBytes(9).toString('hex');
const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const clean = (s, n = 500) => String(s ?? '').trim().slice(0, n);
const item = i => {
  if (!clean(i.problem)) throw Error('Each snag needs a problem description.');
  return { id: rand(), room: clean(i.room, 80), problem: clean(i.problem), worker: clean(i.worker, 80), status: 'Open', note: '', before: '', after: '' };
};

// MCP
const str = { type: 'string' };
const items = { type: 'array', items: { type: 'object', required: ['problem'], properties: { room: str, problem: str, worker: str } } };
const tool = (name, description, properties = {}, required = []) => ({ name, description, inputSchema: { type: 'object', properties, required } });
const TOOLS = [
  tool('create_snag_list', 'Create a site defect (snag) list from notes or photos the user shared. One item per defect.', { project: str, items }, ['project', 'items']),
  tool('add_snags', 'Add defects to an existing list.', { id: str, items }, ['id', 'items']),
  tool('list_projects', 'All snag lists with open counts.'),
  tool('get_snag_list', 'Current items, statuses, edits and client comments.', { id: str }, ['id'])
];
function call(name, a, base) {
  const links = l => `Edit: ${base}/admin/${l.id}\nWorkers: ${base}/w/${l.worker}\nClient: ${base}/c/${l.client}`;
  if (name === 'list_projects') return JSON.stringify(db.lists.map(l => ({ id: l.id, project: l.project, notApproved: l.items.filter(i => i.status !== 'Approved').length })));
  let l = db.lists.find(x => x.id === a.id);
  if (name === 'create_snag_list' || name === 'add_snags') {
    if (!Array.isArray(a.items) || !a.items.length) throw Error('Add at least one item.');
    const added = a.items.slice(0, 100).map(item);
    if (name === 'create_snag_list') { l = { id: rand(), worker: rand(), client: rand(), project: clean(a.project, 120) || 'Site', items: [] }; db.lists.push(l); }
    if (!l) throw Error('No list with that id.');
    l.items.push(...added); save();
    return `Saved ${added.length} snags.\n${links(l)}`;
  }
  if (!l) throw Error('No list with that id.');
  if (name === 'get_snag_list') return JSON.stringify({ project: l.project, items: l.items.map(({ before, after, ...i }) => i) });
  throw Error('Unknown tool.');
}
function rpc(m, base) {
  if (m.method === 'initialize') return { result: { protocolVersion: m.params?.protocolVersion || '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'SnagList', version: '1.0.0' } } };
  if (m.method === 'ping') return { result: {} };
  if (m.method === 'tools/list') return { result: { tools: TOOLS } };
  if (m.method !== 'tools/call') return { error: { code: -32601, message: 'Method not found' } };
  try { return { result: { content: [{ type: 'text', text: call(m.params.name, m.params.arguments || {}, base) }] } }; }
  catch (e) { return { result: { content: [{ type: 'text', text: e.message }], isError: true } }; }
}

// Pages
const page = (title, body) => `<!doctype html><meta charset=utf-8><meta name=viewport content="width=device-width,initial-scale=1"><title>${esc(title)}</title><style>
body{margin:0;background:#e9edf2;color:#17202b;font:17px/1.5 system-ui,sans-serif}
header{background:#17202b;color:#fff;padding:14px 20px;font-weight:800;border-bottom:8px solid #ff6a13}
main{max-width:640px;margin:auto;padding:20px}a{color:#a53f00}
.card{background:#fff;border-left:8px solid #c62828;border-radius:4px;padding:14px;margin:14px 0}
.Fixed{border-color:#e6a100}.Approved{border-color:#237a3b}img{max-width:100%;display:block;margin:6px 0}
input,textarea{box-sizing:border-box;width:100%;font:inherit;padding:9px;border:1px solid #667;border-radius:4px;margin:3px 0}
button{font:inherit;font-weight:700;background:#17202b;color:#fff;border:0;border-radius:4px;padding:11px 16px;margin:6px 6px 0 0}</style>
<header>SnagList</header><main>${body}</main><script>
document.querySelectorAll('input[type=file]').forEach(f=>f.onchange=async()=>{const form=f.form,btns=form.querySelectorAll('button');btns.forEach(b=>b.disabled=true);
try{const im=await createImageBitmap(f.files[0]),s=Math.min(1,900/Math.max(im.width,im.height)),c=document.createElement('canvas');c.width=im.width*s;c.height=im.height*s;c.getContext('2d').drawImage(im,0,0,c.width,c.height);form.photo.value=c.toDataURL('image/jpeg',.7)}
catch(e){alert('Could not read that photo. Try a JPG.')}btns.forEach(b=>b.disabled=false)})</script>`;
const photo = (src, label) => src ? `<small>${label}</small><img src="${src}" alt="${label}">` : '';
const upload = label => `<label>${label}<input type=file accept="image/*"></label><input type=hidden name=photo>`;
const act = (v, t) => `<button name=action value=${v}>${t}</button>`;
function view(l, role) {
  const cards = l.items.map(i => {
    let body = `<b>${esc(i.room)}</b> <span>(${i.status})</span>`;
    body += role === 'admin'
      ? `<input name=room value="${esc(i.room)}" aria-label=Room placeholder=Room><textarea name=problem aria-label=Problem>${esc(i.problem)}</textarea><input name=worker value="${esc(i.worker)}" aria-label=Worker placeholder=Worker>`
      : `<p>${esc(i.problem)}<br><small>${esc(i.worker)}</small></p>`;
    body += photo(i.before, 'Before') + photo(i.after, 'After') + (i.note ? `<p>Client: ${esc(i.note)}</p>` : '');
    if (role === 'admin') body += upload('Add before photo') + act('save', 'Save') + act('delete', 'Delete');
    if (role === 'w' && i.status === 'Open') body += upload('Photo of the fix') + act('fixed', 'Mark fixed');
    if (role === 'c' && i.status === 'Fixed') body += '<input name=note placeholder="What is still wrong?" aria-label=Comment>' + act('approve', 'Approve') + act('reject', 'Send back');
    return `<form method=post class="card ${i.status}"><input type=hidden name=item value=${i.id}>${body}</form>`;
  }).join('');
  const head = role === 'admin' ? `<p><a href=/admin>All projects</a> | <a href=/w/${l.worker}>Worker link</a> | <a href=/c/${l.client}>Client link</a></p>` : '';
  const add = role === 'admin' ? `<form method=post class=card><input name=room placeholder=Room aria-label=Room><input name=problem required placeholder="New snag" aria-label="New snag">${act('add', 'Add snag')}</form>` : '';
  return page(l.project, `<h1>${esc(l.project)}</h1><p>${l.items.filter(i => i.status === 'Approved').length} of ${l.items.length} approved</p>${head}${cards}${add}`);
}
function change(l, role, f) {
  const pic = /^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/.test(f.photo || '') ? f.photo : '';
  if (role === 'admin' && f.action === 'add') return l.items.push(item(f));
  const i = l.items.find(x => x.id === f.item);
  if (!i) return;
  if (role === 'admin' && f.action === 'delete') l.items.splice(l.items.indexOf(i), 1);
  else if (role === 'admin' && f.action === 'save') Object.assign(i, { room: clean(f.room, 80), problem: clean(f.problem) || i.problem, worker: clean(f.worker, 80), before: pic || i.before });
  else if (role === 'w' && f.action === 'fixed' && i.status === 'Open') Object.assign(i, { status: 'Fixed', after: pic || i.after });
  else if (role === 'c' && i.status === 'Fixed' && f.action === 'approve') i.status = 'Approved';
  else if (role === 'c' && i.status === 'Fixed' && f.action === 'reject') Object.assign(i, { status: 'Open', note: clean(f.note) });
}

// Server
const hash = s => crypto.createHash('sha256').update(String(s)).digest('hex');
const read = req => new Promise((ok, no) => { let b = ''; req.on('data', c => { b += c; if (b.length > 1.5e6) { no(Error('Too large')); req.destroy(); } }); req.on('end', () => ok(b)); });
http.createServer(async (req, res) => {
  const send = (code, body = '', head = {}) => { res.writeHead(code, { 'content-type': 'text/html; charset=utf-8', ...head }); res.end(body); };
  try {
    const path = new URL(req.url, 'http://x').pathname, [a, b] = path.split('/').filter(Boolean);
    const base = process.env.BASE_URL || `${req.headers['x-forwarded-proto'] || 'http'}://${req.headers.host}`;
    if (a === 'mcp') {
      if (hash(b) !== hash(KEY)) return send(404);
      if (req.method !== 'POST') return send(405);
      const m = JSON.parse(await read(req));
      if (m.id === undefined) return send(202);
      return send(200, JSON.stringify({ jsonrpc: '2.0', id: m.id, ...rpc(m, base) }), { 'content-type': 'application/json' });
    }
    const f = req.method === 'POST' ? Object.fromEntries(new URLSearchParams(await read(req))) : null;
    const session = hash('session' + KEY);
    if (!a) {
      if (f && hash(f.key) === hash(KEY)) return send(303, '', { location: '/admin', 'set-cookie': `k=${session}; HttpOnly; SameSite=Lax; Path=/; Max-Age=86400` });
      return send(200, page('SnagList', '<h1>Close out every site defect.</h1><form method=post><input type=password name=key required placeholder=Password aria-label=Password><button>Sign in</button></form>'));
    }
    let l, role = a;
    if (a === 'w' || a === 'c') l = db.lists.find(x => x[a === 'w' ? 'worker' : 'client'] === b);
    else if (a === 'admin') {
      if (!(req.headers.cookie || '').split('; ').includes('k=' + session)) return send(303, '', { location: '/' });
      if (!b) return send(200, page('Projects', '<h1>Projects</h1>' + (db.lists.map(x => `<p class=card><a href=/admin/${x.id}>${esc(x.project)}</a></p>`).join('') || '<p>No projects yet. Ask Claude to create a snag list.</p>')));
      l = db.lists.find(x => x.id === b);
    }
    if (!l) return send(404, 'Not found');
    if (f) { change(l, role, f); save(); return send(303, '', { location: path }); }
    send(200, view(l, role));
  } catch (e) { console.error(e.message); if (!res.headersSent) send(400, 'Could not do that. Go back and try again.'); }
}).listen(PORT);
