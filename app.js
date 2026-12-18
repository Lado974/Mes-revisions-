/* ============================================================================
   ESPACE RÉVISIONS — Supabase + Google Drive (Onglets & Visionneuse) + Gemini
   ============================================================================ */

if (window.pdfjsLib) {
  pdfjsLib.GlobalWorkerOptions.workerSrc =
    'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js';
}

const STORAGE_KEYS = {
  CONFIG: 'revisions_config_v1',
  DATA: 'revisions_local_data_v1',
};

const STATUS_LABELS = {
  todo: 'À voir',
  in_progress: 'En cours',
  reviewed: 'Lu & fiché',
};

const CATEGORY_LABELS = {
  slides: 'Diapos / PPT',
  pdf_prof: 'PDF Prof',
  doc_prof: 'Cours distanciel',
  fiche_externe: 'Fiche PDF',
};

const state = {
  config: loadConfig(),
  supabase: null,
  user: null,
  subjects: [],
  chapters: [],
  resources: [],
  weakPoints: [],
  activeView: 'dashboard', // 'dashboard' | 'subject' | 'exercises' | 'weakpoints'
  activeSubjectId: null,
  activeSubjectTab: 'course', // 'course' | 'supports' | 'fiches'
  activeChapterId: null,
  activeResourceId: null,
  showExtractedText: false,
  syncingDrive: false,
  quiz: {
    subjectId: '',
    chapterIds: [],
    resourceIds: [],
    mode: 'qcm', // 'qcm' | 'chrono' | 'open' | 'plan' | 'gaps' | 'weakpoints'
    loading: false,
    items: [],
    answers: {},
    submitted: false,
    aiFeedback: null,
  },
};

/* --- Utilitaires --- */
function uid() {
  return crypto.randomUUID ? crypto.randomUUID() : 'id-' + Date.now() + '-' + Math.random().toString(16).slice(2);
}

function escapeHtml(str = '') {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function toast(msg) {
  const box = document.getElementById('toast-container');
  const el = document.createElement('div');
  el.className = 'toast';
  el.textContent = msg;
  box.appendChild(el);
  setTimeout(() => el.remove(), 3800);
}

function loadConfig() {
  try {
    return (
      JSON.parse(localStorage.getItem(STORAGE_KEYS.CONFIG)) || {
        supabaseUrl: '',
        supabaseKey: '',
        geminiKey: '',
        driveSyncUrl: '',
        driveSyncSecret: '',
      }
    );
  } catch {
    return { supabaseUrl: '', supabaseKey: '', geminiKey: '', driveSyncUrl: '', driveSyncSecret: '' };
  }
}

function saveConfig() {
  localStorage.setItem(STORAGE_KEYS.CONFIG, JSON.stringify(state.config));
}

function saveLocalData() {
  localStorage.setItem(
    STORAGE_KEYS.DATA,
    JSON.stringify({
      subjects: state.subjects,
      chapters: state.chapters,
      resources: state.resources,
      weakPoints: state.weakPoints,
    })
  );
}

function loadLocalData() {
  try {
    const raw = JSON.parse(localStorage.getItem(STORAGE_KEYS.DATA));
    if (raw && Array.isArray(raw.subjects)) {
      state.subjects = raw.subjects;
      state.chapters = raw.chapters || [];
      state.resources = raw.resources || [];
      state.weakPoints = raw.weakPoints || [];
      return;
    }
  } catch {
    /* ignore */
  }
  const subId = uid();
  state.subjects = [{ id: subId, name: 'Histoire Ancienne', color: 'green', exam_date: '' }];
  state.chapters = [
    {
      id: uid(),
      subject_id: subId,
      title: 'Chapitre 1 — La démocratie athénienne (Ve s. av. J.-C.)',
      content:
        "Clisthène réforme Athènes en 508-507 av. J.-C. en créant 10 tribus (isonomie).\nInstitutions : Ecclésia (assemblée), Boulè (500 membres), Héliée (tribunal populaire), 10 stratèges élus.\nPériclès instaure le misthos et la loi de 451 av. J.-C. sur la double ascendance athénienne.",
      kind: 'course',
      status: 'in_progress',
      best_score: 0,
    },
  ];
  state.resources = [];
  state.weakPoints = [];
  saveLocalData();
}

/* --- Progression réelle (uniquement basée sur les chapitres 'course') --- */
function getCourseChapters(subjectId = null) {
  return state.chapters.filter(
    (c) => (c.kind || 'course') === 'course' && (!subjectId || c.subject_id === subjectId)
  );
}

function getChapterProgress(ch) {
  const readingMap = { todo: 0, in_progress: 25, reviewed: 50 };
  const reading = readingMap[ch.status] ?? 0;
  const practice = Math.round(((ch.best_score || 0) / 100) * 50);
  return Math.min(100, reading + practice);
}

function getSubjectProgress(subjectId) {
  const list = getCourseChapters(subjectId);
  if (!list.length) return 0;
  return Math.round(list.reduce((sum, c) => sum + getChapterProgress(c), 0) / list.length);
}

function getGlobalProgress() {
  const list = getCourseChapters();
  if (!list.length) return 0;
  return Math.round(list.reduce((sum, c) => sum + getChapterProgress(c), 0) / list.length);
}

function daysUntil(dateStr) {
  if (!dateStr) return null;
  const target = new Date(dateStr + 'T00:00:00');
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  return Math.ceil((target - today) / (1000 * 60 * 60 * 24));
}

/* --- Initialisation Supabase --- */
async function initSupabase() {
  const { supabaseUrl, supabaseKey } = state.config;
  if (!supabaseUrl || !supabaseKey || !window.supabase) {
    state.supabase = null;
    state.user = null;
    loadLocalData();
    updateSyncIndicator();
    renderAll();
    return;
  }

  try {
    state.supabase = window.supabase.createClient(supabaseUrl, supabaseKey);
    const { data } = await state.supabase.auth.getSession();
    state.user = data?.session?.user || null;

    if (state.user) {
      await fetchCloudData();
    } else {
      loadLocalData();
    }
  } catch (err) {
    console.error(err);
    toast('Impossible de contacter Supabase — passage en mode local.');
    state.supabase = null;
    loadLocalData();
  }
  updateSyncIndicator();
  renderAll();
}

async function fetchCloudData() {
  if (!state.supabase || !state.user) return;
  const [subRes, chRes, resRes, wpRes] = await Promise.all([
    state.supabase.from('subjects').select('*').order('created_at', { ascending: true }),
    state.supabase
      .from('chapters')
      .select('*')
      .order('sort_order', { ascending: true })
      .order('updated_at', { ascending: true }),
    state.supabase.from('resources').select('*').order('title', { ascending: true }),
    state.supabase.from('weak_points').select('*').order('created_at', { ascending: false }),
  ]);

  if (subRes.error || chRes.error || wpRes.error) {
    toast('Erreur chargement Supabase : ' + (subRes.error || chRes.error || wpRes.error).message);
    return;
  }
  state.subjects = subRes.data || [];
  state.chapters = chRes.data || [];
  state.resources = resRes.error ? [] : resRes.data || [];
  state.weakPoints = wpRes.data || [];
}

function isCloudReady() {
  return Boolean(state.supabase && state.user);
}

function updateSyncIndicator() {
  const dot = document.getElementById('sync-dot');
  const label = document.getElementById('sync-label');
  const authBlock = document.getElementById('auth-block');
  const loggedOut = document.getElementById('auth-logged-out');
  const loggedIn = document.getElementById('auth-logged-in');
  const emailEl = document.getElementById('auth-user-email');
  const driveBtn = document.getElementById('btn-drive-sync');

  authBlock.classList.toggle('hidden', !state.supabase);
  driveBtn.classList.toggle('hidden', !state.config.driveSyncUrl);

  if (isCloudReady()) {
    dot.className = 'sync-dot cloud';
    label.textContent = 'Supabase connecté';
    loggedOut.classList.add('hidden');
    loggedIn.classList.remove('hidden');
    emailEl.textContent = `Connecté : ${state.user.email}`;
  } else {
    dot.className = 'sync-dot local';
    label.textContent = state.supabase ? 'Supabase prêt (se connecter)' : 'Mode local • Configurer';
    loggedOut.classList.remove('hidden');
    loggedIn.classList.add('hidden');
  }
}

/* --- Déclenchement synchro Drive depuis le site --- */
async function triggerDriveSync() {
  if (!state.config.driveSyncUrl || state.syncingDrive) return;
  const btn = document.getElementById('btn-drive-sync');
  state.syncingDrive = true;
  btn.disabled = true;
  btn.textContent = '⏳ Synchro Drive + Tri IA...';

  try {
    const res = await fetch(state.config.driveSyncUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify({ secret: state.config.driveSyncSecret || '' }),
    });
    const data = await res.json();
    if (!data.ok) throw new Error(data.error || 'Échec de la synchronisation.');
    await fetchCloudData();
    renderAll();
    toast(
      `Drive synchronisé : ${data.sortedFromInbox || 0} trié(s) par IA, ${data.chapters || 0} onglet(s), ${data.resources || 0} support(s).`
    );
  } catch (err) {
    toast('Erreur synchro Drive : ' + err.message);
  } finally {
    state.syncingDrive = false;
    btn.disabled = false;
    btn.textContent = '🔄 Synchroniser Drive';
  }
}

