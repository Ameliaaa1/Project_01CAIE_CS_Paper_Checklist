"use strict";

const { createHash } = require("node:crypto");
const reviewedKeys = require("./objectiveAnswerKeys.json");

const digest = value => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const normalize = text => String(text).normalize("NFC").replace(/[‐‑‒–−]/gu, "-").replace(/[’‘]/gu, "'")
  .replace(/\s+/gu, " ").trim().toLowerCase();
const removeMarker = text => text.trim().replace(/^[•●▪◦−–-]\s+/u, "");

function objectiveType(item) {
  if (item.type === "arithmetic" && item.binaryWorksheet) return "binaryWorksheet";
  if (["choiceGroup", "matchingResponse", "bitGrid"].includes(item.type)) return item.type;
  return null;
}

function optionIndex(value, options) {
  const normalized = normalize(value);
  const exact = options.map(normalize).indexOf(normalized);
  if (exact !== -1) return exact;
  if (/^[a-z]$/.test(normalized) && options.every((option, index) =>
    new RegExp(`^${String.fromCharCode(65 + index)}[. )]\\s*\\S`).test(option))) {
    const index = normalized.charCodeAt(0) - 97;
    if (index < options.length) return index;
  }
  return -1;
}

function choicePolicy(control, citation, maxScore, reviewedChoice) {
  const limit = control.selectionLimit;
  const options = control.options?.map(option => option.text) || [];
  if (!Number.isInteger(limit) || limit < 1 || limit >= options.length ||
      maxScore !== limit || options.some(option => typeof option !== "string" || !option.trim()) ||
      new Set(options.map(normalize)).size !== options.length) return null;

  const lines = citation.text.split("\n").map(removeMarker).filter(Boolean);
  if (limit === 1 && /^1 mark for:$/i.test(lines[0])) lines.shift();
  if (limit > 1 && /^One mark for each (?:correct|correctly circled) [\p{L}-]+(?: [\p{L}-]+){0,2}[:.]?$/iu.test(lines[0])) lines.shift();
  const correct = reviewedChoice?.correct || lines.map(line => optionIndex(line, options));
  if (correct.length !== limit || correct.some(index => index < 0 || index >= options.length) || new Set(correct).size !== limit) {
    return null;
  }
  return {
    options, correct, limit, isCircled: control.selectionPresentation === "circle",
    quote: citation.text.trim(),
  };
}

function verifiedSource(record, evidence) {
  const scope = record.content.subQuestionStructure.find(item => item.questionId === evidence.scopeId);
  const ms = record.sourceReferences.markScheme;
  const sources = evidence.citations.filter(citation => citation.id.startsWith("MS:"));
  if (!scope || !ms || sources.length !== 1 || scope.markScheme?.entries?.length !== 1 ||
      scope.marks !== evidence.maxScore) return null;
  const [citation] = sources;
  const entry = scope.markScheme.entries[0];
  if (citation.id !== "MS:" + entry.id || citation.scopeId !== scope.questionId ||
      citation.fileHash !== ms.fileHash || citation.paperId !== ms.paperId || citation.url !== ms.url ||
      citation.text !== entry.answerText?.join("\n") || !citation.text.trim() ||
      !citation.pages?.length || citation.pages.some(page => !entry.sourcePages?.includes(page) || !ms.pages?.includes(page))) {
    return null;
  }
  return { citation, entry, scope };
}

function matchesReviewedSource(key, record, control, citation, entry) {
  const { scheme } = key;
  return record.sourceReferences.questionPaper.fileHash === key.questionPdfSha256 &&
    digest(control) === key.controlSha256 && citation.id === scheme.id && citation.fileHash === scheme.pdfSha256 &&
    citation.pages.length === 1 && citation.pages[0] === scheme.page && scheme.textSha256 === digest(citation.text) &&
    entry.parts?.length === 1 && entry.parts[0].page === scheme.page &&
    JSON.stringify(entry.parts[0].answerBbox) === JSON.stringify(scheme.bbox);
}

