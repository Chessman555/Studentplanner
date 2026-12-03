/* ==========================================================================
   StudyNest – app.js
   Sections:
     1. Imports & small helpers
     2. State & constants
     3. Data layer (normalize, load, persist)
     4. UI utilities (update, toast)
     5. Auth gate & Firebase
     6. Navigation & rendering
     7. Derived-data helpers
     8. Page templates
     9. Focus timer
    10. Modals & forms
    11. Page wiring (event handlers)
    12. External APIs (resources, weather)
    13. Settings, backup & export
    14. Reminders
    15. Init
   ========================================================================== */


/* ==========================================================================
   1. Imports & small helpers
   ========================================================================== */
import { firebaseConfig } from './firebase-config.js';

const $ = (s, root = document) => root.querySelector(s);
const $$ = (s, root = document) => [...root.querySelectorAll(s)];

const escape = s => String(s ?? '').replace(/[&<>"']/g, c => ({
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;'
}[c]));

const today = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

const uid = () => globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random()}`;

const dateFmt = (iso) => iso
  ? new Date(iso + 'T12:00:00').toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })
  : 'No date';

const dateFrom = (iso) => new Date(iso + 'T12:00:00');

const defaultData = () => ({
  tasks: [],
  schedule: [],
  courses: [],
  notes: [],
  cards: [],
  study: [],
  resources: [],
  settings: { focus: 25, break: 5, goal: 10, notifications: false, city: 'New York' }
});


/* ==========================================================================
   2. State & constants
   ========================================================================== */
let db = defaultData(),
  mode = 'guest',
  cloud = null,
  page = 'dashboard',
  currentMonth = new Date().getMonth(),
  currentYear = new Date().getFullYear(),
  selectedDay = today(),
  timer = { kind: 'focus', remaining: 1500, total: 1500, running: false, last: null, handle: null },
  cardIndex = 0,
  cardFlipped = false;

let saveTimer = null,
  toastTimer = null;

const STORAGE = 'studynest_data_v2';

const pages = {
  dashboard: 'Dashboard',
  tasks: 'Assignments',
  calendar: 'Academic Calendar',
  schedule: 'Study Schedule',
  grades: 'Grades & GPA',
  focus: 'Focus Timer',
  notes: 'Notes & Flashcards',
  resources: 'Resource Finder',
  analytics: 'Study Analytics',
  settings: 'Settings'
};

const VALID = {
  'tasks': ['id', 'name', 'course', 'date', 'priority', 'notes', 'completed', 'created'],
  schedule: ['id', 'subject', 'date', 'time', 'duration'],
  courses: ['id', 'name', 'credits', 'grade'],
  notes: ['id', 'title', 'subject', 'body', 'created'],
  cards: ['id', 'subject', 'front', 'back'],
  study: ['id', 'at', 'minutes'],
  resources: ['id', 'type', 'title', 'url', 'description']
};


/* ==========================================================================
   3. Data layer (normalize, load, persist)
   ========================================================================== */
function normalizeData(v) {
  const fresh = defaultData();
  if (!v || typeof v !== 'object' || Array.isArray(v)) return fresh;

  for (const key of Object.keys(VALID)) {
    if (Array.isArray(v[key])) {
      fresh[key] = v[key]
        .filter(x => x && typeof x === 'object' && !Array.isArray(x))
        .slice(0, 3000)
        .map(x => Object.fromEntries(
          VALID[key]
            .filter(k => Object.hasOwn(x, k))
            .map(k => [k, x[k]])
        ));
    }
  }

  if (v.settings && typeof v.settings === 'object') {
    fresh.settings = {
      ...fresh.settings,
      ...Object.fromEntries(
        ['focus', 'break', 'goal', 'notifications', 'city']
          .filter(k => Object.hasOwn(v.settings, k))
          .map(k => [k, v.settings[k]])
      )
    };
  }

  return fresh;
}

function loadGuest() {
  let saved;
  try {
    saved = JSON.parse(localStorage.getItem(STORAGE));
  } catch {}

  if (saved) {
    db = normalizeData(saved);
    return;
  }

  db = defaultData();

  try {
    let oldTasks = JSON.parse(localStorage.getItem('studentTasks') || '[]');
    let oldSchedule = JSON.parse(localStorage.getItem('studentSchedule') || '[]');

    if (Array.isArray(oldTasks)) {
      db.tasks = oldTasks
        .filter(x => x && x.name)
        .map(x => ({ ...x, id: String(x.id), created: x.created || today() }));
    }
    if (Array.isArray(oldSchedule)) {
      db.schedule = oldSchedule
        .filter(x => x && x.subject)
        .map(x => ({ ...x, id: String(x.id) }));
    }
  } catch {}

  localStorage.setItem(STORAGE, JSON.stringify(db));
}

function persist() {
  if (mode === 'guest') {
    try {
      localStorage.setItem(STORAGE, JSON.stringify(db));
    } catch {
      toast('Local storage is full. Export your data from Settings.');
    }
  } else if (mode === 'cloud' && cloud) {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(async () => {
      try {
        await cloud.save(db);
        $('#modePill').textContent = '● Cloud synced';
      } catch (err) {
        $('#modePill').textContent = '⚠ Sync failed';
        console.error(err);
        toast('Cloud save failed. Check connection and Firestore rules.');
      }
    }, 800);
  }
}


/* ==========================================================================
   4. UI utilities (update, toast)
   ========================================================================== */
function update(fn) {
  fn();
  persist();
  render();
}

function toast(msg) {
  const el = $('#toast');
  el.textContent = msg;
  el.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.add('hidden'), 4000);
}


/* ==========================================================================
   5. Auth gate & Firebase
   ========================================================================== */
function enter() {
  $('#authGate').classList.add('hidden');
  $('#appShell').classList.remove('hidden');
  $('#sidebarName').textContent = mode === 'guest' ? 'Guest Student' : cloud?.user?.email?.split('@')[0] || 'Student';
  $('#userAvatar').textContent = $('#sidebarName').textContent[0]?.toUpperCase() || 'S';
  $('#storageMode').textContent = mode === 'guest' ? 'Guest · This browser' : 'Firebase · Cloud sync';
  $('#modePill').textContent = mode === 'guest' ? '● Local mode' : '● Cloud account';
  switchPage('dashboard');
}

function showGate() {
  stopTimer();
  $('#appShell').classList.add('hidden');
  $('#authGate').classList.remove('hidden');
  $('#authChoices').classList.remove('hidden');
  $('#cloudAuthForm').classList.add('hidden');
  $('#authMessage').textContent = '';
}

$('#guestStart').onclick = () => {
  mode = 'guest';
  cloud = null;
  loadGuest();
  enter();
};

$('#firebaseShowLogin').onclick = () => {
  if (!firebaseConfig) {
    toast('Firebase is not configured. Read FIREBASE_SETUP.md or continue as guest.');
    return;
  }
  $('#authChoices').classList.add('hidden');
  $('#cloudAuthForm').classList.remove('hidden');
  $('#authTitle').textContent = 'Sign in to StudyNest';
  $('#authDescription').textContent = 'Your schoolwork, synced across devices.';
};

$('#authBack').onclick = () => {
  $('#authChoices').classList.remove('hidden');
  $('#cloudAuthForm').classList.add('hidden');
  $('#authTitle').textContent = 'Welcome to your study space';
  $('#authDescription').textContent = 'Choose how you want to get started.';
};

$('#showPassword').onchange = e => $('#authPassword').type = e.target.checked ? 'text' : 'password';

async function firebaseModule() {
  return await import('https://www.gstatic.com/firebasejs/11.10.0/firebase-app.js');
}

let firebaseServices = null;

async function getFirebase() {
  if (firebaseServices) return firebaseServices;
  if (!firebaseConfig) throw Error('Firebase is not configured');

  const [
    { initializeApp },
    { getAuth, createUserWithEmailAndPassword, signInWithEmailAndPassword, sendPasswordResetEmail, signOut },
    { getFirestore, doc, getDoc, setDoc }
  ] = await Promise.all([
    firebaseModule(),
    import('https://www.gstatic.com/firebasejs/11.10.0/firebase-auth.js'),
    import('https://www.gstatic.com/firebasejs/11.10.0/firebase-firestore.js')
  ]);

  const app = initializeApp(firebaseConfig);
  firebaseServices = {
    auth: getAuth(app),
    firestore: getFirestore(app),
    createUserWithEmailAndPassword,
    signInWithEmailAndPassword,
    sendPasswordResetEmail,
    signOut,
    doc,
    getDoc,
    setDoc
  };
  return firebaseServices;
}

$('#cloudAuthForm').onsubmit = async e => {
  e.preventDefault();
  const email = $('#authEmail').value.trim(),
    pass = $('#authPassword').value;
  $('#authMessage').textContent = 'Signing in...';
  try {
    const f = await getFirebase();
    const cred = await f.signInWithEmailAndPassword(f.auth, email, pass);
    await startCloud(f, cred.user);
  } catch (err) {
    $('#authMessage').textContent = err.message || 'Sign-in failed';
  }
};

$('#authRegister').onclick = async () => {
  const email = $('#authEmail').value.trim(),
    pass = $('#authPassword').value;
  if (!email || pass.length < 6) {
    $('#authMessage').textContent = 'Enter an email and a password of at least 6 characters.';
    return;
  }
  $('#authMessage').textContent = 'Creating account...';
  try {
    const f = await getFirebase();
    const cred = await f.createUserWithEmailAndPassword(f.auth, email, pass);
    await startCloud(f, cred.user);
  } catch (err) {
    $('#authMessage').textContent = err.message || 'Registration failed';
  }
};

$('#authReset').onclick = async () => {
  const email = $('#authEmail').value.trim();
  if (!email) {
    $('#authMessage').textContent = 'Enter your email address first.';
    return;
  }
  try {
    const f = await getFirebase();
    await f.sendPasswordResetEmail(f.auth, email);
    $('#authMessage').textContent = 'If the account exists, a reset email will be sent.';
  } catch (err) {
    $('#authMessage').textContent = err.message;
  }
};

async function startCloud(f, user) {
  const ref = f.doc(f.firestore, 'students', user.uid);
  try {
    const snap = await f.getDoc(ref);
    db = snap.exists() ? normalizeData(snap.data().planner) : defaultData();
    mode = 'cloud';
    cloud = {
      user,
      save: async d => f.setDoc(ref, { planner: d, updatedAt: new Date().toISOString() })
    };
    if (!snap.exists()) await cloud.save(db);
    enter();
  } catch (err) {
    await f.signOut(f.auth);
    $('#authMessage').textContent = 'Cannot access cloud data: ' + err.message;
  }
}

$('#logoutButton').onclick = async () => {
  if (mode === 'cloud') {
    clearTimeout(saveTimer);
    if (cloud) {
      try {
        await cloud.save(db);
        const f = await getFirebase();
        await f.signOut(f.auth);
      } catch (err) {
        toast('Cloud sync or sign-out failed. Try again.');
        return;
      }
    }
  }
  mode = 'guest';
  cloud = null;
  db = defaultData();
  showGate();
};


/* ==========================================================================
   6. Navigation & rendering
   ========================================================================== */
$('#quickAdd').onclick = () => openTask();

$('#nav').onclick = e => {
  const b = e.target.closest('[data-page]');
  if (b) switchPage(b.dataset.page);
};

function switchPage(name) {
  if (!pages[name]) return;
  page = name;
  $$('.nav-link').forEach(x => x.classList.toggle('active', x.dataset.page === name));
  $('#pageTitle').textContent = pages[name];
  $('#crumbPage').textContent = pages[name].toUpperCase();
  $('#dateLabel').textContent = new Date().toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' });
  render();
}

function render() {
  const view = $('#view');
  switch (page) {
    case 'dashboard': view.innerHTML = dashboardHTML(); break;
    case 'tasks': view.innerHTML = tasksHTML(); break;
    case 'calendar': view.innerHTML = calendarHTML(); break;
    case 'schedule': view.innerHTML = scheduleHTML(); break;
    case 'grades': view.innerHTML = gradesHTML(); break;
    case 'focus': view.innerHTML = focusHTML(); break;
    case 'notes': view.innerHTML = notesHTML(); break;
    case 'resources': view.innerHTML = resourcesHTML(); break;
    case 'analytics': view.innerHTML = analyticsHTML(); break;
    case 'settings': view.innerHTML = settingsHTML(); break;
  }
  wirePage();
}


/* ==========================================================================
   7. Derived-data helpers
   ========================================================================== */
const empty = (title, msg) => `<div class="muted-box"><strong>${escape(title)}</strong>${escape(msg)}</div>`;

const short = s => escape(String(s || '').slice(0, 180));

const pendingTasks = () => db.tasks
  .filter(t => !t.completed)
  .sort((a, b) => (a.date || '').localeCompare(b.date || ''));

function dueSoon() {
  const max = new Date();
  max.setDate(max.getDate() + 7);
  return pendingTasks().filter(t => t.date && dateFrom(t.date) >= dateFrom(today()) && dateFrom(t.date) <= max).length;
}

function completedPercent() {
  return db.tasks.length ? Math.round(100 * db.tasks.filter(t => t.completed).length / db.tasks.length) : 0;
}

function totalHours() {
  return db.study.reduce((sum, s) => sum + (+s.minutes || 0), 0) / 60;
}

function semesterGpa() {
  let pts = 0,
    credits = 0;
  for (const c of db.courses) {
    const g = gradePoint(c.grade);
    if (Number.isFinite(g) && +c.credits > 0) {
      pts += g * (+c.credits);
      credits += +c.credits;
    }
  }
  return credits ? { gpa: pts / credits, credits } : null;
}

function gradePoint(g) {
  const map = { 'A+': 4, 'A': 4, 'A-': 3.7, 'B+': 3.3, 'B': 3, 'B-': 2.7, 'C+': 2.3, 'C': 2, 'C-': 1.7, 'D+': 1.3, 'D': 1, 'F': 0 };
  return Object.hasOwn(map, g) ? map[g] : NaN;
}


/* ==========================================================================
   8. Page templates
   ========================================================================== */

/* ---- Shared list items ---- */
function taskHTML(t, actions = true) {
  return `<div class="list-item ${t.completed ? 'done' : ''}"><input type="checkbox" data-action="toggle-task" data-id="${escape(t.id)}" ${t.completed ? 'checked' : ''} aria-label="Mark task complete"><div class="grow"><strong>${short(t.name)}</strong><p>${short(t.course || 'General')} · Due ${dateFmt(t.date)} ${t.notes ? '· ' + short(t.notes) : ''}</p></div><span class="tag ${escape(t.priority || 'medium')}">${escape(t.priority || 'medium')}</span>${actions ? `<div class="mini-actions"><button class="icon-button" data-action="edit-task" data-id="${escape(t.id)}" aria-label="Edit">✎</button><button class="icon-button" data-action="delete-task" data-id="${escape(t.id)}" aria-label="Delete">×</button></div>` : ''}</div>`;
}

function scheduleItem(s, actions = true) {
  return `<div class="list-item"><div class="grow"><strong>${short(s.subject)}</strong><p>${dateFmt(s.date)} · ${escape(s.time)} · ${Number(s.duration) || 30} minutes</p></div>${actions ? `<div class="mini-actions"><button class="icon-button" data-action="edit-session" data-id="${escape(s.id)}" aria-label="Edit">✎</button><button class="icon-button" data-action="delete-session" data-id="${escape(s.id)}" aria-label="Delete">×</button></div>` : ''}</div>`;
}

/* ---- Dashboard ---- */
function dashboardHTML() {
  const greet = new Date().getHours() < 12 ? 'Good morning' : new Date().getHours() < 18 ? 'Good afternoon' : 'Good evening';
  const up = pendingTasks().slice(0, 5);
  const sess = db.schedule.filter(s => s.date === today()).sort((a, b) => a.time.localeCompare(b.time));
  const overdue = pendingTasks().filter(t => t.date && t.date < today()).length;

  return `<div class="hero"><h2>${greet}, let's make progress ✨</h2><p>Everything you need to stay on top of your semester, in one place.</p></div>${overdue ? `<div class="alert">⚠ You have <strong>${overdue}</strong> overdue assignment${overdue !== 1 ? 's' : ''}. Review them in Assignments.</div>` : ''}<div class="metrics"><div class="metric"><span class="metric-icon">☑</span><small>Total assignments</small><strong>${db.tasks.length}</strong></div><div class="metric"><span class="metric-icon">◷</span><small>Pending</small><strong>${pendingTasks().length}</strong></div><div class="metric"><span class="metric-icon">✓</span><small>Completed</small><strong>${db.tasks.filter(t => t.completed).length}</strong></div><div class="metric"><span class="metric-icon">!</span><small>Due next 7 days</small><strong>${dueSoon()}</strong></div></div><div class="two-col"><section class="panel"><div class="panel-header"><h3>Upcoming assignments</h3><button class="link-button" data-goto="tasks">View all →</button></div>${up.length ? up.map(t => taskHTML(t, false)).join('') : empty('Nothing due', 'Add an assignment to get started.')}</section><section class="panel"><div class="panel-header"><h3>Today's study plan</h3><button class="link-button" data-goto="schedule">Manage →</button></div>${sess.length ? sess.map(s => scheduleItem(s, false)).join('') : empty('No sessions scheduled', 'Plan a study session today.')}</section></div><div class="three-col"><section class="panel"><h3>Assignment completion</h3><strong style="font-size:1.8rem">${completedPercent()}%</strong><div class="progress-track" style="margin:12px 0"><div class="progress-fill" style="width:${completedPercent()}%"></div></div><p class="hint">Keep making steady progress.</p></section><section class="panel"><h3>Semester GPA</h3><strong style="font-size:1.8rem">${semesterGpa()?.gpa.toFixed(2) || '—'}</strong><p class="hint">${semesterGpa() ? 'Based on your entered course grades' : 'Add courses to estimate your GPA'}</p><button class="link-button" data-goto="grades">Open GPA calculator →</button></section><section class="panel"><h3>Study time logged</h3><strong style="font-size:1.8rem">${totalHours().toFixed(1)}h</strong><p class="hint">All completed focus sessions recorded.</p><button class="link-button" data-goto="focus">Start focusing →</button></section></div><section class="panel" id="weatherPanel"><div class="panel-header"><h3>Campus weather</h3><button class="link-button" id="refreshWeather">Refresh</button></div><div id="weatherContent" class="loading">Loading weather for ${escape(db.settings.city)}…</div><p class="hint">Weather data: Open-Meteo. City can be changed in Settings.</p></section>`;
}

/* ---- Assignments ---- */
function tasksHTML() {
  return `<div class="section-head"><div><h2>Manage your assignments</h2><p>Sort by deadline, mark complete, and prioritize coursework.</p></div><button class="btn primary" id="addTask">+ New task</button></div><div class="filter-row"><input id="taskSearch" type="search" placeholder="Search name or course..."><select id="taskStatus"><option value="all">All statuses</option><option value="pending">Pending</option><option value="done">Completed</option></select><select id="taskPriorityFilter"><option value="all">All priorities</option><option value="high">High</option><option value="medium">Medium</option><option value="low">Low</option></select></div><div class="panel" id="taskList">${db.tasks.length ? db.tasks.slice().sort((a, b) => (a.date || '').localeCompare(b.date || '')).map(t => taskHTML(t)).join('') : empty('No assignments yet', 'Click New task to add your first assignment.')}</div>`;
}

function filterTasks() {
  const q = ($('#taskSearch')?.value || '').toLowerCase(),
    status = $('#taskStatus')?.value,
    priority = $('#taskPriorityFilter')?.value;

  const results = db.tasks
    .filter(t =>
      (t.name + ' ' + t.course).toLowerCase().includes(q) &&
      (status === 'all' || (status === 'done') === !!t.completed) &&
      (priority === 'all' || t.priority === priority)
    )
    .sort((a, b) => (a.date || '').localeCompare(b.date || ''));

  $('#taskList').innerHTML = results.length
    ? results.map(t => taskHTML(t)).join('')
    : empty('No matching assignments', 'Try changing your filters.');
}

/* ---- Academic calendar ---- */
function calendarHTML() {
  const first = new Date(currentYear, currentMonth, 1);
  const count = new Date(currentYear, currentMonth + 1, 0).getDate();
  const offset = first.getDay();

  let cells = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
    .map(x => `<div class="cal-day-name">${x}</div>`)
    .join('');

  for (let i = 0; i < offset; i++) cells += '<div class="cal-day blank"></div>';

  for (let d = 1; d <= count; d++) {
    const iso = `${currentYear}-${String(currentMonth + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
    let tasks = db.tasks.filter(x => x.date === iso),
      ss = db.schedule.filter(x => x.date === iso);

    cells += `<button class="cal-day ${iso === today() ? 'today' : ''}" data-action="cal-date" data-day="${iso}"><small>${d}</small>${tasks.slice(0, 2).map(t => `<div class="cal-chip">${escape(t.name)}</div>`).join('')}${ss.slice(0, 1).map(t => `<div class="cal-chip event">${escape(t.subject)}</div>`).join('')}${tasks.length + ss.length > 3 ? `<div class="cal-chip">+ more</div>` : ''}</button>`;
  }

  const dayTasks = db.tasks.filter(t => t.date === selectedDay),
    daySched = db.schedule.filter(s => s.date === selectedDay);

  return `<div class="panel"><div class="panel-header"><h3>Monthly academic calendar</h3><div class="cal-controls"><button class="btn small-btn" id="calPrev">←</button><strong>${first.toLocaleDateString(undefined, { month: 'long', year: 'numeric' })}</strong><button class="btn small-btn" id="calNext">→</button><button class="btn small-btn" id="calToday">Today</button></div></div><div class="calendar-days">${cells}</div></div><div class="panel"><div class="panel-header"><h3>${dateFmt(selectedDay)} · Agenda</h3><div class="row"><button class="btn small-btn" id="calNewTask">+ Assignment</button><button class="btn small-btn" id="calNewSession">+ Study</button></div></div>${dayTasks.map(t => taskHTML(t)).join('')}${daySched.map(s => scheduleItem(s)).join('')}${!dayTasks.length && !daySched.length ? empty('No plans for this date', 'Click a button above to add something.') : ''}</div>`;
}

