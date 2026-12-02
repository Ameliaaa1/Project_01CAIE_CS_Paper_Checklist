#!/usr/bin/env python3
"""Audit the R4 candidate against the approved R3 review inputs and real PDFs."""
import argparse
from collections import Counter
from hashlib import sha256
import json
from pathlib import Path
import re
import subprocess
import sys
from tempfile import TemporaryDirectory


def digest(path):
    result = sha256()
    with path.open("rb") as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            result.update(chunk)
    return result.hexdigest()


def index_records(path):
    with path.open(encoding="utf-8") as stream:
        for line in stream:
            if line.startswith('{"contractName"'):
                yield json.loads(line.rstrip(",\n"))


def tokens(text):
    return re.findall(r"[\w]+|[^\w\s]", str(text or ""), re.UNICODE)


def native_canvases(entry):
    return [node for node in entry["structures"] if node.get("visualAsset")]


def structure_key(node):
    return (node["projectionRole"], tuple(node["sourcePageNumbers"]),
            tuple(sorted(node.get("sourceDrawingIds", []))), node.get("assetSha256"))


def conserves_assets(before, after):
    observed = {structure_key(node) for node in native_canvases(after)}
    return all(structure_key(node) in observed for node in native_canvases(before))


def conserves_grids(before, after):
    new = {node["nodeId"]: node for node in after["structures"] if node.get("projectionRole") == "SOURCE_GRID"}
    for node in before["structures"]:
        if node.get("projectionRole") != "SOURCE_GRID":
            continue
        current = new.get(node["nodeId"])
        if not current or node["sourceDrawingIds"] != current["sourceDrawingIds"]:
            return False
        # The index rail and headings of an indexed grid may add source
        # spans. The original ruled cells must remain intact.
        cells = {(cell["rowIndex"], cell["columnIndex"]): cell
                 for row in current["rows"] for cell in row["cells"]}
        shift = int(bool(current.get("nativeGridBbox") and not node.get("nativeGridBbox")))
        for row in node["rows"]:
            for cell in row["cells"]:
                actual = cells.get((cell["rowIndex"] + shift, cell["columnIndex"] + shift))
                if not actual or cell["sourceSpanIds"] != actual["sourceSpanIds"] or tokens(cell["text"]) != tokens(actual["text"]):
                    return False
                if any(cell.get(property_name) != actual.get(property_name) for property_name in ("editable", "crossed", "answerLines")):
                    return False
    return True


def response_geometry(entry):
    def response(area):
        return area["id"], area["type"], area["pageNumber"], area.get("bbox"), area.get("leadingLabel")
    return (tuple(response(area) for area in entry.get("responseAreas", [])),
            tuple((child["id"], tuple(response(area) for area in child["responseAreas"])) for child in entry["children"]))


def fixed_code(entry):
    result = []
    for node in entry["structures"]:
        if node["nodeType"] != "PSEUDOCODE_AST":
            continue
        lines = [(tokens(line["text"]), line.get("indentLevel"), line.get("slotIds", [])) for line in node["orderedLines"]]
        slots = [(slot["slotId"], slot.get("sourceSpanIds", [])) for slot in node.get("responseSlots", [])]
        result.append((node["ownerQuestionId"], lines, slots))
    return result


def displayed_assets_and_fields(entry):
    result = set()
    def visit(component):
        for part in component.get("parts", []):
            visit(part)
        kind = component["type"]
        if kind in {"figure", "table", "codeEditor"}:
            result.add((kind, component["nodeId"]))
        if kind == "response":
            result.add((kind, component["areaId"]))
    for component in entry["renderedFlow"]["preRelease"] + entry["renderedFlow"]["question"]:
        visit(component)
    return result


def preserve_controls(old, new):
    return {
        "pdfIdentity": old["paper"]["fileHash"] == new["paper"]["fileHash"],
        "questionAndLeafMarks": old["marks"] == new["marks"] and
        [(c["id"], c["marks"]) for c in old["children"]] == [(c["id"], c["marks"]) for c in new["children"]],
        "responseGeometry": response_geometry(old) == response_geometry(new),
        "recordedQuestionWords": [
            tokens(old["parent"].get("text")), *[tokens(c["questionText"]) for c in old["children"]]
        ] == [tokens(new["parent"].get("text")), *[tokens(c["questionText"]) for c in new["children"]]],
        "printedCodeAndSlots": fixed_code(old) == fixed_code(new),
        "displayedFigureTableAndAnswerIds": displayed_assets_and_fields(old) <= displayed_assets_and_fields(new),
        "figures": conserves_assets(old, new),
        "grids": conserves_grids(old, new),
        "preReleaseWords": (old.get("preReleaseContext") or {}).get("text") == (new.get("preReleaseContext") or {}).get("text"),
    }


