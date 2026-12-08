const paperLensData = globalThis.PaperLensData;
if (!paperLensData) {
  throw new Error("PaperLens shared data did not load. Ensure /assets/paperlens-data.js is served before /app.js.");
}

const {
  topicBank,
  sourceLibrary,
  syllabusChecklists,
  syllabusChecklist,
  asLevel9618Checklist,
  chapterOneSections,
  paperSessions,
  paperSessionCatalogs
} = paperLensData;

const defaultSyllabusId = "caie-igcse-0478";
const syllabusDisplayGroups = [
  {
    syllabusId: defaultSyllabusId,
    title: "IGCSE 0478",
    targetId: "igcse-0478",
    pastPaperArchiveId: "past-paper-archive",
    papers: [
      {
        paperKey: "paper1",
        title: "Paper 1: Theory",
        paperId: "paper-1",
        checklistId: "paper-1-checklist",
        checklistContainerId: "paper1Checklist"
      },
      {
        paperKey: "paper2",
        title: "Paper 2: Algorithms and programming",
        paperId: "paper-2",
        checklistId: "paper-2-checklist",
        checklistContainerId: "paper2Checklist"
      }
    ]
  },
  {
    syllabusId: "caie-as-a-level-9618",
    title: "AS & A Level 9618",
    targetId: "as-a-level-9618",
    pastPaperArchiveId: "9618-past-paper-archive",
    papers: [
      {
        paperKey: "paper1",
        title: "Paper 1: Theory Fundamentals",
        paperId: "9618-paper-1",
        checklistId: "9618-paper-1-checklist",
        checklistContainerId: "paper9618Paper1Checklist"
      },
      {
        paperKey: "paper2",
        title: "Paper 2: Fundamental Problem-solving and Programming Skills",
        paperId: "9618-paper-2",
        checklistId: "9618-paper-2-checklist",
        checklistContainerId: "paper9618Paper2Checklist"
      },
      {
        paperKey: "paper3",
        title: "Paper 3: Advanced Theory",
        paperId: "9618-paper-3",
        checklistId: "9618-paper-3-checklist",
        checklistContainerId: "paper9618Paper3Checklist"
      },
      {
        paperKey: "paper4",
        title: "Paper 4: Practical",
        paperId: "9618-paper-4",
        checklistId: "9618-paper-4-checklist",
        checklistContainerId: "paper9618Paper4Checklist"
      }
    ]
  }
];

const finderReturnKey = "paperlensFinderReturnV1";
const finderReturnPath = "/index.html#question-finder";
const finderReturnMaxAge = 10 * 60 * 1000;
const practiceProgressStorageKey = "paperlensPracticeProgressV2";
const questionSuggestionHistoryStorageKey = "paperlensSuccessfulQuestionSearchHistoryV2";
const syllabusPaperConfigs = {
  "caie-igcse-0478": {
    subjectCode: "0478",
    folder: "caie-igcse-0478",
    seasonFolderStyle: "hyphen"
  },
  "caie-as-a-level-9618": {
    subjectCode: "9618",
    folder: "caie-as-a-level-9618",
    seasonFolderStyle: "space"
  }
};
const previewRecentPaperSessions = 1;
const advancedSyllabusId = "caie-as-a-level-9618";
const withdrawnStatus = "WITHDRAWN_BY_SCHEME";
const visualSchemeStatus = "VISUAL_MARK_SCHEME_REQUIRED";

const state = {
  docs: [],
  results: [],
  checklist: [],
  questionMatches: [],
  questionAccess: null,
  activePracticeQuestion: null,
  activePracticeParts: [],
  activePracticePartIndex: 0,
  activePracticeMode: "free",
  activeTemplateKeywords: [],
  auth: { loggedIn: false, purchased: false, user: null }
};

const $ = (id) => document.getElementById(id);
let sectionQuestionIndexRequest;
let revisionNotesRequest;
let revisionNotes;
let checkedSyllabusItems;
let loadedChecklistOwner;
let confirmedChecklistOwner = null;
const supplementalLogicKey = "caie-as-a-level-9618:paper1:official-as-3.2";
const syllabusChecklistIndex = syllabusProgressIndex();
const notesAsset = "/assets/phase-d-notes-v1.json";
const notesStatus = {
  PERSONAL: "Based on personal exam notes",
  REFERENCE: "Based on course references",
  PENDING: "Notes pending",
};
let questionFinderRequest = 0;
let questionFinderLoading = false;
let unlockedQuestionsRequest = 0;
let practiceAuthQuestionId = "";
let practiceReturnTop = 0;
let practiceRequest = 0;
let practiceReviewRequest = 0;
let practiceOpenRequest = 0;
let practiceAccountScope = null;
let practiceAccountReady;
let accountRequest = 0;
let accountRefresh;
let showFullPracticeQuestion = false;
const practiceProgress = new Map();
const modalLayers = [];
const modalInertBefore = new Map();
const narrowPracticeViewport = window.matchMedia?.("(width < 920px)");
const courseDrawerViewport = window.matchMedia?.("(max-width: 760px)");
const reduceMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)");
let sidebarScrollFrame = false;

$("targetScore")?.addEventListener("input", (event) => {
  $("targetLabel").textContent = `${event.target.value}%`;
});

$("analyzeBtn")?.addEventListener("click", analyzeMaterials);
$("refreshAnalysis")?.addEventListener("click", analyzeMaterials);
$("paperFocus")?.addEventListener("change", analyzeMaterials);
$("generateQuestions")?.addEventListener("click", renderPractice);
$("exportMarkdown")?.addEventListener("click", () => download("paperlens-checklist.md", checklistMarkdown(), "text/markdown"));
$("exportCsv")?.addEventListener("click", () => download("paperlens-checklist.csv", checklistCsv(), "text/csv"));
$("exportJson")?.addEventListener("click", () => download("paperlens-checklist.json", JSON.stringify(state.checklist, null, 2), "application/json"));
$("expandChapter")?.addEventListener("click", () => setChapterDetails(true));
$("collapseChapter")?.addEventListener("click", () => setChapterDetails(false));
$("logoutButton")?.addEventListener("click", logoutAccess);
$("knowledgeSearch")?.addEventListener("submit", async (event) => {
  event.preventDefault();
  const bestMatch = (await renderKnowledgeSearchResults($("knowledgeSearchInput").value))[0];
  if (bestMatch) locateKnowledgePoint(bestMatch, $("knowledgeSearchInput").value);
});
$("knowledgeSearchInput")?.addEventListener("input", (event) => {
  renderKnowledgeSearchResults(event.target.value);
});
$("questionFinderSearch")?.addEventListener("submit", async (event) => {
  event.preventDefault();
  await renderQuestionFinderResults($("questionFinderInput")?.value || "");
});
$("questionFinderInput")?.addEventListener("input", () => resetQuestionFinderResults());
[...document.querySelectorAll(".question-syllabus-input"), $("questionFinderPaper")].filter(Boolean).forEach((input) => {
  input.addEventListener("change", () => {
    updateQuestionFinderPaperOptions();
    resetQuestionFinderResults();
    renderQuestionFinderSuggestions();
  });
});
$("questionFinderResetScope")?.addEventListener("click", () => {
  document.querySelectorAll(".question-syllabus-input").forEach(input => { input.checked = true; });
  const paper = $("questionFinderPaper");
  if (paper) paper.value = "";
  updateQuestionFinderPaperOptions();
  resetQuestionFinderResults();
  renderQuestionFinderSuggestions();
  $("questionFinderInput")?.focus();
});
$("pastPaper0478Filter")?.addEventListener("change", () => renderPastPaperArchive("pastPaperArchive", defaultSyllabusId));
$("pastPaper9618Filter")?.addEventListener("change", () => renderPastPaperArchive("pastPaperArchive9618", advancedSyllabusId));
$("questionImageCloseButton")?.addEventListener("click", closeQuestionImageModal);
$("paperCloseButton")?.addEventListener("click", closePaperModal);
$("practiceCloseButton")?.addEventListener("click", closePracticeModal);
$("practiceReturnToResults")?.addEventListener("click", closePracticeModal);
$("practiceAuthGate")?.addEventListener("click", event => {
  const link = event.target.closest("[data-finder-auth]");
  if (link && practiceAuthQuestionId) saveFinderReturn(practiceAuthQuestionId);
});
$("practiceForm")?.addEventListener("submit", submitPracticeAnswer);
$("practiceExplainButton")?.addEventListener("click", () => requestPracticeReview("explain"));
$("practiceFeedback")?.addEventListener("click", (event) => {
  if (!event.target.closest("[data-practice-show-scheme]")) return;
  const scheme = $("practiceOfficialScheme");
  scheme.open = true;
  scheme.querySelector("summary")?.focus();
});
$("practiceRelated")?.addEventListener("toggle", loadSimilarQuestions);
$("practicePreviewButton")?.addEventListener("click", openActivePracticePreview);
$("practicePartList")?.addEventListener("click", handlePracticePartClick);
$("practiceFullQuestionButton")?.addEventListener("click", () => {
  showFullPracticeQuestion = !showFullPracticeQuestion;
  renderPracticeQuestionContent();
  syncPracticeDraftInputs();
});
narrowPracticeViewport?.addEventListener("change", () => {
  if (!state.activePracticeQuestion) return;
  renderPracticeQuestionContent();
  syncPracticeDraftInputs();
});
bindPracticeDraftInputs();
document.querySelectorAll("[data-practice-mode]").forEach((button) => {
  button.addEventListener("click", () => {
    const mode = button.dataset.practiceMode || "free";
    if (mode === state.activePracticeMode) return;
    practiceReviewRequest++;
    const disabled = $("practiceAnswerFields").disabled;
    $("practiceSubmitButton").disabled = disabled;
    $("practiceExplainButton").disabled = disabled;
    $("practiceFeedback").hidden = true;
    setPracticeStatus("");
    setPracticeMode(mode);
  });
});
$("questionImageModal")?.addEventListener("click", (event) => {
  if (event.target === event.currentTarget) closeQuestionImageModal();
});
$("paperModal")?.addEventListener("click", (event) => {
  if (event.target === event.currentTarget) closePaperModal();
});
$("practiceModal")?.addEventListener("click", (event) => {
  if (event.target === event.currentTarget) closePracticeModal();
});
document.addEventListener("click", handleQuestionPreviewClick);
document.addEventListener("click", handleQuestionPracticeClick);
document.addEventListener("toggle", handleSectionQuestionToggle, true);
document.addEventListener("toggle", handleRevisionNotesToggle, true);
document.addEventListener("change", handleSyllabusChecklistChange);
document.addEventListener("click", handleNotesClick);
window.addEventListener("storage", event => {
  if (!confirmedChecklistOwner ||
      (event.key !== null && !event.key.startsWith(syllabusProgressStorageKey(confirmedChecklistOwner)))) return;
  loadedChecklistOwner = undefined;
  syncSyllabusProgress();
});
document.addEventListener("click", handleSectionQuestionClick);
document.addEventListener("keydown", handleModalKeys);
$("questionFinderSearch")?.addEventListener("click", async (event) => {
  const remove = event.target.closest("[data-question-history-remove]");
  if (remove) {
    writeQuestionSearchHistory(loadQuestionSearchHistory().filter(query => query !== remove.dataset.questionHistoryRemove));
    renderQuestionFinderSuggestions();
    ($("questionFinderHistory")?.querySelector("[data-question-history-remove]") || $("questionFinderInput"))?.focus();
    return;
  }
  const button = event.target.closest("[data-question-suggestion]");
  const input = $("questionFinderInput");
  if (!button || !input || button.disabled) return;
  input.value = button.dataset.questionSuggestion;
  input.focus();
  await renderQuestionFinderResults(input.value);
});

async function analyzeMaterials() {
  const apiResult = await analyzeMaterialsFromApi();
  if (apiResult) {
    state.docs = apiResult.docs;
    state.results = apiResult.results;
    state.checklist = apiResult.checklist;
    renderSummary(apiResult.summary.wordCount);
    renderTopics();
    renderChecklist();
    renderPractice(apiResult.practicePrompts);
    return;
  }

  analyzeMaterialsLocally();
}

async function analyzeMaterialsFromApi() {
  if (!window.location.protocol.startsWith("http") || !$("paperFocus") || !$("targetScore")) return null;
  try {
    const response = await fetch("/api/analyze", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        paperFocus: $("paperFocus").value,
        manual: $("manualText")?.value.trim() || "",
        threshold: $("targetScore").value
      })
    });
    if (!response.ok) return null;
    return await response.json();
  } catch {
    return null;
  }
}

function analyzeMaterialsLocally() {
  const paperFocus = $("paperFocus").value;
  const manual = $("manualText").value.trim();
  state.docs = sourceLibrary
    .filter((source) => source.paper === undefined || source.paper === "both" || paperFocus === "both" || source.paper === paperFocus)
    .map((source) => ({ ...source, kind: source.paper || "source" }));
  if (manual) {
    state.docs.push({ name: "Admin notes", kind: "manual", text: manual });
  }

  const paperText = state.docs.map((doc) => doc.text).join("\n");
  const syllabusText = sourceLibrary.map((doc) => doc.text).join("\n");
  const allText = state.docs.map((doc) => doc.text).join("\n");
  const totalSignals = countWords(allText);

  state.results = topicBank
    .map((topic) => scoreTopic(topic, paperText, syllabusText, allText))
    .sort((a, b) => b.priority - a.priority);

  state.checklist = buildChecklist(state.results);
  renderSummary(totalSignals);
  renderTopics();
  renderChecklist();
  renderPractice();
}

function renderPastPaperCatalogs() {
  renderPastPaperArchive("pastPaperArchive", defaultSyllabusId);
  renderPastPaperArchive("pastPaperArchive9618", "caie-as-a-level-9618");
  applyAccessState();
}

function renderSyllabusChecklists() {
  syllabusDisplayGroups.forEach((group) => {
    const papers = syllabusPapers(group.syllabusId);
    group.papers.forEach((paper) => {
      renderSyllabusChecklist(paper.checklistContainerId, papers[paper.paperKey], group.syllabusId, paper.paperKey);
    });
  });
  applyAccessState();
}

function renderSyllabusChecklist(containerId, chapters = [], syllabusId = defaultSyllabusId, paperKey = "") {
  const container = $(containerId);
  if (!container) return;

  const paperGroup = syllabusKey(syllabusId, paperKey);
  container.innerHTML = syllabusProgressMarkup(paperGroup, "Paper checklist progress") + chapters
    .map((chapter) => {
      const sources = revisionSignalSources(syllabusId, paperKey);
      const chapterSignals = chapter.sections.reduce((count, section) => count + revisionSignalsForSection(section, sources), 0);
      const locked = isLockedChapter(chapter);
      return `
      <article class="syllabus-chapter ${locked ? "is-locked" : ""}" id="${chapterId(chapter.chapter, syllabusId, paperKey)}" data-access-locked="${locked}">
        <h3>
          <span>${chapter.chapter}. ${chapter.title}</span>
          ${revisionSignalBadge(chapterSignals, syllabusId)}
        </h3>
        ${syllabusProgressMarkup(syllabusKey(syllabusId, paperKey, "chapter-" + chapter.chapter), chapter.title + " checklist progress")}
        ${chapterSectionList(chapter, syllabusId, paperKey, sources, locked)}
      </article>
    `;
    })
    .join("");
}

function chapterSectionList(chapter, syllabusId, paperKey, sources, locked) {
  const supplementaryLogic = syllabusId === advancedSyllabusId && paperKey === "paper1" && String(chapter.chapter) === "3";
  return `
    <div class="syllabus-section-list" ${locked ? "inert" : ""}>
      ${chapter.sections
        .map((section) => {
          const signals = revisionSignalsForSection(section, sources);
          const key = syllabusKey(syllabusId, paperKey, section.code);
          return `
          <section class="syllabus-section" id="${sectionId(section.code, syllabusId, paperKey)}">
            <h4>
              <span>${sectionDisplayTitle(section)}</span>
              ${revisionSignalBadge(signals, syllabusId)}
            </h4>
            ${syllabusProgressMarkup(key, section.title + " checklist progress")}
            ${sectionChecklist(section, key, locked)}
            ${revisionNotesMarkup(key, section.title)}
            ${sectionExamQuestions(section, syllabusId, paperKey)}
          </section>
        `;
        })
        .join("")}
      ${supplementaryLogic ? revisionNotesMarkup(supplementalLogicKey, "Logic gates", true) : ""}
    </div>
  `;
}

function hasFullAccess() {
  return Boolean(state.auth.loggedIn && state.auth.purchased);
}

function isLockedChapter(chapter) {
  return !hasFullAccess() && String(chapter.chapter) !== "1";
}

function lockedOverlay(message) {
  return `
    <div class="locked-overlay" aria-hidden="true">
      <span class="lock-icon">Lock</span>
      <strong>Premium content</strong>
      <p>${message}</p>
    </div>
  `;
}

async function logoutAccess() {
  try {
    const response = await fetch("/api/auth/logout", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({})
    });
    if (!response.ok && response.status !== 401) throw new Error("Logout failed");
  } catch {
    const status = $("accountStatus");
    if (status) status.textContent = "Could not log out. Try again.";
    return;
  }
  accountRequest++;
  discardFinderReturn();
  acceptAccount(null);
  loadQuestionFinderAccess();
}

function applyAccessState() {
  document.body.classList.toggle("has-full-access", hasFullAccess());
  document.body.classList.toggle("is-logged-in", state.auth.loggedIn);
  updateAccountUi();
  updateLockedContent();
}

function refreshAccessControlledContent() {
  renderPastPaperArchive("pastPaperArchive", defaultSyllabusId);
  renderPastPaperArchive("pastPaperArchive9618", "caie-as-a-level-9618");
  renderSyllabusChecklists();
  applyAccessState();
}

function acceptAccount(user, access, { verified = true } = {}) {
  const changed = state.auth.user?.id !== user?.id || state.auth.purchased !== Boolean(user?.purchased);
  if (changed && practiceAccountScope !== null) {
    resetPracticeAccountView();
    unlockedQuestionsRequest++;
    state.questionAccess = null;
    renderUnlockedQuestions([]);
    resetQuestionFinderResults();
  }
  state.auth = { loggedIn: Boolean(user?.id), purchased: Boolean(user?.purchased), user: user || null };
  practiceAccountScope = user?.id ? `user:${user.id}` : "guest";
  confirmedChecklistOwner = verified ? practiceAccountScope : null;
  if (changed) refreshAccessControlledContent();
  else applyAccessState();
  syncSyllabusProgress();
  if (access) renderQuestionFinderAccess(access);
  if (state.auth.loggedIn) loadUnlockedQuestions();
}

async function syncAuthStateFromServer() {
  if (!window.location.protocol.startsWith("http")) return;
  const request = ++accountRequest;
  try {
    const response = await fetch("/api/auth/bootstrap", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({}),
      signal: window.AbortSignal?.timeout(8000)
    });
    if (!response.ok) throw new Error("Account verification failed");
    const { user, access } = await response.json();
    if (request !== accountRequest) return;
    if (!user) discardFinderReturn();
    acceptAccount(user, access);
  } catch {
    if (request !== accountRequest) return;
    acceptAccount(null, undefined, { verified: false });
    const status = $("accountStatus");
    if (status) status.textContent = "Could not verify account";
  }
}

function refreshAccountOnReturn() {
  if (accountRefresh) return accountRefresh;
  const checking = syncAuthStateFromServer();
  practiceAccountReady = accountRefresh = checking;
  if (state.auth.loggedIn) document.body.classList.add("is-revalidating-account");
  checking.finally(() => {
    accountRefresh = undefined;
    document.body.classList.remove("is-revalidating-account");
  });
  return checking;
}

function updateAccountUi() {
  const status = $("accountStatus");
  const logoutButton = $("logoutButton");
  const accessMeter = $("accessMeter");
  document.querySelectorAll(".auth-guest-action").forEach((action) => {
    const hideGuestAction = Boolean(state.auth.loggedIn);
    action.hidden = hideGuestAction;
    action.style.display = hideGuestAction ? "none" : "";
  });

  if (status) {
    if (hasFullAccess()) status.textContent = `Logged in: ${state.auth.user?.username || "User"} - Lifetime access`;
    else if (state.auth.loggedIn) status.textContent = `Logged in: ${state.auth.user?.username || "User"} - Additional access is not currently available`;
    else status.textContent = "Guest preview";
  }

  if (logoutButton) {
    logoutButton.hidden = !state.auth.loggedIn;
    logoutButton.style.display = state.auth.loggedIn ? "" : "none";
  }
  if (accessMeter) {
    accessMeter.innerHTML = hasFullAccess()
      ? "<span>Lifetime access</span><strong>Everything unlocked</strong>"
      : state.auth.loggedIn
        ? "<span>Logged in preview</span><strong>Additional access is not currently available</strong>"
        : "<span>Preview mode</span><strong>Partial content visible</strong>";
  }
}

function updateLockedContent() {
  document.querySelectorAll("[data-access-locked]").forEach((node) => {
    const locked = node.dataset.accessLocked === "true" && !hasFullAccess();
    node.classList.toggle("is-locked", locked);
    node.setAttribute("aria-disabled", String(locked));
  });
}

function slugPart(value) {
  return String(value)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
}

function syllabusPapers(syllabusId) {
  return syllabusChecklists?.[syllabusId]?.papers || (syllabusId === "caie-as-a-level-9618" ? asLevel9618Checklist : syllabusChecklist);
}

function idPrefixForSyllabus(syllabusId) {
  return syllabusId === defaultSyllabusId ? "" : `${slugPart(syllabusId)}-`;
}

function checklistIdPrefix(syllabusId, paperKey) {
  return `${idPrefixForSyllabus(syllabusId)}${paperKey === "paper4" ? "paper-4-" : ""}`;
}

function chapterId(chapter, syllabusId = defaultSyllabusId, paperKey = "") {
  return `${checklistIdPrefix(syllabusId, paperKey)}chapter-${slugPart(chapter)}`;
}

