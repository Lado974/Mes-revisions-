/* ============================================================================
   ESPACE RÉVISIONS — Logique complète (Supabase + LocalStorage + Gemini API)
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

const state = {
  config: loadConfig(),
  supabase: null,
  user: null,
  subjects: [],
  chapters: [],
  weakPoints: [],
  activeView: 'dashboard', // 'dashboard' | 'subject' | 'exercises' | 'weakpoints'
  activeSubjectId: null,
  activeChapterId: null,
  // État de la session d'exercices en cours
  quiz: {
    subjectId: '',
    chapterIds: [],
    mode: 'qcm', // 'qcm' | 'chrono' | 'open' | 'plan' | 'weakpoints'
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
  setTimeout(() => el.remove(), 3400);
}

function loadConfig() {
  try {
    return JSON.parse(localStorage.getItem(STORAGE_KEYS.CONFIG)) || {
      supabaseUrl: '',
      supabaseKey: '',
      geminiKey: '',
    };
  } catch {
    return { supabaseUrl: '', supabaseKey: '', geminiKey: '' };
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
      state.weakPoints = raw.weakPoints || [];
      return;
    }
  } catch {
    /* ignore */
  }
  // Données d'exemple initiales pour tester immédiatement
  const subId = uid();
  state.subjects = [
    { id: subId, name: 'Histoire Ancienne', color: 'green', exam_date: '' },
  ];
  state.chapters = [
    {
      id: uid(),
      subject_id: subId,
      title: 'Chapitre 1 — La démocratie athénienne (Ve s. av. J.-C.)',
      content:
        "Clisthène réforme Athènes en 508-507 av. J.-C. en créant 10 tribus mêlant citoyens de la ville, de la côte et de l'intérieur (isonomie).\n\nInstitutions principales :\n- L'Ecclésia (assemblée des citoyens) vote les lois, la guerre et la paix sur la Pnyx.\n- La Boulè (500 membres tirés au sort) prépare les décrets.\n- L'Héliée (tribunal populaire de 6000 juges).\n- Les 10 stratèges sont élus chaque année (Périclès est réélu de 443 à 429 av. J.-C.).\n\nPériclès instaure le misthos (indemnité journalière) pour permettre aux plus modestes de participer à la vie civique, et en 451 av. J.-C. la loi restreignant la citoyenneté aux enfants nés de père et de mère athéniens.",
      status: 'in_progress',
      best_score: 0,
    },
  ];
  state.weakPoints = [];
  saveLocalData();
}

/* --- Calcul de la progression réelle ---
   50 % pour la lecture/fichage + 50 % pour la validation en exercice.
   Un chapitre n'atteint 100 % que lorsqu'il est lu ET validé à 100 % en pratique. */
function getChapterProgress(ch) {
  const readingMap = { todo: 0, in_progress: 25, reviewed: 50 };
  const reading = readingMap[ch.status] ?? 0;
  const practice = Math.round(((ch.best_score || 0) / 100) * 50);
  return Math.min(100, reading + practice);
}

function getSubjectProgress(subjectId) {
  const list = state.chapters.filter((c) => c.subject_id === subjectId);
  if (!list.length) return 0;
  const total = list.reduce((sum, c) => sum + getChapterProgress(c), 0);
  return Math.round(total / list.length);
}

