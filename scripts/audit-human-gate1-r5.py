#!/usr/bin/env python3
"""Verify the R5 candidate against the archived R4 review and the exact PDF corpus."""
import argparse
from collections import Counter
from importlib.util import module_from_spec, spec_from_file_location
import json
from pathlib import Path
import re
import subprocess
import sys
from tempfile import TemporaryDirectory


def load_r4_audit():
    spec = spec_from_file_location("gate1_r4_audit", Path(__file__).with_name("audit-human-gate1-r4.py"))
    module = module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


R4 = load_r4_audit()
REVIEW_FOCUS = {
    7: "回归 · 链表原表与作答表、删除标记、赋值分行和五个作答槽",
    12: "R4 待确认 · 核对 (a)/(b) 表头、勾选格、分值与题目边界",
    13: "R4 待确认 · 核对预发材料、TASK 3 和 Section B 边界",
    18: "R5 · Board 表格说明按原卷靠左，短表头保留居中",
    19: "R5 · Horse 多行定义按原卷靠左，Risk/Modifier 表格保留正确对齐",
    26: "R5 · 第 7 至 8 页 CodeStore[] 等宽且无底色；(c) 两条指令独立换行",
    32: "R5 · 第 2 页 startPointer [0] 与 emptyList [5] 成组，紧邻数组表",
    33: "R5 · 第 10 页 PROCEDURE Process 至 ENDPROCEDURE 在同一代码块",
    34: "R5 · 第 13 页 (c)/(d) 各有一张 QBE 表、左侧标签与独立作答格",
}
QBE_LABELS = ["Field:", "Table:", "Sort:", "Show:", "Criteria:", "or:"]
QBE_EDGE_CASES = [
    {
        "questionId": "0478-M20-QP-22-Q5",
        "pages": [15],
        "reason": "全库追加 · (b)(ii) 原卷单列重写表与 (b)(i) 四列表分开",
        "leafSuffix": "-B-II",
        "expectedEditableColumns": 1,
    },
    {
        "questionId": "0478-S19-QP-22-Q6",
        "pages": [13],
        "reason": "全库追加 · (b) 独立文字答题线与下方四列 QBE 重写表同时保留",
        "leafSuffix": "-B",
        "expectedEditableColumns": 4,
        "requiresAnswerLines": True,
    },
]



def require(condition, description):
    if not condition:
        raise ValueError(description)


def flow(entry):
    return entry["renderedFlow"]["question"]


def grids(entry):
    return [node for node in entry["structures"] if node.get("projectionRole") == "SOURCE_GRID"]


def code_store_runs(runs):
    sequences = []
    for run in runs:
        if run.get("code"):
            if not sequences or sequences[-1] is None:
                sequences.append("")
            sequences[-1] += run["text"]
        elif sequences and sequences[-1] is not None:
            sequences.append(None)
    return sum(sequence.count("CodeStore[]") for sequence in sequences if sequence)


def qbe_summary(entry):
    displayed = {item["nodeId"]: item for item in flow(entry) if item["type"] == "table"}
    results = {}
    for node in grids(entry):
        position = displayed.get(node["nodeId"], {})
        leaf = position.get("leafId") or ""
        if position.get("page") != 13 or leaf.rsplit("-", 1)[-1] not in {"C", "D"}:
            continue
        rows = node["rows"]
        labels = [cell for row in rows for cell in row["cells"]
                  if cell.get("borderless") and cell.get("rowHeader")
                  and cell.get("columnIndex") == 0 and not cell.get("editable")
                  and cell.get("sourceSpanIds")]
        if leaf in results:
            raise ValueError(f"QBE grid rendered more than once: {leaf}")
        results[leaf] = {
            "rowLabels": [cell["text"] for cell in labels],
            "rightAlignedLabels": sum(cell.get("textAlign") == "right" for cell in labels),
            "editableCells": sum(bool(cell.get("editable")) for row in rows for cell in row["cells"]),
            "printedCells": sum(bool(cell.get("text")) and not cell.get("borderless")
                                for row in rows for cell in row["cells"]),
            "drawings": len(node.get("sourceDrawingIds", [])),
            "checkboxes": sum(cell.get("controlType") == "checkbox" and bool(cell.get("controlSourceDrawingId"))
                              for row in rows for cell in row["cells"]),
        }
    loose = []
    blank_grid_prompts = []
    for item in flow(entry):
        if (item.get("leafId") or "").endswith("-D") and item["type"] == "text" and item.get("page") == 13:
            blank_grid_prompts.append({"text": item["text"], "indentRatio": item.get("indentRatio", 0)})
        if item.get("page") == 13 and item["type"] in {"text", "code"}:
            loose.extend(re.findall(r"\b(?:Field|Table|Sort|Show|Criteria|or):", item.get("text", "")))
    return {"grids": {key.rsplit("-", 1)[-1]: value for key, value in results.items()}, "looseLabels": loose,
            "blankGridPrompts": blank_grid_prompts}