/* --- CRUD Données --- */
async function createSubject(name, color, examDate) {
  if (isCloudReady()) {
    const { data, error } = await state.supabase
      .from('subjects')
      .insert({ user_id: state.user.id, name, color, exam_date: examDate || null })
      .select()
      .single();
    if (error) return toast('Erreur Supabase : ' + error.message);
    state.subjects.push(data);
    openSubject(data.id);
  } else {
    const item = { id: uid(), name, color, exam_date: examDate || '' };
    state.subjects.push(item);
    saveLocalData();
    openSubject(item.id);
  }
  toast(`Matière « ${name} » ajoutée.`);
}

async function deleteSubject(subjectId) {
  if (!confirm('Supprimer cette matière et ses données locales/Supabase (tes fichiers Drive ne seront pas touchés) ?')) return;
  if (isCloudReady()) {
    const { error } = await state.supabase.from('subjects').delete().eq('id', subjectId);
    if (error) return toast('Erreur suppression : ' + error.message);
  }
  state.subjects = state.subjects.filter((s) => s.id !== subjectId);
  state.chapters = state.chapters.filter((c) => c.subject_id !== subjectId);
  state.resources = state.resources.filter((r) => r.subject_id !== subjectId);
  state.weakPoints = state.weakPoints.filter((w) => w.subject_id !== subjectId);
  if (!isCloudReady()) saveLocalData();
  state.activeView = 'dashboard';
  state.activeSubjectId = null;
  renderAll();
}

async function createChapter(subjectId, kind = 'course') {
  const title = kind === 'fiche' ? 'Nouvelle fiche' : 'Nouveau chapitre';
  if (isCloudReady()) {
    const { data, error } = await state.supabase
      .from('chapters')
      .insert({ user_id: state.user.id, subject_id: subjectId, title, content: '', kind, status: 'todo', best_score: 0 })
      .select()
      .single();
    if (error) return toast('Erreur : ' + error.message);
    state.chapters.push(data);
    state.activeChapterId = data.id;
  } else {
    const ch = { id: uid(), subject_id: subjectId, title, content: '', kind, status: 'todo', best_score: 0 };
    state.chapters.push(ch);
    saveLocalData();
    state.activeChapterId = ch.id;
  }
  renderAll();
}

async function updateChapter(chapterId, patch) {
  const ch = state.chapters.find((c) => c.id === chapterId);
  if (!ch) return;
  Object.assign(ch, patch);
  if (isCloudReady()) {
    const { error } = await state.supabase
      .from('chapters')
      .update({ ...patch, updated_at: new Date().toISOString() })
      .eq('id', chapterId);
    if (error) toast('Erreur sauvegarde : ' + error.message);
  } else {
    saveLocalData();
  }
}

async function deleteChapter(chapterId) {
  if (!confirm('Supprimer cet élément ?')) return;
  if (isCloudReady()) {
    const { error } = await state.supabase.from('chapters').delete().eq('id', chapterId);
    if (error) return toast('Erreur : ' + error.message);
  }
  state.chapters = state.chapters.filter((c) => c.id !== chapterId);
  if (!isCloudReady()) saveLocalData();
  state.activeChapterId = null;
  renderAll();
}

async function addWeakPoint({ subjectId, chapterId, question, expectedAnswer, note = '' }) {
  if (state.weakPoints.some((w) => !w.mastered && w.question === question)) return;
  if (isCloudReady()) {
    const { data, error } = await state.supabase
      .from('weak_points')
      .insert({
        user_id: state.user.id,
        subject_id: subjectId || null,
        chapter_id: chapterId || null,
        question,
        expected_answer: expectedAnswer,
        note,
        mastered: false,
      })
      .select()
      .single();
    if (!error && data) state.weakPoints.unshift(data);
  } else {
    state.weakPoints.unshift({
      id: uid(),
      subject_id: subjectId || null,
      chapter_id: chapterId || null,
      question,
      expected_answer: expectedAnswer,
      note,
      mastered: false,
    });
    saveLocalData();
  }
  renderSidebar();
}

async function toggleWeakPointMastered(wpId) {
  const wp = state.weakPoints.find((w) => w.id === wpId);
  if (!wp) return;
  wp.mastered = !wp.mastered;
  if (isCloudReady()) {
    await state.supabase.from('weak_points').update({ mastered: wp.mastered }).eq('id', wpId);
  } else {
    saveLocalData();
  }
  renderAll();
}

/* --- Import manuel PDF / TXT / MD --- */
async function extractTextFromFile(file) {
  if (file.name.toLowerCase().endsWith('.pdf')) {
    if (!window.pdfjsLib) throw new Error('Librairie PDF indisponible.');
    const buffer = await file.arrayBuffer();
    const pdf = await pdfjsLib.getDocument({ data: buffer }).promise;
    const pages = [];
    for (let i = 1; i <= pdf.numPages; i++) {
      const page = await pdf.getPage(i);
      const content = await page.getTextContent();
      pages.push(content.items.map((it) => it.str).join(' '));
    }
    return pages.join('\n\n');
  }
  return await file.text();
}

/* --- API Gemini --- */
async function callGeminiJSON(prompt) {
  const apiKey = state.config.geminiKey?.trim();
  if (!apiKey) {
    openModal('modal-settings');
    throw new Error('Ajoute ta clé API Gemini dans les Paramètres.');
  }

  const url = `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${encodeURIComponent(apiKey)}`;
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      contents: [{ parts: [{ text: prompt }] }],
      generationConfig: { temperature: 0.35, responseMimeType: 'application/json' },
    }),
  });

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`Erreur Gemini (${res.status}) : ${errText.slice(0, 120)}`);
  }

  const data = await res.json();
  const rawText = data?.candidates?.[0]?.content?.parts?.[0]?.text;
  if (!rawText) throw new Error('Réponse vide de Gemini.');
  return JSON.parse(rawText);
}

