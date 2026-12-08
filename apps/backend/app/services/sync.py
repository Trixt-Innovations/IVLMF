from __future__ import annotations

import re
import threading
from datetime import date, datetime, timezone
from decimal import Decimal
from typing import Any
from uuid import UUID, uuid4

from sqlalchemy import func, select, text
from sqlalchemy.orm import Session

from app.models import (
    AIPrediction,
    DatasetItem,
    DatasetValveSplit,
    DigitalTwinState,
    DigitalValvePassport,
    EdgeDevice,
    FailureRecord,
    MaintenanceRecommendation,
    SyncLog,
    Valve,
    ValveTestRecord,
    WorkshopVisit,
)
from app.schemas import (
    CloudPullRequest,
    CloudPullResponse,
    CloudSyncPushRequest,
    CloudSyncPushResponse,
    SyncAckRequest,
    SyncAckResponse,
    SyncExportBundle,
    SyncImportRequest,
    SyncImportResponse,
    SyncLogOut,
    SyncPreviewItemOut,
    SyncPreviewResponse,
    SyncStatusResponse,
    ValveIdRemapping,
)
from app.services.retraining import (
    get_dataset_and_model_lineage,
    ingest_synced_tests_and_retrain,
)

JETSON_DEVICE_NAME = "IVLMF-Jetson-Orin-Nano"
CLOUD_SYNC_ADVISORY_LOCK_KEY = 748291045
_CLOUD_SYNC_THREAD_LOCK = threading.RLock()
_IVLMF_TAG_RE = re.compile(r"^IVLMF-(\d+)$", re.IGNORECASE)


def _ensure_utc(dt: datetime | None) -> datetime | None:
    if dt is None:
        return None
    if dt.tzinfo is None:
        return dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc)


def _parse_dt(val: Any) -> datetime | None:
    if val is None:
        return None
    if isinstance(val, datetime):
        return _ensure_utc(val)
    text_val = str(val).strip()
    if not text_val:
        return None
    if text_val.endswith("Z"):
        text_val = text_val[:-1] + "+00:00"
    return _ensure_utc(datetime.fromisoformat(text_val))


def _parse_date(val: Any) -> date | None:
    if val is None:
        return None
    if isinstance(val, date) and not isinstance(val, datetime):
        return val
    if isinstance(val, datetime):
        return val.date()
    text_val = str(val).strip()
    return date.fromisoformat(text_val[:10]) if text_val else None


def _dec_or_none(val: Any) -> Decimal | None:
    if val is None:
        return None
    return Decimal(str(val))


def _serialize_row(obj: Any) -> dict[str, Any]:
    out: dict[str, Any] = {}
    for col in obj.__table__.columns:
        val = getattr(obj, col.name)
        if isinstance(val, UUID):
            out[col.name] = str(val)
        elif isinstance(val, Decimal):
            out[col.name] = float(val)
        elif isinstance(val, datetime):
            out[col.name] = _ensure_utc(val).isoformat()  # type: ignore[union-attr]
        elif isinstance(val, date):
            out[col.name] = val.isoformat()
        else:
            out[col.name] = val
    return out


def _parse_ivlmf_seq(tag: str | None) -> int | None:
    if not tag:
        return None
    m = _IVLMF_TAG_RE.match(str(tag).strip())
    return int(m.group(1)) if m else None


def _format_ivlmf_tag(seq: int) -> str:
    return f"IVLMF-{seq:06d}"


def _derive_passport_and_qr(valve_tag: str) -> tuple[str, str]:
    pp = f"DVP-{valve_tag}"
    return pp, f"ivlmf://passport/{pp}"


def _get_highest_ivlmf_sequence(session: Session) -> int:
    tags = session.scalars(
        select(Valve.valve_tag).where(Valve.valve_tag.ilike("IVLMF-%"))
    ).all()
    max_num = 0
    for t in tags:
        seq = _parse_ivlmf_seq(t)
        if seq is not None and seq > max_num:
            max_num = seq
    return max_num


def _get_highest_ivlmf_valve_id(session: Session) -> UUID | None:
    rows = session.execute(
        select(Valve.valve_id, Valve.valve_tag).where(Valve.valve_tag.ilike("IVLMF-%"))
    ).all()
    best_id: UUID | None = None
    best_seq = -1
    for v_id, v_tag in rows:
        seq = _parse_ivlmf_seq(v_tag)
        if seq is not None and seq > best_seq:
            best_seq = seq
            best_id = v_id
    return best_id


def _allocate_next_free_tag(
    session: Session,
    start_seq: int,
    reserved_tags_upper: set[str],
) -> tuple[str, int]:
    seq = max(1, start_seq)
    while True:
        candidate = _format_ivlmf_tag(seq)
        cand_upper = candidate.upper()
        cand_pp_upper = f"DVP-{cand_upper}"
        if cand_upper not in reserved_tags_upper:
            valve_exists = session.scalar(
                select(Valve.valve_id).where(func.upper(Valve.valve_tag) == cand_upper).limit(1)
            )
            pp_exists = session.scalar(
                select(DigitalValvePassport.passport_id)
                .where(func.upper(DigitalValvePassport.passport_number) == cand_pp_upper)
                .limit(1)
            )
            if valve_exists is None and pp_exists is None:
                reserved_tags_upper.add(cand_upper)
                return candidate, seq + 1
        seq += 1


def _acquire_cloud_sync_lock(session: Session) -> None:
    bind = session.get_bind()
    if bind is not None and bind.dialect.name == "postgresql":
        session.execute(
            text("SELECT pg_advisory_xact_lock(:lock_key)"),
            {"lock_key": CLOUD_SYNC_ADVISORY_LOCK_KEY},
        )


def _get_or_create_edge_device(
    session: Session,
    *,
    device_name: str,
    device_type: str,
    serial_number: str | None = None,
) -> EdgeDevice:
    now_utc = datetime.now(timezone.utc)
    dev = session.scalar(select(EdgeDevice).where(EdgeDevice.device_name == device_name))
    if dev is None:
        dev = EdgeDevice(
            device_id=uuid4(),
            device_name=device_name,
            device_type=device_type,
            device_serial_number=serial_number,
            software_version="0.1.0",
            database_version="0001_initial_schema",
            last_seen_at=now_utc,
            device_status="ACTIVE",
        )
        session.add(dev)
        session.flush()
    else:
        dev.last_seen_at = now_utc
        if serial_number and not dev.device_serial_number:
            dev.device_serial_number = serial_number
    return dev


def _get_synced_valve_and_test_ids(session: Session) -> tuple[set[UUID], set[UUID]]:
    """Return valve IDs and imported test IDs already synced (seeded, acknowledged uploads, or downloaded imports)."""
    synced_valves: set[UUID] = set(session.scalars(select(DatasetValveSplit.valve_id)).all())
    imported_tests: set[UUID] = set()

    logs = session.scalars(
        select(SyncLog).where(
            SyncLog.sync_status.in_(("COMPLETED", "PARTIAL")),
        )
    ).all()
    for log in logs:
        if not isinstance(log.error_details, dict):
            continue
        for key in ("exported_valve_ids", "imported_valve_ids"):
            raw_ids = log.error_details.get(key)
            if isinstance(raw_ids, list):
                for item in raw_ids:
                    try:
                        synced_valves.add(UUID(str(item)))
                    except ValueError:
                        continue
        raw_tests = log.error_details.get("imported_test_ids")
        if isinstance(raw_tests, list):
            for item in raw_tests:
                try:
                    imported_tests.add(UUID(str(item)))
                except ValueError:
                    continue
    return synced_valves, imported_tests


