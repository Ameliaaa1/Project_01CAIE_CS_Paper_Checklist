#!/usr/bin/env python3
"""Compare PaperLens candidate display signals with the exact source corpus."""
import argparse
from collections import Counter, defaultdict
from hashlib import sha256
import json
from pathlib import Path
import re

import pymupdf


def sha(path):
    digest = sha256()
    with path.open("rb") as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def box(value):
    if isinstance(value, dict):
        value = [value.get(k) for k in ("xMin", "yMin", "xMax", "yMax")]
    if isinstance(value, list) and len(value) == 4 and all(isinstance(n, (int, float)) for n in value):
        return pymupdf.Rect(value)
    return pymupdf.Rect()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--root", required=True, type=Path)
    parser.add_argument("--validation", required=True, type=Path)
    parser.add_argument("--candidate", required=True, type=Path)
    parser.add_argument("--output", required=True, type=Path)
    parser.add_argument("--phase", required=True, choices=["before", "after"])
    args = parser.parse_args()
    validation = json.loads(args.validation.read_text())
    inventory = {row["paperId"]: row for row in validation["records"]}
    cases = defaultdict(list)
    checked = Counter()
    questions_by_paper = defaultdict(set)
    qps = {}
    checked_styles = {}
    native_titles = {}
    for paper_id, row in inventory.items():
        pdf = args.root / "public/textbook_syllabus/pastpaper" / row["sourcePath"]
        if sha(pdf) != row["sourcePdfSha256"]:
            raise ValueError(f"PDF SHA mismatch: {paper_id}")
        qps[row["sourcePdfSha256"]] = pdf
    if len(qps) != len(inventory):
        raise ValueError("Nonunique QP hash in inventory")

    def observe(name, detail):
        cases[name].append(detail)

    with args.candidate.open() as stream:
        for line in stream:
            if not line.startswith('{"contractName"'):
                continue
            q = json.loads(line.rstrip(",\n"))
            qid = q["questionId"]
            paper = q["paper"]
            pdf_hash = paper["fileHash"]
            record = next((r for r in inventory.values() if r["sourcePdfSha256"] == pdf_hash), None)
            if record is None:
                raise ValueError(f"Unbound candidate: {qid}")
            paper_id = record["paperId"]
            if qid in questions_by_paper[paper_id]:
                raise ValueError(f"Duplicate candidate: {qid}")
            questions_by_paper[paper_id].add(qid)
            if pdf_hash not in checked_styles:
                with pymupdf.open(qps[pdf_hash]) as pdf:
                    native_titles[pdf_hash] = {}
                    native_spans = {}
                    for page_number, page in enumerate(pdf, 1):
                        lines = []
                        for bi, native_block in enumerate(page.get_text("rawdict", sort=True)["blocks"]):
                            for li, native_line in enumerate(native_block.get("lines", [])):
                                spans = native_line.get("spans", [])
                                text = "".join(char["c"] for span in spans for char in span["chars"]).strip()
                                if re.fullmatch(r"Working space:?", text, re.I):
                                    lines.append((native_line["bbox"][3], None))
                                elif re.fullmatch(r"\[\d+\]", text) and native_line["bbox"][2] >= page.rect.width * .84:
                                    lines.append((native_line["bbox"][1], int(text[1:-1])))
                                for si, span in enumerate(spans):
                                    native_spans[(page_number, bi, li, si)] = (
                                        bool(span["flags"] & 16 or re.search(r"bold", span["font"], re.I)),
                                        bool(span["flags"] & 2 or re.search(r"italic|oblique", span["font"], re.I)),
                                        bool(span["flags"] & 8 or re.search(r"courier|mono|code", span["font"], re.I)),
                                    )
                        native_titles[pdf_hash][page_number] = lines
                    checked_styles[pdf_hash] = native_spans
                    checked["pdfPages"] += len(pdf)
            checked["questions"] += 1
            checked["leaves"] += len(q["children"]) or 1
            asts = [n for n in q["structures"] if n["nodeType"] == "PSEUDOCODE_AST"]
            figures = [n for n in q["structures"] if n.get("projectionRole") == "NATIVE_PRINTED_FIGURE"]
            grids = [n for n in q["structures"] if n.get("projectionRole") == "SOURCE_GRID"]
            pre = q.get("preReleaseContext")
            flow = q.get("renderedFlow") or []
            if not flow:
                observe("questionsWithoutUnifiedFlow", qid)
            if pre:
                checked["preReleaseQuestions"] += 1
                if not (pre.get("layoutBlocks") or pre.get("renderedFlow")):
                    observe("preReleaseWithoutLayout", qid)
                if any(g.get("sourcePageNumbers", [None])[0] in pre["sourcePages"] for g in grids):
                    checked["preReleaseQuestionsWithNativeGrid"] += 1
            consecutive = set()
            for scope in [q["parent"], *q["children"]]:
                owner = scope.get("id", qid)
                text = scope.get("text") or scope.get("questionText") or ""
                blocks = scope.get("layoutBlocks", [])
                for i, block in enumerate(blocks):
                    checked["layoutBlocks"] += 1
                    traces = block.get("sourceTrace", [])
                    native_styles = [checked_styles[pdf_hash].get((t.get("page"), t.get("blockIndex"),
                                     t.get("lineIndex"), t.get("spanIndex"))) for t in traces]
                    styled = [block, *block.get("lines", []), *block.get("itemEvidence", [])]
                    values = [run for part in styled if isinstance(part, dict) for run in part.get("runs", [])]
                    detail = [owner, block.get("page"), i]
                    for name, flag in zip(("bold", "italic", "code"), range(3)):
                        if any(style and style[flag] for style in native_styles) and not any(run.get(name) for run in values):
                            observe(f"blocksMissingNativeStyle_{name}", detail)
                    if block.get("type") == "code" and len(block.get("text", "").split()) >= 6 and any(
                        p and p[2] for p in native_styles
                    ) and any(p and not p[2] for p in native_styles) and not re.match(
                        r"^\s*(?:\d{2}\s|DECLARE\b|IF\b|FOR\b|INPUT\b|OUTPUT\b|SELECT\b|\w+\s*←)", block.get("text", ""), re.I
                    ):
                        observe("mixedFontCodeBlockCandidates", detail)
                    if block.get("type") == "code" and i and blocks[i - 1].get("type") == "code":
                        consecutive.add(owner)
                    if i and blocks[i - 1].get("type") in ("list", "list_item") and block.get("type") == "paragraph":
                        previous = box(blocks[i - 1].get("bbox"))
                        current = box(block.get("bbox"))
                        if (not previous.is_empty and not current.is_empty
                                and blocks[i - 1].get("page") == block.get("page")
                                and 5 <= current.x0 - previous.x0 <= 25
                                and 0 <= current.y0 - previous.y1 <= 8):
                            observe("possibleUnattachedListContinuations", detail)
                if re.search(r"\bSection B starts on page \d+\.", text, re.I):
                    observe("sectionNavigationInText", owner)
                if re.search(r"\bon page \d+\b", text, re.I) and not scope.get("pageReferences"):
                    observe("unboundPageReferenceCandidates", owner)
                if paper.get("syllabus") == "9618" and str(paper.get("paperNumber", "")) == "4" and re.search(
                        r"\b(?:Save your program|evidence document)\b", text, re.I) and not scope.get("submissionBox"):
                    observe("paper4SubmissionTextInLeaf", owner)
                for area in scope.get("responseAreas", q.get("responseAreas", []) if owner == qid else []):
                    if area["type"] == "visual_response_area" and 0 < box(area.get("bbox")).height < 40:
                        observe("shortVisualResponseCandidates", [owner, area["id"], area["pageNumber"]])
                    area_page = area.get("pageNumber")
                    area_box = box(area.get("bbox"))
                    titles = native_titles[pdf_hash].get(area_page, [])
                    own_lines = scope.get("responseAreas", q.get("responseAreas", []) if owner == qid else [])
                    draft_anchors = [y for y, marks in titles if marks is None and y < area_box.y0
                                     and any(m == scope.get("marks") and sy < y and any(
                                         a.get("pageNumber") == area_page and
                                         0 < box(a.get("bbox")).y1 <= sy + 1
                                         for a in own_lines
                                     ) for sy, m in titles if m is not None)]
                    intervening_text = any(b.get("page") == area_page and not box(b.get("bbox")).is_empty
                                           and max(draft_anchors, default=0) < box(b.get("bbox")).y0 < area_box.y0
                                           for b in blocks)
                    if (draft_anchors and not intervening_text and area["type"] == "answer_line"
                            and not area.get("leadingLabel") and area.get("purpose") != "working_space"):
                        observe("ordinaryLinesInWorkingSpaceLeafCandidates", [owner, area["id"]])
                if re.search(r"\b(?:consider|shows?)\s+(?:the|a)\s+logic gate\b", text, re.I):
                    pages = scope.get("sourceTrace", {}).get("questionPaper", {}).get("sourcePages", [])
                    if pages and not any(set(pages) & set(node["sourcePageNumbers"]) for node in figures):
                        observe("logicGatePromptWithoutPageFigureCandidates", owner)
            if consecutive:
                observe("adjacentCodeBlockQuestions", [qid, sorted(consecutive)])
            for ast in asts:
                numbered = [m for m in ast.get("lines", []) if re.match(r"^\s*[0O]?\d{1,2}\s", m.get("text", ""))]
                checked["numberedAstLines"] += len(numbered)
                if len(numbered) > 2 and not any(line.get("indentLevel", 0) > 0 for line in numbered):
                    observe("allZeroNumberedAstCandidates", [ast["ownerQuestionId"], len(numbered)])
            checked["tables"] += len(grids)
            checked["printedFigureAssets"] += sum(bool(fig.get("visualAsset")) for fig in figures)

    expected = {pid: {q["questionId"] for q in row["questions"]} for pid, row in inventory.items()}
    if questions_by_paper != expected:
        raise ValueError("Candidate QP question population does not equal full validation inventory")
    cohorts = (
        "questionsWithoutUnifiedFlow", "preReleaseWithoutLayout",
        "blocksMissingNativeStyle_bold", "blocksMissingNativeStyle_italic", "blocksMissingNativeStyle_code",
        "mixedFontCodeBlockCandidates", "possibleUnattachedListContinuations", "sectionNavigationInText",
        "unboundPageReferenceCandidates", "paper4SubmissionTextInLeaf", "shortVisualResponseCandidates",
        "ordinaryLinesInWorkingSpaceLeafCandidates", "logicGatePromptWithoutPageFigureCandidates",
        "adjacentCodeBlockQuestions", "allZeroNumberedAstCandidates",
    )
    result = {
        "artifactId": f"PAPERLENS_GATE1_R3_CORPUS_AUDIT_{args.phase.upper()}",
        "candidateSha256": sha(args.candidate),
        "validationSha256": sha(args.validation),
        "verifiedPapers": len(inventory),
        "coverage": dict(checked),
        "signalCounts": {name: len(cases[name]) for name in cohorts},
        "scope": "Candidate signals. Signals labelled Candidates require PDF adjudication. An all-zero AST may be legitimately flat. Style counts detect at least one native styled span with no matching style run anywhere in the block; counts do not prove run-by-run completeness. A page figure alone does not prove the required figure is present. The lack of unified flow measures structural capability; it is not a count of all physical misorderings.",
        "signals": {name: cases[name] for name in cohorts},
    }
    with args.output.open("x") as out:
        json.dump(result, out, ensure_ascii=False, indent=2)
        out.write("\n")
    print(json.dumps({"coverage": result["coverage"], "signals": result["signalCounts"]}))


if __name__ == "__main__":
    main()