/* ---- Study schedule ---- */
function scheduleHTML() {
  const sess = db.schedule.slice().sort((a, b) => (a.date + ' ' + a.time).localeCompare(b.date + ' ' + b.time));

  return `<div class="section-head"><div><h2>Build a study routine</h2><p>Time-block study sessions for each subject.</p></div><button id="addSession" class="btn primary">+ Schedule session</button></div><div class="panel">${sess.length ? sess.map(s => scheduleItem(s)).join('') : empty('Your schedule is clear', 'Add a study session to begin.')}</div>`;
}

/* ---- Grades & GPA ---- */
function gradesHTML() {
  const result = semesterGpa();

  return `<div class="section-head"><div><h2>Track course performance</h2><p>Estimated GPA on the standard US 4.0 scale.</p></div><button class="btn primary" id="addCourse">+ Add course</button></div><div class="metrics"><div class="metric"><small>Semester GPA</small><strong>${result ? result.gpa.toFixed(2) : '—'}</strong></div><div class="metric"><small>Attempted graded credits</small><strong>${result ? result.credits : 0}</strong></div><div class="metric"><small>Courses entered</small><strong>${db.courses.length}</strong></div><div class="metric"><small>Grading scale</small><strong>4.0</strong></div></div><div class="panel"><h3>Your courses</h3><div style="overflow:auto"><table class="grade-table"><thead><tr><th>Course</th><th>Credits</th><th>Grade</th><th class="numeric">Grade points</th><th></th></tr></thead><tbody>${db.courses.length ? db.courses.map(c => `<tr><td>${short(c.name)}</td><td>${escape(c.credits)}</td><td><span class="tag">${escape(c.grade)}</span></td><td class="numeric">${Number.isFinite(gradePoint(c.grade)) ? gradePoint(c.grade).toFixed(1) : '—'}</td><td><button class="icon-button" data-action="edit-course" data-id="${escape(c.id)}" aria-label="Edit">✎</button><button class="icon-button" data-action="delete-course" data-id="${escape(c.id)}" aria-label="Delete">×</button></td></tr>`).join('') : `<tr><td colspan="5">${empty('No courses yet', 'Add a course to estimate your GPA.')}</td></tr>`}</tbody></table></div><p class="hint">This GPA is for the courses you enter here only. Your university may use a different grading scale, plus/minus values, or rules for repeated courses.</p></div><div class="panel"><h3>What-if grade calculator</h3><p class="hint">Estimate the score you need on your final exam to reach a target course percentage.</p><div class="form-grid"><label>Current grade (%)<input id="whatCurrent" type="number" min="0" max="100" value="82"></label><label>Final exam weight (%)<input id="whatWeight" type="number" min="1" max="100" value="30"></label><label>Target overall grade (%)<input id="whatTarget" type="number" min="0" max="100" value="90"></label><div><label>Result</label><div class="panel" id="whatResult" style="margin:0;padding:11px">—</div></div></div><p class="hint">Assumes the current grade represents all work outside the remaining final exam.</p></div>`;
}