function getGlobalProgress() {
  if (!state.chapters.length) return 0;
  const total = state.chapters.reduce((sum, c) => sum + getChapterProgress(c), 0);
  return Math.round(total / state.chapters.length);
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
  const [subRes, chRes, wpRes] = await Promise.all([
    state.supabase.from('subjects').select('*').order('created_at', { ascending: true }),
    state.supabase.from('chapters').select('*').order('updated_at', { ascending: true }),
    state.supabase.from('weak_points').select('*').order('created_at', { ascending: false }),
  ]);

  if (subRes.error || chRes.error || wpRes.error) {
    toast('Erreur de chargement Supabase. Vérifie ton script SQL.');
    return;
  }
  state.subjects = subRes.data || [];
  state.chapters = chRes.data || [];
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

  if (state.supabase) {
    authBlock.classList.remove('hidden');
  } else {
    authBlock.classList.add('hidden');
  }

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

/* --- CRUD Données (Cloud Supabase ou LocalStorage transparent) --- */
async function createSubject(name, color, examDate) {
  if (isCloudReady()) {
    const { data, error } = await state.supabase
      .from('subjects')
      .insert({
        user_id: state.user.id,
        name,
        color,
        exam_date: examDate || null,
      })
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
  if (!confirm('Supprimer cette matière et tous ses chapitres ?')) return;
  if (isCloudReady()) {
    const { error } = await state.supabase.from('subjects').delete().eq('id', subjectId);
    if (error) return toast('Erreur suppression : ' + error.message);
  }
  state.subjects = state.subjects.filter((s) => s.id !== subjectId);
  state.chapters = state.chapters.filter((c) => c.subject_id !== subjectId);
  state.weakPoints = state.weakPoints.filter((w) => w.subject_id !== subjectId);
  if (!isCloudReady()) saveLocalData();
  state.activeView = 'dashboard';
  state.activeSubjectId = null;
  state.activeChapterId = null;
  renderAll();
}

async function createChapter(subjectId, title = 'Nouveau chapitre') {
  if (isCloudReady()) {
    const { data, error } = await state.supabase
      .from('chapters')
      .insert({
        user_id: state.user.id,
        subject_id: subjectId,
        title,
        content: '',
        status: 'todo',
        best_score: 0,
      })
      .select()
      .single();
    if (error) return toast('Erreur : ' + error.message);
    state.chapters.push(data);
    state.activeChapterId = data.id;
  } else {
    const ch = {
      id: uid(),
      subject_id: subjectId,
      title,
      content: '',
      status: 'todo',
      best_score: 0,
    };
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
  if (!confirm('Supprimer ce chapitre ?')) return;
  if (isCloudReady()) {
    const { error } = await state.supabase.from('chapters').delete().eq('id', chapterId);
    if (error) return toast('Erreur : ' + error.message);
  }
  state.chapters = state.chapters.filter((c) => c.id !== chapterId);
  if (!isCloudReady()) saveLocalData();
  const remaining = state.chapters.filter((c) => c.subject_id === state.activeSubjectId);
  state.activeChapterId = remaining[0]?.id || null;
  renderAll();
}

async function addWeakPoint({ subjectId, chapterId, question, expectedAnswer, note = '' }) {
  const exists = state.weakPoints.some((w) => !w.mastered && w.question === question);
  if (exists) return;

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

/* --- Extraction de fichiers (.txt, .md, .pdf) --- */
async function extractTextFromFile(file) {
  const name = file.name.toLowerCase();
  if (name.endsWith('.pdf')) {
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

/* --- Appel API Gemini (génération & correction d'exercices) --- */
async function callGeminiJSON(prompt) {
  const apiKey = state.config.geminiKey?.trim();
  if (!apiKey) {
    openModal('modal-settings');
    throw new Error('Ajoute ta clé API Gemini dans les Paramètres pour générer des exercices.');
  }

  const url = `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${encodeURIComponent(apiKey)}`;
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      contents: [{ parts: [{ text: prompt }] }],
      generationConfig: {
        temperature: 0.4,
        responseMimeType: 'application/json',
      },
    }),
  });

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`Erreur Gemini (${res.status}) : vérifie ta clé API. ${errText.slice(0, 120)}`);
  }

  const data = await res.json();
  const rawText = data?.candidates?.[0]?.content?.parts?.[0]?.text;
  if (!rawText) throw new Error('Réponse vide de Gemini.');
  return JSON.parse(rawText);
}