def _collect_delta_rows(
    session: Session,
    since: datetime | None = None,
) -> dict[str, list[Any]]:
    """Collect newly tested valve records AND newly created test-less offline passports awaiting upload."""
    since_utc = _ensure_utc(since)
    synced_valve_ids, imported_test_ids = _get_synced_valve_and_test_ids(session)

    ingested_test_ids_subq = select(DatasetItem.item_ref_id).where(
        DatasetItem.item_type == "TEST"
    )
    tests_stmt = (
        select(ValveTestRecord)
        .join(WorkshopVisit, WorkshopVisit.visit_id == ValveTestRecord.visit_id)
        .where(ValveTestRecord.test_id.not_in(ingested_test_ids_subq))
    )
    if imported_test_ids:
        tests_stmt = tests_stmt.where(ValveTestRecord.test_id.not_in(imported_test_ids))
    if since_utc is not None:
        tests_stmt = tests_stmt.where(WorkshopVisit.created_at >= since_utc)

    unsynced_tests = list(session.scalars(tests_stmt).all())

    # Also collect newly created offline passports that do not yet have a bench test
    visited_valve_ids = set(session.scalars(select(WorkshopVisit.valve_id).distinct()).all())
    excluded_testless = synced_valve_ids | visited_valve_ids

    testless_stmt = select(Valve)
    if excluded_testless:
        testless_stmt = testless_stmt.where(Valve.valve_id.not_in(excluded_testless))
    if since_utc is not None:
        testless_stmt = testless_stmt.where(Valve.created_at >= since_utc)
    new_testless_valves = list(session.scalars(testless_stmt).all())

    if not unsynced_tests and not new_testless_valves:
        return {
            "valves": [],
            "passports": [],
            "visits": [],
            "test_records": [],
            "ai_predictions": [],
            "recommendations": [],
            "twin_states": [],
            "failure_records": [],
        }

    unsynced_test_ids = {t.test_id for t in unsynced_tests}
    unsynced_test_id_strs = {str(tid) for tid in unsynced_test_ids}
    unsynced_visit_ids = {t.visit_id for t in unsynced_tests}
    unsynced_visit_id_strs = {str(vid) for vid in unsynced_visit_ids}

    visits = (
        list(
            session.scalars(
                select(WorkshopVisit).where(WorkshopVisit.visit_id.in_(unsynced_visit_ids))
            ).all()
        )
        if unsynced_visit_ids
        else []
    )
    unsynced_valve_ids = {w.valve_id for w in visits} | {v.valve_id for v in new_testless_valves}

    valves = list(
        session.scalars(
            select(Valve).where(Valve.valve_id.in_(unsynced_valve_ids))
        ).all()
    )
    passports = list(
        session.scalars(
            select(DigitalValvePassport).where(
                DigitalValvePassport.valve_id.in_(unsynced_valve_ids)
            )
        ).all()
    )

    candidate_preds = (
        list(
            session.scalars(
                select(AIPrediction).where(AIPrediction.valve_id.in_(unsynced_valve_ids))
            ).all()
        )
        if unsynced_test_ids
        else []
    )
    ai_predictions = [
        p
        for p in candidate_preds
        if isinstance(p.input_data_reference, dict)
        and (
            str(p.input_data_reference.get("test_id")) in unsynced_test_id_strs
            or str(p.input_data_reference.get("visit_id")) in unsynced_visit_id_strs
        )
    ]

    recommendations = (
        list(
            session.scalars(
                select(MaintenanceRecommendation).where(
                    MaintenanceRecommendation.visit_id.in_(unsynced_visit_ids)
                )
            ).all()
        )
        if unsynced_visit_ids
        else []
    )
    twin_states = list(
        session.scalars(
            select(DigitalTwinState).where(
                DigitalTwinState.valve_id.in_(unsynced_valve_ids)
            )
        ).all()
    )
    failure_records = (
        list(
            session.scalars(
                select(FailureRecord).where(FailureRecord.test_id.in_(unsynced_test_ids))
            ).all()
        )
        if unsynced_test_ids
        else []
    )

    return {
        "valves": valves,
        "passports": passports,
        "visits": visits,
        "test_records": unsynced_tests,
        "ai_predictions": ai_predictions,
        "recommendations": recommendations,
        "twin_states": twin_states,
        "failure_records": failure_records,
    }


def _prune_stale_pending_logs(session: Session, current_total_records: int) -> None:
    """Remove orphaned or duplicate PENDING upload logs so only at most one valid PENDING log exists."""
    pending_logs = list(
        session.scalars(
            select(SyncLog)
            .where(
                SyncLog.sync_direction == "UPLOAD",
                SyncLog.sync_status == "PENDING",
            )
            .order_by(SyncLog.sync_started_at.desc())
        ).all()
    )
    if current_total_records == 0:
        for log in pending_logs:
            session.delete(log)
    elif len(pending_logs) > 1:
        for extra_log in pending_logs[1:]:
            session.delete(extra_log)


def _apply_valve_remappings(
    session: Session,
    remappings: list[ValveIdRemapping],
) -> list[ValveIdRemapping]:
    """Two-phase rename of valve tags, passport numbers, and QR URIs so swaps/chains never hit UniqueViolation."""
    if not remappings:
        return []

    now_utc = datetime.now(timezone.utc)
    by_valve_id: dict[UUID, ValveIdRemapping] = {r.valve_id: r for r in remappings}

    # Resolve valves that actually exist and need renaming
    target_valves: list[tuple[Valve, DigitalValvePassport | None, ValveIdRemapping]] = []
    for v_id, remap in by_valve_id.items():
        valve = session.get(Valve, v_id)
        if valve is None:
            continue
        passport = session.scalar(
            select(DigitalValvePassport).where(DigitalValvePassport.valve_id == v_id)
        )
        needs_valve_rename = valve.valve_tag.upper() != remap.new_valve_tag.upper()
        needs_pp_rename = passport is not None and (
            (passport.passport_number or "").upper() != remap.new_passport_number.upper()
            or (passport.qr_code_value or "") != remap.new_qr_code_value
        )
        if needs_valve_rename or needs_pp_rename:
            target_valves.append((valve, passport, remap))

    if not target_valves:
        return []

    remapped_ids = {v.valve_id for v, _, _ in target_valves}
    reserved_tags_upper = {r.new_valve_tag.upper() for _, _, r in target_valves}
    start_seq = max(
        _get_highest_ivlmf_sequence(session),
        max((_parse_ivlmf_seq(r.new_valve_tag) or 0 for _, _, r in target_valves), default=0),
    ) + 1

    # Check if any OTHER local valve (not in target_valves) currently occupies a desired new tag/passport_number.
    # If so, bump that local unpushed valve out of the way in the same two-phase transaction.
    bystander_renames: list[tuple[Valve, DigitalValvePassport | None, ValveIdRemapping]] = []
    for _, _, remap in target_valves:
        occupant = session.scalar(
            select(Valve).where(func.upper(Valve.valve_tag) == remap.new_valve_tag.upper())
        )
        if occupant is not None and occupant.valve_id not in remapped_ids:
            remapped_ids.add(occupant.valve_id)
            occ_pp = session.scalar(
                select(DigitalValvePassport).where(DigitalValvePassport.valve_id == occupant.valve_id)
            )
            new_tag, start_seq = _allocate_next_free_tag(session, start_seq, reserved_tags_upper)
            new_pp, new_qr = _derive_passport_and_qr(new_tag)
            bystander_renames.append(
                (
                    occupant,
                    occ_pp,
                    ValveIdRemapping(
                        valve_id=occupant.valve_id,
                        old_valve_tag=occupant.valve_tag,
                        new_valve_tag=new_tag,
                        old_passport_number=occ_pp.passport_number if occ_pp else None,
                        new_passport_number=new_pp,
                        new_qr_code_value=new_qr,
                        reason=(
                            f"Shifted local valve from '{occupant.valve_tag}' to '{new_tag}' "
                            f"to make room for cloud-assigned '{remap.new_valve_tag}'."
                        ),
                    ),
                )
            )

    all_renames = target_valves + bystander_renames

    # Phase 1: Move all affected valves/passports to temporary unique placeholders
    for valve, passport, _ in all_renames:
        suffix = valve.valve_id.hex[:12]
        valve.valve_tag = f"__REMAP_{suffix}"
        if passport is not None:
            passport.passport_number = f"__REMAP_PP_{suffix}"
    session.flush()

    # Phase 2: Assign authoritative final tags, passport numbers, and QR URIs
    applied: list[ValveIdRemapping] = []
    for valve, passport, remap in all_renames:
        valve.valve_tag = remap.new_valve_tag
        valve.updated_at = now_utc
        if passport is not None:
            passport.passport_number = remap.new_passport_number
            passport.qr_code_value = remap.new_qr_code_value
            passport.passport_version = (passport.passport_version or 1) + 1
        applied.append(remap)
    session.flush()
    return applied