function activeTable(item, structures) {
  const node = structures.find(candidate => candidate.nodeId === item.nodeId);
  if (!node || node.responseAreaId || !Array.isArray(node.rows)) return true;
  return node.rows.some(row => {
    const cells = Array.isArray(row) ? row : row?.cells;
    return !Array.isArray(cells) || cells.some(cell => cell.editable);
  });
}

function uniqueParityPosition(control) {
  const { rows, selectableRows } = control;
  const odd = row => [...row].filter(bit => bit === "1").length % 2 === 1;
  const oddRows = rows.map((row, index) => odd(row) ? index + 1 : 0).filter(Boolean);
  const oddColumns = [...rows[0]].map((_, column) =>
    odd(rows.map(row => row[column]).join("")) ? column + 1 : 0).filter(Boolean);
  if (oddRows.length !== 1 || oddColumns.length !== 1 || oddRows[0] > selectableRows) return null;
  return [oddRows[0], oddColumns[0]];
}

// An answer line alone says nothing about the rubric. Only accept a single,
// source-bound result or an independently checkable three-point addition.
function writtenPolicy(record, items, { scope, citation, entry }) {
  const lines = items.filter(item => item.type === "response" && item.purpose !== "working_space");
  const qp = record.sourceReferences.questionPaper;
  if (!lines.length || !scope.prompt || entry.marks !== scope.marks ||
      items.some(item => !["heading", "text", "response"].includes(item.type)) ||
      lines.some(line => line.responseType !== "answer_line" ||
        !line.areaId?.startsWith(scope.questionId + "::") || (line.canonicalOwnerId && line.canonicalOwnerId !== scope.questionId) ||
        !scope.physicalPages?.includes(line.page) || !qp.pages.includes(line.page))) return null;
  const labels = lines.map(line => line.label?.trim()).filter(Boolean);
  const quote = citation.text.trim();
  const base = { citation, quote, scopeId: scope.questionId, maxScore: scope.marks };
  if (scope.marks === 3 && labels.length === 2 && /^Working$/i.test(lines[0].label) && /^Answer \(in binary\)$/i.test(labels[1])) {
    return additionPolicy(base, scope.prompt);
  }
  if (scope.marks !== 1 || items.indexOf(lines.at(-1)) - items.indexOf(lines[0]) !== lines.length - 1 ||
      labels.length && (labels.length !== 1 || labels[0] !== "Answer" || !lines[0].label) ||
      /\b(?:explain|describe|justify|show (?:your )?working)\b/i.test(scope.prompt) ||
      entry.parts?.some(part => part.blocks?.some(block => !["PARAGRAPH", "LIST"].includes(block.type)))) return null;

  // A spaced dash can be a bullet or a minus sign. Never guess which.
  const key = quote.replace(/^[•●▪◦]\s*/u, "").replace(/^[–−](?=\d)/u, "-");
  const hex = /\b(?:to|into|in|give the|write the|largest)\s+hexadecimal\b/i.test(scope.prompt);
  const bits = /^(?:[01]{4} *){2,4}$/.test(key) && /\b(?:binary|shift|BCD|complement)\b/i.test(scope.prompt);
  const format = hex && /^[\da-f]{1,8}$/i.test(key) ? "hex"
    : bits ? "binary" : /^-?(?:0|[1-9]\d{0,11})$/.test(key) ? "denary" : null;
  if (format) {
    const source = scope.prompt.match(/\bconvert\b.*\b(hexadecimal|binary)\b.*\b(?:to|into) denary\b/i)?.[1];
    const radix = format === "denary" && source && !/complement/i.test(scope.prompt)
      ? (source.toLowerCase() === "hexadecimal" ? 16 : 2) : null;
    const hint = radix
      ? "Start with the units on the right. Multiply each digit by its place value, using powers of " +
        radix + ", then add the products."
      : undefined;
    return { ...base, kind: "shortAnswer", format, key: key.replaceAll(" ", "").toUpperCase(), hint, radix };
  }
  // Only award a verbatim term. Other wording can still be reviewed by the coach.
  const term = removeMarker(quote);
  if (!/\b(?:name|identify|state|give|what)\b/i.test(scope.prompt) ||
      !/^[a-z][a-z-]{1,24}(?: [a-z-]{2,20}){0,2}$/i.test(term) ||
      /\b(?:why|reason|benefit|disadvantage|advantage|explanation)\b/i.test(scope.prompt) ||
      /\b(?:or|and|any|mark|marks|example|accept|allow)\b/i.test(term)) return null;
  return { ...base, kind: "shortAnswer", format: "term", key: term };
}