async function generateExercises() {
  const { subjectId, chapterIds, mode } = state.quiz;
  const selectedChapters = state.chapters.filter((c) => chapterIds.includes(c.id));
  const pendingWeakPoints = state.weakPoints.filter(
    (w) => !w.mastered && (!subjectId || w.subject_id === subjectId)
  );

  if (mode === 'weakpoints' && !pendingWeakPoints.length) {
    return toast('Aucun point faible à réviser pour cette matière !');
  }
  if (mode !== 'weakpoints' && !selectedChapters.length) {
    return toast('Sélectionne au moins un chapitre avec du contenu.');
  }

  const courseContext = selectedChapters
    .map((c) => `### ${c.title}\n${c.content || '(chapitre vide)'}`)
    .join('\n\n')
    .slice(0, 28000);

  if (mode !== 'weakpoints' && courseContext.replace(/\s+/g, '').length < 40) {
    return toast('Ajoute d’abord le texte de ton cours dans ce chapitre.');
  }

  state.quiz.loading = true;
  state.quiz.items = [];
  state.quiz.answers = {};
  state.quiz.submitted = false;
  state.quiz.aiFeedback = null;
  renderMain();

  let prompt = '';
  if (mode === 'qcm' || mode === 'chrono') {
    const focus =
      mode === 'chrono'
        ? 'Focus strict sur les DATES, REPÈRES CHRONOLOGIQUES, PERSONNAGES CLÉS et ÉVÉNEMENTS.'
        : 'Questions de compréhension et de maîtrise précise des notions du cours.';
    prompt = `Tu es un tuteur universitaire exigeant. Base-toi EXCLUSIVEMENT sur le cours ci-dessous (ne rien inventer hors du cours).
${focus}
Génère exactement 5 questions QCM en français au format JSON strict :
{
  "items": [
    {
      "question": "Question claire ?",
      "options": ["Choix A", "Choix B", "Choix C", "Choix D"],
      "correctIndex": 0,
      "explanation": "Explication concise citant l'élément précis du cours."
    }
  ]
}

COURS :
${courseContext}`;
  } else if (mode === 'open') {
    prompt = `Tu es un tuteur universitaire. Base-toi EXCLUSIVEMENT sur le cours ci-dessous.
Génère 3 questions de cours en réponse libre (définition, mécanisme, analyse d'un fait du cours) au format JSON strict :
{
  "items": [
    {
      "question": "Question ouverte précise ?",
      "expectedPoints": ["Élément clé 1", "Élément clé 2", "Élément clé 3"]
    }
  ]
}

COURS :
${courseContext}`;
  } else if (mode === 'plan') {
    prompt = `Tu es un professeur universitaire. À partir du cours ci-dessous, propose UN sujet de réflexion (dissertation ou synthèse) fidèle au contenu du cours.
Réponds en JSON strict :
{
  "items": [
    {
      "question": "Intitulé du sujet de plan / problématique",
      "hint": "Piste méthodologique courte (1 phrase)",
      "expectedPoints": ["Axes et notions incontournables du cours"]
    }
  ]
}

COURS :
${courseContext}`;
  } else if (mode === 'weakpoints') {
    const wpText = pendingWeakPoints
      .slice(0, 8)
      .map((w, i) => `${i + 1}. Question ratée : ${w.question} | Réponse attendue : ${w.expected_answer}`)
      .join('\n');
    prompt = `Tu es un tuteur. Voici des points faibles d'un étudiant. Crée jusqu'à 5 QCM reformulés pour vérifier s'il les maîtrise désormais.
Réponds en JSON strict :
{
  "items": [
    {
      "question": "Question reformulée ?",
      "options": ["Choix A", "Choix B", "Choix C", "Choix D"],
      "correctIndex": 0,
      "explanation": "Rappel clair de la notion."
    }
  ]
}

POINTS FAIBLES :
${wpText}`;
  }

  try {
    const result = await callGeminiJSON(prompt);
    state.quiz.items = Array.isArray(result.items) ? result.items : [];
    if (!state.quiz.items.length) toast("L'IA n'a renvoyé aucune question. Réessaie.");
  } catch (err) {
    toast(err.message);
  } finally {
    state.quiz.loading = false;
    renderMain();
  }
}