def _build_cloud_delta(
    session: Session,
    *,
    since: datetime | None,
    exclude_valve_ids: set[UUID],
    force_include_valve_ids: set[UUID],
    max_valves: int = 120,
) -> dict[str, list[dict[str, Any]]]:
    """Build a compact delta of peer-workbench records committed on Cloud for the tablet to ferry back."""
    since_utc = _ensure_utc(since)
    selected_ids: set[UUID] = set(force_include_valve_ids) - exclude_valve_ids

    # Always include the highest-sequence IVLMF-* valve so the receiving Jetson's local counter jumps ahead
    highest_id = _get_highest_ivlmf_valve_id(session)
    if highest_id is not None and highest_id not in exclude_valve_ids:
        selected_ids.add(highest_id)

    if since_utc is not None:
        updated_valves = session.scalars(
            select(Valve.valve_id)
            .where(Valve.updated_at >= since_utc)
            .order_by(Valve.updated_at.desc())
            .limit(max_valves)
        ).all()
        visit_valves = session.scalars(
            select(WorkshopVisit.valve_id)
            .where(WorkshopVisit.created_at >= since_utc)
            .distinct()
            .limit(max_valves)
        ).all()
        for v_id in list(updated_valves) + list(visit_valves):
            if v_id not in exclude_valve_ids and len(selected_ids) < max_valves:
                selected_ids.add(v_id)
    else:
        recent_valves = session.scalars(
            select(Valve.valve_id)
            .order_by(Valve.updated_at.desc())
            .limit(min(50, max_valves))
        ).all()
        for v_id in recent_valves:
            if v_id not in exclude_valve_ids and len(selected_ids) < max_valves:
                selected_ids.add(v_id)

    if not selected_ids:
        return {"valves": [], "passports": [], "visits": [], "test_records": []}

    valves = list(
        session.scalars(select(Valve).where(Valve.valve_id.in_(selected_ids))).all()
    )
    passports = list(
        session.scalars(
            select(DigitalValvePassport).where(DigitalValvePassport.valve_id.in_(selected_ids))
        ).all()
    )
    visits = list(
        session.scalars(
            select(WorkshopVisit).where(WorkshopVisit.valve_id.in_(selected_ids))
        ).all()
    )
    visit_ids = {w.visit_id for w in visits}
    tests = (
        list(
            session.scalars(
                select(ValveTestRecord).where(ValveTestRecord.visit_id.in_(visit_ids))
            ).all()
        )
        if visit_ids
        else []
    )

    return {
        "valves": [_serialize_row(v) for v in valves],
        "passports": [_serialize_row(p) for p in passports],
        "visits": [_serialize_row(w) for w in visits],
        "test_records": [_serialize_row(t) for t in tests],
    }


def cloud_pull_state(
    session: Session,
    req: CloudPullRequest,
) -> CloudPullResponse:
    """Git-style Pull before Push: inspect Cloud head, detect IVLMF-XXXXXX tag collisions, and return delta."""
    now_utc = datetime.now(timezone.utc)
    if req.tablet_device_name:
        _get_or_create_edge_device(
            session,
            device_name=req.tablet_device_name,
            device_type="Tablet",
        )

    highest_seq = _get_highest_ivlmf_sequence(session)
    reserved_tags_upper: set[str] = set()
    max_seq_seen = highest_seq

    # Reserve non-conflicting IVLMF-* tags from the candidate list so suggested tags don't clash with each other
    for cand in req.candidate_valves:
        seq = _parse_ivlmf_seq(cand.valve_tag)
        if seq is not None and seq > max_seq_seen:
            max_seq_seen = seq
        reserved_tags_upper.add(cand.valve_tag.strip().upper())

    next_seq = max_seq_seen + 1
    conflicts: list[ValveIdRemapping] = []
    colliding_cloud_valve_ids: set[UUID] = set()
    candidate_ids = {c.valve_id for c in req.candidate_valves}

    for cand in req.candidate_valves:
        cand_tag = cand.valve_tag.strip()
        existing_by_id = session.get(Valve, cand.valve_id)
        if existing_by_id is not None:
            # Same physical valve already exists in Cloud — align to Cloud's authoritative tag if different
            if existing_by_id.valve_tag.upper() != cand_tag.upper():
                cloud_pp = session.scalar(
                    select(DigitalValvePassport).where(
                        DigitalValvePassport.valve_id == existing_by_id.valve_id
                    )
                )
                auth_pp, auth_qr = _derive_passport_and_qr(existing_by_id.valve_tag)
                conflicts.append(
                    ValveIdRemapping(
                        valve_id=cand.valve_id,
                        old_valve_tag=cand_tag,
                        new_valve_tag=existing_by_id.valve_tag,
                        old_passport_number=cand.passport_number or f"DVP-{cand_tag}",
                        new_passport_number=(
                            cloud_pp.passport_number if cloud_pp and cloud_pp.passport_number else auth_pp
                        ),
                        new_qr_code_value=(
                            cloud_pp.qr_code_value if cloud_pp and cloud_pp.qr_code_value else auth_qr
                        ),
                        reason=(
                            f"Valve already registered on cloud as '{existing_by_id.valve_tag}'."
                        ),
                    )
                )
            continue

        existing_by_tag = session.scalar(
            select(Valve).where(func.upper(Valve.valve_tag) == cand_tag.upper())
        )
        if existing_by_tag is not None and existing_by_tag.valve_id != cand.valve_id:
            colliding_cloud_valve_ids.add(existing_by_tag.valve_id)
            new_tag, next_seq = _allocate_next_free_tag(session, next_seq, reserved_tags_upper)
            new_pp, new_qr = _derive_passport_and_qr(new_tag)
            conflicts.append(
                ValveIdRemapping(
                    valve_id=cand.valve_id,
                    old_valve_tag=cand_tag,
                    new_valve_tag=new_tag,
                    old_passport_number=cand.passport_number or f"DVP-{cand_tag}",
                    new_passport_number=new_pp,
                    new_qr_code_value=new_qr,
                    reason=(
                        f"'{cand_tag}' was already claimed offline by another workbench; "
                        f"rearranged to '{new_tag}'."
                    ),
                )
            )

    cloud_delta = _build_cloud_delta(
        session,
        since=req.since,
        exclude_valve_ids=candidate_ids,
        force_include_valve_ids=colliding_cloud_valve_ids,
    )
    delta_count = sum(len(rows) for rows in cloud_delta.values())

    session.commit()
    return CloudPullResponse(
        cloud_head_timestamp=now_utc,
        highest_ivlmf_sequence=highest_seq,
        next_available_tag=_format_ivlmf_tag(highest_seq + 1),
        conflicts=conflicts,
        cloud_delta=cloud_delta,
        delta_record_count=delta_count,
    )


