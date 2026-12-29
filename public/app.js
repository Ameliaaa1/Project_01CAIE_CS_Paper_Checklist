if (!globalThis.PaperLensData || !globalThis.PaperLensSyllabus) {
  throw new Error("PaperLens shared data did not load. Load paperlens-data.js and 9618.js before app.js.");
}
const paperLensData = globalThis.PaperLensSyllabus.current(globalThis.PaperLensData);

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
const questionSuggestionHistoryStorageKey = "paperlensSuccessfulQuestionSearchHistoryV3:";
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
  auth: { loggedIn: false, purchased: false, betaMode: undefined, aiCoachQuota: null, user: null }
};

const $ = (id) => document.getElementById(id);
let sectionQuestionIndexRequest;
let revisionNotesRequest;
let revisionNotes;
let checkedSyllabusItems;
let loadedChecklistOwner;
let confirmedChecklistOwner = null;
const syllabusChecklistIndex = syllabusProgressIndex();
const notesAsset = "/assets/notes-2026.json";
const notesStatus = {
  PERSONAL: "Based on personal exam notes",
  REFERENCE: "Based on course references",
  PENDING: "Exam practice · Notes pending",
};
let questionFinderRequest = 0;
let questionFinderLoading = false;
let practiceAuthQuestionId = "";
let practiceReturnTop = 0;
let practiceRequest = 0;
let practiceOpenRequest = 0;
let practiceAccountScope = null;
let practiceAccountReady;
let accountRequest = 0;
let accountRefresh;
let accessRedeemPending = false;
const progressFallback = new Map();
let coachBalanceBatch = null;
const modalLayers = [];
const modalInertBefore = new Map();
const courseDrawerViewport = window.matchMedia?.("(max-width: 760px)");
const reduceMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)");
let sidebarScrollFrame = false;

const revision = window.PaperLensRevision?.create({
  owner: () => confirmedChecklistOwner,
  sectionFor: revisionSection,
  bank: loadSectionQuestionIndex,
  escape: escapeHtml
});

function revisionSection(key) {
  if (!syllabusChecklistIndex.sections.has(key)) return null;
  const [syllabus, paper, code] = key.split(":");
  const section = syllabusPapers(syllabus)[paper].flatMap(chapter => chapter.sections).find(item => item.code === code);
  return { title: sectionDisplayTitle(section), anchor: sectionId(code, syllabus, paper), course: sectionCoursePaper(syllabus, paper) };
}

function refreshRevision() {
  if (!revision) return;
  const panel = $("revisionContent");
  if (!panel) return;
  if (!confirmedChecklistOwner || $("my-revision")?.hidden) {
    panel.replaceChildren();
    return;
  }
  const scope = document.activeElement?.closest?.("[data-question-practice-id]")?.dataset.questionPracticeId;
  revision.render(panel).then(() => {
    if (!scope || document.activeElement !== document.body) return;
    const next = [...panel.querySelectorAll("[data-question-practice-id]")].find(button => button.dataset.questionPracticeId === scope);
    (next || $("my-revision").querySelector("h1"))?.focus({ preventScroll: true });
  });
}

$("revisionContent")?.addEventListener("click", event => {
  const remove = event.target.closest("[data-revision-delete]");
  if (remove && revision && window.confirm("Delete this practice history from this browser? Drafts and checklist ticks will stay.")) {
    revision.clear(remove.dataset.revisionDelete);
    refreshRevision();
    $("my-revision").querySelector("h1")?.focus();
  }
  const notes = event.target.closest("[data-review-notes]");
  if (notes) {
    const panel = targetFromHash(notes.hash)?.querySelector("[data-notes-section]");
    if (panel) panel.open = true;
  }
});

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
$("accessPlansClose")?.addEventListener("click", closeAccessPlans);
$("accessRedeemForm")?.addEventListener("submit", redeemAccessCode);
$("accessPlansModal")?.addEventListener("click", event => {
  if (event.target === event.currentTarget) closeAccessPlans();
});
document.addEventListener("click", event => {
  const trigger = event.target.closest("[data-access-plans]");
  if (trigger) openAccessPlans(trigger);
});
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
document.querySelectorAll(".question-syllabus-input").forEach(input => {
  input.addEventListener("change", resetQuestionFinderResults);
});
$("questionFinderResetScope")?.addEventListener("click", () => {
  document.querySelectorAll(".question-syllabus-input").forEach(input => { input.checked = true; });
  resetQuestionFinderResults();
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
$("practiceWorkArea")?.addEventListener("submit", submitPracticeAnswer);
$("practiceWorkArea")?.addEventListener("click", handlePracticeWorkspaceClick);
$("issueForm")?.addEventListener("submit", submitIssue);
$("issueEdit")?.addEventListener("click", () => setIssuePreview(false));
$("issueClose")?.addEventListener("click", closeIssue);
$("practiceWorkArea")?.addEventListener("focusin", highlightPracticeScope);
$("practicePreviewButton")?.addEventListener("click", openActivePracticePreview);
$("practicePartList")?.addEventListener("click", handlePracticePartClick);
bindPracticeDraftInputs();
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
  if (event.key === "paperlensSessionChangedV1") {
    // Only a change notification crosses tabs. Verify the cookie with the server.
    refreshAccountOnReturn({ force: true });
    return;
  }
  if (event.key === null || event.key === searchHistoryKey()) renderQuestionFinderHistory();
  if (event.key === null || revision?.owns(event.key)) refreshRevision();
  if (event.key === null || event.key.startsWith(progressPrefix())) {
    if (event.key === null) progressFallback.clear();
    else progressFallback.delete(event.key);
    refreshProgressDisplay();
  }
  if (!confirmedChecklistOwner ||
      (event.key !== null && !event.key.startsWith(syllabusProgressStorageKey(confirmedChecklistOwner)))) return;
  loadedChecklistOwner = undefined;
  syncSyllabusProgress();
});
document.addEventListener("click", handleSectionQuestionClick);
document.addEventListener("keydown", handleModalKeys);
$("questionFinderSearch")?.addEventListener("click", async (event) => {
  if (accountRefresh) return;
  const remove = event.target.closest("[data-question-history-remove]");
  if (remove) {
    writeQuestionSearchHistory(loadQuestionSearchHistory().filter(query => query !== remove.dataset.questionHistoryRemove));
    renderQuestionFinderHistory();
    ($("questionFinderHistory")?.querySelector("[data-question-history-remove]") || $("questionFinderInput"))?.focus();
    return;
  }
  const button = event.target.closest("[data-question-history-query]");
  const input = $("questionFinderInput");
  if (!button || !input || button.disabled) return;
  input.value = button.dataset.questionHistoryQuery;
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
      const locked = isLockedChapter(chapter);
      return `
      <article class="syllabus-chapter ${locked ? "is-locked" : ""}" id="${chapterId(chapter.chapter, syllabusId, paperKey)}" data-access-locked="${locked}">
        <h3>${chapter.chapter}. ${chapter.title}</h3>
        ${syllabusProgressMarkup(syllabusKey(syllabusId, paperKey, "chapter-" + chapter.chapter), chapter.title + " checklist progress")}
        ${chapterSectionList(chapter, syllabusId, paperKey, locked)}
        ${locked ? lockedOverlay("View the plans to open this chapter.") : ""}
      </article>
    `;
    })
    .join("");
}

function chapterSectionList(chapter, syllabusId, paperKey, locked) {
  return `
    <div class="syllabus-section-list" ${locked ? "inert" : ""}>
      ${chapter.sections
        .map((section, index) => {
          const key = syllabusKey(syllabusId, paperKey, section.code);
          return `
          <details class="syllabus-section" id="${sectionId(section.code, syllabusId, paperKey)}"${!locked && String(chapter.chapter) === "1" && index === 0 ? " open" : ""}>
            <summary class="syllabus-section-heading">
              <span>${sectionDisplayTitle(section)}</span>
              <span class="section-scope" data-section-course-paper>${sectionCoursePaper(syllabusId, paperKey)}</span>
            </summary>
            <div class="syllabus-section-workbench">
              ${revisionNotesMarkup(key, { practiceMarkup: sectionExamQuestions(section, syllabusId, paperKey) })}
              <section class="section-checklist-block" aria-label="Section checklist">
                <h4>Checklist</h4>
                ${syllabusProgressMarkup(key, section.title + " checklist progress")}
                ${sectionChecklist(section, key, locked)}
              </section>
            </div>
          </details>
        `;
        })
        .join("")}
    </div>
  `;
}

function hasFullAccess() {
  return Boolean(state.auth.loggedIn && (state.auth.purchased || state.auth.betaMode || state.auth.user?.hasFullAccess));
}

function isLockedChapter(chapter) {
  return !hasFullAccess() && String(chapter.chapter) !== "1";
}


function accessPlansButton(label) {
  return `<button class="practice-preview-link access-plan-trigger" type="button" data-access-plans>${escapeHtml(label)}</button>`;
}

function lockedOverlay(message) {
  return `<div class="locked-overlay"><p>${escapeHtml(message)}</p>${accessPlansButton("Unlock full access")}</div>`;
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
  try { localStorage.setItem("paperlensSessionChangedV1", String(Date.now())); } catch {}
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
  const prior = state.auth;
  const loggedIn = Boolean(user?.id);
  const purchased = loggedIn && Boolean(access?.hasPaidEntitlement ?? user?.hasPaidEntitlement ?? user?.purchased);
  const betaMode = access?.betaMode ?? user?.betaMode ?? prior.betaMode;
  const aiCoachQuota = loggedIn ? access?.aiCoachQuota || user?.aiCoachQuota || null : null;
  const identityChanged = prior.user?.id !== user?.id;
  if (identityChanged) coachBalanceBatch = null;
  const previousFullAccess = hasFullAccess();
  state.auth = { loggedIn, purchased, betaMode, aiCoachQuota, user: user || null };
  if ((identityChanged || previousFullAccess && !hasFullAccess()) && practiceAccountScope !== null) {
    resetPracticeAccountView();
    state.questionAccess = null;
    if (identityChanged && $("questionFinderInput")) $("questionFinderInput").value = "";
    resetQuestionFinderResults();
  }
  practiceAccountScope = user?.id ? `user:${user.id}` : "guest";
  confirmedChecklistOwner = verified ? practiceAccountScope : null;
  refreshRevision();
  renderQuestionFinderHistory();
  if (identityChanged || previousFullAccess !== hasFullAccess()) {
    refreshAccessControlledContent();
    restoreAnchorLocation();
  } else applyAccessState();
  syncSyllabusProgress();
  if (access) renderQuestionFinderAccess(access);
  refreshPracticeCoachActions();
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

function refreshAccountOnReturn({ force = false } = {}) {
  if (accountRefresh && !force) return accountRefresh;
  if (force) {
    resetPracticeAccountView();
    resetQuestionFinderResults();
    if ($("questionFinderInput")) $("questionFinderInput").value = "";
    confirmedChecklistOwner = null;
    refreshRevision();
    renderQuestionFinderHistory();
  }
  const checking = syncAuthStateFromServer();
  practiceAccountReady = accountRefresh = checking;
  if (force || state.auth.loggedIn) document.body.classList.add("is-revalidating-account");
  checking.finally(() => {
    if (accountRefresh !== checking) return;
    accountRefresh = undefined;
    document.body.classList.remove("is-revalidating-account");
  });
  return checking;
}

function updateAccessPlansUi() {
  const { loggedIn, purchased, betaMode, aiCoachQuota } = state.auth;
  const planSummary = $("accessFreeSummary");
  const planContent = $("accessFreeContent");
  const planCoach = $("accessFreeCoach");
  const redeem = $("accessRedeemForm");
  const guest = $("accessGuestLinks");
  if (redeem) redeem.hidden = !loggedIn || purchased;
  if (guest) guest.hidden = loggedIn;
  if (planSummary) planSummary.textContent = betaMode === false
    ? "A free account includes the preview syllabus, recent papers and trial searches."
    : "With an account during the public beta, search and practise across the full archive.";
  if (planContent) planContent.textContent = betaMode === false
    ? "Preview Checklist chapters, Notes, papers and mark schemes"
    : "Full Checklist, Notes, papers and mark schemes";
  if (planCoach) planCoach.textContent = Number.isInteger(aiCoachQuota?.limit) && loggedIn && !purchased
    ? `${aiCoachQuota.limit} AI Coach requests per day` : "Daily AI Coach allowance";
}

function openAccessPlans(trigger) {
  const status = $("accessRedeemStatus");
  status.textContent = state.auth.purchased ? "Full Access is already active on this account." : "";
  status.classList.remove("is-error");
  updateAccessPlansUi();
  showModalLayer("accessPlansModal", "access-plans-open", $("accessPlansTitle"), trigger);
}

function closeAccessPlans() {
  if (!hideModalLayer("accessPlansModal", "access-plans-open")) return;
  $("accessRedeemCode").value = "";
  $("accessHelp").open = false;
}

async function redeemAccessCode(event) {
  event.preventDefault();
  const input = $("accessRedeemCode");
  const button = event.currentTarget.querySelector('button[type="submit"]');
  const status = $("accessRedeemStatus");
  const accountId = state.auth.user?.id;
  const code = input.value.trim();
  if (!accountId || !code || accessRedeemPending) return;
  accessRedeemPending = true;
  button.disabled = true;
  status.textContent = "Checking your code…";
  status.classList.remove("is-error");
  try {
    const { ok, user, access, message } = await questionApi("/api/access/redeem", { code });
    if (state.auth.user?.id !== accountId) return;
    if (!ok || user?.id !== accountId) throw new Error("Access could not be confirmed.");
    accountRequest++;
    acceptAccount(user, access);
    input.value = "";
    status.textContent = message || "Full Access is now active.";
    if (!$("accessPlansModal").hidden && $("accessRedeemForm").hidden) $("accessPlansClose").focus();
  } catch (error) {
    if (state.auth.user?.id !== accountId) return;
    status.textContent = error.status === 429 ? "Too many attempts. Try again later."
      : error.status && error.status < 500 ? error.message
        : "Could not verify the code. Try again or request support below.";
    status.classList.add("is-error");
  } finally {
    button.disabled = false;
    accessRedeemPending = false;
  }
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

  const { loggedIn, purchased, betaMode, aiCoachQuota } = state.auth;
  if (status) {
    const quota = aiCoachQuota;
    status.textContent = !loggedIn ? "Guest preview" : purchased ? "Full Access"
      : betaMode && Number.isInteger(quota?.remaining) ? `Free Beta · AI Coach ${quota.remaining}/${quota.limit} left`
        : betaMode ? "Free Beta" : "Account preview";
    if (loggedIn) status.setAttribute("data-access-badge", purchased ? "full" : betaMode ? "beta" : "preview");
    else status.removeAttribute("data-access-badge");
  }

  const plans = $("accountPlansButton");
  if (plans) {
    plans.hidden = !loggedIn;
    plans.textContent = hasFullAccess() ? "Plans & Redeem" : "Unlock full access";
  }
  if (logoutButton) {
    logoutButton.hidden = !loggedIn;
    logoutButton.style.display = loggedIn ? "" : "none";
  }
  if (accessMeter) accessMeter.textContent = status?.textContent || "";
  updateAccessPlansUi();
}

function updateLockedContent() {
  document.querySelectorAll("[data-access-locked]").forEach((node) => {
    const locked = node.dataset.accessLocked === "true" && !hasFullAccess();
    node.classList.toggle("is-locked", locked);
    node.querySelector(".syllabus-section-list")?.setAttribute("aria-disabled", String(locked));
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
  const originalKey = paperLensData.progressKeys.get(sectionKey + "|" + text) || sectionKey;
  return JSON.stringify([originalKey, text.normalize("NFC").replace(/\s+/g, " ").trim()]);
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
  const complete = done === total;
  const kind = syllabusChecklistIndex.sections.has(key)
    ? "Section" : key.split(":").at(-1).startsWith("chapter-") ? "Chapter" : "Paper";
  return `<div class="checklist-progress${complete ? " is-complete" : ""}" data-study-progress="${escapeHtml(key)}">
    <progress value="${done}" max="${total}" aria-label="${escapeHtml(label)}"></progress>
    <span data-checklist-count>${done} / ${total} checked</span>
    <small class="checklist-completion" data-checklist-completion${complete ? "" : " hidden"}><strong>Congratulations!</strong> ${kind} checklist complete.</small>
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
        <span>${syllabusPointMarkup(item)}</span>
      </label></li>`;
    }).join("")}
  </ul>`;
}

function syllabusPointMarkup(text) {
  const heading = /^([^:\r\n]{1,60}:)\s+(.+)$/.exec(text);
  return heading ? `<strong>${escapeHtml(heading[1])}</strong> ${escapeHtml(heading[2])}` : escapeHtml(text);
}

function fillSyllabusProgress() {
  document.querySelectorAll("[data-study-progress]").forEach(node => {
    const { done, total } = syllabusProgressCount(node.dataset.studyProgress);
    const complete = total > 0 && done === total;
    const progress = node.querySelector("progress");
    const count = node.querySelector("[data-checklist-count]");
    const completion = node.querySelector("[data-checklist-completion]");
    if (progress) progress.value = done;
    if (count) count.textContent = `${done} / ${total} checked`;
    if (completion) completion.hidden = !complete;
    node.classList.toggle("is-complete", complete);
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

function revisionNotesMarkup(key, { practiceMarkup = "" } = {}) {
  const record = revisionNotes?.sections[key];
  return `<details class="section-notes" data-notes-section="${escapeHtml(key)}">
    <summary><span>Revision notes</span>
      <small data-notes-status>${record ? notesStatus[record.coverage] : ""}</small></summary>
    <div class="notes-content" data-notes-content></div>
    ${practiceMarkup}
  </details>`;
}

function markNoteKeywords(text, keywords = []) {
  const terms = keywords.filter(Boolean).sort((left, right) => right.length - left.length);
  if (!terms.length) return escapeHtml(text);
  const pattern = new RegExp(String.raw`(?<![\p{L}\p{N}])(${terms.map(escapeRegExp).join("|")})(?![\p{L}\p{N}])`, "giu");
  return text.split(pattern).map((part, index) => index % 2 ? `<strong>${escapeHtml(part)}</strong>` : escapeHtml(part)).join("");
}

function validRevisionBlock(block, text) {
  if (!text(block?.title)) return false;
  const list = (items, check, size) => Array.isArray(items) && items.length > 0 &&
    (size === undefined || items.length === size) && items.every(check);
  const optionalText = value => value === undefined || text(value);
  if (block.keywords !== undefined && (!Array.isArray(block.keywords) ||
      !block.keywords.every(word => text(word) && word === word.trim()))) return false;
  const entry = item => text(item?.label) && text(item.text) && optionalText(item.example);
  const byte = value => text(value) && /^[01]{8}$/.test(value);
  const weights = block.weights;
  const validWeights = signed => text(weights?.label) && list(weights.values,
    (value, i) => value === (signed && i === 0 ? -128 : 2 ** (7 - i)), 8);
  switch (block.type) {
    case "flow":
      return text(block.text) && list(block.stages, stage => text(stage?.name) && optionalText(stage.detail)) &&
        block.stages.length >= 2;
    case "comparison":
      return optionalText(block.text) && list(block.columns, text) && block.columns.length >= 2 && block.columns.length <= 4 &&
        list(block.rows, row => list(row, text, block.columns.length)) &&
        (block.weights === undefined || validWeights(false));
    case "steps":
      return list(block.steps, entry);
    case "pair":
      return optionalText(block.text) && list(block.items, entry, 2);
    case "code":
      return text(block.text) && text(block.code) && optionalText(block.result);
    case "limits":
      return text(block.text);
    case "addition":
      return list(block.rules, text) && list(block.operands, byte, 2);
    case "shifts":
      return byte(block.before) && list(block.directions, dir => text(dir?.label) && text(dir.text) && byte(dir.after), 2);
    case "complement":
      return validWeights(true) && text(block.range) && text(block.text) &&
        list(block.steps, step => text(step?.label) && byte(step.bits));
    case "mistakes":
      return list(block.items, text);
    default:
      return false;
  }
}

function renderByteAddition([a, b]) {
  // A carry belongs above the column that receives it, outside the byte for the final carry.
  let carry = 0;
  let carries = "";
  for (let i = 7; i >= 0; i--) {
    carries = (carry ? "1" : " ") + carries;
    carry = Math.floor((Number(a[i]) + Number(b[i]) + carry) / 2);
  }
  const left = parseInt(a, 2);
  const right = parseInt(b, 2);
  const sum = left + right;
  const stored = sum % 256;
  return `<figure class="note-addition">
    <table aria-label="8-bit unsigned addition"><tbody>
      <tr><th scope="row">Carries</th><td>${carries}</td></tr>
      <tr><td></td><td>${escapeHtml(a)}</td></tr>
      <tr><td>+</td><td>${escapeHtml(b)}</td></tr>
    </tbody><tfoot><tr><td><span>Carry out</span>${carry}</td><td>${stored.toString(2).padStart(8, "0")}</td></tr></tfoot></table>
    <figcaption><code>${left} + ${right} = ${sum}</code>The register keeps the eight bits to the right of the line. Their value is ${stored}.</figcaption>
  </figure>`;
}

// Match the original prose before escaping it. Share the first occurrence across a block.
function revisionBlockProse(keywords = []) {
  if (!keywords.length) return escapeHtml;
  const words = [...keywords].sort((a, b) => b.length - a.length).map(escapeRegExp).join("|");
  const pattern = new RegExp(String.raw`(?<![\p{L}\p{M}\p{N}_-])(?:${words})(?![\p{L}\p{M}\p{N}_-])`, "giu");
  const seen = new Set();
  return text => {
    let html = "";
    let end = 0;
    let count = 0;
    for (const match of text.matchAll(pattern)) {
      const key = match[0].toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      const unit = /^\d+ [a-z]{1,6}$/.test(key) ? ' class="note-quantity"' : "";
      html += escapeHtml(text.slice(end, match.index)) + `<mark${unit}>${escapeHtml(match[0])}</mark>`;
      end = match.index + match[0].length;
      if (++count === 2) break;
    }
    return html + escapeHtml(text.slice(end));
  };
}

function renderRevisionBlock(block) {
  const html = escapeHtml;
  const prose = revisionBlockProse(block.keywords);
  const description = block.text ? `<p>${prose(block.text)}</p>` : "";
  const sample = example => example ? `<code>${html(example)}</code>` : "";
  const pair = items => `<div class="note-pair">${items.map(({ label, text, example }) =>
    `<div><h5>${html(label)}</h5><p>${prose(text)}</p>${sample(example)}</div>`).join("")}</div>`;
  const bullets = items => `<ul>${items.map(item => `<li>${prose(item)}</li>`).join("")}</ul>`;
  const weights = () => `<figure class="note-weights">
    <figcaption>${html(block.weights.label)}${block.type === "complement" ? `<span>${html(block.range)}</span>` : ""}</figcaption>
    <ol>${block.weights.values.map(n => `<li>${html(n).replace("-", "−")}</li>`).join("")}</ol></figure>`;
  let body;
  switch (block.type) {
    case "flow":
      body = `<ol class="note-flow">${block.stages.map(({ name, detail }, i) =>
        `<li>${i ? '<span aria-hidden="true">→</span>' : ""}<span>${html(name)}${detail ? ` <small>(${html(detail)})</small>` : ""}</span></li>`
      ).join("")}</ol>${description}`;
      break;
    case "comparison":
      body = `${description}<div class="note-comparison" data-columns="${block.columns.length}"
        tabindex="0" role="region" aria-label="${html(block.title)}">
        <table><thead><tr>${block.columns.map(col => `<th scope="col">${html(col)}</th>`).join("")}</tr></thead>
        <tbody>${block.rows.map(([label, ...cells]) =>
          `<tr><th scope="row">${html(label)}</th>${cells.map(cell => `<td>${prose(cell)}</td>`).join("")}</tr>`
        ).join("")}</tbody></table>
      </div>${block.weights ? weights() : ""}`;
      break;
    case "steps":
      body = `<ol class="note-methods">${block.steps.map(({ label, text, example }) =>
        `<li><span>${html(label)}</span>${prose(text)}${sample(example)}</li>`).join("")}</ol>`;
      break;
    case "pair":
      body = description + pair(block.items);
      break;
    case "code":
      body = `${description}<figure><pre tabindex="0" aria-label="${html(block.title)}"><code>${html(block.code)}</code></pre>
        ${block.result ? `<figcaption>${prose(block.result)}</figcaption>` : ""}</figure>`;
      break;
    case "limits":
      body = description;
      break;
    case "addition":
      body = bullets(block.rules) + renderByteAddition(block.operands);
      break;
    case "shifts":
      body = pair(block.directions.map(({ label, text, after }) => ({
        label, text, example: `${block.before} → ${after} (${parseInt(block.before, 2)} → ${parseInt(after, 2)})`
      })));
      break;
    case "complement":
      body = `${weights()}${description}<ol class="note-negation">${block.steps.map(({ label, bits }) =>
        `<li><span>${html(label)}<code>${html(bits)}</code></span></li>`).join("")}</ol>`;
      break;
    case "mistakes":
      body = bullets(block.items);
      break;
  }
  return `<section class="note-block note-block-${html(block.type)}"><h4>${html(block.title)}</h4>${body}</section>`;
}

function renderRevisionNote(record) {
  const official = record.official ? `<p class="note-topic-ref">Cambridge syllabus · ${escapeHtml(record.official)}</p>` : "";
  if (record.coverage === "PENDING") {
    return `<p>${record.syntaxGuideOnly
      ? "Section notes are pending. The supplied pseudocode guide covers syntax only."
      : "Section notes are pending. Use the syllabus checklist to plan your revision."}</p>`;
  }
  if (Object.hasOwn(record, "blocks")) {
    return `${official}<div class="note-blocks">${record.blocks.map(renderRevisionBlock).join("")}</div>`;
  }
  return `${official}
    <ul class="notes-key-points">${record.points.map(({ topic, text, keywords }) =>
      `<li><strong class="note-point-label">${escapeHtml(topic || keywords?.[0] || "")}</strong>
        <span class="note-point-text">${markNoteKeywords(text, keywords)}</span></li>`).join("")}</ul>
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
      ${record.pitfalls.map(text => `<li>${escapeHtml(text)}</li>`).join("")}</ul></div>` : ""}`;
}

function validRevisionNote(record, sources) {
  const text = value => typeof value === "string" && value.trim().length > 0;
  if (!Object.hasOwn(notesStatus, record?.coverage) ||
      (record.sources !== undefined && (!Array.isArray(record.sources) ||
        !record.sources.every(ref => text(sources[ref?.id]?.title) && text(ref.locator))))) return false;
  if (record.coverage === "PENDING") {
    return !["blocks", "points", "comparison", "examples", "pitfalls"].some(field => Object.hasOwn(record, field));
  }
  if (!text(record.query)) return false;
  if (Object.hasOwn(record, "blocks")) {
    return Array.isArray(record.blocks) && record.blocks.length > 0 &&
      record.blocks.every(block => validRevisionBlock(block, text));
  }
  return Array.isArray(record.points) && record.points.length > 0 &&
    record.points.every(point => text(point?.text) && (point.topic === undefined || text(point.topic)) &&
      Array.isArray(point.keywords) && point.keywords.every(text)) &&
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
        [...syllabusChecklistIndex.sections].some(key => {
          const record = data.sections[key];
          return !validRevisionNote(record, data.sources) || (record.practiceKeys !== undefined &&
            (!Array.isArray(record.practiceKeys) || !record.practiceKeys.every(id =>
              typeof id === "string" && id.startsWith(key.split(":9618-")[0] + ":9618-"))));
        })) {
      throw new Error("Notes do not match this checklist.");
    }
    revisionNotes = data;
    document.querySelectorAll("[data-notes-section]").forEach(panel => {
      const key = panel.dataset.notesSection;
      const status = panel.querySelector("[data-notes-status]");
      const record = data.sections[key];
      if (status && record) status.textContent = notesStatus[record.coverage];
    });
    return data;
  })().catch(error => {
    revisionNotesRequest = undefined;
    throw error;
  });
  return revisionNotesRequest;
}

let practiceNotesRequest;
async function supplementFor(key) {
  practiceNotesRequest ??= fetch("/assets/section-practice-notes-v1.json")
    .then(response => {
      if (!response.ok) throw new Error("Practice notes unavailable");
      return response.json();
    }).catch(() => { practiceNotesRequest = undefined; return null; });
  const data = await practiceNotesRequest;
  const note = data?.sections?.[key];
  if (data?.version !== 1 || !data.sources || note?.kind !== "EXAM_PRACTICE" ||
      note.coverage !== "REFERENCE" || !validRevisionNote(note, data.sources) ||
      !note.sources?.length || !note.scopeId || exactQuestionFinderId(note.scopeId) !== note.scopeId ||
      !note.scopeId.startsWith("9618-") || note.scopeId.split("-")[3]?.[0] !== key.split(":")[1].slice(5)) return "";
  return `<section class="note-exam"><h4>Exam practice · ${escapeHtml(note.title)}</h4>
    ${renderRevisionNote(note)}
    <p class="note-evidence">${note.sources.map(ref => escapeHtml(ref.locator)).join(" · ")}</p>
    <button type="button" class="rev-action" data-question-practice-id="${escapeHtml(note.scopeId)}">Practise ${escapeHtml(note.scopeId)}</button></section>`;
}