function calcWhat() {
  let a = Number($('#whatCurrent').value),
    w = Number($('#whatWeight').value),
    t = Number($('#whatTarget').value);

  if (![a, w, t].every(Number.isFinite) || w <= 0 || w > 100 || a < 0 || a > 100 || t < 0 || t > 100) {
    $('#whatResult').textContent = 'Enter valid percentages';
    return;
  }

  const need = (t - a * (1 - w / 100)) / (w / 100);
  $('#whatResult').textContent = `${need.toFixed(1)}% needed ${need > 100 ? '(above 100%; not reachable)' : need < 0 ? '(target already secured)' : ''}`;
}

/* ---- Focus timer page ---- */
function focusHTML() {
  const duration = Number(db.settings[timer.kind] || 25);

  return `<div class="two-col"><div class="panel timer-wrap"><h3>Stay focused, one session at a time</h3><div class="pills" style="justify-content:center"><button class="pill ${timer.kind === 'focus' ? 'selected' : ''}" data-action="timer-mode" data-kind="focus">Focus</button><button class="pill ${timer.kind === 'break' ? 'selected' : ''}" data-action="timer-mode" data-kind="break">Short break</button></div><div class="timer-ring" id="timerRing"><div class="timer-ring-inner"><span id="timerDisplay">${timerFmt(timer.remaining)}</span><small>${timer.kind === 'focus' ? 'Focus time' : 'Break time'}</small></div></div><div class="row timer-actions"><button class="btn primary" id="timerStart">${timer.running ? 'Pause' : 'Start focus'}</button><button class="btn outline" id="timerReset">Reset</button></div><p class="hint">Keep this page open while studying. Completed focus sessions are saved automatically.</p></div><div class="panel"><h3>Study goal</h3><strong style="font-size:2.5rem">${totalHours().toFixed(1)}h</strong><p class="muted">total recorded study time</p><div class="progress-track"><div class="progress-fill" style="width:${Math.min(100, totalHours() / Math.max(1, Number(db.settings.goal) || 10) * 100)}%"></div></div><p class="hint">${escape(db.settings.goal)}-hour goal · Adjust the goal in Settings</p><div class="divider"></div><h3>Recent focus sessions</h3>${db.study.slice(-6).reverse().map(s => `<div class="list-item"><span>${dateFmt(s.at.slice(0, 10))}</span><strong>${+s.minutes} min</strong></div>`).join('') || empty('No sessions yet', 'Complete a focus session to log time.')}</div></div>`;
}

