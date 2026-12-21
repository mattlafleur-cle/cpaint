// Forest City CPA work board
// Plain JavaScript, no build step. Data and logins live in Supabase.
(() => {
'use strict';

const $ = id => document.getElementById(id);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));

// Capture the auth hash before the Supabase client reads and clears it.
const initialHash = location.hash;
const arrivedFrom = /type=(invite|recovery)/.exec(initialHash)?.[1] || '';

const cfg = window.FC_CONFIG || {};
const configured = cfg.supabaseUrl && !/YOUR-/.test(cfg.supabaseUrl) && cfg.supabaseAnonKey && !/YOUR-/.test(cfg.supabaseAnonKey);

/* ------------------------------------------------------------------ state */
const S = { clients: new Map(), tasks: new Map(), bookkeepers: new Map(), profiles: new Map(), subgroups: new Map(), me: null, profile: null };
let sb = null, channel = null;

/* ------------------------------------------------------------------ dates (local, YYYY-MM-DD) */
const pad = n => String(n).padStart(2, '0');
const ymd = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const today = () => ymd(new Date());
const parse = s => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
const fmt = s => s ? parse(s).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: parse(s).getFullYear() === new Date().getFullYear() ? undefined : 'numeric' }) : '';
const fmtTs = s => s ? new Date(s).toLocaleString(undefined, { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' }) : '';
const nextMonthDay = day => { const n = new Date(); const d = new Date(n.getFullYear(), n.getMonth() + 1, 1); const last = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate(); d.setDate(Math.min(day, last)); return ymd(d); };

const toast = msg => { const t = $('toast'); t.textContent = msg; t.classList.add('on'); clearTimeout(toast.h); toast.h = setTimeout(() => t.classList.remove('on'), 2600); };

/* ------------------------------------------------------------------ derived */
const isAdmin = () => !!S.profile?.is_admin;
const activeClient = c => c.status !== 'Offboarded' && c.status !== 'Paused';
const bkName = id => S.bookkeepers.get(id)?.name || '';
const isOpen = t => t.status !== 'Done';
const assigneeOf = t => t.assignee_id || S.clients.get(t.client_id)?.bookkeeper_id || '';
const overdue = t => isOpen(t) && t.due && t.due < today();
const openTasksFor = id => [...S.tasks.values()].filter(t => t.client_id === id && isOpen(t));
const byName = (a, b) => (a.name || '').localeCompare(b.name || '');
const bks = all => [...S.bookkeepers.values()].filter(b => all || b.active).sort(byName);
const myBookkeeper = () => { const e = (S.me?.email || '').toLowerCase(); return e ? [...S.bookkeepers.values()].find(b => (b.email || '').toLowerCase() === e) : null; };
// Client groups. The switch in the header limits every tab to one group.
const GROUPS = ['Main', 'Tax Work Only'];
let group = GROUPS.includes(localStorage.getItem('fc_group')) ? localStorage.getItem('fc_group') : '';
const inGroup = c => !!c && (!group || (c.client_group || 'Main') === group);
const subsOf = g => [...S.subgroups.values()].filter(x => x.client_group === g).sort(byName);
const subName = id => S.subgroups.get(id)?.name || '';
const groupLabel = c => (c.client_group || 'Main') + (subName(c.subgroup_id) ? ' \u00b7 ' + subName(c.subgroup_id) : '');
const subOptions = (g, sel, blank) => `<option value="">${esc(blank)}</option>` + subsOf(g).map(x => `<option value="${esc(x.id)}"${x.id === sel ? ' selected' : ''}>${esc(x.name)}</option>`).join('');
const noBookkeeper = c => !c.bookkeeper_id || !S.bookkeepers.has(c.bookkeeper_id) || !S.bookkeepers.get(c.bookkeeper_id).active;
// Tax Work Only clients don't need a bookkeeper, so they never count as unassigned.
const needsBookkeeper = c => (c.client_group || 'Main') !== 'Tax Work Only';
const unassignedClient = c => needsBookkeeper(c) && noBookkeeper(c);

const bkOptions = (sel, blank) => `<option value="">${esc(blank)}</option>` + bks(false).map(b => `<option value="${esc(b.id)}"${b.id === sel ? ' selected' : ''}>${esc(b.name)}</option>`).join('')
  + (sel && S.bookkeepers.has(sel) && !S.bookkeepers.get(sel).active ? `<option value="${esc(sel)}" selected>${esc(bkName(sel))} (inactive)</option>` : '');

/* ------------------------------------------------------------------ data */
async function loadAll() {
  const [c, t, b, p, g] = await Promise.all([
    sb.from('clients').select('*'),
    sb.from('tasks').select('*'),
    sb.from('bookkeepers').select('*'),
    sb.from('profiles').select('*'),
    sb.from('subgroups').select('*'),
  ]);
  const err = c.error || t.error || b.error || p.error || g.error;
  if (err) { showStatus('Could not load firm data: ' + err.message, true); return; }
  const fill = (m, rows) => { m.clear(); for (const r of rows || []) m.set(r.id, r); };
  fill(S.clients, c.data); fill(S.tasks, t.data); fill(S.bookkeepers, b.data); fill(S.profiles, p.data); fill(S.subgroups, g.data);
  S.profile = S.profiles.get(S.me.id) || S.profile;
  if (!S.profile?.is_active) { entered = ''; $('pendingEmail').textContent = S.me.email; showAuth('pending'); return; }
  $('status').hidden = true;
  render();
}
let reloadTimer = 0;
const reloadSoon = () => { clearTimeout(reloadTimer); reloadTimer = setTimeout(loadAll, 250); };

// Every write returns an error message or ''. The page reloads data after each write;
// other people's screens update through the live channel.
async function run(q) {
  const { error } = await q;
  if (error) {
    const msg = /row-level security|permission/i.test(error.message) ? 'You don\u2019t have permission to do that.' : error.message;
    return msg;
  }
  reloadSoon();
  return '';
}
const insert = (table, row) => run(sb.from(table).insert(row));
const update = (table, id, patch) => run(sb.from(table).update(patch).eq('id', id));
const remove = (table, id) => run(sb.from(table).delete().eq('id', id));

function showStatus(msg, warn) { const s = $('status'); s.hidden = false; s.className = 'notice' + (warn ? ' warn' : ''); s.textContent = msg; }

/* ------------------------------------------------------------------ render */
function renderStats() {
  const cl = [...S.clients.values()].filter(c => activeClient(c) && inGroup(c));
  const open = [...S.tasks.values()].filter(t => isOpen(t) && inGroup(S.clients.get(t.client_id)));
  const un = cl.filter(unassignedClient).length, od = open.filter(overdue).length;
  $('stats').innerHTML = [[group ? `${group} clients` : 'Active clients', cl.length, false], ['Unassigned', un, un > 0], ['Open tasks', open.length, false], ['Overdue', od, od > 0]]
    .map(([l, n, h]) => `<div class="stat${h ? ' hot' : ''}"><b>${n}</b><span>${l}</span></div>`).join('');
}

function nextDue(list) { return list.filter(t => t.due).sort((a, b) => a.due.localeCompare(b.due))[0]; }

function clientCard(c) {
  const ot = openTasksFor(c.id), od = ot.filter(overdue).length, next = nextDue(ot);
  return `<div class="cc">
    <button type="button" class="link" data-edit-client="${esc(c.id)}">${esc(c.name)}</button>
    ${c.services ? `<div class="svc">${esc(c.services)}</div>` : ''}
    ${!group || c.subgroup_id ? `<div class="tags">${!group ? `<span class="pill${c.client_group === 'Tax Work Only' ? ' tax' : ''}">${esc(c.client_group || 'Main')}</span>` : ''}${c.subgroup_id ? `<span class="pill sub">${esc(subName(c.subgroup_id))}</span>` : ''}</div>` : ''}
    <div class="row"><span>${ot.length} open${od ? ` · <b style="color:var(--accInk)">${od} overdue</b>` : ''}${next ? ` · next ${esc(fmt(next.due))}` : ''}</span>
      ${c.status === 'Onboarding' ? '<span class="pill">Onboarding</span>' : ''}</div>
    <select class="inline" data-assign="${esc(c.id)}" aria-label="Bookkeeper for ${esc(c.name)}">${bkOptions(c.bookkeeper_id, 'Unassigned')}</select>
  </div>`;
}

function renderBoard() {
  const all = [...S.clients.values()].filter(activeClient);
  const cl = all.filter(inGroup).sort(byName);
  const team = bks(false), unassigned = cl.filter(unassignedClient), taxOnly = cl.filter(c => !needsBookkeeper(c) && noBookkeeper(c));
  const cols = [];
  if (unassigned.length || !team.length) cols.push(`<div class="col unassigned"><div class="head"><h3>Unassigned</h3><div class="meta">${unassigned.length} clients</div></div>${unassigned.map(clientCard).join('') || '<div class="empty">Nothing waiting.</div>'}</div>`);
  if (taxOnly.length) cols.push(`<div class="col"><div class="head"><h3>Tax Work Only, no bookkeeper</h3><div class="meta">${taxOnly.length} ${taxOnly.length === 1 ? 'client' : 'clients'} · not counted as unassigned</div></div>${taxOnly.map(clientCard).join('')}</div>`);
  for (const b of team) {
    const mine = cl.filter(c => c.bookkeeper_id === b.id), total = all.filter(c => c.bookkeeper_id === b.id).length;
    const tasks = [...S.tasks.values()].filter(t => isOpen(t) && assigneeOf(t) === b.id && inGroup(S.clients.get(t.client_id))), od = tasks.filter(overdue).length;
    const cap = Number(b.capacity) || 0;
    cols.push(`<div class="col"><div class="head"><h3>${esc(b.name)}</h3>
      <div class="meta">${group ? `${mine.length} ${esc(group)} · ` : ''}${total}${cap ? ` of ${cap}` : ''} clients in all · ${tasks.length} open tasks${od ? ` · <span class="od">${od} overdue</span>` : ''}</div></div>
      ${mine.map(clientCard).join('') || '<div class="empty">No clients assigned.</div>'}</div>`);
  }
  $('board').innerHTML = (team.length ? '' : `<div class="notice warn" style="grid-column:1/-1">${isAdmin() ? 'Add your bookkeepers on the <a href="#team">Team</a> tab, then assign clients here.' : 'No team members yet. An admin adds them on the Team tab.'}</div>`) + cols.join('');
}

function renderClients() {
  const q = $('cq').value.trim().toLowerCase(), bk = $('cbk').value, st = $('cst').value, sg = $('csg').value;
  const order = c => GROUPS.indexOf(c.client_group || 'Main') + ':' + (subName(c.subgroup_id) || '\uffff').toLowerCase();
  let cl = [...S.clients.values()].filter(inGroup).sort((a, b) => order(a).localeCompare(order(b)) || byName(a, b));
  if (sg === '_none') cl = cl.filter(c => !c.subgroup_id); else if (sg) cl = cl.filter(c => c.subgroup_id === sg);
  if (st === 'open') cl = cl.filter(c => c.status === 'Active' || c.status === 'Onboarding');
  else if (st) cl = cl.filter(c => c.status === st);
  if (bk === '_none') cl = cl.filter(unassignedClient);
  else if (bk) cl = cl.filter(c => c.bookkeeper_id === bk);
  if (q) cl = cl.filter(c => [c.name, c.services, c.notes, c.type, bkName(c.bookkeeper_id), groupLabel(c)].join(' ').toLowerCase().includes(q));
  $('ctable').innerHTML = cl.map(c => {
    const ot = openTasksFor(c.id), od = ot.filter(overdue).length, next = nextDue(ot);
    return `<tr><td><button type="button" class="link" data-edit-client="${esc(c.id)}">${esc(c.name)}</button></td>
      <td>${esc(groupLabel(c))}</td><td>${esc(c.type)}</td><td>${esc(c.services)}</td>
      <td><select class="inline" data-assign="${esc(c.id)}" aria-label="Bookkeeper for ${esc(c.name)}">${bkOptions(c.bookkeeper_id, 'Unassigned')}</select></td>
      <td><a href="#tasks" data-client-tasks="${esc(c.id)}">${ot.length}</a>${od ? ` <span class="pill od">${od} overdue</span>` : ''}</td>
      <td>${next ? esc(fmt(next.due)) : ''}</td><td>${esc(c.status)}</td></tr>`;
  }).join('') || `<tr><td colspan="8" class="empty">${S.clients.size ? 'No clients match.' : 'No clients yet. Add one, or paste your list.'}</td></tr>`;
}

const STATUSES = ['Not started', 'In progress', 'Waiting on client', 'Ready for review', 'Done'];
function renderTasks() {
  const bk = $('tbk').value, cid = $('tcl').value, st = $('tst').value;
  let ts = [...S.tasks.values()];
  if (st === 'open') ts = ts.filter(isOpen); else if (st) ts = ts.filter(t => t.status === st);
  if (bk === '_none') ts = ts.filter(t => !assigneeOf(t));
  else if (bk === '_me') { const me = myBookkeeper(); ts = me ? ts.filter(t => assigneeOf(t) === me.id) : []; }
  else if (bk) ts = ts.filter(t => assigneeOf(t) === bk);
  if (cid) ts = ts.filter(t => t.client_id === cid);
  ts = ts.filter(t => inGroup(S.clients.get(t.client_id)));
  ts.sort((a, b) => (a.due || '9999').localeCompare(b.due || '9999') || (a.title || '').localeCompare(b.title || ''));
  const wk = ymd(new Date(Date.now() + 7 * 864e5));
  const groups = st === 'Done'
    ? [['Done', ts.sort((a, b) => (b.completed_at || '').localeCompare(a.completed_at || '')), '']]
    : [['Overdue', ts.filter(overdue), 'od'], ['Due this week', ts.filter(t => !overdue(t) && t.due && t.due <= wk), ''], ['Later', ts.filter(t => t.due && t.due > wk), ''], ['No due date', ts.filter(t => !t.due), '']];
  const html = groups.filter(g => g[1].length).map(([name, list, cls]) => `
    <div class="group"><h3 class="${cls}">${name}</h3><span class="muted small">${list.length}</span></div>
    <table class="stack"><thead><tr><th>Done</th><th>Task</th><th>Client</th><th>Assignee</th><th>Due</th><th>Status</th></tr></thead><tbody>
    ${list.map(t => { const c = S.clients.get(t.client_id); const cb = c && bkName(c.bookkeeper_id); return `<tr class="${isOpen(t) ? '' : 'isdone'}">
      <td><input type="checkbox" data-done="${esc(t.id)}" ${isOpen(t) ? '' : 'checked'} aria-label="Mark ${esc(t.title)} done"></td>
      <td><button type="button" class="link ttl" data-edit-task="${esc(t.id)}">${esc(t.title)}</button>${t.repeat ? ` <span class="muted small">· ${esc(t.repeat)}</span>` : ''}</td>
      <td>${c ? `<button type="button" class="link" style="font-weight:400" data-edit-client="${esc(c.id)}">${esc(c.name)}</button>` : ''}</td>
      <td><select class="inline" data-task-who="${esc(t.id)}" aria-label="Assignee"><option value="">${esc(cb ? `Client\u2019s bookkeeper (${cb})` : 'Client\u2019s bookkeeper (none)')}</option>${bks(false).map(b => `<option value="${esc(b.id)}"${b.id === t.assignee_id ? ' selected' : ''}>${esc(b.name)}</option>`).join('')}</select></td>
      <td>${esc(fmt(t.due))} ${overdue(t) ? '<span class="pill od">Overdue</span>' : ''}</td>
      <td><select class="inline" data-task-status="${esc(t.id)}" aria-label="Status">${STATUSES.map(s => `<option${s === t.status ? ' selected' : ''}>${s}</option>`).join('')}</select></td>
    </tr>`; }).join('')}</tbody></table>`).join('');
  $('tlist').innerHTML = html || `<div class="empty">${S.tasks.size ? 'No tasks match these filters.' : 'No tasks yet. Add one, or tick \u201cCreate a recurring monthly close task\u201d when you add a client.'}</div>`;
}

function renderTeam() {
  const cl = [...S.clients.values()].filter(activeClient);
  $('team').innerHTML = bks(true).map(b => {
    const n = cl.filter(c => c.bookkeeper_id === b.id).length, cap = Number(b.capacity) || 0;
    const tasks = [...S.tasks.values()].filter(t => isOpen(t) && assigneeOf(t) === b.id), od = tasks.filter(overdue).length;
    const pct = cap ? Math.min(100, Math.round(n / cap * 100)) : 0;
    return `<div class="col"><h3>${esc(b.name)}${b.active ? '' : ' <span class="pill">Inactive</span>'}</h3>
      <div class="muted small">${esc(b.role)}${b.email ? ' · ' + esc(b.email) : ''}</div>
      ${cap ? `<div class="load"><i class="${n > cap ? 'over' : ''}" style="width:${pct}%"></i></div>` : ''}
      <div class="small">${n} clients${cap ? ` of ${cap}` : ''} · ${tasks.length} open tasks${od ? ` · <b style="color:var(--accInk)">${od} overdue</b>` : ''}</div>
      ${isAdmin() ? `<div style="margin-top:10px"><button type="button" data-edit-bk="${esc(b.id)}">Edit</button></div>` : ''}</div>`;
  }).join('') || `<div class="empty">No one on the team yet.${isAdmin() ? ' Add your bookkeepers to start assigning clients.' : ''}</div>`;

  if (!isAdmin()) return;
  $('groups').innerHTML = GROUPS.map(g => {
    const subs = subsOf(g), inG = [...S.clients.values()].filter(c => (c.client_group || 'Main') === g && c.status !== 'Offboarded');
    return `<div class="col"><h3>${esc(g)}</h3><div class="muted small">${inG.length} ${inG.length === 1 ? 'client' : 'clients'}</div>
      <ul class="subs">${subs.map(x => `<li><span>${esc(x.name)} <span class="muted small">${inG.filter(c => c.subgroup_id === x.id).length}</span></span><button type="button" data-edit-sub="${esc(x.id)}">Edit</button></li>`).join('') || '<li class="muted small">No subgroups yet.</li>'}</ul>
      <button type="button" data-new-sub="${esc(g)}">Add subgroup</button></div>`;
  }).join('');
  const ps = [...S.profiles.values()].sort((a, b) => (a.is_active - b.is_active) || (a.email || '').localeCompare(b.email || ''));
  $('logins').innerHTML = ps.map(p => {
    const self = p.id === S.me.id;
    const access = !p.is_active ? '<span class="pill od">Waiting for approval</span>' : p.is_admin ? 'Admin' : 'Staff';
    const btns = self ? '<span class="muted small">You</span>' : !p.is_active
      ? `<button type="button" data-login="${esc(p.id)}" data-do="approve">Approve</button><button type="button" class="danger" data-login="${esc(p.id)}" data-do="delete">Delete</button>`
      : `${p.is_admin ? `<button type="button" data-login="${esc(p.id)}" data-do="unadmin">Remove admin</button>` : `<button type="button" data-login="${esc(p.id)}" data-do="admin">Make admin</button>`}<button type="button" class="danger" data-login="${esc(p.id)}" data-do="revoke">Revoke access</button>`;
    return `<tr><td>${esc(p.full_name)}</td><td>${esc(p.email)}</td><td>${access}</td><td>${esc(fmtTs(p.created_at))}</td><td><div class="btns">${btns}</div></td></tr>`;
  }).join('');
}

function refreshFilters() {
  const keep = (id, html) => { const el = $(id), v = el.value; el.innerHTML = html; if ([...el.options].some(o => o.value === v)) el.value = v; };
  const people = bks(true).map(b => `<option value="${esc(b.id)}">${esc(b.name)}</option>`).join('');
  keep('cbk', `<option value="">All bookkeepers</option><option value="_none">Unassigned</option>${people}`);
  keep('tbk', `<option value="">Everyone</option>${myBookkeeper() ? '<option value="_me">My work</option>' : ''}<option value="_none">Unassigned</option>${people}`);
  keep('csg', `<option value="">All subgroups</option><option value="_none">No subgroup</option>` + (group ? [group] : GROUPS).flatMap(g => subsOf(g).map(x => `<option value="${esc(x.id)}">${group ? '' : esc(g) + ': '}${esc(x.name)}</option>`)).join(''));
  keep('tcl', `<option value="">All clients</option>` + [...S.clients.values()].filter(inGroup).sort(byName).map(c => `<option value="${esc(c.id)}">${esc(c.name)}</option>`).join(''));
}

let raf = 0;
function render() {
  cancelAnimationFrame(raf);
  raf = requestAnimationFrame(() => {
    // Don't rebuild a list while someone has one of its dropdowns open.
    if (document.activeElement?.matches('select.inline')) { setTimeout(render, 400); return; }
    for (const el of document.querySelectorAll('[data-admin]')) el.hidden = !isAdmin();
    for (const b of document.querySelectorAll('#grp button')) b.setAttribute('aria-pressed', b.dataset.group === group);
    refreshFilters(); renderStats();
    ({ assignments: renderBoard, clients: renderClients, tasks: renderTasks, team: renderTeam })[view()]();
  });
}

/* ------------------------------------------------------------------ routing */
const VIEWS = ['assignments', 'clients', 'tasks', 'team'];
const view = () => { const h = location.hash.slice(1); return VIEWS.includes(h) ? h : 'assignments'; };
function route() {
  const v = view();
  for (const x of VIEWS) $('v-' + x).hidden = x !== v;
  for (const a of document.querySelectorAll('nav a')) a.toggleAttribute('aria-current', a.getAttribute('href') === '#' + v);
  render();
}
addEventListener('hashchange', () => { if (S.me) route(); });

/* ------------------------------------------------------------------ dialogs */
let editing = null;
const armDelete = (btn, label) => { btn.dataset.armed = ''; btn.textContent = label; };
const confirmStep = btn => { if (btn.dataset.armed) return true; btn.dataset.armed = '1'; btn.textContent = 'Click again to confirm'; return false; };
for (const d of document.querySelectorAll('dialog')) d.addEventListener('click', e => { if (e.target.closest('[data-close]')) d.close(); });
const busy = (form, on) => { for (const b of form.querySelectorAll('button')) b.disabled = on; };

async function openClient(id) {
  const c = id ? S.clients.get(id) : null; editing = c;
  $('dClientT').textContent = c ? 'Edit client' : 'New client';
  $('c_name').value = c?.name || ''; $('c_type').value = c?.type || 'Business'; $('c_status').value = c?.status || 'Active';
  $('c_services').value = c?.services || ''; $('c_freq').value = c?.frequency || 'Monthly'; $('c_soft').value = c?.software || 'QuickBooks Online';
  $('c_grp').value = c?.client_group || group || 'Main';
  $('c_sub').innerHTML = subOptions($('c_grp').value, c?.subgroup_id || '', 'None');
  $('c_bk').innerHTML = bkOptions(c?.bookkeeper_id || '', 'Unassigned');
  $('c_rev').innerHTML = bkOptions(c?.reviewer_id || '', 'None');
  $('c_notes').value = c?.notes || '';
  $('c_mkwrap').hidden = !!c; $('c_mk').checked = false;
  $('c_del').hidden = !c || !isAdmin(); armDelete($('c_del'), 'Delete client');
  $('c_err').textContent = ''; $('c_hist').hidden = true;
  $('dClient').showModal();
  if (c) {
    const { data } = await sb.from('assignment_log').select('*').eq('client_id', c.id).order('changed_at', { ascending: false }).limit(20);
    if (data?.length && editing === c) {
      $('c_hist').innerHTML = `<b>Assignment history</b><ol>${data.map(r => `<li>${esc(fmtTs(r.changed_at))}: ${r.from_name ? esc(r.from_name) + ' \u2192 ' : ''}${esc(r.to_name || 'Unassigned')}${r.changed_by_email ? ` <span>(by ${esc(r.changed_by_email)})</span>` : ''}</li>`).join('')}</ol>`;
      $('c_hist').hidden = false;
    }
  }
}
$('fClient').addEventListener('submit', async e => {
  e.preventDefault();
  const row = {
    name: $('c_name').value.trim(), client_group: $('c_grp').value, subgroup_id: $('c_sub').value || null, type: $('c_type').value, status: $('c_status').value, services: $('c_services').value.trim(),
    frequency: $('c_freq').value, software: $('c_soft').value, bookkeeper_id: $('c_bk').value || null, reviewer_id: $('c_rev').value || null, notes: $('c_notes').value.trim(),
  };
  if (!row.name) { $('c_err').textContent = 'Enter a client name.'; return; }
  busy(e.target, true);
  let err;
  if (editing) err = await update('clients', editing.id, row);
  else {
    const { data, error } = await sb.from('clients').insert(row).select('id').single();
    err = error ? error.message : '';
    if (!err && $('c_mk').checked) err = await insert('tasks', { client_id: data.id, title: 'Monthly close', due: nextMonthDay(15), repeat: 'Monthly' });
    reloadSoon();
  }
  busy(e.target, false);
  if (err) { $('c_err').textContent = err; return; }
  $('dClient').close(); toast(editing ? 'Client saved' : 'Client added');
});
$('c_grp').addEventListener('change', () => { $('c_sub').innerHTML = subOptions($('c_grp').value, '', 'None'); });
$('c_del').addEventListener('click', async e => {
  if (!confirmStep(e.currentTarget)) return;
  const err = await remove('clients', editing.id);
  if (err) { $('c_err').textContent = err; return; }
  $('dClient').close(); toast('Client and its tasks deleted');
});

const PRESETS = [['Monthly close', 'Monthly'], ['Bank and card reconciliations', 'Monthly'], ['Payroll', 'Monthly'], ['Sales tax filing', 'Monthly'], ['Quarterly 941 and state payroll', 'Quarterly'], ['Board or owner financial report', 'Monthly'], ['1099s', 'Annual'], ['Year-end close', 'Annual'], ['Form 990', 'Annual']];
$('presets').innerHTML = PRESETS.map(([t]) => `<button type="button" data-preset="${esc(t)}">${esc(t)}</button>`).join('');
$('presets').addEventListener('click', e => { const b = e.target.closest('[data-preset]'); if (!b) return; const p = PRESETS.find(x => x[0] === b.dataset.preset); $('t_title').value = p[0]; $('t_rep').value = p[1]; });

function openTask(id, clientId) {
  const t = id ? S.tasks.get(id) : null; editing = t;
  $('dTaskT').textContent = t ? 'Edit task' : 'New task';
  $('presets').hidden = !!t;
  $('t_title').value = t?.title || '';
  $('t_client').innerHTML = `<option value="">Choose a client</option>` + [...S.clients.values()].filter(c => c.status !== 'Offboarded' || c.id === t?.client_id).sort(byName).map(c => `<option value="${esc(c.id)}">${esc(c.name)}</option>`).join('');
  $('t_client').value = t?.client_id || clientId || '';
  $('t_who').innerHTML = `<option value="">Client\u2019s bookkeeper</option>` + bks(false).map(b => `<option value="${esc(b.id)}">${esc(b.name)}</option>`).join('');
  $('t_who').value = t?.assignee_id || '';
  $('t_due').value = t?.due || ''; $('t_rep').value = t?.repeat || ''; $('t_status').value = t?.status || 'Not started'; $('t_notes').value = t?.notes || '';
  $('t_del').hidden = !t; armDelete($('t_del'), 'Delete task');
  $('t_err').textContent = '';
  $('dTask').showModal();
}
$('fTask').addEventListener('submit', async e => {
  e.preventDefault();
  const row = { title: $('t_title').value.trim(), client_id: $('t_client').value, assignee_id: $('t_who').value || null, due: $('t_due').value || null, repeat: $('t_rep').value || null, status: $('t_status').value, notes: $('t_notes').value.trim() };
  if (!row.title || !row.client_id) { $('t_err').textContent = 'Enter a task and choose a client.'; return; }
  busy(e.target, true);
  const err = editing ? await update('tasks', editing.id, row) : await insert('tasks', row);
  busy(e.target, false);
  if (err) { $('t_err').textContent = err; return; }
  $('dTask').close();
  toast(row.status === 'Done' && row.repeat && editing?.status !== 'Done' ? `Done. The next \u201c${row.title}\u201d is scheduled.` : editing ? 'Task saved' : 'Task added');
});
$('t_del').addEventListener('click', async e => {
  if (!confirmStep(e.currentTarget)) return;
  const err = await remove('tasks', editing.id);
  if (err) { $('t_err').textContent = err; return; }
  $('dTask').close(); toast('Task deleted');
});

function openBk(id) {
  const b = id ? S.bookkeepers.get(id) : null; editing = b;
  $('dBkT').textContent = b ? 'Edit team member' : 'New team member';
  $('b_name').value = b?.name || ''; $('b_role').value = b?.role || 'Bookkeeper'; $('b_cap').value = b?.capacity ?? ''; $('b_email').value = b?.email || ''; $('b_active').checked = b ? b.active : true;
  $('b_del').hidden = !b; armDelete($('b_del'), 'Remove');
  $('b_err').textContent = '';
  $('dBk').showModal();
}
$('fBk').addEventListener('submit', async e => {
  e.preventDefault();
  const row = { name: $('b_name').value.trim(), role: $('b_role').value, capacity: $('b_cap').value === '' ? null : Number($('b_cap').value), email: $('b_email').value.trim() || null, active: $('b_active').checked };
  if (!row.name) { $('b_err').textContent = 'Enter a name.'; return; }
  busy(e.target, true);
  const err = editing ? await update('bookkeepers', editing.id, row) : await insert('bookkeepers', row);
  busy(e.target, false);
  if (err) { $('b_err').textContent = err; return; }
  $('dBk').close(); toast('Team member saved');
});
$('b_del').addEventListener('click', async e => {
  if (!confirmStep(e.currentTarget)) return;
  const err = await remove('bookkeepers', editing.id);
  if (err) { $('b_err').textContent = err; return; }
  $('dBk').close(); toast('Removed. Their clients now show as unassigned.');
});

function openSub(id, g) {
  const x = id ? S.subgroups.get(id) : null; editing = x;
  $('dSubT').textContent = x ? `Edit ${x.client_group} subgroup` : `New ${g} subgroup`;
  $('s_name').value = x?.name || ''; $('fSub').dataset.sgroup = x?.client_group || g;
  $('s_del').hidden = !x; armDelete($('s_del'), 'Delete subgroup');
  $('s_err').textContent = '';
  $('dSub').showModal();
}
$('fSub').addEventListener('submit', async e => {
  e.preventDefault();
  const name = $('s_name').value.trim();
  if (!name) { $('s_err').textContent = 'Enter a name.'; return; }
  busy(e.target, true);
  let err = editing ? await update('subgroups', editing.id, { name }) : await insert('subgroups', { client_group: e.target.dataset.sgroup, name });
  busy(e.target, false);
  if (/duplicate|unique/i.test(err)) err = 'That group already has a subgroup with this name.';
  if (err) { $('s_err').textContent = err; return; }
  $('dSub').close(); toast('Subgroup saved');
});
$('s_del').addEventListener('click', async e => {
  if (!confirmStep(e.currentTarget)) return;
  const err = await remove('subgroups', editing.id);
  if (err) { $('s_err').textContent = err; return; }
  $('dSub').close(); toast('Subgroup deleted. Its clients stay in the group with no subgroup.');
});

function openBulk() { $('bulk_grp').value = group || 'Main'; $('bulk_sub').innerHTML = subOptions($('bulk_grp').value, '', 'None'); $('bulk_txt').value = ''; $('bulk_bk').innerHTML = bkOptions('', 'Unassigned'); $('bulk_err').textContent = ''; $('dBulk').showModal(); }
$('bulk_grp').addEventListener('change', () => { $('bulk_sub').innerHTML = subOptions($('bulk_grp').value, '', 'None'); });
$('fBulk').addEventListener('submit', async e => {
  e.preventDefault();
  const existing = new Set([...S.clients.values()].map(c => c.name.toLowerCase()));
  const bk = $('bulk_bk').value || null, client_group = $('bulk_grp').value, subgroup_id = $('bulk_sub').value || null; let skipped = 0;
  const rows = [];
  for (const line of $('bulk_txt').value.split('\n')) {
    const [name, ...rest] = line.split(/\t|,/);
    const nm = (name || '').trim(); if (!nm) continue;
    if (existing.has(nm.toLowerCase())) { skipped++; continue; }
    existing.add(nm.toLowerCase());
    rows.push({ name: nm, services: rest.join(',').trim(), bookkeeper_id: bk, client_group, subgroup_id });
  }
  if (!rows.length) { $('bulk_err').textContent = skipped ? 'All of those clients are already on the list.' : 'Paste at least one client name.'; return; }
  busy(e.target, true);
  const err = await insert('clients', rows);
  busy(e.target, false);
  if (err) { $('bulk_err').textContent = err; return; }
  $('dBulk').close(); toast(`${rows.length} clients added${skipped ? `, ${skipped} duplicates skipped` : ''}`);
});

/* ------------------------------------------------------------------ list actions */
document.addEventListener('click', async e => {
  const t = e.target.closest('[data-act],[data-edit-client],[data-edit-task],[data-edit-bk],[data-client-tasks],[data-login],[data-signout],[data-auth],[data-group],[data-edit-sub],[data-new-sub]');
  if (!t) return;
  const d = t.dataset;
  if (d.act === 'new-client') openClient();
  else if (d.act === 'new-task') openTask(null, $('tcl').value);
  else if (d.act === 'new-bk') openBk();
  else if (d.act === 'bulk') openBulk();
  else if (d.editClient) openClient(d.editClient);
  else if (d.editTask) openTask(d.editTask);
  else if (d.editBk) openBk(d.editBk);
  else if ('group' in d) { group = d.group; localStorage.setItem('fc_group', group); $('csg').value = ''; if (!inGroup(S.clients.get($('tcl').value))) $('tcl').value = ''; render(); }
  else if (d.editSub) openSub(d.editSub);
  else if (d.newSub) openSub(null, d.newSub);
  else if (d.clientTasks) { $('tcl').value = d.clientTasks; $('tst').value = 'open'; $('tbk').value = ''; }
  else if (d.login) {
    if ((d.do === 'revoke' || d.do === 'delete') && !confirmStep(t)) return;
    const patch = { approve: { is_active: true }, admin: { is_admin: true }, unadmin: { is_admin: false }, revoke: { is_active: false, is_admin: false } }[d.do];
    const err = d.do === 'delete' ? await remove('profiles', d.login) : await update('profiles', d.login, patch);
    toast(err || { approve: 'Approved', admin: 'Now an admin', unadmin: 'Admin removed', revoke: 'Access revoked', delete: 'Request deleted' }[d.do]);
  }
  else if ('signout' in d) { await sb.auth.signOut(); }
  else if (d.auth) showAuth(d.auth);
});

document.addEventListener('change', async e => {
  const el = e.target, d = el.dataset;
  let err = '';
  if (d.assign) {
    const c = S.clients.get(d.assign); if (!c) return;
    el.blur();
    err = await update('clients', c.id, { bookkeeper_id: el.value || null });
    if (!err) toast(`${c.name} \u2192 ${bkName(el.value) || 'Unassigned'}`);
  } else if (d.taskWho) {
    el.blur(); err = await update('tasks', d.taskWho, { assignee_id: el.value || null });
  } else if (d.taskStatus) {
    const t = S.tasks.get(d.taskStatus); el.blur();
    err = await update('tasks', d.taskStatus, { status: el.value });
    if (!err && el.value === 'Done' && t?.repeat) toast(`Done. The next \u201c${t.title}\u201d is scheduled.`);
  } else if (d.done) {
    const t = S.tasks.get(d.done);
    err = await update('tasks', d.done, { status: el.checked ? 'Done' : 'Not started' });
    if (!err && el.checked && t?.repeat) toast(`Done. The next \u201c${t.title}\u201d is scheduled.`);
  } else if (['cbk', 'cst', 'csg', 'tbk', 'tcl', 'tst'].includes(el.id)) render();
  if (err) { toast(err); render(); }
});
$('cq').addEventListener('input', render);

/* ------------------------------------------------------------------ auth */
const FORMS = { signin: 'fSignIn', signup: 'fSignUp', forgot: 'fForgot', newpass: 'fNewPass' };
function showAuth(which) {
  $('appView').hidden = true; $('authView').hidden = false;
  for (const [k, id] of Object.entries(FORMS)) $(id).hidden = k !== which;
  $('pending').hidden = which !== 'pending'; $('setup').hidden = which !== 'setup';
  for (const el of document.querySelectorAll('#authView .err, #authView .ok')) el.textContent = '';
  const first = $(FORMS[which])?.querySelector('input'); if (first) first.focus();
}
const friendly = m => /invalid login/i.test(m) ? 'That email and password don\u2019t match.' : /email not confirmed/i.test(m) ? 'Confirm your email first: check your inbox for the link.' : m;

$('fSignIn').addEventListener('submit', async e => {
  e.preventDefault();
  const email = $('si_email').value.trim(), password = $('si_pass').value;
  if (!email || !password) { $('si_err').textContent = 'Enter your email and password.'; return; }
  busy(e.target, true);
  const { error } = await sb.auth.signInWithPassword({ email, password });
  busy(e.target, false);
  if (error) $('si_err').textContent = friendly(error.message); else $('si_pass').value = '';
});
$('fSignUp').addEventListener('submit', async e => {
  e.preventDefault();
  const full_name = $('su_name').value.trim(), email = $('su_email').value.trim(), password = $('su_pass').value;
  if (!full_name || !email) { $('su_err').textContent = 'Enter your name and email.'; return; }
  if (password.length < 10) { $('su_err').textContent = 'Use at least 10 characters for your password.'; return; }
  busy(e.target, true);
  const { data, error } = await sb.auth.signUp({ email, password, options: { data: { full_name }, emailRedirectTo: location.origin + location.pathname } });
  busy(e.target, false);
  if (error) { $('su_err').textContent = friendly(error.message); return; }
  $('su_err').textContent = '';
  if (!data.session) $('su_ok').textContent = 'Check your email for a confirmation link. After you confirm, an admin approves your account.';
});
$('fForgot').addEventListener('submit', async e => {
  e.preventDefault();
  const email = $('fp_email').value.trim();
  if (!email) { $('fp_err').textContent = 'Enter your email.'; return; }
  busy(e.target, true);
  const { error } = await sb.auth.resetPasswordForEmail(email, { redirectTo: location.origin + location.pathname });
  busy(e.target, false);
  if (error) { $('fp_err').textContent = error.message; return; }
  $('fp_ok').textContent = 'If that email has an account, a reset link is on its way.';
});
$('fNewPass').addEventListener('submit', async e => {
  e.preventDefault();
  const password = $('np_pass').value;
  if (password.length < 10) { $('np_err').textContent = 'Use at least 10 characters.'; return; }
  busy(e.target, true);
  const { error } = await sb.auth.updateUser({ password });
  busy(e.target, false);
  if (error) { $('np_err').textContent = error.message; return; }
  settingPassword = false; $('np_pass').value = '';
  toast('Password saved');
  enter((await sb.auth.getSession()).data.session);
});
$('pendingRefresh').addEventListener('click', async () => enter((await sb.auth.getSession()).data.session));

let settingPassword = arrivedFrom === 'invite' || arrivedFrom === 'recovery';
let entered = '';

async function enter(session) {
  if (!session) {
    S.me = null; entered = '';
    if (channel) { sb.removeChannel(channel); channel = null; }
    showAuth('signin'); return;
  }
  if (settingPassword) { showAuth('newpass'); return; }
  S.me = session.user;
  const { data: prof, error } = await sb.from('profiles').select('*').eq('id', S.me.id).maybeSingle();
  if (error) { showAuth('signin'); $('si_err').textContent = 'Could not load your account: ' + error.message; return; }
  S.profile = prof;
  if (!prof?.is_active) { $('pendingEmail').textContent = S.me.email; showAuth('pending'); return; }
  if (entered === S.me.id) return;
  entered = S.me.id;
  $('authView').hidden = true; $('appView').hidden = false;
  $('meEmail').textContent = S.me.email;
  if (location.hash.includes('access_token') || location.hash.includes('type=')) history.replaceState(null, '', location.pathname);
  route();
  showStatus('Loading firm data\u2026');
  await loadAll();
  if (!channel) {
    channel = sb.channel('board')
      .on('postgres_changes', { event: '*', schema: 'public' }, reloadSoon)
      .subscribe();
  }
}

/* ------------------------------------------------------------------ phone layout */
// On narrow screens table rows stack; label each cell with its column heading.
new MutationObserver(() => {
  for (const c of document.querySelectorAll('.stack td:not([data-l])')) {
    let i = 0, p = c; while ((p = p.previousElementSibling)) i += p.colSpan;
    c.dataset.l = c.closest('table').rows[0].cells[i]?.textContent || '';
  }
}).observe(document.body, { childList: true, subtree: true });

/* ------------------------------------------------------------------ failures */
// If anything throws (a dropped connection, say), re-enable buttons and say so.
addEventListener('unhandledrejection', e => {
  for (const b of document.querySelectorAll('form button')) b.disabled = false;
  const msg = e.reason?.message || String(e.reason || 'Unknown error');
  toast(/fetch|network/i.test(msg) ? 'Connection problem. Check your internet and try again.' : 'Something went wrong: ' + msg);
});

/* ------------------------------------------------------------------ start */
if (!configured || !window.supabase) { showAuth('setup'); return; }
sb = window.supabase.createClient(cfg.supabaseUrl, cfg.supabaseAnonKey, { auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true } });
sb.auth.onAuthStateChange((event, session) => {
  if (event === 'PASSWORD_RECOVERY') settingPassword = true;
  if (event === 'SIGNED_OUT') { enter(null); return; }
  // Defer: Supabase recommends not awaiting other Supabase calls inside this callback.
  setTimeout(() => enter(session), 0);
});
// Refresh when someone returns to the tab after a while.
document.addEventListener('visibilitychange', () => { if (!document.hidden && S.me && entered) reloadSoon(); });
})();