async function generateExercises() {
  const { subjectId, chapterIds, resourceIds, mode } = state.quiz;
  const selectedChapters = state.chapters.filter((c) => chapterIds.includes(c.id));
  const selectedResources = state.resources.filter((r) => resourceIds.includes(r.id) && r.extracted_text);
  const pendingWeakPoints = state.weakPoints.filter((w) => !w.mastered && (!subjectId || w.subject_id === subjectId));

  if (mode === 'weakpoints' && !pendingWeakPoints.length) {
    return toast('Aucun point faible à réviser pour cette matière !');
  }
  if (mode === 'gaps' && (!selectedChapters.length || !selectedResources.length)) {
    return toast('Sélectionne au moins 1 chapitre de ton cours ET 1 support prof pour comparer.');
  }
  if (mode !== 'weakpoints' && !selectedChapters.length && !selectedResources.length) {
    return toast('Sélectionne au moins un chapitre ou un support prof.');
  }

  const myCourseText = selectedChapters.map((c) => `### [MON COURS] ${c.title}\n${c.content || ''}`).join('\n\n');
  const profText = selectedResources
    .map((r) => `### [SUPPORT PROF] ${r.title}\n${r.extracted_text || ''}`)
    .join('\n\n');
  const combinedContext = (myCourseText + '\n\n' + profText).trim().slice(0, 30000);

  if (mode !== 'weakpoints' && combinedContext.replace(/\s+/g, '').length < 40) {
    return toast('Les sources sélectionnées ne contiennent pas assez de texte.');
  }

  state.quiz.loading = true;
  state.quiz.items = [];
  state.quiz.answers = {};
  state.quiz.submitted = false;
  state.quiz.aiFeedback = null;
  renderMain();

  let prompt = '';
  if (mode === 'gaps') {
    prompt = `Tu es un tuteur universitaire. Compare le cours écrit de l'étudiant aux supports fournis par le professeur.
Identifie précisément les dates, notions, auteurs, événements ou définitions présents dans les SUPPORTS PROFS mais absents ou incomplets dans MON COURS.
Réponds en JSON strict :
{
  "summary": "Bilan concis en 2 phrases de la couverture du cours.",
  "items": [
    {
      "topic": "Titre court de l'élément oublié",
      "importance": "Essentiel",
      "missingDetail": "Contenu précis à ajouter dans les notes, tiré du support prof.",
      "source": "Nom du support prof"
    }
  ]
}

MON COURS :
${myCourseText.slice(0, 15000)}

SUPPORTS PROFS :
${profText.slice(0, 15000)}`;
  } else if (mode === 'qcm' || mode === 'chrono') {
    const focus =
      mode === 'chrono'
        ? 'Focus strict sur les DATES, REPÈRES CHRONOLOGIQUES, PERSONNAGES CLÉS et ÉVÉNEMENTS.'
        : 'Questions de compréhension et de maîtrise précise des notions du cours.';
    prompt = `Tu es un tuteur universitaire exigeant. Base-toi EXCLUSIVEMENT sur les sources ci-dessous.
${focus}
Génère exactement 5 questions QCM en français au format JSON strict :
{
  "items": [
    {
      "question": "Question claire ?",
      "options": ["Choix A", "Choix B", "Choix C", "Choix D"],
      "correctIndex": 0,
      "explanation": "Explication concise citant la source."
    }
  ]
}

SOURCES :
${combinedContext}`;
  } else if (mode === 'open') {
    prompt = `Tu es un tuteur universitaire. Base-toi EXCLUSIVEMENT sur les sources ci-dessous.
Génère 3 questions de cours en réponse libre au format JSON strict :
{
  "items": [
    {
      "question": "Question ouverte précise ?",
      "expectedPoints": ["Élément clé 1", "Élément clé 2", "Élément clé 3"]
    }
  ]
}

SOURCES :
${combinedContext}`;
  } else if (mode === 'plan') {
    prompt = `Tu es un professeur universitaire. Propose UN sujet de dissertation ou de synthèse fidèle aux sources ci-dessous.
Réponds en JSON strict :
{
  "items": [
    {
      "question": "Intitulé du sujet de plan / problématique",
      "hint": "Piste méthodologique courte (1 phrase)",
      "expectedPoints": ["Axes et notions incontournables"]
    }
  ]
}

SOURCES :
${combinedContext}`;
  } else if (mode === 'weakpoints') {
    const wpText = pendingWeakPoints
      .slice(0, 8)
      .map((w, i) => `${i + 1}. Question : ${w.question} | Réponse attendue : ${w.expected_answer}`)
      .join('\n');
    prompt = `Crée jusqu'à 5 QCM reformulés en français pour vérifier la maîtrise de ces points faibles. JSON strict :
{
  "items": [
    {
      "question": "Question reformulée ?",
      "options": ["Choix A", "Choix B", "Choix C", "Choix D"],
      "correctIndex": 0,
      "explanation": "Rappel clair."
    }
  ]
}

POINTS FAIBLES :
${wpText}`;
  }

  try {
    const result = await callGeminiJSON(prompt);
    state.quiz.items = Array.isArray(result.items) ? result.items : [];
    if (mode === 'gaps') {
      state.quiz.aiFeedback = { summary: result.summary || '' };
      state.quiz.submitted = true;
    }
    if (!state.quiz.items.length) toast("L'IA n'a renvoyé aucun élément. Réessaie.");
  } catch (err) {
    toast(err.message);
  } finally {
    state.quiz.loading = false;
    renderMain();
  }
}

async function submitExercises() {
  const { mode, items, answers, subjectId, chapterIds } = state.quiz;
  if (!items.length || mode === 'gaps') return;

  if (mode === 'qcm' || mode === 'chrono' || mode === 'weakpoints') {
    let correct = 0;
    for (let i = 0; i < items.length; i++) {
      const it = items[i];
      if (answers[i] === it.correctIndex) {
        correct++;
      } else {
        await addWeakPoint({
          subjectId,
          chapterId: chapterIds[0] || null,
          question: it.question,
          expectedAnswer: it.options[it.correctIndex],
          note: it.explanation || '',
        });
      }
    }
    const percent = Math.round((correct / items.length) * 100);
    state.quiz.submitted = true;
    state.quiz.aiFeedback = { scorePercent: percent, correct, total: items.length };

    for (const chId of chapterIds) {
      const ch = state.chapters.find((c) => c.id === chId);
      if (ch && percent > (ch.best_score || 0)) {
        await updateChapter(chId, { best_score: percent });
      }
    }
    renderAll();
    return;
  }

  const selectedChapters = state.chapters.filter((c) => chapterIds.includes(c.id));
  const selectedResources = state.resources.filter((r) => state.quiz.resourceIds.includes(r.id) && r.extracted_text);
  const courseContext = [
    ...selectedChapters.map((c) => `${c.title}\n${c.content}`),
    ...selectedResources.map((r) => `${r.title}\n${r.extracted_text}`),
  ]
    .join('\n\n')
    .slice(0, 24000);

  const studentSubmission = items
    .map(
      (it, i) =>
        `Question ${i + 1} : ${it.question}\nPoints attendus : ${(it.expectedPoints || []).join(', ')}\nRéponse : ${answers[i] || '(vide)'}`
    )
    .join('\n\n');

  state.quiz.loading = true;
  renderMain();

  try {
    const prompt = `Corrige la copie ci-dessous en te basant uniquement sur les sources fournies. Réponds en JSON strict :
{
  "scorePercent": 75,
  "globalComment": "Synthèse constructive sur 2 phrases.",
  "details": [
    {
      "questionIndex": 0,
      "scoreOver10": 7,
      "acquired": ["Bien maîtrisé"],
      "missing": ["À compléter"],
      "modelAnswer": "Proposition synthétique de corrigé."
    }
  ]
}

SOURCES :
${courseContext}

COPIE :
${studentSubmission}`;

    const feedback = await callGeminiJSON(prompt);
    state.quiz.submitted = true;
    state.quiz.aiFeedback = feedback;

    const scorePercent = Math.max(0, Math.min(100, Number(feedback.scorePercent) || 0));
    for (const chId of chapterIds) {
      const ch = state.chapters.find((c) => c.id === chId);
      if (ch && scorePercent > (ch.best_score || 0)) {
        await updateChapter(chId, { best_score: scorePercent });
      }
    }

    for (const det of feedback.details || []) {
      if ((det.scoreOver10 ?? 10) < 6 && items[det.questionIndex]) {
        await addWeakPoint({
          subjectId,
          chapterId: chapterIds[0] || null,
          question: items[det.questionIndex].question,
          expectedAnswer: det.modelAnswer || (det.missing || []).join(' ; '),
          note: (det.missing || []).join(' • '),
        });
      }
    }
  } catch (err) {
    toast(err.message);
  } finally {
    state.quiz.loading = false;
    renderAll();
  }
}