function sectionId(code, syllabusId = defaultSyllabusId, paperKey = "") {
  return `${checklistIdPrefix(syllabusId, paperKey)}section-${slugPart(code)}`;
}

function syllabusKey(...parts) {
  return parts.join(":");
}

function syllabusItemId(sectionKey, text) {
  // Wording and scope are stable under reordering. Revised wording needs a new check.
  return JSON.stringify([sectionKey, text.normalize("NFC").replace(/\s+/g, " ").trim()]);
}

function syllabusProgressIndex() {
  const groups = new Map();
  const sections = new Set();
  const allItems = new Set();
  for (const { syllabusId, papers } of syllabusDisplayGroups) {
    for (const { paperKey } of papers) {
      const paperItems = [];
      for (const chapter of syllabusPapers(syllabusId)[paperKey] || []) {
        const chapterItems = [];
        for (const section of chapter.sections) {
          const key = syllabusKey(syllabusId, paperKey, section.code);
          const ids = section.items.map(text => syllabusItemId(key, text));
          groups.set(key, ids);
          sections.add(key);
          ids.forEach(id => allItems.add(id));
          chapterItems.push(...ids);
        }
        groups.set(syllabusKey(syllabusId, paperKey, "chapter-" + chapter.chapter), chapterItems);
        paperItems.push(...chapterItems);
      }
      groups.set(syllabusKey(syllabusId, paperKey), paperItems);
    }
  }
  return { groups, sections, allItems };
}

function syllabusProgressStorageKey(owner, itemId = "") {
  return "paperlensChecklistProgress:v1:" + owner + ":" + itemId;
}

function syllabusProgressItems() {
  const owner = confirmedChecklistOwner;
  if (!checkedSyllabusItems || loadedChecklistOwner !== owner) {
    loadedChecklistOwner = owner;
    checkedSyllabusItems = new Set();
    if (owner) {
      try {
        for (const id of syllabusChecklistIndex.allItems) {
          if (localStorage.getItem(syllabusProgressStorageKey(owner, id)) === "1") checkedSyllabusItems.add(id);
        }
      } catch {}
    }
  }
  return checkedSyllabusItems;
}

function syllabusProgressCount(key) {
  const checked = syllabusProgressItems();
  const items = syllabusChecklistIndex.groups.get(key) || [];
  return { done: items.filter(id => checked.has(id)).length, total: items.length };
}

function syllabusProgressMarkup(key, label) {
  const { done, total } = syllabusProgressCount(key);
  if (!total) return "";
  return `<div class="checklist-progress" data-study-progress="${escapeHtml(key)}">
    <progress value="${done}" max="${total}" aria-label="${escapeHtml(label)}"></progress>
    <span>${done} / ${total} checked</span>
  </div>`;
}

function sectionChecklist(section, key, locked) {
  if (!section.items?.length) return "";
  const checked = syllabusProgressItems();
  return `<ul class="key-checklist syllabus-ticks">
    ${section.items.map(item => {
      const id = syllabusItemId(key, item);
      return `<li><label>
        <input type="checkbox" data-syllabus-item="${escapeHtml(id)}" ${checked.has(id) ? "checked" : ""}
          ${locked || !confirmedChecklistOwner ? "disabled" : ""} />
        <span>${highlightKeywords(escapeHtml(item))}</span>
      </label></li>`;
    }).join("")}
  </ul>`;
}

function fillSyllabusProgress() {
  document.querySelectorAll("[data-study-progress]").forEach(node => {
    const { done, total } = syllabusProgressCount(node.dataset.studyProgress);
    node.querySelector("progress").value = done;
    node.querySelector("span").textContent = `${done} / ${total} checked`;
  });
}

function syncSyllabusProgress() {
  const checked = syllabusProgressItems();
  document.querySelectorAll("input[data-syllabus-item]").forEach(input => {
    input.checked = checked.has(input.dataset.syllabusItem);
    input.disabled = !confirmedChecklistOwner || Boolean(input.closest(".syllabus-chapter.is-locked"));
  });
  fillSyllabusProgress();
}

function handleSyllabusChecklistChange(event) {
  const input = event.target;
  if (!input.matches?.("input[data-syllabus-item]")) return;
  const id = input.dataset.syllabusItem;
  const checked = syllabusProgressItems();
  if (!confirmedChecklistOwner || accountRefresh || input.disabled || !syllabusChecklistIndex.allItems.has(id) ||
      input.closest(".syllabus-chapter.is-locked")) {
    input.checked = checked.has(id);
    return;
  }
  if (input.checked) checked.add(id);
  else checked.delete(id);
  try {
    const key = syllabusProgressStorageKey(confirmedChecklistOwner, id);
    if (input.checked) localStorage.setItem(key, "1");
    else localStorage.removeItem(key);
  } catch {
    const hint = input.closest(".syllabus-section")?.querySelector(".checklist-progress span");
    if (hint) hint.setAttribute("title", "Progress is available for this page only while storage is blocked.");
  }
  fillSyllabusProgress();
}

function revisionNotesMarkup(key, title, supplemental = false) {
  const record = revisionNotes?.sections[key] || revisionNotes?.supplements?.[key];
  return `<details class="section-notes${supplemental ? " supplementary-notes" : ""}" data-notes-section="${escapeHtml(key)}"
      data-notes-topic="${escapeHtml(title)}">
    <summary><span>${supplemental ? "AS logic gates · Cambridge 3.2" : "Revision notes"}</span>
      <small data-notes-status>${record ? notesStatus[record.coverage] : ""}</small></summary>
    <div class="notes-content" data-notes-content></div>
  </details>`;
}

function markNoteKeywords(text, keywords = []) {
  const terms = keywords.filter(Boolean).sort((left, right) => right.length - left.length);
  if (!terms.length) return escapeHtml(text);
  const pattern = new RegExp(String.raw`(?<![\p{L}\p{N}])(${terms.map(escapeRegExp).join("|")})(?![\p{L}\p{N}])`, "giu");
  return text.split(pattern).map((part, index) => index % 2 ? `<mark>${escapeHtml(part)}</mark>` : escapeHtml(part)).join("");
}

function noteSourceReferences(record, sources) {
  if (!record.sources?.length) return "";
  return `<details class="note-sources"><summary>Sources</summary><ul>${record.sources.map(({ id, locator }) => {
    const name = sources[id]?.title;
    return name ? `<li>${escapeHtml(name)} · ${escapeHtml(locator)}</li>` : "";
  }).join("")}</ul></details>`;
}

function renderRevisionNote(record, sources) {
  const official = record.official ? `<p class="note-topic-ref">Cambridge syllabus · ${escapeHtml(record.official)}</p>` : "";
  if (record.coverage === "PENDING") {
    return `<p>${record.syntaxGuideOnly
      ? "Section notes are pending. The supplied pseudocode guide covers syntax only."
      : "Section notes are pending. Use the syllabus checklist to plan your revision."}</p>${noteSourceReferences(record, sources)}`;
  }
  return `${official}
    <ul class="notes-key-points">${record.points.map(({ text, keywords }) =>
      `<li>${markNoteKeywords(text, keywords)}</li>`).join("")}</ul>
    ${record.comparison.length ? `<div class="notes-table-scroll" role="region" aria-label="Exam focus table" tabindex="0">
      <table><thead><tr><th scope="col">Topic</th><th scope="col">Exam focus</th><th scope="col">Mark-scheme keywords</th></tr></thead>
      <tbody>${record.comparison.map(({ topic, focus, keywords }) =>
        `<tr><th scope="row">${escapeHtml(topic)}</th><td>${escapeHtml(focus)}</td><td>${escapeHtml(keywords)}</td></tr>`
      ).join("")}</tbody></table>
    </div>` : ""}
    ${record.examples.map(({ label, kind, text }) => `<div class="note-example"><strong>${escapeHtml(label)}</strong>
      ${kind === "pseudocode" ? `<pre tabindex="0" aria-label="${escapeHtml(label)}"><code>${escapeHtml(text)}</code></pre>`
        : `<code class="note-formula">${escapeHtml(text)}</code>`}</div>`).join("")}
    ${record.pitfalls.length ? `<div class="note-pitfalls"><strong>Common mistakes</strong><ul>
      ${record.pitfalls.map(text => `<li>${escapeHtml(text)}</li>`).join("")}</ul></div>` : ""}
    ${noteSourceReferences(record, sources)}`;
}

function validRevisionNote(record, sources) {
  const text = value => typeof value === "string" && value.trim().length > 0;
  if (!Object.hasOwn(notesStatus, record?.coverage) ||
      (record.sources !== undefined && (!Array.isArray(record.sources) ||
        !record.sources.every(ref => text(sources[ref?.id]?.title) && text(ref.locator))))) return false;
  if (record.coverage === "PENDING") {
    return !["points", "comparison", "examples", "pitfalls"].some(field => Object.hasOwn(record, field));
  }
  return text(record.query) && Array.isArray(record.points) && record.points.length > 0 &&
    record.points.every(point => text(point?.text) && Array.isArray(point.keywords) && point.keywords.every(text)) &&
    Array.isArray(record.comparison) && record.comparison.every(row => text(row?.topic) && text(row.focus) && text(row.keywords)) &&
    Array.isArray(record.examples) && record.examples.every(example => text(example?.label) && text(example.text) &&
      ["formula", "pseudocode"].includes(example.kind)) && Array.isArray(record.pitfalls) && record.pitfalls.every(text);
}

function loadRevisionNotes() {
  revisionNotesRequest ??= (async () => {
    const response = await fetch(notesAsset);
    if (!response.ok) throw new Error("Notes are unavailable.");
    const data = await response.json();
    if (data?.version !== 1 || !data.sections || !data.sources ||
        Object.keys(data.sections).length !== syllabusChecklistIndex.sections.size ||
        [...syllabusChecklistIndex.sections].some(key => !validRevisionNote(data.sections[key], data.sources)) ||
        !validRevisionNote(data.supplements?.[supplementalLogicKey], data.sources)) {
      throw new Error("Notes do not match this checklist.");
    }
    revisionNotes = data;
    document.querySelectorAll("[data-notes-section]").forEach(panel => {
      const key = panel.dataset.notesSection;
      const status = panel.querySelector("[data-notes-status]");
      const record = data.sections[key] || data.supplements?.[key];
      if (status && record) status.textContent = notesStatus[record.coverage];
    });
    return data;
  })().catch(error => {
    revisionNotesRequest = undefined;
    throw error;
  });
  return revisionNotesRequest;
}

function handleRevisionNotesToggle(event) {
  const panel = event.target;
  if (panel.matches?.("details[data-notes-section]") && panel.open) populateRevisionNotes(panel);
}

async function populateRevisionNotes(panel) {
  const content = panel.querySelector("[data-notes-content]");
  if (!content || ["busy", "ready"].includes(panel.dataset.notesState)) return;
  panel.dataset.notesState = "busy";
  content.setAttribute("aria-busy", "true");
  content.textContent = "Loading notes…";
  try {
    const { sections, supplements, sources } = await loadRevisionNotes();
    const key = panel.dataset.notesSection;
    const record = sections[key] || supplements?.[key];
    if (!record) throw new Error("Section notes are unavailable.");
    content.innerHTML = renderRevisionNote(record, sources) + `<button class="note-finder" type="button"
      data-notes-finder="${escapeHtml(record.query || panel.dataset.notesTopic)}">Find questions for this section</button>`;
    panel.dataset.notesState = "ready";
  } catch {
    panel.dataset.notesState = "error";
    content.innerHTML = '<p>Notes could not be loaded.</p><button class="note-finder" type="button" data-notes-retry>Try again</button>';
  } finally {
    content.removeAttribute("aria-busy");
  }
}

function handleNotesClick(event) {
  const retry = event.target.closest("[data-notes-retry]");
  if (retry) {
    populateRevisionNotes(retry.closest("[data-notes-section]"));
    return;
  }
  const button = event.target.closest("[data-notes-finder]");
  const input = $("questionFinderInput");
  if (!button || !input) return;
  const [syllabus, paper] = button.closest("[data-notes-section]").dataset.notesSection.split(":");
  document.querySelectorAll(".question-syllabus-input").forEach(choice => { choice.checked = choice.value === syllabus; });
  updateQuestionFinderPaperOptions();
  const picker = $("questionFinderPaper");
  if (picker) picker.value = paper.slice(5);
  input.value = button.dataset.notesFinder;
  resetQuestionFinderResults();
  renderQuestionFinderSuggestions();
  scrollToAnchorTarget("#question-finder");
  input.focus({ preventScroll: true });
}

function paperDownloadTargetForSection(section) {
  const syllabusId = syllabusIdForSectionCode(section.code);
  return syllabusDisplayGroups.find((group) => group.syllabusId === syllabusId)?.pastPaperArchiveId || "past-paper-archive";
}

function sectionExamQuestions(section, syllabusId = defaultSyllabusId, paperKey = "") {
  const key = [syllabusId, paperKey, section.code].join(":");
  return `
    <details class="section-exam-bank" data-section-question-index="${escapeHtml(key)}">
      <summary>Past-paper questions</summary>
      <div data-section-question-results aria-live="polite"></div>
    </details>
  `;
}

function handleSectionQuestionToggle(event) {
  const bank = event.target;
  if (bank.matches?.("details[data-section-question-index]") && bank.open) {
    renderSectionQuestionResults(bank);
  }
}

function loadSectionQuestionIndex() {
  sectionQuestionIndexRequest ??= (async () => {
    const response = await fetch("/api/question-sections");
    if (response.status === 404) return null;
    if (!response.ok) throw new Error("Section question index request failed.");
    const data = await response.json();
    if (data.schemaVersion !== 1 || !data.sections || Array.isArray(data.sections) || typeof data.sections !== "object") {
      throw new Error("Section question index response is invalid.");
    }
    return data.available === false ? null : data.sections;
  })().catch((error) => {
    sectionQuestionIndexRequest = undefined;
    throw error;
  });
  return sectionQuestionIndexRequest;
}

async function renderSectionQuestionResults(bank) {
  const results = bank.querySelector("[data-section-question-results]");
  if (!results || ["loading", "loaded"].includes(bank.dataset.sectionQuestionState)) return;

  bank.dataset.sectionQuestionState = "loading";
  results.textContent = "Loading past-paper questions…";
  const fallback = '<a href="#question-finder">Search in Question Finder</a>';
  try {
    const sections = await loadSectionQuestionIndex();
    const matches = sections?.[bank.dataset.sectionQuestionIndex];
    bank.dataset.sectionQuestionState = "loaded";
    if (!Array.isArray(matches) || !matches.length) {
      results.innerHTML = `<p>${sections ? "No mapped questions for this section yet." : "Section links are unavailable."} ${fallback}</p>`;
      return;
    }
    results.innerHTML = `
      <ul class="key-checklist">
        ${matches.map(({ scopeId }) => `<li><a href="#question-finder" data-section-question-scope="${escapeHtml(scopeId)}">${escapeHtml(scopeId)}</a></li>`).join("")}
      </ul>
    `;
  } catch {
    bank.dataset.sectionQuestionState = "error";
    results.innerHTML = `<p>Could not load section links. ${fallback}</p>
      <button class="exam-question-more-button" type="button" data-section-question-retry>Try again</button>`;
  }
}

function handleSectionQuestionClick(event) {
  const retry = event.target.closest("[data-section-question-retry]");
  const bank = retry?.closest("details[data-section-question-index]");
  if (bank) renderSectionQuestionResults(bank);

  const link = event.target.closest("[data-section-question-scope]");
  const input = link && $("questionFinderInput");
  if (!input) return;
  event.preventDefault();
  scrollToAnchorTarget("#question-finder");
  input.value = link.dataset.sectionQuestionScope;
  input.focus({ preventScroll: true });
  renderQuestionFinderResults(input.value);
}

function examQuestionMarkup(question, answer = "") {
  const structure = examQuestionStructure(question);
  const answerParts = answerPartsByLabel(answer);
  if (!structure.blocks.length) {
    return `
      <details class="pattern-question pattern-question-single">
        <summary>${escapeHtml(structure.stem || "")}</summary>
        ${subQuestionAnswerMarkup(answerParts.get("whole") || answer)}
      </details>
    `;
  }

  return `
    <div class="pattern-question pattern-question-structured">
      ${structure.stem ? `<p class="question-stem">${escapeHtml(structure.stem)}</p>` : ""}
      ${structure.blocks.map((block) => examQuestionBlockMarkup(block, answerParts)).join("")}
    </div>
  `;
}

function examQuestionBlockMarkup(block, answerParts) {
  const children = block.children || [];
  const answer = answerParts.get(block.labelKey) || (!children.length ? answerParts.get("whole") : "") || "";

  return `
    <section class="question-part question-part-major">
      <details class="question-part-detail">
        <summary><span class="question-label">${escapeHtml(block.label)}</span><span>${escapeHtml(block.text)}</span></summary>
        ${subQuestionAnswerMarkup(answer)}
      </details>
      ${
        children.length
          ? `<div class="question-subparts">${children.map((child) => examSubQuestionMarkup(child, answerParts)).join("")}</div>`
          : ""
      }
    </section>
  `;
}

function examSubQuestionMarkup(part, answerParts) {
  const answer = answerParts.get(part.labelKey) || "";
  return `
    <details class="question-part-detail question-part-minor">
      <summary><span class="question-label">${escapeHtml(part.label)}</span><span>${escapeHtml(part.text)}</span></summary>
      ${subQuestionAnswerMarkup(answer)}
    </details>
  `;
}

function subQuestionAnswerMarkup(answer) {
  if (!String(answer || "").trim()) return `<p class="pattern-answer is-empty">No extracted answer for this part yet.</p>`;
  return patternAnswerMarkup(answer);
}

function examQuestionStructure(question) {
  const cleaned = cleanQuestionForDisplay(question);
  if (!cleaned) return { stem: "", blocks: [] };

  const tokens = [];
  const labelPattern = /\(([a-z]|iv|iii|ii|i|v)\)/gi;
  let match;
  while ((match = labelPattern.exec(cleaned))) {
    const label = match[0];
    const value = match[1].toLowerCase();
    tokens.push({ index: match.index, label, value });
  }

  if (!tokens.length) return { stem: cleaned, blocks: [] };

  const stem = cleaned.slice(0, tokens[0].index).trim();
  const blocks = [];
  let activeMajor = null;

  tokens.forEach((token, index) => {
    const next = tokens[index + 1];
    const text = cleaned.slice(token.index + token.label.length, next ? next.index : cleaned.length).trim();
    const isRoman = ["i", "ii", "iii", "iv", "v"].includes(token.value);
    const type = isRoman && activeMajor ? "minor" : "major";
    const item = { label: token.label, labelKey: token.value, text, children: [] };
    if (type === "major") {
      activeMajor = item;
      blocks.push(item);
      return;
    }
    if (!activeMajor) {
      activeMajor = { label: "", labelKey: "", text: "", children: [] };
      blocks.push(activeMajor);
    }
    item.labelKey = `${activeMajor.labelKey}.${token.value}`;
    activeMajor.children.push(item);
  });

  return { stem, blocks };
}