def heading_violations(entry):
    flow = entry["renderedFlow"]["question"]
    headings = {item["leafId"]: index for index, item in enumerate(flow) if item["type"] == "heading"}
    owners = {child["id"]: {
        ":".join(str(t[k]) for k in ("page", "blockIndex", "lineIndex", "spanIndex", "tokenIndex"))
        for t in child.get("questionSourceTrace", []) if all(k in t for k in ("page", "blockIndex", "lineIndex", "spanIndex", "tokenIndex"))
    } for child in entry["children"]}
    result = []
    for index, item in enumerate(flow):
        owner = item.get("leafId")
        if owner not in headings or index >= headings[owner] or item["type"] not in ("text", "list", "code", "codeEditor"):
            continue
        ids = set(item.get("sourceSpanIds", []))
        explicit = item.get("scope") == "leaf"
        source_body = item.get("scope") != "sharedContext" and ids and ids <= owners.get(owner, set())
        if explicit or source_body:
            result.append({"questionId": entry["questionId"], "leafId": owner, "page": item.get("page"),
                           "type": item["type"], "text": item.get("text", "")[:100]})
    return result


def duplicate_grid_code(entry):
    grids = [node for node in entry["structures"] if node.get("projectionRole") == "SOURCE_GRID"]
    duplicate = []
    for item in entry["renderedFlow"]["question"]:
        if item["type"] != "code":
            continue
        native_ids = set(item.get("sourceSpanIds", []))
        groups = {":".join(span.split(":")[:2]) for span in native_ids}
        for grid in grids:
            if item.get("page") not in grid["sourcePageNumbers"]:
                continue
            overlap = sorted(native_ids.intersection(grid.get("sourceSpanIds", [])))
            # R3 code blocks sometimes used only the uncovered span IDs but
            # retained the original text. Bind that text to the native grid
            # by matching at least two rows at the same physical positions.
            repeated_rows = []
            for row in grid["rows"]:
                cells = [cell for cell in row["cells"] if cell.get("sourceSpanIds") and cell.get("text")]
                values = tokens(" ".join(cell["text"] for cell in cells))
                if not values or not cells:
                    continue
                row_groups = {":".join(span.split(":")[:2]) for cell in cells for span in cell["sourceSpanIds"]}
                a = min(cell["bbox"]["yMin"] for cell in cells)
                b = max(cell["bbox"]["yMax"] for cell in cells)
                if not groups.intersection(row_groups):
                    continue
                for line in item.get("lines", []):
                    bounds = line.get("bbox") or {}
                    line_tokens = tokens(line["text"])
                    if bounds.get("yMax", 0) > a and bounds.get("yMin", b) < b and line_tokens[-len(values):] == values:
                        repeated_rows.append(row["rowIndex"])
                        break
            if overlap or len(repeated_rows) >= 2:
                duplicate.append({"questionId": entry["questionId"], "page": item.get("page"), "gridId": grid["nodeId"],
                                  "sourceSpanIds": overlap, "matchingPhysicalRows": repeated_rows})
    return duplicate


def outline(entry):
    return entry["paper"]["fileHash"], entry["marks"], [(c["id"], c["marks"]) for c in entry["children"]]