async function submitExercises() {
  const { mode, items, answers, subjectId, chapterIds } = state.quiz;
  if (!items.length) return;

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

    // Met à jour la barre de progression des chapitres travaillés
    for (const chId of chapterIds) {
      const ch = state.chapters.find((c) => c.id === chId);
      if (ch && percent > (ch.best_score || 0)) {
        await updateChapter(chId, { best_score: percent });
      }
    }
    renderAll();
    return;
  }

  // Correction par IA pour Réponse libre & Plan/Problématique
  const selectedChapters = state.chapters.filter((c) => chapterIds.includes(c.id));
  const courseContext = selectedChapters.map((c) => `${c.title}\n${c.content}`).join('\n\n').slice(0, 22000);
  const studentSubmission = items
    .map((it, i) => `Question ${i + 1} : ${it.question}\nPoints attendus : ${(it.expectedPoints || []).join(', ')}\nRéponse de l'étudiant : ${answers[i] || '(vide)'}`)
    .join('\n\n');

  state.quiz.loading = true;
  renderMain();

  try {
    const prompt = `Tu es un correcteur bienveillant et rigoureux. Corrige la copie ci-dessous en te basant uniquement sur le cours fourni.
Réponds en JSON strict :
{
  "scorePercent": 75,
  "globalComment": "Synthèse constructive sur 2 phrases.",
  "details": [
    {
      "questionIndex": 0,
      "scoreOver10": 7,
      "acquired": ["Ce qui est bien maîtrisé"],
      "missing": ["Ce qui manque ou est imprécis par rapport au cours"],
      "modelAnswer": "Proposition synthétique de réponse ou de plan corrigé."
    }
  ]
}

COURS :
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

    // Enregistre les questions < 6/10 en points faibles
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
function openSubject(subjectId) {
  state.activeView = 'subject';
  state.activeSubjectId = subjectId;
  const list = state.chapters.filter((c) => c.subject_id === subjectId);
  state.activeChapterId = list[0]?.id || null;
  closeMobileSidebar();
  renderAll();
}

function openExercisesFor(subjectId, chapterId = null) {
  state.activeView = 'exercises';
  state.quiz.subjectId = subjectId || state.subjects[0]?.id || '';
  const chs = state.chapters.filter((c) => c.subject_id === state.quiz.subjectId);
  state.quiz.chapterIds = chapterId ? [chapterId] : chs.map((c) => c.id);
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
  const totalChapters = state.chapters.length;
  const masteredCount = state.chapters.filter((c) => getChapterProgress(c) >= 85).length;
  const pendingWp = state.weakPoints.filter((w) => !w.mastered).length;

  root.innerHTML = `
    <div class="stack-lg">
      <div class="page-header">
        <div>
          <h1 class="page-title">Tableau de bord</h1>
          <p class="muted" style="margin-top:6px;">Ta progression combine ton avancement de lecture (50 %) et tes résultats aux exercices (50 %).</p>
        </div>
        <div class="row-gap">
          <button class="btn btn-outline" id="dash-add-subject">+ Matière</button>
          <button class="btn btn-green" id="dash-start-quiz">✍️ Lancer une session</button>
        </div>
      </div>

      <!-- Carte progression globale -->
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
            <div class="muted">Chapitres déposés</div>
            <strong style="font-size:1.35rem;">${totalChapters}</strong>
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

      <!-- Cartes par matière -->
      <section class="stack-md">
        <div class="row-between">
          <h2>Mes matières</h2>
        </div>
        ${
          !state.subjects.length
            ? `<div class="paper-card">Commence par ajouter une matière pour déposer tes premiers cours.</div>`
            : `<div class="grid-2">
                ${state.subjects
                  .map((s) => {
                    const pct = getSubjectProgress(s.id);
                    const chCount = state.chapters.filter((c) => c.subject_id === s.id).length;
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
                          <span>${chCount} chapitre${chCount > 1 ? 's' : ''}</span>
                          <strong>${pct} %</strong>
                        </div>
                        <div class="progress-track">
                          <div class="progress-fill ${s.color || 'green'}" style="width:${pct}%;"></div>
                        </div>
                        <div class="row-gap" style="margin-top:6px;">
                          <button class="btn btn-outline btn-sm" data-dash-open="${s.id}">Ouvrir les cours</button>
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

/* --- VUE 2 : Matière & Fiches de cours (style Moodboard image 3) --- */
function renderSubjectView(root) {
  const subject = state.subjects.find((s) => s.id === state.activeSubjectId);
  if (!subject) {
    state.activeView = 'dashboard';
    return renderDashboard(root);
  }
  const chapters = state.chapters.filter((c) => c.subject_id === subject.id);
  const activeCh = chapters.find((c) => c.id === state.activeChapterId) || chapters[0] || null;
  if (activeCh) state.activeChapterId = activeCh.id;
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
          <button class="btn ${subject.color === 'blue' ? 'btn-blue' : 'btn-green'}" id="btn-quiz-subject">✍️ Exercices sur cette matière</button>
          <button class="btn btn-outline btn-sm" id="btn-del-subject">Supprimer la matière</button>
        </div>
      </div>

      <div class="chapter-layout">
        <!-- Colonne gauche : chapitres -->
        <div class="stack-sm">
          <button class="btn btn-outline" id="btn-new-chapter">+ Nouveau chapitre</button>
          ${chapters
            .map((c) => {
              const pct = getChapterProgress(c);
              return `
                <button class="chapter-item ${activeCh?.id === c.id ? 'active' : ''}" data-select-ch="${c.id}">
                  <strong style="font-size:0.9rem;">${escapeHtml(c.title)}</strong>
                  <div class="row-between">
                    <span class="status-badge status-${c.status}">${STATUS_LABELS[c.status]}</span>
                    <span class="muted" style="font-size:0.78rem;">${pct}%</span>
                  </div>
                </button>`;
            })
            .join('')}
        </div>

        <!-- Colonne droite : fiche papier crème -->
        <div class="paper-card stack-md">
          ${
            !activeCh
              ? `<p class="muted">Ajoute un chapitre à gauche pour déposer ton cours (texte, Markdown ou PDF).</p>`
              : `
                <div class="row-between">
                  <input type="text" id="ch-title-input" value="${escapeHtml(activeCh.title)}" style="font-weight:700;font-size:1.05rem;border:none;background:transparent;padding:0;flex:1;" />
                  <button class="icon-btn" id="btn-del-chapter" title="Supprimer le chapitre">🗑️</button>
                </div>

                <div class="row-between" style="border-top:1px solid var(--border-soft);border-bottom:1px solid var(--border-soft);padding:10px 0;">
                  <div class="row-gap">
                    <select id="ch-status-select" style="width:auto;padding:5px 10px;font-size:0.84rem;">
                      <option value="todo" ${activeCh.status === 'todo' ? 'selected' : ''}>À voir</option>
                      <option value="in_progress" ${activeCh.status === 'in_progress' ? 'selected' : ''}>En cours</option>
                      <option value="reviewed" ${activeCh.status === 'reviewed' ? 'selected' : ''}>Lu & fiché</option>
                    </select>
                    <span class="muted">Meilleur score : <strong>${activeCh.best_score || 0}%</strong></span>
                  </div>
                  <div class="row-gap">
                    <label class="btn btn-outline btn-sm" style="cursor:pointer;">
                      📄 Importer PDF / TXT / MD
                      <input type="file" id="ch-file-import" accept=".pdf,.txt,.md" class="hidden" />
                    </label>
                    <button class="btn btn-blue btn-sm" id="btn-quiz-chapter">Quiz sur ce chapitre</button>
                  </div>
                </div>

                <textarea id="ch-content-input" class="course-editor" placeholder="Colle ton cours ici ou importe un fichier PDF / Markdown...">${escapeHtml(activeCh.content || '')}</textarea>

                <div class="row-between muted" style="font-size:0.8rem;">
                  <span id="save-indicator">Enregistré automatiquement</span>
                  <span>${(activeCh.content || '').length} caractères</span>
                </div>
              `
          }
        </div>
      </div>
    </div>
  `;

  document.getElementById('btn-new-chapter').onclick = () => createChapter(subject.id);
  document.getElementById('btn-quiz-subject').onclick = () => openExercisesFor(subject.id);
  document.getElementById('btn-del-subject').onclick = () => deleteSubject(subject.id);

  root.querySelectorAll('[data-select-ch]').forEach((b) => {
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
          status: document.getElementById('ch-status-select').value,
        });
        if (ind) ind.textContent = 'Enregistré ✓';
        renderSidebar();
      }, 500);
    };

    document.getElementById('ch-title-input').addEventListener('input', scheduleSave);
    document.getElementById('ch-content-input').addEventListener('input', scheduleSave);
    document.getElementById('ch-status-select').addEventListener('change', async (e) => {
      await updateChapter(activeCh.id, { status: e.target.value });
      renderAll();
    });
    document.getElementById('btn-del-chapter').onclick = () => deleteChapter(activeCh.id);
    document.getElementById('btn-quiz-chapter').onclick = () => openExercisesFor(subject.id, activeCh.id);

    document.getElementById('ch-file-import').addEventListener('change', async (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      try {
        toast(`Lecture de ${file.name}...`);
        const extracted = await extractTextFromFile(file);
        const area = document.getElementById('ch-content-input');
        area.value = area.value ? area.value + '\n\n' + extracted : extracted;
        await updateChapter(activeCh.id, { content: area.value });
        toast('Cours importé avec succès.');
        renderMain();
      } catch (err) {
        toast('Erreur import : ' + err.message);
      }
    });
  }
}