def cloud_push_bundle(
    session: Session,
    req: CloudSyncPushRequest,
) -> CloudSyncPushResponse:
    """Authoritative Git-style Cloud Push with atomic lock and automatic IVLMF-XXXXXX ID rearrangement."""
    with _CLOUD_SYNC_THREAD_LOCK:
        _acquire_cloud_sync_lock(session)
        now_utc = datetime.now(timezone.utc)
        tablet = _get_or_create_edge_device(
            session,
            device_name=req.tablet_device_name or "IVLMF-Workshop-Tablet",
            device_type="Tablet",
        )

        # Preserve pre-rebase old tags from client Pull phase so composed remappings map original -> final
        remappings_by_valve: dict[UUID, ValveIdRemapping] = {
            r.valve_id: r for r in req.client_remappings
        }

        reserved_tags_upper: set[str] = set()
        next_seq = _get_highest_ivlmf_sequence(session) + 1
        effective_tag_by_valve: dict[UUID, str] = {}
        pushed_valve_ids: set[UUID] = set()
        colliding_cloud_valve_ids: set[UUID] = set()

        processed = 0
        succeeded = 0
        failed = 0
        errors: list[str] = []

        # 1. Upsert Valves with atomic tag-conflict resolution
        for v_data in req.bundle.payload.get("valves", []):
            processed += 1
            try:
                v_id = UUID(str(v_data["valve_id"])) if v_data.get("valve_id") else uuid4()
                pushed_valve_ids.add(v_id)
                incoming_tag = str(v_data["valve_tag"]).strip()
                prior_remap = remappings_by_valve.get(v_id)
                original_tag = prior_remap.old_valve_tag if prior_remap else incoming_tag
                original_pp = (
                    prior_remap.old_passport_number
                    if prior_remap
                    else f"DVP-{original_tag}"
                )

                existing_by_id = session.get(Valve, v_id)
                if existing_by_id is not None:
                    effective_tag = existing_by_id.valve_tag
                    effective_tag_by_valve[v_id] = effective_tag
                    reserved_tags_upper.add(effective_tag.upper())

                    if existing_by_id.valve_tag.upper() != original_tag.upper():
                        cloud_pp = session.scalar(
                            select(DigitalValvePassport).where(
                                DigitalValvePassport.valve_id == v_id
                            )
                        )
                        auth_pp, auth_qr = _derive_passport_and_qr(effective_tag)
                        remappings_by_valve[v_id] = ValveIdRemapping(
                            valve_id=v_id,
                            old_valve_tag=original_tag,
                            new_valve_tag=effective_tag,
                            old_passport_number=original_pp,
                            new_passport_number=(
                                cloud_pp.passport_number
                                if cloud_pp and cloud_pp.passport_number
                                else auth_pp
                            ),
                            new_qr_code_value=(
                                cloud_pp.qr_code_value
                                if cloud_pp and cloud_pp.qr_code_value
                                else auth_qr
                            ),
                            reason=(
                                f"Aligned to authoritative cloud tag '{effective_tag}'."
                            ),
                        )

                    incoming_updated = _parse_dt(v_data.get("updated_at"))
                    current_updated = _ensure_utc(existing_by_id.updated_at)
                    if incoming_updated and current_updated and incoming_updated > current_updated:
                        existing_by_id.manufacturer = v_data.get(
                            "manufacturer", existing_by_id.manufacturer
                        )
                        existing_by_id.model_number = v_data.get(
                            "model_number", existing_by_id.model_number
                        )
                        existing_by_id.valve_size = v_data.get(
                            "valve_size", existing_by_id.valve_size
                        )
                        existing_by_id.orifice_designation = v_data.get(
                            "orifice_designation", existing_by_id.orifice_designation
                        )
                        if v_data.get("set_pressure") is not None:
                            existing_by_id.set_pressure = _dec_or_none(v_data["set_pressure"])
                        existing_by_id.installation_location = v_data.get(
                            "installation_location", existing_by_id.installation_location
                        )
                        existing_by_id.operational_status = (
                            v_data.get("operational_status") or existing_by_id.operational_status
                        )
                        existing_by_id.updated_at = now_utc
                else:
                    existing_by_tag = session.scalar(
                        select(Valve).where(func.upper(Valve.valve_tag) == incoming_tag.upper())
                    )
                    if existing_by_tag is not None and existing_by_tag.valve_id != v_id:
                        colliding_cloud_valve_ids.add(existing_by_tag.valve_id)
                        effective_tag, next_seq = _allocate_next_free_tag(
                            session, next_seq, reserved_tags_upper
                        )
                        new_pp, new_qr = _derive_passport_and_qr(effective_tag)
                        remappings_by_valve[v_id] = ValveIdRemapping(
                            valve_id=v_id,
                            old_valve_tag=original_tag,
                            new_valve_tag=effective_tag,
                            old_passport_number=original_pp,
                            new_passport_number=new_pp,
                            new_qr_code_value=new_qr,
                            reason=(
                                f"Concurrent upload collision on '{incoming_tag}'; "
                                f"cloud assigned '{effective_tag}'."
                            ),
                        )
                    else:
                        effective_tag = incoming_tag
                        reserved_tags_upper.add(effective_tag.upper())
                        parsed_seq = _parse_ivlmf_seq(effective_tag)
                        if parsed_seq is not None and parsed_seq >= next_seq:
                            next_seq = parsed_seq + 1

                    effective_tag_by_valve[v_id] = effective_tag

                    # Guard unique serial_number against cross-workbench duplicates
                    serial_val = v_data.get("serial_number")
                    if serial_val:
                        dup_sn = session.scalar(
                            select(Valve.valve_id).where(Valve.serial_number == str(serial_val)).limit(1)
                        )
                        if dup_sn is not None and dup_sn != v_id:
                            serial_val = None

                    session.add(
                        Valve(
                            valve_id=v_id,
                            valve_tag=effective_tag,
                            secondary_reference=v_data.get("secondary_reference"),
                            manufacturer=v_data.get("manufacturer"),
                            model_number=v_data.get("model_number"),
                            serial_number=serial_val,
                            valve_type=v_data.get("valve_type") or "Pressure Relief Valve",
                            valve_size=v_data.get("valve_size"),
                            pressure_class=v_data.get("pressure_class"),
                            orifice_designation=v_data.get("orifice_designation"),
                            service_fluid=v_data.get("service_fluid"),
                            set_pressure=_dec_or_none(v_data.get("set_pressure")),
                            pressure_unit=v_data.get("pressure_unit") or "barg",
                            installation_location=v_data.get("installation_location"),
                            operational_status=v_data.get("operational_status") or "IN_SERVICE",
                            created_at=_parse_dt(v_data.get("created_at")) or now_utc,
                            updated_at=now_utc,
                        )
                    )

                session.flush()
                succeeded += 1
            except Exception as exc:  # noqa: BLE001
                failed += 1
                errors.append(f"valve push error: {exc}")

        # 2. Upsert Passports (always aligned with effective_tag_by_valve)
        for p_data in req.bundle.payload.get("passports", []):
            processed += 1
            try:
                p_id = UUID(str(p_data["passport_id"])) if p_data.get("passport_id") else uuid4()
                v_id = UUID(str(p_data["valve_id"]))
                effective_tag = effective_tag_by_valve.get(v_id)
                if effective_tag is None:
                    v_row = session.get(Valve, v_id)
                    effective_tag = v_row.valve_tag if v_row else None

                remap = remappings_by_valve.get(v_id)
                existing_p = session.get(DigitalValvePassport, p_id) or session.scalar(
                    select(DigitalValvePassport).where(DigitalValvePassport.valve_id == v_id)
                )

                if existing_p is None:
                    if remap is not None:
                        p_num = remap.new_passport_number
                        qr_val = remap.new_qr_code_value
                    elif effective_tag is not None:
                        default_pp, default_qr = _derive_passport_and_qr(effective_tag)
                        candidate_pp = str(p_data.get("passport_number") or default_pp).strip()
                        dup_pp = session.scalar(
                            select(DigitalValvePassport.passport_id)
                            .where(func.upper(DigitalValvePassport.passport_number) == candidate_pp.upper())
                            .limit(1)
                        )
                        p_num = default_pp if dup_pp is not None else candidate_pp
                        qr_val = (
                            default_qr
                            if dup_pp is not None
                            else (p_data.get("qr_code_value") or f"ivlmf://passport/{p_num}")
                        )
                    else:
                        p_num = str(p_data.get("passport_number") or f"DVP-{v_id}")
                        qr_val = p_data.get("qr_code_value") or f"ivlmf://passport/{p_num}"

                    session.add(
                        DigitalValvePassport(
                            passport_id=p_id,
                            valve_id=v_id,
                            passport_number=p_num,
                            qr_code_value=qr_val,
                            passport_status=p_data.get("passport_status") or "ACTIVE",
                            created_at=_parse_dt(p_data.get("created_at")) or now_utc,
                            passport_version=int(p_data.get("passport_version") or 1),
                        )
                    )
                session.flush()
                succeeded += 1
            except Exception as exc:  # noqa: BLE001
                failed += 1
                errors.append(f"passport push error: {exc}")

        # 3. Upsert Visits (conflict-free visit_number shifting if two workshops tested the same valve offline)
        for w_data in req.bundle.payload.get("visits", []):
            processed += 1
            try:
                w_id = UUID(str(w_data["visit_id"])) if w_data.get("visit_id") else uuid4()
                v_id = UUID(str(w_data["valve_id"]))
                v_num = int(w_data["visit_number"])
                existing_by_id = session.get(WorkshopVisit, w_id)
                if existing_by_id is None:
                    existing_same_num = session.scalar(
                        select(WorkshopVisit).where(
                            WorkshopVisit.valve_id == v_id,
                            WorkshopVisit.visit_number == v_num,
                        )
                    )
                    if existing_same_num is not None:
                        max_v = session.scalar(
                            select(func.max(WorkshopVisit.visit_number)).where(
                                WorkshopVisit.valve_id == v_id
                            )
                        )
                        v_num = int(max_v or v_num) + 1

                    session.add(
                        WorkshopVisit(
                            visit_id=w_id,
                            valve_id=v_id,
                            visit_number=v_num,
                            work_order_number=w_data.get("work_order_number"),
                            removal_reason=w_data.get("removal_reason"),
                            date_received=_parse_dt(w_data.get("date_received")) or now_utc,
                            date_completed=_parse_dt(w_data.get("date_completed")),
                            date_returned_to_service=_parse_dt(
                                w_data.get("date_returned_to_service")
                            ),
                            disposition=w_data.get("disposition") or "RELEASED_TO_SERVICE",
                            notes=w_data.get("notes"),
                            created_at=_parse_dt(w_data.get("created_at")) or now_utc,
                        )
                    )
                session.flush()
                succeeded += 1
            except Exception as exc:  # noqa: BLE001
                failed += 1
                errors.append(f"visit push error: {exc}")

        # 4. Upsert Test Records
        for t_data in req.bundle.payload.get("test_records", []):
            processed += 1
            try:
                t_id = UUID(str(t_data["test_id"])) if t_data.get("test_id") else uuid4()
                existing_t = session.get(ValveTestRecord, t_id)
                if existing_t is None:
                    session.add(
                        ValveTestRecord(
                            test_id=t_id,
                            visit_id=UUID(str(t_data["visit_id"])),
                            test_stage=t_data.get("test_stage") or "AS_FOUND",
                            test_type=t_data.get("test_type") or "SET_PRESSURE",
                            test_date=_parse_dt(t_data.get("test_date")),
                            required_set_pressure=_dec_or_none(t_data.get("required_set_pressure")),
                            measured_set_pressure=_dec_or_none(t_data.get("measured_set_pressure")),
                            pop_1_pressure=_dec_or_none(t_data.get("pop_1_pressure")),
                            pop_2_pressure=_dec_or_none(t_data.get("pop_2_pressure")),
                            reseat_pressure=_dec_or_none(t_data.get("reseat_pressure")),
                            height_1_mm=_dec_or_none(t_data.get("height_1_mm")),
                            height_2_mm=_dec_or_none(t_data.get("height_2_mm")),
                            pop_1_text_fail_flag=bool(t_data.get("pop_1_text_fail_flag", False)),
                            pop_2_text_fail_flag=bool(t_data.get("pop_2_text_fail_flag", False)),
                            hgt_2_text_fail_flag=bool(t_data.get("hgt_2_text_fail_flag", False)),
                            remarks=t_data.get("remarks"),
                            test_result=t_data.get("test_result"),
                            data_origin=t_data.get("data_origin") or "REAL",
                        )
                    )
                session.flush()
                succeeded += 1
            except Exception as exc:  # noqa: BLE001
                failed += 1
                errors.append(f"test_record push error: {exc}")

        # 5. Upsert Failure Records
        for f_data in req.bundle.payload.get("failure_records", []):
            processed += 1
            try:
                f_id = UUID(str(f_data["failure_id"])) if f_data.get("failure_id") else uuid4()
                if session.get(FailureRecord, f_id) is None:
                    session.add(
                        FailureRecord(
                            failure_id=f_id,
                            valve_id=UUID(str(f_data["valve_id"])),
                            visit_id=UUID(str(f_data["visit_id"])) if f_data.get("visit_id") else None,
                            test_id=UUID(str(f_data["test_id"])) if f_data.get("test_id") else None,
                            failure_mode=f_data.get("failure_mode"),
                            failure_criterion=f_data.get("failure_criterion") or "Bench test failure",
                            detected_at=_parse_dt(f_data.get("detected_at")),
                            censoring=f_data.get("censoring"),
                            notes=f_data.get("notes"),
                            data_origin=f_data.get("data_origin") or "REAL",
                        )
                    )
                session.flush()
                succeeded += 1
            except Exception as exc:  # noqa: BLE001
                failed += 1
                errors.append(f"failure_record push error: {exc}")

        # 6. Upsert Digital Twin States
        for ts_data in req.bundle.payload.get("twin_states", []):
            processed += 1
            try:
                v_id = UUID(str(ts_data["valve_id"]))
                existing_ts = session.scalar(
                    select(DigitalTwinState).where(DigitalTwinState.valve_id == v_id)
                )
                if existing_ts is None:
                    ts_id = (
                        UUID(str(ts_data["twin_state_id"]))
                        if ts_data.get("twin_state_id")
                        else uuid4()
                    )
                    session.add(
                        DigitalTwinState(
                            twin_state_id=ts_id,
                            valve_id=v_id,
                            operational_status=ts_data.get("operational_status"),
                            health_score=_dec_or_none(ts_data.get("health_score")),
                            degradation_indicator=_dec_or_none(ts_data.get("degradation_indicator")),
                            state_version=int(ts_data.get("state_version") or 1),
                            state_source=ts_data.get("state_source") or "FUSED",
                            state_timestamp=_parse_dt(ts_data.get("state_timestamp")) or now_utc,
                            updated_at=now_utc,
                        )
                    )
                else:
                    incoming_ver = int(ts_data.get("state_version") or 1)
                    if incoming_ver >= existing_ts.state_version:
                        existing_ts.operational_status = ts_data.get(
                            "operational_status", existing_ts.operational_status
                        )
                        if ts_data.get("health_score") is not None:
                            existing_ts.health_score = _dec_or_none(ts_data["health_score"])
                        if ts_data.get("degradation_indicator") is not None:
                            existing_ts.degradation_indicator = _dec_or_none(
                                ts_data["degradation_indicator"]
                            )
                        existing_ts.state_version = max(existing_ts.state_version, incoming_ver)
                        existing_ts.updated_at = now_utc
                session.flush()
                succeeded += 1
            except Exception as exc:  # noqa: BLE001
                failed += 1
                errors.append(f"twin_state push error: {exc}")

        remappings_list = list(remappings_by_valve.values())
        cloud_reference = f"CLOUD-{now_utc.strftime('%Y%m%d%H%M%S')}-{str(req.bundle.sync_id)[:8]}"
        sync_status = "COMPLETED" if failed == 0 else ("PARTIAL" if succeeded > 0 else "FAILED")

        cloud_log = SyncLog(
            sync_id=uuid4(),
            sync_direction="UPLOAD",
            sync_started_at=now_utc,
            sync_completed_at=now_utc,
            records_processed=processed,
            records_succeeded=succeeded,
            records_failed=failed,
            sync_status=sync_status,
            edge_device_id=tablet.device_id,
            cloud_reference=cloud_reference,
            error_details={
                "source_sync_id": str(req.bundle.sync_id),
                "source_device_name": req.bundle.source_device_name,
                "valves_count": len(pushed_valve_ids),
                "remappings": [r.model_dump(mode="json") for r in remappings_list],
                **({"errors": errors} if errors else {}),
            },
        )
        session.add(cloud_log)

        cloud_delta = _build_cloud_delta(
            session,
            since=req.pulled_cloud_head,
            exclude_valve_ids=pushed_valve_ids,
            force_include_valve_ids=colliding_cloud_valve_ids,
        )
        highest_seq = _get_highest_ivlmf_sequence(session)
        session.commit()

        return CloudSyncPushResponse(
            cloud_reference=cloud_reference,
            cloud_head_timestamp=now_utc,
            records_processed=processed,
            records_succeeded=succeeded,
            records_failed=failed,
            remappings=remappings_list,
            cloud_delta=cloud_delta,
            highest_ivlmf_sequence=highest_seq,
            next_available_tag=_format_ivlmf_tag(highest_seq + 1),
        )