def focus_audit(entries):
    def flow(question):
        return entries[question]["renderedFlow"]["question"]

    def leaf_areas(question, label):
        return next(c["responseAreas"] for c in entries[question]["children"] if c["normalizedLabel"] == label)

    def bold_words(question):
        def runs(component):
            yield from component.get("runs", [])
            for key in ("parts", "items"):
                for child in component.get(key, []):
                    yield from runs(child)
        return {word.casefold() for component in flow(question) for run in runs(component)
                if run.get("bold") for word in re.findall(r"\w+", run["text"])}

    def draft_count(question, label):
        answers = leaf_areas(question, label)
        draft = [area for area in answers if area.get("purpose") == "working_space"]
        assert all(area.get("marks") is None and area.get("workingSpaceSourceSpanIds") for area in draft)
        return len(draft)

    first_case = entries["9618-S21-QP-41-Q1"]
    grid = next((n for n in first_case["structures"] if n.get("nativeGridBbox") and n["sourcePageNumbers"] == [2]), None)
    matrix = flow("9618-W25-QP-43-Q1")
    codes = [line["text"].split() for item in matrix if item["type"] == "code"
             for line in item.get("lines", []) if re.fullmatch(r"\s*[-A-Z](?:\s+[-A-Z]){9}\s*", line["text"])]
    marker = first_case.get("sourceQuestionMarker") or {}
    cells = [cell["text"] for item in entries["9618-W24-QP-41-Q2"]["structures"] if item.get("projectionRole") == "SOURCE_GRID"
             for row in item["rows"] for cell in row["cells"]]
    start = flow("0478-M19-QP-12-Q4")
    intro = next((i for i, item in enumerate(start) if "sending several programs" in item.get("text", "")), -1)
    heading = next((i for i, item in enumerate(start) if item["type"] == "heading" and item["label"] == "(c)"), -1)
    quoted_case = flow("9618-S24-QP-21-Q5")
    case_text = "\n".join(item.get("text", "") for item in quoted_case if item.get("page") == 10 and item["type"] == "code")
    return {
        "boldFour": "four" in bold_words("0478-S25-QP-23-Q3"),
        "boldNotAndX": {"not", "x"} <= bold_words("0478-W25-QP-23-Q4"),
        "boldPage6AndOne": {"page", "6", "one"} <= bold_words("0478-M25-QP-22-Q7"),
        "gWorkingSpaceLines": draft_count("0478-S25-QP-12-Q1", "(g)"),
        "diIWorkingSpaceLines": draft_count("0478-S20-QP-11-Q9", "(d)(ii)"),
        "linkedArrayHeaders": [cell["text"] for cell in grid["rows"][0]["cells"]] if grid else [],
        "linkedArrayDataRows": grid["rowCount"] - 1 if grid else 0,
        "boardMatrixRowsWithLeadingDash": sum(row[0] == "-" for row in codes),
        "horseProseWrapAndParagraphGap": any("the horse can jump" in text and "\n\nstores" in text for text in cells),
        "selmaIntroAfterC": 0 <= heading < intro,
        "q1SourceMarkerBound": marker.get("page") == 2 and (marker.get("bbox") or [0, 0])[1] > 237
        and not any("TreasureChestData.txt" in item.get("text", "") for item in first_case["renderedFlow"]["question"]),
        "quotedCaseAssignments": len(re.findall(r"""['"][XYZ]['"]\s*:\s*Result\s*←""", case_text)),
    }