function handleRevisionNotesToggle(event) {
  const panel = event.target;
  if (!panel.matches?.("details[data-notes-section]") || !panel.open || !isVisibleStudyContent(panel)) return;
  const section = panel.closest(".syllabus-section");
  if (!section || section.open) populateRevisionNotes(panel);
}

const pendingNotes = new WeakMap();

function populateRevisionNotes(panel) {
  if (pendingNotes.has(panel)) return pendingNotes.get(panel);
  const request = fillRevisionNotes(panel).finally(() => pendingNotes.delete(panel));
  pendingNotes.set(panel, request);
  return request;
}

async function fillRevisionNotes(panel) {
  const content = panel.querySelector("[data-notes-content]");
  if (!content || ["busy", "ready"].includes(panel.dataset.notesState)) return;
  panel.dataset.notesState = "busy";
  content.setAttribute("aria-busy", "true");
  content.textContent = "Loading notes…";
  try {
    const { sections } = await loadRevisionNotes();
    const key = panel.dataset.notesSection;
    const record = sections[key];
    if (!record) throw new Error("Section notes are unavailable.");
    const extra = (await Promise.all((record.practiceKeys || []).map(supplementFor))).join("");
    content.innerHTML = extra && record.coverage === "PENDING"
      ? extra + '<p class="note-evidence">Full section notes are pending. This example covers one assessed task.</p>'
      : renderRevisionNote(record) + extra;
    panel.dataset.notesState = "ready";
  } catch {
    panel.dataset.notesState = "error";
    content.innerHTML = '<p>Notes could not be loaded.</p><button class="section-list-action" type="button" data-notes-retry>Try again</button>';
  } finally {
    content.removeAttribute("aria-busy");
  }
}

function handleNotesClick(event) {
  const panel = event.target.closest("[data-notes-retry]")?.closest("[data-notes-section]");
  if (panel) populateRevisionNotes(panel);
}

function paperDownloadTargetForSection(section) {
  const syllabusId = syllabusIdForSectionCode(section.code);
  return syllabusDisplayGroups.find((group) => group.syllabusId === syllabusId)?.pastPaperArchiveId || "past-paper-archive";
}

function sectionCoursePaper(syllabusId, paperKey) {
  const code = syllabusId === advancedSyllabusId ? "9618" : "0478";
  return `${code} · Paper ${paperKey.slice(5)}`;
}

function sectionExamQuestions(section, syllabusId = defaultSyllabusId, paperKey = "") {
  const key = syllabusKey(syllabusId, paperKey, section.code);
  return `
    <section class="syllabus-section-practice" data-section-question-index="${escapeHtml(key)}"
        data-section-title="${escapeHtml(section.title)}">
      <h4>Practice questions</h4>
      <div class="section-practice-list" data-section-question-results aria-live="polite"></div>
    </section>
  `;
}

function isVisibleStudyContent(node) {
  const view = node.closest('[data-workspace-view="study"]');
  return Boolean(view && !view.hidden && !node.closest(".syllabus-chapter.is-locked"));
}

function loadOpenSection(section) {
  if (!section?.open || !isVisibleStudyContent(section)) return;
  const notes = section.querySelector("[data-notes-section]");
  if (notes && !notes.dataset.notesState) {
    notes.open = true;
    populateRevisionNotes(notes);
  }
  const practice = section.querySelector("[data-section-question-index]");
  if (practice) return renderSectionQuestionResults(practice);
}

function handleSectionQuestionToggle(event) {
  if (event.target.matches?.("details.syllabus-section")) loadOpenSection(event.target);
}

