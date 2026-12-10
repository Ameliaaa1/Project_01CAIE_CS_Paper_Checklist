"""Recover separately printed circle-choice options from scoped PDF glyphs."""

import hashlib
import json
import sys
from pathlib import Path

import pymupdf


def scoped_glyphs(page):
    for block in page.get_text('rawdict')['blocks']:
        for line in block.get('lines', []):
            for span in line['spans']:
                yield from span['chars']


def enclose(glyphs):
    return [
        round(min(glyph['bbox'][0] for glyph in glyphs), 2),
        round(min(glyph['bbox'][1] for glyph in glyphs), 2),
        round(max(glyph['bbox'][2] for glyph in glyphs), 2),
        round(max(glyph['bbox'][3] for glyph in glyphs), 2),
    ]


def inside(glyphs, bounds):
    left, top, right, bottom = bounds
    return sorted((
        glyph for glyph in glyphs
        if glyph['bbox'][0] >= left - 0.12 and glyph['bbox'][1] >= top - 0.12
        and glyph['bbox'][2] <= right + 0.12 and glyph['bbox'][3] <= bottom + 0.12
    ), key=lambda glyph: glyph['bbox'][0])


def text_of(glyphs):
    return ' '.join(''.join(glyph['c'] for glyph in glyphs).split())


def split_row(glyphs):
    groups = []
    last = None
    for glyph in glyphs:
        if glyph['c'].isspace():
            continue
        # Native inter-option gutters in these layouts are over 25 pt.
        # Ordinary inter-word gaps belong inside the same displayed option.
        if last is None or glyph['bbox'][0] - last['bbox'][2] >= 16:
            groups.append([])
        groups[-1].append(glyph)
        last = glyph
    options = []
    for group in groups:
        bounds = enclose(group)
        option_glyphs = inside(glyphs, bounds)
        if not option_glyphs:
            raise ValueError('The printed circle option has no glyphs')
        options.append({'text': text_of(option_glyphs), 'bounds': bounds})
    return options


def inspect(pdf_path, expected_sha256, page_number, cue, rows):
    payload = Path(pdf_path).read_bytes()
    if hashlib.sha256(payload).hexdigest() != expected_sha256:
        raise ValueError('The circle-choice PDF bytes changed')
    with pymupdf.open(stream=payload, filetype='pdf') as pdf:
        if not 1 <= page_number <= len(pdf):
            raise ValueError('The circle-choice page is outside the source PDF')
        glyphs = tuple(scoped_glyphs(pdf[page_number - 1]))
    return {
        'cue': text_of(inside(glyphs, cue)),
        'rows': [split_row(inside(glyphs, bounds)) for bounds in rows],
    }


if __name__ == '__main__':
    path, sha256, page, regions = sys.argv[1:]
    boxes = json.loads(regions)
    print(json.dumps(inspect(path, sha256, int(page), boxes['cue'], boxes['rows']), ensure_ascii=False))
