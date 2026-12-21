from __future__ import annotations

from typing import Annotated, Any

from fastapi import APIRouter, HTTPException, Query, Response, status
from fastapi.responses import PlainTextResponse

from api_server.app.api.dependencies import RuntimeDep, SessionDep
from api_server.app.remote.engines import read_defaults
from api_server.app.remote.launch_script import render_script
from api_server.app.schemas import (
    CommandPreview,
    EngineDefaultsQuery,
    ImportConflict,
    ImportResult,
    LaunchScript,
    ListEnvelope,
    ProfileCreate,
    ProfileExport,
    ProfileOrder,
    ProfileRead,
    ProfileUpdate,
)
from api_server.app.services import profiles as profile_service

router = APIRouter()


@router.get("/profiles", response_model=ListEnvelope[ProfileRead])
async def list_profiles(session: SessionDep, runtime: RuntimeDep) -> ListEnvelope[ProfileRead]:
    items = await profile_service.list_profiles(session, runtime)
    return ListEnvelope(items=items, total=len(items))


@router.post("/profiles", response_model=ProfileRead, status_code=status.HTTP_201_CREATED)
async def create_profile(
    payload: ProfileCreate, session: SessionDep, runtime: RuntimeDep
) -> ProfileRead:
    profile = await profile_service.create_profile(session, payload)
    return await profile_service.read_profile(session, runtime, profile)


@router.put("/profiles/order", response_model=ListEnvelope[ProfileRead])
async def reorder_profiles(
    payload: ProfileOrder, session: SessionDep, runtime: RuntimeDep
) -> ListEnvelope[ProfileRead]:
    await profile_service.reorder_profiles(session, payload.ids)
    items = await profile_service.list_profiles(session, runtime)
    return ListEnvelope(items=items, total=len(items))


@router.post("/profiles/preview-command", response_model=CommandPreview)
async def preview_command(payload: ProfileCreate) -> CommandPreview:
    argv = profile_service.build_argv(payload)
    return CommandPreview(command=profile_service.preview_command(payload), argv=argv)


@router.post("/profiles/engine-defaults", response_model=dict[str, Any] | None)
async def engine_defaults(
    payload: EngineDefaultsQuery, runtime: RuntimeDep
) -> dict[str, Any] | None:
    """What the engine's own config files give the settings a profile leaves empty."""
    try:
        return await read_defaults(runtime.executor, payload)
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc


@router.get("/profiles/export", response_model=ProfileExport)
async def export_profiles(
    session: SessionDep,
    response: Response,
    profile_ids: Annotated[list[str] | None, Query(alias="id")] = None,
) -> ProfileExport:
    document = await profile_service.export_profiles(session, profile_ids)
    response.headers["Content-Disposition"] = 'attachment; filename="llm-cp-profiles.json"'
    return document


@router.post("/profiles/import", response_model=ImportResult)
async def import_profiles(
    payload: ProfileExport, session: SessionDep, on_conflict: ImportConflict = "skip"
) -> ImportResult:
    return await profile_service.import_profiles(session, payload, on_conflict)


@router.post("/profiles/parse-script", response_model=ProfileCreate)
async def parse_script(payload: LaunchScript, runtime: RuntimeDep) -> ProfileCreate:
    """Read a launch script into profile settings, to be reviewed and then created."""
    return await profile_service.profile_from_script(runtime, payload)


@router.get("/profiles/{profile_id}/script", response_class=PlainTextResponse)
async def export_script(profile_id: str, session: SessionDep) -> PlainTextResponse:
    profile = await profile_service.get_profile(session, profile_id)
    return PlainTextResponse(render_script(profile), media_type="text/x-shellscript")


@router.get("/profiles/{profile_id}", response_model=ProfileRead)
async def get_profile(profile_id: str, session: SessionDep, runtime: RuntimeDep) -> ProfileRead:
    profile = await profile_service.get_profile(session, profile_id)
    return await profile_service.read_profile(session, runtime, profile)


@router.patch("/profiles/{profile_id}", response_model=ProfileRead)
async def update_profile(
    profile_id: str, payload: ProfileUpdate, session: SessionDep, runtime: RuntimeDep
) -> ProfileRead:
    profile = await profile_service.get_profile(session, profile_id)
    profile = await profile_service.update_profile(session, profile, payload)
    return await profile_service.read_profile(session, runtime, profile)


@router.post(
    "/profiles/{profile_id}/duplicate",
    response_model=ProfileRead,
    status_code=status.HTTP_201_CREATED,
)
async def duplicate_profile(
    profile_id: str, session: SessionDep, runtime: RuntimeDep
) -> ProfileRead:
    profile = await profile_service.get_profile(session, profile_id)
    clone = await profile_service.duplicate_profile(session, profile)
    return await profile_service.read_profile(session, runtime, clone)


@router.delete("/profiles/{profile_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_profile(profile_id: str, session: SessionDep, runtime: RuntimeDep) -> None:
    profile = await profile_service.get_profile(session, profile_id)
    await profile_service.delete_profile(session, runtime, profile)