function additionPolicy(base, prompt) {
  const addition = prompt.match(/\badd the denary number (\d+) to the binary number ([01]{8})\b/i);
  if (!addition) return null;
  const [, denary, first] = addition;
  const second = Number(denary).toString(2).padStart(8, "0");
  const result = (parseInt(first, 2) + Number(denary)).toString(2).padStart(8, "0");
  const [rule, conversion, method, final, a, b, sum, carries, ...other] = base.quote.split("\n").map(line => normalize(removeMarker(line)));
  if (result.length !== 8 || !/^(?:1|one) mark per bullet point[.:]?$/.test(rule) || other.length ||
      conversion?.replaceAll(" ", "") !== "converting" + denary + "tobinary" + second ||
      method !== "method for addition" || final !== "final answer" ||
      a?.replaceAll(" ", "") !== first || b?.replaceAll(" ", "") !== "+" + second ||
      sum?.replaceAll(" ", "") !== result || !/^[01 ]+$/.test(carries) ||
      carries.replaceAll(" ", "").replaceAll("0", "") !== carriesFor([first, second]).replaceAll("0", "")) return null;
  return { ...base, kind: "conversionSum", denary, operands: [first, second], result,
    hint: "Convert the denary addend to eight bits. Start adding on the right and carry into the next column." };
}

function objectivePolicy(record, displayedFlow, evidence, structures = record.content.subQuestionStructure[0].semanticNodes || []) {
  if (evidence?.status !== "BOUND" || !Array.isArray(evidence.citations) ||
      !Number.isInteger(evidence.maxScore) || evidence.maxScore <= 0 || !Array.isArray(displayedFlow?.question)) return null;
  const { questionId } = record.identity;
  const forScope = displayedFlow.question.filter(item =>
    item.scope !== "sharedContext" && (item.leafId || item.canonicalOwnerId || questionId) === evidence.scopeId);
  const controls = forScope.filter(objectiveType);
  if (!controls.length) {
    const source = verifiedSource(record, evidence);
    return source && writtenPolicy(record, forScope, source);
  }
  if (controls.length !== 1 || forScope.some(item =>
    !controls.includes(item) &&
    (["inlineResponse", "code", "codeEditor", "drawingResponse", "kmapGrid", "kmapLoop"].includes(item.type) ||
      (item.type === "response" && item.purpose !== "working_space") ||
      (item.type === "table" && activeTable(item, structures))))) return null;

  const bound = verifiedSource(record, evidence);
  if (!bound) return null;
  const { citation, entry, scope } = bound;
  const [control] = controls;
  const kind = objectiveType(control);
  const qp = record.sourceReferences.questionPaper;
  if (!scope.physicalPages?.includes(control.page) || !qp.pages.includes(control.page)) return null;
  const base = { kind, citation, maxScore: evidence.maxScore, scopeId: evidence.scopeId };
  const key = reviewedKeys[evidence.scopeId];
  const reviewed = key?.kind === kind && matchesReviewedSource(key, record, control, citation, entry);
  if (kind === "choiceGroup") {
    const rule = choicePolicy(control, citation, evidence.maxScore, reviewed ? key : null);
    return rule ? { ...base, ...rule } : null;
  }
  if (!reviewed) return null;
  if (kind === "matchingResponse") {
    return { ...base, ...key, sides: control.sides.map(side => side.options.map(option => option.text.replace(/\s+/gu, " "))),
      limit: control.limit, limitSide: control.limitSide === "right" ? 1 : 0, quote: citation.text.trim() };
  }
  if (kind === "binaryWorksheet") {
    return { ...base, ...key, operands: control.binaryWorksheet.operands, quote: citation.text.trim() };
  }
  if (JSON.stringify(uniqueParityPosition(control)) !== JSON.stringify(key.target)) return null;
  return { ...base, ...key, rows: control.rows, selectableRows: control.selectableRows, quote: citation.text.trim() };
}