/* --- VUE 3 : Générateur d'exercices IA --- */
function renderExercisesView(root) {
  if (!state.quiz.subjectId && state.subjects[0]) {
    state.quiz.subjectId = state.subjects[0].id;
    state.quiz.chapterIds = state.chapters
      .filter((c) => c.subject_id === state.quiz.subjectId)
      .map((c) => c.id);
  }
  const chList = state.chapters.filter((c) => c.subject_id === state.quiz.subjectId);

  root.innerHTML = `
    <div class="stack-lg">
      <div class="page-header">
        <div>
          <h1 class="page-title blue">Exercices sur mesure</h1>
          <p class="muted" style="margin-top:6px;">L'IA génère les questions strictement à partir de tes notes sélectionnées.</p>
        </div>
      </div>

      <!-- Configuration de session -->
      <section class="paper-card stack-md">
        <div class="grid-2">
          <label class="field">
            <span>1. Matière à travailler</span>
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
              <option value="weakpoints" ${state.quiz.mode === 'weakpoints' ? 'selected' : ''}>Révision de mes points faibles</option>
            </select>
          </label>
        </div>

        ${
          state.quiz.mode !== 'weakpoints'
            ? `<div class="stack-sm">
                <span style="font-size:0.85rem;font-weight:600;">3. Chapitres inclus</span>
                <div class="row-gap">
                  ${
                    !chList.length
                      ? `<span class="muted">Aucun chapitre dans cette matière.</span>`
                      : chList
                          .map((c) => {
                            const checked = state.quiz.chapterIds.includes(c.id);
                            return `
                              <label class="white-card" style="padding:7px 12px;cursor:pointer;display:inline-flex;align-items:center;gap:8px;font-size:0.85rem;">
                                <input type="checkbox" data-quiz-ch="${c.id}" ${checked ? 'checked' : ''} />
                                ${escapeHtml(c.title)}
                              </label>`;
                          })
                          .join('')
                  }
                </div>
              </div>`
            : `<div class="callout callout-blue">Mode ciblé : les questions seront créées à partir de tes erreurs enregistrées dans <strong>Points faibles</strong>.</div>`
        }

        <div>
          <button class="btn btn-green" id="btn-generate-quiz" ${state.quiz.loading ? 'disabled' : ''}>
            ${state.quiz.loading ? 'Génération en cours...' : '✨ Générer la session'}
          </button>
        </div>
      </section>

      <!-- Zone d'exercice -->
      ${renderQuizBody()}
    </div>
  `;

  document.getElementById('quiz-subject-select')?.addEventListener('change', (e) => {
    state.quiz.subjectId = e.target.value;
    state.quiz.chapterIds = state.chapters
      .filter((c) => c.subject_id === state.quiz.subjectId)
      .map((c) => c.id);
    state.quiz.items = [];
    state.quiz.submitted = false;
    renderMain();
  });

  document.getElementById('quiz-mode-select')?.addEventListener('change', (e) => {
    state.quiz.mode = e.target.value;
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

  document.getElementById('btn-generate-quiz')?.addEventListener('click', generateExercises);

  // Listeners des réponses QCM
  root.querySelectorAll('[data-qcm-pick]').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (state.quiz.submitted) return;
      const [qi, oi] = btn.dataset.qcmPick.split(':').map(Number);
      state.quiz.answers[qi] = oi;
      renderMain();
    });
  });

  // Listeners des réponses libres
  root.querySelectorAll('[data-open-ans]').forEach((ta) => {
    ta.addEventListener('input', () => {
      state.quiz.answers[Number(ta.dataset.openAns)] = ta.value;
    });
  });

  document.getElementById('btn-submit-quiz')?.addEventListener('click', submitExercises);
}