/* ---- Notes & flashcards ---- */
function notesHTML() {
  return `<div class="section-head"><div><h2>Keep your knowledge organized</h2><p>Capture key concepts and practice active recall.</p></div><div class="row"><button class="btn outline" id="addFlashcard">+ Flashcard</button><button class="btn primary" id="addNote">+ Note</button></div></div><div class="two-col"><div class="panel"><div class="panel-header"><h3>Class notes (${db.notes.length})</h3></div>${db.notes.length ? db.notes.slice().reverse().map(n => `<div class="note-card"><div class="row spread"><strong>${short(n.title)}</strong><div class="mini-actions"><button class="icon-button" data-action="edit-note" data-id="${escape(n.id)}">✎</button><button class="icon-button" data-action="delete-note" data-id="${escape(n.id)}">×</button></div></div><p><span class="tag">${short(n.subject)}</span></p><p class="note-text">${escape(n.body)}</p></div>`).join('') : empty('No notes', 'Save a class note to get started.')}</div><div class="panel"><div class="panel-header"><h3>Flashcard practice (${db.cards.length})</h3></div>${db.cards.length ? `<div class="flashcard" id="flashcard" role="button" tabindex="0"><div><div id="flashText">${escape(db.cards[cardIndex % db.cards.length]?.front)}</div><small>${escape(db.cards[cardIndex % db.cards.length]?.subject)} · Click to flip</small></div></div><div class="row spread" style="margin-top:13px"><button class="btn outline" id="flashPrev">← Previous</button><span class="hint">${cardIndex % db.cards.length + 1} / ${db.cards.length}</span><button class="btn outline" id="flashNext">Next →</button></div><div class="row" style="margin-top:12px"><button class="btn danger small-btn" data-action="delete-card" data-id="${escape(db.cards[cardIndex % db.cards.length].id)}">Delete this card</button></div>` : empty('No flashcards yet', 'Create a flashcard with a question and answer.')}</div></div>`;
}

