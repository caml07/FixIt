"""Regression checks for transitions and state names in the rendered ASL."""

import runpy
from pathlib import Path
import unittest


validator = runpy.run_path(str(Path(__file__).with_name("validate-demo.py")))


class TeardownWorkflowTests(unittest.TestCase):
    def setUp(self):
        props = validator["TEMPLATES"]["expiry"]["Resources"]["TeardownMachine"]["Properties"]
        self.workflow = validator["parse_asl"](validator["teardown_definition_string"](props))

    def test_rendered_workflow_is_valid(self):
        validator["validate_state_graph"](self.workflow)

    def test_rejects_the_original_duplicate_in_map_and_outer_scope(self):
        outer = self.workflow["States"]
        inner = outer["DeleteStacks"]["ItemProcessor"]["States"]
        outer["Done"] = outer.pop("TeardownSucceeded")
        outer["Finish"]["Default"] = "Done"
        inner["Done"] = inner.pop("StackCleanupSucceeded")
        for name in ("Check", "PollCheck", "DescribeError"):
            inner[name]["Choices"][0]["Next"] = "Done"
        with self.assertRaisesRegex(AssertionError, "duplicate state name 'Done'"):
            validator["validate_state_graph"](self.workflow)

    def test_rejects_duplicate_names_across_parallel_branches(self):
        branch = {"StartAt": "Repeated", "States": {"Repeated": {"Type": "Succeed"}}}
        scope = {"StartAt": "Run", "States": {
            "Run": {"Type": "Parallel", "Branches": [branch, branch], "End": True},
        }}
        with self.assertRaisesRegex(AssertionError, "duplicate state name 'Repeated'"):
            validator["validate_state_graph"](scope)

    def test_rejects_duplicate_json_keys_before_they_are_overwritten(self):
        with self.assertRaisesRegex(AssertionError, "Duplicate JSON key in ASL: 'Repeated'"):
            validator["parse_asl"]('{"States":{"Repeated":{},"Repeated":{}}}')

    def test_rejects_invalid_transitions_in_all_reference_fields(self):
        processor = self.workflow["States"]["DeleteStacks"]["ItemProcessor"]
        states = processor["States"]
        for obj, key, path in (
            (processor, "StartAt", "/StartAt"),
            (states["Delete"], "Next", "/Delete/Next"),
            (states["Check"], "Default", "/Check/Default"),
            (states["Check"]["Choices"][0], "Next", "/Check/Choices/0/Next"),
            (states["Delete"]["Catch"][0], "Next", "/Delete/Catch/0/Next"),
        ):
            with self.subTest(path=path):
                previous = obj[key]
                obj[key] = "TeardownSucceeded"  # Exists in the outer scope only.
                try:
                    with self.assertRaisesRegex(AssertionError, path + ": invalid local state target"):
                        validator["validate_state_graph"](self.workflow)
                finally:
                    obj[key] = previous


if __name__ == "__main__":
    unittest.main()
