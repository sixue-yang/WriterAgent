from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from types import SimpleNamespace

from apps.api.writer_agent_api.services.gate_service import GateService
from apps.api.writer_agent_api.services.material_library_service import MaterialLibraryService
from apps.api.writer_agent_api.services.workspace_service import WorkspaceService


class FakeWorkspace:
    def __init__(self, *, characters=None, current_phase="character"):
        self.characters = characters or []
        self.current_phase = current_phase

    def get_project_phase_state(self, project_id):
        return {"intake_status": "completed", "current_phase": self.current_phase}

    def list_story_assets(self, project_id):
        return []

    def list_characters(self, project_id):
        return self.characters

    def list_volumes(self, project_id):
        return []

    def list_chapters(self, project_id):
        return []

    def list_foreshadows(self, project_id):
        return []

    def list_relationships(self, project_id):
        return []

    def get_chapter_outline(self, chapter_id):
        return None

    def get_project(self, project_id):
        return SimpleNamespace(genre="玄幻", story_core="主角凭唯一词条逆袭。")


def _character(name):
    return {
        "name": name,
        "storyRole": "supporting",
        "primaryFunction": "推动冲突",
        "externalGoal": "争夺资源",
        "internalGap": "认知盲区",
    }


def test_character_phase_requires_at_least_five_characters():
    gate = GateService(FakeWorkspace(characters=[_character("A"), _character("B"), _character("C")]))

    missing = gate.validate_phase("project-1", "character")

    assert "characters≥5" in missing


def test_phase_status_uses_asset_completion_not_only_current_phase():
    gate = GateService(FakeWorkspace(characters=[_character(str(i)) for i in range(5)], current_phase="character"))

    status = gate.to_phase_status("project-1", current_phase="character")
    story_core = next(item for item in status.phases if item.key == "story_core")
    character = next(item for item in status.phases if item.key == "character")

    assert story_core.status == "blocked"
    assert character.status == "in_progress"
    assert "relationships≥1" in character.missing


def test_phase_status_concurrent_reads_do_not_corrupt_shared_sqlite_state(tmp_path: Path):
    materials = MaterialLibraryService(tmp_path / "materials.db")
    workspace = WorkspaceService(tmp_path / "workspace.db", materials)
    project_id = workspace.create_project("并发阶段状态", genre="都市异能").project.id
    gate = GateService(workspace)

    def read_status(_):
        return gate.to_phase_status(project_id, current_phase="genre_positioning").current_phase

    errors = []
    with ThreadPoolExecutor(max_workers=16) as pool:
        futures = [pool.submit(read_status, i) for i in range(240)]
        for future in futures:
            try:
                assert future.result() == "genre_positioning"
            except Exception as exc:
                errors.append(exc)

    assert errors == []