function gradeChoices(policy, lines) {
  const selected = lines.map(line => {
    const text = policy.isCircled ? line.match(/^Circled: (.+)$/u)?.[1] : line.match(/^(.+): ✓$/u)?.[1];
    return policy.options.map(normalize).indexOf(normalize(text || ""));
  });
  if (selected.length > policy.limit || selected.some(index => index < 0) ||
      new Set(selected).size !== selected.length) return null;
  const correct = selected.filter(index => policy.correct.includes(index));
  return {
    score: correct.length,
    awarded: correct.map(index => policy.options[index]),
    officialAnswer: policy.correct.map(index => policy.options[index]).join(" · "),
    missed: correct.length < policy.maxScore ? ["Check each selected option against the question’s instructions."] : [],
  };
}

function gradeMatching(policy, lines) {
  const selected = lines.map(line => {
    const pair = line.split(" -> ");
    return pair.length === 2 ? pair.map((value, side) => policy.sides[side].map(normalize).indexOf(normalize(value))) : [-1];
  });
  if (selected.some(pair => pair.length !== 2 || pair.includes(-1)) ||
      new Set(selected.map(JSON.stringify)).size !== selected.length) return null;
  if (Number.isInteger(policy.limit) && selected.some(pair =>
    selected.filter(other => other[policy.limitSide] === pair[policy.limitSide]).length > policy.limit)) return null;

  const boundPairs = new Set(policy.correct.map(pair => JSON.stringify(pair)));
  const exact = selected.filter(pair => boundPairs.has(JSON.stringify(pair)));
  let score;
  if (policy.groups) {
    const good = new Set(exact.map(pair => JSON.stringify(pair)));
    const wrong = selected.filter(pair => !boundPairs.has(JSON.stringify(pair)));
    if (policy.limit === null && wrong.some(pair => selected.filter(other =>
      other[policy.groupSide] === pair[policy.groupSide]).length > 1)) return null;
    score = policy.groups.filter(group => {
      const itemIndexes = new Set(group.map(index => policy.correct[index][policy.groupSide]));
      return group.every(index => good.has(JSON.stringify(policy.correct[index]))) &&
        wrong.every(pair => !itemIndexes.has(pair[policy.groupSide]));
    }).length;
  } else {
    if (policy.limit === null && selected.some(pair =>
      selected.filter(other => other[0] === pair[0]).length > 1)) return null;
    score = policy.scoreByCorrect[exact.length];
    if (!Number.isInteger(score)) return null;
  }
  return {
    score,
    awarded: exact.map(pair => policy.sides[0][pair[0]] + " → " + policy.sides[1][pair[1]]),
    officialAnswer: policy.correct.map(([left, right]) => policy.sides[0][left] + " → " + policy.sides[1][right]).join("\n"),
    missed: score < policy.maxScore ? ["Review the missing or incorrect connections against the official scheme."] : [],
  };
}

function carriesFor(operands) {
  const bits = [0];
  for (let index = 7; index >= 0; index--) {
    bits.unshift(Number(operands[0][index]) + Number(operands[1][index]) + bits[0] >= 2 ? 1 : 0);
  }
  return bits.join("");
}