function loadSectionQuestionIndex() {
  sectionQuestionIndexRequest ??= (async () => {
    const response = await fetch("/api/question-sections?include=excerpt");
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

const pendingSectionQuestionRenders = new WeakMap();

function renderSectionQuestionResults(bank) {
  if (pendingSectionQuestionRenders.has(bank)) return pendingSectionQuestionRenders.get(bank);
  const task = fillSectionQuestionResults(bank).finally(() => pendingSectionQuestionRenders.delete(bank));
  pendingSectionQuestionRenders.set(bank, task);
  return task;
}

async function fillSectionQuestionResults(bank) {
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
    renderSectionPracticeList(results, matches, bank.dataset.sectionTitle);
  } catch {
    bank.dataset.sectionQuestionState = "error";
    results.innerHTML = `<p>Could not load section links. ${fallback}</p>
      <button class="section-list-action" type="button" data-section-question-retry>Try again</button>`;
  }
}

function sectionPracticeCard(match, sectionTitle) {
  const { scopeId, marks, excerpt, printedReference } = match;
  const qp = safeOfficialPdfUrl(match.sourceReferences?.questionPaper);
  const ms = safeOfficialPdfUrl(match.sourceReferences?.markScheme);
  const questionId = rootFinderQuestionId(scopeId);
  const [course, session, , component, question, ...subparts] = scopeId.split("-");
  const season = { M: "F/M", S: "M/J", W: "O/N" }[session?.[0]];
  const paper = questionId && season ? `${course}/${component}/${season}/${session.slice(1)}` : "";
  const label = questionId
    ? questionCardTitle({ id: questionId, matchedReference: printedReference ||
      question.slice(1) + subparts.map(part => `(${part.toLowerCase()})`).join("") })
    : sectionTitle || "Practice question";
  const preview = cleanQuestionText(excerpt);
  const number = questionId.match(/-Q(\d+)$/)?.[1];
  const prompt = number && preview.startsWith(number + " ") ? preview.slice(number.length + 1) : preview;
  const progress = questionProgress(questionId);
  const legacy = match.studyPaperNumber && Number(component[0]) !== match.studyPaperNumber
    ? "Legacy Paper " + component[0] : "";
  const metadata = [paper, legacy, Number.isFinite(marks) ? `${marks} ${marks === 1 ? "mark" : "marks"}` : ""].filter(Boolean);
  return `
    <article class="section-practice-card" data-question-card="${escapeHtml(questionId)}">
      <div class="section-practice-copy">
        <button class="question-card-open section-practice-open" type="button" data-section-question-scope="${escapeHtml(scopeId)}"
          data-question-practice-id="${escapeHtml(scopeId)}">
          <span class="section-practice-meta"><strong>${escapeHtml(label)}</strong>
            ${progressBadge(progress)}
            ${metadata.length ? `<span>${escapeHtml(metadata.join(" · "))}</span>` : ""}</span>
          <span class="section-practice-preview">${escapeHtml(prompt || sectionTitle || "")}</span>
        </button>
        <div class="section-practice-sources">
          ${[["Question paper", qp], ["Mark scheme", ms]].filter(([, url]) => url).map(([source, url]) =>
            `<button class="question-preview-button" type="button" data-question-preview-pdf-url="${escapeHtml(url)}">${source}</button>`).join("")}
        </div>
      </div>
      <button class="question-practice-button" type="button" data-question-practice-id="${escapeHtml(scopeId)}"
        aria-label="${escapeHtml(`Open ${label}${paper ? " from " + paper : ""}`)}">${progress.completed ? "Review" : "Open question"}</button>
    </article>
  `;
}

const sectionQuestionBatchSize = 3;
const sectionPracticeLists = new WeakMap();

function renderSectionPracticeList(list, matches, title) {
  const groups = parallelPaperGroups(matches, match => match.scopeId || match.id,
    match => match.prompt || match.question || match.excerpt || "", 24);
  const page = { groups, title, visible: sectionQuestionBatchSize };
  sectionPracticeLists.set(list, page);
  updateSectionPracticeList(list, page);
}

function updateSectionPracticeList(list, page) {
  const expanded = new Set([...list.querySelectorAll?.(".question-result-variants[open]") || []]
    .map(detail => detail.dataset.variantGroup));
  list.innerHTML = page.groups.slice(0, page.visible).map(group =>
    variantGroupMarkup(group, match => sectionPracticeCard(match, page.title), expanded)).join("") +
    (page.groups.length > page.visible
      ? '<button class="section-list-action" type="button" data-section-question-more>Show more questions</button>'
      : "");
}

function revealSectionPracticeQuestion(list, scopeId) {
  const page = sectionPracticeLists.get(list);
  const index = page?.groups.findIndex(group => group.some(match => (match.scopeId || match.id) === scopeId)) ?? -1;
  if (index < 0) return;
  if (index >= page.visible) {
    page.visible = Math.ceil((index + 1) / sectionQuestionBatchSize) * sectionQuestionBatchSize;
    updateSectionPracticeList(list, page);
  }
  const trigger = [...list.querySelectorAll("[data-section-question-scope]")]
    .find(button => button.dataset.sectionQuestionScope === scopeId);
  const variants = trigger?.closest(".question-result-variants");
  if (variants) variants.open = true;
}

function handleSectionQuestionClick(event) {
  const action = event.target.closest("[data-section-question-retry], [data-section-question-more]");
  if (!action) return;
  const bank = action.closest("[data-section-question-index]");
  if (!bank) return;

  if (action.hasAttribute("data-section-question-retry")) {
    renderSectionQuestionResults(bank);
    return;
  }

  const list = action.closest("[data-section-question-results]");
  const page = sectionPracticeLists.get(list);
  if (!page) return;
  const firstAdded = page.visible;
  page.visible += sectionQuestionBatchSize;
  updateSectionPracticeList(list, page);
  [...list.querySelectorAll("[data-section-question-scope]")]
    .filter(button => !button.closest(".question-result-variants"))[firstAdded]?.focus();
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
        ${points.map(point => `<li>${escapeHtml(point)}</li>`).join("")}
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
renderQuestionFinderHistory();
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
    if (!branch) return;
    closeSidebarSubbranches(branch);
    setSidebarBranch(branch, !branch.classList.contains("is-open"));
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
  else {
    showWorkspace();
    syncSidebarPosition();
  }
}

function handleAnchorClick(event) {
  const link = event.target.closest('a[href^="#"]');
  if (event.defaultPrevented || !link || link.classList.contains("paper-source-tag") ||
      event.button > 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
  if (scrollToAnchorTarget(link.hash, { focusTarget: true })) event.preventDefault();
}

function targetFromHash(hash) {
  if (hash === "#as-logic-gates-notes") return $(sectionId("9618-3.2", advancedSyllabusId, "paper1"));
  if (!hash || hash === "#") return null;

  try {
    return document.getElementById(decodeURIComponent(hash.slice(1)));
  } catch {
    return document.getElementById(hash.slice(1));
  }
}

function showWorkspace(target) {
  const view = target?.closest("[data-workspace-view]") || $("igcse-0478");
  if (!view?.dataset?.workspaceView) return;
  document.querySelectorAll("[data-workspace-view]").forEach(panel => { panel.hidden = panel !== view; });
  refreshRevision();
  const code = view.dataset.workspaceSyllabus;
  const studyHash = code === "9618" ? "#9618-paper-1-checklist" : "#paper-1-checklist";
  if (code) document.querySelector(".topbar .brand")?.setAttribute("href", studyHash);
  for (const tab of document.querySelectorAll("[data-workspace-tab]")) {
    const mode = tab.dataset.workspaceTab;
    if (mode === view.dataset.workspaceView) tab.setAttribute("aria-current", "page");
    else tab.removeAttribute("aria-current");
    if (code && mode === "study") tab.href = studyHash;
    if (code && mode === "archive") tab.href = code === "9618" ? "#9618-past-paper-archive" : "#past-paper-archive";
  }
  if (view.dataset.workspaceView === "study") {
    view.querySelectorAll("details.syllabus-section[open]").forEach(loadOpenSection);
  }
}

function scrollToAnchorTarget(hash, options = {}) {
  let target = targetFromHash(hash) || archivePaperTarget(hash);
  if (!target) return false;
  if (target.matches?.(".checklist-board")) target = target.closest(".paper-group") || target;

  showWorkspace(target);
  if (options.expandSidebar !== false) openSidebarBranch(hash, target);
  for (let details = target.closest("details"); details; details = details.parentElement?.closest("details")) {
    if (details.closest(".syllabus-chapter.is-locked")) break;
    details.open = true;
    if (details.matches(".syllabus-section")) loadOpenSection(details);
    if (details.matches("[data-notes-section]") && isVisibleStudyContent(details)) populateRevisionNotes(details);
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
  // Near the end of Paper 4 the page can be shorter than the requested
  // anchor until the notes arrive. Do not pull a reader back after scrolling.
  const maxTop = document.documentElement?.scrollHeight - window.innerHeight;
  window.scrollTo?.({ top: Math.max(0, top), behavior });
  if (top > maxTop + 1 && target.matches(".syllabus-section")) {
    const loading = pendingNotes.get(target.querySelector("[data-notes-section]"));
    loading?.then(() => {
      if (window.location.hash !== hash || !target.open || !isVisibleStudyContent(target) ||
          Math.abs(window.scrollY - maxTop) > 2) return;
      const y = target.getBoundingClientRect().top + window.scrollY - anchorScrollOffset();
      window.scrollTo({ top: y, behavior: "instant" });
    });
  }
  return true;
}

function anchorScrollOffset() {
  const height = document.querySelector(".topbar")?.getBoundingClientRect().height || 56;
  return height + 16;
}

function setSidebarBranch(branch, expanded) {
  branch.classList.toggle("is-open", expanded);
  branch.querySelector(":scope > .nav-branch-row > button")?.setAttribute("aria-expanded", String(expanded));
}

function closeSidebarSubbranches(branch) {
  branch.querySelectorAll(".nav-branch.is-open").forEach(child => setSidebarBranch(child, false));
}

function sidebarNavLink(links, hash, target) {
  const items = Array.from(links || []);
  const container = target?.closest(".paper-group, .archive-after-finder");
  return items.find(item => item.hash === hash) ||
    (container && items.find(item => item.hash === "#" + container.id));
}

function openSidebarBranch(hash, target) {
  const links = $("sidebarNav")?.querySelectorAll("a[href^='#']");
  const branch = sidebarNavLink(links, hash, target)?.closest(".nav-branch");
  if (!branch) return;
  closeSidebarSubbranches(branch);
  for (let current = branch; current; current = current.parentElement?.closest(".nav-branch")) {
    setSidebarBranch(current, true);
  }
}

function syncSidebarPosition() {
  const links = $("sidebarNav")?.querySelectorAll("a[href^='#']");
  if (!links?.length) return;
  const currentTop = anchorScrollOffset() + 3;
  let active;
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
  setCurrentNavLink(links, null, active?.hash);
}

function setCurrentNavLink(links, target, hash) {
  if (!links?.length) return;
  let current = sidebarNavLink(links, hash, target);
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
    ${syllabusDisplayGroups.map(sidebarSyllabusGroup).join("")}
  `;
}

function sidebarSyllabusGroup(group) {
  const papers = syllabusPapers(group.syllabusId);
  return `
    <div class="nav-branch course-nav-branch">
      ${sidebarBranchHeading(group.targetId, `nav-${group.targetId}`, group.title, 0)}
      <div class="checklist-nav-children" id="nav-${group.targetId}">
        ${group.pastPaperArchiveId ? `<a class="nav-link level-1" href="#${group.pastPaperArchiveId}">Past paper archive</a>` : ""}
        ${group.papers.map((paper) => sidebarPaperGroup({ ...paper, syllabusId: group.syllabusId, chapters: papers[paper.paperKey] || [] })).join("")}
      </div>
    </div>
  `;
}

function sidebarBranchHeading(targetId, childId, label, level) {
  return `
    <div class="nav-branch-row">
      <a class="nav-link level-${level}" href="#${targetId}">${escapeHtml(label)}</a>
      <button type="button" class="nav-branch-toggle" data-course-branch-toggle aria-expanded="false"
        aria-controls="${childId}" aria-label="Contents of ${escapeHtml(label)}"></button>
    </div>
  `;
}

function sidebarPaperGroup(group) {
  const childrenId = `nav-${group.paperId}`;
  return `
    <div class="nav-branch paper-nav-branch">
      ${sidebarBranchHeading(group.paperId, childrenId, group.title, 1)}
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
      ${sidebarBranchHeading(id, `nav-${id}`, `${chapter.chapter}. ${chapter.title}`, 2)}
      <div class="checklist-nav-children" id="nav-${id}">
        ${chapter.sections
          .map((section) => `<a class="nav-link level-3" href="#${sectionId(section.code, syllabusId, paperKey)}">${sectionDisplayTitle(section)}</a>`)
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

  const matches = await findKnowledgeMatchesFromApi(trimmed) ?? findKnowledgeMatches(trimmed);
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
        <strong>${highlightSearchTerm(match.title, trimmed)}</strong>
        <span>${highlightSearchTerm(match.context, trimmed)}</span>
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

async function findKnowledgeMatchesFromApi(query) {
  if (!window.location.protocol.startsWith("http")) return null;
  try {
    const response = await fetch(`/api/search?q=${encodeURIComponent(query)}`);
    if (!response.ok) return null;
    const payload = await response.json();
    return Array.isArray(payload.matches) ? payload.matches : null;
  } catch {
    return null;
  }
}

function findKnowledgeMatches(query) {
  let normalisedQuery = normaliseSearchText(query);
  if (/^k ?m(?:ap|ao)$/.test(normalisedQuery)) normalisedQuery = "karnaugh map";
  const queryTokens = searchTokens(normalisedQuery);
  if (!normalisedQuery || !queryTokens.length) return [];

  return knowledgeSearchIndex()
    .map((entry) => {
      if (queryTokens.filter(token => entry.tokens.includes(token)).length < Math.ceil(queryTokens.length * 2 / 3)) {
        return null;
      }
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
    .filter(Boolean)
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
  if (status) status.textContent = "Search a topic or question ID in the selected syllabuses.";
  if (results) results.innerHTML = "";
  const reset = $("questionFinderResetScope");
  if (reset) reset.hidden = true;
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
  const exactSyllabus = exact.startsWith("9618-") ? advancedSyllabusId : defaultSyllabusId;
  if (!syllabusIds.length || (exact && !syllabusIds.includes(exactSyllabus))) {
    status.textContent = syllabusIds.length
      ? `Select syllabus ${exact.slice(0, 4)} to find this question.`
      : "Select at least one syllabus.";
    const reset = $("questionFinderResetScope");
    if (reset) reset.hidden = false;
    return [];
  }
  setQuestionFinderLoading(true);
  status.textContent = "Searching exam questions…";

  let payload;
  try {
    await practiceAccountReady;
    if (request !== questionFinderRequest) return [];
    payload = exact
      ? await findExactQuestion(exact)
      : await findQuestionMatchesFromApi(trimmed, syllabusIds);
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
  return displayFinderResults(payload, { exact, trimmed, syllabusIds });
}

function displayFinderResults(payload, { exact, trimmed, syllabusIds }) {
  const status = $("questionFinderStatus");
  const resultsContainer = $("questionFinderResults");
  const owner = practiceUserScope();
  if (payload.access) applyFinderAccess(payload.access);
  if (owner !== practiceUserScope()) return [];
  const matches = sortQuestionMatches((payload.matches || []).filter(match => exact || match.assessmentStatus !== withdrawnStatus));
  state.questionMatches = matches;
  if (matches.length) {
    saveQuestionSearchHistory(trimmed);
    renderQuestionFinderHistory();
  }

  const count = `${matches.length} matching question${matches.length === 1 ? "" : "s"}`;
  status.textContent = !matches.length ? "No matching exam questions found."
    : payload.truncated ? `Showing the first ${count}. Narrow your topic or change the selected syllabuses to see more specific matches.`
    : `${count}.`;
  const reset = $("questionFinderResetScope");
  if (reset) reset.hidden = Boolean(matches.length) || syllabusIds.length === 2;

  resultsContainer.innerHTML = matches.length
    ? questionFinderResultGroups(matches)
    : '<p class="question-empty-state">Try a more specific syllabus term, a question ID, or a different syllabus.</p>';
  if (!matches.length && payload.suggestedSections?.length) {
    const options = payload.suggestedSections.map(({sectionKey, query}) => {
      const item = revisionSection(sectionKey);
      return item && query ? `<button class="rev-action" type="button" data-topic-query="${escapeHtml(query)}">${escapeHtml(item.course + " · " + item.title)}</button>` : "";
    }).join("");
    if (options) resultsContainer.insertAdjacentHTML("beforeend", `<div class="finder-topic-options"><strong>Try a related section</strong>${options}</div>`);
  }
  if (payload.recommendations?.length) {
    resultsContainer.insertAdjacentHTML("beforeend", `<section class="question-finder-recommendations">
      <h3>Related suggestions</h3>
      <p>These questions share similar language and may cover a different topic.</p>
      <ul>${payload.recommendations.map(match => `<li><strong>${escapeHtml(match.source || match.id)}</strong> — ${escapeHtml(questionCardSummary(match))}</li>`).join("")}</ul>
    </section>`);
  }
  return matches;
}

function parallelPaperGroups(matches, identity, content, minimumLength) {
  const groups = new Map();
  for (const match of matches) {
    const id = identity(match);
    const variant = String(id).match(/^((?:0478|9618)-[MSW]\d{2}-QP-[1-4])([1-3])-(Q[1-9]\d*(?:-[A-Z]+)*)$/);
    const text = cleanQuestionText(content(match)).trim();
    const key = variant && text.length >= minimumLength ? `${variant[1]}-${variant[3]}:${match.marks ?? ""}:${text}` : id;
    const group = groups.get(key) || [];
    group.push(match);
    groups.set(key, group);
  }
  return [...groups.values()];
}

function variantGroupMarkup([first, ...variants], render, expanded = new Set()) {
  const id = first.scopeId || first.id;
  return render(first) + (variants.length
    ? `<details class="question-result-variants" data-variant-group="${escapeHtml(id)}"${expanded.has(id) ? " open" : ""}>
        <summary>Same question in ${variants.length} other variant paper${variants.length === 1 ? "" : "s"}</summary>
        ${variants.map(render).join("")}
      </details>`
    : "");
}

function questionFinderResultGroups(matches) {
  return parallelPaperGroups(matches, match => match.id, match => match.question, 120)
    .map(group => variantGroupMarkup(group, questionResultMarkup)).join("");
}

function practiceUserScope() {
  return practiceAccountScope;
}

// V3 keeps the question outline separate from each part. Two tabs completing
// different parts never overwrite the other tab's results with a cached map.
const selfReviewOptions = { correct: "Correct", partial: "Partially correct", retry: "Try again" };

function progressPrefix() {
  return "paperlensPracticeProgressV3:" + encodeURIComponent(practiceUserScope() || "") + ":";
}

function progressKey(questionId, scopeId) {
  return progressPrefix() + JSON.stringify([questionId, scopeId || null]);
}

function readPracticeProgress(key) {
  if (progressFallback.has(key)) return progressFallback.get(key);
  try { return JSON.parse(localStorage.getItem(key)); } catch { return null; }
}

function writePracticeProgress(key, value) {
  try {
    if (!practiceUserScope()) throw new Error("No confirmed account");
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, JSON.stringify(value));
    progressFallback.delete(key);
  } catch { progressFallback.set(key, value); }
}

// A pending check coordinates tabs without creating a progress record.
function practiceAttemptKey(view) {
  return progressKey(state.activePracticeQuestion.id, view.part.scopeId) + ":attempt";
}

function partProgress(view) {
  return readPracticeProgress(progressKey(state.activePracticeQuestion.id, view.part.scopeId)) || {};
}

function updatePartProgress(view, record) {
  const question = state.activePracticeQuestion;
  const outline = [...practiceScopeViews.values()].map(item => [item.part.scopeId, item.status]);
  writePracticeProgress(progressKey(question.id), outline);
  writePracticeProgress(progressKey(question.id, view.part.scopeId), record);
  refreshProgressDisplay(question.id);
}

function recordPracticeOutcome(view, outcome, detail) {
  const prior = partProgress(view);
  view.edited = false;
  // Only compact grading metadata goes to localStorage. Never persist the answer here.
  updatePartProgress(view, { last: { ...outcome, at: Date.now() }, previous: prior.last });
  revision?.record(state.activePracticeQuestion, view.part.scopeId, outcome, detail);
}

function questionProgress(questionId) {
  const outline = readPracticeProgress(progressKey(questionId));
  if (!Array.isArray(outline) || !outline.length) {
    // V2 had no scores or visual assessments. It cannot establish completion.
    const legacy = readPracticeProgress(practiceProgressStorageKey + ":" + practiceUserScope());
    const checked = Array.isArray(legacy) && legacy.some(row => row?.[0] === questionId && row[1]?.done?.length);
    return { completed: false, label: checked ? "Previously checked" : "" };
  }
  let reviewed = 0;
  let needsRevision = false;
  let pendingVisual = false;
  for (const entry of outline) {
    if (!Array.isArray(entry)) continue;
    const [id, status] = entry;
    const record = readPracticeProgress(progressKey(questionId, id));
    const last = record?.edited ? null : record?.last;
    if (status === visualSchemeStatus) {
      if (!Object.hasOwn(selfReviewOptions, last?.self)) {
        pendingVisual = true;
        continue;
      }
      needsRevision ||= last.self !== "correct";
    } else if (status === "BOUND" && Number.isInteger(last?.score) && Number.isInteger(last.maxScore)
        && last.score >= 0 && last.score <= last.maxScore) {
      needsRevision ||= last.score < last.maxScore;
    } else continue;
    reviewed++;
  }
  const completed = reviewed === outline.length;
  const label = [completed ? "Completed" : pendingVisual ? "Self-review required" : "In progress",
    needsRevision && "Needs revision"].filter(Boolean).join(" · ");
  return { completed, needsRevision, pendingVisual, label };
}

function isQuestionCompleted(questionId) {
  return questionProgress(questionId).completed;
}

function sortQuestionMatches(matches) {
  return matches.map(match => {
    const progress = questionProgress(match.id);
    return { match, defer: progress.completed && !progress.needsRevision };
  }).sort((a, b) => Number(a.defer) - Number(b.defer)).map(entry => entry.match);
}

function progressBadge(progress) {
  if (!progress.label) return "";
  const tone = progress.needsRevision || progress.pendingVisual ? "needs-review" : progress.completed ? "complete" : "started";
  return `<span class="question-complete-badge" data-progress-tone="${tone}">${escapeHtml(progress.label)}</span>`;
}

function refreshProgressDisplay(questionId) {
  for (const card of document.querySelectorAll("[data-question-card]")) {
    const id = card.dataset.questionCard;
    if ((questionId && questionId !== id) || card.querySelector(".question-withdrawn-badge")) continue;
    const progress = questionProgress(id);
    card.classList.toggle("is-completed", progress.completed);
    const button = card.querySelector(".question-practice-button");
    if (button) button.textContent = progress.completed ? "Review" : "Open question";
    card.querySelector(".question-complete-badge")?.remove();
    card.querySelector(".question-title-line, .section-practice-meta")?.insertAdjacentHTML("beforeend", progressBadge(progress));
  }
  if (!questionId || questionId === state.activePracticeQuestion?.id) {
    for (const view of practiceScopeViews.values()) refreshSelfReview(view);
  }
}

function officialFiguresReady(view) {
  const figures = [...practiceControl(view, "practiceSchemeContent").querySelectorAll("figure")];
  return figures.length > 0 && figures.every(figure => {
    const image = figure.querySelector("img");
    return image?.complete && image.naturalWidth > 0;
  });
}

function refreshSelfReview(view) {
  const container = practiceControl(view, "practiceSelfReview");
  if (!container) return;
  container.hidden = view.status !== visualSchemeStatus;
  if (container.hidden) return;
  const ready = officialFiguresReady(view);
  container.disabled = !ready;
  const record = partProgress(view);
  const choice = !record.edited && record.last?.self;
  for (const button of container.querySelectorAll("[data-self-review]")) {
    button.setAttribute("aria-pressed", String(button.dataset.selfReview === choice));
  }
  const message = container.querySelector("[role=status]");
  if (message) message.textContent = !ready ? "Self-review requires the official scoring figure to load."
    : choice && Object.hasOwn(selfReviewOptions, choice)
    ? "Self-review saved · " + selfReviewOptions[choice] : "Compare your work with the official answer, then select a result.";
}

function recordSelfReview(view, choice) {
  if (view.status !== visualSchemeStatus || !officialFiguresReady(view) || !Object.hasOwn(selfReviewOptions, choice) ||
      practiceControl(view, "practiceOfficialScheme").hidden || practiceControl(view, "practiceShowAnswerButton").hidden) return;
  recordPracticeOutcome(view, { self: choice });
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

$("questionFinderResults")?.addEventListener("click", event => {
  const option = event.target.closest("[data-topic-query]");
  if (!option) return;
  $("questionFinderInput").value = option.dataset.topicQuery;
  $("questionFinderInput").focus();
});

async function findQuestionMatchesFromApi(query, syllabusIds, paperNumbers) {
  return questionApi("/api/question-search", { query, syllabusIds, paperNumbers });
}

function selectedQuestionSyllabusIds() {
  return [...document.querySelectorAll(".question-syllabus-input:checked")].map((input) => input.value);
}

function renderQuestionFinderHistory() {
  const history = $("questionFinderHistory");
  if (!history) return;
  const queries = loadQuestionSearchHistory();
  history.hidden = queries.length === 0;
  const row = history.querySelector(".question-history-row");
  if (row) row.innerHTML = queries.map(query => `<span class="question-history-chip">
    <button type="button" data-question-history-query="${escapeHtml(query)}">${escapeHtml(query)}</button>
    <button type="button" data-question-history-remove="${escapeHtml(query)}" aria-label="Remove ${escapeHtml(query)} from recent searches">×</button>
  </span>`).join("");
  updateQuestionFinderControls();
}

// The shared V2 history has no trustworthy owner. Never import it into a new account.
function searchHistoryKey() {
  return confirmedChecklistOwner ? questionSuggestionHistoryStorageKey + encodeURIComponent(confirmedChecklistOwner) : null;
}

function loadQuestionSearchHistory() {
  const key = searchHistoryKey();
  if (!key) return [];
  try {
    const saved = JSON.parse(localStorage.getItem(key) || "[]");
    return Array.isArray(saved) ? saved.filter(query => typeof query === "string" && query.trim()).slice(0, 6) : [];
  } catch {
    return [];
  }
}

function writeQuestionSearchHistory(history) {
  try {
    const key = searchHistoryKey();
    if (key) localStorage.setItem(key, JSON.stringify(history));
  } catch {}
}

function saveQuestionSearchHistory(query) {
  const value = query.trim();
  if (!value) return;
  const history = loadQuestionSearchHistory().filter(saved => saved.toLowerCase() !== value.toLowerCase());
  writeQuestionSearchHistory([value, ...history].slice(0, 6));
}

function updateQuestionFinderControls() {
  const disabled = questionFinderLoading;
  const searchButton = $("questionFinderSubmit");
  if (searchButton) searchButton.disabled = disabled;
  document.querySelectorAll("[data-question-history-query]").forEach(button => { button.disabled = disabled; });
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
  const quota = $("questionFinderAccessQuota");
  const loginLink = $("questionFinderLoginLink");
  const section = $("question-finder");
  const full = Boolean(access.hasFullAccess ?? (access.purchased || (access.loggedIn && access.betaMode)));
  const searchLocked = Boolean(access.loggedIn && !full && !access.canSearch);
  const trial = Boolean(access.loggedIn && !full);
  const plans = $("finderPlansButton");
  const trialLimit = access.trialLimit ?? 2;
  const exhausted = trial && access.remaining === 0;

  bar?.classList.toggle("has-full-access", full);
  bar?.classList.toggle("is-exhausted", exhausted);
  section?.classList.toggle("is-search-locked", searchLocked);

  if (!access.loggedIn) {
    if (title) title.textContent = access.betaMode ? "Guest preview · Join the free public beta"
      : `Guest preview · ${trialLimit} free searches after log in`;
    if (detail) detail.textContent = access.betaMode ? "Log in or sign up to search and practise across both syllabuses."
      : "Log in or sign up to open questions. Only distinct searches with results use your allowance.";
  } else if (full) {
    if (title) title.textContent = access.hasPaidEntitlement ?? access.purchased
      ? "Full Access · Unlimited searches" : "Free Beta · Unlimited searches";
    if (detail) detail.textContent = "Browse and open past-paper questions across both syllabuses.";
  } else {
    if (title) title.textContent = `${access.remaining} / ${trialLimit} free searches remaining`;
    if (detail) detail.textContent = exhausted
      ? "Repeat a previous search or enter an unlocked question ID. Both are free."
      : "Only distinct searches with results count. Repeat previous searches and open unlocked question IDs for free.";
  }

  if (quota) {
    quota.hidden = !trial;
    quota.textContent = trial ? `${access.remaining} / ${trialLimit} left` : "";
  }
  if (loginLink) loginLink.hidden = Boolean(access.loggedIn);
  if (plans) {
    plans.hidden = Boolean(access.loggedIn && (access.hasPaidEntitlement ?? access.purchased));
    plans.textContent = trial ? "Unlock full access" : "Plans & Access";
  }
  updateQuestionFinderControls();
}

function rootFinderQuestionId(scopeId) {
  return String(scopeId || "").match(/^(?:0478|9618)-[MSW]\d{2}-QP-[1-4][1-3]-Q[1-9]\d*/)?.[0] || "";
}

function saveFinderReturn(scopeId) {
  const questionId = rootFinderQuestionId(scopeId);
  const input = $("questionFinderInput");
  const trigger = modalLayers.find(layer => layer.id === "practiceModal")?.trigger;
  const bank = trigger?.closest("[data-section-question-index]");
  const query = bank ? scopeId : input?.value.trim() || scopeId;
  if (!questionId || exactQuestionFinderId(scopeId) !== scopeId || query.length > 500) return;
  const intent = {
    version: 1, createdAt: Date.now(), returnTo: finderReturnPath,
    query, syllabusIds: selectedQuestionSyllabusIds(), paper: "",
    questionId, scopeId, cardTop: practiceReturnTop,
  };
  if (bank) {
    const sectionKey = bank.dataset.sectionQuestionIndex;
    const [syllabusId, paperKey] = sectionKey.split(":");
    Object.assign(intent, {
      syllabusIds: [syllabusId], paper: paperKey.slice(5),
      sectionKey, sectionAnchor: bank.closest(".syllabus-section").id,
    });
  }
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
  if (intent?.sectionKey && (typeof intent.sectionKey !== "string" ||
      !/^(?:caie-igcse-0478|caie-as-a-level-9618):paper[1-4]:[\w.-]+$/.test(intent.sectionKey) ||
      typeof intent.sectionAnchor !== "string" || !/^[a-z0-9-]+$/i.test(intent.sectionAnchor))) return null;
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
  if (intent.sectionKey) return restoreSectionFinderReturn(intent);
  input.value = intent.query;
  document.querySelectorAll(".question-syllabus-input").forEach(choice => {
    choice.checked = intent.syllabusIds.includes(choice.value);
  });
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
    const paperNumber = Number(intent.paper);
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
      exact: exactQuestionFinderId(intent.query), trimmed: intent.query, syllabusIds: intent.syllabusIds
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
      ? "This question is outside your unlocked searches. Repeat a previous search or enter an unlocked question ID."
      : "Could not restore your question. Your search is ready to run again.";
    input.focus({ preventScroll: true });
  }
}

async function restoreSectionFinderReturn(intent) {
  const section = $(intent.sectionAnchor);
  const bank = section?.querySelector("[data-section-question-index]");
  if (!bank || bank.dataset.sectionQuestionIndex !== intent.sectionKey) return;
  const anchor = "#" + section.id;
  scrollToAnchorTarget(anchor, { behavior: "instant" });
  const notes = bank.closest("[data-notes-section]");
  if (notes) notes.open = true;
  if (intent.expired) {
    section.querySelector("summary")?.focus({ preventScroll: true });
    return;
  }

  const opening = practiceOpenRequest;
  await renderSectionQuestionResults(bank);
  if (!bank.isConnected || window.location.hash !== anchor ||
      !state.auth.loggedIn || opening !== practiceOpenRequest) return;

  const list = bank.querySelector("[data-section-question-results]");
  if (!list) return;
  revealSectionPracticeQuestion(list, intent.scopeId);
  const trigger = [...list.querySelectorAll("[data-question-practice-id]")]
    .find(button => button.dataset.questionPracticeId === intent.scopeId);
  if (trigger) await openPracticeQuestion(intent.scopeId, trigger);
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

function layoutCellStyle(cell, align = cell.textAlign || cell.align) {
  const fill = cell.fill;
  const rules = [
    ["left", "center", "right"].includes(align) && `text-align:${align}`,
    ["top", "middle", "bottom"].includes(cell.verticalAlign) && `vertical-align:${cell.verticalAlign}`,
    Array.isArray(fill) && fill.length === 3 && fill.every(x => Number.isFinite(x) && x >= 0 && x <= 1)
      && `background-color:rgb(${fill.map(x => Math.round(x * 255)).join(",")})`
  ].filter(Boolean);
  return rules.length ? ` style="${rules.join(";")}"` : "";
}

const practiceCheckmark = "✓";
const practiceDrafts = new Map();
let practiceScopeViews = new Map();

function activePracticeView() {
  return practiceScopeViews.get(activePracticePart()?.scopeId);
}

function practiceControlId(view, id) {
  return view?.suffix ? id + "-" + view.suffix : id;
}

function practiceControl(view, id) {
  return $(practiceControlId(view, id));
}

function practiceDraftKey(scopeId = activePracticePart()?.scopeId, question = state.activePracticeQuestion) {
  if (!question || !scopeId) return null;
  const user = practiceUserScope();
  return {
    key: "paperlens.practiceDraft.v1:" + JSON.stringify([user, question.id, scopeId, "free"]),
    persist: user !== null
  };
}

function loadPracticeDraft(draftKey) {
  const empty = { answer: "", fields: {}, visuals: Object.create(null) };
  if (!draftKey) return empty;
  const { key, persist } = draftKey;
  if (practiceDrafts.has(key)) return practiceDrafts.get(key);
  let draft = empty;
  if (persist) {
    try {
      const saved = JSON.parse(sessionStorage.getItem(key) || "null");
      if (saved && typeof saved.answer === "string" && saved.fields
          && typeof saved.fields === "object" && !Array.isArray(saved.fields)) {
        draft = { answer: saved.answer, fields: saved.fields, visuals: Object.assign(Object.create(null),
          saved.visuals && typeof saved.visuals === "object" && !Array.isArray(saved.visuals) ? saved.visuals : {}) };
      }
    } catch {}
  }
  practiceDrafts.set(key, draft);
  return draft;
}

function practiceFieldDraftValue(field, values) {
  const first = typeof values[field.key] === "string" ? values[field.key] : "";
  if (field.kmap) return kmapInputValue(first);
  if (field.checkbox) return first === practiceCheckmark ? first : "";
  const continuations = (field.continuationKeys || []).map(key => typeof values[key] === "string" ? values[key] : "");
  const last = continuations.findLastIndex(value => value !== "");
  return last < 0 ? first : [first, ...continuations.slice(0, last + 1)].join("\n");
}

function resizePracticeAnswerBlock(input) {
  if (!input?.matches?.(".practice-answer-textarea") || window.CSS?.supports("field-sizing", "content")) return;
  input.style.height = "auto";
  input.style.height = `${input.scrollHeight + input.offsetHeight - input.clientHeight}px`;
}

function practiceStoredField(field, draft) {
  const hasOwnValue = Object.hasOwn(draft.fields, field.key);
  return field.migrateAnswer && !hasOwnValue ? draft.answer : practiceFieldDraftValue(field, draft.fields);
}

function clearConflictingPracticeRadioDrafts(view, draft) {
  const selected = new Map();
  for (const field of view.fields.values()) {
    if (field.radioGroup && draft.fields[field.key] === practiceCheckmark) {
      const group = selected.get(field.radioGroup) || [];
      group.push(field.key);
      selected.set(field.radioGroup, group);
    }
  }
  const conflicting = [...selected.values()].filter(group => group.length > 1).flat();
  for (const key of conflicting) delete draft.fields[key];
  return conflicting.length > 0;
}

function practiceWordChoiceStatus(group, limit, reachedLimit = false) {
  const count = group.querySelectorAll("input:checked").length;
  const status = group.querySelector("[data-practice-word-status]");
  if (status) status.textContent = reachedLimit ? `${count} / ${limit} selected. Deselect a choice before adding another.`
    : `${count} / ${limit} selected.`;
}

function syncPracticeDraftInputs(view = activePracticeView()) {
  if (!view) return;
  const draftKey = practiceDraftKey(view.part.scopeId);
  const draft = loadPracticeDraft(draftKey);
  const cleared = clearConflictingPracticeRadioDrafts(view, draft);
  const oldArea = view.retainedTextAreaId;
  const oldAnswer = oldArea && draft.fields[JSON.stringify(["line", oldArea])];
  if (!draft.answer && typeof oldAnswer === "string" && oldAnswer) {
    draft.answer = oldAnswer;
    persistPracticeDraft(draftKey, draft);
  } else if (cleared) {
    persistPracticeDraft(draftKey, draft);
  }
  const answer = practiceControl(view, "practiceAnswer");
  if (answer) {
    answer.value = draft.answer;
    resizePracticeAnswerBlock(answer);
  }
  $("practiceCanonicalContent")?.querySelectorAll("[data-practice-field]").forEach(input => {
    if (input.dataset.practiceScope !== view.part.scopeId) return;
    const field = view.fields.get(input.dataset.practiceField);
    const value = field ? practiceStoredField(field, draft) : "";
    if (input.type === "checkbox" || input.type === "radio") input.checked = value === practiceCheckmark;
    else input.value = value;
    resizePracticeAnswerBlock(input);
  });
  $("practiceCanonicalContent")?.querySelectorAll("[data-practice-word-choice]").forEach(group => {
    if (group.closest("[data-practice-scope]")?.dataset.practiceScope === view.part.scopeId) {
      practiceWordChoiceStatus(group, Number(group.dataset.practiceWordChoice));
    }
  });
}

function archivePracticeFeedback(view) {
  if (!view.checked) return;
  if (view.stepsPending) setPracticeStatus("", false, view);
  const feedback = practiceControl(view, "practiceFeedback");
  feedback.innerHTML = `<div class="practice-previous-review">
    <p>Answer changed · Re-check to grade the current answer.</p>
    <details><summary>Previous attempt</summary>
      <pre>${escapeHtml(view.checked.answer)}</pre>${view.checked.markup}
    </details></div>`;
  view.checked = null;
  renderSchemeSteps(view);
}

function practiceAnswerChanged(view) {
  if (!view?.editable || practiceScopeViews.get(view.part.scopeId) !== view) return;
  archivePracticeFeedback(view);
  const retry = practiceControl(view, "practiceCoachRetry");
  if (retry) retry.hidden = true;
  if (view.part.additionWorksheet) updatePracticeCoachActions(view);
  if (revision) {
    const draft = loadPracticeDraft(practiceDraftKey(view.part.scopeId));
    const hasInput = draft.answer.trim() || Object.values(draft.fields).some(value => value?.trim?.()) ||
      Object.values(draft.visuals).some(entries => entries?.length);
    revision.draft(state.activePracticeQuestion, view.part.scopeId, !!hasInput);
  }
  const key = practiceAttemptKey(view);
  if (readPracticeProgress(key)) writePracticeProgress(key, null);
  const { last, previous, edited } = partProgress(view);
  if ((!view.edited || !edited) && (last || view.status === visualSchemeStatus)) {
    updatePartProgress(view, { last, previous, edited: true });
  }
  view.edited = true;
}

function bindPracticeDraftInputs() {
  $("practiceModal")?.addEventListener("input", ({ target }) => {
    if (target.disabled) return;
    const view = practiceScopeViews.get(target.dataset?.practiceScope);
    if (!view) return;
    const draftKey = practiceDraftKey(view.part.scopeId);
    const draft = loadPracticeDraft(draftKey);
    const fieldKey = target.dataset.practiceField;
    if (target.hasAttribute?.("data-practice-answer")) {
      draft.answer = target.value;
    } else {
      const field = view.fields.get(fieldKey);
      if (!field) return;
      if (field.wordChoice) {
        const group = target.closest("[data-practice-word-choice]");
        const limit = Number(group?.dataset.practiceWordChoice);
        const overLimit = target.checked && group?.querySelectorAll("input:checked").length > limit;
        if (overLimit) target.checked = false;
        if (group) practiceWordChoiceStatus(group, limit, overLimit);
        if (overLimit) return;
      }
      if (field.kmap) target.value = kmapInputValue(target.value);
      if (field.binaryDigit) target.value = target.value.replace(/[^01]/g, "").slice(-1);
      draft.fields[fieldKey] = field.checkbox ? (target.checked ? practiceCheckmark : "") : target.value;
      if (field.kmap) refreshPracticeKmap(field.kmap);
      if (field.radioGroup && target.checked) {
        for (const option of view.fields.values()) {
          if (option.radioGroup === field.radioGroup && option.key !== fieldKey) delete draft.fields[option.key];
        }
      }
      for (const key of field.continuationKeys || []) delete draft.fields[key];
    }
    resizePracticeAnswerBlock(target);
    persistPracticeDraft(draftKey, draft);
    practiceAnswerChanged(view);
    if (view.kmap?.fill === view && view.kmap.loop !== view) practiceAnswerChanged(view.kmap.loop);
  });
}

function printedSlotStyle(widthPoints) {
  return Number.isFinite(widthPoints) && widthPoints > 0 ? ` style="--printed-slot-width:${widthPoints}pt"` : "";
}

function practiceInputMarkup(field, className, { multiline = false, widthPoints } = {}) {
  const attrs = `class="${className}" aria-label="${escapeHtml(field.label)}" data-practice-field="${escapeHtml(field.key)}" data-practice-scope="${escapeHtml(field.scopeId)}"${printedSlotStyle(widthPoints)}`;
  if (field.checkbox) {
    return `<label class="practice-grid-check"><input type="checkbox" value="${practiceCheckmark}" ${attrs}></label>`;
  }
  return multiline
    ? `<textarea rows="1" ${attrs} autocomplete="off"></textarea>`
    : `<input type="text" ${attrs} autocomplete="off" spellcheck="false">`;
}

function tableRowCells(row) {
  return Array.isArray(row) ? row : row.cells || [];
}

function tableCellHeaders(row, cell) {
  return {
    rowHeader: cell.role === "ROW_LABEL" || cell.rowHeader,
    columnHeader: cell.role === "COLUMN_HEADER" || (row.isHeader ?? row.rowIndex === 0) || cell.isHeader,
  };
}

function printedTableBodyCell(row, cell) {
  const { rowHeader, columnHeader } = tableCellHeaders(row, cell);
  return !rowHeader && !columnHeader && !cell.editable && !(cell.rowSpan > 1 || cell.colSpan > 1) &&
    Number.isInteger(cell.columnIndex) && Boolean(String(cell.text ?? "").trim());
}

function tickTableHeaders(rows) {
  const columns = new Map();
  for (const row of rows || []) {
    const cells = tableRowCells(row);
    if (cells.some(cell => cell.editable)) break;
    for (const cell of cells) {
      const text = String(cell.text ?? "");
      const { columnHeader } = tableCellHeaders(row, cell);
      const marked = columnHeader ? /[✓✔☑]/u.test(text) : /\(\s*[✓✔☑]\s*\)/u.test(text);
      if (!marked || !Number.isInteger(cell.columnIndex)) continue;
      const label = cell.text.replace(/\(\s*[✓✔☑]\s*\)|[✓✔☑]/gu, "").replace(/\s+/g, " ").trim();
      columns.set(cell.columnIndex, label);
    }
  }
  return columns;
}

function narrativeGridCell(cell, header) {
  const width = cell.bbox?.xMax - cell.bbox?.xMin;
  const title = String(header ?? "").replace(/\s+/g, " ").trim();
  const compact = /^(?:bits?|bytes?|binary|denary|decimal|hexadecimal|value|count|index|score|address)(?:\s*\([^)]+\))?$/i.test(title) ||
    /\b(?:line|row|column|statement|question|item)\s+number$/i.test(title);
  return cell.printedAnswerLineInput === true && cell.answerLines?.length > 0 && width >= 80 && !compact;
}

function printedGridAnswerRows(rows, renderSlot) {
  let blank = 0;
  return rows.map(row => {
    const numbered = row.numbered === true && !row.code;
    const classes = "practice-grid-answer-row" + (row.code ? " is-code" : "") + (numbered ? " is-numbered" : "");
    const parts = row.parts.map(part => {
      if (typeof part.text === "string") {
        return `<span>${escapeHtml(part.text)}</span>`;
      }
      const input = renderSlot?.(part, ++blank, numbered);
      return input || `<span class="practice-grid-slot-placeholder" aria-label="Printed answer space"${printedSlotStyle(part.widthPoints)}></span>`;
    }).join("");
    return `<div class="${classes}">${parts}</div>`;
  }).join("");
}

function wideGridInput(cell, header, node) {
  const width = cell.bbox?.xMax - cell.bbox?.xMin;
  const title = String(header || "").replace(/\s+/g, " ").trim();
  const trace = /\bTRACE(?:[_ -]?TABLE)?\b/i.test([node.nodeType, node.semanticKind, node.projectionRole].join(" ")) ||
    /^(?:bits?|bytes?|binary|denary|decimal|hexadecimal|value|count|index|score|address|input|output|[a-z])(?:\s*\([^)]+\))?$/i.test(title);
  return width >= 112 && title && !trace;
}

function printedTableContinuation(cell) {
  const paths = cell.sourceContinuationPaths;
  if (!cell.sourceContinuation || !Array.isArray(paths) || !paths.length || !paths.every(path =>
    Array.isArray(path) && path.length === 4 && path.every(point => Array.isArray(point) && point.length === 2 &&
      point.every(value => Number.isFinite(value) && value >= 0 && value <= 1)))) return "";
  const toPoint = ([x, y]) => `${x * 100} ${y * 30}`;
  return `<svg class="practice-table-continuation" role="img" aria-label="Table entries continue" viewBox="0 0 100 30" preserveAspectRatio="none">${paths.map(([start, ...control]) =>
    `<path d="M ${toPoint(start)} C ${control.map(toPoint).join(" ")}"></path>`).join("")}</svg>`;
}

function printedTableCode(cell) {
  const indents = cell.printedCodeIndentCh;
  const lines = String(cell.text || "").split("\n");
  if (!Array.isArray(indents) || lines.length !== indents.length || !indents.every(n => Number.isFinite(n) && n >= 0 && n <= 40)) {
    return questionRichText(cell.text, cell.runs);
  }
  let offset = 0;
  return `<pre class="practice-table-code" tabindex="0" aria-label="Printed code"><code>${lines.map((line, index) => {
    const markup = practiceTextRange(cell, offset, offset + line.length);
    offset += line.length + 1;
    return `<span style="padding-inline-start:${indents[index]}ch">${markup || " "}</span>`;
  }).join("")}</code></pre>`;
}

function nativeTableMarkup(rows, cellBody, {
  scrollLabel, alignStatements = false, sourceGrid = false, columnWidths, narrative = false, restoredGrid = false
} = {}) {
  if (!Array.isArray(rows) || !rows.length) return "";
  const widths = (sourceGrid || narrative) && columnWidths?.length &&
    columnWidths.every(width => Number.isFinite(width) && width > 0);
  const tableWidth = widths ? columnWidths.reduce((sum, width) => sum + width, 0) : 0;
  const columns = widths ? `<colgroup>${columnWidths.map(width =>
    `<col style="width:${narrative ? width * 100 / tableWidth + "%" : width + "pt"}">`).join("")}</colgroup>` : "";
  const tableClass = "practice-native-table" + (sourceGrid ? " practice-source-grid" : "") +
    (narrative ? " practice-narrative-grid" : "") + (restoredGrid ? " practice-restored-grid" : "");
  const sourceWidth = restoredGrid && widths && !narrative ? ` style="${tableWidth}pt"` : "";
  const nonCenteredColumns = new Set(alignStatements ? rows.flatMap(row => tableRowCells(row)
    .filter(cell => printedTableBodyCell(row, cell) && (cell.textAlign || cell.align) !== "center")
    .map(cell => cell.columnIndex)) : []);
  return `<div class="practice-table-scroll"${scrollLabel ? ` tabindex="0" role="region" aria-label="${escapeHtml(scrollLabel)}"` : ""}><table class="${tableClass}"${sourceWidth}>${columns}<tbody>${rows.map(row =>
    `<tr>${tableRowCells(row).map(cell => {
      const role = cell.role;
      const { rowHeader, columnHeader } = tableCellHeaders(row, cell);
      const align = cell.textAlign || cell.align;
      const text = String(cell.text ?? "").trim();
      const leftStatement = align === "center" && nonCenteredColumns.has(cell.columnIndex) &&
        printedTableBodyCell(row, cell) && text.length >= 24 && text.split(/\s+/).length >= 4;
      const tag = rowHeader || columnHeader ? "th" : "td";
      const integerSpan = value => Number.isInteger(value) && value > 0 ? value : 1;
      const outsideRole = ["ROW_LABEL", "ROW_SCORE", "COLUMN_HEADER"].includes(role);
      const outside = sourceGrid ? (cell.borderless ?? outsideRole) : cell.borderless || outsideRole;
      const classes = [
        outside && "practice-cell-outside",
        sourceGrid && cell.blankGutter && "practice-grid-gutter",
        cell.crossed && "practice-cell-crossed",
        cell.editable && "practice-cell-editable",
        cell.sourceVerticalLabel && "practice-table-vertical-label",
        cell.sourceGroupEnd && "practice-cell-group-end"
      ].filter(Boolean).join(" ");
      const scope = rowHeader ? ' scope="row"' : columnHeader ? ' scope="col"' : "";
      return `<${tag}${scope} class="${classes}" rowspan="${integerSpan(cell.rowSpan)}" colspan="${integerSpan(cell.colSpan)}"${layoutCellStyle(cell, leftStatement ? "left" : align)}>${cellBody(cell, { rowHeader, columnHeader })}</${tag}>`;
    }).join("")}</tr>`).join("")}</tbody></table></div>`;
}

function practiceCodeMarkup(lines, text = "", slotInput = null, renderBoundPart = null) {
  if (!lines?.length) return text ? `<pre class="practice-code"><code>${escapeHtml(text)}</code></pre>` : "";
  return `<pre class="practice-code" tabindex="0" role="region" aria-label="Printed code"><code>${lines.map(line => {
    const source = String(line.text ?? "");
    const printLabel = /^\d+$/.test(String(line.printedLineNumber ?? ""))
      ? source.match(/^\s*((?:O)?\d+)\s+(.*)$/) : null;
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
        ? slotInput?.(slots.get(part), line.slotWidthsPt?.[slots.get(part)]) || '<span class="practice-code-slot" aria-label="Printed answer blank">…</span>'
        : parts.length === 1 ? questionRichText(part, line.runs) : escapeHtml(part)).join("");
    return `<span class="practice-code-row">${printLabel ? `<span class="practice-code-number">${escapeHtml(printLabel[1])}</span>` : ""}<span style="padding-inline-start:${indentation}">${html}</span></span>`;
  }).join("")}</code></pre>`;
}

function practiceTextRange(item, start, end) {
  const text = String(item.text || "");
  let position = 0;
  const runs = item.runs?.flatMap(run => {
    const from = Math.max(start, position) - position;
    const until = Math.min(end, position + run.text.length) - position;
    position += run.text.length;
    return from < until ? [{ ...run, text: run.text.slice(from, until) }] : [];
  });
  return questionRichText(text.slice(start, end), runs);
}

function circleListRows(item) {
  const text = String(item.text || "");
  const markers = [...text.matchAll(/(^|\s)○\s+/gu)];
  if (!markers.length) return { head: questionRichText(text, item.runs), children: [] };
  return {
    head: practiceTextRange(item, 0, markers[0].index),
    children: markers.map((marker, index) =>
      practiceTextRange(item, marker.index + marker[0].length, markers[index + 1]?.index ?? text.length)),
  };
}

function circleListMarkup(items) {
  return `<ul class="practice-sublist">${items.map(text => `<li>${text}</li>`).join("")}</ul>`;
}

function practiceListBlock(items, index) {
  const block = items[index];
  const entries = (block.items || []).map(circleListRows);
  const last = entries.at(-1);
  if (!last) return { html: "", end: index };
  let end = index;
  const rail = block.bbox?.xMin;
  for (let previous = block; Number.isFinite(rail); previous = items[end]) {
    const next = items[end + 1];
    if (next?.type !== "text" || next.page !== block.page || next.leafId !== block.leafId ||
        next.scope !== block.scope || !next.bbox || next.bbox.yMin - previous.bbox.yMax > 6 ||
        next.bbox.yMin - previous.bbox.yMax < -9) break;
    if (/^\s*○\s/u.test(next.text) && next.bbox.xMin >= rail + 12) {
      last.children.push(...circleListRows(next).children);
    } else if (last.children.length && next.bbox.xMin >= rail + 29) {
      const previousChild = last.children.length - 1;
      last.children[previousChild] += " " + questionRichText(next.text, next.runs);
    } else break;
    end++;
  }
  const html = `<ul>${entries.map(({head, children}) => `<li>${head}${children.length ? circleListMarkup(children) : ""}</li>`).join("")}</ul>`;
  return { html, end };
}

function practiceFlowOwner(item, node = null) {
  return item.leafId || item.canonicalOwnerId || node?.ownerQuestionId;
}

function practiceGroupContext(items, scopeId, questionId, scopes, nodes, qpPages) {
  const groupLabel = item => item?.hierarchyPath?.slice(0, -1).map(part => `(${part})`).join("").toLowerCase();
  const label = groupLabel(scopes.find(item => item.questionId === scopeId));
  const headingIndex = items.findIndex(item => item.type === "heading" && item.leafId === scopeId);
  if (!label || headingIndex < 0 ||
      headingIndex !== items.findLastIndex(item => item.type === "heading" && item.leafId === scopeId)) return null;
  const groupIndex = items.slice(0, headingIndex).findLastIndex(item => item.type === "groupHeading");
  const group = items[groupIndex];
  const boundPage = item => item.page === undefined || qpPages.includes(item.page);
  if (group?.label?.toLowerCase().replace(/\s+/g, "") !== label || !boundPage(group)) return null;
  const groupMembers = new Set(scopes.filter(item => groupLabel(item) === label).map(item => item.questionId));
  const preceding = items.slice(groupIndex + 1, headingIndex + 1);
  const headings = preceding.filter(item => item.type === "heading");
  if (!headings.every(item => groupMembers.has(item.leafId) && boundPage(item))) return null;

  // A printed group introduction can be stored against the first child.
  // Include its source structures as shared, read-only context for siblings.
  const first = headings[0];
  const preface = preceding.slice(0, preceding.indexOf(first)).filter(item => {
    const owner = practiceFlowOwner(item, nodes.get(item.nodeId));
    return ["text", "list", "table", "figure", "code", "arithmetic", "scalarGroup"].includes(item.type) &&
      item.scope !== "leaf" && (!owner || owner === questionId || owner === first.leafId) && boundPage(item);
  });
  return { heading: group, preface: new Set(preface) };
}

// These models contain only learner coordinates and text. Source images stay in
// the verified question assets, and only matching text enters graded payloads.
let practiceVisualDisposers = [];
const visualPointLimit = 1000;

function discardPracticeVisualViews() {
  for (const dispose of practiceVisualDisposers) dispose();
  practiceVisualDisposers = [];
}

function persistPracticeDraft(draftKey, draft) {
  if (!draftKey?.persist) return;
  try {
    sessionStorage.setItem(draftKey.key, JSON.stringify(draft));
  } catch {}
}

function updateVisualDraft(draftKey, areaId, value, view = activePracticeView()) {
  const draft = loadPracticeDraft(draftKey);
  draft.visuals[areaId] = value;
  practiceAnswerChanged(view);
  persistPracticeDraft(draftKey, draft);
  if (view?.kmap && view.kmap.loop === view) updatePracticeKmapSummary(view.kmap, value);
}

function practiceKmapCellId(map, cell) {
  return cell.draftIdentity || [map.nodeId, cell.rowIndex, cell.columnIndex];
}

function kmapInputValue(value) {
  return /^[01X]$/i.test(String(value ?? "")) ? String(value).toUpperCase() : "";
}

function practiceKmapValues(map) {
  const draft = loadPracticeDraft(practiceDraftKey(map.fillScopeId));
  return map.cells.map(cell => cell.editable
    ? kmapInputValue(draft.fields[JSON.stringify(["cell", practiceKmapCellId(map, cell)])])
    : String(cell.value ?? ""));
}

function practiceKmapTable(map, renderCell) {
  const values = practiceKmapValues(map);
  const columns = map.columnLabels.map(label => `<th scope="col">${escapeHtml(label)}</th>`).join("");
  const data = new Map(map.cells.map((cell, index) => [`${cell.rowIndex}:${cell.columnIndex}`, { cell, index }]));
  const rows = map.rowLabels.map((label, r) => {
    const cells = map.columnLabels.map((_, c) => {
      const {cell, index} = data.get(`${r}:${c}`);
      const input = cell.editable && renderCell?.(cell);
      return `<td>${input || `<span data-kmap-value="${index}">${escapeHtml(values[index])}</span>`}</td>`;
    }).join("");
    return `<tr><th scope="row">${escapeHtml(label)}</th>${cells}</tr>`;
  }).join("");
  return `<table class="practice-kmap" aria-label="Karnaugh map. Rows ${escapeHtml(map.rowAxis)}, columns ${escapeHtml(map.columnAxis)}"
    data-practice-kmap="${escapeHtml(map.nodeId)}">
    <thead><tr><th class="practice-kmap-axes"><span>${escapeHtml(map.columnAxis)}</span><span>${escapeHtml(map.rowAxis)}</span></th>${columns}</tr></thead>
    <tbody>${rows}</tbody>
  </table>`;
}

function refreshPracticeKmap(map) {
  const values = practiceKmapValues(map);
  $("practiceWorkArea")?.querySelectorAll("[data-practice-kmap]").forEach(table => {
    if (table.dataset.practiceKmap !== map.nodeId) return;
    table.querySelectorAll("[data-kmap-value]").forEach(cell => {
      cell.textContent = values[Number(cell.dataset.kmapValue)] || "";
    });
  });
}

function visualDrawingMarkup(view, editable, { main = false, mode, renderCell } = {}) {
  const { item, image, label, kmap } = view;
  const box = item.bbox;
  const ratio = box && box.xMax > box.xMin && box.yMax > box.yMin
    ? Math.min(4, Math.max(1.15, (box.xMax - box.xMin) / (box.yMax - box.yMin))) : 1.75;
  const aspect = kmap ? (kmap.columnLabels.length + 1) / (kmap.rowLabels.length + 1) * 1.5
    : image && box ? (box.xMax - box.xMin) / (box.yMax - box.yMin) : ratio;
  const tools = [["pen", "Pen"], ["text", "Text"], ["erase", "Eraser"], ["undo", "Undo"], ["clear", "Clear"]];
  const defaultTool = kmap ? "loop" : "pen";
  if (kmap) tools.unshift(["loop", "Loop"]);
  const fillMode = main && mode === "fill";
  const loopOnly = main ? ' data-kmap-loop-only' + (fillMode ? ' hidden' : '') : "";
  const mainAttributes = main ? ' data-kmap-main="' + escapeHtml(kmap.nodeId) +
    '" data-kmap-mode="' + mode + '" data-kmap-loop-scope="' + escapeHtml(kmap.loopScopeId) + '"' : "";
  const steps = main && !kmap.prefilled && editable ? `<div class="practice-kmap-steps" role="group" aria-label="Karnaugh map steps">
    <button type="button" data-kmap-step="fill" aria-pressed="${fillMode}">Step 1 · Fill cells (0/1/X)</button>
    <button type="button" data-kmap-step="loop" aria-pressed="${!fillMode}">Step 2 · Draw loops</button>
  </div>` : "";
  const wrapTools = kmap ? `<div class="practice-loop-wrap" role="group" aria-label="Loop wrap options">
    <button type="button" data-loop-wrap="columns" aria-pressed="false">Left ↔ right</button>
    ${kmap.rowLabels.length > 2 ? `<button type="button" data-loop-wrap="rows" aria-pressed="false">Top ↔ bottom</button>
    <button type="button" data-loop-wrap="both" aria-pressed="false">Four corners</button>` : ""}
  </div><p class="practice-drawing-hint" data-loop-hint>Drag across cells to group them. Use a wrap option to join opposite edges.</p>` : "";
  return `<section class="practice-drawing${main ? " practice-kmap-shared" : ""}" data-visual-area="${escapeHtml(item.areaId)}"${mainAttributes} aria-label="${escapeHtml(label)}">
    ${steps}
    ${editable ? `<div class="practice-drawing-tools" role="group" aria-label="Drawing tools"${loopOnly}>${tools.map(([tool, caption]) =>
      `<button type="button" data-drawing-tool="${tool}"${tool === defaultTool ? ' data-visual-entry aria-pressed="true"'
        : ["pen", "text", "erase"].includes(tool) ? ' aria-pressed="false"' : ""}>${caption}</button>`).join("")}
      ${main ? '<button type="button" class="practice-preview-link" data-kmap-jump="review">Review loop answer ↓</button>' : ""}
      <span class="practice-drawing-hint" data-drawing-hint hidden>Click or tap a spot to add text.</span>
    </div>${wrapTools ? `<div data-kmap-wrap-tools${loopOnly}>${wrapTools}</div>` : ""}` : ""}
    <div class="practice-drawing-surface${image || kmap ? " has-source-image" : ""}${kmap ? " practice-kmap-drawing" : ""}" style="--drawing-aspect:${Number.isFinite(aspect) && aspect > 0 ? aspect : ratio}">
      ${image ? `<img src="${escapeHtml(image)}" alt="Printed question drawing scaffold" loading="lazy">` : ""}
      ${kmap ? practiceKmapTable(kmap, renderCell) : ""}
      <canvas aria-label="${editable ? "Your drawing. Use the toolbar to choose a tool." : "Your saved drawing"}"${editable ? ` tabindex="${fillMode ? -1 : 0}"` : ""}${fillMode ? ' aria-hidden="true"' : ""}></canvas>
      ${editable ? '<input class="practice-drawing-label-editor" aria-label="Drawing text" maxlength="100" type="text" enterkeyhint="done" autocomplete="off" data-drawing-label hidden>' : ""}
      ${drawingResponseFieldsMarkup(view, editable)}
    </div>
    ${editable && kmap ? `<div class="practice-loop-chips" data-loop-chips aria-label="Loop groups"${loopOnly}></div>` : ""}
    ${editable ? '<span class="screen-reader-only" role="status" data-visual-status></span>' : ""}
  </section>`;
}

function drawingResponseFieldsMarkup({ item, scopeFields, scopeId }, editable) {
  if (!Array.isArray(scopeFields) || !scopeFields.length) return "";
  const box = item.bbox;
  const width = box.xMax - box.xMin, height = box.yMax - box.yMin;
  const draft = loadPracticeDraft(practiceDraftKey(scopeId));
  return scopeFields.map(({ source, field }) => {
    const { bbox } = source;
    const position = [
      (bbox.xMin - box.xMin) / width, (bbox.yMin - box.yMin) / height,
      (bbox.xMax - bbox.xMin) / width, (bbox.yMax - bbox.yMin) / height,
    ].map(value => (100 * value).toFixed(4) + "%");
    const style = `style="--field-left:${position[0]};--field-top:${position[1]};--field-width:${position[2]};--field-height:${position[3]}"`;
    const control = editable
      ? practiceInputMarkup(field, "practice-drawing-source-input", { multiline: source.multiline === true })
      : `<span class="practice-drawing-source-value">${escapeHtml(practiceStoredField(field, draft))}</span>`;
    return `<div class="practice-drawing-source-field" ${style}>${control}</div>`;
  }).join("");
}

function matchingOptionContent(option) {
  if (!option.grid) return option.code ? `<code>${escapeHtml(option.text)}</code>` : escapeHtml(option.text);
  return `<span class="practice-match-table-name">${escapeHtml(option.text)}</span><span class="practice-match-truth-table" role="table">${option.grid.map((row, index) =>
      `<span role="row">${row.map(value => `<span role="${index ? "cell" : "columnheader"}">${escapeHtml(value)}</span>`).join("")}</span>`).join("")}</span>`;
}

function matchingInstruction(item) {
  if (!Number.isInteger(item.limit) || item.limit < 1) {
    return "You can connect an option to more than one option in the other column.";
  }
  const column = item.limitSide === "right" ? "right" : "left";
  const count = item.limit === 1 ? "1 connection" : item.limit + " connections";
  return `Each option in the ${column} column allows up to ${count}. A new connection at the limit replaces the oldest one.`;
}

function visualMatchingMarkup(view, editable) {
  const item = view.item;
  return `<section class="practice-match" data-visual-area="${escapeHtml(item.areaId)}" data-visual-match aria-label="Match the options">
    ${editable ? `<p>Choose an option in each column to connect them. Select the same pair again to remove it. ${matchingInstruction(item)}</p>` : ""}
    <div class="practice-match-grid">${item.sides.map((side, index) => {
      const sideName = index === 0 ? "left" : "right";
      return `<div class="practice-match-column"><strong>${escapeHtml(side.heading || (index === 0 ? "Left options" : "Right options"))}</strong>${side.options.map((option, n) => {
        const content = matchingOptionContent(option);
        const description = option.grid ? ` aria-label="${escapeHtml(option.text + ". " +
          option.grid.slice(1).map(row => `Inputs ${row.slice(0, 3).join("")}, output ${row[3]}`).join(". "))}"` : "";
        const attrs = `data-match-side="${sideName}" data-match-option="${escapeHtml(option.id)}"${description}`;
        return editable ? `<button type="button" ${attrs}${index === 0 && n === 0 ? " data-visual-entry" : ""} aria-pressed="false">${content}</button>`
          : `<div class="practice-match-option" ${attrs}>${content}</div>`;
      }).join("")}</div>`;
    }).join("")}<svg aria-hidden="true" focusable="false"></svg></div>
    <div class="practice-match-pairs" data-match-pairs aria-label="Current connections"></div>
    ${editable ? '<button type="button" class="practice-preview-link" data-match-reset>Reset connections</button><p class="practice-match-status" role="status" data-visual-status></p>' : ""}
  </section>`;
}

function renderVisualWidget(view, editable) {
  return view.item.type === "matchingResponse" ? visualMatchingMarkup(view, editable) : visualDrawingMarkup(view, editable);
}

function matchingPairs(value, item) {
  if (!Array.isArray(value)) return [];
  const [left, right] = item.sides.map(side => new Set(side.options.map(option => option.id)));
  return value.slice(0, 100).filter(pair => Array.isArray(pair) && pair.length === 2 && left.has(pair[0]) && right.has(pair[1]));
}

function matchingPairText(item, pair) {
  const first = item.sides[0].options.find(option => option.id === pair[0]);
  const second = item.sides[1].options.find(option => option.id === pair[1]);
  return `${first.text.replace(/\s+/g, " ")} -> ${second.text.replace(/\s+/g, " ")}`;
}

function mountVisualMatching(widget, item, initial, save) {
  let pairs = matchingPairs(initial, item);
  let pending;
  const grid = widget.querySelector(".practice-match-grid");
  const svg = grid.querySelector("svg");
  const columns = ["left", "right"].map(side =>
    new Map([...grid.querySelectorAll(`[data-match-side="${side}"]`)].map(button => [button.dataset.matchOption, button])));
  const pairList = widget.querySelector("[data-match-pairs]");
  const status = widget.querySelector("[data-visual-status]");
  const paint = () => {
    const bounds = grid.getBoundingClientRect();
    if (!bounds.width || !bounds.height) return;
    svg.setAttribute("viewBox", `0 0 ${bounds.width} ${bounds.height}`);
    svg.innerHTML = pairs.map(([left, right], index) => {
      const a = columns[0].get(left).getBoundingClientRect();
      const b = columns[1].get(right).getBoundingClientRect();
      return `<line${save ? ` data-match-line="${index}"` : ""} x1="${a.right-bounds.left}" x2="${b.left-bounds.left}" y1="${(a.top+a.bottom)/2-bounds.top}" y2="${(b.top+b.bottom)/2-bounds.top}"></line>`;
    }).join("");
  };
  const update = () => {
    columns.forEach((column, side) => column.forEach((element, id) => {
      if (save) element.setAttribute("aria-pressed", String(pending?.side === side && pending.id === id));
      element.classList.toggle("is-connected", pairs.some(pair => pair[side] === id));
    }));
    pairList.innerHTML = pairs.map((pair, index) => {
      const text = escapeHtml(matchingPairText(item, pair));
      return save ? `<button type="button" data-match-remove="${index}" aria-label="Remove ${text}">${text} <span aria-hidden="true">×</span></button>`
        : `<span>${text}</span>`;
    }).join("");
    paint();
  };
  const commit = message => {
    save(pairs);
    if (status) status.textContent = message;
    update();
  };
  if (save) widget.addEventListener("click", event => {
    const control = event.target.closest("button, [data-match-line]");
    if (!control) return;
    if (control.hasAttribute("data-match-remove") || control.hasAttribute("data-match-line")) {
      const index = Number(control.dataset.matchRemove ?? control.dataset.matchLine);
      pairs.splice(index, 1);
      commit("Connection removed.");
      widget.querySelector("[data-visual-entry]")?.focus();
      return;
    }
    const button = control;
    if (button.hasAttribute("data-match-reset")) {
      pairs = [];
      pending = null;
      commit("Connections reset.");
      return;
    }
    if (!button.dataset.matchSide) return;
    const side = button.dataset.matchSide === "left" ? 0 : 1;
    const id = button.dataset.matchOption;
    if (!pending || pending.side === side) {
      pending = pending?.id === id && pending.side === side ? null : {side, id};
      update();
      return;
    }
    const pair = side === 0 ? [id, pending.id] : [pending.id, id];
    pending = null;
    const exists = pairs.findIndex(value => value[0] === pair[0] && value[1] === pair[1]);
    if (exists >= 0) {
      pairs.splice(exists, 1);
      commit("Connection removed.");
      return;
    }
    const limitSide = item.limitSide === "right" ? 1 : 0;
    const same = Number.isInteger(item.limit) && item.limit >= 1
      ? pairs.filter(value => value[limitSide] === pair[limitSide]) : [];
    const removed = new Set(same.slice(0, Math.max(0, same.length - item.limit + 1)));
    pairs = pairs.filter(value => !removed.has(value));
    if (pairs.length >= 100) return;
    pairs.push(pair);
    commit(removed.size ? `Connection replaced. ${matchingPairText(item, pair)}.` : "Connection saved.");
  });
  update();
  const resize = new ResizeObserver(paint);
  resize.observe(grid);
  return () => resize.disconnect();
}

const kmapLoopColors = ["#3159a4", "#a33828", "#096d63", "#713781", "#945715", "#45702c"];
const kmapLoopDirections = { ArrowLeft: [0, -1], ArrowRight: [0, 1], ArrowUp: [-1, 0], ArrowDown: [1, 0] };

function kmapWrapIndex(value, count) {
  return (value % count + count) % count;
}

function validKmapLoop(entry, map) {
  if (!map || !entry || entry.kind !== "loop") return false;
  const fits = (start, size, length) => Number.isInteger(start) && start >= 0 && start < length
    && [1, 2, 4].includes(size) && size <= length && (size < length || start === 0);
  return fits(entry.row, entry.rows, map.rowLabels.length)
    && fits(entry.column, entry.columns, map.columnLabels.length)
    && Number.isInteger(entry.color) && entry.color >= 0 && entry.color < kmapLoopColors.length;
}

function kmapLoopText(map, entry) {
  const labels = (axis, start, size) => Array.from({length: size}, (_, index) =>
    axis[kmapWrapIndex(start + index, axis.length)]).join(", ");
  const axes = [
    `${map.rowAxis} rows ${labels(map.rowLabels, entry.row, entry.rows)}`,
    `${map.columnAxis} columns ${labels(map.columnLabels, entry.column, entry.columns)}`
  ];
  const wrap = [
    entry.column + entry.columns > map.columnLabels.length ? "left to right" : "",
    entry.row + entry.rows > map.rowLabels.length ? "top to bottom" : ""
  ].filter(Boolean);
  return `Loop: ${entry.rows}×${entry.columns}; ${axes.join("; ")}.${wrap.length ? ` Wraps ${wrap.join(" and ")}.` : ""}`;
}

function newKmapLoop(map, from, to, wrap, color, preview = false) {
  const interval = (first, last, length, crossesEdge) => {
    const low = Math.min(first, last), high = Math.max(first, last);
    if (!crossesEdge || first === last) return [low, high - low + 1];
    return [high, length - high + low + 1];
  };
  const [row, rows] = interval(from[0], to[0], map.rowLabels.length, wrap === "rows" || wrap === "both");
  const [column, columns] = interval(from[1], to[1], map.columnLabels.length, wrap === "columns" || wrap === "both");
  const entry = {kind: "loop", row, column, rows, columns, color};
  if (preview) return entry;
  const crosses = (requested, start, size, length) => !requested || start + size > length;
  return validKmapLoop(entry, map)
    && crosses(wrap === "rows" || wrap === "both", row, rows, map.rowLabels.length)
    && crosses(wrap === "columns" || wrap === "both", column, columns, map.columnLabels.length) ? entry : null;
}

function shiftKmapLoop(map, entry, delta, handle, preview = false) {
  const shift = (start, size, length, step, side) => {
    if (!handle) {
      const moved = start + step;
      return [start + size > length ? kmapWrapIndex(moved, length) : Math.max(0, Math.min(length - size, moved)), size];
    }
    if (!side) return [start, size];
    const nextStart = start + (side === -1 ? step : 0);
    const nextSize = size + step * side;
    return [nextSize === length ? 0 : kmapWrapIndex(nextStart, length), nextSize];
  };
  const [row, rows] = shift(entry.row, entry.rows, map.rowLabels.length, delta[0], handle?.[0]);
  const [column, columns] = shift(entry.column, entry.columns, map.columnLabels.length, delta[1], handle?.[1]);
  const next = {...entry, row, column, rows, columns};
  if (preview && rows > 0 && rows <= map.rowLabels.length && columns > 0 && columns <= map.columnLabels.length) return next;
  return validKmapLoop(next, map) ? next : null;
}

function kmapDrawingGeometry(table, bounds) {
  const rows = Array.from(table?.tBodies[0]?.rows || []);
  if (!rows.length) return null;
  const translate = (isolated, start, end, offset) => {
    const rect = isolated.getBoundingClientRect();
    return [rect[start] - offset, rect[end] - offset];
  };
  return {
    rows: rows.map(row => translate(row.cells[1], "top", "bottom", bounds.top)),
    columns: Array.from(rows[0].cells).slice(1).map(cell => translate(cell, "left", "right", bounds.left))
  };
}

function kmapLoopPieces(grid, entry) {
  const portions = (axis, start, size) => {
    const end = start + size;
    return end <= axis.length
      ? [[axis[start][0], axis[end - 1][1], false, false]]
      : [[axis[start][0], axis.at(-1)[1], false, true], [axis[0][0], axis[end - axis.length - 1][1], true, false]];
  };
  return portions(grid.rows, entry.row, entry.rows).flatMap(([top, bottom, openTop, openBottom]) =>
    portions(grid.columns, entry.column, entry.columns).map(([left, right, openLeft, openRight]) =>
      ({top, bottom, left, right, openTop, openBottom, openLeft, openRight})));
}

function kmapLoopOutline(piece) {
  const radius = Math.min(10, (piece.right - piece.left) / 5, (piece.bottom - piece.top) / 5);
  const inset = 4;
  return {
    radius,
    left: piece.left + (piece.openLeft ? -radius * 2 : inset),
    right: piece.right + (piece.openRight ? radius * 2 : -inset),
    top: piece.top + (piece.openTop ? -radius * 2 : inset),
    bottom: piece.bottom + (piece.openBottom ? radius * 2 : -inset)
  };
}

function kmapLoopHandles(pieces) {
  const stops = (begin, end, firstOpen, lastOpen) => [
    ...(!firstOpen ? [[begin + 4, -1]] : []), [(begin + end) / 2, 0], ...(!lastOpen ? [[end - 4, 1]] : [])
  ];
  return pieces.flatMap(piece => stops(piece.top, piece.bottom, piece.openTop, piece.openBottom)
    .flatMap(([y, dr]) => stops(piece.left, piece.right, piece.openLeft, piece.openRight)
      .filter(([, dc]) => dr || dc)
      .map(([x, dc]) => ({x, y, direction: [dr, dc]}))));
}

function paintKmapLoop(context, grid, entry, selected = false, preview = false, invalid = false) {
  const pieces = kmapLoopPieces(grid, entry);
  const color = invalid ? "#945715" : kmapLoopColors[entry.color];
  context.save();
  context.strokeStyle = context.fillStyle = color;
  context.lineWidth = selected || preview ? 2.5 : 2;
  if (preview) context.setLineDash([4, 3]);
  for (const piece of pieces) {
    const {left, right, top, bottom, radius} = kmapLoopOutline(piece);
    if (right <= left || bottom <= top) continue;
    context.save();
    context.beginPath();
    context.rect(piece.left, piece.top, piece.right - piece.left, piece.bottom - piece.top);
    context.clip();
    context.beginPath();
    context.roundRect(left, top, right - left, bottom - top, radius);
    context.globalAlpha = invalid ? 0.10 : preview ? 0.17 : 0.08;
    context.fill();
    context.globalAlpha = 1;
    context.stroke();
    context.restore();
  }
  if (selected && !preview) {
    context.setLineDash([]);
    context.lineWidth = 1.5;
    context.fillStyle = "#fff";
    for (const {x, y} of kmapLoopHandles(pieces)) {
      context.fillRect(x - 3, y - 3, 6, 6);
      context.strokeRect(x - 3, y - 3, 6, 6);
    }
  }
  context.restore();
}

function drawingEntries(value, kmap = null) {
  if (!Array.isArray(value)) return [];
  const coordinate = v => Number.isInteger(v) && v >= 0 && v <= visualPointLimit;
  return value.slice(0, 40).flatMap(entry => {
    if (validKmapLoop(entry, kmap)) {
      const {row, column, rows, columns, color} = entry;
      return [{kind: "loop", row, column, rows, columns, color}];
    }
    const label = entry?.kind === "label" && coordinate(entry.x) && coordinate(entry.y)
      && typeof entry.text === "string" && entry.text.length <= 100;
    const stroke = entry?.kind === "stroke" && Array.isArray(entry.points) && entry.points.length >= 2
      && entry.points.length <= 192 && entry.points.length % 2 === 0 && entry.points.every(coordinate);
    return label || stroke ? [entry] : [];
  });
}

function mountVisualDrawing(widget, initial, save, kmap = null) {
  let entries = drawingEntries(initial, kmap);
  const previous = [];
  const canvas = widget.querySelector("canvas");
  const context = canvas.getContext("2d");
  let tool = kmap ? "loop" : "pen";
  let wrap = "";
  let gesture, editing, selectedLabel, selectedLoop;
  const labelInput = widget.querySelector("[data-drawing-label]");
  const hint = widget.querySelector("[data-drawing-hint]");
  const status = widget.querySelector("[data-visual-status]");
  const loopChips = widget.querySelector("[data-loop-chips]");
  const loopHint = widget.querySelector("[data-loop-hint]");
  const defaultLoopHint = loopHint?.textContent.trim() || "";
  const table = kmap && widget.querySelector(".practice-kmap");
  const loops = () => entries.filter(entry => entry.kind === "loop");
  const drawingGrid = bounds => table && kmapDrawingGeometry(table, bounds);
  const paint = () => {
    const bounds = canvas.getBoundingClientRect();
    const {width, height} = bounds;
    if (!width || !height) return;
    if (editing) {
      const offset = value => Math.max(4, value);
      labelInput.style.left = `${offset(Math.min(editing.location[0] * width / visualPointLimit, width - labelInput.offsetWidth - 4))}px`;
      labelInput.style.top = `${offset(Math.min(editing.location[1] * height / visualPointLimit - 18, height - labelInput.offsetHeight - 4))}px`;
    }
    const scale = Math.min(3, window.devicePixelRatio || 1);
    const pixels = [Math.round(width * scale), Math.round(height * scale)];
    if (canvas.width !== pixels[0]) canvas.width = pixels[0];
    if (canvas.height !== pixels[1]) canvas.height = pixels[1];
    context.setTransform(scale, 0, 0, scale, 0, 0);
    context.clearRect(0, 0, width, height);
    const grid = drawingGrid(bounds);
    if (grid) {
      const preview = gesture?.kind === "loop" && gesture.preview;
      for (const entry of loops()) {
        if (preview && gesture.entry === entry) continue;
        paintKmapLoop(context, grid, entry, !!save && tool === "loop" && entry === selectedLoop);
      }
      if (preview) paintKmapLoop(context, grid, preview, false, true);
      else if (gesture?.invalidPreview) paintKmapLoop(context, grid, gesture.invalidPreview, false, true, true);
      if (save) canvas.dataset.loopPreview = preview ? "valid" : gesture?.invalidPreview ? "invalid" : "";
    }
    context.strokeStyle = context.fillStyle = "#3159a4";
    context.lineWidth = 2;
    context.lineCap = context.lineJoin = "round";
    context.font = "600 14px system-ui, sans-serif";
    context.textBaseline = "middle";
    for (const entry of entries) {
      if (entry.kind === "loop") continue;
      if (entry.kind === "label") {
        context.fillText(entry.text, entry.x * width / visualPointLimit, entry.y * height / visualPointLimit);
        if (entry === selectedLabel) {
          const x = entry.x * width / visualPointLimit, y = entry.y * height / visualPointLimit;
          context.strokeRect(x - 3, y - 10, context.measureText(entry.text).width + 6, 20);
        }
        continue;
      }
      context.beginPath();
      for (let i = 0; i < entry.points.length; i += 2) {
        const point = [entry.points[i] * width / visualPointLimit, entry.points[i + 1] * height / visualPointLimit];
        if (!i) context.moveTo(...point);
        else context.lineTo(...point);
      }
      if (entry.points.length === 2) context.lineTo(entry.points[0] * width / visualPointLimit + 0.1, entry.points[1] * height / visualPointLimit);
      context.stroke();
    }
  };
  const snapshot = () => JSON.stringify(entries);
  const announce = (text, guidance = false) => {
    if (status) status.textContent = text;
    if (loopHint && tool === "loop") loopHint.textContent = guidance ? text : defaultLoopHint;
  };
  const renderLoopControls = () => {
    if (!loopChips) return;
    loopChips.innerHTML = loops().map((entry, index) => {
      const name = `Loop ${index + 1}`;
      const caption = `${name} (${entry.rows}×${entry.columns})`;
      return `<span class="practice-loop-chip" data-selected="${entry === selectedLoop}" style="--loop-color:${kmapLoopColors[entry.color]}">
        <button type="button" data-loop-select="${index}" aria-pressed="${entry === selectedLoop}" title="${escapeHtml(kmapLoopText(kmap, entry))}"><span class="practice-loop-swatch" aria-hidden="true"></span>${caption}</button>
        <button type="button" data-loop-delete="${index}" aria-label="Delete ${name}">×</button>
      </span>`;
    }).join("");
  };
  const saveDrawing = () => save(drawingEntries(entries, kmap));
  const commit = before => {
    if (before === snapshot()) return false;
    previous.push(before);
    if (previous.length > 12) previous.shift();
    saveDrawing();
    renderLoopControls();
    paint();
    return true;
  };
  const clamp = value => Math.max(0, Math.min(visualPointLimit, Math.round(value)));
  const point = event => {
    const rect = canvas.getBoundingClientRect();
    return [clamp((event.clientX - rect.left) / rect.width * visualPointLimit),
      clamp((event.clientY - rect.top) / rect.height * visualPointLimit)];
  };
  const near = (entry, x, y) => {
    if (entry.kind === "label") {
      const width = context.measureText(entry.text).width / Math.max(1, canvas.clientWidth) * visualPointLimit;
      const tolerance = 12 / Math.max(1, canvas.clientHeight) * visualPointLimit;
      return y >= entry.y - tolerance && y <= entry.y + tolerance && x >= entry.x - 25 && x <= entry.x + width + 25;
    }
    if (entry.kind === "loop") return false;
    return entry.points.some((value, i) => i % 2 === 0 && Math.hypot(value - x, entry.points[i + 1] - y) < 35);
  };
  const pointOnGrid = (event, allowOutside = false) => {
    const bounds = canvas.getBoundingClientRect();
    const grid = drawingGrid(bounds);
    if (!grid) return null;
    const [x, y] = [event.clientX - bounds.left, event.clientY - bounds.top];
    const cellIndex = (axis, offset) => {
      if (!allowOutside && (offset < axis[0][0] || offset > axis.at(-1)[1])) return -1;
      const hit = axis.findIndex(([, max]) => offset <= max);
      return hit < 0 ? axis.length - 1 : hit;
    };
    const cell = [cellIndex(grid.rows, y), cellIndex(grid.columns, x)];
    return {grid, x, y, cell};
  };
  const loopAt = ({grid, x, y}) => loops().reverse().find(entry =>
    kmapLoopPieces(grid, entry).some(piece => x >= piece.left && x <= piece.right && y >= piece.top && y <= piece.bottom));
  const handleAt = ({grid, x, y}) => selectedLoop && kmapLoopHandles(kmapLoopPieces(grid, selectedLoop))
    .find(handle => Math.hypot(x - handle.x, y - handle.y) <= 9);
  const updateLoopGesture = event => {
    const target = pointOnGrid(event, true);
    if (!target) return;
    const {origin, entry, handle, color} = gesture;
    const delta = target.cell.map((value, i) => value - origin[i]);
    const candidate = preview => entry ? shiftKmapLoop(kmap, entry, delta, handle, preview)
      : newKmapLoop(kmap, origin, target.cell, wrap, color, preview);
    gesture.preview = candidate(false);
    gesture.invalidPreview = gesture.preview ? null : candidate(true)
      || newKmapLoop(kmap, target.cell, target.cell, "", color, true);
  };
  const selectLoop = entry => {
    selectedLoop = entry;
    renderLoopControls();
    paint();
  };
  const removeLoop = entry => {
    if (!entry) return;
    const before = snapshot();
    entries = entries.filter(value => value !== entry);
    if (selectedLoop === entry) selectedLoop = null;
    commit(before);
    announce("Loop removed.");
  };
  const startLoop = (event, before) => {
    const target = pointOnGrid(event);
    if (!target || target.cell.includes(-1)) return;
    const handle = event.shiftKey ? null : handleAt(target)?.direction;
    const entry = handle ? selectedLoop : event.shiftKey ? null : loopAt(target);
    if (!entry && entries.length >= 40) { announce("Remove a loop or a drawing mark before adding another."); return; }
    const color = (Number(loops().at(-1)?.color ?? -1) + 1) % kmapLoopColors.length;
    selectLoop(entry || null);
    gesture = {kind: "loop", id: event.pointerId, before, origin: target.cell, entry, handle, color};
    updateLoopGesture(event);
    canvas.setPointerCapture(event.pointerId);
    paint();
  };
  const stopLoop = event => {
    if (event.type === "pointerup") updateLoopGesture(event);
    const {before, entry, preview} = gesture;
    gesture = null;
    if (event.type !== "pointerup") { paint(); return; }
    if (!preview) {
      announce(wrap && !entry ? "Choose cells on opposite edges for a wrap-around loop." : "A loop must span 1, 2 or 4 cells in each direction.", true);
      paint();
      return;
    }
    if (entry) entries = entries.map(value => value === entry ? preview : value);
    else entries.push(preview);
    selectedLoop = preview;
    if (!commit(before)) selectLoop(preview);
    else announce(entry ? "Loop updated." : "Loop added.");
  };
  if (save) {
    widget.addEventListener("click", event => {
      const button = event.target.closest("button");
      if (!button) return;
      if (button.hasAttribute("data-loop-select")) {
        const index = Number(button.dataset.loopSelect);
        selectLoop(loops()[index]);
        widget.querySelector(`[data-loop-select="${index}"]`)?.focus({preventScroll: true});
        return;
      }
      if (button.hasAttribute("data-loop-delete")) {
        removeLoop(loops()[Number(button.dataset.loopDelete)]);
        canvas.focus({preventScroll: true});
        return;
      }
      if (button.dataset.loopWrap) {
        wrap = wrap === button.dataset.loopWrap ? "" : button.dataset.loopWrap;
        selectTool("loop");
        widget.querySelectorAll("[data-loop-wrap]").forEach(option =>
          option.setAttribute("aria-pressed", String(option.dataset.loopWrap === wrap)));
        return;
      }
      const next = button.dataset.drawingTool;
      if (!next) return;
      if (next === "undo") {
        const last = previous.pop();
        if (last) {
          entries = drawingEntries(JSON.parse(last), kmap);
          selectedLabel = selectedLoop = null;
          saveDrawing();
          renderLoopControls();
          paint();
          announce("Last drawing change undone.");
        }
        return;
      }
      if (next === "clear") {
        const before = snapshot();
        entries = [];
        selectedLabel = selectedLoop = null;
        commit(before);
        announce("Drawing cleared.");
        return;
      }
      selectTool(next);
    });
    function selectTool(next) {
      tool = next;
      canvas.style.cursor = "";
      widget.querySelectorAll("[data-drawing-tool][aria-pressed]").forEach(item =>
        item.setAttribute("aria-pressed", String(item.dataset.drawingTool === tool)));
      if (hint) hint.hidden = tool !== "text";
      if (loopHint) loopHint.hidden = tool !== "loop";
      canvas.classList.toggle("is-loop-tool", tool === "loop");
      canvas.classList.toggle("is-text-tool", tool === "text");
      if (tool !== "text") {
        finishLabel(true);
        selectedLabel = null;
        paint();
      } else announce("Select a position on the drawing, or focus it and press Enter to add a label.");
    }
    function openLabel(location, entry = null) {
      if (!entry && entries.length >= 40) {
        announce("Use Eraser before adding more labels.");
        return;
      }
      editing = { location, entry };
      labelInput.value = entry?.text || "";
      labelInput.hidden = false;
      paint();
      labelInput.focus({preventScroll: true});
      if (entry) labelInput.select();
    }
    function finishLabel(accepted, focusCanvas = false) {
      if (!editing) return;
      const { location, entry } = editing;
      editing = null;
      const before = snapshot();
      const text = labelInput.value.trim();
      labelInput.hidden = true;
      if (accepted && text) {
        if (entry) entry.text = text;
        else {
          selectedLabel = { kind: "label", x: location[0], y: location[1], text };
          entries.push(selectedLabel);
        }
        commit(before);
      }
      if (focusCanvas) canvas.focus({preventScroll: true});
    }
    labelInput.addEventListener("blur", () => finishLabel(true));
    labelInput.addEventListener("keydown", event => {
      if (event.key !== "Enter" && event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      finishLabel(event.key === "Enter", true);
    });
    canvas.addEventListener("pointerdown", event => {
      if (event.button !== 0 || gesture) return;
      event.preventDefault();
      canvas.focus({preventScroll: true});
      const [x, y] = point(event);
      const before = snapshot();
      if (tool === "loop") { startLoop(event, before); return; }
      const at = tool === "erase" && kmap ? pointOnGrid(event) : null;
      const hit = [...entries].reverse().find(entry => (tool !== "text" || entry.kind === "label") && near(entry, x, y));
      if (tool === "erase") {
        if (hit) { entries = entries.filter(entry => entry !== hit); selectedLabel = null; commit(before); }
        else if (at) removeLoop(loopAt(at));
        return;
      }
      if (tool === "text") {
        if (!hit) { selectedLabel = null; openLabel([x,y]); paint(); return; }
        const repeat = selectedLabel === hit;
        selectedLabel = hit;
        gesture = {before, entry:hit, offset:[x-hit.x,y-hit.y], origin:[x,y], repeat, id:event.pointerId};
      } else {
        if (entries.length >= 40) { announce("Use Eraser before adding more strokes."); return; }
        const entry = {kind:"stroke", points:[x,y]};
        entries.push(entry);
        gesture = {before, entry, id:event.pointerId};
      }
      canvas.setPointerCapture(event.pointerId);
      paint();
    });
    canvas.addEventListener("pointermove", event => {
      if (tool === "loop" && !gesture) {
        const at = pointOnGrid(event);
        const direction = at && !event.shiftKey && handleAt(at)?.direction;
        if (direction) {
          const [row, column] = direction;
          canvas.style.cursor = row && column ? (row === column ? "nwse-resize" : "nesw-resize") : row ? "ns-resize" : "ew-resize";
        } else canvas.style.cursor = at && !event.shiftKey && loopAt(at) ? "move" : "crosshair";
      }
      if (gesture?.id !== event.pointerId) return;
      if (gesture.kind === "loop") { updateLoopGesture(event); paint(); return; }
      const [x,y] = point(event);
      const entry = gesture.entry;
      if (entry.kind === "label") {
        if (Math.hypot(x - gesture.origin[0], y - gesture.origin[1]) < 5 && !gesture.moved) return;
        gesture.moved = true;
        entry.x = clamp(x-gesture.offset[0]);
        entry.y = clamp(y-gesture.offset[1]);
      } else if (Math.hypot(x-entry.points.at(-2), y-entry.points.at(-1)) >= 3) {
        if (entry.points.length < 192) entry.points.push(x,y);
        else entry.points.splice(-2,2,x,y);
      }
      paint();
    });
    const stop = event => {
      if (gesture?.id !== event.pointerId) return;
      if (gesture.kind === "loop") { stopLoop(event); return; }
      const {before, entry, repeat, moved} = gesture;
      gesture = null;
      commit(before);
      if (repeat && !moved && event.type === "pointerup") openLabel([entry.x, entry.y], entry);
    };
    canvas.addEventListener("pointerup", stop);
    canvas.addEventListener("pointercancel", stop);
    canvas.addEventListener("lostpointercapture", stop);
    widget.addEventListener("keydown", event => {
      if (event.target.closest("[data-loop-select]") && ["Delete", "Backspace"].includes(event.key)) {
        event.preventDefault();
        removeLoop(loops()[Number(event.target.dataset.loopSelect)]);
        canvas.focus({preventScroll: true});
      }
    });
    canvas.addEventListener("keydown", event => {
      if (tool === "loop" && selectedLoop) {
        if (["Delete", "Backspace"].includes(event.key)) {
          event.preventDefault();
          removeLoop(selectedLoop);
          return;
        }
        const delta = kmapLoopDirections[event.key];
        if (delta) {
          event.preventDefault();
          const before = snapshot();
          const next = shiftKmapLoop(kmap, selectedLoop, delta, null);
          entries = entries.map(entry => entry === selectedLoop ? next : entry);
          selectedLoop = next;
          commit(before);
          return;
        }
      }
      if (tool === "text" && event.key === "Enter") {
        event.preventDefault();
        openLabel(selectedLabel ? [selectedLabel.x, selectedLabel.y] : [250, 350], selectedLabel);
        return;
      }
      if (!selectedLabel) return;
      const moves = {ArrowLeft:[-12,0], ArrowRight:[12,0], ArrowUp:[0,-12], ArrowDown:[0,12]};
      const shift = moves[event.key];
      if (!shift && event.key !== "Delete" && event.key !== "Backspace") return;
      event.preventDefault();
      const before = snapshot();
      if (shift) {
        selectedLabel.x = clamp(selectedLabel.x + shift[0]);
        selectedLabel.y = clamp(selectedLabel.y + shift[1]);
      } else {
        entries = entries.filter(entry => entry !== selectedLabel);
        selectedLabel = null;
      }
      commit(before);
    });
    if (kmap) selectTool(tool);
  }
  renderLoopControls();
  paint();
  const resize = new ResizeObserver(paint);
  resize.observe(canvas);
  if (table) resize.observe(table);
  return () => resize.disconnect();
}

function mountPracticeVisuals(host) {
  if (typeof ResizeObserver !== "function" || !host) return [];
  return [...host.querySelectorAll("[data-visual-area]")].flatMap(widget => {
    const areaId = widget.dataset.visualArea;
    const scopeId = widget.dataset.kmapLoopScope || widget.closest("[data-practice-scope]")?.dataset.practiceScope;
    const view = practiceScopeViews.get(scopeId);
    const visual = view?.visuals.get(areaId);
    const key = view && practiceDraftKey(view.part.scopeId);
    if (!visual || !key) return [];
    const initial = loadPracticeDraft(key).visuals[areaId];
    const save = value => updateVisualDraft(key, areaId, value, view);
    return [visual.item.type === "matchingResponse"
      ? mountVisualMatching(widget, visual.item, initial, save)
      : mountVisualDrawing(widget, initial, save, visual.kmap)];
  });
}

function bitGridMarkup(item, scopeId, getField = null) {
  const draft = loadPracticeDraft(practiceDraftKey(scopeId));
  const name = escapeHtml(item.areaId);
  const columns = item.rows[0].length;
  const rows = item.rows.map((bits, row) => {
    const parity = row === item.selectableRows;
    const cells = [...bits].map((bit, column) => {
      const fieldId = [item.areaId, row + 1, column + 1];
      const stored = draft.fields[JSON.stringify(["choice", fieldId])] === practiceCheckmark;
      const label = `Data byte ${row + 1}, column ${column + 1} from the left (printed ${bit})`;
      const field = !parity && getField?.(fieldId, label);
      const input = field ? `<input type="radio" name="${name}" value="${practiceCheckmark}"
        data-practice-scope="${escapeHtml(scopeId)}" data-practice-field="${escapeHtml(field.key)}" aria-label="${escapeHtml(label)}">` : "";
      return `<td>${input ? `<label class="practice-bit-choice">${input}<span>${bit}</span></label>`
        : `<span${stored ? ' class="is-chosen" aria-label="' + escapeHtml(label + ", selected") + '"' : ""}>${bit}</span>`}</td>`;
    }).join("");
    return `<tr><th scope="row">${parity ? escapeHtml(item.rowLabel) + " →" :
      '<span class="screen-reader-only">Data byte ' + (row + 1) + '</span>'}</th>${cells}</tr>`;
  }).join("");
  return `<table class="practice-bit-grid" aria-label="Parity block. Choose one bit from a data byte.">
    <thead><tr><th colspan="${columns}"></th><th scope="col" aria-label="${escapeHtml(item.columnLabel)}"><span class="practice-parity-column-label">parity<br>bit<br>↓</span></th></tr></thead>
    <tbody>${rows}</tbody></table>`;
}

function practiceVisualAnswerText(view, draft) {
  return [...view.visuals.values()].flatMap(({item}) => item.type === "matchingResponse"
    ? matchingPairs(draft.visuals[item.areaId], item).map(pair => matchingPairText(item, pair)) : []).join("\n");
}

function importPracticeDrawingLabels(view) {
  const draft = loadPracticeDraft(practiceDraftKey(view.part.scopeId));
  const labels = [...view.visuals.values()].flatMap(({item, kmap}) => {
    if (item.type === "matchingResponse") return [];
    return drawingEntries(draft.visuals[item.areaId], kmap).flatMap(entry => {
      if (entry.kind === "label") return [entry.text];
      return entry.kind === "loop" ? [kmapLoopText(kmap, entry)] : [];
    });
  });
  const answer = practiceControl(view, "practiceAnswer");
  if (!labels.length || !answer || answer.disabled) return;
  const added = labels.filter(text => !answer.value.split("\n").includes(text));
  answer.value = [answer.value.trim(), ...added].filter(Boolean).join("\n");
  answer.dispatchEvent(new Event("input", {bubbles:true}));
  answer.focus();
}

const textResponseTypes = new Set(["inferred_text_response_area", "structured_response_area"]);

function makePracticeScopeViews(question, selected) {
  const parts = practicePartsForQuestion(question);
  if (selected) {
    const index = parts.findIndex(part => part.scopeId === selected.scopeId);
    if (index < 0) parts.push(selected);
    else parts[index] = { ...parts[index], ...selected };
  }
  return new Map(parts.map(part => {
    const status = practicePolicyStatus(question, part);
    return [part.scopeId, {
      part, suffix: parts.length > 1 ? part.scopeId : "", status,
      editable: status === "BOUND" || status === visualSchemeStatus,
      fields: new Map(), visuals: new Map(),
      tableNumber: 0, pending: false,
      hasCode: part.markSchemeEntries?.some(entry => entry.parts?.some(record =>
        record.blocks?.some(block => block.type === "PSEUDOCODE" || block.type === "PROGRAM"))) ||
        /\b(?:write|complete|amend)\b[^.]{0,100}\b(?:pseudocode|program code|program|procedure|function|algorithm)\b/i.test(part.prompt || ""),
    }];
  }));
}

function longPrintedAnswer(item) {
  return item?.type === "response" && item.responseType === "answer_line" &&
    item.purpose !== "working_space" && item.bbox?.xMax - item.bbox?.xMin >= 180;
}

function practiceInlineContinuation(first, next, lineOwner) {
  if (first.type !== "inlineResponse" || !next || first.page !== next.page ||
      first.scope === "sharedContext" || next.scope === "sharedContext") return null;
  const source = first.parts || [];
  const terminal = source.at(-1);
  const prefix = source.slice(0, -1);
  if (!longPrintedAnswer(terminal) || !prefix.length || !prefix.every(item => item.type === "text") ||
      !prefix.some(item => item.text?.trim()) || next.type !== "response" || next.responseType !== "answer_line" ||
      next.purpose === "working_space" || String(next.label ?? "").trim()) return null;
  const owner = lineOwner(terminal);
  const separation = next.bbox?.yMin - terminal.bbox?.yMin;
  return owner && lineOwner(next) === owner && owner === (first.leafId || first.canonicalOwnerId || owner) &&
    terminal.page === next.page && separation >= 10 && separation <= 36 ? { terminal, prefix, owner } : null;
}

function canonicalQuestionMarkup(question, { scope = null } = {}) {
  practiceScopeViews = makePracticeScopeViews(question, scope);
  const root = question.assessmentScopes?.find(scope => scope.kind === "QUESTION");
  const flow = question.renderingContract?.renderedFlow || root?.renderedFlow;
  if (question.assessmentStatus === withdrawnStatus || !flow?.question?.length) return "";
  const scopes = question.assessmentScopes || [];
  const nodes = new Map([
    ...scopes.flatMap(scope => scope.semanticNodes || []),
    ...(question.renderingContract?.structures || [])
  ].map(node => [node.nodeId, node]));
  const questionId = root?.questionId || question.id;
  const scopeId = scope?.scopeId;
  const prefaceItems = new Set();
  const questions = flow.question;
  for (const view of practiceScopeViews.values()) {
    const printedProgramCue = questions.some(item => item.type === "text" && item.leafId === view.part.scopeId &&
      /\bwrite\s+(?:the\s+)?program\s+code\b/i.test(item.text));
    view.programInstruction = question.syllabusId === advancedSyllabusId && Number(question.paperNumber) === 4 &&
      (printedProgramCue || /\bwrite\s+(?:the\s+)?program\s+code\b/i.test(view.part.prompt || ""));
    const group = practiceGroupContext(questions, view.part.scopeId, questionId, scopes, nodes,
      question.sourceReferences?.questionPaper?.pages || []);
    view.group = group;
    if (group) for (const item of group.preface) prefaceItems.add(item);
  }
  const group = practiceScopeViews.get(scopeId)?.group;
  const scopeAttribute = owner => practiceScopeViews.has(owner) ? ` data-practice-scope="${escapeHtml(owner)}"` : "";
  const sourceAnchor = id => id ? ` data-practice-answer-anchor="${escapeHtml(id)}"` : "";
  const directOwner = (item, node) => {
    const owner = practiceFlowOwner(item, node) || questionId;
    return item.scope !== "sharedContext" && !prefaceItems.has(item) &&
      (!item.canonicalOwnerId || item.canonicalOwnerId === owner) && (!node?.ownerQuestionId || node.ownerQuestionId === owner)
      ? owner : null;
  };
  const wrapResponse = (markup, owner, anchor) => owner && markup
    ? `<div class="practice-source-response"${sourceAnchor(anchor)}${scopeAttribute(owner)}>${markup}</div>` : markup;
  const fieldKey = (type, id) => JSON.stringify([type, id]);
  const registerField = (view, type, id, label, { continuations = [], checkbox = false, radioGroup,
    wordChoice, binaryDigit, migrateAnswer, inlinePrefix = false, compactLabel } = {}) => {
    const key = fieldKey(inlinePrefix ? "blank" : type, id);
    if (view.fields.has(key)) return null;
    const index = view.fields.size + 1;
    const field = {
      key, type, scopeId: view.part.scopeId, migrateAnswer, inlinePrefix,
      label: label || (type === "line" ? "Answer " : "Blank ") + index,
      ...(checkbox && { checkbox }),
      ...(radioGroup && { radioGroup }),
      ...(wordChoice && { wordChoice }),
      ...(binaryDigit && { binaryDigit }),
      ...(compactLabel && { compactLabel }),
      ...(type === "line" && {
        printedLabel: Boolean(label),
        continuationKeys: continuations.map(line => fieldKey(type, line.areaId)),
      }),
    };
    view.fields.set(key, field);
    return field;
  };
  const addField = (view, type, id, label, className, options) => {
    const field = registerField(view, type, id, label, options);
    return field ? practiceInputMarkup(field, className, options) : "";
  };
  const kmapPlacements = new Map();
  for (const item of questions) {
    const node = nodes.get(item.nodeId);
    if (node?.nodeType !== "KMAP_PRACTICE" || !["kmapGrid", "kmapLoop"].includes(item.type)) continue;
    const map = kmapPlacements.get(node.nodeId) || { node };
    map[item.type === "kmapGrid" ? "gridItem" : "loopItem"] = item;
    kmapPlacements.set(node.nodeId, map);
  }
  for (const [id, map] of kmapPlacements) {
    const { node, gridItem, loopItem } = map;
    const fill = practiceScopeViews.get(node.fillScopeId);
    const loop = practiceScopeViews.get(node.loopScopeId);
    if (!gridItem || loopItem?.leafId !== node.loopScopeId || loopItem.areaId !== node.loopAreaId ||
        (!node.prefilled && (!fill || directOwner(gridItem, node) !== node.fillScopeId)) || !loop) {
      kmapPlacements.delete(id);
      continue;
    }
    Object.assign(map, { fill, loop, visual: { item: loopItem, kmap: node, label: "Karnaugh map practice" } });
    if (fill) fill.kmap = map;
    loop.kmap = map;
    if (loop.editable) loop.visuals.set(loopItem.areaId, map.visual);
  }
  const answerLine = item => item.type === "response" &&
    item.responseType === "answer_line" && item.purpose !== "working_space";
  const lineOwner = item => {
    const owner = directOwner(item, nodes.get(item.nodeId));
    return owner && item.areaId?.startsWith(`${owner}::`) ? owner : null;
  };
  const binaryDigits = (view, areaId, row, label, length, editable) => {
    const owner = view.part.scopeId;
    const cells = Array.from({ length }, (_, index) => {
      const column = length - index;
      const caption = `${label}, column ${column} from the right`;
      const field = editable && registerField(view, "binary", [areaId, row, column], caption, { binaryDigit: row });
      if (!field) return '<span class="practice-binary-empty"></span>';
      return `<input type="text" maxlength="1" inputmode="numeric" pattern="[01]" autocomplete="off"
        aria-label="${escapeHtml(caption)}" data-binary-row="${row}" data-practice-field="${escapeHtml(field.key)}"${scopeAttribute(owner)}>`;
    });
    return `<span class="practice-binary-label">${escapeHtml(label)}</span>${row === "addend" ? '<span aria-hidden="true">+</span>' : ""}${cells.join("")}`;
  };
  const workingGrid = (view, areaId) => {
    const addition = view.part.additionWorksheet;
    if (!addition) return "";
    const saved = loadPracticeDraft(practiceDraftKey(view.part.scopeId)).fields;
    const rows = binaryDigits(view, areaId, "carry", "Carry", 9, true) +
      '<span aria-hidden="true"></span><span aria-hidden="true"></span>' +
      [...addition.first].map(digit => `<span data-binary-operand="0">${escapeHtml(digit)}</span>`).join("") +
      binaryDigits(view, areaId, "addend", "Addend", 8, true);
    const filled = [...view.fields.values()].some(field => field.binaryDigit && saved[field.key]);
    return `<details class="practice-working-grid"${filled ? " open" : ""}>
      <summary>Use carry boxes</summary>
      <p>Enter ${escapeHtml(addition.denary)} in binary on the last row. Place each carry above the column that receives it.</p>
      <div class="practice-binary-grid" role="group" aria-label="Binary addition working" data-binary-worksheet>${rows}</div>
    </details>`;
  };
  const renderAnswerLines = (line, owner, continuations, prefix = null) => {
    const printed = String(line.label ?? "").trim();
    const sourceLabel = prefix?.map(item => item.text).join(" ").trim();
    const label = [sourceLabel, printed].filter(Boolean).join(" ");
    const captionText = prefix ? [prefix.map(item => questionRichText(item.text, item.runs)).join(" "), escapeHtml(printed)]
      .filter(Boolean).join(" ") : escapeHtml(label);
    const caption = captionText ? `<span class="practice-answer-label">${captionText}</span>` : "";
    const blockClass = `practice-answer-block${prefix ? " is-inline-prefix" : ""}`;
    const anchor = sourceAnchor(line.areaId);
    const view = practiceScopeViews.get(owner);
    const field = view?.editable ? registerField(view, "line", line.areaId, label, { continuations, inlinePrefix: Boolean(prefix) }) : null;
    if (field) {
      const working = /^Working(?: space)?$/i.test(printed);
      const mono = prefix?.some(item => item.runs?.some(run => run.code));
      return `<label class="${blockClass}"${anchor}>${caption}
        <textarea rows="1" class="practice-answer-textarea${mono ? " practice-code-answer" : ""}" aria-label="${escapeHtml(field.label)}"
          ${working ? 'placeholder="One line is fine. No need to align columns."' : ""}
          data-practice-field="${escapeHtml(field.key)}"${scopeAttribute(owner)}></textarea></label>${working ? workingGrid(view, line.areaId) : ""}`;
    }
    return `<div class="${blockClass}"${anchor}>${caption}<span class="practice-answer-placeholder" aria-label="Printed answer space"></span></div>`;
  };
  const qp = question.sourceReferences?.questionPaper;
  const deferredTextAreas = [];
  const render = (item, inline = false, canOwn = true) => {
    if (item.purpose === "working_space") return "";
    const node = nodes.get(item.nodeId);
    const owner = practiceFlowOwner(item, node) || questionId;
    const active = scopeId && owner === scopeId;
    const responseOwner = canOwn ? directOwner(item, node) : null;
    const view = practiceScopeViews.get(responseOwner);
    const editable = Boolean(view?.editable);
    if (view && (item.type === "codeEditor" || item.type === "code")) {
      view.hasCode = true;
    }
    const page = item.page || node?.sourcePageNumber || node?.sourcePageNumbers?.[0];
    const figureUrl = node?.visualAssetUrl;
    const sourcePage = node?.nativeContinuation?.sourcePage || page;
    const qpLink = officialPageLinks(qp, sourcePage ? [sourcePage] : [], "Question paper");
    const figure = /^\/api\/question-figure\?[^#]+$/.test(figureUrl || "")
      ? `<img src="${escapeHtml(figureUrl)}" alt="${escapeHtml(item.alt || ("Original question figure" + (page ? " on PDF page " + page : "")))}" loading="lazy">` : "";
    const label = escapeHtml(item.label ?? "");
    if (item.type === "kmapGrid" && node?.nodeType === "KMAP_PRACTICE") {
      const map = canOwn && kmapPlacements.get(node.nodeId);
      if (!map) return practiceKmapTable(node);
      const mode = node.prefilled || (map.loop.editable && scopeId === node.loopScopeId) ? "loop" : "fill";
      const renderCell = map.fill?.editable ? cell => {
        const caption = `${node.rowAxis}=${node.rowLabels[cell.rowIndex]}, ${node.columnAxis}=${node.columnLabels[cell.columnIndex]}`;
        const field = registerField(map.fill, "cell", practiceKmapCellId(node, cell), caption);
        if (!field) return "";
        field.kmap = node;
        return `<input type="text" class="practice-kmap-input" maxlength="1" autocomplete="off" spellcheck="false"
          aria-label="K-map cell ${escapeHtml(caption)}" data-practice-scope="${escapeHtml(field.scopeId)}"
          data-practice-field="${escapeHtml(field.key)}"${mode === "loop" ? ' readonly tabindex="-1"' : ""}>`;
      } : null;
      return visualDrawingMarkup(map.visual, map.loop.editable, { main: true, mode, renderCell });
    }
    if (item.type === "kmapLoop" && node?.nodeType === "KMAP_PRACTICE") {
      const map = canOwn && kmapPlacements.get(node.nodeId);
      if (!map?.loop.editable) return "";
      return `<div class="practice-kmap-review" data-kmap-review="${escapeHtml(node.nodeId)}"${sourceAnchor(item.areaId)}${scopeAttribute(node.loopScopeId)}>
        <p data-kmap-summary role="status">No loops yet</p>
        <button type="button" class="practice-preview-link" data-kmap-jump="loop">Edit loops on the K-map ↑</button>
      </div>`;
    }
    if (item.type === "formulaFigure" && figure && node?.nodeType === "FORMULA_PDF_REGION") {
      const width = item.bbox.xMax - item.bbox.xMin;
      return `<figure class="practice-formula" style="--formula-width:${Math.round(width)}pt">
        <img src="${escapeHtml(figureUrl)}" alt="${escapeHtml(item.alt)}" loading="lazy">
      </figure>`;
    }
    if (item.type === "bitGrid") {
      if (editable) view.bitGrid = item;
      const getField = editable ? (id, label) => registerField(view, "choice", id, label, {
        checkbox: true, radioGroup: item.areaId,
      }) : null;
      return wrapResponse(bitGridMarkup(item, responseOwner, getField), responseOwner, item.areaId);
    }
    if (item.type === "matchingResponse" || item.type === "drawingResponse" ||
        (item.type === "response" && item.responseType === "visual_response_area")) {
      const visualOwner = item.leafId || questionId;
      const image = /^\/api\/question-figure\?[^#]+$/.test(figureUrl || "") ? figureUrl : "";
      const visual = {item, image, label: item.label || "Drawing area"};
      const visualView = canOwn && !prefaceItems.has(item) && item.scope !== "sharedContext" && practiceScopeViews.get(visualOwner);
      if (visualView?.editable) {
        if (item.retainTextAnswer) {
          visualView.retainDrawingText = true;
          visualView.retainedTextAreaId = item.retainedTextAreaId;
        }
        if (item.responseFields?.length) {
          visual.scopeId = visualOwner;
          visual.scopeFields = item.responseFields.flatMap(source => {
            const type = source.draftKind === "line" ? "line" : "blank";
            const field = registerField(visualView, type, source.areaId, source.label);
            if (!field) return [];
            field.onDrawing = true;
            return [{ source, field }];
          });
        }
        visualView.visuals.set(item.areaId, visual);
        return wrapResponse(renderVisualWidget(visual, true) + (qpLink ? `<p>${qpLink}</p>` : ""), visualOwner, item.areaId);
      }
      const placeholder = item.type === "matchingResponse" ? renderVisualWidget(visual, false)
        : figure ? `<figure class="practice-drawing-answer">${figure}<figcaption>Drawing area</figcaption></figure>`
          : '<span class="practice-answer-placeholder" aria-label="Drawing area"></span>';
      return wrapResponse(placeholder, visualOwner, item.areaId);
    }
    switch (item.type) {
      case "heading": {
        const text = label + (Number.isFinite(item.marks) ? ` <small>[${item.marks}]</small>` : "");
        return `<h3 class="practice-flow-heading${active ? " is-current-part" : ""}" data-practice-flow-part="${escapeHtml(item.leafId || "")}"${scopeAttribute(item.leafId)}${active ? ' aria-current="true"' : ""}>${text}</h3>`;
      }
      case "groupHeading": {
        const current = item === group?.heading;
        const anchor = current ? " data-practice-current-group" : "";
        const preface = current && group.preface.size ? " data-practice-group-preface" : "";
        return `<h3 class="practice-flow-heading"${anchor}${preface}>${label}</h3>`;
      }
      case "text": {
        const tag = inline ? "span" : "p";
        const align = item.textAlign === "center" ? ' class="practice-centered"' : "";
        const indent = Number.isFinite(item.indentRatio) && item.indentRatio > 0
          ? ` style="padding-inline-start:${Math.min(50, item.indentRatio * 100)}%"` : "";
        const content = item.boxedValue
          ? `${escapeHtml(item.boxedValue.label)} <span class="practice-boxed-value">${escapeHtml(item.boxedValue.value)}</span>`
          : questionRichText(item.text, item.runs);
        const circles = !inline && /^\s*○\s/u.test(item.text) ? circleListRows(item).children : [];
        return circles.length ? circleListMarkup(circles) : `<${tag}${align}${indent}>${content}</${tag}>`;
      }
      case "scalarGroup":
        return `<div class="practice-flow-inline">${(item.parts || []).map(part => render(part, true, false)).join("")}</div>`;
      case "inlineResponse": {
        const scroll = (item.parts || []).some(part => part.type === "response" && part.purpose !== "working_space");
        const attrs = scroll ? ' tabindex="0" role="region" aria-label="Printed line and answer"' : "";
        const classes = scroll ? "practice-flow-inline practice-inline-scroll" : "practice-flow-inline";
        const parts = item.parts || [];
        const markup = `<div class="${classes}"${attrs}>${parts.map(part => render(part, true, editable)).join("")}</div>`;
        const blank = parts.find(part => part.type === "response" && part.purpose !== "working_space");
        return blank ? wrapResponse(markup, responseOwner, blank.areaId) : markup;
      }
      case "list":
        return `<ul>${(item.items || []).map(row => `<li>${questionRichText(row.text, row.runs)}</li>`).join("")}</ul>`;
      case "code":
      case "codeEditor": {
        const editor = item.type === "codeEditor";
        const lines = editor ? node?.orderedLines : item.lines;
        const text = editor ? node?.text : item.text;
        const slotNode = editor ? node?.draftNodeId || node?.nodeId : item.nodeId || responseOwner;
        const markup = practiceCodeMarkup(lines, text, editable && slotNode
          ? (id, widthPoints) => addField(view, "blank", [slotNode, id], null,
            "practice-inline-input practice-code-slot" + (Number.isFinite(widthPoints) ? " practice-code-wide-slot" : ""), { widthPoints }) : null,
        editor ? null : part => render(part, true, editable));
        const blank = lines?.flatMap(line => line.parts || [])
          .find(part => part.type === "response" && part.purpose !== "working_space");
        const hasSlots = lines?.some(line => line.slotIds?.some(id => /^PSEUDOCODE_SLOT_\d+$/.test(id)));
        if (view?.programInstruction && (blank || hasSlots)) view.completeProgram = true;
        return blank || hasSlots ? wrapResponse(markup, responseOwner, item.nodeId || blank?.areaId) : markup;
      }
      case "choiceGroup": {
        const wordChoice = item.selectionPresentation === "circle";
        const radioGroup = item.selectionLimit === 1 ? item.areaId : "";
        const layout = ["rows", "columns"].includes(item.layout) ? item.layout : "list";
        const side = item.boxSide === "left" ? "left" : "right";
        const options = item.options.map(option => {
          const field = editable && registerField(
            view, "choice", [item.areaId, option.optionId], option.text,
            { checkbox: true, radioGroup, wordChoice }
          );
          const text = `<span class="practice-choice-text">${questionRichText(option.text, option.runs)}</span>`;
          const shell = field ? "label" : "span";
          const name = radioGroup ? ` name="${escapeHtml(radioGroup)}"` : "";
          const control = field
            ? `<input class="practice-choice-input" type="${radioGroup ? "radio" : "checkbox"}"${name} value="${practiceCheckmark}" data-practice-field="${escapeHtml(field.key)}"${scopeAttribute(responseOwner)}>`
            : '<span class="practice-choice-placeholder" aria-hidden="true"></span>';
          return `<${shell} class="practice-choice-option">${control}${text}</${shell}>`;
        });
        const role = radioGroup && editable ? "radiogroup" : "group";
        if (wordChoice) {
          const rows = [];
          item.options.forEach((option, index) => (rows[option.row] ??= []).push(options[index]));
          const markup = rows.map(row => `<div class="practice-word-choice-row">${row.join("")}</div>`).join("");
          const status = editable ? `<p class="practice-word-choice-status" role="status" data-practice-word-status>0 / ${item.selectionLimit} selected.</p>` : "";
          return wrapResponse(`<div class="practice-word-choice" data-practice-word-choice="${item.selectionLimit}" role="${role}" aria-label="Words to circle">${markup}${status}</div>`,
            responseOwner, item.areaId);
        }
        const classes = `practice-choice-group is-${layout} is-${side}`;
        return wrapResponse(`<div class="${classes}" role="${role}" aria-label="Answer options">${options.join("")}</div>`,
          responseOwner, item.areaId);
      }
      case "table": {
        const allowCells = editable && node?.ownerQuestionId === responseOwner && node?.responseAreaId;
        const tableIndex = allowCells ? ++view.tableNumber : null;
        const tickHeaders = allowCells ? tickTableHeaders(node.rows) : new Map();
        // A choice area alone can also mean "circle". Require a printed
        // tick instruction when the column labels lack tick markers.
        const tickChoice = allowCells && !tickHeaders.size && /^choice-area-\d+$/.test(node.responseAreaId) &&
          /\b(?:tick\s*(?:\([^)]+\)\s*)?(?:one|the|to|either|all)|(?:place|put|give)\s+(?:a|one|the)\s+tick)\b/i.test(view.part.prompt);
        const headerFor = column => tableRowCells(node?.rows?.[0] || []).find(cell => cell.columnIndex === column)?.text;
        const narrative = node?.rows?.some(row => tableRowCells(row)
          .some(cell => narrativeGridCell(cell, headerFor(cell.columnIndex)) ||
            cell.printedAnswerRows?.some(row => row.numbered === true)));
        const markup = nativeTableMarkup(node?.rows, (cell, { rowHeader, columnHeader }) => {
          const canFill = allowCells && cell.editable === true && !rowHeader && !columnHeader &&
            Number.isInteger(cell.rowIndex) && Number.isInteger(cell.columnIndex);
          const printedHeader = tickHeaders.get(cell.columnIndex) ?? headerFor(cell.columnIndex);
          const header = node?.displayGrid ? printedHeader?.replace(/\s+/g, " ").trim() : printedHeader;
          const label = `Table ${tableIndex}, row ${cell.rowIndex + 1}, column ${cell.columnIndex + 1}${header ? ` (${header})` : ""}`;
          if (cell.printedAnswerRows?.length) {
            return printedGridAnswerRows(cell.printedAnswerRows, canFill ? (slot, blank, numbered) =>
              addField(view, "cell", [node.nodeId, cell.rowIndex, cell.columnIndex, slot.slotId], `${label}, blank ${blank}`,
                numbered ? "practice-answer-textarea practice-grid-textarea" : "practice-grid-input practice-grid-inline-slot",
                { multiline: numbered, widthPoints: numbered ? undefined : slot.widthPoints }
              ) : null);
          }
          const hasAnswerSource = cell.printedAnswerLineInput === true ||
            (!node?.printedAnswerLinesOnly && !cell.sourceSpanIds?.length);
          if (canFill && !String(cell.text ?? "").trim() && hasAnswerSource) {
            const checkbox = tickChoice || tickHeaders.has(cell.columnIndex) ||
              node.tickChoiceColumnIndices?.includes(cell.columnIndex) === true;
            const multiline = !checkbox && narrativeGridCell(cell, printedHeader);
            const controlClass = multiline ? "practice-answer-textarea practice-grid-textarea"
              : checkbox ? "practice-grid-checkbox" : "practice-grid-input" +
                (wideGridInput(cell, printedHeader, node) ? " practice-grid-input-wide" : "");
            const compactLabel = node.projectionRole === "BATCH1_NATIVE_ANSWER_GRID"
              ? "Table " + tableIndex + " r" + (cell.rowIndex + 1) + " c" + (cell.columnIndex + 1) : null;
            const input = addField(view, "cell", cell.batch1DraftIdentity || [node.nodeId, cell.rowIndex, cell.columnIndex], label,
              controlClass, { checkbox, multiline, compactLabel });
            if (input) return input;
          }
          if (cell.inlineList?.length) return cell.inlineList.map(row => `<div class="practice-cell-list-line${row.depth === 1 ?
            " is-child" : ""}">${questionRichText(row.text, row.runs)}</div>`).join("");
          return printedTableContinuation(cell) || printedTableCode(cell);
        }, { scrollLabel: "Question table", alignStatements: true, sourceGrid: node?.displayGrid,
          columnWidths: node?.displayColumnWidths, narrative, restoredGrid: node?.projectionRole === "BATCH1_NATIVE_ANSWER_GRID" });
        return node?.responseAreaId ? wrapResponse(markup, responseOwner, node.responseAreaId) : markup;
      }
      case "figure":
        return `<figure>${figure}<figcaption>${qpLink}</figcaption></figure>`;
      case "arithmetic": {
        const worksheet = item.binaryWorksheet;
        if (worksheet && view) {
          if (editable) {
            view.binaryWorksheet = true;
            view.retainedTextAreaId = worksheet.legacyResponseAreaId;
          }
          const digits = (row, label, length) => binaryDigits(view, worksheet.responseAreaId, row, label, length, editable);
          const operands = worksheet.operands.map((value, index) =>
            '<span aria-hidden="true"></span>' +
            `<span class="practice-binary-operator">${index ? escapeHtml(worksheet.operator) : ""}</span>` +
            [...value].map(digit => `<span data-binary-operand="${index}">${digit}</span>`).join("")).join("");
          return wrapResponse(`<div class="practice-binary-grid" role="group" aria-label="Binary addition" data-binary-worksheet>
            ${digits("carry", "Carry", worksheet.carryColumns)}
            ${operands}<span class="practice-binary-rule" aria-hidden="true"></span>
            ${digits("result", "Result", worksheet.resultColumns)}
          </div>`, responseOwner, worksheet.responseAreaId);
        }
        if (!node) return "";
        const operands = node.operands || [node.operandA ?? node.leftOperand ?? "", node.operandB ?? node.rightOperand ?? ""];
        return `<div class="practice-arithmetic">${operands.map((value, i) => `<div>${i === operands.length - 1
          ? escapeHtml(node.operator ?? "") + " " : ""}${escapeHtml(value)}</div>`).join("")}</div>`;
      }
      case "response": {
        const classes = "practice-printed-blank";
        const canFill = ["answer_line", "inline_blank", "structured_response_field"].includes(item.responseType);
        if (textResponseTypes.has(item.responseType)) {
          if (!editable || !item.areaId?.startsWith(`${responseOwner}::`)) return "";
          deferredTextAreas.push({ view, item });
          return `<!--practice-text-area:${deferredTextAreas.length - 1}-->`;
        }
        if (canFill && editable && item.areaId?.startsWith(`${responseOwner}::`)) {
          const multiline = inline && longPrintedAnswer(item);
          const controlClass = multiline ? "practice-answer-textarea practice-inline-long-answer" : `practice-inline-input ${classes}`;
          const input = addField(view, "blank", item.areaId, null, controlClass, { multiline });
          if (input) return input;
        }
        const source = !inline && canFill ? sourceAnchor(item.areaId) + scopeAttribute(responseOwner) : "";
        return `<span class="${classes}" aria-label="Printed answer space"${source}>${label}</span>`;
      }
      default:
        return "";
    }
  };
  const preRelease = flow.preRelease?.length ? `<details><summary>Original pre-release material</summary>${
    flow.preRelease.map(item => render(item, false, false)).join("")
  }</details>` : "";
  const blocks = [];
  const lastPlacement = new Map();
  for (const [index, item] of questions.entries()) {
    if (prefaceItems.has(item) || item.scope === "sharedContext" || item.type === "groupHeading") continue;
    const owner = practiceFlowOwner(item, nodes.get(item.nodeId)) || questionId;
    if (practiceScopeViews.has(owner)) lastPlacement.set(owner, index);
  }
  for (let index = 0; index < questions.length; index++) {
    const item = questions[index];
    if (item.type === "list") {
      const list = practiceListBlock(questions, index);
      blocks.push({ html: list.html, end: list.end });
      index = list.end;
      continue;
    }
    const inline = practiceInlineContinuation(item, questions[index + 1], lineOwner);
    if (!inline && !answerLine(item)) {
      blocks.push({ html: render(item), end: index, parallel: item.parallelGroupId });
      continue;
    }
    const owner = inline?.owner || lineOwner(item);
    const continuations = [];
    // A label or any intervening printed item starts a separate answer.
    // Merge only adjacent, unlabeled lines bound to the same part.
    for (let next = flow.question[index + 1]; owner && next && answerLine(next) &&
        !String(next.label ?? "").trim() && lineOwner(next) === owner; next = flow.question[index + 1]) {
      continuations.push(next);
      index++;
    }
    blocks.push({ html: renderAnswerLines(inline?.terminal || item, owner, continuations, inline?.prefix), end: index });
  }
  const hasControl = new Set([...practiceScopeViews.values()].filter(view => view.fields.size || view.visuals.size));
  const printedAreas = deferredTextAreas.map(({view, item}) => {
    if (hasControl.has(view)) return "";
    const field = registerField(view, "line", item.areaId, "", { migrateAnswer: !view.fields.size });
    if (!field) return "";
    const classes = "practice-answer-textarea" + (view.hasCode ? " practice-code-answer" : "");
    return `<div class="practice-answer-block"${sourceAnchor(item.areaId)}>${practiceInputMarkup(field, classes, { multiline: true })}</div>`;
  });
  const attached = new Set();
  const pieces = blocks.map(({ html, end, parallel }) => {
    const partText = html.replace(/<!--practice-text-area:(\d+)-->/g, (_, index) => printedAreas[index]);
    if (practiceScopeViews.size < 2) return { partText, parallel, controls: "" };
    const forms = [...lastPlacement].filter(([, index]) => index === end).map(([id]) => {
      attached.add(id);
      return practiceControlsMarkup(practiceScopeViews.get(id));
    });
    return { partText, parallel, controls: forms.join("") };
  });
  const markup = pieces.map((piece, index) => {
    if (!piece.parallel) return piece.partText + piece.controls;
    if (pieces[index - 1]?.parallel === piece.parallel) return piece.partText + "</div>" + piece.controls;
    if (pieces[index + 1]?.parallel === piece.parallel) return '<div class="practice-parallel-grid" tabindex="0" role="region" aria-label="Side-by-side question tables">' +
      piece.partText;
    return piece.partText + piece.controls;
  }).join("");
  const missing = practiceScopeViews.size < 2 ? "" : [...practiceScopeViews.values()]
    .filter(view => !attached.has(view.part.scopeId)).map(view => practiceControlsMarkup(view)).join("");
  return preRelease + markup + missing;
}

function markSchemeListOffset(line, text) {
  const prefix = text.match(/^(?:[ \t]*[•·●▪◦–—−-])+[ \t]+/)?.[0] || "";
  const dash = prefix.search(/[−–—-]\s*$/);
  if (dash < 0 || !/^\d/.test(text.slice(prefix.length))) return prefix.length;
  // PDF list dashes sit in a separate gutter. A nearby minus (e.g. – 51)
  // or a subtraction row shares the number's column and must survive.
  const [marker, value] = (line.sourceSpans || []).filter(span => span.text?.trim());
  const gap = value?.bbox?.[0] - marker?.bbox?.[2];
  return gap >= 6 && marker.text.trim() === prefix.trim() ? prefix.length : dash;
}

function markSchemeLine(line, { listItem = false, standalone = false } = {}) {
  const text = String(line.text ?? "");
  const firstVisible = listItem ? markSchemeListOffset(line, text) : 0;
  const literal = (listItem || standalone) &&
    /^(?:(?:[+−–-]|\([01]\))\s*)?(?:0[xX][\da-fA-F]+|[\dA-F]+(?:\s+[\dA-F]+)*)$/.test(text.slice(firstVisible).trim());
  const plain = (from, to) => escapeHtml(text.slice(Math.max(firstVisible, from), to));
  const excluded = new Set((line.displayExclusions || []).map(item => item.spanIndex));
  let html = "";
  let cursor = 0;
  for (const [sourcePosition, span] of (line.sourceSpans || []).entries()) {
    const spanText = String(span.text ?? "").trimEnd();
    if (!spanText) continue;
    const start = text.indexOf(spanText, cursor);
    if (start < 0) continue;
    html += plain(cursor, start);
    cursor = start + spanText.length;
    if (cursor <= firstVisible || excluded.has(sourcePosition)) continue;
    const ranges = span.underlineRanges || [];
    let marked = "";
    let pos = Math.max(0, firstVisible - start);
    for (const range of ranges) {
      const from = Math.max(pos, range.charStart - span.charStart);
      const to = Math.min(spanText.length, range.charEnd - span.charStart);
      if (!(to > from)) continue;
      marked += escapeHtml(spanText.slice(pos, from)) + `<u>${escapeHtml(spanText.slice(from, to))}</u>`;
      pos = to;
    }
    marked += escapeHtml(spanText.slice(pos));
    if (/\p{L}|\p{N}/u.test(spanText)) {
      if (!literal && (span.flags & 8 || /courier|consolas|mono/i.test(span.font || ""))) marked = `<code>${marked}</code>`;
      if (span.flags & 16) marked = `<strong>${marked}</strong>`;
    }
    if (span.flags & 2) marked = `<em>${marked}</em>`;
    if (span.underline) marked = `<u>${marked}</u>`;
    html += marked;
  }
  html += plain(cursor);
  return literal ? `<code class="practice-scheme-value">${html}</code>` : html;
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
  const parts = [];
  for (let i = 0; i < lines.length;) {
    const line = lines[i++];
    const text = line.text.trim();
    if (/^(?:\d+\s*marks?\s*){2,}$/i.test(text) && !line.displayExclusions?.length) {
      parts.push(`<p class="practice-scheme-allocation">Mark split · ${text.match(/\d+/g).join(" + ")}</p>`);
      continue;
    }
    // Some MS examples use proportional text for a whole SQL statement.
    // Keep its printed line breaks and leave the surrounding rubric outside.
    if (/^(?:SELECT|UPDATE|INSERT INTO|DELETE FROM|CREATE TABLE)\s/.test(text)) {
      let end = i;
      const clause = /^\s*(?:FROM|JOIN|INNER JOIN|ON|WHERE|SET|VALUES|AND|OR|GROUP BY|ORDER BY|HAVING)\b/;
      while (end < lines.length && !/;\s*$/.test(lines[end - 1].text) &&
        (/[,(]\s*$/.test(lines[end - 1].text) || clause.test(lines[end].text))) {
        end++;
      }
      const sql = lines.slice(i - 1, end);
      if (sql.some(row => /[=;(*,]|\bFROM\s+\w+\s*$/.test(row.text))) {
        parts.push(`<pre class="practice-code practice-scheme-sql" tabindex="0" role="region" aria-label="SQL"><code>${sql.map(markSchemeLine).join("\n")}</code></pre>`);
        i = end;
        continue;
      }
    }
    const group = [line];
    while (i < lines.length && markSchemeSoftWrap(group.at(-1), lines[i], paragraph, answer)) group.push(lines[i++]);
    parts.push(`<p>${group.map(line => markSchemeLine(line, { standalone: group.length === 1 }).trim()).join(" ")}</p>`);
  }
  return parts.join("");
}

function markSchemeBlocksMarkup(part, crops = []) {
  const blocks = [];
  for (const [index, source] of (part.blocks || []).entries()) {
    const crop = crops.find(value => value.blockIndex === index);
    if (crop) {
      const before = source.lines.slice(0, crop.firstLine), after = source.lines.slice(crop.lastLine + 1);
      if (before.length) blocks.push({ ...source, lines: before });
      blocks.push({ type: "SOURCE_FORMULA_FIGURE", bbox: crop.bbox, alt: crop.alt });
      if (after.length) blocks.push({ ...source, lines: after });
      continue;
    }
    const block = source;
    const previous = blocks.at(-1);
    const above = previous?.bbox;
    const below = block.bbox;
    // The source may split one image into contiguous strips. Keep the printed
    // table or diagram continuous when its matching edges are exact.
    if (previous?.type === "FIGURE" && block.type === "FIGURE" &&
        !previous.visualAssetUrl && !block.visualAssetUrl && above?.length === 4 && below?.length === 4 &&
        above[0] === below[0] && above[2] === below[2] && above[3] === below[1]) {
      blocks[blocks.length - 1] = { ...previous, bbox: [above[0], above[1], above[2], below[3]] };
    } else {
      blocks.push(block);
    }
  }
  const figures = blocks.filter(block => block.type === "FIGURE");
  const insideFigure = line => line.sourceSpans?.length && figures.filter(figure =>
    sourceBoxContains(figure.bbox, line.bbox) && line.sourceSpans.every(span => sourceBoxContains(figure.bbox, span.bbox))).length === 1;
  const nativeLines = lines => lines.map(line => {
    // In the 2019 MS tables the embedded Wingdings glyph 57 is a tick.
    // A literal digit in a trace table must remain a digit.
    const [span] = line.sourceSpans || [];
    if (line.text === "9" && span?.text === "9" && span.font === "Wingdings" &&
        line.sourceSpans.length === 1 && !line.displayExclusions?.length) return "✓";
    return markSchemeLine(line);
  }).join("<br>");
  const markup = blocks.map(block => {
    switch (block.type) {
      case "TABLE":
        return nativeTableMarkup(block.rows, cell => cell.role === "ROW_LABEL" && cell.logicalText
          ? escapeHtml(cell.logicalText) : cell.lines?.length ? nativeLines(cell.lines) : escapeHtml(cell.text ?? ""),
          { scrollLabel: "Official mark scheme table" });
      case "PROGRAM":
      case "PSEUDOCODE":
        return practiceCodeMarkup(block.lines);
      case "LIST": {
        const items = [];
        for (const line of block.lines || []) {
          if (line.startsItem && /^[•·●▪◦]$/.test(line.text.trim())) continue;
          if (!line.startsItem && items.length) items[items.length - 1] += `<br>${markSchemeLine(line)}`;
          else items.push(markSchemeLine(line, { listItem: true }));
        }
        return items.length ? `<ul>${items.map(item => `<li>${item}</li>`).join("")}</ul>` : "";
      }
      case "PARAGRAPH": {
        return markSchemeParagraph((block.lines || []).filter(line => !insideFigure(line)), block.bbox, part.answerBbox);
      }
      case "FIGURE": {
        return schemeFigureMarkup(part.page, block.bbox, block.visualAssetUrl);
      }
      case "SOURCE_FORMULA_FIGURE":
        return schemeFigureMarkup(part.page, block.bbox, null, block.alt);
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

function schemeFigureMarkup(page, bbox, visualAssetUrl, alt) {
  if (/^\/api\/question-figure\?[^#]+$/.test(visualAssetUrl || "")) {
    return `<figure><img src="${escapeHtml(visualAssetUrl)}" alt="Official scoring figure" loading="lazy"></figure>`;
  }
  if (!Number.isInteger(page) || page < 1 || !Array.isArray(bbox) || bbox.length !== 4 ||
      !bbox.every(Number.isFinite) || bbox[2] <= bbox[0] || bbox[3] <= bbox[1]) return "";
  return `<figure data-scheme-figure data-page="${page}" data-bbox="${escapeHtml(JSON.stringify(bbox))}">
    <figcaption${alt ? ' class="screen-reader-only"' : ""}>${escapeHtml(alt || "Official scoring figure")}</figcaption><p role="status">Loading scoring figure…</p>
  </figure>`;
}

function officialVisualAnswerRegion(part, question, entry, record) {
  const source = question.sourceReferences?.markScheme;
  const box = record.answerBbox;
  if (!source?.fileHash || !source.pages?.includes(record.page) || !entry.sourcePages?.includes(record.page) ||
      !sourceBoxContains(record.bbox, box)) return "";
  const bound = part.visualEvidence?.filter(evidence => evidence.scopeId === part.scopeId &&
    evidence.entryId === entry.id && evidence.page === record.page &&
    evidence.fileHash === source.fileHash && evidence.url === source.url &&
    sourceBoxContains(box, evidence.answerBbox) && sourceBoxContains(evidence.answerBbox, box));
  return bound?.length && bound.every(evidence => sourceBoxContains(box, evidence.bbox))
    ? schemeFigureMarkup(record.page, box) : "";
}

function markSchemeLayoutMarkup(part, steps) {
  return steps.map(step => {
    if (step.type === "figure") return schemeFigureMarkup(part.page, step.bbox, null, step.alt);
    if (step.type === "columns") return `<div class="practice-scheme-columns">${step.columns.map(column =>
      `<div>${markSchemeLayoutMarkup(part, column)}</div>`).join("")}</div>`;
    const block = part.blocks[step.blockIndex];
    const selected = step.type === "lines"
      ? { ...block, lines: block.lines.slice(step.firstLine, step.lastLine + 1) } : block;
    return markSchemeBlocksMarkup({ ...part, blocks: [selected] });
  }).join("");
}

function practiceSchemeLabel({ part, status }) {
  const entry = part.markSchemeEntries?.[0];
  const reference = entry?.printedReference || part.label;
  const marks = entry?.marks ?? part.marks;
  const score = status === withdrawnStatus ? "Not assessed"
    : Number.isInteger(marks) ? `${marks} mark${marks === 1 ? "" : "s"}` : "";
  return [reference, score].filter(Boolean).join(" · ");
}

function officialSchemeMarkup(part, question) {
  const status = practicePolicyStatus(question, part);
  if (status === withdrawnStatus) {
    return `<p>${escapeHtml(question.officialNotice || "The official mark scheme removed this question.")}</p>`;
  }
  const entries = part?.markSchemeEntries || [];
  const markup = entries.map(entry => {
    const blocks = (entry.parts || []).map((record, partIndex) => {
      if (record.guidance) return "";
      const crops = (question.renderingContract?.batch1MarkScheme || []).filter(crop =>
        crop.scopeId === part.scopeId && crop.entryId === entry.id && crop.partIndex === partIndex && crop.page === record.page);
      const wholeAnswer = status === visualSchemeStatus && officialVisualAnswerRegion(part, question, entry, record);
      if (wholeAnswer) return `<div class="practice-scheme-part">${wholeAnswer}</div>`;
      const layout = question.renderingContract?.batch2MarkScheme?.find(item =>
        item.scopeId === part.scopeId && item.entryId === entry.id && item.partIndex === partIndex && item.page === record.page);
      const printed = layout ? markSchemeLayoutMarkup(record, layout.layout) : markSchemeBlocksMarkup(record, crops);
      const region = part.visualEvidence?.find(evidence => evidence.entryId === entry.id && evidence.page === record.page);
      const hasCrop = record.blocks?.some(block => block.type === "FIGURE" && (block.bbox || block.visualAssetUrl));
      return `<div class="practice-scheme-part">${printed}${region && !hasCrop ? schemeFigureMarkup(region.page, region.bbox) : ""}</div>`;
    }).join("");
    return blocks || `<div class="practice-scheme-part"><p>${escapeHtml((entry.answerText || []).join("\n"))}</p></div>`;
  }).join("");
  return markup || (status === visualSchemeStatus ? "<p>The official scoring figure is unavailable for this part.</p>" : "");
}

function setPracticeAnswerVisible(visible, { focus = true, view = activePracticeView() } = {}) {
  if (!view) return;
  const scheme = practiceControl(view, "practiceOfficialScheme");
  const button = practiceControl(view, "practiceShowAnswerButton");
  if (!scheme || !button) return;
  scheme.hidden = !visible;
  renderSchemeSteps(view);
  const visualPractice = view.status === visualSchemeStatus;
  button.textContent = visible ? "Hide answer" : visualPractice ? "Finish practice · Compare with official answer" : "Show answer";
  button.setAttribute("aria-expanded", String(visible));
  if (visible) {
    if (view.status === "BOUND") revision?.help(view.part.scopeId, "seen");
    if (focus) {
      scheme.focus({ preventScroll: true });
      scheme.scrollIntoView({ block: "nearest" });
    }
    loadPracticeSchemeFigures(scheme).catch(() => {}).finally(() => {
      if (visualPractice && practiceScopeViews.get(view.part.scopeId) === view) refreshSelfReview(view);
    });
  } else if (focus) button.focus();
}

async function loadPracticeSchemeFigures(scheme) {
  const figures = [...scheme.querySelectorAll("[data-scheme-figure]:not([data-loading])")];
  if (!figures.length) return;
  figures.forEach(figure => { figure.dataset.loading = "true"; });
  const source = state.activePracticeQuestion?.sourceReferences?.markScheme;
  const fail = (figure) => {
    delete figure.dataset.loading;
    const status = figure.querySelector("[role=status]");
    if (status) status.textContent = "This scoring figure could not be displayed.";
  };

  let loading;
  try {
    const url = safeOfficialPdfUrl(source).split("#", 1)[0];
    if (!url || !/^[a-f0-9]{64}$/i.test(source?.fileHash || "")) throw new Error("Unverified scoring PDF.");
    const [pdf, response] = await Promise.all([
      import("/assets/pdfjs-5.4.296/pdf.min.js"), fetch(url),
    ]);
    if (!response.ok) throw new Error("Scoring PDF unavailable.");
    const bytes = await response.arrayBuffer();
    const hash = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)),
      byte => byte.toString(16).padStart(2, "0")).join("");
    if (hash !== source.fileHash.toLowerCase()) throw new Error("Scoring PDF changed.");
    if (!figures.some(figure => figure.isConnected)) return;
    pdf.GlobalWorkerOptions.workerSrc = "/assets/pdfjs-5.4.296/pdf.worker.min.js";
    loading = pdf.getDocument({ data: bytes, isEvalSupported: false, useWasm: false });
    const documentPdf = await loading.promise;
    for (const figure of figures) {
      if (!figure.isConnected) continue;
      try {
        const pageNumber = Number(figure.dataset.page);
        if (!source.pages?.includes(pageNumber)) throw new Error("Scoring page is outside the source scope.");
        const page = await documentPdf.getPage(pageNumber);
        const [left, top, right, bottom] = JSON.parse(figure.dataset.bbox);
        // Frozen mark-scheme rectangles use the PDF's visible page coordinates.
        const unscaled = page.getViewport({ scale: 1 });
        if (left < 0 || top < 0 || right > unscaled.width + 1 || bottom > unscaled.height + 1) {
          throw new Error("Scoring region is outside the page.");
        }
        const scale = 2;
        const canvas = document.createElement("canvas");
        canvas.width = Math.ceil((right - left) * scale);
        canvas.height = Math.ceil((bottom - top) * scale);
        await page.render({
          canvas,
          viewport: page.getViewport({ scale }),
          transform: [1, 0, 0, 1, -left * scale, -top * scale],
        }).promise;
        const image = document.createElement("img");
        image.alt = "Official scoring figure";
        image.src = canvas.toDataURL("image/png");
        figure.querySelector("[role=status]")?.replaceWith(image);
      } catch {
        fail(figure);
      }
    }
  } catch {
    figures.forEach(fail);
  } finally {
    if (loading) await loading.destroy();
  }
}

function practiceSources(view, citations = []) {
  const question = state.activePracticeQuestion;
  const { part } = view;
  const link = (label, reference, pages = []) => {
    const numbers = [...new Set(pages.filter(p => Number.isInteger(p) && p > 0))].sort((a, b) => a - b);
    if (!numbers.length) return "";
    const url = safeOfficialPdfUrl(reference, numbers[0]);
    if (!url) return "";
    const page = numbers.length > 1 ? "pp. " + numbers.join(", ") : "p. " + numbers[0];
    return `<a href="${escapeHtml(url)}" target="_blank" rel="noopener">${label} ${page}</a>`;
  };
  const refs = question?.sourceReferences;
  const ms = citations.filter(item => String(item?.id).startsWith("MS:"));
  const pages = ms.flatMap(item => item.pages || []);
  const links = [
    link("Question paper", refs?.questionPaper, part.reportSource?.questionPages || part.pages),
    link("Mark scheme", refs?.markScheme || ms[0], pages.length ? pages : part.reportSource?.markSchemePages)
  ].filter(Boolean);
  return links.length ? `<div class="practice-source-line">Source: ${links.join(" · ")}</div>` : "";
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
  const progress = withdrawn ? {} : questionProgress(match.id);
  const completed = progress.completed;
  const title = questionCardTitle(match);
  const summary = questionCardSummary(match);
  const source = match.source || match.id;
  const scopeId = match.viewerQuestionId || match.selectedScopeId || match.matchedScopeId || match.id;
  const action = withdrawn ? "View official notice" : completed ? "Review" : "Open question";
  return `
    <article class="question-result-card ${completed ? "is-completed" : ""}" data-question-card="${escapeHtml(match.id)}">
      <div class="question-card-head">
        <div class="question-card-title">
          <button class="question-card-open" type="button" data-question-practice-id="${escapeHtml(scopeId)}" aria-label="${escapeHtml(`${withdrawn ? "View official notice" : "View question"} · ${title} · ${source}`)}">
            <span class="question-title-line">
              <strong>${escapeHtml(title)}</strong>
              ${progressBadge(progress)}
              ${withdrawn ? '<span class="question-withdrawn-badge">Withdrawn · not assessed</span>' : ""}
            </span>
            <span class="question-card-prompt">${withdrawn ? escapeHtml(match.officialNotice || "Withdrawn by the official mark scheme.") : highlightSearchTerm(summary, $("questionFinderInput")?.value || "")}</span>
          </button>
          <div class="question-meta-row">
            <span>${escapeHtml(source)}</span>
            ${match.paperNumber ? `<span>Paper ${escapeHtml(match.paperNumber)}</span>` : ""}
            ${questionResultSections(match.sectionKeys).map(title => `<span>${escapeHtml(title)}</span>`).join("")}
            ${!withdrawn && Number.isFinite(match.matchedMarks) ? `<span>${match.matchedMarks} mark${match.matchedMarks === 1 ? "" : "s"}</span>` : ""}
          </div>
        </div>
        <button class="question-practice-button" type="button" data-question-practice-id="${escapeHtml(scopeId)}">${action}</button>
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
    $("practiceQuestionText").textContent = "";
    $("practiceQuestionText").hidden = true;
    $("practiceFallbackControls").innerHTML = "";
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
      const from = trigger?.dataset?.revisionFrom;
      if (revision && from && question.assessmentStatus !== withdrawnStatus && question.selectedScopeId === questionId) {
        revision.start(questionId, from);
        if (from === "retry" && !revision.hasDraft(questionId)) {
          const key = practiceDraftKey(questionId, question);
          practiceDrafts.delete(key.key);
          try { sessionStorage.removeItem(key.key); } catch {}
        }
      }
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
      ? "This question is outside your unlocked searches. Search for it to open it."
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
  setPracticeStatus("");
  practiceAuthQuestionId = questionId;
  practiceReturnTop = trigger?.getBoundingClientRect().top ?? 0;
  $("practiceTitle").textContent = "Log in to practise";
  $("practiceAuthMessage").textContent = expired
    ? "Your session ended. Log in to pick up this question."
    : trigger?.closest?.("[data-section-question-index]")
      ? "Log in or create an account to open this question. We’ll bring you back to this section."
      : "Log in or create an account to open this question. We’ll bring you back to your search.";
  showPracticeAuthGate(true);
  $("practiceTitle").focus({ preventScroll: true });
}

function openPracticeModal(question) {
  showPracticeAuthGate(false);
  practiceRequest++;
  state.activePracticeQuestion = question;
  state.activePracticeParts = practicePartsForQuestion(question);
  state.activePracticePartIndex = Math.max(0, state.activePracticeParts.findIndex(part => part.scopeId === question.selectedScopeId));
  $("practiceSource").textContent = question.source || question.id;
  $("practiceTitle").textContent = "Question viewer";
  $("practiceMeta").innerHTML = `
    <span>${escapeHtml(question.syllabusId === advancedSyllabusId ? "AS & A Level 9618" : "IGCSE 0478")}</span>
    ${question.paperNumber ? `<span>Paper ${escapeHtml(question.paperNumber)}</span>` : ""}
  `;
  renderPracticePartTabs();
  renderActivePracticePart();
  resetPracticeScroll();
}

function closePracticeModal() {
  if (!hideModalLayer("practiceModal", "practice-modal-open")) return;
  discardPracticeVisualViews();
  showPracticeAuthGate(false);
  practiceRequest++;
  practiceOpenRequest++;
  state.activePracticeQuestion = null;
  practiceScopeViews.clear();
  state.activePracticeParts = [];
  state.activePracticePartIndex = 0;
  refreshRevision();
}

function resetPracticeAccountView() {
  if (modalLayers.at(-1)?.id === "accessPlansModal") closeAccessPlans();
  if (modalLayers.some(layer => layer.id === "practiceModal")) {
    if (modalLayers.at(-1).id === "issueModal") closeIssue();
    if (modalLayers.at(-1).id === "questionImageModal") closeQuestionImageModal();
    if (modalLayers.at(-1).id === "paperModal") closePaperModal();
    closePracticeModal();
  }
  practiceRequest++;
  practiceOpenRequest++;
  state.activePracticeQuestion = null;
  practiceScopeViews.clear();
  state.activePracticeParts = [];
  state.activePracticePartIndex = 0;
  const answer = $("practiceAnswer");
  if (answer) answer.value = "";
  for (const id of ["practiceCanonicalContent", "practiceFallbackControls", "practiceSchemeContent", "practiceFeedback",
    "practiceQuestionText", "practicePartList"]) {
    const element = $(id);
    if (element) element.replaceChildren?.();
  }
}

function practicePartsForQuestion(question) {
  const scopes = (question.assessmentScopes || []).filter(scope => scope.questionId && scope.kind);
  const leaves = scopes.filter(scope => scope.kind === "LEAF");
  return (leaves.length ? leaves : scopes).map(scope => ({
    scopeId: scope.questionId,
    reportSource: scope.reportSource,
    label: scope.printedReference || scope.questionId,
    prompt: scope.prompt || "",
    marks: scope.marks,
    pages: scope.physicalPages || [],
    gradingStatus: scope.gradingStatus,
    gradingMode: scope.gradingMode,
    objectiveCheck: scope.objectiveCheck === true,
    freeHint: scope.freeHint === true,
    freeSteps: scope.freeSteps === true,
    additionWorksheet: scope.additionWorksheet,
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

function sharedPracticeKmapElement(map, selector, key) {
  return [...($("practiceCanonicalContent")?.querySelectorAll(selector) || [])]
    .find(element => element.dataset[key] === map.node.nodeId);
}

function updatePracticeKmapSummary(map, value) {
  const review = sharedPracticeKmapElement(map, "[data-kmap-review]", "kmapReview");
  const summary = review?.querySelector("[data-kmap-summary]");
  if (!summary) return;
  const entries = drawingEntries(value, map.node);
  const loops = entries.filter(entry => entry.kind === "loop");
  const sizes = loops.map(({ rows, columns }) => rows + "×" + columns).join(", ");
  const strokes = entries.some(entry => entry.kind === "stroke");
  summary.textContent = loops.length
    ? loops.length + (loops.length === 1 ? " loop · " : " loops · ") + sizes
    : strokes ? "Freehand drawing saved" : "No loops yet";
}

function showSharedPracticeKmap(map, mode, { center = true, focus = true, smooth = true } = {}) {
  const widget = sharedPracticeKmapElement(map, "[data-kmap-main]", "kmapMain");
  const target = mode === "loop" ? map.loop : map.fill;
  if (!widget || !target?.editable) return false;
  const index = state.activePracticeParts.findIndex(part => part.scopeId === target.part.scopeId);
  if (index < 0) return false;
  selectPracticePart(index);
  widget.dataset.kmapMode = mode;
  const fill = mode === "fill";
  widget.querySelectorAll("[data-kmap-step]").forEach(button => {
    button.setAttribute("aria-pressed", String(button.dataset.kmapStep === mode));
  });
  widget.querySelectorAll("[data-kmap-loop-only]").forEach(element => { element.hidden = fill; });
  widget.querySelectorAll(".practice-kmap-input").forEach(input => {
    input.readOnly = !fill;
    input.tabIndex = fill ? 0 : -1;
  });
  const canvas = widget.querySelector("canvas");
  canvas.tabIndex = fill ? -1 : 0;
  if (fill) canvas.setAttribute("aria-hidden", "true");
  else canvas.removeAttribute("aria-hidden");
  if (focus) {
    const entry = fill ? widget.querySelector('[data-kmap-step="fill"]') : canvas;
    entry?.focus({ preventScroll: true });
  }
  if (center) {
    const behavior = smooth && !window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches ? "smooth" : "instant";
    widget.querySelector(".practice-kmap-drawing")?.scrollIntoView({ block: "center", inline: "nearest", behavior });
  }
  return true;
}

function handlePracticePartClick(event) {
  const button = event.target.closest("[data-practice-part]");
  if (!button) return;
  const index = Number(button.dataset.practicePart);
  if (!Number.isInteger(index) || !state.activePracticeParts[index]) return;
  const scopeId = state.activePracticeParts[index].scopeId;
  const view = practiceScopeViews.get(scopeId);
  if (view?.kmap && showSharedPracticeKmap(view.kmap, view === view.kmap.loop ? "loop" : "fill")) return;
  selectPracticePart(index);
  const heading = [...$("practiceCanonicalContent").querySelectorAll("[data-practice-flow-part]")]
    .find(item => item.dataset.practiceFlowPart === scopeId);
  const anchor = heading || practiceControl(practiceScopeViews.get(scopeId), "practiceForm");
  anchor?.scrollIntoView({ block: "start", inline: "nearest" });
}

function selectPracticePart(index) {
  state.activePracticePartIndex = index;
  $("practicePartList")?.querySelectorAll("[data-practice-part]").forEach(button => {
    const selected = Number(button.dataset.practicePart) === index;
    button.classList.toggle("is-active", selected);
    button.setAttribute("aria-pressed", String(selected));
    if (selected) {
      const bounds = $("practicePartList").getBoundingClientRect();
      const { left, right } = button.getBoundingClientRect();
      if (left < bounds.left) $("practicePartList").scrollLeft -= bounds.left - left;
      else if (right > bounds.right) $("practicePartList").scrollLeft += right - bounds.right;
    }
  });
  $("practiceCanonicalContent")?.querySelectorAll("[data-practice-flow-part]").forEach(heading => {
    const selected = heading.dataset.practiceFlowPart === activePracticePart()?.scopeId;
    heading.classList.toggle("is-current-part", selected);
    if (selected) heading.setAttribute("aria-current", "true");
    else heading.removeAttribute("aria-current");
  });
}

function highlightPracticeScope(event) {
  const scope = event.target.closest?.("[data-practice-scope]")?.dataset.practiceScope;
  if (!scope || activePracticePart()?.scopeId === scope) return;
  const index = state.activePracticeParts.findIndex(part => part.scopeId === scope);
  if (index >= 0) selectPracticePart(index);
}

function handlePracticeWorkspaceClick(event) {
  const control = event.target.closest("button");
  const widget = control?.closest("[data-kmap-main]");
  const map = practiceScopeViews.get(widget?.dataset.kmapLoopScope)?.kmap;
  if (map && control.dataset.kmapStep) {
    showSharedPracticeKmap(map, control.dataset.kmapStep);
    return;
  }
  if (map && control.dataset.kmapJump === "review") {
    const review = sharedPracticeKmapElement(map, "[data-kmap-review]", "kmapReview");
    review?.querySelector("[data-kmap-jump]")?.focus({ preventScroll: true });
    const behavior = window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches ? "instant" : "smooth";
    review?.scrollIntoView({ block: "start", inline: "nearest", behavior });
    return;
  }
  highlightPracticeScope(event);
  const view = practiceScopeViews.get(control?.closest("[data-practice-scope]")?.dataset.practiceScope);
  if (!view) return;
  if (control.dataset.reportIssue) return openIssue(view.part.reportSource, control);
  if (control.dataset.kmapJump === "loop" && view.kmap) {
    showSharedPracticeKmap(view.kmap, "loop");
    return;
  }
  if (control.hasAttribute("data-practice-show-answer")) {
    setPracticeAnswerVisible(practiceControl(view, "practiceOfficialScheme").hidden, { view });
  }
  if (control.hasAttribute("data-self-review")) recordSelfReview(view, control.dataset.selfReview);
  if (control.hasAttribute("data-drawing-import")) importPracticeDrawingLabels(view);
  if (control.hasAttribute("data-practice-revise")) focusPracticeRevision(view);
  if (control.hasAttribute("data-practice-hint")) requestPracticeHint(view);
  if (control.hasAttribute("data-practice-steps")) requestPracticeHint(view, true);
  if (control.hasAttribute("data-practice-coach-retry")) requestPracticeReview(view.part.scopeId, true);
}

function renderPracticeQuestionContent() {
  const content = $("practiceCanonicalContent");
  discardPracticeVisualViews();
  const question = state.activePracticeQuestion;
  content.innerHTML = canonicalQuestionMarkup(question, { scope: activePracticePart() });
  const fallback = $("practiceFallbackControls");
  const main = practiceScopeViews.size === 1 ? practiceScopeViews.values().next().value : null;
  fallback.innerHTML = main ? practiceControlsMarkup(main) : "";
  practiceVisualDisposers = mountPracticeVisuals(content);
  for (const view of practiceScopeViews.values()) {
    if (view.kmap?.loop !== view) continue;
    const draft = loadPracticeDraft(practiceDraftKey(view.part.scopeId));
    updatePracticeKmapSummary(view.kmap, draft.visuals[view.kmap.node.loopAreaId]);
  }
}

function resetPracticeScroll() {
  const layout = $("practiceWorkArea");
  if (!layout) return;
  layout.scrollTop = 0;
  const view = activePracticeView();
  if (view?.kmap && view.kmap.loop === view && showSharedPracticeKmap(view.kmap, "loop", { focus: false, smooth: false })) return;
  const active = layout.querySelector("[data-practice-flow-part][aria-current=true]");
  if (!active) return;

  const viewportTop = layout.getBoundingClientRect().top;
  const activeBounds = active.getBoundingClientRect();
  const group = layout.querySelector("[data-practice-current-group]");
  const groupTop = group?.getBoundingClientRect().top;
  const inset = 16;
  if (!group && state.activePracticePartIndex === 0 && activeBounds.bottom - viewportTop <= layout.clientHeight - inset) {
    return;
  }
  // On entry, prioritize a source-bound premise over scrolling it out of view
  // to reach a later sibling. Empty group headings travel with the part if they fit.
  const hasPreface = group?.hasAttribute?.("data-practice-group-preface");
  const top = group && (hasPreface || activeBounds.bottom - groupTop <= layout.clientHeight - 2 * inset)
    ? groupTop : activeBounds.top;
  layout.scrollTop = Math.max(0, top - viewportTop - inset);
}

function activePracticePart() {
  return state.activePracticeParts[state.activePracticePartIndex] || null;
}

function practicePolicyStatus(question, part) {
  if (question?.assessmentStatus === withdrawnStatus || part?.assessmentStatus === withdrawnStatus) return withdrawnStatus;
  return part?.gradingStatus || "";
}

function practicePolicyMarkup(status) {
  return status === withdrawnStatus
    ? "<strong>Withdrawn · not assessed</strong><p>Select Show answer to read the official withdrawal notice.</p>" : "";
}

let currentIssue;

function openIssue(source, trigger) {
  currentIssue = { source };
  $("issueForm").hidden = false;
  $("issueForm").reset();
  $("issueCategory").value = trigger.dataset.reportIssue;
  $("issueCourse").textContent = source.course;
  $("issueQuestion").textContent = source.questionId;
  $("issueScope").textContent = source.scopeId;
  $("issuePages").textContent = source.questionPages.join(", ") || "Unavailable";
  $("issueSchemePages").textContent = source.markSchemePages.join(", ") || "Unavailable";
  $("issueVersion").textContent = source.contentVersion;
  setIssuePreview(false);
  showModalLayer("issueModal", "issue-open", $("issueTitle"), trigger);
}

function closeIssue() {
  if (!hideModalLayer("issueModal", "issue-open")) return;
  currentIssue = null;
  $("issueForm").reset();
  $("issuePreviewText").textContent = "";
  $("issueStatus").textContent = "";
}

function setIssuePreview(review) {
  $("issueFields").hidden = review;
  $("issuePreview").hidden = $("issueEdit").hidden = !review;
  $("issueEdit").disabled = $("issueSubmit").disabled = false;
  $("issueSubmit").textContent = review ? "Send report" : "Review report";
  $("issueTitle").textContent = review ? "Review your report" : "Report an issue";
  $("issueStatus").textContent = "";
  if (!$("issueModal").hidden) (review ? $("issueTitle") : $("issueDescription")).focus();
}

async function submitIssue(event) {
  event.preventDefault();
  const issue = currentIssue;
  if (!issue || $("issueSubmit").disabled) return;
  if ($("issuePreview").hidden) {
    const select = $("issueCategory");
    issue.category = select.value;
    issue.description = $("issueDescription").value.trim();
    if (!issue.description) {
      $("issueStatus").textContent = "Describe the problem before continuing.";
      $("issueDescription").focus();
      return;
    }
    $("issuePreviewCategory").textContent = select.selectedOptions[0].textContent;
    $("issuePreviewText").textContent = issue.description;
    setIssuePreview(true);
    return;
  }
  $("issueEdit").disabled = $("issueSubmit").disabled = true;
  $("issueStatus").textContent = "Sending report…";
  try {
    const { reference } = await questionApi("/api/question-issues", issue);
    if (issue !== currentIssue) return;
    if (!reference) throw new Error("Missing report reference.");
    $("issueForm").hidden = true;
    $("issueTitle").textContent = "Report received";
    $("issueStatus").textContent = "Saved for manual review. Keep your reference number " + reference;
    $("issueStatus").focus();
  } catch (error) {
    if (issue !== currentIssue) return;
    $("issueEdit").disabled = $("issueSubmit").disabled = false;
    $("issueStatus").textContent = error.status === 409 ? "The source changed. Reopen the question before reporting."
      : error.status === 429 ? "Too many reports. Try again in a minute."
      : "Couldn’t confirm your report. Your description is still here.";
  }
}

function practiceControlsMarkup(view) {
  const id = name => escapeHtml(practiceControlId(view, name));
  const scope = escapeHtml(view.part.scopeId);
  const grade = view.status === "BOUND";
  const answerId = id("practiceAnswer");
  return `<form class="practice-answer-pane" id="${id("practiceForm")}" data-practice-form data-practice-scope="${scope}" aria-label="Answer ${escapeHtml(view.part.label)}">
    <div id="${id("practiceAssessmentNotice")}" class="practice-notice" role="status" hidden></div>
    <fieldset class="practice-answer-fields" id="${id("practiceAnswerFields")}"${view.editable ? "" : " hidden disabled"}>
      <legend class="screen-reader-only">Your answer ${escapeHtml(view.part.label)}</legend>
      <div class="practice-answer-text" id="${id("practiceAnswerText")}">
        <label for="${answerId}" id="${id("practiceAnswerLabel")}">Your answer</label>
        <textarea id="${answerId}" rows="1" data-practice-answer data-practice-scope="${scope}"></textarea>
        <button type="button" class="practice-preview-link" id="${id("practiceDrawingImport")}" data-drawing-import hidden>Use drawing labels</button>
      </div>
    </fieldset>
    <div class="practice-actions">
      <button class="practice-submit" id="${id("practiceSubmitButton")}" type="submit" data-practice-check${grade ? "" : " hidden disabled"}>${instantPracticeCheck(view) ? "Instant check (Free)" : "AI Coach Review"}</button>
      <button class="practice-preview-link" id="${id("practiceHintButton")}" type="button" data-practice-hint aria-controls="${id("practiceHintPanel")}" aria-expanded="false"${grade ? "" : " hidden disabled"}>Need a hint?</button>
      <button class="practice-preview-link" id="${id("practiceShowAnswerButton")}" type="button" data-practice-show-answer aria-controls="${id("practiceOfficialScheme")}" aria-expanded="false" hidden>Show answer</button>
      ${view.part.reportSource ? '<button type="button" class="issue-link" data-report-issue="layout">Report an issue</button>' : ""}
    </div>
    <div class="practice-coach-limit" id="${id("practiceCoachLimit")}" hidden>
      <p>Today's AI Coach allowance is used. You can still practise, check supported objective questions and view official answers.</p>
      ${accessPlansButton("Plans & Access")}
    </div>
    <p class="practice-status" id="${id("practiceStatus")}" aria-live="polite"></p>
    <button class="practice-preview-link practice-coach-retry" type="button" id="${id("practiceCoachRetry")}" data-practice-coach-retry hidden>Ask AI Coach to review</button>
    <section class="practice-feedback-note practice-hint-panel" id="${id("practiceHintPanel")}" data-practice-hint-panel aria-label="Hint" hidden></section>
    <div class="practice-feedback" id="${id("practiceFeedback")}" data-practice-feedback role="status" aria-live="polite" hidden></div>
    ${view.editable ? revision?.previous(view.part.scopeId) || "" : ""}
    <section class="practice-official-scheme" id="${id("practiceOfficialScheme")}" data-practice-scheme aria-labelledby="${id("practiceSchemeTitle")}" tabindex="-1" hidden>
      <div class="practice-scheme-heading">
        <h3 id="${id("practiceSchemeTitle")}">Official mark scheme</h3>
        <span class="practice-scheme-meta">${escapeHtml(practiceSchemeLabel(view))}</span>
      </div>
      <div id="${id("practiceSchemeContent")}"></div>
      ${grade && view.part.freeSteps ? `<div id="${id("practiceSchemeSteps")}"></div>` : ""}
      <fieldset class="practice-self-review" id="${id("practiceSelfReview")}" hidden>
        <legend>Self-review · No automatic score</legend>
        <p role="status"></p>
        <div>${Object.entries(selfReviewOptions).map(([key, label]) =>
          `<button type="button" data-self-review="${key}" aria-pressed="false">${label}</button>`).join("")}</div>
      </fieldset>
    </section>
  </form>`;
}

function renderActivePracticePart() {
  const question = state.activePracticeQuestion;
  if (!question) return;
  renderPracticeQuestionContent();
  const withdrawn = question.assessmentStatus === withdrawnStatus;
  $("practicePreviewButton").hidden = withdrawn || !paperPdfUrlForQuestion(question);
  const prompt = $("practiceQuestionText");
  prompt.textContent = withdrawn || question.renderingContract?.renderedFlow?.question?.length ||
    question.assessmentScopes?.some(scope => scope.renderedFlow?.question?.length)
    ? "" : activePracticePart()?.prompt || question.question || "";
  prompt.hidden = !prompt.textContent;
  setPracticeStatus(practiceScopeViews.size ? "" : "The assessment scope is unavailable.");
  for (const view of practiceScopeViews.values()) {
    initializePracticeControls(view, question);
    syncPracticeDraftInputs(view);
  }
}

function initializePracticeControls(view, question) {
  const control = id => practiceControl(view, id);
  const fields = control("practiceAnswerFields");
  fields.hidden = !view.editable;
  fields.disabled = fields.hidden;
  const feedback = control("practiceFeedback");
  view.checked = null;
  feedback.hidden = true;
  feedback.innerHTML = "";
  const schemeHtml = officialSchemeMarkup(view.part, question);
  const content = control("practiceSchemeContent");
  if (view.status === visualSchemeStatus) {
    const onImage = () => {
      if (practiceScopeViews.get(view.part.scopeId) === view) refreshSelfReview(view);
    };
    content.addEventListener("load", onImage, true);
    content.addEventListener("error", onImage, true);
  }
  content.innerHTML = schemeHtml;
  refreshSelfReview(view);
  control("practiceShowAnswerButton").hidden = !schemeHtml;
  setPracticeAnswerVisible(false, { focus: false, view });
  const notice = control("practiceAssessmentNotice");
  notice.innerHTML = practicePolicyMarkup(view.status);
  notice.hidden = !notice.innerHTML;
  const hintPanel = control("practiceHintPanel");
  hintPanel.hidden = true;
  hintPanel.innerHTML = "";
  control("practiceHintButton").setAttribute("aria-expanded", "false");
  updatePracticeCoachActions(view);

  const drawing = [...view.visuals.values()].some(visual => visual.item.type !== "matchingResponse");
  const allowDescription = drawing && view.status === "BOUND" && ![...view.fields.values()].some(field => field.onDrawing);
  const structured = view.fields.size || view.visuals.size;
  const draft = view.binaryWorksheet && loadPracticeDraft(practiceDraftKey(view.part.scopeId));
  const hasSavedWorking = draft && Boolean(draft.answer || view.retainedTextAreaId &&
    draft.fields[JSON.stringify(["line", view.retainedTextAreaId])]);
  view.manual = view.editable && (!structured || allowDescription || view.completeProgram || view.retainDrawingText || hasSavedWorking);
  control("practiceAnswerText").hidden = !view.manual;
  const answer = control("practiceAnswer");
  answer.disabled = !view.manual;
  answer.classList.toggle("practice-code-answer", (view.completeProgram || view.hasCode) && !drawing);
  answer.classList.toggle("practice-drawing-explanation", allowDescription);
  answer.classList.add("practice-answer-textarea");
  answer.rows = view.completeProgram ? 7 : allowDescription ? 1 : view.hasCode ? 3 : 1;
  answer.placeholder = view.completeProgram ? "Write the requested program code here." : allowDescription ?
    "Describe your drawing for text marking." : view.binaryWorksheet ? "Your saved working." :
    view.hasCode ? "Write your code for this part." : "Write your answer for this part.";
  control("practiceAnswerLabel").textContent = view.completeProgram ? "Complete program" : allowDescription ?
    "Explain your drawing" : view.binaryWorksheet ? "Saved working" : view.hasCode ? "Your code" : "Your answer";
  control("practiceDrawingImport").hidden = !allowDescription;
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

function escapeRegExp(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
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
  const fallback = id === "accessPlansModal" && !$("accountPlansButton")?.hidden ? $("accountPlansButton") : $("questionFinderInput");
  (layer.trigger?.isConnected ? layer.trigger : replacement || fallback)?.focus({ preventScroll: true });
  return true;
}

function handleModalKeys(event) {
  const layer = modalLayers.at(-1);
  if (!layer) return;
  if (event.key === "Escape") {
    event.preventDefault();
    if (layer.id === "paperModal") closePaperModal();
    else if (layer.id === "questionImageModal") closeQuestionImageModal();
    else if (layer.id === "accessPlansModal") closeAccessPlans();
    else if (layer.id === "issueModal") closeIssue();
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
  const scopeId = event.target?.dataset?.practiceScope;
  if (scopeId) await requestPracticeReview(scopeId);
}

function instantPracticeCheck(view) {
  if (view.part.additionWorksheet) {
    const working = [...view.fields.values()].find(field => field.type === "line" && /^Working$/i.test(field.label));
    if (working && practiceStoredField(working, loadPracticeDraft(practiceDraftKey(view.part.scopeId))).trim()) return false;
  }
  return view.part.gradingMode === "local_objective" || view.part.objectiveCheck;
}

function coachQuotaExhausted() {
  const quota = state.auth.aiCoachQuota;
  return Boolean(quota && !quota.unlimited && quota.remaining === 0);
}

function updatePracticeCoachActions(view) {
  const bound = view.status === "BOUND";
  const instant = instantPracticeCheck(view);
  const exhausted = coachQuotaExhausted();
  const quota = state.auth.aiCoachQuota;
  const check = practiceControl(view, "practiceSubmitButton");
  check.hidden = !bound;
  check.disabled = !bound || Boolean(view.pending) || (!instant && exhausted);
  check.textContent = instant ? "Instant check (Free)" : Number.isInteger(quota?.remaining) && !quota.unlimited
    ? `AI Coach Review (${quota.remaining} left)` : "AI Coach Review";
  const hint = practiceControl(view, "practiceHintButton");
  hint.hidden = !bound;
  const savedHint = !practiceControl(view, "practiceHintPanel").hidden ||
    Boolean(practiceControl(view, "practiceHintPanel").innerHTML);
  hint.disabled = !bound || (exhausted && !savedHint && !view.part.freeHint) || Boolean(view.hintPending);
  const retry = practiceControl(view, "practiceCoachRetry");
  if (retry) {
    retry.disabled = !bound || exhausted || Boolean(view.pending);
    retry.textContent = quota?.unlimited ? "Ask AI Coach to review" : "Ask AI Coach to review · 1 credit";
  }
  const steps = practiceControl(view, "practiceStepsButton");
  if (steps) {
    steps.disabled = !bound || Boolean(view.pending || view.stepsPending) || (exhausted && !view.stepsMarkup && !view.part.freeSteps);
    const cost = steps.querySelector("small");
    if (cost && !view.part.freeSteps) cost.hidden = Boolean(view.stepsMarkup || quota?.unlimited);
  }
  practiceControl(view, "practiceCoachLimit").hidden = !bound || !exhausted;
}

function refreshPracticeCoachActions() {
  for (const view of practiceScopeViews.values()) updatePracticeCoachActions(view);
}

// Concurrent responses can include a quota snapshot taken before another
// request's refund. Reconcile once after the last overlapping call settles.
function beginCoachCall(accountId) {
  if (!accountId) return null;
  if (coachBalanceBatch?.accountId !== accountId || !coachBalanceBatch.pending) {
    coachBalanceBatch = { accountId, pending: 0, overlap: false };
  }
  coachBalanceBatch.overlap ||= coachBalanceBatch.pending > 0;
  coachBalanceBatch.pending++;
  return coachBalanceBatch;
}

async function finishCoachCall(batch) {
  if (!batch || --batch.pending || !batch.overlap || batch !== coachBalanceBatch ||
      batch.accountId !== state.auth.user?.id) return;
  try {
    const access = await questionApi("/api/question-finder/access", {});
    if (batch === coachBalanceBatch && access.loggedIn) acceptCoachQuota(access, batch.accountId, true);
  } catch {
    // A later account refresh can reconcile usage. Do not lose verified feedback.
  }
}

function acceptCoachQuota(payload, accountId, authoritative = false) {
  const quota = payload?.aiCoachQuota;
  if (!quota || !accountId || accountId !== state.auth.user?.id || (state.auth.purchased && !quota.unlimited)) return;
  const prior = state.auth.aiCoachQuota;
  if (prior?.resetsAt && quota.resetsAt && (prior.resetsAt > quota.resetsAt ||
      (prior.resetsAt === quota.resetsAt && prior.used > quota.used && !payload.quotaRefunded && !authoritative))) return;
  state.auth.aiCoachQuota = quota;
  updateAccountUi();
  refreshPracticeCoachActions();
}

function coachFailureMessage(payload, fallback) {
  return payload?.quotaRefunded && payload.quotaConsumed === false ? fallback + " No AI credit was used." : fallback;
}

function updateReviewPolicy(view, question, payload) {
  if (![withdrawnStatus, visualSchemeStatus].includes(payload?.status)) return false;
  const part = view.part;
  part.gradingStatus = payload.status;
  const active = state.activePracticeParts.find(item => item.scopeId === part.scopeId);
  if (active) active.gradingStatus = payload.status;
  part.visualEvidence = payload.visualEvidence || [];
  view.status = payload.status;
  if (payload.status === withdrawnStatus) {
    part.assessmentStatus = withdrawnStatus;
    question.assessmentStatus = withdrawnStatus;
    question.officialNotice = payload.officialNotice || question.officialNotice;
    renderActivePracticePart();
  } else {
    initializePracticeControls(view, question);
    practiceAnswerChanged(view);
    setPracticeStatus("", false, view);
  }
  return true;
}

function focusPracticeRevision(view) {
  const answer = practiceControl(view, "practiceAnswer");
  const selector = "[data-practice-field], [data-visual-entry]";
  const field = view.manual && !answer.disabled ? answer
    : [...($("practiceCanonicalContent")?.querySelectorAll(selector) || [])].find(element =>
      element.closest("[data-practice-scope]")?.dataset.practiceScope === view.part.scopeId &&
      !element.disabled && !element.readOnly && element.getClientRects().length);
  if (!field) return;
  field.focus({ preventScroll: true });
  field.scrollIntoView({ block: "nearest" });
}

function practiceStepsControls(view, actions = "") {
  const id = name => escapeHtml(practiceControlId(view, name));
  const cost = view.part.freeSteps ? "Free" : state.auth.aiCoachQuota?.unlimited || view.stepsMarkup ? "" : "1 AI credit";
  return `<div class="practice-result-actions">
      <button class="practice-step-toggle" type="button" id="${id("practiceStepsButton")}" data-practice-steps
        aria-controls="${id("practiceStepsPanel")}" aria-expanded="false">Explain step by step${cost ? ` <small>· ${cost}</small>` : ""}</button>
      ${actions}
    </div>
    <div id="${id("practiceStepsPanel")}" class="practice-steps" data-practice-steps-panel hidden></div>`;
}

// A free solution can be opened from Show answer without requesting a grade.
// The score card owns the single toggle once this attempt has been checked.
function renderSchemeSteps(view) {
  if (!view.part.freeSteps) return;
  const slot = practiceControl(view, "practiceSchemeSteps");
  if (!slot) return;
  const show = view.status === "BOUND" && !view.checked && !practiceControl(view, "practiceOfficialScheme").hidden;
  slot.innerHTML = show ? practiceStepsControls(view) : "";
  if (show) updatePracticeCoachActions(view);
}

function practiceStepsMarkup(steps, working, answer) {
  if (!Array.isArray(steps) || !steps.length) return "";
  const content = steps.map(({ kind, text }) => {
    const safe = escapeHtml(text);
    return kind === "code" || text.includes("\n") ? `<pre><code>${safe}</code></pre>` : `<p>${safe}</p>`;
  });
  return `<ol>${content.map(item => `<li>${item}</li>`).join("")}</ol>` +
    (working ? `<pre><code>${escapeHtml(working)}</code></pre>` : "") +
    (answer ? `<p class="practice-conclusion"><strong>Result</strong> ${escapeHtml(answer)}</p>` : "");
}

async function requestPracticeHint(view = activePracticeView(), steps = false) {
  const question = state.activePracticeQuestion;
  const scopeId = view?.part.scopeId;
  const attempt = view?.checked;
  const pending = steps ? "stepsPending" : "hintPending";
  if (!question || !view || view[pending] || view.status !== "BOUND") return;
  if (steps && !attempt && (!view.part.freeSteps || practiceControl(view, "practiceOfficialScheme").hidden)) return;
  const hint = practiceControl(view, steps ? "practiceStepsButton" : "practiceHintButton");
  const panel = practiceControl(view, steps ? "practiceStepsPanel" : "practiceHintPanel");
  const show = visible => {
    panel.hidden = !visible;
    hint.setAttribute("aria-expanded", String(visible));
    if (steps) {
      if (visible) revision?.help(scopeId, "seen");
      hint.innerHTML = visible ? "Hide steps" : "Explain step by step" + (view.part.freeSteps ? " <small>· Free</small>" : "");
      if (visible && activePracticeView() === view) panel.scrollIntoView?.({ block: "nearest" });
    }
  };
  if (steps && view.stepsMarkup) panel.innerHTML = view.stepsMarkup;
  if (panel.innerHTML) {
    show(panel.hidden);
    return;
  }
  await practiceAccountReady;
  const attached = () => state.activePracticeQuestion === question && practiceScopeViews.get(scopeId) === view;
  const current = () => attached() && (!steps || (view.checked === attempt && panel === practiceControl(view, "practiceStepsPanel")));
  if (!current() || view[pending] || hint.disabled) return;
  const accountId = state.auth.user?.id;
  const free = steps ? view.part.freeSteps : view.part.freeHint;
  const batch = free ? null : beginCoachCall(accountId);
  view[pending] = true;
  updatePracticeCoachActions(view);
  setPracticeStatus(steps ? (free ? "" : "Preparing the steps…") : "Preparing a hint…", false, view);
  try {
    const payload = await questionApi("/api/explain-question", {
      questionId: question.id, scopeId, ...(steps && { mode: "steps" }), ...(free && { localOnly: true })
    });
    acceptCoachQuota(payload, accountId);
    if (!attached() || updateReviewPolicy(view, question, payload)) return;
    if (payload.status !== "VERIFIED_SOURCE_REFERENCES" || (payload.scopeId && payload.scopeId !== scopeId) ||
        typeof payload.text !== "string" || !payload.text.trim()) throw Object.assign(new Error("Unverified help."), { payload });
    if (steps) {
      view.stepsMarkup = practiceStepsMarkup(payload.steps, payload.working,
        payload.explanationSource === "precomputed" ? payload.text : "");
      if (!view.stepsMarkup) throw new Error("No worked steps.");
      // Explanations are scoped to the official question, never to the submitted answer.
      if (!current()) return;
      panel.innerHTML = view.stepsMarkup;
    } else {
      panel.innerHTML = `<strong>Hint</strong><p>${escapeHtml(payload.text)}</p>`;
    }
    if (!steps) revision?.help(scopeId, "hint");
    show(true);
    setPracticeStatus("", false, view);
  } catch (error) {
    acceptCoachQuota(error.payload, accountId);
    const message = steps ? (attempt ? "Couldn't load the steps. Your score is saved." : "Couldn't load the steps. Try again.")
      : "Couldn't load a hint. You can still view the official answer.";
    if (current() && !updateReviewPolicy(view, question, error.payload)) {
      setPracticeStatus(error.payload?.code === "AI_COACH_QUOTA_EXHAUSTED"
        ? "Today's AI Coach allowance is used."
        : coachFailureMessage(error.payload, message), true, view);
    }
  } finally {
    if (attached()) {
      view[pending] = false;
      updatePracticeCoachActions(view);
    }
    await finishCoachCall(batch);
  }
}

async function requestPracticeReview(scopeId = activePracticePart()?.scopeId, coachRetry = false) {
  const view = practiceScopeViews.get(scopeId);
  const question = state.activePracticeQuestion;
  if (!question || !view || view.pending || view.status !== "BOUND") return;
  await practiceAccountReady;
  if (state.activePracticeQuestion !== question || practiceScopeViews.get(scopeId) !== view || view.pending) return;
  const part = view.part;
  const button = practiceControl(view, "practiceSubmitButton");
  if (button?.disabled || practicePolicyStatus(question, part) !== "BOUND") return;

  const retry = practiceControl(view, "practiceCoachRetry");
  if (coachRetry && (!retry || retry.hidden || retry.disabled)) return;
  const userAnswer = practiceAnswerValue(view);
  if (!userAnswer) {
    setPracticeStatus("Write an answer first.", true, view);
    return;
  }
  if (userAnswer.length > 5000) {
    setPracticeStatus("This answer is longer than 5,000 characters. Shorten it before submitting.", true, view);
    return;
  }

  // The latest submitted version owns this scope, even across browser tabs.
  const attempt = window.crypto?.randomUUID?.() || Date.now() + "-" + Math.random();
  const attemptKey = practiceAttemptKey(view);
  const support = revision?.support(scopeId);
  const latest = () => readPracticeProgress(attemptKey) === attempt;
  const applyPolicy = payload => latest() && updateReviewPolicy(view, question, payload);
  view.edited = false;
  writePracticeProgress(attemptKey, attempt);
  const localOnly = instantPracticeCheck(view) && !coachRetry;
  const accountId = state.auth.user?.id;
  const batch = localOnly ? null : beginCoachCall(accountId);
  view.pending = true;
  if (retry) retry.hidden = true;
  updatePracticeCoachActions(view);
  setPracticeStatus(localOnly ? "Checking your answer…" : "Reviewing against the official mark scheme…", false, view);
  const request = practiceRequest;
  const current = () => request === practiceRequest && practiceScopeViews.get(scopeId) === view;

  try {
    const payload = await questionApi("/api/grade-answer", {
      questionId: question.id, scopeId, userAnswer, ...(localOnly && { localOnly: true })
    });
    acceptCoachQuota(payload, accountId);
    if (!current() || applyPolicy(payload)) return;
    if (payload.status !== "VERIFIED_SOURCE_REFERENCES" || (payload.scopeId && payload.scopeId !== scopeId)) {
      const error = new Error("An official source could not be verified for this part.");
      error.payload = payload;
      throw error;
    }
    const grading = payload.grading || payload;
    const markup = renderPracticeFeedback(view, grading, payload.citations, payload.gradingMode);
    view.checked = { answer: userAnswer, markup };
    if (view.edited || userAnswer !== practiceAnswerValue(view) || !latest()) {
      archivePracticeFeedback(view);
    } else {
      recordPracticeOutcome(view, { score: grading.score, maxScore: grading.maxScore },
        { grading, citations: payload.citations, answer: userAnswer, mode: payload.gradingMode, support });
      if (activePracticeView() === view) practiceControl(view, "practiceFeedback").scrollIntoView?.({ block: "nearest" });
    }
    setPracticeStatus("", false, view);
  } catch (error) {
    acceptCoachQuota(error.payload, accountId);
    if (current() && !applyPolicy(error.payload)) {
      const code = error.payload?.code || error.payload?.status;
      let message = "We couldn't check this answer. Your draft is still here.";
      if (code === "AI_COACH_QUOTA_EXHAUSTED") {
        message = "Today's AI Coach allowance is used. Your draft is still here.";
      } else if (code === "INSTANT_CHECK_UNAVAILABLE") {
        message = "An instant check couldn't verify this response. Review your entries or view the official answer.";
        if (retry && !view.edited && !coachQuotaExhausted()) retry.hidden = false;
      }
      setPracticeStatus(coachFailureMessage(error.payload, message), true, view);
    }
  } finally {
    if (latest()) writePracticeProgress(attemptKey, null);
    if (current()) {
      view.pending = false;
      updatePracticeCoachActions(view);
    }
    await finishCoachCall(batch);
  }
}

function practiceAnswerValue(view = activePracticeView()) {
  if (!view) return "";
  const written = view.manual ? practiceControl(view, "practiceAnswer")?.value || "" : "";
  const manual = view.completeProgram && written.trim() ? "Complete program\n" + written.trimEnd() : written.trim();
  const draft = loadPracticeDraft(practiceDraftKey(view.part.scopeId));
  const fields = [...view.fields.values()].map(field => ({
    ...field, value: practiceStoredField(field, draft).trim()
  }));
  const structured = ["choice", "line", "blank", "cell"].map(type => {
    const group = fields.filter(field => field.type === type &&
      ((type !== "choice" && !field.compactLabel) || field.value));
    if (!group.some(field => field.value)) return "";
    return group.map(field => {
      if (field.inlinePrefix) return `${field.label} ${field.value}`;
      if (field.type === "line" && !field.printedLabel) return field.value;
      return field.wordChoice ? `Circled: ${field.label}` : `${field.compactLabel || field.label}: ${field.value}`;
    }).join("\n");
  }).filter(Boolean).join("\n\n");
  const reference = view.completeProgram && manual && structured ? "Reference pseudocode blanks\n" + structured : structured;
  const binary = ["addend", "carry", "result"].map(row => {
    const values = fields.filter(field => field.binaryDigit === row).map(field => field.value);
    const first = values.findIndex(Boolean);
    if (first < 0) return "";
    const label = { addend: "Binary addend", carry: "Carry bits", result: "Binary result" }[row];
    return `${label}: ${values.slice(first).map(value => value || "_").join("")}`;
  }).filter(Boolean).join("\n");
  return [reference, binary, practiceVisualAnswerText(view, draft), manual].filter(Boolean).join("\n\n");
}

function setPracticeStatus(message, isError = false, view = null) {
  const status = view ? practiceControl(view, "practiceStatus") : $("practiceViewerStatus");
  if (!status) return;
  status.textContent = message;
  status.classList.toggle("is-error", isError);
}

function practiceMarkPoints(points, earned) {
  if (!points?.length) return "";
  const label = earned ? "Mark earned" : "Mark to add";
  const path = earned ? "M3 8.5 6.5 12 13 4" : "M4 4 12 12 M12 4 4 12";
  const icon = `<svg aria-hidden="true" width="16" height="16" viewBox="0 0 16 16"><path d="${path}"/></svg>`;
  return `<ul aria-label="${label}" class="practice-points ${earned ? "earned" : "missed"}">${
    points.map(point => `<li>${icon}<span>${escapeHtml(point)}</span></li>`).join("")
  }</ul>`;
}

function practiceKeyMarkup(answer) {
  const label = "Official mark scheme answer";
  const text = escapeHtml(answer);
  if (answer.length <= 150 && answer.split("\n").length <= 3) {
    return `<div class="practice-short-key">${label} <strong>${text}</strong></div>`;
  }
  // Even a single mark can include a whole example program or many alternatives.
  const preview = answer.replace(/\s+/g, " ").trim();
  const excerpt = preview.length > 120 ? preview.slice(0, 120).replace(/\s+\S*$/, "") + "…" : preview;
  return `<details class="practice-long-key">
    <summary>${label}<span>${escapeHtml(excerpt)}</span></summary>
    <pre><code>${text}</code></pre>
  </details>`;
}

function renderPracticeFeedback(view, grading, citations, gradingMode) {
  const feedback = practiceControl(view, "practiceFeedback");
  const { score, maxScore, awardedPoints, missedPoints } = grading;
  const full = score === maxScore;
  const finalOnly = grading.finalAnswerCorrect && !full;
  const marks = `${escapeHtml(formatScore(score))} / ${escapeHtml(formatScore(maxScore))}`;
  const status = finalOnly ? `Final answer correct · ${marks} shown`
    : `${marks} · ${full ? "Correct" : score ? "Partly correct" : "Not quite"}`;
  const answer = grading.officialAnswer || (maxScore === 1 && view.part.markScheme);
  const body = answer
    ? practiceKeyMarkup(answer)
    : practiceMarkPoints(awardedPoints, true) +
      (finalOnly && missedPoints?.length ? "<p>On paper, show these steps for the remaining marks.</p>" : "") +
      practiceMarkPoints(missedPoints, false);
  const summary = `<strong class="practice-score">${status}</strong>${body}`;
  const source = practiceSources(view, citations);
  const slot = practiceControl(view, "practiceSchemeSteps");
  if (slot) slot.innerHTML = "";
  const instant = gradingMode === "local_objective";
  practiceControl(view, "practiceHintPanel").hidden = true;
  practiceControl(view, "practiceHintButton").setAttribute("aria-expanded", "false");
  feedback.hidden = false;
  feedback.innerHTML = `<section class="practice-result" aria-label="${instant ? "Instant check" : "AI Coach Review"}">
    ${summary}
    ${practiceStepsControls(view, `
      ${full ? "" : '<button type="button" data-practice-revise>Revise</button>'}
      ${view.part.reportSource ? '<button type="button" class="issue-link" data-report-issue="grading" aria-label="Report an issue with this score">Report</button>' : ""}
    `)}
    ${source}
  </section>`;
  return summary + source;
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

function highlightSearchTerm(value, query) {
  const text = String(value ?? "");
  const tokens = [...new Set(searchTokens(query))];
  if (!tokens.length) return escapeHtml(text);
  const words = tokens.map(escapeRegExp).join("|");
  const pattern = new RegExp(`(?<![\\p{L}\\p{N}_])(?:${words})(?![\\p{L}\\p{N}_])`, "giu");
  let html = "";
  let end = 0;
  for (const match of text.matchAll(pattern)) {
    html += escapeHtml(text.slice(end, match.index)) + `<mark>${escapeHtml(match[0])}</mark>`;
    end = match.index + match[0].length;
  }
  return html + escapeHtml(text.slice(end));
}

function escapeHtml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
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
        : `<div class="archive-lock-note">${accessPlansButton("Unlock older papers")}</div>`}
    </details>` : "";

  return `
    <div class="catalog-recent">
      ${recent.map(session => catalogSessionMarkup(session, paperPrefix, !fullAccess && !preview.has(session))).join("")}
    </div>
    ${oldSection}
  `;
}

function archiveLockLabel() {
  return '<span class="archive-lock-label">Locked</span>';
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
  const sections = locked ? `<div class="archive-lock-note">${accessPlansButton("Unlock this session")}</div>`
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