/* --- Navigation & Rendu --- */
function openSubject(subjectId, tab = 'course') {
  state.activeView = 'subject';
  state.activeSubjectId = subjectId;
  state.activeSubjectTab = tab;
  state.showExtractedText = false;
  const list = state.chapters.filter((c) => c.subject_id === subjectId && (c.kind || 'course') === 'course');
  state.activeChapterId = list[0]?.id || null;
  const resList = state.resources.filter((r) => r.subject_id === subjectId && r.category !== 'fiche_externe');
  state.activeResourceId = resList[0]?.id || null;
  closeMobileSidebar();
  renderAll();
}

function openExercisesFor(subjectId, { chapterId = null, resourceId = null, mode = null } = {}) {
  state.activeView = 'exercises';
  state.quiz.subjectId = subjectId || state.subjects[0]?.id || '';
  const chs = getCourseChapters(state.quiz.subjectId);
  const ress = state.resources.filter((r) => r.subject_id === state.quiz.subjectId && r.extracted_text);
  state.quiz.chapterIds = chapterId ? [chapterId] : resourceId ? [] : chs.map((c) => c.id);
  state.quiz.resourceIds = resourceId ? [resourceId] : mode === 'gaps' ? ress.map((r) => r.id) : [];
  if (mode) state.quiz.mode = mode;
  state.quiz.items = [];
  state.quiz.submitted = false;
  closeMobileSidebar();
  renderAll();
}

function renderAll() {
  renderSidebar();
  renderMain();
}

function renderSidebar() {
  document.querySelectorAll('.nav-item').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.view === state.activeView);
  });

  const pendingWp = state.weakPoints.filter((w) => !w.mastered).length;
  const badge = document.getElementById('weakpoints-badge');
  badge.textContent = pendingWp;
  badge.classList.toggle('hidden', pendingWp === 0);

  const listEl = document.getElementById('sidebar-subjects');
  if (!state.subjects.length) {
    listEl.innerHTML = `<p class="muted" style="padding:6px 10px;font-size:0.82rem;">Aucune matière</p>`;
    return;
  }

  listEl.innerHTML = state.subjects
    .map((s) => {
      const pct = getSubjectProgress(s.id);
      const isActive = state.activeView === 'subject' && state.activeSubjectId === s.id;
      return `
        <button class="subject-nav-item ${isActive ? 'active' : ''}" data-open-subject="${s.id}">
          <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">
            <span class="subject-dot ${s.color || 'green'}"></span>${escapeHtml(s.name)}
          </span>
          <span class="muted" style="font-size:0.76rem;">${pct}%</span>
        </button>`;
    })
    .join('');

  listEl.querySelectorAll('[data-open-subject]').forEach((btn) => {
    btn.addEventListener('click', () => openSubject(btn.dataset.openSubject));
  });
}

function renderMain() {
  const root = document.getElementById('main-view');
  if (state.activeView === 'dashboard') return renderDashboard(root);
  if (state.activeView === 'subject') return renderSubjectView(root);
  if (state.activeView === 'exercises') return renderExercisesView(root);
  if (state.activeView === 'weakpoints') return renderWeakPointsView(root);
}

/* --- VUE 1 : Tableau de bord --- */
function renderDashboard(root) {
  const globalPct = getGlobalProgress();
  const courseChapters = getCourseChapters();
  const masteredCount = courseChapters.filter((c) => getChapterProgress(c) >= 85).length;
  const pendingWp = state.weakPoints.filter((w) => !w.mastered).length;

  root.innerHTML = `
    <div class="stack-lg">
      <div class="page-header">
        <div>
          <h1 class="page-title">Tableau de bord</h1>
          <p class="muted" style="margin-top:6px;">Progression calculée sur tes chapitres de cours (50 % lecture + 50 % exercices) • ${state.resources.length} support(s) profs synchronisé(s).</p>
        </div>
        <div class="row-gap">
          <button class="btn btn-outline" id="dash-add-subject">+ Matière</button>
          <button class="btn btn-green" id="dash-start-quiz">✍️ Lancer une session</button>
        </div>
      </div>

      <section class="paper-card stack-md">
        <div class="row-between">
          <span class="hand-tag">Progression globale</span>
          <strong style="font-size:1.35rem;color:var(--green-main);">${globalPct} %</strong>
        </div>
        <div class="progress-track">
          <div class="progress-fill mixed" style="width:${globalPct}%;"></div>
        </div>
        <div class="grid-3">
          <div class="white-card">
            <div class="muted">Chapitres de cours</div>
            <strong style="font-size:1.35rem;">${courseChapters.length}</strong>
          </div>
          <div class="white-card">
            <div class="muted">Chapitres maîtrisés (≥85%)</div>
            <strong style="font-size:1.35rem;color:var(--green-main);">${masteredCount}</strong>
          </div>
          <div class="white-card">
            <div class="muted">Points faibles à revoir</div>
            <strong style="font-size:1.35rem;color:var(--blue-main);">${pendingWp}</strong>
          </div>
        </div>
      </section>

      <section class="stack-md">
        <h2>Mes matières</h2>
        ${
          !state.subjects.length
            ? `<div class="paper-card">Ajoute une matière ou synchronise ton dossier Google Drive pour démarrer.</div>`
            : `<div class="grid-2">
                ${state.subjects
                  .map((s) => {
                    const pct = getSubjectProgress(s.id);
                    const chCount = getCourseChapters(s.id).length;
                    const resCount = state.resources.filter((r) => r.subject_id === s.id).length;
                    const days = daysUntil(s.exam_date);
                    const examBadge =
                      days !== null
                        ? `<span class="status-badge status-in_progress">${days >= 0 ? `J-${days}` : 'Passé'}</span>`
                        : '';
                    return `
                      <div class="paper-card stack-sm">
                        <div class="row-between">
                          <strong style="font-size:1.05rem;color:${s.color === 'blue' ? 'var(--blue-main)' : 'var(--green-main)'};">
                            ${escapeHtml(s.name)}
                          </strong>
                          ${examBadge}
                        </div>
                        <div class="row-between muted">
                          <span>${chCount} chapitre${chCount > 1 ? 's' : ''} • ${resCount} support${resCount > 1 ? 's' : ''}</span>
                          <strong>${pct} %</strong>
                        </div>
                        <div class="progress-track">
                          <div class="progress-fill ${s.color || 'green'}" style="width:${pct}%;"></div>
                        </div>
                        <div class="row-gap" style="margin-top:6px;">
                          <button class="btn btn-outline btn-sm" data-dash-open="${s.id}">Ouvrir</button>
                          <button class="btn ${s.color === 'blue' ? 'btn-blue' : 'btn-green'} btn-sm" data-dash-quiz="${s.id}">S'entraîner</button>
                        </div>
                      </div>`;
                  })
                  .join('')}
              </div>`
        }
      </section>
    </div>
  `;

  document.getElementById('dash-add-subject').onclick = () => openModal('modal-subject');
  document.getElementById('dash-start-quiz').onclick = () => openExercisesFor(state.subjects[0]?.id);
  root.querySelectorAll('[data-dash-open]').forEach((b) => (b.onclick = () => openSubject(b.dataset.dashOpen)));
  root.querySelectorAll('[data-dash-quiz]').forEach((b) => (b.onclick = () => openExercisesFor(b.dataset.dashQuiz)));
}