// Supply exact arithmetic for the last step only. The model explains the method.
function workedExample(policy) {
  if (policy?.radix && /^\d+$/.test(policy.key)) {
    const { key, radix } = policy;
    const digits = [...Number(key).toString(radix)];
    const terms = digits.flatMap((value, index) => {
      const digit = parseInt(value, radix);
      const weight = radix ** (digits.length - index - 1);
      if (radix === 2) return digit ? [weight] : [];
      return [weight === 1 ? digit : digit + " × " + weight];
    });
    const letters = [...new Set(digits.filter(d => /[a-f]/.test(d)))];
    const values = letters.map(d => d.toUpperCase() + " = " + parseInt(d, 16)).join(", ");
    const formula = (values ? values + " → " : "") + terms.join(" + ") + " = " + key;
    if (terms.length > 1) return { kind: "text", text: formula };
  }
  // MS text extraction loses column spacing. Recompute from verified operands.
  if (!["conversionSum", "binaryWorksheet"].includes(policy?.kind)) return null;
  const [a, b] = policy.operands;
  if (![a, b].every(bits => /^[01]{8}$/.test(bits)) ||
      parseInt(a, 2) + parseInt(b, 2) !== parseInt(policy.result, 2)) return null;
  const carries = carriesFor(policy.operands).replaceAll("0", " ");
  const text = [" " + carries + "  carries", "  " + a, "+ " + b, " ---------", policy.result.padStart(10)].join("\n");
  return { kind: "code", text };
}

function gradeBinary(policy, lines) {
  const rows = new Map();
  for (const line of lines) {
    const match = line.match(/^(Binary result|Carry bits): ([01_](?:[ \t]*[01_]){0,8})$/u);
    if (!match || rows.has(match[1])) return null;
    rows.set(match[1], match[2].replace(/[ \t]/g, "").padStart(9, "_"));
  }
  const givenResult = rows.get("Binary result") || "_________";
  const working = rows.get("Carry bits");
  const expected = policy.result.padStart(9, "0");
  const expectedCarry = carriesFor(policy.operands);
  const leadingBit = givenResult[0];
  if (expected[0] === "0" && leadingBit === "1" && policy.mode === "nibbles") return null;
  if (working) {
    // The published rubric permits other ways of showing a correct method.
    // Only a complete matching carry pattern is unambiguously marked here.
    const shown = working[0] === "_" && expectedCarry[0] === "1" ? "1" + working.slice(1) : working;
    if (shown.replaceAll("_", "0") !== expectedCarry) return null;
  }
  const points = policy.mode === "nibbles" ? [
    ["Most significant nibble", givenResult.slice(1, 5) === expected.slice(1, 5)],
    ["Least significant nibble", givenResult.slice(5) === expected.slice(5)],
  ] : [["Binary result", givenResult.replace(/^_/, "0") === expected]];
  if (policy.overflowMark) points.push(["Overflow bit", leadingBit === "1"]);
  const finalAnswerCorrect = !working && points.every(([, earned]) => earned);
  points.push(["Binary addition working", Boolean(working)]);
  return {
    finalAnswerCorrect,
    score: points.filter(([, earned]) => earned).length,
    awarded: points.filter(([, earned]) => earned).map(([label]) => label),
    missed: points.filter(([, earned]) => !earned).map(([label]) => label === "Binary addition working"
      ? "Show your column addition, including the carries." : "Recheck the " + label.toLowerCase() + "."),
  };
}

function gradeBitGrid(policy, lines) {
  if (lines.length !== 1) return null;
  const match = lines[0].match(/^Data byte (\d+), column (\d+) from the left \(printed ([01])\): ✓$/u);
  if (!match) return null;
  const row = Number(match[1]);
  const col = Number(match[2]);
  if (row < 1 || row > policy.selectableRows || col < 1 || policy.rows[row - 1]?.[col - 1] !== match[3]) return null;
  const correct = row === policy.target[0] && col === policy.target[1];
  return {
    score: correct ? 1 : 0,
    awarded: correct ? [`Data byte ${row}, column ${col}`] : [],
    officialAnswer: `Data byte ${policy.target[0]}, column ${policy.target[1]} from the left`,
    missed: correct ? [] : ["Check the even parity for both the byte and the column."],
  };
}

