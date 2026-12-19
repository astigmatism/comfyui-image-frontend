from __future__ import annotations

import math
from typing import Annotated, Any, Literal
from uuid import UUID

from pydantic import Field, StringConstraints, field_validator, model_validator

from .schemas import APIModel

# A checkpoint identity as a Demo Reel entry records it: the hash of the workflow control, its
# value, the graph, and the source key. 68 characters is that hash's own width, so a value longer
# than this was not produced by it and could never match an entry.
CheckpointId = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=68)]


class DemoReelSlot(APIModel):
    id: UUID
    title: str = Field(default="", max_length=120)
    prompt: str = Field(min_length=1, max_length=100_000)
    resolutions: dict[str, dict[str, int]] = Field(default_factory=dict)

    @field_validator("prompt")
    @classmethod
    def nonblank(cls, value: str) -> str:
        if not value.strip():
            raise ValueError("Enter a prompt for every slot.")
        return value


class DemoReelRecipe(APIModel):
    source_key: str = Field(min_length=1, max_length=64)
    parameters: dict[str, Any] = Field(default_factory=dict)
    strength: float = Field(default=1.0, gt=0, allow_inf_nan=False)


class DemoReelUpdate(APIModel):
    revision: int = Field(ge=0)
    paused: bool = False
    # The administrator's "generate now" switch, saved with the rest of the settings the same way
    # the pause switch is. Saving is a work act: it clears an in-progress generate-now the way any
    # other work does, and this document is what puts it back.
    generate_now: bool = False
    rating_user_id: UUID | None = None
    thumbnail_checkpoint_id: str | None = Field(default=None, max_length=68)
    # None is "automatic": develop every checkpoint the rating account ranks A or B. A list, even
    # an empty one, is a choice, and only the checkpoints in it are developed. Which checkpoints
    # are on the list never takes part in what an image is, so changing it invalidates nothing --
    # it asks the matrix for fewer or more whole images.
    qualifying_checkpoint_ids: list[CheckpointId] | None = Field(default=None, max_length=64)
    slots: list[DemoReelSlot] = Field(default_factory=list, max_length=100)
    recipes: dict[str, DemoReelRecipe] = Field(default_factory=dict)
    strengths: dict[str, dict[str, float]] = Field(default_factory=dict)

    @field_validator("thumbnail_checkpoint_id", mode="before")
    @classmethod
    def blank_checkpoint(cls, value: Any) -> Any:
        # An empty choice means "no preference": every LoRA picture keeps coming from the
        # highest-ranked first-slot image. The settings offer "" for that choice, and storing an
        # empty string instead of NULL would have to be translated on every read.
        if isinstance(value, str) and not value.strip():
            return None
        return value

    @model_validator(mode="after")
    def bounded(self) -> DemoReelUpdate:
        if len({slot.id for slot in self.slots}) != len(self.slots):
            raise ValueError("Slot IDs must be unique.")
        if len(self.model_dump_json()) > 2_000_000:
            raise ValueError("Demo Reel settings exceed the size limit.")
        for strengths in self.strengths.values():
            if any(not math.isfinite(value) or value <= 0 for value in strengths.values()):
                raise ValueError("Strength overrides must be positive finite numbers.")
        return self


class DemoReelAction(APIModel):
    """An administrator's act on the reel itself.

    Personal acts — favoriting, downloading, copying — are gallery acts on a gallery full of
    other people's images, and they read and write the account's own rows. These change what the
    reel is developing, so only an administrator performs them, and only here.

    ``pause``/``resume`` and ``generate_now``/``back_to_auto`` are two appliance-wide switches:
    one stops or restarts the idle worker, and the other starts it immediately without the quiet
    period or hands it back to the timer. ``generate_now`` resumes a paused worker as one act,
    because "show me progress" is one intent. All four are revision-checked like the settings.
    """

    action: Literal[
        "delete", "regenerate", "retry", "pause", "resume", "generate_now", "back_to_auto"
    ]
    generation_ids: list[str] = Field(default_factory=list, max_length=1000)
    revision: int | None = Field(default=None, ge=0)


class DemoReelEnabled(APIModel):
    """Whether this LoRA takes part in the Demo Reel, set by an administrator per LoRA."""

    enabled: bool
