import unittest
from datetime import date, datetime, timezone
from types import SimpleNamespace
from unittest.mock import patch

from api import index


def table(start, subject="수학"):
    original = SimpleNamespace(period=1, subject="국어", teacher="김철")
    lesson = SimpleNamespace(
        period=1, subject=subject, teacher="이현", replaced=True, original=original
    )
    return SimpleNamespace(
        start_date=start,
        timetable=[[], [[], [[], *([[lesson]] * 5)]]],
    )


class Saturday(datetime):
    @classmethod
    def now(cls, tz=None):
        return datetime(2026, 12, 19, 12, tzinfo=timezone.utc).astimezone(tz)


class WeekTests(unittest.TestCase):
    @patch.object(index, "datetime", Saturday)
    def test_calendar_week_and_original_lesson(self):
        with patch.object(index, "fetch_school_timetable", return_value=table("2026-12-14")) as fetch:
            result = index.get_timetable_week("학교", "123", 1, 1, "current")
        self.assertEqual(result["weekStart"], "2026-12-14")
        self.assertEqual(len(result["data"]), 5)
        lesson = result["data"][0][0]
        self.assertTrue(lesson["changed"])
        self.assertEqual(lesson["original"]["subject"], "국어")
        self.assertEqual(lesson["original"]["teacher"], "김철*")
        fetch.assert_called_once_with("학교", 123, 0)

    @patch.object(index, "datetime", Saturday)
    def test_next_uses_matching_date_after_upstream_rollover(self):
        responses = [table("2026-12-28"), table("2026-12-21", "과학")]
        with patch.object(index, "fetch_school_timetable", side_effect=responses) as fetch:
            result = index.get_timetable_week("학교", "123", 1, 1, "next")
        self.assertEqual(result["weekStart"], "2026-12-21")
        self.assertEqual(result["data"][0][0]["subject"], "과학")
        self.assertEqual([call.args[2] for call in fetch.call_args_list], [1, 0])

    @patch.object(index, "datetime", Saturday)
    def test_unavailable_current_never_labels_next_as_current(self):
        with patch.object(index, "fetch_school_timetable", return_value=table("2026-12-21")):
            current = index.get_timetable_week("학교", "123", 1, 1, "current")
            following = index.get_timetable_week("학교", "123", 1, 1, "next")
        self.assertEqual(current["data"], [])
        self.assertIn("error", current)
        self.assertNotIn("error", following)
        self.assertEqual(following["weekStart"], "2026-12-21")

    @patch.object(index, "datetime", Saturday)
    def test_failed_next_does_not_affect_current(self):
        with patch.object(index, "fetch_school_timetable", side_effect=RuntimeError("offline")):
            following = index.get_timetable_week("학교", "123", 1, 1, "next")
        with patch.object(index, "fetch_school_timetable", return_value=table("2026-12-14")):
            current = index.get_timetable_week("학교", "123", 1, 1, "current")
        self.assertIn("error", following)
        self.assertNotIn("error", current)

    @patch.object(index, "datetime", Saturday)
    def test_next_can_recover_from_failed_first_request(self):
        with patch.object(index, "fetch_school_timetable", side_effect=[
            RuntimeError("offline"), table("2026-12-21")
        ]):
            result = index.get_timetable_week("학교", "123", 1, 1, "next")
        self.assertNotIn("error", result)

    def test_monday_on_weekends_and_year_boundary(self):
        for day, expected in [
            (date(2026, 12, 19), date(2026, 12, 14)),
            (date(2026, 12, 20), date(2026, 12, 14)),
            (date(2027, 1, 1), date(2026, 12, 28)),
            (date(2027, 1, 4), date(2027, 1, 4)),
        ]:
            with self.subTest(day=day):
                self.assertEqual(index.week_monday(day), expected)

    def test_legacy_response_remains_compatible(self):
        with patch.object(index, "fetch_school_timetable", return_value=table("2026-12-14")):
            result = index.get_timetable("학교", "123", "", 1, 1)
        self.assertEqual(set(result), {"source", "data"})
        self.assertEqual(result["source"], "live")


if __name__ == "__main__":
    unittest.main()
