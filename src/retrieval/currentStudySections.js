"use strict";

const { current } = require("../../public/assets/9618");
const { buildStudySections, studyTopics } = require("./studySections");
const { sectionIndexProjection } = require("./questionSectionIndex");
const { decisions } = require("./studySectionDecisions.json");
const supplement = require("./studySectionSupplement.json");

const course = "caie-as-a-level-9618";
// Translate only after the legacy evidence, grade scope and human decisions
// have been verified. Splits use the assessed part, never a sibling's prompt.
const held = {
  LOGIC_OUTSIDE_CHECKLIST: "3.2", LIBRARY_REUSE: "5.1",
  IDE_OUTSIDE_PAPER: "5.2", AI_OUTSIDE_PAPER: "7.1"
};
const renamed = {
  "2.2": "2.1", "3.1": "4.1", "3.3": "3.1", "4.2": "4.1",
  "5.2": "5.1", "5.3": "5.2", "7.2": "7.1", "9.3": "12.3",
  "10.3": "10.4", "11.2": "11.3", "12.2": "12.3"
};

function currentCode(code, part) {
  const prompt = (part.prompt || "").replace(/\s+/g, " ");
  const answer = part.markScheme.entries.flatMap(e => e.answerText).join(" ");
  // Old categories also put shifts under number representation and
  // interfaces under peripherals. Require an assessed action or MS support.
  if (code === "1.1" || code === "5.1") {
    if (/\b(?:bit manipulation|(?:logical|arithmetic) (?:left |right )?shift|bitwise (?:AND|XOR|OR)|ACC currently contains)\b/i.test(prompt) ||
        (/\bACC\b/.test(prompt) && /\b(?:LSR|LSL|ASR|ASL|XOR)\b/.test(answer))) return "4.3";
  }
  if (["1.2", "3.3"].includes(code) && (/\b(?:immediate access store|HDMI|USB|VGA)\b/i.test(prompt) ||
      (/\bports?\b/i.test(prompt) && /\b(?:USB|HDMI|VGA)\b/i.test(answer)))) return "4.1";
  if (code === "5.3" && /\b(?:DLL|dynamic link library)\b/i.test(prompt) && /\bbenefits?\b/i.test(prompt)) return "5.1";
  if (code === "5.3" && /\bpass(?:es)?\b.*\bassembler\b/i.test(prompt)) return "4.2";
  if (code === "3.1" && /\binstruction group\b.*\bopcodes?\b/i.test(prompt)) return "4.2";
  if (code === "3.2") {
    if (/\brole of each register\b/i.test(prompt)) return "4.1";
    if (/\b(?:trace table|after each program|trace the program)\b/i.test(prompt)) return "4.2";
    if (/\b(?:bit manipulation|bit numbers?|mask|shift\w*|LSR|LSL|ASR|ASL|ROL|ROR)\b|ACC in binary|(?:ACC|accumulator) currently contains/i.test(prompt) ||
        /\b(?:AND|OR|XOR)\s+(?:[#&]|\d|B[01])/.test(prompt)) return "4.3";
    return "4.2";
  }
  if (code === "8.1" || code === "8.2") {
    if (/\b(?:SQL|DDL|DML|data (?:definition|manipulation) language|structured query language|SELECT .+ FROM|CREATE (?:TABLE|DATABASE))\b/i.test(prompt)) return "8.3";
    if (/\b(?:dbms|database management system|data dictionary|logical schema|developer interface|query processor)\b/i.test(prompt)) return "8.2";
    return code === "8.2" ? "8.3" : "8.1";
  }
  if (code === "10.2") {
    if (/\bseparator character\b/i.test(prompt)) return "11.1";
    if (/\b(?:files?|readfile|writefile|openfile|closefile|eof)\b/i.test(prompt)) return "10.3";
  }
  if (code === "9.1" || code === "9.2") {
    if (/\b(?:structure chart|state.transition|state diagram|current state|number of transitions|module (?:name|design)|design (?:of|for) (?:a |the )?module)\b/i.test(prompt)) return "12.2";
    if (/\b(?:flowchart|stepwise refinement|identifier table|structured english)\b/i.test(prompt)) return "9.2";
  }
  if (code === "11.1" || code === "11.3") {
    if (/\b(?:loop\w*|iterations?|repetition|selection|conditional|CASE|IF statements?)\b/i.test(prompt)) return "11.2";
    if (/\b(?:procedure|function|parameters?|subroutine|BYREF|BYVAL)\b/i.test(prompt)) return "11.3";
    if (/\b(?:FOR .{1,30} TO |ENDWHILE|ENDCASE|UNTIL|ENDIF)\b/i.test(answer)) return "11.2";
    return "11.1";
  }
  return renamed[code] || code;
}

function buildCurrentStudySections(base, index, checklists, review) {
  const active = current({ syllabusChecklists: checklists }).syllabusChecklists;
  const topics = studyTopics(active);
  const allowed = new Set(topics.map(t => t.key));
  const profiles = new Map();
  const updates = new Map();
  const legacy = buildStudySections(base, index, checklists, entry => {
    const { row, part, selected, profile, hold } = entry;
    if (row.syllabusId !== course || !["paper1", "paper2"].includes(row.paperKey)) {
      review?.(entry);
      return;
    }
    const prefix = course + ":" + row.paperKey + ":9618-";
    const links = new Map();
    function add(code, link) {
      const sectionKey = prefix + code;
      if (!allowed.has(sectionKey)) throw new Error("Invalid 9618 destination " + sectionKey);
      if (!links.has(sectionKey)) links.set(sectionKey, { ...link, sectionKey });
    }
    // Legacy codes can split across several current objectives. Only the
    // AI review whose QP/MS digest passed above can refine that translation.
    const item = supplement[part.questionId] || decisions[part.questionId];
    if (item && Object.hasOwn(item, "currentCodes") && selected.length && selected.every(link =>
      link.basis === "AI_PRELIMINARY" && link.reviewId === item.id && link.evidenceSha256 === item.sha256)) {
      const codes = item.currentCodes;
      if (!Array.isArray(codes) || !codes.length || new Set(codes).size !== codes.length ||
          !codes.every(code => typeof code === "string" && allowed.has(prefix + code))) {
        throw new Error("Invalid current study sections for " + part.questionId);
      }
      for (const code of codes) add(code, { ...selected[0], previousSectionKey: selected[0].sectionKey });
    } else {
      for (const link of selected) {
        add(currentCode(link.sectionKey.split("9618-").at(-1), part), {
          ...link, previousSectionKey: link.sectionKey
        });
      }
    }
    // Compression still counts towards 1.3. Keep the assessed application
    // discoverable from the streaming or utility notes without double scoring.
    if (row.paperKey === "paper1" && links.has(prefix + "1.3") && /\bcompress/i.test(part.prompt) &&
        !selected.some(link => link.basis === "HUMAN_CONFIRMED")) {
      const application = /\bstreaming\b/i.test(part.prompt) ? "2.1" : /\battachment\b/i.test(part.prompt) ? "5.1" : "";
      if (application) add(application, { scopeId: part.questionId, basis: "APPLICATION",
        pages: part.physicalPages, entryIds: part.markScheme.entryIds });
    }
    // A hold is only supplied after checking the stored QP/MS digest.
    if (!links.size && row.paperKey === "paper1" && Object.hasOwn(held, hold)) {
      add(held[hold], { scopeId: part.questionId, reviewId: item.id, evidenceSha256: item.sha256,
        basis: "SYLLABUS_2026", pages: part.physicalPages, entryIds: part.markScheme.entryIds });
    }
    const sectionKeys = [...links.keys()];
    const next = { ...profile, sectionKeys };
    if (profile.primarySectionKey || (hold && sectionKeys.length)) next.primarySectionKey = sectionKeys[0];
    profiles.set(part.questionId, next);
    updates.set(part.questionId, [...links.values()]);
    review?.({ ...entry, selected: [...links.values()], profile: next, hold: links.size ? undefined : hold });
  });

  // Preserve frozen root-only links separately from assessed parts.
  const records = legacy.records.map(row => {
    if (row.syllabusId !== course || !["paper1", "paper2"].includes(row.paperKey) || row.status === "WITHDRAWN") return row;
    const mappings = row.mappings.filter(link => !updates.has(link.scopeId));
    const parts = index.getQuestion(row.questionId).record.content.subQuestionStructure;
    for (const part of parts) mappings.push(...(updates.get(part.questionId) || []));
    return { ...row, mappings, status: mappings.length ? "MAPPED" : "UNMAPPED" };
  });
  const sections = Object.fromEntries(Object.entries(legacy.sections).filter(([key]) => !key.startsWith(course + ":")));
  const projected = sectionIndexProjection({ ...base, records: records.filter(r => r.syllabusId === course) });
  const studyScopeFor = id => profiles.get(id) || legacy.studyScopeFor(id);
  for (const [key, rows] of Object.entries(projected.sections)) {
    if (!allowed.has(key)) throw new Error("Unrecognised study section " + key);
    sections[key] = rows.map(row => {
      const profile = studyScopeFor(row.scopeId);
      return { ...row, primary: profile?.primarySectionKey === key, variantKey: profile?.variantKey || row.scopeId };
    });
  }
  return { records, sections, topics, studyScopeFor };
}

module.exports = { buildCurrentStudySections, currentCode };
