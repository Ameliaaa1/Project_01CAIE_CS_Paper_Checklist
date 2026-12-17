// Browser-only revision history. Each attempt owns a separate key so tabs never
// replace a cached list. Only this tab can see the submitted answer itself.
(function (root) {
  "use strict";
  const minimumIndependentTries = 3;
  const partId = /^(0478|9618)-[MSW]\d{2}-QP-[1-4][1-3]-Q[1-9]\d*(?:-[A-Z0-9]+)*$/;
  const selfLabels = { retry: "Try again", partial: "Partially correct", correct: "Correct" };
  const methods = { local_objective: "Instant check", ai_coach: "AI Coach", visual: "Self-review" };
  const reasons = { resume: "Draft", retry: "Review", topic: "Topic practice" };
  const numeric = row => row.mode !== "visual" && Number.isInteger(row.score) &&
    Number.isInteger(row.maxScore) && row.maxScore > 0 && row.score >= 0 && row.score <= row.maxScore;
  const valid = row => row && partId.test(row.scope) && typeof row.id === "string" && Number.isFinite(row.at) &&
    Array.isArray(row.sources) && Array.isArray(row.missed) && (!row.ms || typeof row.ms === "string") &&
    Object.hasOwn(methods, row.mode) && (numeric(row) || (row.mode === "visual" && Object.hasOwn(selfLabels, row.self)));
  const needsWork = row => numeric(row) ? row.score < row.maxScore : row.self !== "correct";
  const result = row => numeric(row) ? row.score + "/" + row.maxScore : selfLabels[row.self];
  const variant = row => row.variant || row.scope;
  const compact = value => String(value || "").trim().replace(/\s+/g, " ").slice(0, 220);
  const question = scope => scope.match(/^.+-Q\d+/)?.[0];

  function groupAttempts(rows) {
    const byPart = new Map();
    for (const item of rows.filter(valid).sort((a, b) => b.at - a.at || b.id.localeCompare(a.id))) {
      if (!byPart.has(item.scope)) byPart.set(item.scope, []);
      byPart.get(item.scope).push(item);
    }
    return [...byPart.values()];
  }

  // One contribution per distinct assessed part, and only to its primary topic.
  // Do not turn a retry, a parallel variant or a checklist tick into a new sample.
  function topicStats(groups) {
    const topics = new Map(), families = new Map();
    for (const attempts of groups) {
      const key = variant(attempts[0]);
      if (!families.has(key)) families.set(key, []);
      families.get(key).push(...attempts);
    }
    for (const attempts of families.values()) {
      attempts.sort((a, b) => b.at - a.at || b.id.localeCompare(a.id));
      const latest = attempts[0];
      if (!latest.section) continue;
      if (!topics.has(latest.section)) topics.set(latest.section, {
        key: latest.section, count: 0, independent: 0, score: 0, total: 0, visual: 0,
        assisted: 0, retry: 0, gained: 0, reviewed: 0, missed: ""
      });
      const topic = topics.get(latest.section);
      const first = attempts.at(-1);
      topic.count++;
      if (numeric(first) && !first.hint && !first.seen && !first.assisted) {
        topic.independent++;
        topic.score += first.score;
        topic.total += first.maxScore;
      } else if (!numeric(first)) topic.visual++;
      else topic.assisted++;
      if (needsWork(latest)) topic.retry++;
      if (numeric(first) && numeric(latest) && attempts.length > 1 && first.maxScore === latest.maxScore) {
        topic.reviewed++;
        topic.gained += latest.score - first.score;
      }
      if (!topic.missed) topic.missed = attempts.find(a => a.missed?.length)?.missed[0] || "";
    }
    return [...topics.values()].sort((a,b) => b.retry - a.retry || b.count - a.count);
  }

  function create({ owner, sectionFor, bank, escape, now = Date.now }) {
    const prefix = () => owner() ? "paperlensRevision:v1:" + encodeURIComponent(owner()) + ":" : "";
    const local = "localStorage", session = "sessionStorage";
    let unavailable = false;
    function read(store, key) {
      try { return JSON.parse(root[store].getItem(key)); } catch { return null; }
    }
    function write(store, key, value) {
      try {
        if (value == null) root[store].removeItem(key);
        else root[store].setItem(key, JSON.stringify(value));
      } catch { unavailable = true; }
    }
    function keys(store, tag) {
      const base = prefix();
      if (!base) return [];
      try {
        const storage = root[store];
        return Array.from({ length: storage.length }, (_, i) => storage.key(i))
          .filter(key => key?.startsWith(base + tag));
      } catch { unavailable = true; return []; }
    }
    const history = () => groupAttempts(keys(local, "score:").map(key => read(local, key)));
    const draftKey = scope => prefix() + "draft:" + scope;
    const helpKey = scope => prefix() + "help:" + scope;
    function activePart(q, scope) {
      if (!prefix() || !partId.test(scope) || question(scope) !== q?.id || q.assessmentStatus === "WITHDRAWN_BY_SCHEME") return;
      return q.assessmentScopes?.find(part => part.questionId === scope &&
        ["BOUND", "VISUAL_MARK_SCHEME_REQUIRED"].includes(part.gradingStatus));
    }
    function describe(q, scope) {
      const part = q.assessmentScopes.find(s => s.questionId === scope);
      return {
        scope, curriculum: 2026, at: now(), label: compact(part?.prompt || q.question || q.source),
        section: sectionFor(part?.primarySectionKey) ? part.primarySectionKey : "",
        variant: part?.variantKey || scope
      };
    }
    function draft(q, scope, nonempty) {
      if (!activePart(q, scope)) return;
      write(session, draftKey(scope), nonempty ? describe(q, scope) : null);
    }
    function help(scope, kind) {
      if (!prefix() || !partId.test(scope)) return;
      const key = helpKey(scope);
      write(local, key, { ...read(local, key), [kind]: true });
    }
    function record(q, scope, outcome, { grading, citations, answer, mode, support } = {}) {
      const saved = activePart(q, scope);
      if (!saved || !!outcome.self !== (saved.gradingStatus === "VISUAL_MARK_SCHEME_REQUIRED")) return;
      const meta = describe(q, scope);
      const id = root.crypto?.randomUUID?.() || now().toString(36) + Math.random().toString(36).slice(2);
      const assisted = support || read(local, helpKey(scope)) || {};
      const origin = read(session, prefix() + "from:" + scope);
      const row = {
        ...meta, id, ...outcome, mode: outcome.self ? "visual" : mode === "local_objective" ? mode : "ai_coach",
        seen: !!assisted.seen, hint: !!assisted.hint, assisted: !!assisted.assisted,
        from: Object.hasOwn(reasons, origin) ? origin : "",
        missed: (Array.isArray(grading?.missedPoints) ? grading.missedPoints : []).map(compact).filter(Boolean).slice(0, 12),
        sources: [...new Set((Array.isArray(citations) ? citations : []).map(c => compact(c?.entryId || c?.id)).filter(Boolean))],
        msPages: saved.reportSource?.markSchemePages || saved.markScheme?.entries?.flatMap(entry => entry.sourcePages || []),
        ms: q.sourceReferences?.markScheme?.fileHash || ""
      };
      if (!valid(row)) return;
      if (!row.sources.length) row.sources = (saved?.markScheme?.entries || []).map(e => compact(e.id)).filter(Boolean);
      if (!row.sources.length) row.sources = [scope];
      write(local, prefix() + "score:" + id, row);
      if (answer) write(session, prefix() + "answer:" + id, answer);
      write(session, draftKey(scope), null);
      write(session, prefix() + "from:" + scope, null);
      help(scope, "assisted");
    }
    function start(scope, from) {
      if (!prefix() || !partId.test(scope) || !Object.hasOwn(reasons, from)) return;
      write(session, prefix() + "from:" + scope, from);
    }
    function clear(scope) {
      for (const key of keys(local, "score:")) {
        const row = read(local, key);
        if (scope && scope !== row?.scope) continue;
        if (row?.id) write(session, prefix() + "answer:" + row.id, null);
        write(local, key, null);
      }
      for (const [store, type] of [[session, "from:"], [local, "help:"]]) {
        for (const key of keys(store, type)) if (!scope || key === prefix() + type + scope) write(store, key, null);
      }
      if (!scope) for (const key of keys(session, "answer:")) write(session, key, null);
    }
    function drafts() {
      return keys(session, "draft:").map(key => read(session, key)).filter(row => row && partId.test(row.scope))
        .sort((a, b) => b.at - a.at);
    }
    function labels(row) {
      return [methods[row.mode], row.seen && "Answer viewed", row.hint && "Hint used", row.assisted && "After feedback"]
        .filter(Boolean).join(" · ");
    }
    const button = (scope, text, from = "") => `<button type="button" class="rev-action" data-question-practice-id="${escape(scope)}" data-revision-from="${from}">${text}</button>`;
    const when = at => new Date(at).toLocaleString("en-GB", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });
    const change = n => (n > 0 ? "+" : "") + n;
    const code = scope => `<span class="rev-code">${escape(scope)}</span>`;
    function attemptLine(row, first) {
      const answer = read(session, prefix() + "answer:" + row.id);
      const pages = Array.isArray(row.msPages) ? [...new Set(row.msPages.filter(p => Number.isInteger(p) && p > 0))] : [];
      return `<li><div><strong>${result(row)}</strong> · ${when(row.at)}</div>
        <p>${first && numeric(row) && !row.hint && !row.seen && !row.assisted ? "First independent answer · " : ""}${labels(row)}</p>
        ${row.missed?.length ? `<strong>Missed points</strong><ul>${row.missed.map(point => `<li>${escape(point)}</li>`).join("")}</ul>` : ""}
        ${typeof answer === "string" && answer ? `<details><summary>View submitted answer</summary><pre>${escape(answer)}</pre></details>` : ""}
        ${pages.length ? `<small>Mark scheme ${pages.length > 1 ? "pp." : "p."} ${pages.join(", ")}</small>` : ""}</li>`;
    }
    function past(attempts, draftScopes) {
      const last = attempts[0], first = attempts.at(-1);
      const progress = attempts.length > 1 ? `${result(first)} → ${result(last)}` : result(last);
      return `<div class="rev-entry"><details><summary>${code(last.scope)}<span>${escape(progress)} · ${attempts.length} ${attempts.length === 1 ? "attempt" : "attempts"}</span></summary>
        <ol>${attempts.map(row => attemptLine(row, row === first)).join("")}</ol>
        <button type="button" class="rev-delete" data-revision-delete="${escape(last.scope)}">Delete history for this part</button></details>
        ${button(last.scope, draftScopes.has(last.scope) ? "Resume" : "Try again", draftScopes.has(last.scope) ? "resume" : "retry")}</div>`;
    }
    function task(row, resume) {
      const section = sectionFor(row.section);
      return `<article class="rev-task">
        <div><div class="rev-task-top">${code(row.scope)} <span>${resume ? "Unfinished" : result(row)}</span></div>
        <h3>${escape(section?.title || row.label || row.scope)}</h3>
        <p>${resume ? "Your draft is saved in this tab." : escape(row.missed?.[0] || (row.self ? "Compare your work with the official figure again." : "Recover the marks you missed last time."))}</p></div>
        ${button(row.scope, resume ? "Resume" : "Try again", resume ? "resume" : "retry")}</article>`;
    }
    function topicPanel(topics, groups, pending, sections) {
      const taken = new Set([...groups.flat(), ...pending].map(row => question(row.scope)));
      const variants = new Set([...groups.flat(), ...pending].map(variant));
      return topics.map(topic => {
        const section = sectionFor(topic.key);
        if (!section) return "";
        const next = sections?.[topic.key]?.find(item => item.primary === true && partId.test(item.scopeId) &&
          item.assessmentStatus !== "WITHDRAWN_BY_SCHEME" && !taken.has(question(item.scopeId)) && !variants.has(item.variantKey || item.scopeId));
        if (next) {
          taken.add(question(next.scopeId));
          variants.add(next.variantKey || next.scopeId);
        }
        return `<article class="rev-topic"><small>${escape(section.course)} · ${topic.count} distinct ${topic.count === 1 ? "part" : "parts"}</small>
          <h3>${escape(section.title)}</h3>
          ${topic.independent < minimumIndependentTries
            ? `<p>Not enough evidence · ${topic.independent}/${minimumIndependentTries} independent first tries. Try different questions without hints or viewing answers.</p>`
            : `<p><strong>${topic.score}/${topic.total} marks (${Math.round(100 * topic.score / topic.total)}%)</strong> · ${topic.independent} independent first tries</p>`}
          ${topic.visual || topic.assisted ? `<p>Other first tries · ${topic.visual} self-reviewed · ${topic.assisted} assisted</p>` : ""}
          ${topic.reviewed ? `<p>First to latest · ${change(topic.gained)} marks over ${topic.reviewed} ${topic.reviewed === 1 ? "part" : "parts"}</p>` : ""}
          ${topic.retry && topic.missed ? `<p>Last missed · ${escape(topic.missed)}</p>` : ""}
          <div class="rev-topic-actions"><a href="#${escape(section.anchor)}" data-review-notes>Review notes</a>
          ${next ? button(next.scopeId, "New question", "topic") : ""}</div></article>`;
      }).join("");
    }
    let generation = 0;
    async function render(panel) {
      const seq = ++generation, account = prefix();
      if (!panel) return;
      panel.innerHTML = "";
      if (!prefix()) return;
      const groups = history(), pending = drafts();
      // Old AS section numbers have changed meaning. Resolve by the assessed
      // part before grouping, leaving the stored attempts and drafts intact.
      const legacy = [...groups.flat(), ...pending].filter(row =>
        row.curriculum !== 2026 && /^9618-[MSW]\d{2}-QP-[12]/.test(row.scope));
      let currentSections;
      if (legacy.length) {
        currentSections = await bank().catch(() => null);
        if (seq !== generation || account !== prefix()) return;
        const primary = new Map();
        for (const [key, rows] of Object.entries(currentSections || {})) {
          for (const item of rows) if (item.primary) primary.set(item.scopeId, key);
        }
        for (const row of legacy) row.section = primary.get(row.scope) || "";
      }
      const topics = topicStats(groups);
      const used = new Set(), draftScopes = new Set(pending.map(d => d.scope));
      const unique = row => !used.has(variant(row)) && used.add(variant(row));
      const resume = pending.filter(unique);
      const retry = groups.map(group => group[0]).filter(row => unique(row) && needsWork(row) && !draftScopes.has(row.scope));
      const conversions = groups.flat().filter(row => row.from && new Date(row.at).toDateString() === new Date(now()).toDateString());
      const top = resume[0];
      const empty = !top && !groups.length;
      panel.innerHTML = `<div class="rev-layout"><div class="rev-main">
        ${empty ? `<div class="rev-start"><h2>Start with a topic</h2><p>Choose a section to practise. Your unfinished work and questions to retry will appear here.</p><a class="rev-primary" href="#paper-1-checklist">0478 checklist</a><a class="rev-link" href="#9618-paper-1-checklist">9618 checklist</a></div>` : `
        ${top ? `<section><h2>Continue practising</h2>${task(top, true)}${resume.length > 1 ? `<details><summary>${resume.length - 1} more drafts</summary>${resume.slice(1).map(row => task(row, true)).join("")}</details>` : ""}</section>` : ""}
        <section><h2>Review today</h2>
          ${retry.length ? retry.slice(0, 3).map(row => task(row, false)).join("") : "<p>No other questions need a retry right now.</p>"}
          ${retry.length > 3 ? `<details><summary>Show ${retry.length - 3} more</summary>${retry.slice(3).map(row => task(row, false)).join("")}</details>` : ""}
          ${conversions.length ? `<p class="rev-foot">Completed from My revision today · ${conversions.length}</p>` : ""}
        </section>
        ${groups.length ? `<section><h2>Practice history</h2>
          ${groups.map(group => past(group, draftScopes)).join("")}
          <button type="button" class="rev-delete" data-revision-delete="">Delete all history</button></section>` : ""}`}
        </div><aside class="rev-sidebar"><h2>Topic review</h2>
          <div data-revision-topics>${topics.length ? topicPanel(topics, groups, pending) : "<p>Not enough evidence yet. Only questions with a verified primary topic are included.</p>"}</div>
          <p class="rev-foot">Checklist ticks are separate from scores. Repeats and matching paper variants count once.</p>
        </aside></div>
        <p class="rev-foot" role="status">${unavailable ? "Some records could not be saved. " : ""}Scores and feedback stay in this browser for this account. Drafts and submitted answers stay in this tab. Deleting history keeps drafts and checklist progress.</p>`;
      if (!topics.length) return;
      const sections = currentSections === undefined ? await bank().catch(() => null) : currentSections;
      const target = panel.querySelector("[data-revision-topics]");
      if (sections && seq === generation && account === prefix() && target) {
        target.innerHTML = topicPanel(topics, groups, pending, sections);
      }
    }
    function previous(scope) {
      if (!prefix() || read(session, prefix() + "from:" + scope) !== "retry") return "";
      const last = history().find(group => group[0].scope === scope)?.[0];
      if (!last) return "";
      return `<details class="rev-previous"><summary>Compare with your previous attempt</summary>
        <ol>${attemptLine(last, false)}</ol></details>`;
    }
    return { render, draft, record, clear, start, help, history, drafts, previous,
      support: scope => ({ ...read(local, helpKey(scope)) }),
      hasDraft: scope => !!read(session, draftKey(scope)), owns: key => !!prefix() && key?.startsWith(prefix()) };
  }
  const api = { create, groupAttempts, topicStats };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.PaperLensRevision = api;
})(globalThis);