def procedure(entry):
    code = [item["text"] for item in flow(entry) if item["type"] == "code" and item.get("page") == 10]
    start = next(i for i, text in enumerate(code) if text.lstrip().startswith("PROCEDURE Process("))
    end = next(i for i, text in enumerate(code[start:], start) if text.rstrip().endswith("ENDPROCEDURE"))
    return code[start:end + 1]


def scalars(entry):
    sequence = flow(entry)
    names = {"startPointer", "emptyList"}
    group = next((item for item in sequence if item["type"] == "scalarGroup"
                  and {part.get("boxedValue", {}).get("label") for part in item["parts"]} == names), None)
    parts = group["parts"] if group else [item for item in sequence
                                        if item.get("boxedValue", {}).get("label") in names]
    references = [{key: part.get(key) for key in
                   ("page", "bbox", "sourceSpanIds", "sourceDrawingIds", "boxedValue")} for part in parts]
    adjacent = (sequence[sequence.index(group) + 1] if group else {}).get("nodeId")
    return {"grouped": group is not None, "adjacentToLinkedTable": bool(group and adjacent == group["tableNodeId"]),
            "references": references}


def alignment(entry, name, coordinates):
    node = next(node for node in grids(entry) if node["rows"][0]["cells"][0]["text"] == name)
    cells = {(cell["rowIndex"], cell["columnIndex"]): cell for row in node["rows"] for cell in row["cells"]}
    return {"falseCenters": sum(cells[key].get("textAlign") == "center" for key in coordinates),
            "shortHeaderCentered": cells[(0, 0)].get("textAlign") == "center"}