/* --- VUE 2 : Matière (3 onglets : Mon Cours / Supports Profs / Fiches) --- */
function renderSubjectView(root) {
  const subject = state.subjects.find((s) => s.id === state.activeSubjectId);
  if (!subject) {
    state.activeView = 'dashboard';
    return renderDashboard(root);
  }

  const courseChapters = state.chapters.filter((c) => c.subject_id === subject.id && (c.kind || 'course') === 'course');
  const ficheChapters = state.chapters.filter((c) => c.subject_id === subject.id && c.kind === 'fiche');
  const supports = state.resources.filter((r) => r.subject_id === subject.id && r.category !== 'fiche_externe');
  const externalFiches = state.resources.filter((r) => r.subject_id === subject.id && r.category === 'fiche_externe');
  const subPct = getSubjectProgress(subject.id);

  root.innerHTML = `
    <div class="stack-md">
      <div class="page-header">
        <div>
          <h1 class="page-title ${subject.color === 'blue' ? 'blue' : ''}">Cours : ${escapeHtml(subject.name)}</h1>
          <div class="row-gap" style="margin-top:10px;">
            <div class="progress-track" style="width:220px;">
              <div class="progress-fill ${subject.color || 'green'}" style="width:${subPct}%;"></div>
            </div>
            <strong class="muted">${subPct} % maîtrisé</strong>
          </div>
        </div>
        <div class="row-gap">
          <button class="btn ${subject.color === 'blue' ? 'btn-blue' : 'btn-green'}" id="btn-quiz-subject">✍️ Exercices</button>
          ${
            supports.some((r) => r.extracted_text) && courseChapters.length
              ? `<button class="btn btn-outline" id="btn-gaps-subject">🔍 Repérer mes oublis</button>`
              : ''
          }
          <button class="btn btn-outline btn-sm" id="btn-del-subject">Supprimer</button>
        </div>
      </div>

      <div class="subject-tabs">
        <button class="tab-btn ${state.activeSubjectTab === 'course' ? 'active' : ''}" data-subtab="course">
          📘 Mon Cours <span class="tab-count">${courseChapters.length}</span>
        </button>
        <button class="tab-btn ${state.activeSubjectTab === 'supports' ? 'active' : ''}" data-subtab="supports">
          🎞️ Supports Profs <span class="tab-count">${supports.length}</span>
        </button>
        <button class="tab-btn ${state.activeSubjectTab === 'fiches' ? 'active' : ''}" data-subtab="fiches">
          📌 Fiches & Annexes <span class="tab-count">${ficheChapters.length + externalFiches.length}</span>
        </button>
      </div>

      <div id="subject-tab-body"></div>
    </div>
  `;

  document.getElementById('btn-quiz-subject').onclick = () => openExercisesFor(subject.id);
  document.getElementById('btn-gaps-subject')?.addEventListener('click', () =>
    openExercisesFor(subject.id, { mode: 'gaps' })
  );
  document.getElementById('btn-del-subject').onclick = () => deleteSubject(subject.id);

  root.querySelectorAll('[data-subtab]').forEach((btn) => {
    btn.onclick = () => {
      state.activeSubjectTab = btn.dataset.subtab;
      state.showExtractedText = false;
      renderMain();
    };
  });

  const bodyEl = document.getElementById('subject-tab-body');
  if (state.activeSubjectTab === 'course') {
    renderChaptersPane(bodyEl, subject, courseChapters, 'course');
  } else if (state.activeSubjectTab === 'supports') {
    renderSupportsPane(bodyEl, subject, supports);
  } else {
    renderFichesPane(bodyEl, subject, ficheChapters, externalFiches);
  }
}

function renderChaptersPane(container, subject, chapters, kind) {
  const activeCh = chapters.find((c) => c.id === state.activeChapterId) || chapters[0] || null;
  if (activeCh) state.activeChapterId = activeCh.id;

  container.innerHTML = `
    <div class="chapter-layout">
      <div class="stack-sm">
        <button class="btn btn-outline" id="btn-new-chapter">+ ${kind === 'fiche' ? 'Nouvelle fiche' : 'Nouveau chapitre'}</button>
        ${chapters
          .map((c) => {
            const pct = getChapterProgress(c);
            return `
              <button class="chapter-item ${activeCh?.id === c.id ? 'active' : ''}" data-select-ch="${c.id}">
                <strong style="font-size:0.9rem;">${escapeHtml(c.title)}</strong>
                <div class="row-between">
                  ${
                    kind === 'course'
                      ? `<span class="status-badge status-${c.status}">${STATUS_LABELS[c.status]}</span>
                         <span class="muted" style="font-size:0.78rem;">${pct}%</span>`
                      : `<span class="muted" style="font-size:0.76rem;">${c.drive_url ? 'Synchronisé Drive' : 'Local'}</span>`
                  }
                </div>
              </button>`;
          })
          .join('')}
      </div>

      <div class="paper-card stack-md">
        ${
          !activeCh
            ? `<p class="muted">Aucun contenu ici. Synchronise ton Google Doc à onglets ou crée un chapitre manuellement.</p>`
            : `
              <div class="row-between">
                <input type="text" id="ch-title-input" value="${escapeHtml(activeCh.title)}" style="font-weight:700;font-size:1.05rem;border:none;background:transparent;padding:0;flex:1;" />
                <div class="row-gap">
                  ${
                    activeCh.drive_url
                      ? `<a class="btn btn-outline btn-sm" href="${escapeHtml(activeCh.drive_url)}" target="_blank" rel="noopener">Ouvrir l'onglet Docs ↗</a>`
                      : ''
                  }
                  <button class="icon-btn" id="btn-del-chapter" title="Supprimer">🗑️</button>
                </div>
              </div>

              <div class="row-between" style="border-top:1px solid var(--border-soft);border-bottom:1px solid var(--border-soft);padding:10px 0;">
                <div class="row-gap">
                  ${
                    kind === 'course'
                      ? `<select id="ch-status-select" style="width:auto;padding:5px 10px;font-size:0.84rem;">
                          <option value="todo" ${activeCh.status === 'todo' ? 'selected' : ''}>À voir</option>
                          <option value="in_progress" ${activeCh.status === 'in_progress' ? 'selected' : ''}>En cours</option>
                          <option value="reviewed" ${activeCh.status === 'reviewed' ? 'selected' : ''}>Lu & fiché</option>
                        </select>
                        <span class="muted">Meilleur score : <strong>${activeCh.best_score || 0}%</strong></span>`
                      : `<span class="muted">Fiche de révision (ne modifie pas la jauge de cours)</span>`
                  }
                </div>
                <div class="row-gap">
                  <label class="btn btn-outline btn-sm" style="cursor:pointer;">
                    📄 Importer fichier
                    <input type="file" id="ch-file-import" accept=".pdf,.txt,.md" class="hidden" />
                  </label>
                  <button class="btn btn-blue btn-sm" id="btn-quiz-chapter">Quiz sur cet onglet</button>
                </div>
              </div>

              <textarea id="ch-content-input" class="course-editor" placeholder="Colle ton cours ici ou synchronise ton Google Doc...">${escapeHtml(activeCh.content || '')}</textarea>

              <div class="row-between muted" style="font-size:0.8rem;">
                <span id="save-indicator">${activeCh.drive_url ? 'Synchronisé depuis Google Docs (édite idéalement dans Docs)' : 'Enregistré automatiquement'}</span>
                <span>${(activeCh.content || '').length} caractères</span>
              </div>
            `
        }
      </div>
    </div>
  `;

  document.getElementById('btn-new-chapter').onclick = () => createChapter(subject.id, kind);
  container.querySelectorAll('[data-select-ch]').forEach((b) => {
    b.onclick = () => {
      state.activeChapterId = b.dataset.selectCh;
      renderMain();
    };
  });

  if (activeCh) {
    let saveTimer = null;
    const scheduleSave = () => {
      const ind = document.getElementById('save-indicator');
      if (ind) ind.textContent = 'Enregistrement...';
      clearTimeout(saveTimer);
      saveTimer = setTimeout(async () => {
        await updateChapter(activeCh.id, {
          title: document.getElementById('ch-title-input').value.trim() || 'Sans titre',
          content: document.getElementById('ch-content-input').value,
        });
        if (ind) ind.textContent = 'Enregistré ✓';
        renderSidebar();
      }, 500);
    };

    document.getElementById('ch-title-input').addEventListener('input', scheduleSave);
    document.getElementById('ch-content-input').addEventListener('input', scheduleSave);
    document.getElementById('ch-status-select')?.addEventListener('change', async (e) => {
      await updateChapter(activeCh.id, { status: e.target.value });
      renderAll();
    });
    document.getElementById('btn-del-chapter').onclick = () => deleteChapter(activeCh.id);
    document.getElementById('btn-quiz-chapter').onclick = () => openExercisesFor(subject.id, { chapterId: activeCh.id });

    document.getElementById('ch-file-import').addEventListener('change', async (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      try {
        toast(`Lecture de ${file.name}...`);
        const extracted = await extractTextFromFile(file);
        const area = document.getElementById('ch-content-input');
        area.value = area.value ? area.value + '\n\n' + extracted : extracted;
        await updateChapter(activeCh.id, { content: area.value });
        toast('Fichier importé.');
        renderMain();
      } catch (err) {
        toast('Erreur import : ' + err.message);
      }
    });
  }
}