def get_sync_status(session: Session) -> SyncStatusResponse:
    jetson_dev = _get_or_create_edge_device(
        session, device_name=JETSON_DEVICE_NAME, device_type="Edge computer"
    )

    last_upload = session.scalar(
        select(SyncLog.sync_completed_at)
        .where(
            SyncLog.sync_direction == "UPLOAD",
            SyncLog.sync_status == "COMPLETED",
        )
        .order_by(SyncLog.sync_completed_at.desc())
        .limit(1)
    )
    last_download = session.scalar(
        select(SyncLog.sync_completed_at)
        .where(
            SyncLog.sync_direction == "DOWNLOAD",
            SyncLog.sync_status == "COMPLETED",
        )
        .order_by(SyncLog.sync_completed_at.desc())
        .limit(1)
    )

    last_upload_utc = _ensure_utc(last_upload)
    delta_rows = _collect_delta_rows(session, None)
    pending_counts = {key: len(items) for key, items in delta_rows.items()}
    total_pending = sum(pending_counts.values())

    _prune_stale_pending_logs(session, total_pending)
    lineage = get_dataset_and_model_lineage(session)

    recent_logs = list(
        session.scalars(
            select(SyncLog).order_by(SyncLog.sync_started_at.desc()).limit(10)
        ).all()
    )
    session.commit()

    return SyncStatusResponse(
        edge_device_name=jetson_dev.device_name or JETSON_DEVICE_NAME,
        edge_device_status=jetson_dev.device_status or "ACTIVE",
        last_completed_upload_at=last_upload_utc,
        last_completed_download_at=_ensure_utc(last_download),
        pending_changes_since_last_upload=pending_counts,
        recent_sync_logs=[
            SyncLogOut(
                sync_id=log.sync_id,
                sync_direction=log.sync_direction,
                sync_started_at=_ensure_utc(log.sync_started_at),
                sync_completed_at=_ensure_utc(log.sync_completed_at),
                records_processed=log.records_processed,
                records_succeeded=log.records_succeeded,
                records_failed=log.records_failed,
                valves_count=(
                    int(log.error_details["valves_count"])
                    if isinstance(log.error_details, dict)
                    and log.error_details.get("valves_count") is not None
                    else (1 if (log.records_processed or 0) > 0 else 0)
                ),
                sync_status=log.sync_status,
                cloud_reference=log.cloud_reference,
            )
            for log in recent_logs
        ],
        **lineage,
    )