function gradeShortAnswer({ key, format }, lines) {
  if (lines.length !== 1) return null;
  let value = lines[0].replace(/^Answer:\s*/i, "");
  if (format === "term") {
    if (normalize(value) !== normalize(key)) return null;
  } else if (format === "denary") {
    if (!/^[+−-]?\d{1,16}$/.test(value)) return null;
    value = String(BigInt(value.replace("−", "-")));
  } else {
    if (format === "hex") value = value.replace(/^0x/i, "").toUpperCase();
    if (!(format === "binary" ? /^[01 ]+$/ : /^[\dA-F ]+$/).test(value)) return null;
    value = value.replaceAll(" ", "");
    if (value.length !== key.length) return null;
  }
  const correct = format === "term" || value === key;
  return { score: Number(correct), awarded: correct ? [key] : [], missed: correct ? [] : [key], officialAnswer: key };
}

function gradeConversionSum(policy, lines) {
  const match = lines.filter(Boolean).join("\n").match(
    /^Working:\nAnswer \(in binary\): ([01 ]+)(?:\nBinary addend: ([01_]{1,8}))?(?:\nCarry bits: ([01_]{1,9}))?$/);
  if (!match) return null; // Free-form working needs a method review.
  const [, answer, addend, carries] = match;
  const bits = answer.replaceAll(" ", "");
  if (bits.length !== 8 || (addend && addend !== policy.operands[1]) ||
      (carries && (!addend || carries.padStart(9, "_").replaceAll("_", "0") !== carriesFor(policy.operands)))) return null;
  const awarded = [], missed = [];
  const correct = bits === policy.result;
  if (correct) awarded.push("Your final answer is " + bits + ".");
  else missed.push("Check your final eight bits.");
  if (addend) awarded.push("You converted " + policy.denary + " to " + addend + ".");
  else missed.push("Write " + policy.denary + " as " + policy.operands[1] + " in binary.");
  if (carries) awarded.push("You showed the carries for the addition.");
  else missed.push("Show how you added the bits, including the carries.");
  return { score: awarded.length, awarded, missed, finalAnswerCorrect: correct && !addend && !carries };
}

const graders = {
  shortAnswer: gradeShortAnswer, conversionSum: gradeConversionSum,
  choiceGroup: gradeChoices, matchingResponse: gradeMatching, binaryWorksheet: gradeBinary, bitGrid: gradeBitGrid,
};

function gradeObjectiveAnswer(policy, userAnswer, evidence) {
  if (!policy || evidence?.status !== "BOUND" || evidence.scopeId !== policy.scopeId || evidence.maxScore !== policy.maxScore ||
      !Array.isArray(evidence.citations) || !evidence.citations.includes(policy.citation) || typeof userAnswer !== "string" ||
      !userAnswer.trim() || userAnswer.length > 5000 || !policy.quote || !policy.citation.text.includes(policy.quote)) return null;
  const lines = userAnswer.trim().split(/\r?\n/u).map(line => line.trim());
  const result = graders[policy.kind]?.(policy, lines);
  if (!result || !Number.isInteger(result.score) || result.score < 0 || result.score > policy.maxScore) return null;
  const { score, awarded, missed } = result;
  const text = score === policy.maxScore ? "This answer matches the official marking criteria."
    : "Your entries were checked against the official marking criteria.";
  const { text: _citationText, ...reference } = policy.citation;
  return {
    status: "VERIFIED_SOURCE_REFERENCES", task: "grade", scopeId: policy.scopeId,
    gradingMode: "local_objective", quotaConsumed: false,
    text, score, maxScore: policy.maxScore, citations: [{ ...reference, quote: policy.quote }],
    grading: {
      score, maxScore: policy.maxScore, awardedPoints: awarded, missedPoints: missed,
      ...(result.officialAnswer && { officialAnswer: result.officialAnswer }),
      ...(result.finalAnswerCorrect && { finalAnswerCorrect: true })
    },
  };
}

module.exports = { objectivePolicy, gradeObjectiveAnswer, workedExample };
