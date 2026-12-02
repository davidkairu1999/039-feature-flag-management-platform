"""Strict canonical identifiers and whole-percent configuration contracts."""

from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator

from .db import MAX_HISTORY

EnvironmentID = Literal["development", "staging"]
FlagKey = Annotated[str, Field(pattern=r"^[a-z][a-z0-9_]{0,63}$")]
SubjectID = Annotated[str, Field(pattern=r"^SYN-[A-Z0-9-]{1,24}$")]


class Model(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)

    @field_validator("*", mode="before")
    @classmethod
    def valid_text(cls, value):
        if isinstance(value, str):
            if "\x00" in value:
                raise ValueError("Text cannot contain NUL characters")
            try:
                value.encode("utf-8")
            except UnicodeEncodeError as exc:
                raise ValueError("Text must contain valid Unicode characters") from exc
        return value


class ProjectInput(Model):
    name: str = Field(min_length=1, max_length=80)
    description: str = Field(max_length=240)

    @field_validator("name", mode="before")
    @classmethod
    def trim_name(cls, value):
        return value.strip() if isinstance(value, str) else value


class Project(ProjectInput):
    id: str
    created_at: str


class Environment(Model):
    id: EnvironmentID
    name: str


class Config(Model):
    description: str = Field(max_length=1000)
    enabled: bool
    rollout_percent: int = Field(strict=True, ge=0, le=100)


class FlagInput(Config):
    key: FlagKey


class FlagUpdate(Config):
    expected_revision: int = Field(strict=True, ge=1, le=MAX_HISTORY)


class Flag(Config):
    id: str
    project_id: str
    environment: EnvironmentID
    key: FlagKey
    revision: int
    created_at: str
    updated_at: str


class History(Model):
    id: str
    project_id: str
    environment: EnvironmentID
    flag_id: str
    revision: int
    operation: Literal["created", "updated"]
    previous: Config | None
    current: Config
    created_at: str


class Detail(Model):
    flag: Flag
    history: list[History]


class EvaluationInput(Model):
    flag_key: FlagKey
    subject_id: SubjectID


class Evaluation(Model):
    project_id: str
    environment: EnvironmentID
    flag_key: FlagKey
    subject_id: SubjectID
    result: bool
    reason: Literal[
        "missing", "disabled", "zero_rollout", "full_rollout", "included", "excluded"
    ]
    enabled: bool | None
    rollout_percent: int | None
    revision: int | None
    bucket: int
    threshold: int | None
    algorithm: Literal["sha256-json-v1"]


class Health(Model):
    status: Literal["ok"]
    application: Literal["project100-flags"]
    schema_version: Literal[1]
