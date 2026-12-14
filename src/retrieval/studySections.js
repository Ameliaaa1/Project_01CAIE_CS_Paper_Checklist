"use strict";

const { createHash } = require("node:crypto");
const supplement = require("./studySectionSupplement.json");
const { resolveEvidence } = require("./groundedQuestionReview");
const { evidenceDigest, removalNotice } = require("./scopeEvidence");
const { decisions } = require("./studySectionDecisions.json");
const { SHA256 } = require("./productionRagIndex");
const { sectionIndexProjection } = require("./questionSectionIndex");

// A pair requires both a distinctive phrase in the actual part's prompt and
// corroboration in its own mark scheme. Never infer a task from sibling parts,
// an introductory scenario alone, the number of marks or an answer in isolation.
// The codes below follow the site's Checklist, including its Paper 1 CPU split.
const rules = {
  "1.1": [
    [/binary|hexadecimal|denary|two s complement/, /hex|denary|binary|overflow|shift|[01]{4,}/]
  ],
  "1.2": [
    [/ascii|unicode|character code/, /character|code|ascii|unicode|bit/],
    [/image|audio|sound|pixel|sampl\w*/, /pixel\w*|resolution|sample\w*|bit depth|colour depth|khz|bit rate/]
  ],
  "1.3": [
    [/compression|compressed|compress/, /data|loss\w*|smaller|reduc\w*|size|repeat\w*|pattern\w*/],
    [/kibibyte\w*|mebibyte\w*|gibibyte\w*|tebibyte\w*|file size/, /bytes?|kib|mib|gib|1024|1000/]
  ],
  "2.1": [
    [/usb|transmit\w*|transmission|simplex|duplex/, /serial|parallel|duplex|simplex|one bit|data lines?/],
    [/data packets?|packet switching/, /header|trailer|router\w*|destination|address|packet\w*/]
  ],
  "2.2": [[/parity|checksum|arq|check digit|echo check/, /bits?|parity|even|odd|digit\w*|receiv\w*|block\w*|retransmi\w*|checksum/]],
  "2.3": [[/encrypt\w*|decrypt\w*/, /keys?|plain\w*|cipher\w*|decrypt\w*|scrambl\w*|unreadable/]],
  "3.1": [
    [/cpu|central processing unit|registers?|fetch (decode )?execute|microprocessor components/, /register\w*|alu|arithmetic|instructions?|accumulator|cir|mar|mdr|program counter|control unit|clock speed|cores?|cache/],
    [/embedded system\w*/, /dedicated|specific|single|task|memory|processor/]
  ],
  "3.2": [
    [/input device\w*|output device\w*|sensor\w*|3d printer|inkjet|laser printer|touch screen|touchscreen|lcd|led|scanner\w*|microphone\w*/, /input|output|sensor\w*|screen|light|laser|layers?|ink|toner|electri\w*|pixel\w*|temperature|pressure|motion/]
  ],
  "3.3": [[/ram|rom|ssd|hdd|optical storage|magnetic storage|storage (device\w*|media)|solid state/, /volatile|non volatile|data|memory|magnetic|optical|disk|disc|storage|read|write|access/]],
  "3.4": [[/router\w*|ip address\w*|mac address\w*|network interface|nic/, /network\w*|device\w*|packet\w*|addresses|address|manufacturer|router\w*/]],
  "4.1": [[/operating system\w*|system software|interrupt\w*|utility software|device driver\w*/, /hardware|memory|software|program\w*|interrupt\w*|processor|cpu|devices?|user interface|file\w*/]],
  "4.2": [[/compiler\w*|interpreter\w*|translat\w* program|assembly language|high level language\w*|low level language\w*|ide/, /compiler\w*|interpreter\w*|machine code|translat\w*|source code|debug\w*|assembler\w*|error\w*|instruction\w*/]],
  "5.1": [[/browser\w*|www|world wide web|internet|cookies?|url|http\w*|dns/, /internet|browser\w*|address\w*|web\w*|server\w*|cookie\w*|protocol\w*|domain name/]],
  "5.2": [[/blockchain|cryptocurrenc\w*|digital currenc\w*/, /ledger|block\w*|transaction\w*|central\w*|encrypt\w*|digital/]],
  "5.3": [[/malware|phishing|pharming|virus\w*|hacking|ransomware|firewall|brute force|spyware|cyber\w*|security threat\w*|denial of service|social engineering/, /user\w*|access|data|password\w*|attack\w*|network|software|email\w*|web\w*|malware|hack\w*|traffic/]],
  "6.1": [[/automatic\w*|automated|control\w*|microprocessor/, /sensors?/, /sensor\w*|microprocessor|automated system/]],
  "6.2": [[/robots?|robotics/, /mechanical|programmable|human|electrical|workers?|dangerous|maintenance|robots?/]],
  "6.3": [[/artificial intelligence|expert system\w*|machine learning|ai/, /learn\w*|intelligen\w*|reason\w*|knowledge|rules?|training|inference|data/]],
  "7.1": [[/structure chart|structure diagrams?|decomposition|program development|development life cycle/, /modules?|sub\w*|task\w*|decompos\w*|design|development/]],
  "7.2": [[/validation|verification|test data|testing|range check|type check|presence check|length check/, /valid\w*|verif\w*|checks?|extreme|abnormal|boundary|invalid|normal|double entry/]],
  "7.3": [[/pseudocode|algorithm|trace table/, /pseudocode|syntax|logic error\w*|trace table|loop\w*|initialis\w*|output\w*|input\w*/]],
  "8.1": [[/data types?|variables?|constants?|iteration|selection|assignment|conditional statement\w*|programming construct\w*|procedure\w*|function\w*/, /integer|boolean|char|string|real|constant|variable|loop|iteration|assignment|selection|parameter\w*|return/]],
  "8.2": [[/arrays?/, /array\w*|indices|index|subscript|elements?/]],
  "8.3": [[/file handling|files?|readfile|writefile/, /text file|openfile|readfile|writefile|closefile|open the file|end of file/]],
  "9": [[/database\w*|sql|query by example|query design|primary key|foreign key|database query|query to|data type for each field/, /table|field\w*|key|record\w*|query|criteria|select|unique|data type/]],
  "10": [[/logic (?:gate\w*|statement\w*|expression\w*|circuit\w*)|truth table\w*|boolean expression\w*/, /logic|gates?|connections?|output|truth table|correct (?:line|row|column)|nand|xor|nor/]],

  "9618-1.1": [[/binary|hexadecimal|denary|bcd|two s complement|ascii|unicode/, /binary|hexadecimal|denary|bcd|ascii|unicode|[01]{4,}|character set/]],
  "9618-1.2": [[/graphic\w*|bitmap\w*|pixel\w*|image|sound|sampling|audio/, /vector|graphic\w*|pixels?|colour|resolution|samples?|bit depth|image|bitmap\w*|frequency|khz|1024/]],
  "9618-1.3": [[/compress\w*|run length/, /data|repeated|loss\w*|reduc\w*|file size|storage|bandwidth|time/]],
  "9618-2.1": [[/networks?|ethernet|lan|wan|switches|routers?|ip address\w*|client server|peer to peer|topolog\w*|thin client\w*|thick client\w*|mac address\w*/, /address\w*|network\w*|server\w*|client\w*|device\w*|nodes?|cables?|packet\w*|router\w*|switch\w*|hub\w*|wireless|wi fi|wired|bandwidth/]],
  "9618-2.2": [[/internet|www|url|domain name\w*|dns|web browser\w*|web server\w*|world wide web|http\w*|isp/, /dns|domain\w*|url|web\w*|browser\w*|ip address\w*|internet|protocol\w*|http\w*|html|service provider/]],
  "9618-3.1": [
    [/fetch (?:decode )?execute|f e cycle|processor s instruction set|instruction set of a processor|stages of the fetch/, /instructions?|registers?|fetch|cpu|program counter|interrupt|arithmetic/],
    [/interrupt\w*/, /interrupt register|priority|interrupt service routine|isr|interrupt flag|register contents/]
  ],
  "9618-3.2": [[/accumulator|opcode\w*|addressing|assembly|instruction set|acc/, /acc|assembly|opcode|operand|indirect|immediate|indexed|addressing|ldd|ldm|ldx|xor|instruction address/]],
  "9618-3.3": [[/ssd|hdd|input device\w*|output device\w*|optical|magnetic|storage device\w*|solid state|printer\w*|sensor\w*|actuator\w*|touch screen|touchscreen/, /storage|cache|memory|magnetic|optical|disk|disc|printer\w*|sensor\w*|actuator\w*|laser|light|pressure/]],
  "9618-4.1": [[/bus\w*|register\w*|program counter|von neumann|cpu|processor/, /control bus|data bus|address bus|mar|mdr|accumulator|register transfer|program counter|control unit|alu/]],
  "9618-4.2": [[/cache memory|clock speed|number of cores|ghz cores|word length|processor performance/, /performance|cache|core\w*|clock|cpu|processor|cycle\w*|memory access/]],
  "9618-5.1": [[/operating system\w*|interrupt\w*/, /memory management|operating system|user interface|task\w*|software interrupt|hardware interrupt|process management|file management|user management/]],
  "9618-5.2": [[/utilit\w*|defragment\w*|backup software/, /utility|defragment\w*|backup|compression|disk|file\w*|virus/]],
  "9618-5.3": [[/interpreter\w*|assembler\w*|compiler\w*|translat\w* language/, /source|object code|executable|compiler\w*|assembler|interpreter|machine code|translate\w*|error\w*/]],
  "9618-6.1": [[/data security|access control|unauthorised|encryption|protect\w*|firewall\w*|hack\w*|authenticat\w*/, /encryption|password\w*|unauthorised|access|malware|virus|firewall|authentication|biometric\w*|hack\w*/]],
  "9618-6.2": [[/validation|verification|data integrity|parity|check digit|checksum|data protection|privacy/, /verif\w*|valid\w*|data protection|personal data|consent|check\w*|parity|bits?|accuracy|accurate/]],
  "9618-7.1": [[/ethic\w*|professional bod\w*/, /ethic\w*|professional|conduct|manager|standards?|rules?|reputation|team members|employer|principles?/]],
  "9618-7.2": [[/licen[cs]\w*|copyright|intellectual property|open source|proprietary software/, /licen[cs]\w*|copyright|permission|owner\w*|royalt\w*|source code|software|legal|law/]],
  "9618-8.1": [[/database\w*|normal form\w*|entity relationship|relational|primary key|foreign key|normalisation|data dictionary/, /database|keys?|relations?\w*|normal form|normalis\w*|redundan\w*|entit\w*|tables?|fields?|attribute\w*/]],
  "9618-8.2": [[/sql|structured query|database query|query to|sql query/, /select|alter table|order by|where|create table|insert into|update|group by|sql/]],

  "9618-9.1": [[/computational thinking|abstraction|decompos\w*|structure chart\w*|stepwise refinement/, /detail\w*|abstraction|decompos\w*|module\w*|refinement|problem\w*|sub\w*|process\w*|component\w*/]],
  "9618-9.2": [[/linear search|binary search|sorting|bubble sort|search algorithm|maximum value|minimum value|largest value|smallest value/, /search\w*|sort\w*|swapp?\w*|compar\w*|maximum|minimum|largest|smallest|loop\w*/]],
  "9618-9.3": [[/validation|test data|test cases?|test plan|testing|trace table\w*|syntax error\w*|logic error\w*|run time error\w*|error\w* in the (?:code|pseudocode)/, /validation|tests?|data|normal|boundary|abnormal|extreme|invalid|correct|valid|logic|syntax|error\w*|run time|expected|row\w*|column\w*|zones?/]],
  "9618-10.1": [[/data types?|record types?|composite data|record structure\w*|declare (?:a |the )?record/, /integer|boolean|real|char|string|date|composite|enumerated|record|endtype|data types?/]],
  "9618-10.2": [
    [/arrays?/, /array\w*|index|indices|elements?|subscript\w*|dimension\w*/],
    [/files?|readfile|writefile|openfile|closefile/, /file\w*|readfile|writefile|openfile|closefile|eof|retained/]
  ],
  "9618-10.3": [[/stack\w*|queue\w*|linked list\w*|abstract data type\w*|adt/, /stack\w*|queue\w*|pointer\w*|nodes?|adt|push|pop|fifo|lifo|enqueue|dequeue|linked list/]],
  "9618-11.1": [[/selection|assignment|iteration|loop\w*|programming construct\w*|case statement\w*|arithmetic operator\w*|relational operator\w*|boolean expression\w*/, /loop\w*|selection|assignment|iteration|while|repeat|if|case|for loop|operator\w*|boolean/]],
  "9618-11.2": [[/function\w*|procedure\w*|parameters?|subroutine\w*|local variables?|global variables?|byref|byval/, /procedure|endfunction|parameter\w*|return\w*|local variable\w*|global variable\w*|by value|by reference|byref|byval/]],
  "9618-11.3": [
    [/pseudocode expressions?/, /asc|mid|str to num|num to str|int|length|left|right|chr/],
    [/(?:write|complete|amend|modify) (?:the |in )?pseudocode/, /initialis\w*|initializ\w*|loop\w*|input|output|endif|endwhile|endfor|until|substring/],
    [/(?:write|implement|amend|complete) (?:the |a )?(?:string function|function mid|function substring)/, /substring|length\w*|left \w+|right \w+|mid \w+/]
  ],
  "9618-12.1": [[/life cycle\w*|waterfall|agile|iterative development|maintenance|program development|software development/, /life cycle|waterfall|iterative|test\w*|stages?|design|maintenance|documentation|requirements?|language|development/]],
  "9618-12.2": [[/programming (?:paradigm|language)\w*|declarative|object oriented|ide|integrated development environment|event driven/, /programming|paradigm\w*|declarative|object oriented|event driven|ide|language\w*|debug\w*|breakpoint\w*|error\w*|editor|procedural/]],

  "9618-13.1": [[/user defined|data types?|composite|enumerated|set type|record type/, /endtype|integer|real|string|char|boolean|declare|record|composite|enumerat\w*|set of|type/]],
  "9618-13.2": [[/sequential|serial file\w*|random access file\w*|hash\w*|file organisation|file organisation\w*|indexed sequential/, /hash\w*|key\w*|record\w*|file\w*|collisions?|overflow|sequential|index\w*|address\w*/]],
  "9618-13.3": [[/floating point|mantissa|exponent|normalised/, /exponent|mantissa|normalis\w*|overflow|underflow|[01]{4,}|binary point/]],
  "9618-14.1": [[/protocol\w*|tcp|ip suite|application layer|transport layer|network layer/, /transport|network|internet|application|protocol\w*|layer\w*|packet\w*|tcp|http|ftp|smtp/]],
  "9618-14.2": [[/packet\w*|circuit switching/, /packets?|routing|switching|path|route\w*|header|router\w*|circuit\w*/]],
  "9618-15.1": [[/risc|cisc|pipelining|parallel processing|virtual machine\w*|processors?|multicore/, /pipeline\w*|register\w*|processor\w*|cores?|simd|mimd|sisd|misd|instruction\w*|virtual machine\w*|operating system|processing/]],
  "9618-15.2": [[/k map\w*|sum of products?|boolean expression\w*|logic expression\w*|logic circuit\w*|flip flop\w*|logic gates?|simplif\w* expression/, /loop\w*|groups?|marks? for (?:each|correct)|k map|boolean|output|gate\w*|circuit|logic|nand|nor|xor/]],
  "9618-16.1": [[/operating system\w*|scheduling|process\w* states?|interrupt\w*|round robin|paging|segmentation|kernel|multitask\w*/, /state\w*|process\w*|memory|tasks?|interrupt\w*|running|page\w*|segment\w*|schedule\w*|job\w*/]],
  "9618-16.2": [[/compiler\w*|reverse polish|rpn|postfix|infix|bnf|syntax diagram\w*|syntax analysis|lexical analys\w*|code optimisation/, /compiler\w*|analys\w*|token\w*|code|translation|symbol\w*|operator\w*|expression\w*|syntax|rpn|grammar/]],
  "9618-17.1": [[/encrypt\w*|decrypt\w*|digital signature\w*|digital certificate\w*|quantum cryptography|ssl|tls/, /encrypt\w*|decrypt\w*|keys?|certificate\w*|signature\w*|hash\w*|secure|privacy|intercept\w*|authentication/]],
  "9618-18.1": [[/deep learning|artificial intelligence|machine learning|neural network\w*|heuristic\w*|dijkstra\w*|graph\w*|shortest path/, /learning|training|data|network\w*|neurons?|graphs?|edges?|nodes?|distance\w*|route\w*|cost|path/]],
  "9618-19.1": [[/binary tree\w*|linked list\w*|stack\w*|queue\w*|search\w* algorithm\w*|sort\w* algorithm\w*|binary search|bubble sort|insertion sort|push|enqueue|dequeue/, /pointer\w*|nodes?|values?|stack|queue|list\w*|search\w*|sort\w*|indices|loop\w*|index|push|pop|compar\w*|swap\w*/]],
  "9618-19.2": [[/recursion|recursive|recursively/, /recursion|recursive|recursively|iterations?|base case|terminat\w*|stack\w*|stopping|itself|calls?|returns?/]],
  "9618-20.1": [[/paradigm\w*|declarative|facts?|rules?|oop|object oriented|object\w* of type|class\w*|inheritance|constructor\w*|subclass\w*|method\w*|polymorphism|encapsulation/, /class\w*|method\w*|constructor\w*|attribute\w*|parameter\w*|inherit\w*|procedur\w*|object\w*|facts?|rules?|query|queries|declarative|return\w*|paradigm\w*|public|private/]],
  "9618-20.2": [[/text files?|random files?|open\w* (?:a |the )?file|read\w* (?:from |in )?(?:a |the )?file|exception\w*|try catch/, /exception\w*|catch|try|except|open file|(?:read|open|write|append|close) (?:from |to )?(?:a |the )?(?:text )?file|readfile|writefile|openfile|closefile/]]
};