/* ---- Resource finder ---- */
function resourcesHTML() {
  return `<div class="section-head"><div><h2>Discover better study material</h2><p>Search live public book data and open-source GitHub projects.</p></div></div><div class="panel"><div class="filter-row"><select id="resourceType"><option value="books">Books · Open Library API</option><option value="code">Code · GitHub REST API</option></select><input id="resourceSearch" type="search" placeholder="Try: data structures, chemistry, python..." value="data structures"><button class="btn primary" id="resourceSubmit">Search API →</button></div><div class="alert success-alert">API integration is live when you search. These are public, unauthenticated requests and do not need a GitHub API key. Results may be limited by provider rate limits.</div><div id="resourceResults">${empty('Search for learning resources', 'Choose a source, enter a topic, and click Search API.')}</div></div><div class="panel"><h3>Saved resources (${db.resources.length})</h3>${db.resources.length ? db.resources.map(r => `<div class="list-item"><div class="grow"><strong>${short(r.title)}</strong><p>${short(r.description)} · <a href="${escape(r.url)}" target="_blank" rel="noopener noreferrer">Open resource ↗</a></p></div><button class="icon-button" data-action="delete-resource" data-id="${escape(r.id)}">×</button></div>`).join('') : empty('No saved resources yet', 'Use the resource finder to bookmark useful links.')}</div>`;
}

/* ---- Analytics ---- */
function daySeries() {
  const arr = [];
  for (let i = 6; i >= 0; i--) {
    const d = new Date();
    d.setDate(d.getDate() - i);
    let day = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    arr.push({
      day,
      label: d.toLocaleDateString(undefined, { weekday: 'short' }),
      minutes: db.study.filter(s => String(s.at).slice(0, 10) === day).reduce((n, s) => n + (+s.minutes || 0), 0)
    });
  }
  return arr;
}

function analyticsHTML() {
  const series = daySeries(),
    max = Math.max(60, ...series.map(s => s.minutes)),
    courseCounts = {};

  for (const t of db.tasks) {
    const c = t.course || 'General';
    courseCounts[c] ??= { done: 0, total: 0 };
    courseCounts[c].total++;
    if (t.completed) courseCounts[c].done++;
  }

  return `<div class="section-head"><div><h2>Your progress, made visible</h2><p>Use your study patterns to plan a better week.</p></div></div><div class="metrics"><div class="metric"><small>Assignment completion</small><strong>${completedPercent()}%</strong></div><div class="metric"><small>Focus hours logged</small><strong>${totalHours().toFixed(1)}</strong></div><div class="metric"><small>Study sessions</small><strong>${db.study.length}</strong></div><div class="metric"><small>Overdue tasks</small><strong>${pendingTasks().filter(t => t.date < today()).length}</strong></div></div><div class="two-col"><div class="panel"><h3>Daily study time · past 7 days</h3><div class="bar-chart">${series.map(s => `<div class="bar-column" title="${s.minutes} minutes"><div class="bar" style="height:${Math.max(2, 130 * s.minutes / max)}px"></div><small>${escape(s.label)}</small></div>`).join('')}</div><p class="hint">Based on completed Pomodoro focus sessions. Minutes logged: ${series.reduce((n, s) => n + s.minutes, 0)}</p></div><div class="panel"><h3>Assignment progress by course</h3>${Object.entries(courseCounts).length ? Object.entries(courseCounts).map(([name, data]) => `<div style="margin-bottom:17px"><div class="row spread" style="margin-bottom:8px"><strong class="small">${short(name)}</strong><span class="hint">${data.done}/${data.total}</span></div><div class="progress-track"><div class="progress-fill" style="width:${Math.round(data.done / data.total * 100)}%"></div></div></div>`).join('') : empty('No course data yet', 'Add assignments with course names to see progress.')}</div></div>`;
}

/* ---- Settings ---- */
function settingsHTML() {
  return `<div class="section-head"><div><h2>Make the planner yours</h2><p>Personalize focus sessions, weather, reminders, and backups.</p></div></div><div class="two-col"><div class="panel"><h3>Preferences</h3><form id="settingsForm" class="stack"><label>Weather city<input id="settingCity" value="${escape(db.settings.city)}" maxlength="70" required></label><div class="form-grid"><label>Focus length (minutes)<input id="settingFocus" type="number" min="1" max="180" value="${escape(db.settings.focus)}"></label><label>Break length (minutes)<input id="settingBreak" type="number" min="1" max="60" value="${escape(db.settings.break)}"></label><label>Total study goal (hours)<input id="settingGoal" type="number" min="1" max="1000" value="${escape(db.settings.goal)}"></label></div><button class="btn primary">Save preferences</button></form><div class="divider"></div><h3>Browser reminders</h3><p class="hint">Show an optional browser reminder for tasks due tomorrow when the site is open. The browser must grant notification permission.</p><button class="btn outline" id="enableNotifications">${db.settings.notifications ? 'Reminders enabled' : 'Enable reminders'}</button></div><div class="panel"><h3>Your data & backup</h3><div class="alert">${mode === 'guest' ? 'Guest data stays in this browser. Clearing browser data or switching devices can remove it. Export backups regularly.' : 'Cloud data is saved to Firebase Firestore. You can still export a backup.'}</div><div class="stack compact"><button class="btn primary" id="exportData">↓ Export JSON backup</button><label class="btn outline" style="text-align:center;cursor:pointer">↑ Import JSON backup<input id="importData" type="file" accept="application/json,.json" class="hidden"></label><button class="btn outline" id="exportCsv">↓ Export assignments CSV</button><button class="btn danger" id="clearData">Delete all planner data</button></div><p class="hint">Importing replaces existing planner data. Keep backups in a safe place.</p></div></div><div class="panel"><h3>About this project</h3><p class="hint">StudyNest is a static-site student planner built with HTML, CSS, and JavaScript. Public APIs: GitHub, Open Library, Open-Meteo. Optional Firebase Auth + Firestore provides cloud accounts. GitHub Pages does not provide a private database or server-side API keys.</p><p class="hint">For full documentation, open README.md and API_GUIDE.md included with this project.</p></div>`;
}


/* ==========================================================================
   9. Focus timer
   ========================================================================== */
function timerFmt(sec) {
  return `${String(Math.floor(sec / 60)).padStart(2, '0')}:${String(sec % 60).padStart(2, '0')}`;
}

