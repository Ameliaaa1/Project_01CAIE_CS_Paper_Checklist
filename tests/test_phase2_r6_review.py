import importlib.util
from pathlib import Path
import unittest


SCRIPT = Path(__file__).resolve().parents[1] / "scripts/build-phase2-r6-review.py"
spec = importlib.util.spec_from_file_location("phase2_r6_review", SCRIPT)
review = importlib.util.module_from_spec(spec)
spec.loader.exec_module(review)


def source_span(text, bbox, font="ArialMT", flags=0, **style):
    return {"text": text, "bbox": bbox, "font": font, "flags": flags, "charStart": 0, **style}


def line(text, bbox, **fields):
    return {"text": text, "bbox": bbox, "sourceSpans": [source_span(text + " ", bbox)], **fields}


class ReviewDisplay(unittest.TestCase):
    def test_prose_wrap_requires_geometry_and_sentence_continuity(self):
        lines = [
            line("Read the whole answer before marking a script:", (128.78, 80.509, 708.649, 92.818)),
            line("Check if each requirement listed below has been met.", (128.78, 93.229, 399.719, 105.538)),
            line("Requirements may be met using a suitable built-in function from the programming language "
                 "used (Python, VB.NET or", (128.78, 105.829, 703.673, 118.138)),
            line("Java)", (128.78, 118.549, 158.729, 130.858)),
            line("On script if requirement met add seen.", (128.78, 131.149, 620.419, 143.458)),
        ]
        markup = review.line_markup(lines, paragraph_bounds=(128.78, 80.509, 723.409, 257.128),
                                    answer_bounds=(123.38, 74.3, 732.94, 456.28))
        self.assertIn("(Python, VB.NET or Java)</span></div>", markup)
        self.assertIn("has been met.</span></div>", markup)
        self.assertIn("a script:</span></div>", markup)
        self.assertEqual(markup.count('class="line"'), 4)
        self.assertEqual(lines[3]["text"], "Java)")

    def test_prose_wrap_stops_at_paragraph_gaps_indents_and_list_items(self):
        previous = line("Requirements may be met using a suitable built-in function from the programming "
                        "language used (Python, VB.NET or", (128.78, 105.829, 703.673, 118.138))
        right = (128.78, 118.549, 158.729, 130.858)
        block, answer = (128.78, 80.509, 723.409, 257.128), (123.38, 74.3, 732.94, 456.28)
        for following in (
            line("Java)", right, gapBeforePdfPoints=13),
            line("Java)", (149.78, 118.549, 179.729, 130.858)),
            line("MP1 Java)", right),
            line("1. Java)", right),
        ):
            self.assertFalse(review.is_prose_wrap(previous, following, block, answer))
        wrapped_code = review.line_markup([previous, line("Java)", right)], force_code=True,
                                          paragraph_bounds=block, answer_bounds=answer)
        self.assertEqual(wrapped_code.count('class="line code-line"'), 2)

    def test_inline_identifier_retains_underline_without_bold_comma(self):
        item = {"text": "Arrays or lists TeamName, TeamPoints", "sourceSpans": [
            source_span("Arrays or lists ", (128, 309, 198, 321)),
            source_span("TeamName", (198, 309, 251, 321), "CourierNewPSMT", 12, underline=True),
            source_span(", ", (251, 309, 264, 321), "CourierNewPS-BoldMT", 28),
            source_span("TeamPoints", (264, 309, 330, 321), "CourierNewPSMT", 12, underline=True),
        ]}
        self.assertEqual(review.inline_text(item), "Arrays or lists "
                         "<u><code>TeamName</code></u>, <u><code>TeamPoints</code></u>")
        self.assertIn(".line:not(.code-line) code{background:", review.STYLE)

    def test_partial_underline_uses_absolute_source_char_index(self):
        span = source_span(" a&b, c ", (0, 0, 20, 8), underlineRanges=[{"charStart": 11, "charEnd": 14}])
        span["charStart"] = 10
        item = {"text": "a&b, c", "sourceSpans": [span]}
        self.assertEqual(review.inline_text(item), "<u>a&amp;b</u>, c")


if __name__ == "__main__":
    unittest.main()