def focus_checks(records):
    trace = records["0478-W25-QP-22-Q5"]
    part_c = [component for component in flow(trace) if (component.get("leafId") or "").endswith("-C")]
    instructions = [item["text"] for item in part_c if item["type"] == "text"
                    and re.search(r"^Write the pseudocode|^You do need", item["text"])]
    return {
        "codeStoreMonospaceProseOccurrences": sum(code_store_runs(item.get("runs", [])) for item in flow(trace)),
        "codeStoreMonospaceTableOccurrences": sum(code_store_runs(cell.get("runs", []))
                                                  for grid in grids(trace) for row in grid["rows"] for cell in row["cells"]),
        "declarationInstructions": instructions,
        "qbe": qbe_summary(records["0478-S19-QP-21-Q5"]),
        "procedure": procedure(records["9618-S24-QP-21-Q5"]),
        "scalars": scalars(records["9618-S21-QP-41-Q1"]),
        "horse": alignment(records["9618-W24-QP-41-Q2"], "Horse", [(1, 0), (1, 1), (2, 1)]),
        "board": alignment(records["9618-W25-QP-43-Q1"], "Board", [(1, 0), (2, 1)]),
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ("root", "baseline", "candidate", "validation", "anchors", "output"):
        parser.add_argument("--" + name, required=True, type=Path)
    args = parser.parse_args()
    data = args.root / "data"
    baseline_report = json.loads((data / "gate1-r4-corpus-audit-after.json").read_text())
    review_path = data / "human-gate1-r4-local-review.json"
    review = json.loads(review_path.read_text())
    baseline_sha = R4.digest(args.baseline)
    require(baseline_sha == review["candidateIndexSha256"] == baseline_report["candidateSha256"],
            "R4 baseline, corpus audit and local review do not bind to the same candidate")
    records = review["records"]
    verdicts = Counter(row["verdict"] for row in records)
    require(verdicts == {"PASS": 31, "FAIL": 2, "PENDING": 2}, "Unexpected R4 review verdicts")
    archived = {row["questionId"]: row for row in records}
    pending = [row["questionId"] for row in records if row["verdict"] == "PENDING"]
    require(len(archived) == 35 and pending == [records[11]["questionId"], records[12]["questionId"]],
            "R4 review must contain 35 unique questions and #12/#13 delimited confirmations")

    baseline = {}
    before = {}
    before_headings, before_grid_duplicates = [], []
    for entry in R4.index_records(args.baseline):
        qid = entry["questionId"]
        baseline[qid] = (R4.outline(entry), (entry.get("preReleaseContext") or {}).get("text"),
                         set(map(R4.structure_key, R4.native_canvases(entry))))
        before_headings.extend(R4.heading_violations(entry))
        before_grid_duplicates.extend(R4.duplicate_grid_code(entry))
        if qid in archived:
            before[qid] = entry

    protected = []
    after = {}
    edge_ids = {edge["questionId"] for edge in QBE_EDGE_CASES}
    edges = {}
    seen = set()
    after_headings, after_grid_duplicates = [], []
    qbe_placements = []
    for entry in R4.index_records(args.candidate):
        qid = entry["questionId"]
        require(qid not in seen and qid in baseline, f"New or duplicate question: {qid}")
        identity, pre_release, figures = baseline[qid]
        require(R4.outline(entry) == identity, f"Paper, question or leaf marks changed: {qid}")
        require((entry.get("preReleaseContext") or {}).get("text") == pre_release, f"Pre-release text changed: {qid}")
        require(figures <= set(map(R4.structure_key, R4.native_canvases(entry))), f"Lost original figure evidence: {qid}")
        seen.add(qid)
        after_headings.extend(R4.heading_violations(entry))
        after_grid_duplicates.extend(R4.duplicate_grid_code(entry))
        for grid in grids(entry):
            labels = [row["cells"][0] for row in grid["rows"] if row["cells"] and row["cells"][0].get("rowHeader")]
            if [cell["text"] for cell in labels] != QBE_LABELS:
                continue
            ruled_cells = [cell for row in grid["rows"] for cell in row["cells"] if not cell.get("borderless")]
            blank = all(not cell["text"].strip() for cell in ruled_cells)
            editable = sum(bool(cell.get("editable")) for cell in ruled_cells)
            require(not blank or editable == len(ruled_cells), f"Blank QBE has non-editable cells: {grid['nodeId']}")
            qbe_placements.append({
                "questionId": qid, "ownerQuestionId": grid["ownerQuestionId"], "nodeId": grid["nodeId"],
                "page": grid["sourcePageNumbers"][0], "pdfSha256": entry["paper"]["fileHash"],
                "rowLabels": len(labels), "blank": blank, "editableCells": editable,
            })
            label_spans = {span for cell in labels for span in cell["sourceSpanIds"]}
            require(not any(label_spans.intersection(item.get("sourceSpanIds", []))
                            for item in flow(entry) if item["type"] in {"text", "code", "list"}),
                    f"Candidate repeats QBE label sources outside its grid: {qid}")
        if qid in edge_ids:
            edges[qid] = entry
        if qid in archived:
            after[qid] = entry
            verdict = archived[qid]["verdict"]
            if verdict != "FAIL":
                protected.append({"questionId": qid, "r4Verdict": verdict,
                                  "checks": R4.preserve_controls(before[qid], entry)})
    require(len(seen) == len(baseline) == 1690 and before.keys() == after.keys() == archived.keys(),
            "Candidate/archived question coverage incomplete")
    for row in protected:
        failed = [name for name, result in row["checks"].items() if not result]
        require(not failed, f"R4 {row['r4Verdict']} control drift: {row['questionId']} {failed}")
    require(not after_headings and not after_grid_duplicates, "New heading-position or duplicate-grid-code regressions")

    blank_qbes = sum(row["blank"] for row in qbe_placements)
    qbe_papers = {row["pdfSha256"] for row in qbe_placements}
    qbe_pages = {(row["pdfSha256"], row["page"]) for row in qbe_placements}
    require((len(qbe_placements), blank_qbes, len(qbe_papers), len(qbe_pages)) == (40, 26, 28, 30),
            "Candidate QBE coverage differs from the native PDF census")

    old, new = focus_checks(before), focus_checks(after)
    require(new["codeStoreMonospaceProseOccurrences"] >= 3 and new["codeStoreMonospaceTableOccurrences"] >= 1,
            "CodeStore[] monospace source-run coverage incomplete")
    require(len(new["declarationInstructions"]) == 2
            and new["declarationInstructions"][0].endswith("CodeStore[]")
            and new["declarationInstructions"][1] == "You do need to declare any variables used.",
            "Distinct non-period declaration instructions were joined or lost")
    qbe = new["qbe"]
    require(set(qbe["grids"]) == {"C", "D"} and not qbe["looseLabels"], "QBE grid/left labels not bound to (c)/(d)")
    for part, grid in qbe["grids"].items():
        require(grid["rowLabels"] == QBE_LABELS and grid["rightAlignedLabels"] == 6 and grid["drawings"] > 0,
                f"QBE row labels or native drawing evidence incomplete: ({part.lower()})")
    require(qbe["blankGridPrompts"] and all(not prompt["indentRatio"] for prompt in qbe["blankGridPrompts"]),
            "QBE side-label rail still incorrectly indents the (d) instruction")
    require(all(grid["checkboxes"] == 6 for grid in qbe["grids"].values()),
            "QBE Show row does not preserve all native checkboxes")
    require(qbe["grids"]["D"]["printedCells"] == 0 and qbe["grids"]["D"]["editableCells"] == 36,
            "Blank QBE answer grid must retain its six-by-six editing areas")
    require(len(new["procedure"]) == 1
            and R4.tokens(new["procedure"][0]) == R4.tokens("\n".join(old["procedure"])),
            "Procedure not rendered once with all original code")
    require(new["scalars"]["grouped"] and new["scalars"]["adjacentToLinkedTable"]
            and new["scalars"]["references"] == old["scalars"]["references"],
            "Paired scalar grouping did not preserve original source references")
    require(all(new[name]["falseCenters"] == 0 and new[name]["shortHeaderCentered"] for name in ("horse", "board")),
            "Per-row alignment did not correct class definitions or preserve centered short headings")

    edge_results = []
    for edge in QBE_EDGE_CASES:
        entry = edges[edge["questionId"]]
        leaf = next(child for child in entry["children"] if child["id"].endswith(edge["leafSuffix"]))
        grid_nodes = [node for node in grids(entry) if node["ownerQuestionId"] == leaf["id"]
                      and node["sourcePageNumbers"] == edge["pages"]]
        parsed = [node for node in grid_nodes if [row["cells"][0]["text"] for row in node["rows"]] == QBE_LABELS]
        require(len(parsed) == 1, f"Missing or duplicate QBE grid for {leaf['id']}")
        grid = parsed[0]
        require(grid["columnCount"] == edge["expectedEditableColumns"] + 1
                and sum(cell["editable"] for row in grid["rows"] for cell in row["cells"])
                == len(QBE_LABELS) * edge["expectedEditableColumns"],
                f"QBE grid lost editable cells for {leaf['id']}")
        answer_lines = sum(area["type"] == "answer_line" for area in leaf["responseAreas"])
        require(not edge.get("requiresAnswerLines") or answer_lines > 0, f"QBE displaced answer lines for {leaf['id']}")
        require(sum(item["type"] == "table" and item["nodeId"] == grid["nodeId"] and item.get("leafId") == leaf["id"]
                    for item in flow(entry)) == 1, f"QBE is not displayed once in {leaf['id']}")
        edge_results.append({"questionId": entry["questionId"], "leafId": leaf["id"],
                             "nodeId": grid["nodeId"], "columns": edge["expectedEditableColumns"],
                             "answerLinesKept": answer_lines, "page": edge["pages"][0]})

    renderer = args.root / "scripts/build-human-gate1-r2.js"
    renderer_text = renderer.read_text()
    require('code{background:' not in renderer_text and '"Courier New","Courier Prime",Courier,monospace' in renderer_text,
            "Candidate inline code still highlights or lost Courier font")
    validation = json.loads(args.validation.read_text())
    anchors = json.loads(args.anchors.read_text())
    require(validation["summary"]["passed"] == 216 and not any(validation["comparison"].values()),
            "Full corpus not PASS or validation comparison detected regressions")
    require(len(anchors["records"]) == 10 and all(row["status"] == "PASS" for row in anchors["records"]),
            "HR/HC anchor check incomplete")

    with TemporaryDirectory(prefix="paperlens-r5-source-audit-") as temp:
        source_audit = Path(temp) / "source-audit.json"
        subprocess.run([sys.executable, str(Path(__file__).with_name("audit-human-gate1-r3.py")),
                        "--root", str(args.root), "--validation", str(args.validation),
                        "--candidate", str(args.candidate), "--output", str(source_audit), "--phase", "after"], check=True)
        inherited = json.loads(source_audit.read_text())
    result = {
        "artifactId": "PAPERLENS_GATE1_R5_CORPUS_AUDIT_AFTER",
        "status": "TECHNICAL_PASS_AWAITING_HUMAN_GATE_1_R5_REVIEW",
        "candidateSha256": inherited["candidateSha256"],
        "validationSha256": inherited["validationSha256"],
        "baselineCandidateSha256": baseline_sha,
        "r4ReviewExportSha256": R4.digest(review_path),
        "humanAnchorsSha256": R4.digest(args.anchors),
        "offlineRendererSha256": R4.digest(renderer),
        "coverage": inherited["coverage"],
        "verifiedPapers": inherited["verifiedPapers"],
        "r4ReviewVerdicts": dict(verdicts),
        "r4PassControlsPreserved": sum(row["r4Verdict"] == "PASS" for row in protected),
        "r4PendingControlsPreserved": pending,
        "protectedControls": protected,
        "beforeFocusChecks": old,
        "focusChecks": new,
        "r5Indicators": {
            "sourceBoundQbeGridsWithSixRowLabels": len(qbe_placements),
            "sourceBoundQbeRowLabels": sum(row["rowLabels"] for row in qbe_placements),
            "editableBlankQbeGrids": blank_qbes,
            "sourceBoundQbePapers": len(qbe_papers),
            "sourceBoundQbePages": len(qbe_pages),
            "exclusivePromptBeforeOwnHeading": {"before": len(before_headings), "after": len(after_headings)},
            "nativeGridSpanRepeatedInCode": {"before": len(before_grid_duplicates), "after": len(after_grid_duplicates)},
        },
        "sharedIndicators": {"before": baseline_report["sharedIndicators"]["after"], "after": inherited["signalCounts"]},
        "scopeOfInheritedSignals": inherited["scope"],
        "inheritedSourceAuditSignals": inherited["signals"],
        "reviewFocus": [{"questionId": records[index - 1]["questionId"], "reason": reason}
                        for index, reason in REVIEW_FOCUS.items()],
        "reviewCases": [{key: edge[key] for key in ("questionId", "pages", "reason")} for edge in QBE_EDGE_CASES],
        "sourceQbeVariationChecks": edge_results,
        "sourceBoundQbePlacements": qbe_placements,
        "remainingKnownDifferences": [],
    }
    with args.output.open("x", encoding="utf-8") as out:
        json.dump(result, out, ensure_ascii=False, indent=2)
        out.write("\n")
    print(json.dumps({key: result[key] for key in ("coverage", "verifiedPapers", "r4PassControlsPreserved",
                                                      "r4PendingControlsPreserved", "focusChecks")}, ensure_ascii=False))


if __name__ == "__main__":
    main()