function renderSupportsPane(container, subject, supports) {
  const activeRes = supports.find((r) => r.id === state.activeResourceId) || supports[0] || null;
  if (activeRes) state.activeResourceId = activeRes.id;

  if (!supports.length) {
    container.innerHTML = `
      <div class="paper-card stack-sm">
        <strong>Aucun support prof synchronisé dans cette matière</strong>
        <p class="muted">Dépose les PowerPoints, Google Slides ou PDF de tes profs dans le dossier Drive de cette matière (ou dans <code>00_A_TRIER</code>), puis lance une synchro.</p>
      </div>`;
    return;
  }

  container.innerHTML = `
    <div class="chapter-layout">
      <div class="stack-sm">
        ${supports
          .map(
            (r) => `
          <button class="chapter-item ${activeRes?.id === r.id ? 'active' : ''}" data-select-res="${r.id}">
            <strong style="font-size:0.88rem;word-break:break-word;">${escapeHtml(r.title)}</strong>
            <div class="row-between">
              <span class="status-badge cat-${r.category}">${CATEGORY_LABELS[r.category] || 'Support'}</span>
              <span class="muted" style="font-size:0.74rem;">${r.extracted_text ? 'IA prête' : 'Aperçu'}</span>
            </div>
          </button>`
          )
          .join('')}
      </div>

      <div class="paper-card stack-md">
        <div class="row-between">
          <strong>${escapeHtml(activeRes.title)}</strong>
          <div class="row-gap">
            ${
              activeRes.extracted_text
                ? `<button class="btn btn-outline btn-sm" id="btn-toggle-extracted">${
                    state.showExtractedText ? '🎞️ Visionneuse' : '📝 Texte extrait'
                  }</button>
                   <button class="btn btn-blue btn-sm" id="btn-quiz-res">✍️ Quiz sur ce support</button>`
                : ''
            }
            <a class="btn btn-outline btn-sm" href="${escapeHtml(activeRes.drive_url)}" target="_blank" rel="noopener">Ouvrir dans Drive ↗</a>
          </div>
        </div>

        ${
          state.showExtractedText && activeRes.extracted_text
            ? `<div class="extracted-box">${escapeHtml(activeRes.extracted_text)}</div>`
            : `<iframe class="drive-viewer" src="${escapeHtml(activeRes.preview_url)}" allow="autoplay" title="Visionneuse Drive"></iframe>
               <p class="muted" style="font-size:0.78rem;">Astuce : si l'aperçu demande une connexion, assure-toi d'être connecté à ton compte Google dans ce navigateur (ou clique sur « Ouvrir dans Drive ↗ »).</p>`
        }
      </div>
    </div>
  `;

  container.querySelectorAll('[data-select-res]').forEach((b) => {
    b.onclick = () => {
      state.activeResourceId = b.dataset.selectRes;
      state.showExtractedText = false;
      renderMain();
    };
  });

  document.getElementById('btn-toggle-extracted')?.addEventListener('click', () => {
    state.showExtractedText = !state.showExtractedText;
    renderMain();
  });

  document.getElementById('btn-quiz-res')?.addEventListener('click', () => {
    openExercisesFor(subject.id, { resourceId: activeRes.id });
  });
}

function renderFichesPane(container, subject, ficheChapters, externalFiches) {
  container.innerHTML = `<div class="stack-lg"><div id="fiches-docs-pane"></div><div id="fiches-ext-pane"></div></div>`;
  renderChaptersPane(document.getElementById('fiches-docs-pane'), subject, ficheChapters, 'fiche');

  if (externalFiches.length) {
    document.getElementById('fiches-ext-pane').innerHTML = `
      <div class="stack-sm">
        <h3>Fiches PDF / Drive externes</h3>
        <div class="grid-2">
          ${externalFiches
            .map(
              (f) => `
            <div class="paper-card row-between">
              <strong>${escapeHtml(f.title)}</strong>
              <a class="btn btn-outline btn-sm" href="${escapeHtml(f.drive_url)}" target="_blank" rel="noopener">Ouvrir ↗</a>
            </div>`
            )
            .join('')}
        </div>
      </div>`;
  }
}