def preview_pending_delta(
    session: Session,
    *,
    limit: int = 10,
    offset: int = 0,
) -> SyncPreviewResponse:
    """Return a read-only paginated preview of unsynced valve bench-test bundles & new passports waiting on Jetson."""
    raw_groups = _collect_delta_rows(session, None)
    counts = {key: len(items) for key, items in raw_groups.items()}
    total_records = sum(counts.values())

    valves_by_id = {v.valve_id: v for v in raw_groups["valves"]}
    passports_by_valve = {p.valve_id: p for p in raw_groups["passports"]}
    visits_by_id = {w.visit_id: w for w in raw_groups["visits"]}

    preds_by_visit: dict[str, list[AIPrediction]] = {}
    for p in raw_groups["ai_predictions"]:
        ref = p.input_data_reference if isinstance(p.input_data_reference, dict) else {}
        vid = str(ref.get("visit_id") or "")
        if vid:
            preds_by_visit.setdefault(vid, []).append(p)

    recs_by_visit: dict[UUID, list[MaintenanceRecommendation]] = {}
    for r in raw_groups["recommendations"]:
        if r.visit_id is not None:
            recs_by_visit.setdefault(r.visit_id, []).append(r)

    failures_by_test: dict[UUID, int] = {}
    for f in raw_groups["failure_records"]:
        if f.test_id is not None:
            failures_by_test[f.test_id] = failures_by_test.get(f.test_id, 0) + 1

    def _to_f(val: Decimal | float | None) -> float | None:
        return float(val) if val is not None else None

    all_items: list[tuple[datetime, SyncPreviewItemOut]] = []
    valves_with_tests: set[UUID] = set()
    for t in raw_groups["test_records"]:
        visit = visits_by_id.get(t.visit_id)
        if visit is None:
            continue
        valve = valves_by_id.get(visit.valve_id)
        if valve is None:
            continue
        valves_with_tests.add(valve.valve_id)
        passport = passports_by_valve.get(valve.valve_id)
        v_preds = preds_by_visit.get(str(visit.visit_id), [])
        v_recs = recs_by_visit.get(visit.visit_id, [])
        cond_pred = next(
            (p for p in v_preds if p.prediction_type == "condition_assessment"),
            None,
        )
        latest_rec = v_recs[0] if v_recs else None

        test_dt = (
            _ensure_utc(t.test_date)
            or _ensure_utc(visit.date_received)
            or _ensure_utc(visit.created_at)
        )
        sort_dt = test_dt or datetime.min.replace(tzinfo=timezone.utc)
        bundle_record_count = 2 + len(v_preds) + len(v_recs) + failures_by_test.get(t.test_id, 0)

        all_items.append(
            (
                sort_dt,
                SyncPreviewItemOut(
                    test_id=t.test_id,
                    visit_id=visit.visit_id,
                    valve_id=valve.valve_id,
                    valve_tag=valve.valve_tag,
                    secondary_reference=valve.secondary_reference,
                    passport_number=passport.passport_number if passport else None,
                    manufacturer=valve.manufacturer,
                    visit_number=visit.visit_number,
                    test_date=test_dt,
                    required_set_pressure=_to_f(t.required_set_pressure),
                    pop_1_pressure=_to_f(t.pop_1_pressure),
                    pop_2_pressure=_to_f(t.pop_2_pressure),
                    reseat_pressure=_to_f(t.reseat_pressure),
                    test_result=t.test_result,
                    predicted_condition=cond_pred.predicted_class if cond_pred else None,
                    recommended_action=latest_rec.recommended_action if latest_rec else None,
                    records_in_bundle=bundle_record_count,
                ),
            )
        )

    # Also include newly created offline passports that haven't been bench-tested yet
    for valve in raw_groups["valves"]:
        if valve.valve_id in valves_with_tests:
            continue
        passport = passports_by_valve.get(valve.valve_id)
        created_dt = _ensure_utc(valve.created_at) or datetime.min.replace(tzinfo=timezone.utc)
        all_items.append(
            (
                created_dt,
                SyncPreviewItemOut(
                    test_id=valve.valve_id,
                    visit_id=valve.valve_id,
                    valve_id=valve.valve_id,
                    valve_tag=valve.valve_tag,
                    secondary_reference=valve.secondary_reference,
                    passport_number=passport.passport_number if passport else None,
                    manufacturer=valve.manufacturer,
                    visit_number=0,
                    test_date=created_dt,
                    required_set_pressure=_to_f(valve.set_pressure),
                    pop_1_pressure=None,
                    pop_2_pressure=None,
                    reseat_pressure=None,
                    test_result=None,
                    predicted_condition=None,
                    recommended_action=None,
                    records_in_bundle=2 if passport else 1,
                ),
            )
        )

    all_items.sort(key=lambda pair: (pair[0], pair[1].visit_number), reverse=True)
    ordered = [item for _, item in all_items]
    page_slice = ordered[offset : offset + limit]

    return SyncPreviewResponse(
        total_bundles=len(ordered),
        total_records=total_records,
        counts=counts,
        limit=limit,
        offset=offset,
        items=page_slice,
    )


