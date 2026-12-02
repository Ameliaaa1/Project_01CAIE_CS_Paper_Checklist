from collections import Counter
from hashlib import sha256
from pathlib import Path
import argparse
import json

parser = argparse.ArgumentParser()
parser.add_argument("phase", choices=["before", "after"])
parser.add_argument("root", type=Path)
parser.add_argument("validation", type=Path)
parser.add_argument("candidate", type=Path)
parser.add_argument("output", type=Path)
parser.add_argument("reports", type=Path)
args = parser.parse_args()

def digest(path):
    digest = sha256()
    with path.open("rb") as stream:
        for block in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(block)
    return digest.hexdigest()

sources = {name: args.reports / f"{name}.json"
           for name in ("geometry", "symbol-fonts", "boundary", "pseudocode", "figures")}
reports = {name: json.loads(path.read_text()) for name, path in sources.items()}
by_children = Counter()
with args.candidate.open() as stream:
    for line in stream:
        if not line.startswith('{"contractName"'):
            continue
        entry = json.loads(line.rstrip(",\n"))
        by_children[len(entry.get("children", []))] += 1
root = args.root
report = json.loads(args.validation.read_text())
entries = sum(by_children.values())
questions = {entry["questionId"] for p in report["records"] for entry in p["questions"]}
assert len(report["records"]) == 216
assert len(questions) == entries == 1690
assert reports["geometry"]["counts"]["nativeGeometryPapers"] == 216
assert reports["symbol-fonts"]["scannedPaperCount"] == 216
assert reports["boundary"]["coverage"]["nativeVerifiedPapers"] == 216
assert reports["boundary"]["scopeStatus"] == "COMPLETE", reports["boundary"]["coverage"]
assert reports["pseudocode"]["coverage"]["totalPapers"] == 216
assert reports["pseudocode"]["coverage"]["totalQuestions"] == 1690
assert reports["boundary"]["candidateIndexSha256"] == reports["figures"]["scope"]["candidateIndexSha256"] == digest(args.candidate)
assert reports["figures"]["scope"]["sourceCount"] == 216
assert reports["figures"]["scope"]["leafCount"] == sum(max(1, children) * count for children, count in by_children.items())
result = {
    "artifactId": "PAPERLENS_HUMAN_GATE_1_R2_CORPUS_AUDIT_" + args.phase.upper(),
    "schemaVersion": 1,
    "status": "OBSERVED_BASELINE" if args.phase == "before" else "OBSERVED_AFTER",
    "reviewAuthority": "HUMAN_GATE_1_MANUAL_APPROVAL_PENDING",
    "inputs": {
        **({"originalBeforeLedgerSha256": digest(root / "data/gate1-r2-corpus-audit-before.json")} if args.phase == "after" else {}),
        "corpusValidationSha256": digest(args.validation),
        "candidateIndexSha256": digest(args.candidate),
        "firstHumanReviewSha256": digest(root / "data/human-gate1-review-results.md"),
        "baselineSpotcheckSha256": digest(root / "data/human-gate1-spotcheck-packet.json"),
        "sourcePdfIdentities": {row["paperId"]: row["sourcePdfSha256"] for row in report["records"]},
        "protectedIndexesSha256": {name: digest(root / name) for name in (
            "generated/production-question-index.json", "public/assets/question-index.json")},
    },
    "population": {
        "questionPaperCount": len(report["records"]),
        "questionCount": entries,
        "nestedChildRecordCount": sum(children * count for children, count in by_children.items()),
        "standaloneQuestionCount": by_children[0],
        "effectiveLeafCountIncludingStandaloneQuestions": sum(max(1, children) * count for children, count in by_children.items()),
    },
    "ledger": {
        "repeatedFooterBodyExclusions": reports["geometry"]["counts"]["falseFooter"],
        "encodedSymbolSubstitutions": reports["geometry"]["counts"]["symbolicAsciiEmission"],
        "questionAndLayoutBoundaries": {name: {key: value for key, value in row.items() if isinstance(value, int)}
                                        for name, row in reports["boundary"]["audits"].items()},
        "physicalCodeRows": reports["pseudocode"]["summary"]["categories"],
        "nativeStructuresAndResponseBoxes": reports["figures"]["counts"],
    },
    "evidence": {name: {"artifactSha256": digest(sources[name]), "report": body}
                 for name, body in reports.items()},
}
with args.output.open("x") as stream:
    json.dump(result, stream, ensure_ascii=False, indent=2)
    stream.write("\n")
print(json.dumps({"population": result["population"], "ledger": result["ledger"]}, ensure_ascii=False))