/* --- VUE 3 : Exercices IA (+ Repérer mes oublis) --- */
function renderExercisesView(root) {
  if (!state.quiz.subjectId && state.subjects[0]) {
    state.quiz.subjectId = state.subjects[0].id;
    state.quiz.chapterIds = getCourseChapters(state.quiz.subjectId).map((c) => c.id);
  }
  const chList = state.chapters.filter((c) => c.subject_id === state.quiz.subjectId);
  const resList = state.resources.filter((r) => r.subject_id === state.quiz.subjectId && r.extracted_text);

  root.innerHTML = `
    <div class="stack-lg">
      <div class="page-header">
        <div>
          <h1 class="page-title blue">Exercices sur mesure</h1>
          <p class="muted" style="margin-top:6px;">Croise tes chapitres et les supports de tes profs pour générer des quiz ou détecter ce que tu n'as pas recopié.</p>
        </div>
      </div>

      <section class="paper-card stack-md">
        <div class="grid-2">
          <label class="field">
            <span>1. Matière</span>
            <select id="quiz-subject-select">
              ${state.subjects
                .map((s) => `<option value="${s.id}" ${s.id === state.quiz.subjectId ? 'selected' : ''}>${escapeHtml(s.name)}</option>`)
                .join('')}
            </select>
          </label>
          <label class="field">
            <span>2. Format d'exercice</span>
            <select id="quiz-mode-select">
              <option value="qcm" ${state.quiz.mode === 'qcm' ? 'selected' : ''}>QCM (notions du cours)</option>
              <option value="chrono" ${state.quiz.mode === 'chrono' ? 'selected' : ''}>Dates, personnages & chronologie</option>
              <option value="open" ${state.quiz.mode === 'open' ? 'selected' : ''}>Questions de cours (réponse libre corrigée)</option>
              <option value="plan" ${state.quiz.mode === 'plan' ? 'selected' : ''}>Entraînement Plan & Problématique</option>
              <option value="gaps" ${state.quiz.mode === 'gaps' ? 'selected' : ''}>🔍 Repérer mes oublis (Mon cours vs Supports profs)</option>
              <option value="weakpoints" ${state.quiz.mode === 'weakpoints' ? 'selected' : ''}>Révision de mes points faibles</option>
            </select>
          </label>
        </div>

        ${
          state.quiz.mode !== 'weakpoints'
            ? `<div class="stack-sm">
                <span style="font-size:0.85rem;font-weight:600;">3. Chapitres / Fiches (Mon Cours)</span>
                <div class="row-gap">
                  ${
                    !chList.length
                      ? `<span class="muted">Aucun chapitre.</span>`
                      : chList
                          .map((c) => {
                            const checked = state.quiz.chapterIds.includes(c.id);
                            return `
                              <label class="white-card" style="padding:6px 11px;cursor:pointer;display:inline-flex;align-items:center;gap:7px;font-size:0.84rem;">
                                <input type="checkbox" data-quiz-ch="${c.id}" ${checked ? 'checked' : ''} />
                                ${escapeHtml(c.title)}
                              </label>`;
                          })
                          .join('')
                  }
                </div>
              </div>

              ${
                resList.length
                  ? `<div class="stack-sm">
                      <span style="font-size:0.85rem;font-weight:600;">4. Supports Profs inclus (Diapos / PDF)</span>
                      <div class="row-gap">
                        ${resList
                          .map((r) => {
                            const checked = state.quiz.resourceIds.includes(r.id);
                            return `
                              <label class="white-card" style="padding:6px 11px;cursor:pointer;display:inline-flex;align-items:center;gap:7px;font-size:0.84rem;">
                                <input type="checkbox" data-quiz-res="${r.id}" ${checked ? 'checked' : ''} />
                                ${escapeHtml(r.title)}
                              </label>`;
                          })
                          .join('')}
                      </div>
                    </div>`
                  : ''
              }`
            : `<div class="callout callout-blue">Questions générées à partir de tes erreurs mémorisées dans <strong>Points faibles</strong>.</div>`
        }

        <div>
          <button class="btn btn-green" id="btn-generate-quiz" ${state.quiz.loading ? 'disabled' : ''}>
            ${state.quiz.loading ? 'Analyse en cours...' : state.quiz.mode === 'gaps' ? '🔍 Comparer avec les supports profs' : '✨ Générer la session'}
          </button>
        </div>
      </section>

      ${renderQuizBody()}
    </div>
  `;

  document.getElementById('quiz-subject-select')?.addEventListener('change', (e) => {
    state.quiz.subjectId = e.target.value;
    state.quiz.chapterIds = getCourseChapters(state.quiz.subjectId).map((c) => c.id);
    state.quiz.resourceIds = [];
    state.quiz.items = [];
    state.quiz.submitted = false;
    renderMain();
  });

  document.getElementById('quiz-mode-select')?.addEventListener('change', (e) => {
    state.quiz.mode = e.target.value;
    if (state.quiz.mode === 'gaps' && !state.quiz.resourceIds.length) {
      state.quiz.resourceIds = resList.map((r) => r.id);
    }
    state.quiz.items = [];
    state.quiz.submitted = false;
    renderMain();
  });

  root.querySelectorAll('[data-quiz-ch]').forEach((cb) => {
    cb.addEventListener('change', () => {
      const id = cb.dataset.quizCh;
      if (cb.checked && !state.quiz.chapterIds.includes(id)) state.quiz.chapterIds.push(id);
      if (!cb.checked) state.quiz.chapterIds = state.quiz.chapterIds.filter((x) => x !== id);
    });
  });

  root.querySelectorAll('[data-quiz-res]').forEach((cb) => {
    cb.addEventListener('change', () => {
      const id = cb.dataset.quizRes;
      if (cb.checked && !state.quiz.resourceIds.includes(id)) state.quiz.resourceIds.push(id);
      if (!cb.checked) state.quiz.resourceIds = state.quiz.resourceIds.filter((x) => x !== id);
    });
  });

  document.getElementById('btn-generate-quiz')?.addEventListener('click', generateExercises);

  root.querySelectorAll('[data-qcm-pick]').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (state.quiz.submitted) return;
      const [qi, oi] = btn.dataset.qcmPick.split(':').map(Number);
      state.quiz.answers[qi] = oi;
      renderMain();
    });
  });

  root.querySelectorAll('[data-open-ans]').forEach((ta) => {
    ta.addEventListener('input', () => {
      state.quiz.answers[Number(ta.dataset.openAns)] = ta.value;
    });
  });

  root.querySelectorAll('[data-add-gap-wp]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const item = state.quiz.items[Number(btn.dataset.addGapWp)];
      if (!item) return;
      await addWeakPoint({
        subjectId: state.quiz.subjectId,
        chapterId: state.quiz.chapterIds[0] || null,
        question: `[Oubli cours] ${item.topic}`,
        expectedAnswer: item.missingDetail,
        note: item.source ? `Source : ${item.source}` : '',
      });
      btn.disabled = true;
      btn.textContent = '✓ Ajouté aux points faibles';
    });
  });

  document.getElementById('btn-submit-quiz')?.addEventListener('click', submitExercises);
}

function renderQuizBody() {
  const { loading, items, mode, answers, submitted, aiFeedback } = state.quiz;
  if (loading) return `<div class="paper-card">Analyse de tes documents en cours...</div>`;
  if (!items.length) return '';

  if (mode === 'gaps') {
    return `
      <section class="stack-md">
        ${
          aiFeedback?.summary
            ? `<div class="paper-card callout-blue"><strong>Bilan comparatif :</strong> ${escapeHtml(aiFeedback.summary)}</div>`
            : ''
        }
        ${items
          .map(
            (it, idx) => `
          <div class="paper-card stack-sm">
            <div class="row-between">
              <strong>${escapeHtml(it.topic)}</strong>
              <span class="status-badge ${it.importance === 'Essentiel' ? 'status-in_progress' : 'status-todo'}">${escapeHtml(it.importance || 'À noter')}</span>
            </div>
            <p>${escapeHtml(it.missingDetail)}</p>
            <div class="row-between">
              <span class="muted">${it.source ? 'Source : ' + escapeHtml(it.source) : ''}</span>
              <button class="btn btn-outline btn-sm" data-add-gap-wp="${idx}">+ Ajouter aux points faibles</button>
            </div>
          </div>`
          )
          .join('')}
      </section>`;
  }

  const isChoice = mode === 'qcm' || mode === 'chrono' || mode === 'weakpoints';

  return `
    <section class="stack-md">
      ${
        submitted && aiFeedback
          ? `<div class="paper-card callout-green">
              <div class="row-between">
                <strong>Résultat : ${aiFeedback.scorePercent} %</strong>
                <span class="hand-tag">Progression mise à jour</span>
              </div>
              ${aiFeedback.globalComment ? `<p style="margin-top:8px;">${escapeHtml(aiFeedback.globalComment)}</p>` : ''}
            </div>`
          : ''
      }

      ${items
        .map((it, idx) => {
          if (isChoice) {
            return `
              <div class="paper-card stack-sm">
                <strong>${idx + 1}. ${escapeHtml(it.question)}</strong>
                <div class="stack-sm">
                  ${(it.options || [])
                    .map((opt, oi) => {
                      let cls = 'quiz-option';
                      if (!submitted && answers[idx] === oi) cls += ' selected';
                      if (submitted && oi === it.correctIndex) cls += ' correct';
                      if (submitted && answers[idx] === oi && oi !== it.correctIndex) cls += ' wrong';
                      return `<button class="${cls}" data-qcm-pick="${idx}:${oi}" ${submitted ? 'disabled' : ''}>${escapeHtml(opt)}</button>`;
                    })
                    .join('')}
                </div>
                ${submitted && it.explanation ? `<div class="callout callout-blue">${escapeHtml(it.explanation)}</div>` : ''}
              </div>`;
          }

          const det = submitted ? (aiFeedback?.details || []).find((d) => d.questionIndex === idx) : null;
          return `
            <div class="paper-card stack-sm">
              <strong>${idx + 1}. ${escapeHtml(it.question)}</strong>
              ${it.hint ? `<p class="muted">Piste : ${escapeHtml(it.hint)}</p>` : ''}
              <textarea rows="${mode === 'plan' ? 7 : 4}" data-open-ans="${idx}" placeholder="${
                mode === 'plan' ? 'Propose ta problématique puis ton plan détaillé (I, II, III)...' : 'Rédige ta réponse...'
              }" ${submitted ? 'disabled' : ''}>${escapeHtml(answers[idx] || '')}</textarea>
              ${
                det
                  ? `<div class="stack-sm" style="margin-top:6px;">
                      <div class="callout callout-green">
                        <strong>Note : ${det.scoreOver10}/10</strong> — Acquis : ${escapeHtml((det.acquired || []).join(' • ') || '—')}
                      </div>
                      ${det.missing?.length ? `<div class="callout callout-blue"><strong>À compléter :</strong> ${escapeHtml(det.missing.join(' • '))}</div>` : ''}
                      ${det.modelAnswer ? `<div class="white-card"><strong>Corrigé synthétique :</strong><br/>${escapeHtml(det.modelAnswer)}</div>` : ''}
                    </div>`
                  : ''
              }
            </div>`;
        })
        .join('')}

      ${!submitted ? `<div><button class="btn btn-blue" id="btn-submit-quiz">Valider & corriger</button></div>` : ''}
    </section>
  `;
}