def main():
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("--root", type=Path, required=True)
    cli.add_argument("--baseline", type=Path, required=True)
    cli.add_argument("--candidate", type=Path, required=True)
    cli.add_argument("--validation", type=Path, required=True)
    cli.add_argument("--anchors", type=Path, required=True)
    cli.add_argument("--output", type=Path, required=True)
    args = cli.parse_args()
    data = args.root / "data"
    old_audit = json.loads((data / "gate1-r3-corpus-audit-after.json").read_text())
    raw_review = data / "human-gate1-r3-local-review.json"
    review = json.loads(raw_review.read_text())
    old_sha = digest(args.baseline)
    if old_sha != review["candidateIndexSha256"] or old_sha != old_audit["candidateSha256"]:
        raise ValueError("R3 output, human review and baseline audit must share the same SHA")
    controls = {r["questionId"] for r in review["records"] if r["verdict"] == "PASS" and not r["note"].strip()}
    if len(controls) != 19 or Counter(r["verdict"] for r in review["records"]) != {"PASS": 20, "FAIL": 11, "PENDING": 1}:
        raise ValueError("Unexpected R3 human review population")
    focus_ids = {r["questionId"] for r in review["records"]} | {"9618-S24-QP-21-Q5"}
    baseline = {}
    before_headings = []
    before_duplicates = []
    old_controls = {}
    before_focus = {}
    before_drafts = 0
    old_pre = {}
    old_assets = {}
    for item in index_records(args.baseline):
        qid = item["questionId"]
        baseline[qid] = outline(item)
        before_headings += heading_violations(item)
        before_duplicates += duplicate_grid_code(item)
        before_drafts += sum(a.get("purpose") == "working_space" for c in item["children"] for a in c["responseAreas"])
        if qid in controls:
            old_controls[qid] = item
        if item.get("preReleaseContext"):
            old_pre[qid] = item["preReleaseContext"]["text"]
        if qid in focus_ids:
            before_focus[qid] = item
            old_assets[qid] = [structure_key(node) for node in native_canvases(item)]

    results = []
    after_headings = []
    after_duplicates = []
    assets_lost = []
    pre_release_changes = []
    focus = {}
    after_drafts = 0
    seen = set()
    for item in index_records(args.candidate):
        qid = item["questionId"]
        if qid in seen or baseline.get(qid) != outline(item):
            raise ValueError(f"R4 changed QP identity, question/leaf set or marks: {qid}")
        seen.add(qid)
        after_headings += heading_violations(item)
        after_duplicates += duplicate_grid_code(item)
        after_drafts += sum(a.get("purpose") == "working_space" for c in item["children"] for a in c["responseAreas"])
        if qid in controls:
            results.append({"questionId": qid, "checks": preserve_controls(old_controls[qid], item)})
        if old_pre.get(qid) != (item.get("preReleaseContext") or {}).get("text"):
            pre_release_changes.append(qid)
        if qid in focus_ids:
            focus[qid] = item
            missing = set(old_assets[qid]) - {structure_key(node) for node in native_canvases(item)}
            if missing:
                assets_lost.append(qid)
    assert len(seen) == len(baseline) == 1690 and len(results) == 19
    validation = json.loads(args.validation.read_text())
    anchors = json.loads(args.anchors.read_text())
    assert validation["summary"]["passed"] == 216 and not any(validation["comparison"].values())
    assert len(anchors["records"]) == 10 and all(row["status"] == "PASS" for row in anchors["records"])
    with TemporaryDirectory(prefix="paperlens-r4-corpus-audit-") as temp:
        inherited_path = Path(temp) / "r3-compatible.json"
        subprocess.run([sys.executable, str(Path(__file__).with_name("audit-human-gate1-r3.py")),
                        "--root", str(args.root), "--validation", str(args.validation),
                        "--candidate", str(args.candidate), "--output", str(inherited_path), "--phase", "after"], check=True)
        inherited = json.loads(inherited_path.read_text())
    focus_checks = focus_audit(focus)
    residuals = []
    if focus_checks["quotedCaseAssignments"] != 3:
        residuals.append({"questionId": "9618-S24-QP-21-Q5", "pages": [10],
                          "reason": "复核引号 CASE 标签、右侧表达式和原卷箭头"})
    reviewed_ids = {row["questionId"] for row in review["records"]}
    discovered = []
    for finding in before_headings:
        question = finding["questionId"]
        if question in reviewed_ids or question in {row["questionId"] for row in after_headings}:
            continue
        discovered.append({"questionId": question, "pages": [finding["page"]] if finding.get("page") else [],
                           "reason": "全库扫描样本 · 小问题号和首段顺序"})
        reviewed_ids.add(question)
        if len(discovered) == 2:
            break
    result = {
        "artifactId": "PAPERLENS_GATE1_R4_CORPUS_AUDIT_AFTER",
        "candidateSha256": inherited["candidateSha256"],
        "validationSha256": inherited["validationSha256"],
        "baselineCandidateSha256": old_sha,
        "r3ReviewExportSha256": digest(raw_review),
        "humanAnchorsSha256": digest(args.anchors),
        "coverage": inherited["coverage"],
        "sharedIndicators": {"before": old_audit["signalCounts"], "after": inherited["signalCounts"]},
        "r4Indicators": {
            "exclusivePromptBeforeOwnHeading": {"before": len(before_headings), "after": len(after_headings)},
            "nativeGridSpanRepeatedInCode": {"before": len(before_duplicates), "after": len(after_duplicates)},
            "classifiedWorkingSpaceLines": {"before": before_drafts, "after": after_drafts},
        },
        "cleanR3Controls": results,
        "cleanR3ControlsPassing": sum(all(row["checks"].values()) for row in results),
        "preReleaseQuestionTextChanges": pre_release_changes,
        "r3SpotcheckFigureChanges": assets_lost,
        "beforeFocusChecks": focus_audit(before_focus),
        "focusChecks": focus_checks,
        "exclusivePromptBeforeOwnHeading": {"before": before_headings, "after": after_headings},
        "nativeGridSpanRepeatedInCode": {"before": before_duplicates, "after": after_duplicates},
        "remainingKnownDifferences": residuals,
        "reviewCases": [{"questionId": "9618-S24-QP-21-Q5", "pages": [10],
                         "reason": "复核引号 CASE 标签、右侧表达式和原卷箭头"}, *discovered],
        "inheritedSourceAuditSignals": inherited["signals"],
    }
    with args.output.open("x", encoding="utf-8") as output:
        json.dump(result, output, ensure_ascii=False, indent=2)
        output.write("\n")
    print(json.dumps({key: result[key] for key in ("r4Indicators", "cleanR3ControlsPassing", "focusChecks", "r3SpotcheckFigureChanges", "preReleaseQuestionTextChanges", "remainingKnownDifferences")},
                     ensure_ascii=False))

if __name__ == "__main__":
    main()