const bounded = pattern => new RegExp("\\b(?:" + pattern.source + ")\\b");
for (const [code, conditions] of Object.entries(rules)) {
  rules[code] = conditions.map(row => row.map(bounded));
}
const words = text => String(text || "").normalize("NFKC").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
const digest = value => createHash("sha256").update(value).digest("hex");

function checkedScope(record, scope, repeatedTotal = false) {
  const { questionPaper: qp, markScheme: ms } = record.sourceReferences;
  const { questionId, paperId } = record.identity;
  const part = scope.markScheme;
  const within = (pages, paper) => Array.isArray(pages) && pages.length &&
    pages.every((page, i) => Number.isSafeInteger(page) && page > (pages[i - 1] || 0) && paper.pages?.includes(page));
  return !!(scope.prompt?.trim() && (scope.questionId === questionId || scope.questionId.startsWith(questionId + "-")) &&
    SHA256.test(qp?.fileHash) && SHA256.test(ms?.fileHash) && qp.paperId === paperId &&
    ms.paperId === paperId.replace(/-QP$/, "-MS") && within(scope.physicalPages, qp) &&
    part?.status === "MAPPED" && part.questionId === scope.questionId && part.marks === scope.marks && scope.marks > 0 &&
    part.entries?.length && part.entries.length === part.entryIds?.length &&
    part.entries.every((entry, i) => entry.id && entry.id === part.entryIds[i] && entry.assessmentStatus === "ASSESSED" &&
      within(entry.sourcePages, ms) && Array.isArray(entry.answerText)) &&
    (part.entries.reduce((sum, entry) => sum + entry.marks, 0) === scope.marks ||
      (repeatedTotal && part.entries.length > 1 && part.entries.every((entry, i) =>
        entry.marks === scope.marks && entry.sourcePages.length === 1 &&
        entry.sourcePages[0] === part.entries[0].sourcePages[0] + i))));
}

