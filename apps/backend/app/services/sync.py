from __future__ import annotations

from datetime import date, datetime, timezone
from decimal import Decimal
from typing import Any
from uuid import UUID, uuid4

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.models import (
    AIPrediction,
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
    SyncStatusResponse,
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
    since: datetime | None,
) -> dict[str, list[Any]]:
    since_utc = _ensure_utc(since)

    valves_stmt = select(Valve)
    passports_stmt = select(DigitalValvePassport)
    visits_stmt = select(WorkshopVisit)
    tests_stmt = select(ValveTestRecord).join(
        WorkshopVisit, WorkshopVisit.visit_id == ValveTestRecord.visit_id
    )
    preds_stmt = select(AIPrediction)
    recs_stmt = select(MaintenanceRecommendation)
    twins_stmt = select(DigitalTwinState)
    failures_stmt = select(FailureRecord)

    if since_utc is not None:
        valves_stmt = valves_stmt.where(Valve.updated_at >= since_utc)
        passports_stmt = passports_stmt.where(DigitalValvePassport.created_at >= since_utc)
        visits_stmt = visits_stmt.where(WorkshopVisit.created_at >= since_utc)
        tests_stmt = tests_stmt.where(WorkshopVisit.created_at >= since_utc)
        preds_stmt = preds_stmt.where(AIPrediction.prediction_timestamp >= since_utc)
        recs_stmt = recs_stmt.where(
            MaintenanceRecommendation.recommendation_timestamp >= since_utc
        )
        twins_stmt = twins_stmt.where(DigitalTwinState.updated_at >= since_utc)
        failures_stmt = failures_stmt.where(FailureRecord.detected_at >= since_utc)

    return {
        "valves": list(session.scalars(valves_stmt).all()),
        "passports": list(session.scalars(passports_stmt).all()),
        "visits": list(session.scalars(visits_stmt).all()),
        "test_records": list(session.scalars(tests_stmt).all()),
        "ai_predictions": list(session.scalars(preds_stmt).all()),
        "recommendations": list(session.scalars(recs_stmt).all()),
        "twin_states": list(session.scalars(twins_stmt).all()),
        "failure_records": list(session.scalars(failures_stmt).all()),
    }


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
    if last_upload_utc is None:
        pending_counts = {
            "valves": int(session.scalar(select(func.count()).select_from(Valve)) or 0),
            "visits": int(session.scalar(select(func.count()).select_from(WorkshopVisit)) or 0),
            "ai_predictions": int(
                session.scalar(select(func.count()).select_from(AIPrediction)) or 0
            ),
        }
    else:
        pending_counts = {
            "valves": int(
                session.scalar(
                    select(func.count())
                    .select_from(Valve)
                    .where(Valve.updated_at >= last_upload_utc)
                )
                or 0
            ),
            "visits": int(
                session.scalar(
                    select(func.count())
                    .select_from(WorkshopVisit)
                    .where(WorkshopVisit.created_at >= last_upload_utc)
                )
                or 0
            ),
            "ai_predictions": int(
                session.scalar(
                    select(func.count())
                    .select_from(AIPrediction)
                    .where(AIPrediction.prediction_timestamp >= last_upload_utc)
                )
                or 0
            ),
        }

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
                sync_status=log.sync_status,
                cloud_reference=log.cloud_reference,
            )
            for log in recent_logs
        ],
    )


def export_delta_bundle(
    session: Session,
    *,
    since: datetime | None = None,
) -> SyncExportBundle:
    """Package new/modified edge records into a JSON bundle for the Tablet PWA to ferry to Cloud."""
    now_utc = datetime.now(timezone.utc)
    jetson_dev = _get_or_create_edge_device(
        session, device_name=JETSON_DEVICE_NAME, device_type="Edge computer"
    )

    effective_since = _ensure_utc(since)
    if effective_since is None:
        last_completed = session.scalar(
            select(SyncLog.sync_completed_at)
            .where(
                SyncLog.sync_direction == "UPLOAD",
                SyncLog.sync_status == "COMPLETED",
            )
            .order_by(SyncLog.sync_completed_at.desc())
            .limit(1)
        )
        effective_since = _ensure_utc(last_completed)

    raw_groups = _collect_delta_rows(session, effective_since)
    serialized_payload = {
        key: [_serialize_row(item) for item in items]
        for key, items in raw_groups.items()
    }
    counts = {key: len(rows) for key, rows in serialized_payload.items()}
    total_records = sum(counts.values())

    sync_log = SyncLog(
        sync_id=uuid4(),
        sync_direction="UPLOAD",
        sync_started_at=now_utc,
        records_processed=total_records,
        records_succeeded=0,
        records_failed=0,
        sync_status="PENDING",
        edge_device_id=jetson_dev.device_id,
    )
    session.add(sync_log)
    session.commit()

    return SyncExportBundle(
        bundle_version="1.0",
        sync_id=sync_log.sync_id,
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
    """Record cloud receipt returned by the Tablet after uploading an export bundle."""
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

    sync_log.sync_status = req.sync_status
    sync_log.sync_completed_at = now_utc
    sync_log.cloud_reference = req.cloud_reference
    sync_log.records_failed = req.records_failed
    if req.records_succeeded is not None:
        sync_log.records_succeeded = req.records_succeeded
    elif req.sync_status == "COMPLETED":
        sync_log.records_succeeded = sync_log.records_processed or 0
    sync_log.error_details = req.error_details

    session.commit()
    return SyncAckResponse(
        sync_id=sync_log.sync_id,
        sync_status=sync_log.sync_status or req.sync_status,
        sync_completed_at=now_utc,
        cloud_reference=sync_log.cloud_reference,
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
