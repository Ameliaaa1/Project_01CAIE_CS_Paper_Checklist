// One curriculum used by both the browser and the section API. The original
// catalogue remains the input to the byte-verified Phase B projection.
// Cambridge 9618, 2026 syllabus v2, pp. 9–11, 14–31.
(function (root) {
  "use strict";

  const course = "caie-as-a-level-9618";
  const titles = {
    "1.1": "Data representation", "1.2": "Multimedia – graphics and sound", "1.3": "Compression",
    "2.1": "Networks including the internet",
    "3.1": "Computers and their components", "3.2": "Logic gates and logic circuits",
    "4.1": "Central processing unit (CPU) architecture", "4.2": "Assembly language", "4.3": "Bit manipulation",
    "5.1": "Operating systems", "5.2": "Language translators",
    "6.1": "Data security", "6.2": "Data integrity",
    "7.1": "Ethics and ownership",
    "8.1": "Database concepts", "8.2": "Database management systems (DBMS)", "8.3": "DDL and DML (SQL)",
    "9.1": "Computational thinking skills", "9.2": "Algorithms",
    "10.1": "Data types and records", "10.2": "Arrays", "10.3": "Files", "10.4": "Introduction to abstract data types",
    "11.1": "Programming basics", "11.2": "Constructs", "11.3": "Structured programming",
    "12.1": "Program development life cycle", "12.2": "Program design", "12.3": "Program testing and maintenance"
  };

  // Keyed by the original code. Split mixed checklists at item boundaries.
  const moves = {
    "1.1": ["1.1", "1.1", "1.1", "1.2", "1.2", "1.3"],
    "2.2": "2.1", "3.1": "4.1", "3.2": "4.2", "3.3": "3.1", "4.2": "4.1",
    "5.2": "5.1", "5.3": "5.2", "7.2": "7.1",
    "8.1": ["8.1", "8.1", "8.1", "8.1", "8.2"], "8.2": "8.3",
    "9.1": ["9.1", "9.1", "9.2", "12.2", "12.3"], "9.3": "12.3",
    "10.2": ["10.2", "10.2", "10.3", "10.3", "10.3"], "10.3": "10.4",
    "11.1": ["11.1", "11.2", "11.2", "11.2", "11.1"], "11.2": "11.3",
    "11.3": ["11.1", "11.1", "11.1", "9.2", "11.3"],
    "12.2": ["12.1", "12.3", "12.3", "12.2"]
  };
  const additions = {
    "2.1": ["Streaming: distinguish live and on-demand content and explain how buffering handles variable arrival rates.",
      "Shared Ethernet: trace carrier sensing, collision detection and random backoff."],
    "3.2": ["Gate symbols: recognise NOT, AND, OR, NAND, NOR and XOR and state when each outputs 1.",
      "Circuits: draw a gate diagram from a condition, expression or truth table.",
      "Truth tables: evaluate intermediate outputs for every input combination.",
      "Expressions: translate a circuit or truth table into a logic expression with clear grouping."],
    "4.3": ["Shifts: trace logical, arithmetic and cyclic shifts in a fixed-width register.",
      "Masks: use AND to test or clear bits, OR to set bits and XOR to toggle bits.",
      "Device control: read a status byte and update only the intended output bits."],
    "5.1": ["Program libraries: explain how to call a routine and weigh reuse, testing and DLL dependencies."],
    "5.2": ["IDE features: distinguish editing, code presentation, syntax checking and debugging tools."],
    "7.1": ["Artificial intelligence: explain a use of AI and its effects on individuals and society."],
    "8.2": ["Data dictionary: describe the stored definitions of tables, fields, constraints and relationships.",
      "Access and recovery: explain views, permissions, backup and restoration in a multi-user DBMS."],
    "10.2": ["Array processing: trace a linear search and a bubble sort using array bounds."],
    "12.2": ["Module interfaces: label data passed between modules on a structure chart."],
    "12.3": ["Maintenance types: distinguish corrective, adaptive and perfective changes."]
  };

  function current(data) {
    const original = data.syllabusChecklists[course];
    const papers = { ...original.papers };
    const progressKeys = new Map();
    for (const paper of ["paper1", "paper2"]) {
      const old = papers[paper];
      const buckets = new Map();
      for (const chapter of old) {
        for (const section of chapter.sections) {
          const code = section.code.slice(5);
          const to = moves[code] || code;
          if (Array.isArray(to) && to.length !== section.items.length) throw new Error("Checklist source changed " + code);
          section.items.forEach((item, i) => {
            const dest = Array.isArray(to) ? to[i] : to;
            if (!titles[dest]) throw new Error("Unknown syllabus section " + dest);
            if (!buckets.has(dest)) buckets.set(dest, []);
            buckets.get(dest).push(item);
            // Keep the original owner-scoped storage identity for unchanged wording.
            const base = course + ":" + paper + ":9618-";
            progressKeys.set(base + dest + "|" + item, base + code);
          });
        }
      }
      papers[paper] = old.map(chapter => ({
        ...chapter,
        sections: Object.entries(titles).filter(([code]) => code.split(".")[0] === String(chapter.chapter))
          .map(([code, title]) => ({ code: "9618-" + code, title,
            items: [...(buckets.get(code) || []), ...(additions[code] || [])] }))
      }));
    }
    return { ...data, progressKeys, asLevel9618Checklist: papers,
      syllabusChecklists: { ...data.syllabusChecklists, [course]: { ...original, papers } } };
  }
  if (typeof module === "object" && module.exports) module.exports = { current, titles };
  else root.PaperLensSyllabus = { current, titles };
})(globalThis);