function collectEvidence(record, scope, curriculum) {
  if (!checkedScope(record, scope)) return [];
  // A matching grid includes every distractor in the flattened prompt.
  // Classify the tested concept from its instruction, never from the options.
  // Printed identifiers and quoted output literals are not task words.
  const prompt = words(scope.prompt.replace(/"[^"\n]*"|‘[^’\n]*’|“[^”\n]*”|\B'[^'\n]*'/g, " ")).split(/\b(?:draw|put) (?:one |a )?line(?:s)? (?:from|to|between)\b/)[0];
  const answers = scope.markScheme.entries.map(entry => ({ entry, text: words(entry.answerText.join(" ")) }));
  const hits = [];
  for (const { key, code } of curriculum) {
    for (const [intent, corroboration, required] of rules[code] || []) {
      const cue = prompt.match(intent)?.[0];
      if (!cue || (required && !required.test(prompt))) continue;
      const answer = answers.find(item => corroboration.test(item.text));
      if (!answer) continue;
      hits.push({
        sectionKey: key, scopeId: scope.questionId, cue,
        basis: "PART_PROMPT_AND_SCHEME",
        scopePromptSha256: digest(scope.prompt),
        pages: scope.physicalPages,
        markScheme: {
          entryId: answer.entry.id, pages: answer.entry.sourcePages,
          cue: answer.text.match(corroboration)[0],
          sha256: digest(JSON.stringify(answer.entry.answerText)),
        }
      });
      break;
    }
  }
  return hits;
}

// Blank split prompts require the same bound group instruction and local
// label as grading. Never let an MS answer stand in for the question.
function supplementalDecision(record, part, curriculum, topics) {
  const item = supplement[part.questionId];
  if (!item) return null;
  let prompt = part.prompt;
  if (!prompt?.trim()) {
    const evidence = resolveEvidence(record, part.questionId, "grade");
    if (evidence.status !== "BOUND") return null;
    prompt = evidence.citations.find(ref => ref.id === "QP" && ref.scopeId === part.questionId)?.text;
  }
  // Some continuation sheets repeat the whole-question total on each
  // page. Accept only explicitly reviewed, digest-bound runs here. This
  // never changes the rule matcher, the marks, or the grading evidence.
  if (!checkedScope(record, { ...part, prompt }, item.repeatedTotal === true)) return null;
  const sha256 = evidenceDigest(record, part, prompt);
  if (sha256 !== item.sha256) return null;
  // A human-approved syllabus rule, not 63 individual manual reviews.
  // The evidence digest above pins the original P1 prompt, pages and MS.
  if (item.policy === "0478_LEGACY_LOGIC") {
    const target = topics.find(topic => topic.key === "caie-igcse-0478:paper2:10");
    if (!target || record.identity.syllabusId !== target.syllabusId ||
        record.identity.component[0] !== "1" || !curriculum.length) return null;
    return { keys: [target.key], source: "HUMAN_POLICY", id: item.id, sha256, target };
  }
  if (item.hold) return { hold: item.hold };
  if (!Array.isArray(item.codes) || !item.codes.length) return null;
  const keys = item.codes.map(code => curriculum.find(topic => topic.code === code)?.key);
  return { keys, source: "AI_PRELIMINARY", id: item.id, sha256 };
}

function reviewedSections(part, curriculum, decision) {
  const sha256 = decision.sha256;
  const { keys, source, id } = decision;
  if (!["HUMAN_CONFIRMED", "AI_PRELIMINARY", "HUMAN_POLICY"].includes(source) ||
      !Array.isArray(keys) || new Set(keys).size !== keys.length ||
      !keys.every(key => curriculum.some(topic => topic.key === key))) return [];
  return keys.map(sectionKey => ({
    sectionKey, scopeId: part.questionId, basis: source, reviewId: id,
    evidenceSha256: sha256, pages: part.physicalPages, entryIds: part.markScheme.entryIds
  }));
}

// The fingerprint only groups identical prompts within the same season,
// paper, question and subpart. Preserve distinctions such as + versus -.
function variantKey(scope) {
  const prompt = (scope.prompt || "").trim().replace(/\s+/g, " ");
  if (prompt.length < 24) return scope.questionId;
  const family = scope.questionId.replace(/(-QP-[1-4])[1-3](-Q)/, "$1$2");
  const context = (scope.context || "").trim().replace(/\s+/g, " ");
  return family + ":" + digest(JSON.stringify([scope.marks, context, prompt])).slice(0, 24);
}

function studyTopics(checklists) {
  return Object.entries(checklists).flatMap(([syllabusId, syllabus]) =>
    Object.entries(syllabus.papers).flatMap(([paper, chapters]) =>
      chapters.flatMap(chapter => chapter.sections.map(({ code, title }) => ({
        code, title, syllabusId, paperNumber: Number(paper.slice(-1)),
        syllabusCode: syllabusId.split("-").at(-1), key: [syllabusId, paper, code].join(":")
      })))));
}

// Called only after re-creating and comparing the entire SHA-bound Phase B
// projection. Additions are transient. No writes to the release or RAG index.
function buildStudySections(sectionIndex, index, checklists, onReview) {
  const topics = studyTopics(checklists);
  const byScope = new Map();
  const transferred = new Map();
  const records = sectionIndex.records.map(row => {
    if (row.status === "WITHDRAWN") return row;
    const question = index.getQuestion(row.questionId);
    if (question.withdrawn && question.record.identity.questionId === row.questionId && removalNotice(question.record)) {
      return { ...row, status: "WITHDRAWN", mappings: [] };
    }
    if (question.withdrawn || question.record.identity.questionId !== row.questionId) {
      throw new Error("Inconsistent study section identity: " + row.questionId);
    }
    const { record } = question;
    const [root, ...parts] = record.content.subQuestionStructure;
    const curriculum = topics.filter(topic => topic.syllabusId === row.syllabusId &&
      String(topic.paperNumber) === record.identity.component[0]);
    const mappings = row.mappings.slice();
    for (const part of parts.length ? parts : [root]) {
      const original = row.mappings.filter(entry => entry.scopeId === part.questionId);
      const candidates = collectEvidence(record, part, curriculum);
      const selected = original.slice();
      const extra = !original.length && !candidates.length ? supplementalDecision(record, part, curriculum, topics) : null;
      if (extra?.keys) {
        const links = reviewedSections(part, extra.target ? [extra.target] : curriculum, extra);
        if (extra.target && links.length) {
          const transfers = transferred.get(row.questionId) || [];
          transfers.push(...links);
          transferred.set(row.questionId, transfers);
        }
        selected.push(...links);
      } else if (!original.length && candidates.length > 1 && Object.hasOwn(decisions, part.questionId)) {
        const decision = decisions[part.questionId];
        if (decision.sha256 === evidenceDigest(record, part)) selected.push(...reviewedSections(part, curriculum, decision));
      } else if (candidates.length === 1) {
        if (!original.some(item => item.sectionKey === candidates[0].sectionKey)) selected.push(candidates[0]);
      } else if (candidates.length === 2) {
        // Writing pseudocode often implements a more specific skill, e.g. a
        // file operation. Keep both, counting the specific target just once.
        const generic = candidates.find(item => item.sectionKey.endsWith(":9618-11.3") || item.sectionKey.endsWith(":7.3"));
        if (generic) {
          const specific = candidates.find(item => item !== generic);
          const stringTask = /\b(?:substring|mid|concatenation)\b/.test(words(part.prompt));
          for (const entry of stringTask ? [generic, specific] : [specific, generic]) {
            if (!selected.some(item => item.sectionKey === entry.sectionKey)) selected.push(entry);
          }
        }
      }
      if (!extra?.target) mappings.push(...selected.slice(original.length));
      const sectionKeys = selected.map(item => item.sectionKey);
      const profile = { sectionKeys, variantKey: variantKey(part) };
      if (sectionKeys.length && (extra?.keys || checkedScope(record, part))) profile.primarySectionKey = sectionKeys[0];
      byScope.set(part.questionId, profile);
      onReview?.({ row, part, hold: extra?.hold, original, candidates, selected, profile, sourceReferences: record.sourceReferences });
    }
    return { ...row, status: mappings.length ? "MAPPED" : "UNMAPPED", mappings };
  });
  const { sections } = sectionIndexProjection({ ...sectionIndex, records });
  // Validate both projections independently. Never relax the frozen
  // same-paper validator or change the component used to open the PDF.
  if (transferred.size) {
    const targets = records.filter(row => transferred.has(row.questionId)).map(row => ({
      ...row, status: "MAPPED", paperKey: "paper2", mappings: transferred.get(row.questionId)
    }));
    const projected = sectionIndexProjection({ ...sectionIndex, records: targets });
    for (const [key, rows] of Object.entries(projected.sections)) {
      (sections[key] ??= []).push(...rows.map(row => ({ ...row, studyPaperNumber: 2 })));
    }
    for (const row of records) {
      if (!transferred.has(row.questionId)) continue;
      row.status = "MAPPED";
      row.mappings.push(...transferred.get(row.questionId));
    }
  }
  for (const [key, rows] of Object.entries(sections)) {
    for (const item of rows) {
      const profile = byScope.get(item.scopeId);
      item.primary = profile?.primarySectionKey === key;
      item.variantKey = profile?.variantKey || item.scopeId;
    }
  }
  return { records, topics, sections, studyScopeFor: scopeId => byScope.get(scopeId) };
}

module.exports = { buildStudySections, studyTopics, collectEvidence, variantKey };