function timerPaint() {
  const txt = $('#timerDisplay');
  if (txt) txt.textContent = timerFmt(timer.remaining);

  const ring = $('#timerRing');
  if (ring) {
    const p = Math.max(0, Math.min(100, 100 * timer.remaining / timer.total));
    ring.style.background = `conic-gradient(#4f46e5 ${p}%,#e8e5ff ${p}% 100%)`;
  }

  if (page === 'focus' && $('#timerStart')) {
    $('#timerStart').textContent = timer.running ? 'Pause' : 'Start ' + (timer.kind === 'focus' ? 'focus' : 'break');
  }
}

function timerTick() {
  if (!timer.running) return;

  const now = Date.now();
  const dt = Math.floor((now - timer.last) / 1000);
  if (dt <= 0) return;

  timer.last += dt * 1000;
  timer.remaining = Math.max(0, timer.remaining - dt);
  timerPaint();

  if (timer.remaining <= 0) {
    timer.running = false;
    clearInterval(timer.handle);

    if (timer.kind === 'focus') {
      db.study.push({ id: uid(), at: new Date().toISOString(), minutes: timer.total / 60 });
      persist();
      toast('Focus session complete! Time recorded.');
      if ('Notification' in window && Notification.permission === 'granted') {
        new Notification('StudyNest', { body: 'Nice work! Your study session is finished.' });
      }
    } else {
      toast('Break is over. Ready to focus again?');
    }
    render();
  }
}

function stopTimer() {
  timer.running = false;
  clearInterval(timer.handle);
  timer.handle = null;
}

function setTimerKind(kind) {
  stopTimer();
  timer.kind = kind;
  timer.remaining = timer.total = Math.max(1, Number(db.settings[kind]) || 25) * 60;
  render();
}


/* ==========================================================================
   10. Modals & forms
   ========================================================================== */
function modal(title, html, onSubmit) {
  $('#modalTitle').textContent = title;
  $('#modalBody').innerHTML = html;
  $('#modalShade').classList.remove('hidden');

  const form = $('#modalBody form');
  if (form) form.addEventListener('submit', e => {
    e.preventDefault();
    onSubmit(new FormData(form));
  });

  setTimeout(() => $('#modalBody input, #modalBody textarea')?.focus(), 30);
}

function closeModal() {
  $('#modalShade').classList.add('hidden');
}

$('#modalClose').onclick = closeModal;
$('#modalShade').onclick = e => { if (e.target === $('#modalShade')) closeModal(); };
window.addEventListener('keydown', e => { if (e.key === 'Escape') closeModal(); });

function field(label, name, type = 'text', value = '', extra = '') {
  return `<label>${escape(label)}<input name="${name}" type="${type}" value="${escape(value)}" ${extra}></label>`;
}

function openTask(item = null, day = null) {
  modal(
    item ? 'Edit assignment' : 'New assignment',
    `<form class="stack">${field('Assignment title', 'name', 'text', item?.name || '', 'required maxlength="150"')}${field('Course / subject', 'course', 'text', item?.course || '', 'required maxlength="80"')}<div class="form-grid">${field('Due date', 'date', 'date', item?.date || day || today(), 'required')}<label>Priority<select name="priority">${['low', 'medium', 'high'].map(p => `<option value="${p}" ${item?.priority === p || (!item && p === 'medium') ? 'selected' : ''}>${p[0].toUpperCase() + p.slice(1)}</option>`).join('')}</select></label></div><label>Notes<textarea name="notes" maxlength="1000">${escape(item?.notes || '')}</textarea></label><div class="form-footer"><button type="button" class="btn outline" id="cancelEdit">Cancel</button><button class="btn primary">${item ? 'Save changes' : 'Add assignment'}</button></div></form>`,
    fd => {
      const obj = {
        id: item?.id || uid(),
        name: String(fd.get('name')).trim(),
        course: String(fd.get('course')).trim(),
        date: String(fd.get('date')),
        priority: String(fd.get('priority')),
        notes: String(fd.get('notes')).trim(),
        completed: item?.completed || false,
        created: item?.created || today()
      };
      if (!obj.name || !obj.course || !obj.date) return;
      update(() => {
        if (item) db.tasks = db.tasks.map(t => t.id === item.id ? obj : t);
        else db.tasks.push(obj);
      });
      closeModal();
      toast('Assignment saved');
    }
  );
  $('#cancelEdit').onclick = closeModal;
}

function openSession(item = null, day = null) {
  modal(
    item ? 'Edit study session' : 'Schedule study session',
    `<form class="stack">${field('Subject / activity', 'subject', 'text', item?.subject || '', 'required maxlength="150"')}<div class="form-grid">${field('Date', 'date', 'date', item?.date || day || today(), 'required')}${field('Start time', 'time', 'time', item?.time || '16:00', 'required')}</div>${field('Duration (minutes)', 'duration', 'number', item?.duration || 60, 'required min="5" max="600"')}<div class="form-footer"><button type="button" class="btn outline" id="cancelEdit">Cancel</button><button class="btn primary">Save session</button></div></form>`,
    fd => {
      const obj = {
        id: item?.id || uid(),
        subject: String(fd.get('subject')).trim(),
        date: String(fd.get('date')),
        time: String(fd.get('time')),
        duration: Number(fd.get('duration'))
      };
      if (!obj.subject || !obj.date || !obj.time || obj.duration < 5 || obj.duration > 600) return;
      update(() => {
        if (item) db.schedule = db.schedule.map(s => s.id === item.id ? obj : s);
        else db.schedule.push(obj);
      });
      closeModal();
      toast('Study session saved');
    }
  );
  $('#cancelEdit').onclick = closeModal;
}

function openCourse(item = null) {
  const grades = ['A+', 'A', 'A-', 'B+', 'B', 'B-', 'C+', 'C', 'C-', 'D+', 'D', 'F'];
  modal(
    item ? 'Edit course' : 'Add a course',
    `<form class="stack">${field('Course name', 'name', 'text', item?.name || '', 'required maxlength="140"')}<div class="form-grid">${field('Credit hours', 'credits', 'number', item?.credits ?? 3, 'required min="0.5" max="30" step="0.5"')}<label>Letter grade<select name="grade">${grades.map(g => `<option ${item?.grade === g ? 'selected' : ''}>${g}</option>`).join('')}</select></label></div><div class="form-footer"><button type="button" id="cancelEdit" class="btn outline">Cancel</button><button class="btn primary">Save course</button></div></form>`,
    fd => {
      const obj = {
        id: item?.id || uid(),
        name: String(fd.get('name')).trim(),
        credits: Number(fd.get('credits')),
        grade: String(fd.get('grade'))
      };
      if (!obj.name || obj.credits <= 0 || obj.credits > 30) return;
      update(() => {
        if (item) db.courses = db.courses.map(x => x.id === item.id ? obj : x);
        else db.courses.push(obj);
      });
      closeModal();
    }
  );
  $('#cancelEdit').onclick = closeModal;
}

function openNote(item = null) {
  modal(
    item ? 'Edit note' : 'New class note',
    `<form class="stack">${field('Title', 'title', 'text', item?.title || '', 'required maxlength="160"')}${field('Subject', 'subject', 'text', item?.subject || '', 'required maxlength="90"')}<label>Note content<textarea name="body" required maxlength="12000">${escape(item?.body || '')}</textarea></label><div class="form-footer"><button type="button" class="btn outline" id="cancelEdit">Cancel</button><button class="btn primary">Save note</button></div></form>`,
    fd => {
      const obj = {
        id: item?.id || uid(),
        title: String(fd.get('title')).trim(),
        subject: String(fd.get('subject')).trim(),
        body: String(fd.get('body')).trim(),
        created: item?.created || today()
      };
      if (!obj.title || !obj.body || !obj.subject) return;
      update(() => {
        if (item) db.notes = db.notes.map(n => n.id === item.id ? obj : n);
        else db.notes.push(obj);
      });
      closeModal();
    }
  );
  $('#cancelEdit').onclick = closeModal;
}