def export_delta_bundle(
    session: Session,
    *,
    since: datetime | None = None,
) -> SyncExportBundle:
    """Package newly tested valve records and newly registered offline passports for Tablet upload."""
    now_utc = datetime.now(timezone.utc)
    jetson_dev = _get_or_create_edge_device(
        session, device_name=JETSON_DEVICE_NAME, device_type="Edge computer"
    )

    effective_since = _ensure_utc(since)
    raw_groups = _collect_delta_rows(session, effective_since)
    serialized_payload = {
        key: [_serialize_row(item) for item in items]
        for key, items in raw_groups.items()
    }
    counts = {key: len(rows) for key, rows in serialized_payload.items()}
    total_records = sum(counts.values())

    _prune_stale_pending_logs(session, total_records)

    existing_pending = session.scalar(
        select(SyncLog)
        .where(
            SyncLog.sync_direction == "UPLOAD",
            SyncLog.sync_status == "PENDING",
        )
        .order_by(SyncLog.sync_started_at.desc())
        .limit(1)
    )

    exported_test_ids = [str(t.test_id) for t in raw_groups["test_records"]]
    exported_valve_ids = [str(v.valve_id) for v in raw_groups["valves"]]
    valves_count = len(raw_groups["valves"])
    if total_records > 0:
        if existing_pending is not None:
            batch_id = existing_pending.sync_id
            existing_pending.sync_started_at = now_utc
            existing_pending.records_processed = total_records
            existing_pending.edge_device_id = jetson_dev.device_id
            existing_pending.error_details = {
                "exported_test_ids": exported_test_ids,
                "exported_valve_ids": exported_valve_ids,
                "valves_count": valves_count,
            }
        else:
            batch_id = uuid4()
            sync_log = SyncLog(
                sync_id=batch_id,
                sync_direction="UPLOAD",
                sync_started_at=now_utc,
                records_processed=total_records,
                records_succeeded=0,
                records_failed=0,
                sync_status="PENDING",
                edge_device_id=jetson_dev.device_id,
                error_details={
                    "exported_test_ids": exported_test_ids,
                    "exported_valve_ids": exported_valve_ids,
                    "valves_count": valves_count,
                },
            )
            session.add(sync_log)
    else:
        batch_id = uuid4()

    session.commit()

    return SyncExportBundle(
        bundle_version="1.0",
        sync_id=batch_id,
        exported_at=now_utc,
        since=effective_since,
        source_device_name=jetson_dev.device_name or JETSON_DEVICE_NAME,
        total_records=total_records,
        counts=counts,
        payload=serialized_payload,
    )


def acknowledge_sync_batch(
    session: Session,
    req: SyncAckRequest,
) -> SyncAckResponse:
    """Record cloud receipt returned by the Tablet, apply any Cloud ID remappings, and retrain AI models."""
    now_utc = datetime.now(timezone.utc)
    sync_log = session.get(SyncLog, req.sync_id)
    if sync_log is None:
        raise LookupError(f"SyncLog {req.sync_id} not found")

    if req.tablet_device_name:
        tablet = _get_or_create_edge_device(
            session,
            device_name=req.tablet_device_name,
            device_type="Tablet",
            serial_number=req.tablet_serial_number,
        )
        sync_log.edge_device_id = tablet.device_id

    # Apply any Git-style Cloud ID rearrangements BEFORE retraining/importing peer valves
    applied_remappings = _apply_valve_remappings(session, req.id_remappings)

    exported_test_ids: list[UUID] | None = None
    exported_valve_ids: list[str] = []
    if isinstance(sync_log.error_details, dict):
        if isinstance(sync_log.error_details.get("exported_test_ids"), list):
            exported_test_ids = [
                UUID(str(tid)) for tid in sync_log.error_details["exported_test_ids"]
            ]
        if isinstance(sync_log.error_details.get("exported_valve_ids"), list):
            exported_valve_ids = [str(vid) for vid in sync_log.error_details["exported_valve_ids"]]

    retrain_summary = None
    if req.sync_status == "COMPLETED" and exported_test_ids:
        retrain_summary = ingest_synced_tests_and_retrain(
            session, test_ids=exported_test_ids
        )

    sync_log.sync_status = req.sync_status
    sync_log.sync_completed_at = now_utc
    sync_log.cloud_reference = req.cloud_reference
    sync_log.records_failed = req.records_failed
    if req.records_succeeded is not None:
        sync_log.records_succeeded = req.records_succeeded
    elif req.sync_status == "COMPLETED":
        sync_log.records_succeeded = sync_log.records_processed or 0

    prev_valves_count = (
        int(sync_log.error_details["valves_count"])
        if isinstance(sync_log.error_details, dict)
        and sync_log.error_details.get("valves_count") is not None
        else 1
    )
    details_payload: dict[str, Any] = {
        **(req.error_details or {}),
        "valves_count": prev_valves_count,
        "exported_valve_ids": exported_valve_ids,
        **(
            {"applied_remappings": [r.model_dump(mode="json") for r in applied_remappings]}
            if applied_remappings
            else {}
        ),
    }
    if retrain_summary is not None and retrain_summary.retrained:
        details_payload.update(
            {
                "previous_dataset_version": retrain_summary.previous_dataset_version,
                "new_dataset_version": retrain_summary.new_dataset_version,
                "previous_model_version": retrain_summary.previous_model_version,
                "new_model_version": retrain_summary.new_model_version,
                "ingested_test_count": retrain_summary.ingested_test_count,
            }
        )
    sync_log.error_details = details_payload

    session.commit()
    return SyncAckResponse(
        sync_id=sync_log.sync_id,
        sync_status=sync_log.sync_status or req.sync_status,
        sync_completed_at=now_utc,
        cloud_reference=sync_log.cloud_reference,
        new_dataset_version=(
            retrain_summary.new_dataset_version if retrain_summary else None
        ),
        previous_dataset_version=(
            retrain_summary.previous_dataset_version if retrain_summary else None
        ),
        new_model_version=(
            retrain_summary.new_model_version if retrain_summary else None
        ),
        previous_model_version=(
            retrain_summary.previous_model_version if retrain_summary else None
        ),
        retrained_models_count=(
            retrain_summary.retrained_models_count if retrain_summary else 0
        ),
        applied_remappings=applied_remappings,
    )