function cleanQuestionForDisplay(question) {
  return String(question || "")
    .replace(/© UCLES \d{4} \d{4}\/\d{2}\/[A-Z]\/[A-Z]\/\d{2}/g, " ")
    .replace(/© UCLES \d{4}/g, " ")
    .replace(/\((?:©|ⓒ|Ⓒ)\)/g, "(c)")
    .replace(/(?:©|ⓒ|Ⓒ)(?=\s+[A-Z])/g, "(c)")
    .replace(/(^|\s)©(?=\s+[A-Z])/g, "$1(c)")
    .replace(/[©ⓒⒸ]/g, " ")
    .replace(/\[Turn over\s+\d+[^A-Za-z]*(?=(?:\([a-z]\)|\d+\s|$))/gi, " ")
    .replace(/\bDO NOT WRITE IN THIS MARGIN\b/gi, " ")
    .replace(/(?:\s*,\s*){2,}/g, " ")
    .replace(/(\[\d+\])\s+\d+\s+(?=\([a-z]\)|\([ivx]+\))/gi, "$1 ")
    .replace(/(\[\d+\])\s+\d+$/g, "$1")
    .replace(/\bWorking Answer\b/gi, "Working / Answer")
    .replace(/^\s*\d+\s+(?=\(?[A-Z(a-z])/i, "")
    .replace(/\s+/g, " ")
    .trim();
}

function answerPartsByLabel(answer) {
  const body = String(answer || "").replace(/^\s*MS(?:\s+terms)?:\s*/i, "").trim();
  const parts = new Map();
  if (!body) return parts;

  const labels = [];
  const labelPattern = /\(([a-z]|iv|iii|ii|i|v)\)/gi;
  let match;
  while ((match = labelPattern.exec(body))) {
    labels.push({ index: match.index, label: match[0], value: match[1].toLowerCase() });
  }

  if (!labels.length) {
    parts.set("whole", body);
    return parts;
  }

  let activeMajor = "";
  labels.forEach((label, index) => {
    const next = labels[index + 1];
    const isRoman = ["i", "ii", "iii", "iv", "v"].includes(label.value);
    const type = isRoman && activeMajor ? "minor" : "major";
    if (type === "major") activeMajor = label.value;
    const key = type === "major" ? label.value : `${activeMajor}.${label.value}`;
    const text = body.slice(label.index + label.label.length, next ? next.index : body.length).trim();
    if (text) parts.set(key, text);
  });
  return parts;
}

function patternAnswerMarkup(answer) {
  if (!String(answer || "").trim()) return "";
  const labelMatch = answer.match(/^\s*(MS(?:\s+terms)?):\s*/i);
  const label = labelMatch ? labelMatch[1] : "MS";
  const answerBody = labelMatch ? answer.slice(labelMatch[0].length) : answer;
  const points = answerPointItems(answerBody);

  return `
    <div class="pattern-answer pattern-answer-points">
      <span class="answer-label">${label} points</span>
      <ul>
        ${points.map((point) => `<li>${highlightKeywords(point)}</li>`).join("")}
      </ul>
    </div>
  `;
}

function answerPointItems(answer) {
  const normalised = String(answer || "")
    .replace(/^\s*MS(?:\s+terms)?:\s*/i, "")
    .replace(/[«»]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  if (!normalised) return [];

  const splitText = normalised.includes(";")
    ? normalised.split(";")
    : normalised
        .replace(/\s+\/\/\s+/g, ";")
        .replace(/\s+•\s+/g, ";")
        .replace(/\s+−\s+(?=[A-Za-z«])/g, ";")
        .replace(/\s{2,}(?=[A-Z][a-z])/g, ";")
        .replace(/,\s+(?=\d+\s+mark\s+for\b)/gi, ";")
        .split(";");

  const points = splitText
    .flatMap(expandAnswerPoint)
    .map(cleanAnswerPoint)
    .filter((point) => point && !/^\d+$/.test(point));

  return points.length ? points : [cleanAnswerPoint(normalised)].filter(Boolean);
}

function expandAnswerPoint(point) {
  const text = String(point || "").trim();
  const correctAnswerMatch = text.match(/^1 mark for correct answer\s+[−-]\s+(.+?)\s+[−-]\s+([A-Za-z0-9.]+)$/i);
  if (correctAnswerMatch) {
    return [`Working: ${correctAnswerMatch[1]}`, `Correct answer: ${correctAnswerMatch[2]}`];
  }

  const twoFromMatch = text.match(/^(Two|Three|Four|Five)\s+from:\s*(.*)$/i);
  if (twoFromMatch) {
    return [`Choose ${twoFromMatch[1].toLowerCase()} from:`, twoFromMatch[2]];
  }

  return [text];
}

function cleanAnswerPoint(point) {
  return String(point || "")
    .replace(/[«»]/g, "")
    .replace(/^\s*[•−-]\s*/, "")
    .replace(/\b1 mark for working\b/gi, "Working shown")
    .replace(/\s+\d+\s*$/g, "")
    .replace(/\s+\d+\s+mark(?:s)?(?:\s+\d+\s+mark(?:s)?)*$/gi, "")
    .replace(/\s+\d+\s+mark(?:s)?\s*$/gi, "")
    .replace(/\s+([,.;:])/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
}

function mergePastPaperHits(hits, title, answer, section) {
  const merged = new Map();
  hits.forEach((hit) => {
    const key = normaliseExamIntent(hit.knowledge || title, hit.answer || answer);
    const existing = merged.get(key) || {
      knowledge: hit.knowledge || title,
      knowledgeHref: `#${sectionId(section.code)}`,
      sources: [],
      questionIds: [],
      questions: [],
      answers: []
    };
    existing.sources.push(hit.ref ? `${hit.paper} ${hit.ref}`.trim() : hit.paper);
    if (hit.id) existing.questionIds.push(hit.id);
    existing.questions.push(hit.question);
    existing.answers.push(hit.answer || answer);
    merged.set(key, existing);
  });

  return Array.from(merged.values()).map((pattern) => ({
    ...pattern,
    sources: Array.from(new Set(pattern.sources)),
    questionIds: Array.from(new Set(pattern.questionIds)),
    question: mergedQuestionText(pattern.questions),
    answer: mergedAnswerText(pattern.answers)
  }));
}

function normaliseExamIntent(knowledge, answer) {
  const lower = `${knowledge} ${answer}`.toLowerCase();
  if (lower.includes("number systems")) return "number-systems";
  if (lower.includes("conversions")) return "conversions";
  if (lower.includes("binary") && (lower.includes("logic circuit") || lower.includes("0s and 1s") || lower.includes("two stable"))) {
    return "why-binary";
  }
  if (lower.includes("binary addition and overflow")) return "binary-addition-overflow";
  if (lower.includes("overflow definition")) return "overflow-definition";
  if (lower.includes("overflow")) return "overflow";
  if (lower.includes("logical shift")) return "logical-shift";
  return lower.replace(/[^a-z0-9]+/g, "-");
}

function mergedQuestionText(questions) {
  const cleaned = Array.from(new Set(questions.map((question) => question.trim())));
  return cleaned.length === 1 ? cleaned[0] : cleaned.join(" / ");
}

function mergedAnswerText(answers) {
  const cleaned = Array.from(new Set(answers.map((answer) => answer.trim())));
  return cleaned.join(" ");
}

function paperSourceTag(source, section) {
  const paper = sourcePaperFromLabel(source);
  const target = paper ? paperChipIdFromPaper(paper, "qp") : paperDownloadTargetForSection(section);
  const data = paper ? ` data-paper="${paper}"` : "";
  return `<a class="paper-source-tag" href="#${target}"${data}>${source}</a>`;
}

function sourcePaperFromLabel(source) {
  const match = source.match(/^(?:0478|9618)\/\d{2}\/(?:F\/M|M\/J|O\/N)\/\d{2}/);
  return match ? match[0] : "";
}

function paperParts(paper) {
  const match = String(paper || "").match(/^(\d{4})\/(\d{2})\/(F\/M|M\/J|O\/N)\/(\d{2})$/);
  if (!match) return null;
  const [, subjectCode, component, season, year] = match;
  const syllabusId = Object.entries(syllabusPaperConfigs).find(([, config]) => config.subjectCode === subjectCode)?.[0] || "";
  if (!syllabusId) return null;
  const seasonCode = { "F/M": "m", "M/J": "s", "O/N": "w" }[season];
  return { subjectCode, component, season, seasonCode, year, fullYear: 2000 + Number(year), syllabusId };
}

function paperChipIdFromPaper(paper, type) {
  const parts = paperParts(paper);
  if (!parts) return "";
  return `paper-chip-${parts.subjectCode}-${parts.seasonCode}${parts.year}-${type}-${parts.component}`;
}

function paperSessionFromPaper(paper) {
  const parts = paperParts(paper);
  if (!parts) return null;
  const config = syllabusPaperConfigs[parts.syllabusId];
  return config ? { ...parts, config } : null;
}

function paperPdfUrl(session, type, component) {
  return `/textbook_syllabus/pastpaper/${session.config.folder}/${encodeURIComponent(localPastPaperFolder(session))}/${localPaperFilename(session, type, component)}`;
}

function paperPdfUrlForQuestion(question, type = "qp") {
  const key = type === "ms" ? "markScheme" : "questionPaper";
  const reference = question?.sourceReferences?.[key];
  return safeOfficialPdfUrl(reference);
}

function localPastPaperFolder(session) {
  const seasonName = { "F/M": "March", "M/J": "May June", "O/N": "Oct Nov" }[session.season];
  if (session.config.seasonFolderStyle === "space") return `${session.fullYear} ${seasonName}`;
  const hyphenSeason = seasonName.replace(" ", "-");
  const folder = `${session.fullYear}-${hyphenSeason}`;
  return session.subjectCode === "0478" && session.fullYear === 2020 && session.season === "M/J" ? `${folder} ` : folder;
}

function localPaperFilename(session, type, component) {
  return `${session.subjectCode}_${session.seasonCode}${session.year}_${type}_${component}.pdf`;
}

function hasLocalPaperFile(session, type, component) {
  // The archived QP/MS pairs and Paper 2 inserts resolve to the canonical folders.
  // The only bundled pre-release files are 0478 Paper 2 in May/June and Oct/Nov 2019.
  return type !== "pm" || (session.subjectCode === "0478" && session.fullYear === 2019 &&
    ["s", "w"].includes(session.seasonCode) && component.startsWith("2"));
}

renderPastPaperCatalogs();
renderSyllabusChecklists();
renderChapterOne();
renderKnowledgeSearchResults("");
renderQuestionFinderResults("");
renderQuestionFinderSuggestions();
renderSidebarNav();
bindCourseShell();
refreshAccountOnReturn().then(restoreFinderReturn);
window.addEventListener("pageshow", event => {
  if (event.persisted) refreshAccountOnReturn();
});
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible") refreshAccountOnReturn();
});
window.addEventListener("focus", refreshAccountOnReturn);
document.addEventListener("click", handlePaperSourceClick);
document.addEventListener("click", handleAnchorClick);
window.addEventListener("load", restoreAnchorLocation);
window.addEventListener("hashchange", restoreAnchorLocation);

function bindCourseShell() {
  const toggle = $("courseDrawerToggle");
  const drawer = $("courseDrawer");
  const sidebar = $("courseSidebar");
  const shell = sidebar?.parentElement;
  const topbar = document.querySelector(".topbar");
  if (topbar && window.ResizeObserver) {
    new window.ResizeObserver(() => {
      document.documentElement.style.setProperty("--topbar-height", `${Math.ceil(topbar.getBoundingClientRect().height)}px`);
    }).observe(topbar);
  }

  if (drawer?.showModal && sidebar && shell) {
    toggle?.addEventListener("click", () => {
      if (drawer.open || !courseDrawerViewport?.matches) return;
      drawer.append(sidebar);
      drawer.showModal();
      toggle.setAttribute("aria-expanded", "true");
      syncSidebarPosition();
    });
    $("courseDrawerClose")?.addEventListener("click", closeCourseDrawer);
    drawer.addEventListener("click", event => {
      if (event.target !== drawer) return;
      const rect = drawer.getBoundingClientRect();
      if (event.clientX < rect.left || event.clientX >= rect.right ||
          event.clientY < rect.top || event.clientY >= rect.bottom) closeCourseDrawer();
    });
    drawer.addEventListener("close", () => {
      toggle?.setAttribute("aria-expanded", "false");
      shell.prepend(sidebar);
    });
    courseDrawerViewport?.addEventListener?.("change", event => {
      if (!event.matches) closeCourseDrawer();
    });
  }

  $("sidebarNav")?.addEventListener("click", event => {
    const button = event.target.closest("[data-course-branch-toggle]");
    const branch = button?.closest(".nav-branch");
    if (branch) setSidebarBranch(branch, !branch.classList.contains("is-open"));
  });

  window.addEventListener("scroll", () => {
    if (sidebarScrollFrame) return;
    sidebarScrollFrame = true;
    window.requestAnimationFrame(() => {
      sidebarScrollFrame = false;
      syncSidebarPosition();
    });
  }, { passive: true });
  syncSidebarPosition();
}

function closeCourseDrawer() {
  const drawer = $("courseDrawer");
  if (drawer?.open) drawer.close();
}

function restoreAnchorLocation() {
  if (window.location.hash) scrollToAnchorTarget(window.location.hash, { behavior: "instant", updateHistory: false });
  else syncSidebarPosition();
}

function handleAnchorClick(event) {
  const link = event.target.closest('a[href^="#"]');
  if (event.defaultPrevented || !link || link.classList.contains("paper-source-tag") ||
      event.button > 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
  if (scrollToAnchorTarget(link.hash, { focusTarget: true })) event.preventDefault();
}

function targetFromHash(hash) {
  if (!hash || hash === "#") return null;

  try {
    return document.getElementById(decodeURIComponent(hash.slice(1)));
  } catch {
    return document.getElementById(hash.slice(1));
  }
}

function scrollToAnchorTarget(hash, options = {}) {
  const target = targetFromHash(hash) || archivePaperTarget(hash);
  if (!target) return false;

  if (options.expandSidebar !== false) openSidebarBranch(hash);
  for (let details = target.closest("details"); details; details = details.parentElement?.closest("details")) {
    details.open = true;
  }
  setCurrentNavLink($("sidebarNav")?.querySelectorAll("a[href^='#']"), target, hash);

  if (options.updateHistory !== false && window.location.hash !== hash) window.history.pushState(null, "", hash);
  if (options.focusTarget) {
    closeCourseDrawer();
    const focus = target.matches?.("a, button, input, summary, h1, h2, h3, h4")
      ? target : target.querySelector?.("h1, h2, h3, h4, summary, button") || target;
    if (focus.tabIndex < 0) focus.setAttribute("tabindex", "-1");
    focus.focus?.({ preventScroll: true });
  }
  const top = target.id === "home" ? 0 : target.getBoundingClientRect().top + window.scrollY - anchorScrollOffset();
  const behavior = options.behavior || (reduceMotion?.matches ? "instant" : "smooth");
  window.scrollTo?.({ top: Math.max(0, top), behavior });
  return true;
}

function anchorScrollOffset() {
  const height = document.querySelector(".topbar")?.getBoundingClientRect().height || 56;
  return height + 10;
}

function setSidebarBranch(branch, expanded) {
  branch.classList.toggle("is-open", expanded);
  branch.querySelector(":scope > .nav-branch-row > button")?.setAttribute("aria-expanded", String(expanded));
}

function openSidebarBranch(hash) {
  const link = [...($("sidebarNav")?.querySelectorAll("a[href^='#']") || [])].find(item => item.hash === hash);
  for (let branch = link?.closest(".nav-branch"); branch; branch = branch.parentElement?.closest(".nav-branch")) {
    setSidebarBranch(branch, true);
  }
}

function syncSidebarPosition() {
  const links = $("sidebarNav")?.querySelectorAll("a[href^='#']");
  if (!links?.length) return;
  const currentTop = anchorScrollOffset() + 3;
  let active = links[0];
  let top = -Infinity;
  for (const link of links) {
    const target = targetFromHash(link.hash);
    if (!target?.getClientRects?.().length) continue;
    const position = target.getBoundingClientRect().top;
    if (position >= top && position <= currentTop) {
      active = link;
      top = position;
    }
  }
  setCurrentNavLink(links, null, active.hash);
}

function setCurrentNavLink(links, target, hash) {
  if (!links?.length) return;
  const archive = target?.closest(".archive-after-finder");
  let current = [...links].find(item => item.hash === hash || archive && item.hash === `#${archive.id}`);
  for (let branch = current?.closest(".nav-branch"); branch; branch = branch.parentElement?.closest(".nav-branch")) {
    if (!branch.classList.contains("is-open")) current = branch.querySelector(":scope > .nav-branch-row > a") || current;
  }
  const prior = $("sidebarNav")?.querySelector("[aria-current]");
  if (prior === current) return;
  prior?.removeAttribute("aria-current");
  current?.setAttribute("aria-current", "location");
}

function renderSidebarNav() {
  const nav = $("sidebarNav");
  if (!nav) return;

  nav.innerHTML = `
    <a class="nav-link level-0" href="#home">Home</a>
    <a class="nav-link level-0" href="#question-finder">Question finder</a>
    ${syllabusDisplayGroups.map(sidebarSyllabusGroup).join("")}
  `;
}

function sidebarSyllabusGroup(group) {
  const papers = syllabusPapers(group.syllabusId);
  return `
    <a class="nav-link level-0" href="#${group.targetId}">${group.title}</a>
    ${group.pastPaperArchiveId ? `<a class="nav-link level-1" href="#${group.pastPaperArchiveId}">Past paper archive</a>` : ""}
    ${group.papers.map((paper) => sidebarPaperGroup({ ...paper, syllabusId: group.syllabusId, chapters: papers[paper.paperKey] || [] })).join("")}
  `;
}

function sidebarBranchHeading(targetId, childId, label, level) {
  return `
    <div class="nav-branch-row">
      <a class="nav-link level-${level}" href="#${targetId}">${escapeHtml(label)}</a>
      <button type="button" class="nav-branch-toggle" data-course-branch-toggle aria-expanded="false"
        aria-controls="${childId}" aria-label="Sections under ${escapeHtml(label)}"></button>
    </div>
  `;
}

function sidebarPaperGroup(group) {
  const childrenId = `nav-${group.checklistId}`;
  return `
    <a class="nav-link level-1" href="#${group.paperId}">${group.title}</a>
    <div class="nav-branch checklist-nav-branch">
      ${sidebarBranchHeading(group.checklistId, childrenId, "Checklist", 2)}
      <div class="checklist-nav-children" id="${childrenId}">
        ${group.chapters.map((chapter) => sidebarChapterBranch(chapter, group.syllabusId, group.paperKey)).join("")}
      </div>
    </div>
  `;
}

function sidebarChapterBranch(chapter, syllabusId = defaultSyllabusId, paperKey = "") {
  const id = chapterId(chapter.chapter, syllabusId, paperKey);
  return `
    <div class="nav-branch">
      ${sidebarBranchHeading(id, `nav-${id}`, `${chapter.chapter}. ${chapter.title}`, 3)}
      <div class="checklist-nav-children" id="nav-${id}">
        ${chapter.sections
          .map((section) => `<a class="nav-link level-4" href="#${sectionId(section.code, syllabusId, paperKey)}">${sectionDisplayTitle(section)}</a>`)
          .join("")}
      </div>
    </div>
  `;
}

function displaySectionCode(code) {
  return String(code || "").replace(/^\d{4}-/, "");
}

function sectionDisplayTitle(section) {
  return `${displaySectionCode(section.code)} ${section.title}`.trim();
}

function sectionKnowledgeItems(section) {
  return section.items;
}

function knowledgeSearchIndex() {
  const syllabusEntries = syllabusDisplayGroups.flatMap((group) => {
    const papers = syllabusPapers(group.syllabusId);
    return Object.entries(papers).flatMap(([paper, chapters]) =>
      chapters.flatMap((chapter) =>
        chapter.sections.flatMap((section) => {
          const paperTitle = group.papers.find((item) => item.paperKey === paper)?.title || paper;
          const context = `${group.title} · ${paperTitle} · Chapter ${chapter.chapter}: ${chapter.title}`;
          const sectionTarget = sectionId(section.code, group.syllabusId, paper);
          const sectionEntry = {
            title: sectionDisplayTitle(section),
            context,
            body: `${chapter.title} ${section.title} ${section.items.join(" ")}`,
            targetId: sectionTarget,
            matchType: "section"
          };
          const itemEntries = section.items.map((item, index) => ({
            title: item.split(":")[0],
            context: `${context} · ${sectionDisplayTitle(section)}`,
            body: item,
            targetId: sectionTarget,
            matchType: `knowledge-${index + 1}`
          }));
          return [sectionEntry, ...itemEntries];
        })
      )
    );
  });

  const chapterOneEntries = chapterOneSections.map((section) => ({
    title: section.title,
    context: `Chapter 1 guide · ${section.tag}`,
    body: `${section.summary} ${section.bullets.join(" ")} ${section.terms.join(" ")}`,
    targetId: chapterOneId(section.number),
    matchType: "chapter-guide"
  }));

  const topicEntries = topicBank.map((topic) => ({
    title: topic.name,
    context: "Revision analyzer topic",
    body: `${topic.name} ${topic.keywords.join(" ")} ${topic.focus}`,
    targetId: "igcse-0478",
    matchType: "topic-bank"
  }));

  return [...syllabusEntries, ...chapterOneEntries, ...topicEntries].map((entry) => ({
    ...entry,
    searchText: normaliseSearchText(`${entry.title} ${entry.context} ${entry.body}`),
    tokens: searchTokens(`${entry.title} ${entry.context} ${entry.body}`)
  }));
}

async function renderKnowledgeSearchResults(query) {
  const resultsContainer = $("knowledgeSearchResults");
  const status = $("knowledgeSearchStatus");
  if (!resultsContainer || !status) return [];

  const trimmed = query.trim();
  if (!trimmed) {
    status.textContent = "Type a term to locate any knowledge point.";
    resultsContainer.innerHTML = "";
    return [];
  }

  const matches = mergeKnowledgeMatches(await findKnowledgeMatchesFromApi(trimmed), findKnowledgeMatches(trimmed));
  const exactCount = matches.filter((match) => match.isExact).length;
  status.textContent = exactCount
    ? `${exactCount} exact match${exactCount === 1 ? "" : "es"} found.`
    : matches.length
      ? "No exact match. Showing related knowledge points."
      : "No related knowledge point found.";

  resultsContainer.innerHTML = matches
    .slice(0, 6)
    .map(
      (match, index) => `
      <button class="search-result" type="button" data-search-index="${index}">
        <strong>${highlightSearchTerm(escapeHtml(match.title), trimmed)}</strong>
        <span>${highlightSearchTerm(escapeHtml(match.context), trimmed)}</span>
      </button>
    `
    )
    .join("");

  resultsContainer.querySelectorAll(".search-result").forEach((button) => {
    button.addEventListener("click", () => {
      const match = matches[Number(button.dataset.searchIndex)];
      if (match) locateKnowledgePoint(match, trimmed);
    });
  });

  return matches;
}

function mergeKnowledgeMatches(apiMatches, localMatches) {
  const merged = [];
  const seen = new Set();
  [...(apiMatches || []), ...(localMatches || [])].forEach((match) => {
    const key = `${match.targetId || ""}|${match.title || ""}|${match.context || ""}`;
    if (seen.has(key)) return;
    seen.add(key);
    merged.push(match);
  });
  return merged.sort((a, b) => (b.score || 0) - (a.score || 0) || String(a.title).localeCompare(String(b.title)));
}

async function findKnowledgeMatchesFromApi(query) {
  if (!window.location.protocol.startsWith("http")) return null;
  try {
    const response = await fetch(`/api/search?q=${encodeURIComponent(query)}`);
    if (!response.ok) return null;
    const payload = await response.json();
    return payload.matches;
  } catch {
    return null;
  }
}

function findKnowledgeMatches(query) {
  const normalisedQuery = normaliseSearchText(query);
  const queryTokens = searchTokens(query);
  if (!normalisedQuery || !queryTokens.length) return [];

  return knowledgeSearchIndex()
    .map((entry) => {
      const exactPhrase = entry.searchText.includes(normalisedQuery);
      const tokenScore = queryTokens.reduce((total, token) => {
        if (entry.tokens.includes(token)) return total + 18;
        if (entry.tokens.some((entryToken) => entryToken.includes(token) || token.includes(entryToken))) return total + 11;
        const closest = Math.max(...entry.tokens.map((entryToken) => similarityScore(token, entryToken)), 0);
        return total + closest * 10;
      }, 0);
      const titleBoost = normaliseSearchText(entry.title).includes(normalisedQuery) ? 30 : 0;
      const score = (exactPhrase ? 80 : 0) + titleBoost + tokenScore / queryTokens.length;
      return { ...entry, score, isExact: exactPhrase || titleBoost > 0 };
    })
    .filter((entry) => entry.score >= 6)
    .sort((a, b) => b.score - a.score || a.title.localeCompare(b.title));
}

function exactQuestionFinderId(value) {
  const id = value.toUpperCase();
  if (/^(?:0478|9618)-[MSW]\d{2}-QP-[1-4][1-3]-Q[1-9]\d*(?:-[A-Z0-9]+)*$/.test(id)) return id;
  const slash = id.match(/^(0478|9618)\/([1-4][1-3])\/(F\/M|M\/J|O\/N)\/(?:20)?(\d{2})\s+(Q[1-9]\d*)((?:\s*\([A-Z0-9]+\)|-[A-Z0-9]+)*)$/);
  if (slash) {
    const [, syllabus, component, season, year, question, rawPath] = slash;
    const session = { "F/M": "M", "M/J": "S", "O/N": "W" }[season];
    const leafPath = rawPath.replace(/\s*\(([A-Z0-9]+)\)/g, "-$1");
    return `${syllabus}-${session}${year}-QP-${component}-${question}${leafPath}`;
  }
  const historical = id.match(/^(0478|9618)-20(\d{2})-(FM|MJ|ON)-([1-4][1-3])-(Q[1-9]\d*(?:-[A-Z0-9]+)*)$/);
  if (!historical) return "";
  const [, syllabus, year, season, component, question] = historical;
  const session = { FM: "M", MJ: "S", ON: "W" }[season];
  return `${syllabus}-${session}${year}-QP-${component}-${question}`;
}

async function findExactQuestion(questionId) {
  if (state.auth.loggedIn) {
    try {
      const { question } = await questionApi("/api/question-viewer", { questionId });
      if (!question) return { matches: [] };
      const scope = question.assessmentScopes?.find(part => part.scopeId === questionId || part.questionId === questionId);
      return { matches: [{
        ...question, viewerQuestionId: questionId, isExact: true,
        ...(scope?.prompt && { excerpt: scope.prompt, matchedReference: scope.printedReference, matchedMarks: scope.marks })
      }] };
    } catch (error) {
      if (![401, 403].includes(error.status)) throw error;
    }
  }
  const [syllabus, , , component] = questionId.split("-");
  const syllabusId = syllabus === "9618" ? advancedSyllabusId : defaultSyllabusId;
  const payload = await findQuestionMatchesFromApi(questionId, [syllabusId], [Number(component[0])]);
  return { ...payload, matches: (payload.matches || []).map(match => ({ ...match, viewerQuestionId: questionId })) };
}

function setQuestionFinderLoading(isLoading) {
  questionFinderLoading = isLoading;
  $("questionFinderResults")?.setAttribute("aria-busy", String(isLoading));
  updateQuestionFinderControls();
}

function resetQuestionFinderResults() {
  questionFinderRequest++;
  state.questionMatches = [];
  setQuestionFinderLoading(false);
  const status = $("questionFinderStatus");
  const results = $("questionFinderResults");
  if (status) status.textContent = "Search a topic or question ID in the selected papers.";
  if (results) results.innerHTML = "";
  const reset = $("questionFinderResetScope");
  if (reset) reset.hidden = true;
  const resultsLink = $("questionFinderResultsLink");
  if (resultsLink) resultsLink.hidden = true;
}

function updateQuestionFinderPaperOptions() {
  const paper = $("questionFinderPaper");
  if (!paper) return;
  const selected = selectedQuestionSyllabusIds();
  const igcseOnly = selected.length === 1 && selected[0] === defaultSyllabusId;
  for (const option of Array.from(paper.options || [])) {
    if (Number(option.value) < 3) continue;
    option.hidden = igcseOnly;
    option.disabled = igcseOnly;
  }
  if (igcseOnly && Number(paper.value) >= 3) paper.value = "";
}

function useExactQuestionFinderScope(questionId) {
  const [syllabus, , , component] = questionId.split("-");
  const syllabusId = syllabus === "9618" ? advancedSyllabusId : defaultSyllabusId;
  const paperNumber = component[0];
  const picker = $("questionFinderPaper");
  const selected = selectedQuestionSyllabusIds();
  if (selected.includes(syllabusId) && (!picker?.value || picker.value === paperNumber)) return "";
  document.querySelectorAll(".question-syllabus-input").forEach(input => { input.checked = input.value === syllabusId; });
  updateQuestionFinderPaperOptions();
  if (picker) picker.value = paperNumber;
  return ` Search scope changed to ${syllabus} · Paper ${paperNumber} for this question ID.`;
}

async function renderQuestionFinderResults(query) {
  const resultsContainer = $("questionFinderResults");
  const status = $("questionFinderStatus");
  if (!resultsContainer || !status) return [];
  resetQuestionFinderResults();
  const request = questionFinderRequest;
  const trimmed = query.trim();
  if (!trimmed) return [];

  const exact = exactQuestionFinderId(trimmed);
  const syllabusIds = selectedQuestionSyllabusIds();
  if (!exact && !syllabusIds.length) {
    status.textContent = "Select at least one syllabus.";
    return [];
  }
  const paperNumber = Number($("questionFinderPaper")?.value);
  setQuestionFinderLoading(true);
  status.textContent = "Searching exam questions…";

  let payload;
  try {
    await practiceAccountReady;
    if (request !== questionFinderRequest) return [];
    payload = exact
      ? await findExactQuestion(exact)
      : await findQuestionMatchesFromApi(trimmed, syllabusIds, paperNumber ? [paperNumber] : undefined);
  } catch (error) {
    if (request === questionFinderRequest) {
      setQuestionFinderLoading(false);
      status.textContent = error.status ? error.message : "The question service is unavailable. Try again shortly.";
      if (error.status) await loadQuestionFinderAccess();
    }
    return [];
  }

  if (request !== questionFinderRequest) return [];
  setQuestionFinderLoading(false);
  return displayFinderResults(payload, { exact, trimmed, paperNumber, syllabusIds });
}

function displayFinderResults(payload, { exact, trimmed, paperNumber, syllabusIds }) {
  const status = $("questionFinderStatus");
  const resultsContainer = $("questionFinderResults");
  const matches = sortQuestionMatches((payload.matches || []).filter(match => exact || match.assessmentStatus !== withdrawnStatus));
  if (payload.access) applyFinderAccess(payload.access);
  if (payload.trialConsumed) loadUnlockedQuestions();
  state.questionMatches = matches;
  const scopeNotice = exact && matches.length ? useExactQuestionFinderScope(exact) : "";
  if (matches.length) {
    saveQuestionSearchHistory(trimmed);
    renderQuestionFinderSuggestions();
  }

  status.textContent = matches.length
    ? `${payload.truncated ? "Showing the first " : ""}${matches.length} matching question${matches.length === 1 ? "" : "s"}${payload.truncated ? ". Narrow your topic or choose a paper to see more specific matches" : ""}.${scopeNotice}`
    : "No matching exam questions found.";
  const reset = $("questionFinderResetScope");
  if (reset) reset.hidden = Boolean(matches.length) || (!paperNumber && syllabusIds.length === 2);
  const resultsLink = $("questionFinderResultsLink");
  if (resultsLink) resultsLink.hidden = false;

  resultsContainer.innerHTML = matches.length
    ? questionFinderResultGroups(matches)
    : '<p class="question-empty-state">Try a more specific syllabus term, a question ID, or a different paper.</p>';
  if (payload.recommendations?.length) {
    resultsContainer.insertAdjacentHTML("beforeend", `<section class="question-finder-recommendations">
      <h3>Related suggestions</h3>
      <p>These questions share similar language and may cover a different topic.</p>
      <ul>${payload.recommendations.map(match => `<li><strong>${escapeHtml(match.source || match.id)}</strong> — ${escapeHtml(questionCardSummary(match))}</li>`).join("")}</ul>
    </section>`);
  }
  return matches;
}

function questionFinderResultGroups(matches) {
  const groups = new Map();
  for (const match of matches) {
    const exam = match.id.match(/^((?:0478|9618)-[MSW]\d{2}-QP-[1-4])([1-3])-(Q[1-9]\d*)$/);
    const text = cleanQuestionText(match.question || "").trim();
    const groupKey = exam && text.length >= 120 ? `${exam[1]}-${exam[3]}:${text}` : match.id;
    const group = groups.get(groupKey) || [];
    group.push(match);
    groups.set(groupKey, group);
  }
  return [...groups.values()].map(([first, ...variants]) => questionResultMarkup(first) + (variants.length
    ? `<details class="question-result-variants">
        <summary>${variants.length} more parallel paper variant${variants.length === 1 ? "" : "s"}</summary>
        ${variants.map(questionResultMarkup).join("")}
      </details>`
    : "")).join("");
}

function practiceUserScope() {
  return practiceAccountScope;
}

function practiceProgressForAccount() {
  const scope = practiceUserScope();
  if (!practiceProgress.has(scope)) {
    let stored;
    try {
      if (scope) stored = JSON.parse(localStorage.getItem(`${practiceProgressStorageKey}:${scope}`));
    } catch {}
    practiceProgress.set(scope, new Map(Array.isArray(stored)
      ? stored.filter(entry => Array.isArray(entry) && entry.length === 2 && typeof entry[0] === "string")
      : []));
  }
  return practiceProgress.get(scope);
}

function isQuestionCompleted(questionId) {
  const progress = practiceProgressForAccount().get(questionId);
  return Array.isArray(progress?.scopes) && progress.scopes.length > 0 &&
    Array.isArray(progress.done) && progress.scopes.every(id => progress.done.includes(id));
}

function sortQuestionMatches(matches) {
  return [...matches].sort((a, b) => {
    const completedOrder = Number(isQuestionCompleted(a.id)) - Number(isQuestionCompleted(b.id));
    return completedOrder || 0;
  });
}

function markPracticeScopeCompleted(question, part) {
  const scopes = state.activePracticeParts.filter(item => item.gradingStatus === "BOUND" &&
    practicePolicyStatus(question, item) === "BOUND").map(item => item.scopeId);
  if (!scopes.includes(part.scopeId)) return;
  const progress = practiceProgressForAccount();
  const previous = progress.get(question.id)?.done;
  const done = [...new Set([...(Array.isArray(previous) ? previous : []), part.scopeId])];
  progress.set(question.id, { scopes, done: done.filter(id => scopes.includes(id)) });
  const account = practiceUserScope();
  try {
    if (account) localStorage.setItem(`${practiceProgressStorageKey}:${account}`, JSON.stringify([...progress]));
  } catch {}

  const completed = isQuestionCompleted(question.id);
  for (const card of document.querySelectorAll("[data-question-card]")) {
    if (card.dataset.questionCard !== question.id) continue;
    card.classList.toggle("is-completed", completed);
    const button = card.querySelector(".question-practice-button");
    if (button) button.textContent = completed ? "Review" : "Open question";
    const badge = card.querySelector(".question-complete-badge");
    if (badge && !completed) badge.remove();
    if (!badge && completed) card.querySelector(".question-title-line")?.insertAdjacentHTML("beforeend",
      '<span class="question-complete-badge">Done</span>');
  }
}

async function questionApi(path, body) {
  if (!window.location.protocol.startsWith("http")) throw new Error("Question Finder requires the PaperLens server.");
  const response = await fetch(path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body)
  });
  const payload = await response.json();
  if (!response.ok) {
    const error = new Error(payload.error || payload.message || "Could not complete the question request.");
    error.status = response.status;
    error.payload = payload;
    throw error;
  }
  return payload;
}

async function findQuestionMatchesFromApi(query, syllabusIds, paperNumbers) {
  return questionApi("/api/question-search", { query, syllabusIds, paperNumbers });
}

function selectedQuestionSyllabusIds() {
  return [...document.querySelectorAll(".question-syllabus-input:checked")].map((input) => input.value);
}

function renderQuestionFinderSuggestions() {
  const row = document.querySelector(".topic-suggestion-row");
  const history = $("questionFinderHistory");
  const selected = selectedQuestionSyllabusIds();
  const topics = selected.length === 1 && selected[0] === advancedSyllabusId
    ? ["floating point", "binary search", "logic gates", "SQL", "stack", "pseudocode"]
    : ["lossless compression", "two's complement", "SQL", "trace table", "logic gates", "binary numbers"];
  const button = query => `<button type="button" data-question-suggestion="${escapeHtml(query)}">${escapeHtml(query)}</button>`;
  if (row) row.innerHTML = topics.map(button).join("");

  if (history) {
    const queries = loadQuestionSearchHistory();
    history.hidden = queries.length === 0;
    const row = history.querySelector(".question-history-row");
    if (row) row.innerHTML = queries.map(query => `<span class="question-history-chip">
      ${button(query)}
      <button type="button" data-question-history-remove="${escapeHtml(query)}" aria-label="Remove ${escapeHtml(query)} from recent searches">×</button>
    </span>`).join("");
  }
  updateQuestionFinderControls();
}

function loadQuestionSearchHistory() {
  try {
    const saved = JSON.parse(localStorage.getItem(questionSuggestionHistoryStorageKey) || "[]");
    return Array.isArray(saved) ? saved.filter(query => typeof query === "string" && query.trim()).slice(0, 6) : [];
  } catch {
    return [];
  }
}

function writeQuestionSearchHistory(history) {
  try {
    localStorage.setItem(questionSuggestionHistoryStorageKey, JSON.stringify(history));
  } catch {}
}

function saveQuestionSearchHistory(query) {
  const value = query.trim();
  if (!value) return;
  const history = loadQuestionSearchHistory().filter(saved => saved.toLowerCase() !== value.toLowerCase());
  writeQuestionSearchHistory([value, ...history].slice(0, 6));
}

function updateQuestionFinderControls() {
  const access = state.questionAccess;
  const disabled = questionFinderLoading || Boolean(access?.loggedIn && !access.canSearch);
  const searchButton = $("questionFinderSubmit");
  if (searchButton) searchButton.disabled = disabled;
  document.querySelectorAll("[data-question-suggestion]").forEach(button => { button.disabled = disabled; });
}

async function loadQuestionFinderAccess() {
  if (!window.location.protocol.startsWith("http")) return;
  try {
    const response = await fetch("/api/question-finder/access", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({})
    });
    if (!response.ok) return;
    applyFinderAccess(await response.json());
  } catch {}
}

function applyFinderAccess(access) {
  if (state.auth.loggedIn && !access.loggedIn) {
    accountRequest++;
    discardFinderReturn();
    acceptAccount(null, access);
  } else renderQuestionFinderAccess(access);
}

function renderQuestionFinderAccess(access) {
  state.questionAccess = access;
  const bar = $("questionFinderAccessBar");
  const title = $("questionFinderAccessTitle");
  const detail = $("questionFinderAccessDetail");
  const loginLink = $("questionFinderLoginLink");
  const section = $("question-finder");
  const searchLocked = Boolean(access.loggedIn && !access.canSearch);

  bar?.classList.toggle("has-full-access", Boolean(access.purchased));
  bar?.classList.toggle("is-exhausted", Boolean(access.loggedIn && !access.purchased && access.remaining === 0));
  section?.classList.toggle("is-search-locked", searchLocked);

  if (!access.loggedIn) {
    if (title) title.textContent = "Search as a guest";
    if (detail) detail.textContent = "Log in or sign up to open questions. Two successful searches are included.";
  } else if (access.purchased) {
    if (title) title.textContent = "Full Question Finder access";
    if (detail) detail.textContent = "Unlimited syllabus searches, previews, and answer practice.";
  } else if (access.remaining > 0) {
    if (title) title.textContent = `${access.remaining} free search${access.remaining === 1 ? "" : "es"} remaining`;
    if (detail) detail.textContent = "A search is counted only when at least one question is shown.";
  } else {
    if (title) title.textContent = "Free searches complete";
    if (detail) detail.textContent = "You can still open questions from your two searches.";
    const unlocked = $("questionFinderUnlocked");
    if (unlocked && bar && !bar.dataset.openedHistory) {
      unlocked.open = true;
      bar.dataset.openedHistory = "true";
    }
  }

  if (loginLink) loginLink.hidden = Boolean(access.loggedIn);
  if (!access.loggedIn && bar) delete bar.dataset.openedHistory;
  updateQuestionFinderControls();
}

async function loadUnlockedQuestions() {
  if (!state.auth.user?.id) return;
  const request = ++unlockedQuestionsRequest;
  try {
    const response = await fetch("/api/question-finder/unlocked", { cache: "no-store" });
    if (request !== unlockedQuestionsRequest) return;
    if (response.status === 401) {
      renderUnlockedQuestions([]);
      return;
    }
    if (response.ok) {
      const payload = await response.json();
      if (request === unlockedQuestionsRequest) renderUnlockedQuestions(payload.matches || []);
    }
  } catch {}
}

function renderUnlockedQuestions(matches) {
  const panel = $("questionFinderUnlocked");
  const list = $("questionFinderUnlockedList");
  if (!panel || !list) return;
  panel.hidden = !matches.length;
  if (!matches.length && !state.questionAccess?.loggedIn) panel.open = false;
  const count = $("questionFinderUnlockedCount");
  if (count) count.textContent = matches.length ? ` · ${matches.length}` : "";
  list.innerHTML = matches.map(match => `
    <li>
      <div><strong>${escapeHtml(match.source || match.id)}</strong><p>${escapeHtml(questionCardSummary(match))}</p></div>
      <button class="question-practice-button" type="button" data-question-practice-id="${escapeHtml(match.id)}"
        aria-label="${escapeHtml(`Open ${match.source || match.id}`)}">Open</button>
    </li>
  `).join("");
}

function rootFinderQuestionId(scopeId) {
  return String(scopeId || "").match(/^(?:0478|9618)-[MSW]\d{2}-QP-[1-4][1-3]-Q[1-9]\d*/)?.[0] || "";
}

function saveFinderReturn(scopeId) {
  const questionId = rootFinderQuestionId(scopeId);
  const input = $("questionFinderInput");
  const query = input?.value.trim() || scopeId;
  if (!questionId || exactQuestionFinderId(scopeId) !== scopeId || query.length > 500) return;
  const intent = {
    version: 1, createdAt: Date.now(), returnTo: finderReturnPath,
    query, syllabusIds: selectedQuestionSyllabusIds(), paper: $("questionFinderPaper")?.value || "",
    questionId, scopeId, cardTop: practiceReturnTop,
  };
  try {
    sessionStorage.setItem(finderReturnKey, JSON.stringify(intent));
  } catch {}
}

function discardFinderReturn() {
  try {
    sessionStorage.removeItem(finderReturnKey);
  } catch {}
}

function readFinderReturn() {
  let intent;
  try {
    intent = JSON.parse(sessionStorage.getItem(finderReturnKey) || "null");
  } catch {}
  discardFinderReturn();
  if (!intent || intent.version !== 1 || intent.returnTo !== finderReturnPath ||
      typeof intent.query !== "string" || !intent.query.trim() || intent.query.length > 500 ||
      !Array.isArray(intent.syllabusIds) || !intent.syllabusIds.length ||
      intent.syllabusIds.some(id => ![defaultSyllabusId, advancedSyllabusId].includes(id)) ||
      !["", "1", "2", "3", "4"].includes(intent.paper) ||
      typeof intent.scopeId !== "string" || exactQuestionFinderId(intent.scopeId) !== intent.scopeId ||
      rootFinderQuestionId(intent.scopeId) !== intent.questionId) return null;
  const age = typeof intent.createdAt === "number" ? Date.now() - intent.createdAt : NaN;
  return { ...intent, expired: !Number.isFinite(age) || age < 0 || age >= finderReturnMaxAge };
}

async function restoreFinderReturn() {
  if (!state.auth.loggedIn || window.location.hash !== "#question-finder") return;
  const intent = readFinderReturn();
  const input = $("questionFinderInput");
  const status = $("questionFinderStatus");
  if (!intent || !input || !status) return;
  input.value = intent.query;
  document.querySelectorAll(".question-syllabus-input").forEach(choice => {
    choice.checked = intent.syllabusIds.includes(choice.value);
  });
  const picker = $("questionFinderPaper");
  if (picker) picker.value = intent.paper;
  updateQuestionFinderPaperOptions();
  renderQuestionFinderSuggestions();
  if (intent.expired) {
    status.textContent = "Your return link expired. Your search is ready to run again.";
    input.focus({ preventScroll: true });
    return;
  }

  resetQuestionFinderResults();
  const request = questionFinderRequest;
  const opening = practiceOpenRequest;
  const returning = () => request === questionFinderRequest && opening === practiceOpenRequest &&
    window.location.hash === "#question-finder";
  setQuestionFinderLoading(true);
  status.textContent = "Restoring your questions…";
  try {
    const paperNumber = Number(picker?.value);
    const payload = await questionApi("/api/question-finder/resume", {
      query: intent.query, syllabusIds: intent.syllabusIds,
      paperNumbers: paperNumber ? [paperNumber] : undefined, questionId: intent.scopeId
    });
    if (request !== questionFinderRequest) return;
    setQuestionFinderLoading(false);
    if (!returning()) {
      status.textContent = "Your search is ready to run.";
      return;
    }
    const matches = displayFinderResults(payload, {
      exact: exactQuestionFinderId(intent.query), trimmed: intent.query, paperNumber, syllabusIds: intent.syllabusIds
    });
    if (!matches.some(match => match.id === intent.questionId)) {
      status.textContent = "This question is no longer available from your search.";
      return;
    }
    const trigger = [...$("questionFinderResults").querySelectorAll("[data-question-card]")].find(card =>
      card.dataset.questionCard === intent.questionId)?.querySelector("[data-question-practice-id]");
    if (trigger) {
      const variants = trigger.closest("details");
      if (variants) variants.open = true;
      const top = Math.min(Math.max(0, Number(intent.cardTop) || 0), (window.innerHeight || 0) / 2);
      window.scrollBy?.({ top: trigger.getBoundingClientRect().top - top, behavior: "instant" });
    }
    await openPracticeQuestion(intent.scopeId, trigger || input);
  } catch (error) {
    if (request !== questionFinderRequest) return;
    setQuestionFinderLoading(false);
    if (!returning()) {
      status.textContent = "Your search is ready to run.";
      return;
    }
    status.textContent = error.status === 402 || error.status === 403
      ? "This question is outside your unlocked searches. You can still reopen questions from your trial history."
      : "Could not restore your question. Your search is ready to run again.";
    input.focus({ preventScroll: true });
  }
}

function questionCardSourceText(match) {
  const partPrompt = Array.isArray(match.parts) && match.parts.length ? match.parts[0].prompt : "";
  return cleanQuestionText(match.excerpt || partPrompt || match.question || match.knowledge || "");
}

function questionCardTitle(match) {
  const question = match.ref || match.id.split("-").find(part => /^Q[0-9]+$/.test(part)) || match.id;
  const leaf = match.matchedReference;
  if (!leaf) return question;
  if (leaf.startsWith("(")) return `${question}${leaf}`;
  return /^\d+/.test(leaf) ? `Q${leaf}` : leaf;
}

function questionCardSummary(match) {
  const text = questionCardSourceText(match);
  if (text.length <= 190) return text;
  const trimmed = text.slice(0, 187).replace(/\s+\S*$/, "").trim();
  return `${trimmed || text.slice(0, 187).trim()}...`;
}

function safeOfficialPdfUrl(reference, page) {
  const url = String(reference?.url || "").split("#", 1)[0];
  if (!/^\/textbook_syllabus\/pastpaper\/[^?#\\]+\.pdf$/i.test(url)) return "";
  try {
    if (decodeURIComponent(url).split(/[\\/]/).includes("..")) return "";
  } catch {
    return "";
  }
  const number = Number(page || reference?.pageStart || reference?.pages?.[0]);
  return Number.isInteger(number) && number > 0 ? `${url}#page=${number}` : url;
}

function officialPageLinks(reference, pages, label) {
  const validPages = [...new Set((pages || []).map(Number).filter(page => Number.isInteger(page) && page > 0))];
  if (!validPages.length) {
    const url = safeOfficialPdfUrl(reference);
    return url ? `<a href="${escapeHtml(url)}">${escapeHtml(label)}</a>` : "";
  }
  return validPages.map(page => {
    const url = safeOfficialPdfUrl(reference, page);
    const caption = `${label} · PDF p. ${page}`;
    return url ? `<a href="${escapeHtml(url)}">${escapeHtml(caption)}</a>` : escapeHtml(caption);
  }).join(" · ");
}

function questionRichText(text, runs) {
  if (!Array.isArray(runs) || runs.map(run => run.text).join("") !== String(text ?? "")) return escapeHtml(text ?? "");
  return runs.map(run => {
    let html = escapeHtml(run.text);
    if (run.bold) html = `<strong>${html}</strong>`;
    if (run.italic) html = `<em>${html}</em>`;
    if (run.underline) html = `<u>${html}</u>`;
    if (run.code) html = `<code>${html}</code>`;
    return html;
  }).join("");
}

function layoutCellStyle(cell) {
  const align = cell.textAlign || cell.align;
  const fill = cell.fill;
  const rules = [
    ["left", "center", "right"].includes(align) && `text-align:${align}`,
    ["top", "middle", "bottom"].includes(cell.verticalAlign) && `vertical-align:${cell.verticalAlign}`,
    Array.isArray(fill) && fill.length === 3 && fill.every(x => Number.isFinite(x) && x >= 0 && x <= 1)
      && `background-color:rgb(${fill.map(x => Math.round(x * 255)).join(",")})`
  ].filter(Boolean);
  return rules.length ? ` style="${rules.join(";")}"` : "";
}

const practiceDrafts = new Map();
let practiceSourceFields = new Map();
let practiceHasCode = false;

function practiceDraftKey() {
  const question = state.activePracticeQuestion;
  const part = activePracticePart();
  if (!question || !part) return null;
  const user = practiceUserScope();
  return {
    key: "paperlens.practiceDraft.v1:" + JSON.stringify([user, question.id, part.scopeId, state.activePracticeMode]),
    persist: user !== null
  };
}

function loadPracticeDraft(draftKey) {
  const empty = { answer: "", keywords: [], fields: {} };
  if (!draftKey) return empty;
  const { key, persist } = draftKey;
  if (practiceDrafts.has(key)) return practiceDrafts.get(key);
  let draft = empty;
  if (persist) {
    try {
      const saved = JSON.parse(sessionStorage.getItem(key) || "null");
      if (saved && typeof saved.answer === "string" && Array.isArray(saved.keywords) && saved.fields
          && typeof saved.fields === "object" && !Array.isArray(saved.fields)) {
        draft = saved;
      }
    } catch {}
  }
  practiceDrafts.set(key, draft);
  return draft;
}

function syncPracticeDraftInputs() {
  const draft = loadPracticeDraft(practiceDraftKey());
  const disableSources = state.activePracticeMode === "template" || $("practiceAnswerFields")?.disabled;
  const answer = $("practiceAnswer");
  if (answer) answer.value = draft.answer;
  document.querySelectorAll("[data-practice-field]").forEach(input => {
    const value = draft.fields[input.dataset.practiceField];
    input.value = typeof value === "string" ? value : "";
    input.disabled = Boolean(disableSources);
  });
  document.querySelectorAll("[data-keyword-input]").forEach(input => {
    const value = draft.keywords[Number(input.dataset.keywordInput)];
    input.value = typeof value === "string" ? value : "";
  });
}

function bindPracticeDraftInputs() {
  $("practiceModal")?.addEventListener("input", ({ target }) => {
    const draftKey = practiceDraftKey();
    if (!draftKey || target.disabled) return;
    const { key, persist } = draftKey;
    const draft = loadPracticeDraft(draftKey);
    const fieldKey = target.dataset?.practiceField;
    const keywordIndex = Number(target.dataset?.keywordInput);
    if (target.id === "practiceAnswer") {
      draft.answer = target.value;
    } else if (Number.isInteger(keywordIndex) && keywordIndex >= 0 && keywordIndex < state.activeTemplateKeywords.length) {
      draft.keywords[keywordIndex] = target.value;
    } else if (practiceSourceFields.has(fieldKey)) {
      draft.fields[fieldKey] = target.value;
      document.querySelectorAll("[data-practice-field]").forEach(input => {
        if (input !== target && input.dataset.practiceField === fieldKey) input.value = target.value;
      });
    } else {
      return;
    }
    if (persist) {
      try {
        sessionStorage.setItem(key, JSON.stringify(draft));
      } catch {}
    }
  });
}

function practiceInputMarkup(field, className) {
  return `<input type="text" class="${className}" aria-label="${escapeHtml(field.label)}" data-practice-field="${escapeHtml(field.key)}" autocomplete="off" spellcheck="false">`;
}

function renderPracticeStructuredFields() {
  const panel = $("practiceStructuredFields");
  if (!panel) return;
  const fields = [...practiceSourceFields.values()];
  if ($("practiceAnswerFields")?.disabled || state.activePracticeMode === "template" || !fields.length) {
    panel.hidden = true;
    panel.innerHTML = "";
    return;
  }
  panel.hidden = false;
  panel.innerHTML = `
    <details>
      <summary>Review your entries (${fields.length})</summary>
      <div class="practice-structured-grid">${fields.map(field => `
        <label>${escapeHtml(field.label)}${practiceInputMarkup(field, "practice-structured-input")}</label>`).join("")}</div>
    </details>`;
}

function nativeTableMarkup(rows, cellBody, { scrollLabel } = {}) {
  if (!Array.isArray(rows) || !rows.length) return "";
  return `<div class="practice-table-scroll"${scrollLabel ? ` tabindex="0" role="region" aria-label="${escapeHtml(scrollLabel)}"` : ""}><table class="practice-native-table"><tbody>${rows.map(row => {
    const cells = Array.isArray(row) ? row : row.cells || [];
    return `<tr>${cells.map(cell => {
      const role = cell.role;
      const rowHeader = role === "ROW_LABEL" || cell.rowHeader;
      const columnHeader = role === "COLUMN_HEADER" || (row.isHeader ?? row.rowIndex === 0) || cell.isHeader;
      const tag = rowHeader || columnHeader ? "th" : "td";
      const integerSpan = value => Number.isInteger(value) && value > 0 ? value : 1;
      const classes = [
        (cell.borderless || ["ROW_LABEL", "ROW_SCORE", "COLUMN_HEADER"].includes(role)) && "practice-cell-outside",
        cell.crossed && "practice-cell-crossed",
        cell.editable && "practice-cell-editable"
      ].filter(Boolean).join(" ");
      const scope = rowHeader ? ' scope="row"' : columnHeader ? ' scope="col"' : "";
      return `<${tag}${scope} class="${classes}" rowspan="${integerSpan(cell.rowSpan)}" colspan="${integerSpan(cell.colSpan)}"${layoutCellStyle(cell)}>${cellBody(cell, { rowHeader, columnHeader })}</${tag}>`;
    }).join("")}</tr>`;
  }).join("")}</tbody></table></div>`;
}

function practiceCodeMarkup(lines, text = "", slotInput = null, renderBoundPart = null) {
  if (!lines?.length) return text ? `<pre class="practice-code"><code>${escapeHtml(text)}</code></pre>` : "";
  return `<pre class="practice-code" tabindex="0" role="region" aria-label="Printed code"><code>${lines.map(line => {
    const source = String(line.text ?? "");
    const printLabel = /^\d+$/.test(String(line.printedLineNumber ?? ""))
      ? source.match(/^\s*((?:\d|O)\d)\s+(.*)$/) : null;
    const columns = Number.isInteger(line.indentColumns) ? line.indentColumns
      : Number.isInteger(line.indentLevel) ? 2 * line.indentLevel : null;
    const hasIndent = Number.isFinite(line.indentPdfPoints) || columns !== null;
    const indentation = columns === null
      ? `${Math.min(144, Math.max(0, Number(line.indentPdfPoints) || 0))}pt`
      : `${Math.max(0, columns)}ch`;
    const body = printLabel ? printLabel[2] : hasIndent ? source.trimStart() : source;
    const slots = new Map((line.slotIds || []).filter(id => /^PSEUDOCODE_SLOT_\d+$/.test(id))
      .map(id => [id.replace(/^PSEUDOCODE_SLOT_(\d+)$/, "[BLANK_$1]"), id]));
    const parts = body.split(/(\[BLANK_\d+\])/);
    const html = renderBoundPart && line.parts?.length ? line.parts.map(renderBoundPart).join("")
      : parts.map(part => slots.has(part) && parts.filter(value => value === part).length === 1
        ? slotInput?.(slots.get(part)) || '<span class="practice-code-slot" aria-label="Printed answer blank">…</span>'
        : parts.length === 1 ? questionRichText(part, line.runs) : escapeHtml(part)).join("");
    return `<span class="practice-code-row">${printLabel ? `<span class="practice-code-number">${escapeHtml(printLabel[1])}</span>` : ""}<span style="padding-inline-start:${indentation}">${html}</span></span>`;
  }).join("")}</code></pre>`;
}

function practiceFlowOwner(item, node = null) {
  return item.leafId || item.canonicalOwnerId || node?.ownerQuestionId;
}

function practiceGroupPreface(items, scopeId, questionId, scopes, nodes, qpPages) {
  const groupLabel = item => item?.hierarchyPath?.slice(0, -1).map(part => `(${part})`).join("").toLowerCase();
  const label = groupLabel(scopes.find(item => item.questionId === scopeId));
  const headingIndex = items.findIndex(item => item.type === "heading" && item.leafId === scopeId);
  if (!label || headingIndex < 0 ||
      headingIndex !== items.findLastIndex(item => item.type === "heading" && item.leafId === scopeId)) return new Set();
  const groupIndex = items.slice(0, headingIndex).findLastIndex(item => item.type === "groupHeading");
  const group = items[groupIndex];
  const boundPage = item => item.page === undefined || qpPages.includes(item.page);
  if (group?.label?.toLowerCase().replace(/\s+/g, "") !== label || !boundPage(group)) return new Set();
  const groupMembers = new Set(scopes.filter(item => groupLabel(item) === label).map(item => item.questionId));
  const preceding = items.slice(groupIndex + 1, headingIndex + 1);
  const headings = preceding.filter(item => item.type === "heading");
  if (!headings.every(item => groupMembers.has(item.leafId) && boundPage(item))) return new Set();

  // A printed group introduction can be stored against the first child.
  // Include its source structures as shared, read-only context for siblings.
  const first = headings[0];
  const preface = preceding.slice(0, preceding.indexOf(first)).filter(item => {
    const owner = practiceFlowOwner(item, nodes.get(item.nodeId));
    return ["text", "list", "table", "figure", "code", "arithmetic", "scalarGroup"].includes(item.type) &&
      item.scope !== "leaf" && (!owner || owner === questionId || owner === first.leafId) && boundPage(item);
  });
  return new Set(preface);
}

function practiceScopedFlow(items, scopeId, questionId, nodes, showFullQuestion, groupPreface) {
  if (showFullQuestion || !scopeId || scopeId === questionId) return items;
  const active = items.some(item => practiceFlowOwner(item, nodes.get(item.nodeId)) === scopeId);
  if (!active) return [];
  const parentScope = id => id?.slice(0, id.lastIndexOf("-"));
  let inQuestionContext = true;
  return items.filter(item => {
    const owner = practiceFlowOwner(item, nodes.get(item.nodeId));
    if (item.type === "groupHeading") {
      inQuestionContext = false;
      const marker = /^\(([a-z])\)$/i.exec(item.label || "")?.[1].toUpperCase();
      return Boolean(marker && scopeId.startsWith(`${questionId}-${marker}-`));
    }
    if (owner && owner !== questionId) inQuestionContext = false;
    return owner === scopeId || groupPreface.has(item) || (
      item.type !== "response" && item.type !== "inlineResponse"
      && ((inQuestionContext && (!owner || owner === questionId))
        || (item.scope === "sharedContext" && owner && parentScope(owner) === parentScope(scopeId)))
    );
  });
}

function canonicalQuestionMarkup(question, { scope = null, fullQuestion = true } = {}) {
  practiceSourceFields = new Map();
  practiceHasCode = Boolean(scope?.markSchemeEntries?.some(entry =>
    entry.parts?.some(part => part.blocks?.some(block => block.type === "PSEUDOCODE"))));
  const root = question.assessmentScopes?.find(scope => scope.kind === "QUESTION");
  const flow = question.renderingContract?.renderedFlow || root?.renderedFlow;
  if (!flow?.question?.length) return "";
  const scopes = question.assessmentScopes || [];
  const nodes = new Map([
    ...scopes.flatMap(scope => scope.semanticNodes || []),
    ...(question.renderingContract?.structures || [])
  ].map(node => [node.nodeId, node]));
  const questionId = root?.questionId || question.id;
  const scopeId = scope?.scopeId;
  const groupPreface = practiceGroupPreface(flow.question, scopeId, questionId, scopes, nodes,
    question.sourceReferences?.questionPaper?.pages || []);
  const policy = practicePolicyStatus(question, scope);
  const canEdit = scopeId && policy !== withdrawnStatus && policy !== visualSchemeStatus;
  const addField = (type, id, label, className) => {
    const key = JSON.stringify([type, id]);
    if (practiceSourceFields.has(key)) return "";
    const index = practiceSourceFields.size + 1;
    const field = { key, type, label: label || (type === "line" ? "Answer line " : "Blank ") + index };
    practiceSourceFields.set(key, field);
    return practiceInputMarkup(field, className);
  };
  const qp = question.sourceReferences?.questionPaper;
  let tableNumber = 0;
  const render = (item, inline = false, canOwn = true) => {
    const node = nodes.get(item.nodeId);
    const owner = practiceFlowOwner(item, node);
    const active = scopeId && owner === scopeId;
    const editable = Boolean(canEdit && canOwn && active && item.scope !== "sharedContext" && !groupPreface.has(item)
      && (!item.canonicalOwnerId || item.canonicalOwnerId === scopeId)
      && (!node?.ownerQuestionId || node.ownerQuestionId === scopeId));
    if (active && (item.type === "code" || item.type === "codeEditor" || item.runs?.some(run => run.code))) {
      practiceHasCode = true;
    }
    const page = item.page || node?.sourcePageNumber || node?.sourcePageNumbers?.[0];
    const figureUrl = node?.visualAssetUrl;
    const qpLink = officialPageLinks(qp, page ? [page] : [], "Question paper");
    const figure = /^\/api\/question-figure\?[^#]+$/.test(figureUrl || "")
      ? `<img src="${escapeHtml(figureUrl)}" alt="Original question figure${page ? ` on PDF page ${escapeHtml(page)}` : ""}" loading="lazy">` : "";
    const label = escapeHtml(item.label ?? "");
    switch (item.type) {
      case "heading":
        return `<h3 class="practice-flow-heading" data-practice-flow-part="${escapeHtml(item.leafId || "")}">${label}${Number.isFinite(item.marks) ? ` <small>[${item.marks}]</small>` : ""}</h3>`;
      case "groupHeading":
        return `<h3 class="practice-flow-heading">${label}</h3>`;
      case "text": {
        const tag = inline ? "span" : "p";
        const align = item.textAlign === "center" ? ' class="practice-centered"' : "";
        const indent = Number.isFinite(item.indentRatio) && item.indentRatio > 0
          ? ` style="padding-inline-start:${Math.min(50, item.indentRatio * 100)}%"` : "";
        const content = item.boxedValue
          ? `${escapeHtml(item.boxedValue.label)} <span class="practice-boxed-value">${escapeHtml(item.boxedValue.value)}</span>`
          : questionRichText(item.text, item.runs);
        return `<${tag}${align}${indent}>${content}</${tag}>`;
      }
      case "scalarGroup":
        return `<div class="practice-flow-inline">${(item.parts || []).map(part => render(part, true, false)).join("")}</div>`;
      case "inlineResponse": {
        const scroll = (item.parts || []).some(part => part.type === "response" && part.purpose !== "working_space");
        const attrs = scroll ? ' tabindex="0" role="region" aria-label="Printed line and answer"' : "";
        const classes = scroll ? "practice-flow-inline practice-inline-scroll" : "practice-flow-inline";
        return `<div class="${classes}"${attrs}>${(item.parts || []).map(part => render(part, true, editable)).join("")}</div>`;
      }
      case "list":
        return `<ul>${(item.items || []).map(row => `<li>${questionRichText(row.text, row.runs)}</li>`).join("")}</ul>`;
      case "code":
        return practiceCodeMarkup(item.lines, item.text, editable
          ? id => addField("blank", [item.nodeId || scopeId, id], null, "practice-inline-input practice-code-slot") : null,
        part => render(part, true, editable));
      case "codeEditor":
        return practiceCodeMarkup(node?.orderedLines, node?.text, editable && node?.nodeId
          ? id => addField("blank", [node.nodeId, id], null, "practice-inline-input practice-code-slot") : null);
      case "table": {
        const allowCells = editable && node?.ownerQuestionId === scopeId && node?.responseAreaId;
        const tableIndex = allowCells ? ++tableNumber : null;
        return nativeTableMarkup(node?.rows, (cell, { rowHeader, columnHeader }) => {
          if (allowCells && cell.editable === true && !rowHeader && !columnHeader
              && !String(cell.text ?? "").trim() && !cell.sourceSpanIds?.length
              && Number.isInteger(cell.rowIndex) && Number.isInteger(cell.columnIndex)) {
            const column = cell.columnIndex + 1;
            const header = node.rows[0]?.cells?.find(headerCell => headerCell.columnIndex === cell.columnIndex)?.text;
            const label = `Table ${tableIndex}, row ${cell.rowIndex + 1}, column ${column}${header ? ` (${header})` : ""}`;
            const input = addField("cell", [node.nodeId, cell.rowIndex, cell.columnIndex], label, "practice-grid-input");
            if (input) return input;
          }
          return questionRichText(cell.text, cell.runs);
        }, { scrollLabel: "Question table" });
      }
      case "figure":
        return `<figure>${figure}<figcaption>${qpLink}</figcaption></figure>`;
      case "arithmetic":
        return node ? `<div class="practice-arithmetic"><div>${escapeHtml(node.operandA ?? node.leftOperand ?? "")}</div><div>${escapeHtml(node.operator ?? "")} ${escapeHtml(node.operandB ?? node.rightOperand ?? "")}</div></div>` : "";
      case "response": {
        if (item.responseType === "visual_response_area") {
          return `<figure class="practice-drawing-answer">${figure}<figcaption>Drawing area${qpLink ? ` · ${qpLink}` : ""}</figcaption></figure>`;
        }
        if (editable && item.purpose !== "working_space" && item.areaId?.startsWith(`${scopeId}::`)
            && ["answer_line", "inline_blank", "structured_response_field"].includes(item.responseType)) {
          const type = inline || item.responseType !== "answer_line" ? "blank" : "line";
          const input = addField(type, item.areaId, null, "practice-inline-input practice-printed-blank");
          if (input) return input;
        }
        return `<span class="practice-printed-blank" aria-label="Printed answer space">${label}</span>`;
      }
      default:
        return "";
    }
  };
  const show = (items, canOwn = true) => {
    const blocks = [];
    for (const item of items || []) {
      const working = item.purpose === "working_space";
      const previous = blocks.at(-1);
      if (working && previous?.working) previous.html += render(item, false, canOwn);
      else blocks.push({ working, html: render(item, false, canOwn) });
    }
    return blocks.map(block => block.working
      ? `<details><summary>Working space</summary>${block.html}</details>` : block.html).join("");
  };
  const preRelease = flow.preRelease?.length
    ? `<details><summary>Original pre-release material</summary>${show(flow.preRelease, false)}</details>` : "";
  return preRelease + show(practiceScopedFlow(flow.question, scopeId, questionId, nodes, fullQuestion, groupPreface));
}

function markSchemeLine(line) {
  const text = String(line.text ?? "");
  const excluded = new Set((line.displayExclusions || []).map(item => item.spanIndex));
  let html = "";
  let cursor = 0;
  for (const span of line.sourceSpans || []) {
    const spanText = String(span.text ?? "").trimEnd();
    if (!spanText) continue;
    const start = text.indexOf(spanText, cursor);
    if (start < 0) continue;
    html += escapeHtml(text.slice(cursor, start));
    cursor = start + spanText.length;
    if (excluded.has(span.spanIndex)) continue;
    const ranges = span.underlineRanges || [];
    let marked = "";
    let pos = 0;
    for (const range of ranges) {
      const from = Math.max(pos, range.charStart - span.charStart);
      const to = Math.min(spanText.length, range.charEnd - span.charStart);
      if (!(to > from)) continue;
      marked += escapeHtml(spanText.slice(pos, from)) + `<u>${escapeHtml(spanText.slice(from, to))}</u>`;
      pos = to;
    }
    marked += escapeHtml(spanText.slice(pos));
    if (/\p{L}|\p{N}/u.test(spanText)) {
      if (span.flags & 8 || /courier|consolas|mono/i.test(span.font || "")) marked = `<code>${marked}</code>`;
      if (span.flags & 16) marked = `<strong>${marked}</strong>`;
    }
    if (span.flags & 2) marked = `<em>${marked}</em>`;
    if (span.underline) marked = `<u>${marked}</u>`;
    html += marked;
  }
  return html + escapeHtml(text.slice(cursor));
}

function sourceBoxContains(outer, inner) {
  return Array.isArray(outer) && Array.isArray(inner) && outer.length === 4 && inner.length === 4
    && inner[0] >= outer[0] && inner[1] >= outer[1] && inner[2] <= outer[2] && inner[3] <= outer[3];
}

function markSchemeSoftWrap(previous, current, paragraph, answer) {
  if (![previous.bbox, current.bbox, paragraph, answer].every(box => Array.isArray(box) && box.length === 4)) return false;
  const left = previous.text.trim();
  const right = current.text.trim();
  const newItem = /^(?:[•●▪◦]|(?:\(?[a-z0-9]+[.)]|(?:MP|R)\d+\b)\s+)/i;
  if (!left || !right || newItem.test(left) || newItem.test(right) || /[.!?:;]["'”’)\]]*$/.test(left)
      || previous.displayExclusions?.length || current.displayExclusions?.length) return false;
  const [x0, y0, x1, y1] = previous.bbox;
  const [nextX0, nextY0, nextX1] = current.bbox;
  const gap = nextY0 - y1;
  if (gap < -2.5 || gap >= 8 || Math.abs(x0 - nextX0) > 4 || nextY0 <= y0) return false;
  const word = right.split(/\s/, 1)[0];
  const firstSpan = current.sourceSpans?.find(span => span.text.trim());
  const sampleWidth = firstSpan ? firstSpan.bbox[2] - firstSpan.bbox[0] : nextX1 - nextX0;
  const sampleLength = firstSpan?.text.length || right.length;
  const wordWidth = sampleWidth * word.length / sampleLength;
  const rightEdge = Math.min(paragraph[2], answer[2]);
  return x1 - x0 >= Math.max(110, .75 * (answer[2] - answer[0]), .80 * (rightEdge - x0))
    && x1 + 2 + wordWidth >= rightEdge
    && (/^[\p{Ll}),\]]/u.test(right) || left.split("(").length > left.split(")").length
      || /\b(?:or|and|of|in|to|with|for|the|by|such as)$/.test(left));
}

function markSchemeParagraph(lines, paragraph, answer) {
  const groups = [];
  for (const line of lines) {
    const previous = groups.at(-1);
    if (previous && markSchemeSoftWrap(previous.at(-1), line, paragraph, answer)) previous.push(line);
    else groups.push([line]);
  }
  return groups.map(group => `<p>${group.map(line => markSchemeLine(line).trim()).join(" ")}</p>`).join("");
}

function markSchemeBlocksMarkup(part, source) {
  const blocks = part.blocks || [];
  const figures = blocks.filter(block => block.type === "FIGURE");
  const insideFigure = line => line.sourceSpans?.length && figures.filter(figure =>
    sourceBoxContains(figure.bbox, line.bbox) && line.sourceSpans.every(span => sourceBoxContains(figure.bbox, span.bbox))).length === 1;
  const nativeLines = lines => (lines || []).map(markSchemeLine).join("<br>");
  const markup = blocks.map(block => {
    switch (block.type) {
      case "TABLE":
        return nativeTableMarkup(block.rows, cell => cell.role === "ROW_LABEL" && cell.logicalText
          ? escapeHtml(cell.logicalText) : cell.lines?.length ? nativeLines(cell.lines) : escapeHtml(cell.text ?? ""));
      case "PSEUDOCODE":
        return practiceCodeMarkup(block.lines);
      case "LIST": {
        const items = [];
        for (const line of block.lines || []) {
          const text = markSchemeLine(line);
          if (!line.startsItem && items.length) items[items.length - 1] += `<br>${text}`;
          else items.push(text);
        }
        return `<ul>${items.map(item => `<li>${item}</li>`).join("")}</ul>`;
      }
      case "PARAGRAPH": {
        return markSchemeParagraph((block.lines || []).filter(line => !insideFigure(line)), block.bbox, part.answerBbox);
      }
      case "FIGURE": {
        const image = /^\/api\/question-figure\?[^#]+$/.test(block.visualAssetUrl || "")
          ? `<img src="${escapeHtml(block.visualAssetUrl)}" alt="Original scoring figure on PDF page ${escapeHtml(part.page)}" loading="lazy">` : "";
        return `<figure>${image}<figcaption>${officialPageLinks(source, [part.page], "Official scoring figure")}</figcaption></figure>`;
      }
      default:
        return "";
    }
  });
  const groups = [];
  for (const [index, html] of markup.entries()) {
    const key = blocks[index].horizontalGroup;
    const previous = groups.at(-1);
    if (key && previous?.key === key) previous.items.push(html);
    else groups.push({ key, items: [html] });
  }
  return groups.map(group => group.items.length > 1
    ? `<div class="practice-table-group">${group.items.join("")}</div>` : group.items[0]).join("");
}

function officialSchemeMarkup(part, question) {
  const entries = part?.markSchemeEntries || [];
  const source = question.sourceReferences?.markScheme;
  return entries.map(entry => {
    const marks = Number.isInteger(entry.marks) ? ` · ${entry.marks} mark${entry.marks === 1 ? "" : "s"}` : "";
    const header = `<strong>${escapeHtml(entry.printedReference || part.label)}${marks}</strong>`;
    const blocks = (entry.parts || []).filter(record => !record.guidance).map(record =>
      `<div class="practice-scheme-part">${officialPageLinks(source, [record.page], "Mark scheme")}${markSchemeBlocksMarkup(record, source)}</div>`
    ).join("");
    return `<section>${header}${blocks || `<p>${officialPageLinks(source, entry.sourcePages, "Mark scheme")}</p><p>${escapeHtml((entry.answerText || []).join("\n"))}</p>`}</section>`;
  }).join("");
}

function practiceCitationsMarkup(citations) {
  if (!Array.isArray(citations) || !citations.length) return "";
  return `<section class="practice-official-citations"><h3>Official sources</h3><ul>${citations.map(item => {
    const isMs = String(item.id || item.paperId).startsWith("MS:") || String(item.paperId).endsWith("-MS");
    const prefix = isMs ? "Mark scheme" : "Question paper";
    const pages = item.pages || (item.page ? [item.page] : []);
    const details = [item.scopeId, item.entryId || (isMs ? item.id : "")].filter(Boolean).map(escapeHtml).join(" · ");
    return `<li>${officialPageLinks(item, pages, prefix)}${details ? `<small>${details}</small>` : ""}${item.quote ? `<blockquote>${escapeHtml(item.quote)}</blockquote>` : ""}</li>`;
  }).join("")}</ul></section>`;
}

function questionResultSections(sectionKeys) {
  return (sectionKeys || []).flatMap(key => {
    const [syllabusId, paperKey, code] = key.split(":");
    const group = syllabusChecklists[syllabusId]?.papers?.[paperKey]?.find(chapter =>
      chapter.sections?.some(section => section.code === code));
    const section = group?.sections?.find(item => item.code === code);
    return section?.title ? [section.title] : [];
  }).filter((title, index, titles) => titles.indexOf(title) === index);
}

function questionResultMarkup(match) {
  const questionPdfUrl = safeOfficialPdfUrl(match.selectedSourceReferences?.questionPaper) || paperPdfUrlForQuestion(match, "qp");
  const withdrawn = match.assessmentStatus === withdrawnStatus;
  const completed = !withdrawn && isQuestionCompleted(match.id);
  const title = questionCardTitle(match);
  const summary = questionCardSummary(match);
  return `
    <article class="question-result-card ${completed ? "is-completed" : ""}" data-question-card="${escapeHtml(match.id)}">
      <div class="question-card-head">
        <div class="question-card-title">
          <div class="question-title-line">
            <strong>${escapeHtml(title)}</strong>
            ${completed ? '<span class="question-complete-badge">Done</span>' : ""}
            ${withdrawn ? '<span class="question-withdrawn-badge">Withdrawn · not assessed</span>' : ""}
          </div>
          <p class="question-card-prompt">${withdrawn ? escapeHtml(match.officialNotice || "Withdrawn by the official mark scheme.") : highlightSearchTerm(escapeHtml(summary), $("questionFinderInput")?.value || "")}</p>
          <div class="question-meta-row">
            <span>${escapeHtml(match.source || match.id)}</span>
            ${match.paperNumber ? `<span>Paper ${escapeHtml(match.paperNumber)}</span>` : ""}
            ${questionResultSections(match.sectionKeys).map(title => `<span>${escapeHtml(title)}</span>`).join("")}
            ${!withdrawn && Number.isFinite(match.matchedMarks) ? `<span>${match.matchedMarks} mark${match.matchedMarks === 1 ? "" : "s"}</span>` : ""}
          </div>
        </div>
        <button class="question-practice-button" type="button" data-question-practice-id="${escapeHtml(match.viewerQuestionId || match.selectedScopeId || match.matchedScopeId || match.id)}">${withdrawn ? "View official notice" : completed ? "Review" : "Open question"}</button>
      </div>
      ${questionPdfUrl ? `<button class="question-preview-button" type="button" data-question-preview-pdf-url="${escapeHtml(questionPdfUrl)}"><span>Open original question paper</span></button>` : ""}
    </article>
  `;
}

async function handleQuestionPracticeClick(event) {
  const button = event.target.closest("[data-question-practice-id]");
  if (!button) return;
  await openPracticeQuestion(button.dataset.questionPracticeId, button);
}

async function openPracticeQuestion(questionId, trigger, { expired = false } = {}) {
  const request = ++practiceOpenRequest;
  const modal = $("practiceModal");
  if (!modal) return;
  const keepCurrent = !modal.hidden && Boolean(state.activePracticeQuestion);
  if (!keepCurrent) {
    $("practiceSource").textContent = questionId;
    $("practiceTitle").textContent = "Question viewer";
    $("practiceMeta").innerHTML = "";
    $("practicePartList").innerHTML = "";
    $("practiceCanonicalContent").innerHTML = "";
    $("practicePreviewButton").hidden = true;
    $("practiceFullQuestionButton").hidden = true;
    $("practiceQuestionLabel").textContent = "";
    $("practiceQuestionText").textContent = "";
    for (const id of ["practiceFeedback", "practiceAssessmentNotice", "practiceOfficialScheme", "practiceRelated", "practiceAnswerFields"]) {
      $(id).hidden = true;
    }
    $("practiceAnswerFields").disabled = true;
    showPracticeAuthGate(false);
    showModalLayer("practiceModal", "practice-modal-open", $("practiceTitle"), trigger);
  }
  setPracticeStatus("Loading the question…");
  try {
    await practiceAccountReady;
    if (request !== practiceOpenRequest) return;
    if (!state.auth.loggedIn) {
      promptForPracticeAccount(questionId, trigger, expired);
      return;
    }
    const { question } = await questionApi("/api/question-viewer", { questionId });
    if (!question) throw new Error("The question could not be loaded.");
    if (request === practiceOpenRequest) {
      openPracticeModal(question);
      $("practiceTitle").focus({ preventScroll: true });
    }
  } catch (error) {
    if (request !== practiceOpenRequest) return;
    if (error.status === 401) {
      accountRequest++;
      discardFinderReturn();
      acceptAccount(null, { loggedIn: false, purchased: false, canSearch: false });
      await openPracticeQuestion(questionId, trigger?.isConnected ? trigger : $("questionFinderInput"), { expired: true });
      return;
    }
    const message = error.status === 403
      ? "This question is outside your unlocked searches. Try a search or reopen a question from your trial history."
      : error.message || "The question could not be loaded.";
    setPracticeStatus(message, true);
  }
}

function showPracticeAuthGate(visible) {
  const gate = $("practiceAuthGate");
  const layout = $("practiceWorkArea");
  if (gate) {
    gate.hidden = !visible;
    gate.closest(".practice-dialog")?.classList.toggle("is-auth-gate", visible);
  }
  if (layout) layout.hidden = visible;
  if (!visible) practiceAuthQuestionId = "";
}

function promptForPracticeAccount(questionId, trigger, expired = false) {
  practiceAuthQuestionId = questionId;
  practiceReturnTop = trigger?.getBoundingClientRect().top ?? 0;
  $("practiceTitle").textContent = "Log in to practise";
  $("practiceAuthMessage").textContent = expired
    ? "Your session ended. Log in to pick up this question."
    : "Log in or create an account to open this question. We’ll bring you back to your search.";
  showPracticeAuthGate(true);
  $("practiceTitle").focus({ preventScroll: true });
}

function openPracticeModal(question) {
  showPracticeAuthGate(false);
  practiceRequest++;
  showFullPracticeQuestion = false;
  state.activePracticeQuestion = question;
  state.activePracticeParts = practicePartsForQuestion(question);
  state.activePracticePartIndex = Math.max(0, state.activePracticeParts.findIndex(part => part.scopeId === question.selectedScopeId));
  state.activePracticeMode = "free";
  $("practiceSource").textContent = question.source || question.id;
  $("practiceTitle").textContent = "Question viewer";
  $("practiceMeta").innerHTML = `
    <span>${escapeHtml(question.syllabusId === advancedSyllabusId ? "AS & A Level 9618" : "IGCSE 0478")}</span>
    ${question.paperNumber ? `<span>Paper ${escapeHtml(question.paperNumber)}</span>` : ""}
  `;
  $("practicePreviewButton").hidden = !paperPdfUrlForQuestion(question);
  const related = $("practiceRelated");
  related.open = false;
  related.hidden = question.assessmentStatus === withdrawnStatus;
  $("practiceRelatedContent").innerHTML = "";
  renderPracticePartTabs();
  renderActivePracticePart();
  resetPracticeScroll(state.activePracticePartIndex > 0);
}

function closePracticeModal() {
  if (!hideModalLayer("practiceModal", "practice-modal-open")) return;
  showPracticeAuthGate(false);
  practiceRequest++;
  practiceOpenRequest++;
  state.activePracticeQuestion = null;
  state.activePracticeParts = [];
  state.activePracticePartIndex = 0;
}

function resetPracticeAccountView() {
  if (modalLayers.some(layer => layer.id === "practiceModal")) {
    if (modalLayers.at(-1).id === "questionImageModal") closeQuestionImageModal();
    if (modalLayers.at(-1).id === "paperModal") closePaperModal();
    closePracticeModal();
  }
  practiceRequest++;
  practiceOpenRequest++;
  practiceReviewRequest++;
  state.activePracticeQuestion = null;
  state.activePracticeParts = [];
  state.activePracticePartIndex = 0;
  const answer = $("practiceAnswer");
  if (answer) answer.value = "";
  for (const id of ["practiceCanonicalContent", "practiceSchemeContent", "practiceRelatedContent", "practiceFeedback",
    "practiceStructuredFields", "keywordInputGrid", "practiceTemplate", "practiceQuestionText", "practicePartList"]) {
    const element = $(id);
    if (element) element.replaceChildren?.();
  }
}

function practicePartsForQuestion(question) {
  const scopes = (question.assessmentScopes || []).filter(scope => scope.questionId && scope.kind);
  const leaves = scopes.filter(scope => scope.kind === "LEAF");
  return (leaves.length ? leaves : scopes).map(scope => ({
    scopeId: scope.questionId,
    label: scope.printedReference || scope.questionId,
    prompt: scope.prompt || "",
    marks: scope.marks,
    pages: scope.physicalPages || [],
    gradingStatus: scope.gradingStatus,
    visualEvidence: scope.visualEvidence || [],
    assessmentStatus: scope.markScheme?.assessmentStatus,
    markSchemeEntries: scope.markScheme?.entries || [],
    markScheme: (scope.markScheme?.entries || []).flatMap(entry => entry.answerText || []).join("\n")
  }));
}

function renderPracticePartTabs() {
  const list = $("practicePartList");
  if (!list) return;
  list.innerHTML = state.activePracticeParts.map((part, index) => {
    const selected = index === state.activePracticePartIndex;
    return `<button class="${selected ? "is-active" : ""}" type="button" aria-pressed="${selected}" data-practice-part="${index}">${escapeHtml(part.label)}</button>`;
  }).join("");
  if (list.scrollWidth > list.clientWidth) {
    const selected = list.querySelector(".is-active");
    if (!selected) return;
    const { left, right } = selected.getBoundingClientRect();
    const bounds = list.getBoundingClientRect();
    if (left < bounds.left) list.scrollLeft -= bounds.left - left;
    else if (right > bounds.right) list.scrollLeft += right - bounds.right;
  }
}

function handlePracticePartClick(event) {
  const button = event.target.closest("[data-practice-part]");
  if (!button) return;
  const index = Number(button.dataset.practicePart);
  if (!Number.isInteger(index) || !state.activePracticeParts[index] ||
      (index === state.activePracticePartIndex && !showFullPracticeQuestion)) return;
  showFullPracticeQuestion = false;
  state.activePracticePartIndex = index;
  renderPracticePartTabs();
  renderActivePracticePart();
  resetPracticeScroll(true);
  $("practicePartList").querySelector(`[data-practice-part="${state.activePracticePartIndex}"]`)
    ?.focus({ preventScroll: true });
}

function renderPracticeQuestionContent() {
  const question = state.activePracticeQuestion;
  const scope = activePracticePart();
  const mobile = Boolean(narrowPracticeViewport?.matches);
  $("practiceCanonicalContent").innerHTML = canonicalQuestionMarkup(question, {
    scope, fullQuestion: !mobile || showFullPracticeQuestion
  });
  const button = $("practiceFullQuestionButton");
  button.hidden = !mobile || state.activePracticeParts.length < 2 ||
    !question?.renderingContract?.renderedFlow?.question?.length;
  button.textContent = showFullPracticeQuestion ? "Current part" : "Full question";
  button.setAttribute("aria-pressed", String(showFullPracticeQuestion));
}

function resetPracticeScroll(alignPart) {
  const modal = $("practiceModal");
  const layout = modal.querySelector(".practice-layout");
  const pane = modal.querySelector(".practice-question-pane");
  if (layout) layout.scrollTop = 0;
  $("practiceForm").scrollTop = 0;
  if (!pane) return;
  pane.scrollTop = 0;
  const id = activePracticePart()?.scopeId;
  const part = alignPart && !narrowPracticeViewport?.matches &&
    [...pane.querySelectorAll("[data-practice-flow-part]")].find(item => item.dataset.practiceFlowPart === id);
  if (part) pane.scrollTop = part.getBoundingClientRect().top - pane.getBoundingClientRect().top;
}

function activePracticePart() {
  return state.activePracticeParts[state.activePracticePartIndex] || null;
}

function practicePolicyStatus(question, part) {
  if (question?.assessmentStatus === withdrawnStatus || part?.assessmentStatus === withdrawnStatus) return withdrawnStatus;
  return part?.gradingStatus || "";
}

function practicePolicyMarkup(status, question, evidence = []) {
  const source = question.sourceReferences?.markScheme;
  if (status === withdrawnStatus) {
    return `<strong>Withdrawn · not assessed</strong><p>${escapeHtml(question.officialNotice || "The official mark scheme removed this question.")}</p><p>${officialPageLinks(source, source?.pages, "Official withdrawal notice")}</p>`;
  }
  if (status === visualSchemeStatus) {
    const figures = (evidence || []).map(figure => officialPageLinks(
      { url: figure.url || source?.url }, [figure.page], "Original scoring figure"
    )).filter(Boolean);
    const links = figures.length ? [...new Set(figures)].join(" · ")
      : officialPageLinks(source, source?.pages, "Mark scheme");
    return `<strong>Use the official scoring figure</strong><p>Consult the original figures for scoring. Text-only grading is unavailable for this part.</p><p>${links}</p>`;
  }
  return "";
}

function renderActivePracticePart() {
  practiceReviewRequest++;
  const question = state.activePracticeQuestion;
  if (!question) return;
  const part = activePracticePart();
  const status = practicePolicyStatus(question, part);
  const fields = $("practiceAnswerFields");
  fields.hidden = !part || status === withdrawnStatus || status === visualSchemeStatus;
  fields.disabled = fields.hidden;
  renderPracticeQuestionContent();
  const marks = status === withdrawnStatus ? " · Not assessed"
    : Number.isInteger(part?.marks) ? ` · ${part.marks} mark${part.marks === 1 ? "" : "s"}` : "";
  $("practiceQuestionLabel").textContent = part
    ? `${part.label}${marks}` : "Question";
  const prompt = $("practiceQuestionText");
  prompt.hidden = Boolean($("practiceCanonicalContent").innerHTML);
  prompt.textContent = prompt.hidden ? "" : part?.prompt || question.question || "";
  const feedback = $("practiceFeedback");
  feedback.hidden = true;
  feedback.innerHTML = "";
  const scheme = $("practiceOfficialScheme");
  const schemeHtml = officialSchemeMarkup(part, question);
  $("practiceSchemeContent").innerHTML = schemeHtml;
  scheme.open = false;
  scheme.hidden = !schemeHtml;
  const notice = $("practiceAssessmentNotice");
  notice.innerHTML = practicePolicyMarkup(status, question, part?.visualEvidence);
  notice.hidden = !notice.innerHTML;
  $("practiceSubmitButton").disabled = fields.hidden;
  $("practiceSubmitButton").textContent = "Check answer";
  $("practiceExplainButton").disabled = fields.hidden;
  setPracticeStatus(!part && notice.hidden ? "The assessment scope is unavailable." : "");
  setPracticeMode(state.activePracticeMode);
}

async function loadSimilarQuestions() {
  const panel = $("practiceRelated");
  const content = $("practiceRelatedContent");
  const question = state.activePracticeQuestion;
  if (!panel?.open || !content || content.innerHTML || !question || question.assessmentStatus === withdrawnStatus) return;
  const request = practiceRequest;
  content.textContent = "Finding related questions…";
  try {
    const payload = await questionApi("/api/similar-questions", { questionId: question.id });
    if (request !== practiceRequest) return;
    const matches = (payload.matches || []).filter(match => match.assessmentStatus !== withdrawnStatus && match.id !== question.id);
    content.innerHTML = matches.length
      ? `<ul>${matches.map(match => {
        const summary = questionCardSummary(match);
        return `<li><button class="practice-preview-link" type="button" data-question-practice-id="${escapeHtml(match.id)}">${escapeHtml(match.source || match.id)}</button>${summary ? `<p>${escapeHtml(summary)}</p>` : ""}</li>`;
      }).join("")}</ul>`
      : "<p>No related questions found.</p>";
  } catch (error) {
    if (request === practiceRequest) content.textContent = error.message || "Related questions could not be loaded.";
  }
}

function cleanQuestionText(value) {
  return String(value || "")
    .replace(/[\u0000-\u001f]+/g, " ")
    .replace(/Ĭ[^A-Za-z0-9()[\].,;:!?'" \/-]{2,}[^A-Za-z0-9()[\].,;:!?'" \/-]*/g, " ")
    .replace(/© UCLES \d{4} 0478\/\d{2}\/[A-Z]\/[A-Z]\/\d{2}/g, " ")
    .replace(/\[Turn over\s+\d+[^A-Za-z]*(?=(?:\([a-z]\)|\d+\s|$))/gi, " ")
    .replace(/\bDO NOT WRITE IN THIS MARGIN\b/gi, " ")
    .replace(/Permission to reproduce[\s\S]*?department of the University of Cambridge\./gi, " ")
    .replace(/\.{8,}/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function setPracticeMode(mode) {
  const structured = practiceHasCode || [...practiceSourceFields.values()].some(field => field.type !== "line");
  const key = ["free", "template", "outline"].includes(mode) && !structured ? mode : "free";
  state.activePracticeMode = key;
  document.querySelectorAll("[data-practice-mode]").forEach(button => {
    const active = button.dataset.practiceMode === key;
    button.classList.toggle("is-active", active);
    button.setAttribute("aria-pressed", String(active));
    button.hidden = structured && button.dataset.practiceMode !== "free";
  });

  const label = document.querySelector('label[for="practiceAnswer"]');
  const answer = $("practiceAnswer");
  const template = $("practiceTemplate");
  const keywordGrid = $("keywordInputGrid");
  renderPracticeStructuredFields();
  if (!answer || !template || !keywordGrid) return;

  state.activeTemplateKeywords = [];
  template.hidden = true;
  template.innerHTML = "";
  keywordGrid.hidden = true;
  keywordGrid.innerHTML = "";
  answer.hidden = key === "template";
  answer.classList.toggle("practice-code-answer", practiceHasCode);
  if ($("practiceAnswerFields")?.disabled) return;

  if (key === "template") {
    const built = buildKeywordTemplate(state.activePracticeQuestion, activePracticePart());
    state.activeTemplateKeywords = built.keywords;
    if (label) label.textContent = "Fill the numbered keywords";
    template.hidden = false;
    template.innerHTML = built.html;
    keywordGrid.hidden = false;
    keywordGrid.innerHTML = built.keywords
      .map((_, index) => `
        <label>
          <span>${index + 1}</span>
          <input type="text" data-keyword-input="${index}" autocomplete="off" />
        </label>
      `)
      .join("");
  } else if (key === "outline") {
    if (label) label.textContent = "Use this answer frame";
    template.hidden = false;
    template.innerHTML = answerFrameMarkup(state.activePracticeQuestion);
    answer.placeholder = "Write a complete answer for the current question using the frame above.";
  } else {
    if (label) {
      label.textContent = practiceSourceFields.size ? "Additional answer text" : practiceHasCode ? "Your code" : "Your answer";
    }
    answer.placeholder = practiceSourceFields.size
      ? "Fill the spaces in the question. Add any remaining answer here."
      : practiceHasCode ? "Write your code for the current part here."
        : "Write your exam-style answer for the current question here...";
  }
  syncPracticeDraftInputs();
}

function buildKeywordTemplate(question, part = null) {
  const points = markSchemePoints(part?.markScheme || question?.answer || "");
  const sentence = points.slice(0, 3).join(". ") || "Use the correct technical terms from the mark scheme.";
  const keywords = extractTemplateKeywords(sentence).slice(0, 5);
  let html = escapeHtml(sentence);
  keywords.forEach((keyword, index) => {
    html = html.replace(new RegExp(`\\b${escapeRegExp(escapeHtml(keyword))}\\b`, "i"), `<span class="keyword-blank">${index + 1}</span>`);
  });
  return {
    keywords,
    html: `<p>${html}</p><small>${keywords.length} keyword${keywords.length === 1 ? "" : "s"} hidden. Enter them in order.</small>`
  };
}

function markSchemePoints(answer) {
  return String(answer || "")
    .replace(/^MS:\s*/i, "")
    .split(/;|\n|(?:\.\s+)/)
    .map((point) => point.trim())
    .filter((point) => point.length > 6);
}

function extractTemplateKeywords(text) {
  const stop = new Set(["features", "include", "used", "data", "storage", "answer", "computer", "until", "deleted"]);
  return [...new Set(String(text).toLowerCase().match(/\b[a-z][a-z-]{4,}\b/g) || [])]
    .filter((word) => !stop.has(word));
}

function escapeRegExp(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function answerFrameMarkup(question) {
  const points = markSchemePoints(activePracticePart()?.markScheme || question?.answer || "").slice(0, 4);
  return `
    <div class="answer-frame">
      <p>Start with the command word, then make one clear point per mark.</p>
      <ol>
        ${
          points.length
            ? points.map((point, index) => `<li>Point ${index + 1}: explain ${escapeHtml(extractTemplateKeywords(point)[0] || "the key idea")} in your own words.</li>`).join("")
            : "<li>Define the key term.</li><li>Add a technical detail.</li><li>Link it back to the question.</li>"
        }
      </ol>
    </div>
  `;
}

function openActivePracticePreview() {
  if (!state.activePracticeQuestion) return;
  const url = safeOfficialPdfUrl(state.activePracticeQuestion.sourceReferences?.questionPaper, activePracticePart()?.pages?.[0]);
  if (url) {
    openPaperModal(url);
    return;
  }
  setPracticeStatus("The full past-paper PDF is not available locally.", true);
}

function syncModalBackground() {
  const top = modalLayers.at(-1)?.modal;
  for (const child of document.body.children || []) {
    if (["SCRIPT", "STYLE"].includes(child.tagName)) continue;
    if (top && !modalInertBefore.has(child)) modalInertBefore.set(child, child.inert);
    if (modalInertBefore.has(child)) {
      child.inert = top ? child !== top : modalInertBefore.get(child);
    }
  }
  if (!top) modalInertBefore.clear();
}

function showModalLayer(id, bodyClass, firstFocus, trigger = document.activeElement) {
  const modal = $(id);
  if (!modal || modalLayers.at(-1)?.modal === modal) return;
  const page = $("app");
  modalLayers.push({ id, modal, trigger, page, pageTop: page?.scrollTop || 0,
    windowX: window.scrollX || 0, windowY: window.scrollY || 0 });
  modal.hidden = false;
  document.body.classList.add(bodyClass);
  syncModalBackground();
  firstFocus?.focus({ preventScroll: true });
}

function hideModalLayer(id, bodyClass) {
  const layer = modalLayers.at(-1);
  if (layer?.id !== id) return false;
  modalLayers.pop();
  layer.modal.hidden = true;
  document.body.classList.remove(bodyClass);
  syncModalBackground();
  if (id === "practiceModal") {
    if (layer.page) layer.page.scrollTop = layer.pageTop;
    window.scrollTo?.({ left: layer.windowX, top: layer.windowY, behavior: "instant" });
  }
  const replacement = !layer.trigger?.isConnected && layer.trigger?.dataset?.questionPracticeId
    ? [...document.querySelectorAll("[data-question-practice-id]")].find(
      element => element.dataset.questionPracticeId === layer.trigger.dataset.questionPracticeId
    ) : null;
  (layer.trigger?.isConnected ? layer.trigger : replacement || $("questionFinderInput"))?.focus({ preventScroll: true });
  return true;
}

function handleModalKeys(event) {
  const layer = modalLayers.at(-1);
  if (!layer) return;
  if (event.key === "Escape") {
    event.preventDefault();
    if (layer.id === "paperModal") closePaperModal();
    else if (layer.id === "questionImageModal") closeQuestionImageModal();
    else closePracticeModal();
    return;
  }
  if (event.key !== "Tab") return;
  const items = [...layer.modal.querySelectorAll(
    'button, a[href], input, textarea, select, summary, iframe, [tabindex]'
  )].filter(element => element.tabIndex >= 0 && !element.matches(":disabled") && element.getClientRects().length);
  const focused = document.activeElement;
  const first = items[0];
  const last = items.at(-1);
  if (!items.includes(focused)) {
    if (!event.shiftKey && layer.modal.contains(focused) && focused !== last) return;
  } else if (event.shiftKey ? focused !== first : focused !== last) {
    return;
  }
  event.preventDefault();
  (event.shiftKey ? last : first)?.focus();
}

function openPaperModal(url, trigger = document.activeElement) {
  const frame = $("paperFrame");
  if (!frame || !url) return;
  frame.src = url;
  $("paperOpenExternal")?.setAttribute("href", url);
  showModalLayer("paperModal", "paper-modal-open", $("paperCloseButton"), trigger);
}

function closePaperModal() {
  if (!hideModalLayer("paperModal", "paper-modal-open")) return;
  $("paperFrame")?.removeAttribute("src");
  $("paperOpenExternal")?.removeAttribute("href");
}

async function submitPracticeAnswer(event) {
  event.preventDefault();
  await requestPracticeReview("grade");
}

async function requestPracticeReview(task) {
  await practiceAccountReady;
  const question = state.activePracticeQuestion;
  const part = activePracticePart();
  if (!question || !part?.scopeId) return;
  const status = practicePolicyStatus(question, part);
  if (status === withdrawnStatus || status === visualSchemeStatus) return;
  const userAnswer = practiceAnswerValue();
  if (task === "grade" && !userAnswer) {
    setPracticeStatus("Write an answer first.", true);
    return;
  }
  if (task === "grade" && userAnswer.length > 5000) {
    setPracticeStatus("This answer is longer than 5,000 characters. Shorten it before submitting.", true);
    return;
  }
  if (task === "grade" && state.activePracticeMode === "template" && part.gradingStatus === "BOUND") {
    renderKeywordFeedback();
    return;
  }

  const request = practiceRequest;
  const button = $("practiceSubmitButton");
  const explain = $("practiceExplainButton");
  if (button.disabled || explain.disabled) return;
  button.disabled = true;
  explain.disabled = true;
  setPracticeStatus(task === "grade" ? "Checking against the official mark scheme…" : "Preparing an explanation with sources…");

  const review = ++practiceReviewRequest;
  const stillActive = () => request === practiceRequest && review === practiceReviewRequest && part === activePracticePart();
  const showPolicy = payload => {
    if (!stillActive() || ![withdrawnStatus, visualSchemeStatus].includes(payload?.status)) return false;
    part.gradingStatus = payload.status;
    part.visualEvidence = payload.visualEvidence || [];
    if (payload.status === withdrawnStatus) {
      part.assessmentStatus = withdrawnStatus;
      question.assessmentStatus = withdrawnStatus;
      question.officialNotice = payload.officialNotice || question.officialNotice;
      $("practiceRelated").hidden = true;
    }
    renderActivePracticePart();
    return true;
  };

  try {
    const route = task === "grade" ? "/api/grade-answer" : "/api/explain-question";
    const payload = await questionApi(route, { questionId: question.id, scopeId: part.scopeId, userAnswer });
    if (!stillActive() || showPolicy(payload)) return;
    if (payload.status !== "VERIFIED_SOURCE_REFERENCES" || (payload.scopeId && payload.scopeId !== part.scopeId)) {
      throw new Error(payload.error || payload.message || "An official source could not be verified for this part.");
    }
    if (task === "grade") {
      renderPracticeFeedback(payload.grading || payload, payload.citations);
      markPracticeScopeCompleted(question, part);
    } else {
      const feedback = $("practiceFeedback");
      feedback.hidden = false;
      feedback.innerHTML = `<div class="practice-feedback-note"><strong>Explanation</strong><p>${escapeHtml(payload.text || "")}</p></div>${practiceCitationsMarkup(payload.citations)}`;
    }
    setPracticeStatus("");
  } catch (error) {
    if (stillActive() && !showPolicy(error.payload)) {
      setPracticeStatus(task === "grade"
        ? "We couldn't check this answer. Your draft is still here."
        : "We couldn't prepare an explanation. You can keep practising.", true);
      const feedback = $("practiceFeedback");
      const scheme = $("practiceOfficialScheme");
      feedback.hidden = scheme.hidden;
      feedback.innerHTML = scheme.hidden ? "" :
        '<button class="practice-preview-link" type="button" data-practice-show-scheme>Open official mark scheme</button>';
    }
  } finally {
    if (stillActive()) {
      const disabled = $("practiceAnswerFields").disabled;
      button.disabled = disabled;
      explain.disabled = disabled;
    }
  }
}

function practiceKeywordValues() {
  const submitted = state.activeTemplateKeywords.map(() => "");
  document.querySelectorAll("[data-keyword-input]").forEach(input => {
    const index = Number(input.dataset.keywordInput);
    if (Number.isInteger(index) && index >= 0 && index < submitted.length) submitted[index] = input.value.trim();
  });
  return submitted;
}

function practiceAnswerValue() {
  if (state.activePracticeMode === "template") {
    const values = practiceKeywordValues();
    return values.some(Boolean) ? values.join(", ") : "";
  }
  const draft = loadPracticeDraft(practiceDraftKey());
  const fields = [...practiceSourceFields.values()].map(field => ({
    ...field, value: typeof draft.fields[field.key] === "string" ? draft.fields[field.key].trim() : ""
  }));
  const sections = ["line", "blank", "cell"].map(type => {
    const group = fields.filter(field => field.type === type);
    if (!group.some(field => field.value)) return "";
    return group.map(field => type === "line" ? field.value : `${field.label}: ${field.value}`).join("\n");
  });
  return [$("practiceAnswer")?.value.trim() || "", ...sections].filter(Boolean).join("\n\n");
}

function renderKeywordFeedback() {
  const submitted = practiceKeywordValues().map(item => normaliseSearchText(item));
  const expected = state.activeTemplateKeywords.map((item) => normaliseSearchText(item));
  const rows = expected.map((keyword, index) => ({
    expected: state.activeTemplateKeywords[index],
    submitted: submitted[index] || "",
    correct: submitted[index] === keyword
  }));
  const score = rows.filter((row) => row.correct).length;
  const feedback = $("practiceFeedback");
  if (!feedback) return;
  feedback.hidden = false;
  feedback.innerHTML = `
    <div class="practice-score"><span>Keyword score</span><strong>${score}/${expected.length}</strong></div>
    <div class="practice-mark-list ${score === expected.length ? "awarded" : "missed"}">
      <strong>Keyword check</strong>
      <ul>
        ${rows.map((row, index) => `
          <li class="${row.correct ? "is-correct" : "is-incorrect"}">
            <span>${index + 1}. ${escapeHtml(row.expected)}</span>
            <em>${row.correct ? "Correct" : "Incorrect"}</em>
          </li>
        `).join("")}
      </ul>
    </div>
  `;
  setPracticeStatus(score === expected.length ? "All keywords correct." : "Some keywords need another try.", score !== expected.length);
}

function setPracticeStatus(message, isError = false) {
  const status = $("practiceStatus");
  if (!status) return;
  status.textContent = message;
  status.classList.toggle("is-error", isError);
}

function renderPracticeFeedback(grading, citations) {
  const feedback = $("practiceFeedback");
  if (!feedback) return;
  feedback.hidden = false;
  feedback.innerHTML = `
    <div class="practice-score">
      <span>Score</span>
      <strong>${escapeHtml(formatScore(grading.score))}/${escapeHtml(formatScore(grading.maxScore))}</strong>
    </div>
    ${practiceListMarkup("Awarded points", grading.awardedPoints, "awarded")}
    ${practiceListMarkup("Missed points", grading.missedPoints, "missed")}
    ${practiceIssuesMarkup(grading.issues)}
    <div class="practice-feedback-note">
      <strong>Feedback</strong>
      <p>${escapeHtml(grading.feedback || grading.text || "No extra feedback.")}</p>
    </div>
    ${grading.improvedAnswer ? `<div class="practice-feedback-note"><strong>Improved answer</strong><p>${escapeHtml(grading.improvedAnswer)}</p></div>` : ""}
    ${practiceCitationsMarkup(citations)}
  `;
}

function practiceListMarkup(title, items = [], tone = "") {
  const safeItems = Array.isArray(items) ? items : [];
  return `
    <div class="practice-mark-list ${tone}">
      <strong>${escapeHtml(title)}</strong>
      ${
        safeItems.length
          ? `<ul>${safeItems.map((item) => `<li>${escapeHtml(item)}</li>`).join("")}</ul>`
          : `<p>No ${title.toLowerCase()} identified.</p>`
      }
    </div>
  `;
}

function practiceIssuesMarkup(issues = []) {
  if (!Array.isArray(issues) || !issues.length) return "";
  return `
    <div class="practice-issues">
      <strong>Lost-mark patterns</strong>
      <ul>
        ${issues.map((issue) => `<li><span>${escapeHtml(issue.type)}</span>${escapeHtml(issue.comment)}</li>`).join("")}
      </ul>
    </div>
  `;
}

function formatScore(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return "0";
  return Number.isInteger(number) ? String(number) : number.toFixed(1);
}

function handleQuestionPreviewClick(event) {
  const pdfButton = event.target.closest("[data-question-preview-pdf-url]");
  if (pdfButton) openPaperModal(pdfButton.dataset.questionPreviewPdfUrl, pdfButton);
}

function closeQuestionImageModal() {
  if (!hideModalLayer("questionImageModal", "question-image-modal-open")) return;
  $("questionImageModalImage")?.removeAttribute("src");
}

function questionId(hit, index) {
  if (hit.canonicalQuestionId) return String(hit.canonicalQuestionId);
  return `${hit.paper}-${hit.ref || index}-${hit.section}`.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
}

function syllabusSectionByCode(code) {
  for (const chapters of allSyllabusChapters()) {
    for (const chapter of chapters) {
      const section = chapter.sections.find((candidate) => candidate.code === code);
      if (section) return section;
    }
  }
  return null;
}

function syllabusChapterForSection(code) {
  for (const chapters of allSyllabusChapters()) {
    for (const chapter of chapters) {
      if (chapter.sections.some((section) => section.code === code)) return chapter;
    }
  }
  return null;
}

function syllabusIdForSectionCode(code) {
  for (const [syllabusId, syllabus] of Object.entries(syllabusChecklists || {})) {
    const papers = Object.values(syllabus.papers || {});
    if (papers.some((chapters) => chapters.some((chapter) => chapter.sections.some((section) => section.code === code)))) {
      return syllabusId;
    }
  }
  return String(code || "").startsWith("9618-") ? "caie-as-a-level-9618" : defaultSyllabusId;
}

function allSyllabusChapters() {
  return Object.values(syllabusChecklists || {})
    .flatMap((syllabus) => Object.values(syllabus.papers || {}));
}

function topicForQuestion(hit, section, chapter) {
  const text = `${hit.knowledge} ${hit.question} ${hit.answer} ${section?.title || ""} ${chapter?.title || ""}`;
  return {
    summary: section ? `${section.code} ${section.title}` : hit.section,
    keywords: extractSearchTerms(text)
  };
}

function extractSearchTerms(text) {
  const phrases = [
    "lossless",
    "lossy",
    "compression",
    "data storage",
    "file size",
    "two's complement",
    "sample rate",
    "sample resolution",
    "sql",
    "query",
    "trace table",
    "logic gate",
    "truth table"
  ];
  const lower = String(text).toLowerCase();
  const words = lower.match(/\b[a-z][a-z'-]{4,}\b/g) || [];
  return [...new Set([...phrases.filter((phrase) => lower.includes(phrase)), ...words.slice(0, 16)])];
}

function locateKnowledgePoint(match, query = "") {
  const target = document.getElementById(match.targetId);
  if (!target) return;

  clearLocatedSearchHighlights();
  highlightLocatedSearchTerms(target, query, match);

  target.classList.remove("search-target");
  window.requestAnimationFrame(() => {
    target.classList.add("search-target");
    scrollToAnchorTarget(`#${match.targetId}`, { focusTarget: true });
  });
}

function clearLocatedSearchHighlights() {
  document.querySelectorAll("mark.located-search-mark").forEach((mark) => {
    const textNode = document.createTextNode(mark.textContent);
    mark.replaceWith(textNode);
    textNode.parentElement?.normalize();
  });
}

function highlightLocatedSearchTerms(target, query, match) {
  const tokens = highlightTokensForMatch(query, match);
  if (!tokens.length) return;

  const pattern = new RegExp(`(${tokens.map(escapeRegExp).join("|")})`, "gi");
  const walker = document.createTreeWalker(target, NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      const parent = node.parentElement;
      if (!parent || parent.closest("script, style, mark, a, button")) return NodeFilter.FILTER_REJECT;
      pattern.lastIndex = 0;
      return pattern.test(node.nodeValue) ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT;
    }
  });
  const nodes = [];
  while (walker.nextNode()) nodes.push(walker.currentNode);

  nodes.forEach((node) => {
    pattern.lastIndex = 0;
    const fragment = document.createDocumentFragment();
    let cursor = 0;
    node.nodeValue.replace(pattern, (matchText, _term, offset) => {
      if (offset > cursor) fragment.append(document.createTextNode(node.nodeValue.slice(cursor, offset)));
      const mark = document.createElement("mark");
      mark.className = "located-search-mark";
      mark.textContent = matchText;
      fragment.append(mark);
      cursor = offset + matchText.length;
      return matchText;
    });
    if (cursor < node.nodeValue.length) fragment.append(document.createTextNode(node.nodeValue.slice(cursor)));
    node.replaceWith(fragment);
  });
}

function highlightTokensForMatch(query, match) {
  const queryTokens = searchTokens(query);
  const exactTokens = queryTokens.filter((token) => match.tokens.includes(token));
  const fuzzyTokens = queryTokens.flatMap((token) =>
    match.tokens
      .filter((entryToken) => entryToken.length > 2 && (entryToken.includes(token) || token.includes(entryToken) || similarityScore(token, entryToken) >= 0.72))
      .sort((a, b) => similarityScore(token, b) - similarityScore(token, a))
      .slice(0, 2)
  );

  return [...new Set([...exactTokens, ...fuzzyTokens])]
    .filter((token) => token.length > 1)
    .sort((a, b) => b.length - a.length)
    .slice(0, 8);
}

function normaliseSearchText(value) {
  return String(value).toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

function searchTokens(value) {
  return normaliseSearchText(value)
    .split(/\s+/)
    .filter((token) => token.length > 1);
}

function similarityScore(a, b) {
  if (!a || !b) return 0;
  if (a === b) return 1;
  const distance = levenshteinDistance(a, b);
  return 1 - distance / Math.max(a.length, b.length);
}

function levenshteinDistance(a, b) {
  const rows = Array.from({ length: a.length + 1 }, (_, index) => [index]);
  for (let column = 1; column <= b.length; column += 1) rows[0][column] = column;

  for (let row = 1; row <= a.length; row += 1) {
    for (let column = 1; column <= b.length; column += 1) {
      const cost = a[row - 1] === b[column - 1] ? 0 : 1;
      rows[row][column] = Math.min(
        rows[row - 1][column] + 1,
        rows[row][column - 1] + 1,
        rows[row - 1][column - 1] + cost
      );
    }
  }

  return rows[a.length][b.length];
}

function highlightSearchTerm(text, query) {
  return searchTokens(query).reduce((output, token) => {
    const pattern = new RegExp(`(${escapeRegExp(token)})`, "gi");
    return output.replace(pattern, "<mark>$1</mark>");
  }, text);
}

function escapeHtml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}

function highlightKeywords(text) {
  const terms = [
    "binary",
    "logic circuits",
    "registers",
    "base 10",
    "base 2",
    "base 16",
    "hexadecimal",
    "four binary bits",
    "overflow",
    "255",
    "left shifts",
    "right shifts",
    "two's complement",
    "-128",
    "+127",
    "ASCII",
    "Unicode",
    "sample rate",
    "sample resolution",
    "resolution",
    "colour depth",
    "1024",
    "RLE",
    "lossless",
    "lossy",
    "header",
    "payload",
    "trailer",
    "packet switching",
    "parity",
    "checksum",
    "echo check",
    "check digit",
    "ARQ",
    "public and private keys",
    "ALU",
    "CU",
    "registers",
    "fetch",
    "decode",
    "execute",
    "RAM",
    "ROM",
    "virtual memory",
    "MAC address",
    "IP address",
    "router",
    "operating system",
    "interrupts",
    "compiler",
    "interpreter",
    "IDE",
    "HTTP",
    "HTTPS",
    "cookies",
    "blockchain",
    "malware",
    "phishing",
    "firewalls",
    "encryption",
    "sensors",
    "microprocessor",
    "actuators",
    "expert systems",
    "machine learning",
    "training data",
    "knowledge base",
    "inference engine",
    "decomposition",
    "abstraction",
    "linear search",
    "bubble sort",
    "assignment",
    "validation",
    "verification",
    "normal",
    "abnormal",
    "boundary",
    "trace tables",
    "pseudocode",
    "arrays",
    "constants",
    "operators",
    "string handling",
    "local variables",
    "global variables",
    "parameters",
    "maintainability",
    "primary key",
    "field names",
    "range check",
    "type check",
    "length check",
    "presence check",
    "format check",
    "lookup check",
    "ascending",
    "descending",
    "forms",
    "reports",
    "embedded systems",
    "opcode",
    "operand",
    "ADC",
    "DAC",
    "monitoring",
    "control systems",
    "utility software",
    "assembler",
    "buffer",
    "SSL",
    "TLS",
    "pharming",
    "social engineering",
    "proxy servers",
    "botnets",
    "DDoS",
    "malware",
    "ransomware",
    "brute-force",
    "data interception",
    "bubble sort",
    "SUM",
    "COUNT",
    "SELECT",
    "FROM",
    "WHERE",
    "truth tables",
    "logic circuits"
  ].sort((a, b) => b.length - a.length);
  return terms.reduce((output, term) => {
    const pattern = new RegExp(`\\b(${escapeRegExp(term)})\\b`, "gi");
    return output.replace(pattern, "<mark>$1</mark>");
  }, text);
}

function revisionSignalBadge(count, syllabusId) {
  if (!count) return "";
  const source = syllabusId === advancedSyllabusId ? "Syllabus notes" : "Past-paper summaries";
  return `<span class="revision-signals" title="Term matches in this paper’s bundled revision sources">${source} · ${count} term matches</span>`;
}

function revisionSignalSources(syllabusId, paperKey) {
  return sourceLibrary.filter(source => source.paper === paperKey && (syllabusId === advancedSyllabusId
    ? source.era === "9618-as"
    : source.name.endsWith(" pattern")));
}

function revisionSignalsForSection(section, sources) {
  const terms = revisionSignalTerms(`${section.title} ${section.items.join(" ")}`);
  return sources.reduce((total, source) =>
    total + terms.reduce((sum, term) => sum + countTermHits(source.text, term), 0), 0);
}

function revisionSignalTerms(text) {
  const phrases = [
    "binary",
    "hexadecimal",
    "overflow",
    "logical shift",
    "two's complement",
    "ascii",
    "unicode",
    "sample rate",
    "sample resolution",
    "colour depth",
    "file size",
    "compression",
    "lossless",
    "lossy",
    "packet",
    "encryption",
    "cpu",
    "fetch decode execute",
    "ram",
    "rom",
    "router",
    "operating system",
    "compiler",
    "interpreter",
    "ide",
    "cookie",
    "cyber security",
    "algorithm",
    "trace table",
    "validation",
    "test data",
    "array",
    "file handling",
    "database",
    "sql",
    "logic gate",
    "truth table"
  ];
  const lower = text.toLowerCase();
  const words = lower.match(/\b[a-z][a-z'-]{4,}\b/g) || [];
  const selectedWords = [...new Set(words.filter((word) => !["explain", "describe", "understand", "compare", "suitable", "given", "using", "including"].includes(word)))];
  return [...new Set([...phrases.filter((phrase) => lower.includes(phrase)), ...selectedWords.slice(0, 18)])];
}

function countTermHits(text, term) {
  const pattern = term.includes(" ")
    ? escapeRegExp(term).replaceAll("\\ ", "\\s+")
    : `\\b${escapeRegExp(term)}\\b`;
  const matches = text.toLowerCase().match(new RegExp(pattern, "g"));
  return matches ? matches.length : 0;
}

function archiveFilterFor(syllabusId) {
  return $(syllabusId === advancedSyllabusId ? "pastPaper9618Filter" : "pastPaper0478Filter");
}

function renderPastPaperArchive(containerId, syllabusId = defaultSyllabusId) {
  const container = $(containerId);
  if (!container) return;

  const hash = window.location.hash;
  const priorFile = /^#paper-chip-/.test(hash) && targetFromHash(hash);
  const openSessions = new Set([...container.querySelectorAll(".catalog-session[open]")].map(session => session.id));
  const olderOpen = container.querySelector(".older-catalog")?.open;
  container.innerHTML = pastPaperCatalogMarkup(archiveFilterFor(syllabusId)?.value || "", syllabusId);
  for (const session of container.querySelectorAll(".catalog-session")) {
    if (openSessions.has(session.id)) session.open = true;
  }
  const older = container.querySelector(".older-catalog");
  if (older && olderOpen) older.open = true;
  const newlyAvailableFile = !priorFile && /^#paper-chip-/.test(hash) && targetFromHash(hash);
  if (newlyAvailableFile && container.contains?.(newlyAvailableFile)) {
    window.requestAnimationFrame(() => {
      if (window.location.hash === hash) scrollToAnchorTarget(hash, { behavior: "instant", updateHistory: false });
    });
  }
}

function pastPaperCatalogMarkup(paperPrefix = "", syllabusId = defaultSyllabusId) {
  const catalogSessions = paperSessionCatalogs?.[syllabusId] || paperSessions;
  const latestYear = Math.max(...catalogSessions.map((session) => session.year));
  const recentCutoff = latestYear - 1;
  const preview = new Set(catalogSessions
    .filter((session) => session.year >= recentCutoff)
    .slice(0, previewRecentPaperSessions));
  const sessions = catalogSessions.filter(session => !paperPrefix || session.components.some(component => component.startsWith(paperPrefix)));
  if (!sessions.length) return '<p class="archive-empty" role="status">No archived sessions for this paper.</p>';

  const recent = sessions.filter(session => session.year >= recentCutoff);
  const older = sessions.filter(session => session.year < recentCutoff);
  const fullAccess = hasFullAccess();
  const oldSection = older.length ? `
    <details class="older-catalog${fullAccess ? "" : " is-locked"}">
      <summary>Older papers (${older.length} sessions)${fullAccess ? "" : archiveLockLabel()}</summary>
      ${fullAccess ? `<div class="older-catalog-list">${older.map(session => catalogSessionMarkup(session, paperPrefix)).join("")}</div>`
        : '<p class="archive-lock-note">Older papers require lifetime access.</p>'}
    </details>` : "";

  return `
    <div class="catalog-recent">
      ${recent.map(session => catalogSessionMarkup(session, paperPrefix, !fullAccess && !preview.has(session))).join("")}
    </div>
    ${oldSection}
  `;
}

function archiveLockLabel() {
  return '<span class="archive-lock-label">Lifetime access</span>';
}

function catalogSessionId(subjectCode, sessionKey) {
  return `paper-session-${subjectCode === "0478" ? "" : subjectCode + "-"}${sessionKey}`;
}

function catalogSessionMarkup(session, paperPrefix = "", locked = false) {
  const components = paperPrefix
    ? session.components.filter((component) => component.startsWith(paperPrefix))
    : session.components;
  const paperTwo = components.filter(component => component.startsWith("2"));
  const groups = [
    { title: "Question paper", type: "qp", components },
    { title: "Mark scheme", type: "ms", components },
    { title: "Insert material", type: "in", components: session.subjectCode === "9618" ? paperTwo : [] },
    { title: "Pre-release material", type: "pm", components: session.legacy ? paperTwo : [] }
  ];
  const id = catalogSessionId(session.subjectCode || "0478", session.code + String(session.year).slice(-2));
  const sections = locked ? '<p class="archive-lock-note">This session requires lifetime access.</p>'
    : groups.filter(group => group.components.length).map(({ title, type, components }) => `
      <div class="catalog-group">
        <span class="catalog-title">${title}</span>
        <div class="catalog-chips">${components.map(component => catalogChipMarkup(session, type, component, title)).join("")}</div>
      </div>`).join("");

  return `
    <details class="catalog-session${locked ? " is-locked" : ""}" id="${id}">
      <summary>${session.year} ${session.season}${locked ? archiveLockLabel() : ""}</summary>
      ${sections}
    </details>
  `;
}

function catalogChipMarkup(session, type, component, title) {
  const subjectCode = session.subjectCode || "0478";
  const paper = `${subjectCode}/${component}/${session.code === "m" ? "F/M" : session.code === "s" ? "M/J" : "O/N"}/${String(session.year).slice(-2)}`;
  const paperSession = paperSessionFromPaper(paper);
  const label = `${type.toUpperCase()} ${component}`;
  const id = paperChipIdFromPaper(paper, type);
  if (!paperSession || !hasLocalPaperFile(paperSession, type, component)) {
    const reason = type === "pm" ? "Pre-release PDF unavailable in this archive" : "PDF unavailable in this archive";
    return `<span id="${id}" class="catalog-chip is-missing">${label}<small>${reason}</small></span>`;
  }
  const filename = localPaperFilename(paperSession, type, component);
  const url = escapeHtml(paperPdfUrl(paperSession, type, component));
  return `<div class="catalog-file catalog-chip" id="${id}">
    <button type="button" data-question-preview-pdf-url="${url}" aria-label="Preview ${title.toLowerCase()} ${component}">Preview ${label}</button>
    <a href="${url}" download="${filename}" aria-label="Download ${title.toLowerCase()} ${component} PDF">Download</a>
  </div>`;
}

function archivePaperTarget(hash) {
  const file = hash?.match(/^#paper-chip-(0478|9618)-([msw]\d{2})-(?:qp|ms|in|pm)-([1-4][1-3])$/);
  const session = hash?.match(/^#paper-session-([msw]\d{2})-([1-4])$/);
  if (!file && !session) return null;
  const [code, sessionKey, paper] = file ? [file[1], file[2], file[3][0]]
    : [Number(session[2]) > 2 ? "9618" : "0478", session[1], session[2]];
  const syllabusId = code === "9618" ? advancedSyllabusId : defaultSyllabusId;
  const containerId = code === "9618" ? "pastPaperArchive9618" : "pastPaperArchive";
  const catalog = $(containerId);
  const filter = archiveFilterFor(syllabusId);
  if (filter && (session || filter.value) && filter.value !== paper) {
    filter.value = paper;
    renderPastPaperArchive(containerId, syllabusId);
  }
  return targetFromHash(hash) || $(catalogSessionId(code, sessionKey)) || catalog?.querySelector(".older-catalog") || catalog;
}

function handlePaperSourceClick(event) {
  const sourceTag = event.target.closest(".paper-source-tag");
  if (!sourceTag || event.defaultPrevented || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;

  const hash = sourceTag.hash;
  if (!scrollToAnchorTarget(hash, { focusTarget: true })) return;
  event.preventDefault();
  document.querySelectorAll(".catalog-chip.is-targeted").forEach(chip => chip.classList.remove("is-targeted"));
  targetFromHash(hash)?.classList.add("is-targeted");
}

function renderChapterOne() {
  const board = $("chapterOneBoard");
  if (!board) return;

  board.innerHTML = chapterOneSections
    .map(
      (section) => `
      <details class="chapter-card" id="${chapterOneId(section.number)}" ${Number(section.number) <= 3 ? "open" : ""}>
        <summary>
          <span class="chapter-number">${section.number}</span>
          <span class="chapter-title">${section.title}</span>
          <span class="chapter-tag">${section.tag}</span>
        </summary>
        <p>${section.summary}</p>
        <ul>
          ${section.bullets.map((bullet) => `<li>${bullet}</li>`).join("")}
        </ul>
        <div class="term-row">
          ${section.terms.map((term) => `<span>${term}</span>`).join("")}
        </div>
      </details>
    `
    )
    .join("");
}

function chapterOneId(number) {
  return `chapter-one-${slugPart(number)}`;
}

function setChapterDetails(open) {
  document.querySelectorAll(".chapter-card").forEach((card) => {
    card.open = open;
  });
}

function scoreTopic(topic, paperText, syllabusText, allText) {
  const paperHits = countHits(paperText, topic.keywords);
  const syllabusHits = countHits(syllabusText, topic.keywords);
  const totalHits = countHits(allText, topic.keywords);
  const coverage = totalHits === 0 ? 0 : Math.min(100, Math.round((syllabusHits / Math.max(1, paperHits + syllabusHits)) * 150));
  const recurrenceBoost = Math.min(34, paperHits * 4);
  const priority = Math.min(100, Math.round(totalHits * 7 + recurrenceBoost));
  const matched = topic.keywords.filter((keyword) => new RegExp(`\\b${escapeRegExp(keyword)}\\b`, "i").test(allText));

  return {
    ...topic,
    paperHits,
    bookHits: syllabusHits,
    totalHits,
    coverage,
    priority,
    matched
  };
}

function buildChecklist(results) {
  const threshold = Number($("targetScore").value);
  return results
    .filter((topic) => topic.priority > 0)
    .slice(0, 12)
    .map((topic, index) => ({
      id: index + 1,
      topic: topic.name,
      priority: topic.priority,
      coverage: topic.coverage,
      status: topic.priority >= threshold ? "urgent" : topic.priority >= 45 ? "important" : "review",
      action: topic.focus,
      evidence: evidenceSentence(topic),
      keywords: topic.matched.slice(0, 7)
    }));
}

function renderSummary(totalSignals) {
  const top = state.results[0];
  const coverage = state.results.filter((item) => item.totalHits > 0);
  const avgCoverage = coverage.length
    ? Math.round(coverage.reduce((sum, item) => sum + item.coverage, 0) / coverage.length)
    : 0;
  $("docCount").textContent = state.docs.length;
  $("wordCount").textContent = totalSignals.toLocaleString();
  $("hotTopic").textContent = top && top.priority ? top.name.split(" ")[0] : "-";
  $("coverageScore").textContent = `${avgCoverage}%`;
}

function renderTopics() {
  $("topicList").innerHTML = state.results
    .filter((topic) => topic.totalHits > 0)
    .slice(0, 10)
    .map(
      (topic) => `
      <article class="topic-card">
        <div class="topic-title">
          <span>${topic.name}</span>
          <span>${topic.priority}%</span>
        </div>
        <div class="bar" aria-hidden="true"><span style="width:${topic.priority}%"></span></div>
        <p>${evidenceSentence(topic)}</p>
        <p><strong>Revision focus:</strong> ${topic.focus}</p>
      </article>
    `
    )
    .join("");
}

function renderChecklist() {
  $("checklistItems").innerHTML = state.checklist
    .map(
      (item) => `
      <li>
        <strong>${item.topic} <span aria-label="priority">(${item.status}, ${item.priority}%)</span></strong>
        <p>${item.action}</p>
        <p>${item.evidence}</p>
      </li>
    `
    )
    .join("");
}

function renderPractice(serverPrompts = null) {
  const prompts = serverPrompts || state.checklist.slice(0, 6).map((item) => practicePrompt(item));
  $("practicePrompts").innerHTML = prompts.length
    ? prompts.map((prompt) => `<div class="practice-item"><p>${prompt}</p></div>`).join("")
    : `<p>Run an analysis first, then generate practice prompts.</p>`;
}

function practicePrompt(item) {
  const command = {
    "Algorithms and problem solving": "Create a trace table for a loop-based algorithm, then explain the final output.",
    "Programming constructs": "Write pseudocode for a small validation routine using selection and iteration.",
    Databases: "Design a table with suitable fields and keys, then write one query that filters the records.",
    "Boolean logic": "Draw the truth table for a compound logic statement and simplify the output pattern.",
    Networks: "Compare two network setups for a school and justify the safer option.",
    "Cyber security": "Identify threats in a login scenario and recommend controls with reasons."
  }[item.topic];

  return command || `Write an exam-style answer that explains ${item.topic.toLowerCase()} in a practical scenario, using precise technical vocabulary.`;
}

function evidenceSentence(topic) {
  const words = topic.matched.length ? topic.matched.slice(0, 5).join(", ") : "no exact keywords";
  return `Found ${topic.paperHits} built-in paper signals and ${topic.bookHits} syllabus-era signals. Matched terms: ${words}.`;
}

function countHits(text, keywords) {
  const lower = text.toLowerCase();
  return keywords.reduce((total, keyword) => {
    const matches = lower.match(new RegExp(`\\b${escapeRegExp(keyword.toLowerCase())}\\b`, "g"));
    return total + (matches ? matches.length : 0);
  }, 0);
}

function countWords(text) {
  return (text.trim().match(/\b[\w'-]+\b/g) || []).length;
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function checklistMarkdown() {
  return [
    "# CAIE Computer Science Revision Checklist",
    "",
    ...state.checklist.map(
      (item) => `- [ ] **${item.topic}** (${item.status}, ${item.priority}%) - ${item.action} Evidence: ${item.evidence}`
    )
  ].join("\n");
}

function checklistCsv() {
  const rows = [["topic", "status", "priority", "coverage", "action", "evidence"]];
  state.checklist.forEach((item) => {
    rows.push([item.topic, item.status, item.priority, item.coverage, item.action, item.evidence]);
  });
  return rows.map((row) => row.map(csvCell).join(",")).join("\n");
}

function csvCell(value) {
  return `"${String(value).replaceAll('"', '""')}"`;
}

function download(filename, content, type) {
  if (!state.checklist.length) {
    analyzeMaterials();
  }
  const blob = new Blob([content], { type });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.click();
  URL.revokeObjectURL(url);
}

if ($("manualText") && $("paperFocus") && $("targetScore")) {
  analyzeMaterials();
}