function openCard() {
  modal(
    'Add flashcard',
    `<form class="stack">${field('Subject', 'subject', 'text', '', 'required maxlength="80"')}<label>Question / front<textarea name="front" required maxlength="900"></textarea></label><label>Answer / back<textarea name="back" required maxlength="900"></textarea></label><div class="form-footer"><button type="button" class="btn outline" id="cancelEdit">Cancel</button><button class="btn primary">Add flashcard</button></div></form>`,
    fd => {
      const obj = {
        id: uid(),
        subject: String(fd.get('subject')).trim(),
        front: String(fd.get('front')).trim(),
        back: String(fd.get('back')).trim()
      };
      if (!obj.front || !obj.back || !obj.subject) return;
      update(() => db.cards.push(obj));
      closeModal();
    }
  );
  $('#cancelEdit').onclick = closeModal;
}

function deleteEntry(key, id) {
  if (!confirm('Delete this item?')) return;
  update(() => {
    db[key] = db[key].filter(x => String(x.id) !== String(id));
    if (key === 'cards') {
      cardIndex = 0;
      cardFlipped = false;
    }
  });
  toast('Item deleted');
}


/* ==========================================================================
   11. Page wiring (event handlers)
   ========================================================================== */
function wirePage() {
  const view = $('#view');

  // Delegated clicks for navigation shortcuts and item actions
  view.onclick = e => {
    const g = e.target.closest('[data-goto]');
    if (g) {
      switchPage(g.dataset.goto);
      return;
    }

    const target = e.target.closest('[data-action]');
    if (!target) return;

    const { action, id, day, kind } = target.dataset;
    const find = k => db[k].find(x => String(x.id) === String(id));

    if (action === 'toggle-task') return update(() => {
      const t = find('tasks');
      if (t) t.completed = !t.completed;
    });
    if (action === 'edit-task') return openTask(find('tasks'));
    if (action === 'delete-task') return deleteEntry('tasks', id);
    if (action === 'edit-session') return openSession(find('schedule'));
    if (action === 'delete-session') return deleteEntry('schedule', id);
    if (action === 'edit-course') return openCourse(find('courses'));
    if (action === 'delete-course') return deleteEntry('courses', id);
    if (action === 'edit-note') return openNote(find('notes'));
    if (action === 'delete-note') return deleteEntry('notes', id);
    if (action === 'delete-card') return deleteEntry('cards', id);
    if (action === 'delete-resource') return deleteEntry('resources', id);
    if (action === 'cal-date') {
      selectedDay = day;
      render();
      return;
    }
    if (action === 'timer-mode') return setTimerKind(kind);
  };

  // Per-page handlers
  if (page === 'dashboard') {
    $('#refreshWeather').onclick = loadWeather;
    loadWeather();
  }

  if (page === 'tasks') {
    $('#addTask').onclick = () => openTask();
    ['taskSearch', 'taskStatus', 'taskPriorityFilter'].forEach(id =>
      $('#' + id).addEventListener(id === 'taskSearch' ? 'input' : 'change', filterTasks)
    );
  }

  if (page === 'calendar') {
    $('#calPrev').onclick = () => moveMonth(-1);
    $('#calNext').onclick = () => moveMonth(1);
    $('#calToday').onclick = () => {
      currentMonth = new Date().getMonth();
      currentYear = new Date().getFullYear();
      selectedDay = today();
      render();
    };
    $('#calNewTask').onclick = () => openTask(null, selectedDay);
    $('#calNewSession').onclick = () => openSession(null, selectedDay);
  }

  if (page === 'schedule') $('#addSession').onclick = () => openSession();

  if (page === 'grades') {
    $('#addCourse').onclick = () => openCourse();
    ['whatCurrent', 'whatWeight', 'whatTarget'].forEach(id => $('#' + id).oninput = calcWhat);
    calcWhat();
  }

  if (page === 'focus') {
    $('#timerStart').onclick = () => {
      if (timer.running) stopTimer();
      else {
        timer.running = true;
        timer.last = Date.now();
        timer.handle = setInterval(timerTick, 250);
      }
      timerPaint();
    };
    $('#timerReset').onclick = () => setTimerKind(timer.kind);
    timerPaint();
  }

  if (page === 'notes') {
    $('#addNote').onclick = () => openNote();
    $('#addFlashcard').onclick = () => openCard();

    if (db.cards.length) {
      const flip = () => {
        cardFlipped = !cardFlipped;
        $('#flashText').textContent = cardFlipped
          ? db.cards[cardIndex % db.cards.length].back
          : db.cards[cardIndex % db.cards.length].front;
      };
      $('#flashcard').onclick = flip;
      $('#flashcard').onkeydown = e => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          flip();
        }
      };
      $('#flashPrev').onclick = () => {
        cardIndex = (cardIndex - 1 + db.cards.length) % db.cards.length;
        cardFlipped = false;
        render();
      };
      $('#flashNext').onclick = () => {
        cardIndex = (cardIndex + 1) % db.cards.length;
        cardFlipped = false;
        render();
      };
    }
  }

  if (page === 'resources') {
    $('#resourceSubmit').onclick = searchResources;
    $('#resourceSearch').onkeydown = e => { if (e.key === 'Enter') searchResources(); };
  }

  if (page === 'settings') wireSettings();
}

function moveMonth(n) {
  const d = new Date(currentYear, currentMonth + n, 1);
  currentYear = d.getFullYear();
  currentMonth = d.getMonth();
  render();
}


/* ==========================================================================
   12. External APIs (resources, weather)
   ========================================================================== */
async function apiJson(url) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 10000);
  try {
    const r = await fetch(url, { headers: { Accept: 'application/json' }, signal: controller.signal });
    if (!r.ok) throw Error(`HTTP ${r.status}${r.status === 403 ? ' — rate limit may be reached' : ''}`);
    return await r.json();
  } finally {
    clearTimeout(timeout);
  }
}