/* --- VUE 4 : Points faibles --- */
function renderWeakPointsView(root) {
  const pending = state.weakPoints.filter((w) => !w.mastered);
  const done = state.weakPoints.filter((w) => w.mastered);

  root.innerHTML = `
    <div class="stack-lg">
      <div class="page-header">
        <div>
          <h1 class="page-title">Points faibles à consolider</h1>
          <p class="muted" style="margin-top:6px;">Tes erreurs aux exercices et les oublis détectés dans tes cours sont centralisés ici.</p>
        </div>
        ${pending.length ? `<button class="btn btn-blue" id="btn-drill-wp">🎯 Lancer un quiz sur ces erreurs</button>` : ''}
      </div>

      ${
        !pending.length
          ? `<div class="paper-card">Aucun point faible en attente.</div>`
          : `<div class="stack-sm">
              ${pending
                .map((w) => {
                  const sub = state.subjects.find((s) => s.id === w.subject_id);
                  return `
                    <div class="paper-card stack-sm">
                      <div class="row-between">
                        <span class="status-badge status-in_progress">${escapeHtml(sub?.name || 'Général')}</span>
                        <button class="btn btn-green btn-sm" data-toggle-wp="${w.id}">✓ Marquer comme maîtrisé</button>
                      </div>
                      <strong>${escapeHtml(w.question)}</strong>
                      <div class="callout callout-green"><strong>Réponse attendue :</strong> ${escapeHtml(w.expected_answer)}</div>
                      ${w.note ? `<p class="muted">${escapeHtml(w.note)}</p>` : ''}
                    </div>`;
                })
                .join('')}
            </div>`
      }

      ${
        done.length
          ? `<details class="white-card">
              <summary style="cursor:pointer;font-weight:600;">Notions déjà corrigées (${done.length})</summary>
              <div class="stack-sm" style="margin-top:12px;">
                ${done
                  .map(
                    (w) => `
                  <div class="row-between" style="border-top:1px solid var(--border-soft);padding-top:8px;">
                    <span class="muted">${escapeHtml(w.question)}</span>
                    <button class="btn btn-outline btn-sm" data-toggle-wp="${w.id}">Remettre à revoir</button>
                  </div>`
                  )
                  .join('')}
              </div>
            </details>`
          : ''
      }
    </div>
  `;

  document.getElementById('btn-drill-wp')?.addEventListener('click', () => {
    state.quiz.mode = 'weakpoints';
    state.quiz.subjectId = '';
    state.quiz.items = [];
    state.quiz.submitted = false;
    state.activeView = 'exercises';
    renderAll();
    generateExercises();
  });

  root.querySelectorAll('[data-toggle-wp]').forEach((b) => {
    b.onclick = () => toggleWeakPointMastered(b.dataset.toggleWp);
  });
}

/* --- Modales & Événements globaux --- */
function openModal(id) {
  if (id === 'modal-settings') {
    document.getElementById('cfg-gemini-key').value = state.config.geminiKey || '';
    document.getElementById('cfg-supabase-url').value = state.config.supabaseUrl || '';
    document.getElementById('cfg-supabase-key').value = state.config.supabaseKey || '';
    document.getElementById('cfg-drive-sync-url').value = state.config.driveSyncUrl || '';
    document.getElementById('cfg-drive-sync-secret').value = state.config.driveSyncSecret || '';
    updateSyncIndicator();
  }
  document.getElementById(id).classList.remove('hidden');
}

function closeModal(id) {
  document.getElementById(id).classList.add('hidden');
}

function closeMobileSidebar() {
  document.getElementById('sidebar').classList.remove('open');
}

document.addEventListener('DOMContentLoaded', () => {
  document.querySelectorAll('.nav-item').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.activeView = btn.dataset.view;
      closeMobileSidebar();
      renderAll();
    });
  });

  document.getElementById('btn-open-subject-modal').onclick = () => openModal('modal-subject');
  document.getElementById('btn-open-settings').onclick = () => openModal('modal-settings');
  document.getElementById('btn-drive-sync').onclick = triggerDriveSync;
  document.getElementById('mobile-open-sidebar').onclick = () => document.getElementById('sidebar').classList.add('open');
  document.getElementById('mobile-close-sidebar').onclick = closeMobileSidebar;

  document.querySelectorAll('[data-close-modal]').forEach((btn) => {
    btn.addEventListener('click', () => closeModal(btn.dataset.closeModal));
  });

  document.getElementById('form-subject').addEventListener('submit', async (e) => {
    e.preventDefault();
    const name = document.getElementById('input-subject-name').value.trim();
    const color = document.getElementById('input-subject-color').value;
    const exam = document.getElementById('input-subject-exam').value;
    if (!name) return;
    await createSubject(name, color, exam);
    e.target.reset();
    closeModal('modal-subject');
  });

  document.getElementById('form-settings').addEventListener('submit', async (e) => {
    e.preventDefault();
    state.config = {
      geminiKey: document.getElementById('cfg-gemini-key').value.trim(),
      supabaseUrl: document.getElementById('cfg-supabase-url').value.trim(),
      supabaseKey: document.getElementById('cfg-supabase-key').value.trim(),
      driveSyncUrl: document.getElementById('cfg-drive-sync-url').value.trim(),
      driveSyncSecret: document.getElementById('cfg-drive-sync-secret').value.trim(),
    };
    saveConfig();
    toast('Configuration enregistrée.');
    await initSupabase();
  });

  document.getElementById('btn-auth-signup').onclick = async () => {
    if (!state.supabase) return;
    const email = document.getElementById('auth-email').value.trim();
    const password = document.getElementById('auth-password').value;
    const { error } = await state.supabase.auth.signUp({ email, password });
    if (error) return toast('Erreur inscription : ' + error.message);
    toast('Compte créé ! Connecte-toi maintenant.');
  };

  document.getElementById('btn-auth-login').onclick = async () => {
    if (!state.supabase) return;
    const email = document.getElementById('auth-email').value.trim();
    const password = document.getElementById('auth-password').value;
    const { data, error } = await state.supabase.auth.signInWithPassword({ email, password });
    if (error) return toast('Erreur connexion : ' + error.message);
    state.user = data.user;
    await fetchCloudData();
    updateSyncIndicator();
    renderAll();
    closeModal('modal-settings');
    toast('Connecté à Supabase !');
  };

  document.getElementById('btn-auth-logout').onclick = async () => {
    if (!state.supabase) return;
    await state.supabase.auth.signOut();
    state.user = null;
    loadLocalData();
    updateSyncIndicator();
    renderAll();
    toast('Déconnecté.');
  };

  document.getElementById('btn-export-json').onclick = () => {
    const blob = new Blob(
      [JSON.stringify({ subjects: state.subjects, chapters: state.chapters, resources: state.resources, weakPoints: state.weakPoints }, null, 2)],
      { type: 'application/json' }
    );
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `sauvegarde-revisions-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
  };

  initSupabase();
});