function renderQuizBody() {
  const { loading, items, mode, answers, submitted, aiFeedback } = state.quiz;
  if (loading) {
    return `<div class="paper-card">Analyse de ton cours et préparation des exercices...</div>`;
  }
  if (!items.length) return '';

  const isChoice = mode === 'qcm' || mode === 'chrono' || mode === 'weakpoints';

  return `
    <section class="stack-md">
      ${
        submitted && aiFeedback
          ? `<div class="paper-card callout-green">
              <div class="row-between">
                <strong>Résultat de la session : ${aiFeedback.scorePercent} %</strong>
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
                ${
                  submitted && it.explanation
                    ? `<div class="callout callout-blue">${escapeHtml(it.explanation)}</div>`
                    : ''
                }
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
                      ${
                        det.missing?.length
                          ? `<div class="callout callout-blue"><strong>À compléter :</strong> ${escapeHtml(det.missing.join(' • '))}</div>`
                          : ''
                      }
                      ${
                        det.modelAnswer
                          ? `<div class="white-card"><strong>Corrigé synthétique :</strong><br/>${escapeHtml(det.modelAnswer)}</div>`
                          : ''
                      }
                    </div>`
                  : ''
              }
            </div>`;
        })
        .join('')}

      ${
        !submitted
          ? `<div><button class="btn btn-blue" id="btn-submit-quiz">Valider & corriger</button></div>`
          : ''
      }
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
          <p class="muted" style="margin-top:6px;">Chaque erreur en exercice est mémorisée ici pour être retravaillée.</p>
        </div>
        ${
          pending.length
            ? `<button class="btn btn-blue" id="btn-drill-wp">🎯 Lancer un quiz sur ces erreurs</button>`
            : ''
        }
      </div>

      ${
        !pending.length
          ? `<div class="paper-card">Aucun point faible en attente. Continue comme ça !</div>`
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
  // Navigation latérale
  document.querySelectorAll('.nav-item').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.activeView = btn.dataset.view;
      closeMobileSidebar();
      renderAll();
    });
  });

  document.getElementById('btn-open-subject-modal').onclick = () => openModal('modal-subject');
  document.getElementById('btn-open-settings').onclick = () => openModal('modal-settings');
  document.getElementById('mobile-open-sidebar').onclick = () =>
    document.getElementById('sidebar').classList.add('open');
  document.getElementById('mobile-close-sidebar').onclick = closeMobileSidebar;

  document.querySelectorAll('[data-close-modal]').forEach((btn) => {
    btn.addEventListener('click', () => closeModal(btn.dataset.closeModal));
  });

  // Création matière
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

  // Sauvegarde Paramètres
  document.getElementById('form-settings').addEventListener('submit', async (e) => {
    e.preventDefault();
    state.config = {
      geminiKey: document.getElementById('cfg-gemini-key').value.trim(),
      supabaseUrl: document.getElementById('cfg-supabase-url').value.trim(),
      supabaseKey: document.getElementById('cfg-supabase-key').value.trim(),
    };
    saveConfig();
    toast('Configuration enregistrée.');
    await initSupabase();
  });

  // Authentification Supabase
  document.getElementById('btn-auth-signup').onclick = async () => {
    if (!state.supabase) return;
    const email = document.getElementById('auth-email').value.trim();
    const password = document.getElementById('auth-password').value;
    const { error } = await state.supabase.auth.signUp({ email, password });
    if (error) return toast('Erreur inscription : ' + error.message);
    toast('Compte créé ! Vérifie tes e-mails si la confirmation est activée, puis connecte-toi.');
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

  // Export JSON
  document.getElementById('btn-export-json').onclick = () => {
    const blob = new Blob(
      [JSON.stringify({ subjects: state.subjects, chapters: state.chapters, weakPoints: state.weakPoints }, null, 2)],
      { type: 'application/json' }
    );
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `sauvegarde-revisions-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
  };

  initSupabase();
});