from __future__ import annotations

from datetime import date, datetime, timezone
from decimal import Decimal
from typing import Any
from uuid import UUID, uuid4

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.models import (
    AIPrediction,
    DatasetItem,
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
    SyncAckRequest,
    SyncAckResponse,
    SyncExportBundle,
    SyncImportRequest,
    SyncImportResponse,
    SyncLogOut,
    SyncPreviewItemOut,
    SyncPreviewResponse,
    SyncStatusResponse,
)
from app.services.retraining import (
    get_dataset_and_model_lineage,
    ingest_synced_tests_and_retrain,
)

JETSON_DEVICE_NAME = "IVLMF-Jetson-Orin-Nano"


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
    text = str(val).strip()
    if not text:
        return None
    if text.endswith("Z"):
        text = text[:-1] + "+00:00"
    return _ensure_utc(datetime.fromisoformat(text))


def _parse_date(val: Any) -> date | None:
    if val is None:
        return None
    if isinstance(val, date) and not isinstance(val, datetime):
        return val
    if isinstance(val, datetime):
        return val.date()
    text = str(val).strip()
    return date.fromisoformat(text[:10]) if text else None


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


def _collect_delta_rows(
    session: Session,
    since: datetime | None = None,
) -> dict[str, list[Any]]:
    """Collect ONLY newly tested valve records that have not yet been ingested into a Dataset version."""
    since_utc = _ensure_utc(since)

    ingested_test_ids_subq = select(DatasetItem.item_ref_id).where(
        DatasetItem.item_type == "TEST"
    )
    tests_stmt = (
        select(ValveTestRecord)
        .join(WorkshopVisit, WorkshopVisit.visit_id == ValveTestRecord.visit_id)
        .where(ValveTestRecord.test_id.not_in(ingested_test_ids_subq))
    )
    if since_utc is not None:
        tests_stmt = tests_stmt.where(WorkshopVisit.created_at >= since_utc)

    unsynced_tests = list(session.scalars(tests_stmt).all())
    if not unsynced_tests:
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

    visits = list(
        session.scalars(
            select(WorkshopVisit).where(WorkshopVisit.visit_id.in_(unsynced_visit_ids))
        ).all()
    )
    unsynced_valve_ids = {w.valve_id for w in visits}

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

    candidate_preds = list(
        session.scalars(
            select(AIPrediction).where(AIPrediction.valve_id.in_(unsynced_valve_ids))
        ).all()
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

    recommendations = list(
        session.scalars(
            select(MaintenanceRecommendation).where(
                MaintenanceRecommendation.visit_id.in_(unsynced_visit_ids)
            )
        ).all()
    )
    twin_states = list(
        session.scalars(
            select(DigitalTwinState).where(
                DigitalTwinState.valve_id.in_(unsynced_valve_ids)
            )
        ).all()
    )
    failure_records = list(
        session.scalars(
            select(FailureRecord).where(FailureRecord.test_id.in_(unsynced_test_ids))
        ).all()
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
    """Return a read-only paginated preview of unsynced valve bench-test bundles waiting on Jetson."""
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
    for t in raw_groups["test_records"]:
        visit = visits_by_id.get(t.visit_id)
        if visit is None:
            continue
        valve = valves_by_id.get(visit.valve_id)
        if valve is None:
            continue
        passport = passports_by_valve.get(valve.valve_id)
        v_preds = preds_by_visit.get(str(visit.visit_id), [])
        v_recs = recs_by_visit.get(visit.visit_id, [])
        cond_pred = next(
            (p for p in v_preds if p.prediction_type == "condition_assessment"),
            None,
        )
        latest_rec = v_recs[0] if v_recs else None

        test_dt = _ensure_utc(t.test_date) or _ensure_utc(visit.date_received) or _ensure_utc(visit.created_at)
        sort_dt = test_dt or datetime.min.replace(tzinfo=timezone.utc)

        # Count visit + test + linked predictions + recommendations + failures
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
    """Package ONLY newly tested valve records into a JSON bundle for the Tablet PWA to ferry to Cloud."""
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
    valves_count = len(raw_groups["valves"])
    if total_records > 0:
        if existing_pending is not None:
            batch_id = existing_pending.sync_id
            existing_pending.sync_started_at = now_utc
            existing_pending.records_processed = total_records
            existing_pending.edge_device_id = jetson_dev.device_id
            existing_pending.error_details = {
                "exported_test_ids": exported_test_ids,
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
    """Record cloud receipt returned by the Tablet, append newly tested valves to a new Dataset copy, and retrain AI models."""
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

    exported_test_ids: list[UUID] | None = None
    if isinstance(sync_log.error_details, dict) and isinstance(
        sync_log.error_details.get("exported_test_ids"), list
    ):
        exported_test_ids = [
            UUID(str(tid)) for tid in sync_log.error_details["exported_test_ids"]
        ]

    retrain_summary = None
    if req.sync_status == "COMPLETED":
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
    if retrain_summary is not None and retrain_summary.retrained:
        sync_log.error_details = {
            **(req.error_details or {}),
            "valves_count": prev_valves_count,
            "previous_dataset_version": retrain_summary.previous_dataset_version,
            "new_dataset_version": retrain_summary.new_dataset_version,
            "previous_model_version": retrain_summary.previous_model_version,
            "new_model_version": retrain_summary.new_model_version,
            "ingested_test_count": retrain_summary.ingested_test_count,
        }
    else:
        sync_log.error_details = {
            **(req.error_details or {}),
            "valves_count": prev_valves_count,
        }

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
    processed = 0
    succeeded = 0
    failed = 0
    errors: list[str] = []

    # 1. Upsert Valves
    for v_data in req.payload.get("valves", []):
        processed += 1
        try:
            v_id = UUID(str(v_data["valve_id"])) if v_data.get("valve_id") else uuid4()
            v_tag = str(v_data["valve_tag"]).strip()
            existing = session.get(Valve, v_id) or session.scalar(
                select(Valve).where(Valve.valve_tag == v_tag)
            )
            if existing is None:
                session.add(
                    Valve(
                        valve_id=v_id,
                        valve_tag=v_tag,
                        manufacturer=v_data.get("manufacturer"),
                        model_number=v_data.get("model_number"),
                        serial_number=v_data.get("serial_number"),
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
        error_details={"errors": errors} if errors else None,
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
    )