async function searchResources() {
  const type = $('#resourceType').value,
    q = $('#resourceSearch').value.trim();

  if (!q) {
    toast('Enter a search topic.');
    return;
  }

  const target = $('#resourceResults');
  target.innerHTML = '<p class="loading">Contacting the public API…</p>';

  try {
    let entries = [];

    if (type === 'books') {
      const url = new URL('https://openlibrary.org/search.json');
      url.searchParams.set('q', q);
      url.searchParams.set('limit', '12');
      url.searchParams.set('fields', 'key,title,author_name,first_publish_year,cover_i');
      const data = await apiJson(url);
      entries = (data.docs || [])
        .filter(x => x.key && x.title)
        .map(x => ({
          type: 'Book',
          title: x.title,
          url: 'https://openlibrary.org' + x.key,
          description: `${(x.author_name || []).slice(0, 2).join(', ') || 'Unknown author'} · ${x.first_publish_year || 'Year unknown'}`,
          cover: x.cover_i ? `https://covers.openlibrary.org/b/id/${x.cover_i}-S.jpg` : null
        }));
    } else {
      const url = new URL('https://api.github.com/search/repositories');
      url.searchParams.set('q', q + ' in:name,description');
      url.searchParams.set('sort', 'stars');
      url.searchParams.set('per_page', '12');
      const data = await apiJson(url);
      entries = (data.items || []).map(x => ({
        type: 'GitHub',
        title: x.full_name,
        url: x.html_url,
        description: `★ ${x.stargazers_count || 0} · ${(x.description || 'No description').slice(0, 130)}`
      }));
    }

    window.currentSearchEntries = entries;

    target.innerHTML = entries.length
      ? `<div class="resource-grid">${entries.map((r, i) => `<div class="resource-card">${r.cover ? `<img class="book-cover" src="${escape(r.cover)}" alt="Book cover" loading="lazy">` : '<span class="book-cover" style="display:grid;place-items:center">⌘</span>'}<div class="grow"><strong>${short(r.title)}</strong><p>${short(r.description)}</p><div class="row wrap"><a href="${escape(r.url)}" target="_blank" rel="noopener noreferrer">View resource ↗</a><button class="btn small-btn outline" data-save-index="${i}">☆ Save</button></div></div></div>`).join('')}</div>`
      : empty('No results found', 'Try a broader search term.');

    $$('[data-save-index]', target).forEach(btn => btn.onclick = () => {
      const r = window.currentSearchEntries[Number(btn.dataset.saveIndex)];
      if (!r || db.resources.some(x => x.url === r.url)) {
        toast('This resource is already saved.');
        return;
      }
      update(() => db.resources.push({ id: uid(), type: r.type, title: r.title, url: r.url, description: r.description }));
      toast('Saved to your resources.');
    });
  } catch (err) {
    target.innerHTML = `<div class="alert">Unable to load results: ${escape(err.message)}. Check internet access or API rate limits and try again.</div>`;
  }
}

async function loadWeather() {
  const el = $('#weatherContent');
  if (!el) return;

  try {
    const geo = await apiJson(`https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(db.settings.city || 'New York')}&count=1&language=en&format=json`);
    if (!geo.results?.length) throw Error('City not found');

    const city = geo.results[0];
    const data = await apiJson(`https://api.open-meteo.com/v1/forecast?latitude=${city.latitude}&longitude=${city.longitude}&current=temperature_2m,relative_humidity_2m,weather_code&temperature_unit=fahrenheit&timezone=auto`);
    if (!$('#weatherContent')) return;

    const c = data.current;
    $('#weatherContent').innerHTML = `<div class="row wrap spread"><div><strong style="font-size:2rem">${Math.round(c.temperature_2m)}°F</strong><p class="hint">${escape(city.name)}, ${escape(city.country || '')} · ${escape(weatherName(c.weather_code))}</p></div><div><span class="tag">Humidity ${c.relative_humidity_2m}%</span></div></div>`;
  } catch (err) {
    if ($('#weatherContent')) $('#weatherContent').innerHTML = `<p class="hint">Weather unavailable: ${escape(err.message)}. The planner still works offline.</p>`;
  }
}

function weatherName(code) {
  if (code === 0) return 'Clear sky';
  if (code <= 3) return 'Cloudy / partly cloudy';
  if (code <= 48) return 'Fog';
  if (code <= 67) return 'Rain / drizzle';
  if (code <= 77) return 'Snow';
  if (code <= 82) return 'Rain showers';
  if (code <= 86) return 'Snow showers';
  if (code <= 99) return 'Thunderstorms';
  return 'Current conditions';
}


/* ==========================================================================
   13. Settings, backup & export
   ========================================================================== */
function wireSettings() {
  const form = $('#settingsForm');

  form.onsubmit = e => {
    e.preventDefault();
    const f = Number($('#settingFocus').value),
      b = Number($('#settingBreak').value),
      g = Number($('#settingGoal').value),
      city = $('#settingCity').value.trim();

    if (!city || !Number.isInteger(f) || f < 1 || f > 180 || !Number.isInteger(b) || b < 1 || b > 60 || !Number.isFinite(g) || g < 1 || g > 1000) {
      toast('Please enter valid settings.');
      return;
    }

    update(() => { db.settings = { ...db.settings, focus: f, break: b, goal: g, city }; });
    if (!timer.running) setTimerKind(timer.kind);
    toast('Preferences saved');
  };

  $('#enableNotifications').onclick = async () => {
    if (!('Notification' in window)) {
      toast('Browser notifications are unsupported here.');
      return;
    }
    try {
      const perm = await Notification.requestPermission();
      if (perm === 'granted') {
        update(() => db.settings.notifications = true);
        toast('Reminders enabled while the site is open.');
      } else {
        toast('Notification permission not granted.');
      }
    } catch {
      toast('Notification permission unavailable.');
    }
  };

  $('#exportData').onclick = () => download(
    'studynest-backup.json',
    JSON.stringify({ version: 2, exportedAt: new Date().toISOString(), data: db }, null, 2),
    'application/json'
  );

  $('#exportCsv').onclick = () => {
    const rows = [
      ['Task', 'Course', 'Due Date', 'Priority', 'Status', 'Notes'],
      ...db.tasks.map(t => [t.name, t.course, t.date, t.priority, t.completed ? 'Completed' : 'Pending', t.notes])
    ];
    download(
      'studynest-assignments.csv',
      rows.map(row => row.map(v => '"' + String(v ?? '').replaceAll('"', '""') + '"').join(',')).join('\r\n'),
      'text/csv'
    );
  };

  $('#importData').onchange = async e => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (file.size > 3 * 1024 * 1024) {
      toast('Backup too large (3 MB maximum).');
      return;
    }
    try {
      const json = JSON.parse(await file.text());
      if (!json.data || !Array.isArray(json.data.tasks) || !Array.isArray(json.data.schedule)) throw Error('Invalid StudyNest backup');
      if (!confirm('Replace all current planner information with this backup?')) return;
      db = normalizeData(json.data);
      persist();
      render();
      toast('Backup imported');
    } catch (err) {
      toast('Import failed: ' + err.message);
    }
  };

  $('#clearData').onclick = () => {
    if (!confirm('Delete ALL tasks, courses, notes, sessions, resources and history? This cannot be undone.')) return;
    db = defaultData();
    persist();
    setTimerKind('focus');
    toast('Planner reset');
  };
}

function download(name, content, type) {
  const blob = new Blob([content], { type });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}


/* ==========================================================================
   14. Reminders
   ========================================================================== */
let reminderDate = '';

function checkReminders() {
  if (!db.settings.notifications || !('Notification' in window) || Notification.permission !== 'granted' || mode === 'guest' && $('#appShell').classList.contains('hidden')) return;

  const day = today();
  if (day === reminderDate) return;
  reminderDate = day;

  const d = new Date();
  d.setDate(d.getDate() + 1);
  const tomorrow = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const count = db.tasks.filter(t => !t.completed && t.date === tomorrow).length;

  if (count) new Notification('StudyNest reminder', { body: `${count} assignment${count === 1 ? ' is' : 's are'} due tomorrow.` });
}

setInterval(checkReminders, 60000);


/* ==========================================================================
   15. Init
   ========================================================================== */
// Make the guest option explicit. Never treat browser-only data as secure authentication.
showGate();