def import_cloud_bundle(
    session: Session,
    req: SyncImportRequest,
) -> SyncImportResponse:
    """Idempotently merge cloud delta records carried back to the workshop by the Tablet."""
    now_utc = datetime.now(timezone.utc)
    tablet = _get_or_create_edge_device(
        session,
        device_name=req.tablet_device_name or "IVLMF-Workshop-Tablet",
        device_type="Tablet",
        serial_number=req.tablet_serial_number,
    )

    imported_counts = {
        "valves": 0,
        "passports": 0,
        "visits": 0,
        "test_records": 0,
    }
    imported_valve_ids: list[str] = []
    imported_test_ids: list[str] = []
    local_remappings: list[ValveIdRemapping] = []
    processed = 0
    succeeded = 0
    failed = 0
    errors: list[str] = []

    # Pre-check: if any authoritative incoming cloud valve tag collides with a DIFFERENT local unpushed valve,
    # safely bump that local valve to the next free IVLMF-XXXXXX ID so the authoritative cloud valve imports cleanly.
    incoming_tags_upper = {
        str(v.get("valve_tag") or "").strip().upper()
        for v in req.payload.get("valves", [])
        if v.get("valve_tag")
    }
    next_seq = max(
        _get_highest_ivlmf_sequence(session),
        max((_parse_ivlmf_seq(t) or 0 for t in incoming_tags_upper), default=0),
    ) + 1
    reserved_tags_upper = set(incoming_tags_upper)
    bumps_needed: list[ValveIdRemapping] = []

    for v_data in req.payload.get("valves", []):
        if not v_data.get("valve_tag"):
            continue
        v_id = UUID(str(v_data["valve_id"])) if v_data.get("valve_id") else None
        v_tag = str(v_data["valve_tag"]).strip()
        if v_id is None:
            continue
        local_holder = session.scalar(
            select(Valve).where(func.upper(Valve.valve_tag) == v_tag.upper())
        )
        if local_holder is not None and local_holder.valve_id != v_id:
            local_pp = session.scalar(
                select(DigitalValvePassport).where(
                    DigitalValvePassport.valve_id == local_holder.valve_id
                )
            )
            new_tag, next_seq = _allocate_next_free_tag(session, next_seq, reserved_tags_upper)
            new_pp, new_qr = _derive_passport_and_qr(new_tag)
            bumps_needed.append(
                ValveIdRemapping(
                    valve_id=local_holder.valve_id,
                    old_valve_tag=local_holder.valve_tag,
                    new_valve_tag=new_tag,
                    old_passport_number=local_pp.passport_number if local_pp else None,
                    new_passport_number=new_pp,
                    new_qr_code_value=new_qr,
                    reason=(
                        f"Cloud valve '{v_tag}' imported from another workbench; "
                        f"bumped unpushed local valve to '{new_tag}'."
                    ),
                )
            )

    if bumps_needed:
        local_remappings.extend(_apply_valve_remappings(session, bumps_needed))

    # 1. Upsert Valves
    for v_data in req.payload.get("valves", []):
        processed += 1
        try:
            v_id = UUID(str(v_data["valve_id"])) if v_data.get("valve_id") else uuid4()
            v_tag = str(v_data["valve_tag"]).strip()
            existing = session.get(Valve, v_id) or session.scalar(
                select(Valve).where(func.upper(Valve.valve_tag) == v_tag.upper())
            )
            if existing is None:
                serial_val = v_data.get("serial_number")
                if serial_val:
                    dup_sn = session.scalar(
                        select(Valve.valve_id).where(Valve.serial_number == str(serial_val)).limit(1)
                    )
                    if dup_sn is not None and dup_sn != v_id:
                        serial_val = None
                session.add(
                    Valve(
                        valve_id=v_id,
                        valve_tag=v_tag,
                        secondary_reference=v_data.get("secondary_reference"),
                        manufacturer=v_data.get("manufacturer"),
                        model_number=v_data.get("model_number"),
                        serial_number=serial_val,
                        valve_type=v_data.get("valve_type") or "Pressure Relief Valve",
                        valve_size=v_data.get("valve_size"),
                        pressure_class=v_data.get("pressure_class"),
                        orifice_designation=v_data.get("orifice_designation"),
                        service_fluid=v_data.get("service_fluid"),
                        set_pressure=_dec_or_none(v_data.get("set_pressure")),
                        pressure_unit=v_data.get("pressure_unit") or "barg",
                        installation_location=v_data.get("installation_location"),
                        operational_status=v_data.get("operational_status") or "IN_SERVICE",
                        created_at=_parse_dt(v_data.get("created_at")) or now_utc,
                        updated_at=_parse_dt(v_data.get("updated_at")) or now_utc,
                    )
                )
            else:
                incoming_updated = _parse_dt(v_data.get("updated_at"))
                current_updated = _ensure_utc(existing.updated_at)
                if incoming_updated and current_updated and incoming_updated > current_updated:
                    existing.manufacturer = v_data.get("manufacturer", existing.manufacturer)
                    existing.valve_size = v_data.get("valve_size", existing.valve_size)
                    existing.orifice_designation = v_data.get(
                        "orifice_designation", existing.orifice_designation
                    )
                    if v_data.get("set_pressure") is not None:
                        existing.set_pressure = _dec_or_none(v_data["set_pressure"])
                    existing.installation_location = v_data.get(
                        "installation_location", existing.installation_location
                    )
                    existing.updated_at = incoming_updated
            session.flush()
            imported_valve_ids.append(str(v_id))
            imported_counts["valves"] += 1
            succeeded += 1
        except Exception as exc:  # noqa: BLE001
            failed += 1
            errors.append(f"valve import error: {exc}")

    # 2. Upsert Passports
    for p_data in req.payload.get("passports", []):
        processed += 1
        try:
            p_id = UUID(str(p_data["passport_id"])) if p_data.get("passport_id") else uuid4()
            v_id = UUID(str(p_data["valve_id"]))
            existing_p = session.get(DigitalValvePassport, p_id) or session.scalar(
                select(DigitalValvePassport).where(DigitalValvePassport.valve_id == v_id)
            )
            if existing_p is None:
                p_num = p_data.get("passport_number") or f"DVP-{v_id}"
                session.add(
                    DigitalValvePassport(
                        passport_id=p_id,
                        valve_id=v_id,
                        passport_number=p_num,
                        qr_code_value=p_data.get("qr_code_value") or f"ivlmf://passport/{p_num}",
                        passport_status=p_data.get("passport_status") or "ACTIVE",
                        created_at=_parse_dt(p_data.get("created_at")) or now_utc,
                        passport_version=int(p_data.get("passport_version") or 1),
                    )
                )
            session.flush()
            imported_counts["passports"] += 1
            succeeded += 1
        except Exception as exc:  # noqa: BLE001
            failed += 1
            errors.append(f"passport import error: {exc}")

    # 3. Upsert Visits
    for w_data in req.payload.get("visits", []):
        processed += 1
        try:
            w_id = UUID(str(w_data["visit_id"])) if w_data.get("visit_id") else uuid4()
            v_id = UUID(str(w_data["valve_id"]))
            v_num = int(w_data["visit_number"])
            existing_w = session.get(WorkshopVisit, w_id) or session.scalar(
                select(WorkshopVisit).where(
                    WorkshopVisit.valve_id == v_id,
                    WorkshopVisit.visit_number == v_num,
                )
            )
            if existing_w is None:
                session.add(
                    WorkshopVisit(
                        visit_id=w_id,
                        valve_id=v_id,
                        visit_number=v_num,
                        work_order_number=w_data.get("work_order_number"),
                        removal_reason=w_data.get("removal_reason"),
                        date_received=_parse_dt(w_data.get("date_received")) or now_utc,
                        date_completed=_parse_dt(w_data.get("date_completed")),
                        date_returned_to_service=_parse_dt(
                            w_data.get("date_returned_to_service")
                        ),
                        disposition=w_data.get("disposition") or "RELEASED_TO_SERVICE",
                        notes=w_data.get("notes"),
                        created_at=_parse_dt(w_data.get("created_at")) or now_utc,
                    )
                )
            session.flush()
            imported_counts["visits"] += 1
            succeeded += 1
        except Exception as exc:  # noqa: BLE001
            failed += 1
            errors.append(f"visit import error: {exc}")

    # 4. Upsert Test Records
    for t_data in req.payload.get("test_records", []):
        processed += 1
        try:
            t_id = UUID(str(t_data["test_id"])) if t_data.get("test_id") else uuid4()
            existing_t = session.get(ValveTestRecord, t_id)
            if existing_t is None:
                session.add(
                    ValveTestRecord(
                        test_id=t_id,
                        visit_id=UUID(str(t_data["visit_id"])),
                        test_stage=t_data.get("test_stage") or "AS_FOUND",
                        test_type=t_data.get("test_type") or "SET_PRESSURE",
                        test_date=_parse_dt(t_data.get("test_date")),
                        required_set_pressure=_dec_or_none(t_data.get("required_set_pressure")),
                        measured_set_pressure=_dec_or_none(t_data.get("measured_set_pressure")),
                        pop_1_pressure=_dec_or_none(t_data.get("pop_1_pressure")),
                        pop_2_pressure=_dec_or_none(t_data.get("pop_2_pressure")),
                        reseat_pressure=_dec_or_none(t_data.get("reseat_pressure")),
                        height_1_mm=_dec_or_none(t_data.get("height_1_mm")),
                        height_2_mm=_dec_or_none(t_data.get("height_2_mm")),
                        pop_1_text_fail_flag=bool(t_data.get("pop_1_text_fail_flag", False)),
                        pop_2_text_fail_flag=bool(t_data.get("pop_2_text_fail_flag", False)),
                        hgt_2_text_fail_flag=bool(t_data.get("hgt_2_text_fail_flag", False)),
                        remarks=t_data.get("remarks"),
                        test_result=t_data.get("test_result"),
                        data_origin=t_data.get("data_origin") or "REAL",
                    )
                )
            session.flush()
            imported_test_ids.append(str(t_id))
            imported_counts["test_records"] += 1
            succeeded += 1
        except Exception as exc:  # noqa: BLE001
            failed += 1
            errors.append(f"test_record import error: {exc}")

    status = "COMPLETED" if failed == 0 else ("PARTIAL" if succeeded > 0 else "FAILED")
    sync_log = SyncLog(
        sync_id=uuid4(),
        sync_direction="DOWNLOAD",
        sync_started_at=now_utc,
        sync_completed_at=now_utc,
        records_processed=processed,
        records_succeeded=succeeded,
        records_failed=failed,
        sync_status=status,
        error_details={
            "valves_count": imported_counts["valves"],
            "imported_valve_ids": imported_valve_ids,
            "imported_test_ids": imported_test_ids,
            **(
                {"local_remappings": [r.model_dump(mode="json") for r in local_remappings]}
                if local_remappings
                else {}
            ),
            **({"errors": errors} if errors else {}),
        },
        edge_device_id=tablet.device_id,
        cloud_reference=req.cloud_reference,
    )
    session.add(sync_log)
    session.commit()

    return SyncImportResponse(
        sync_id=sync_log.sync_id,
        sync_status=status,
        records_processed=processed,
        records_succeeded=succeeded,
        records_failed=failed,
        imported_counts=imported_counts,
        local_remappings=local_remappings,
    )
