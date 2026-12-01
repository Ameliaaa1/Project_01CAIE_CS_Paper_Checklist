function validateMarksConsistency({ printedMarks, children = [] } = {}) {
  const childMarks = children.map((child) => integerOrNull(child.marks ?? child.parserMarks));
  const printed = integerOrNull(printedMarks);
  const childMarksTotal = childMarks.every(Number.isInteger) ? childMarks.reduce((sum, marks) => sum + marks, 0) : null;
  return {
    printedMarks: printed,
    childMarksTotal,
    marksValid: printed !== null && childMarksTotal !== null && printed === childMarksTotal,
    missingChildMarkIds: children.filter((_, index) => childMarks[index] === null).map((child) => child.id || child.childId || null).filter(Boolean)
  };
}

function classifyMarkSchemeMapping({ entries = [], expected = false, brokenReferences = [] } = {}) {
  if (brokenReferences.length) return { status: "BROKEN", blocking: true, brokenReferences: [...brokenReferences] };
  if (!entries.length) return { status: "NO_MAPPING_PRESENT", blocking: false, expected };
  return { status: "PRESENT", blocking: false, entryCount: entries.length };
}

function countBasedValidation({ parentOwnershipFailures = 0, marksMismatch = 0, markSchemeContractFailures = 0 } = {}) {
  const blockingIssues = Number(parentOwnershipFailures) + Number(marksMismatch) + Number(markSchemeContractFailures);
  return {
    conflictCount: Number(parentOwnershipFailures),
    missingCount: 0,
    semanticFailureCount: 0,
    validation: { passed: blockingIssues === 0, blockingIssues }
  };
}

function integerOrNull(value) {
  return value !== null && value !== undefined && Number.isInteger(Number(value)) ? Number(value) : null;
}

module.exports = { classifyMarkSchemeMapping, countBasedValidation, validateMarksConsistency };
