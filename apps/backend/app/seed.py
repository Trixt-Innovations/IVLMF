from __future__ import annotations

import argparse
import hashlib
import json
import math
from datetime import datetime, timezone
from decimal import Decimal
from pathlib import Path
from typing import Any
from uuid import UUID, uuid5

import numpy as np
import pandas as pd
from sqlalchemy import JSON, String, create_engine, select
from sqlalchemy.dialects.postgresql import JSONB, UUID as PostgreSQLUUID
from sqlalchemy.ext.compiler import compiles
from sqlalchemy.orm import Session, sessionmaker

from app.database import create_database_engine, create_session_factory
from app.models import (
    AIModel,
    Base,
    Dataset,
    DatasetItem,
    DatasetValveSplit,
    DigitalTwinState,
    DigitalValvePassport,
    EdgeDevice,
    FailureRecord,
    Role,
    Valve,
    ValveTestRecord,
    WorkshopVisit,
)

REPO_ROOT = Path(__file__).resolve().parents[3]
DEFAULT_CSV_PATH = REPO_ROOT / "data" / "cleaned_ivlmf_v2.csv"
DEFAULT_SKLEARN_DIR = REPO_ROOT / "artifacts" / "sklearn"
DEFAULT_JETSON_DIR = REPO_ROOT / "artifacts" / "jetson_pytorch"

IVLMF_NAMESPACE = UUID("6ba7b810-9dad-11d1-80b4-00c04fd430c8")
INVALID_TOKENS = {"", "NAN", "NONE", "N/A", "NIL", "[ILLEGIBLE]", "NULL"}

STANDARD_ROLES: list[tuple[str, str]] = [
    ("System administrator", "Full system, device, and user administration"),
    ("Maintenance engineer", "Approves maintenance recommendations and dispositions"),
    ("Workshop technician", "Scans passports and logs workshop visits and bench tests"),
    ("Inspection engineer", "Performs visual/metrology inspections and reviews AI predictions"),
    ("AI researcher", "Manages datasets, training splits, and AI model lifecycle"),
    ("Read-only auditor", "Read-only access to passports, test logs, and audit history"),
]


def _det_uuid(key: str) -> UUID:
    return uuid5(IVLMF_NAMESPACE, f"ivlmf:{key}")


def _clean_str(value: Any) -> str | None:
    if value is None or (isinstance(value, float) and math.isnan(value)):
        return None
    text = str(value).strip()
    if text.upper() in INVALID_TOKENS:
        return None
    return text


def _to_decimal(value: Any, places: str = "0.0001") -> Decimal | None:
    if value is None or pd.isna(value):
        return None
    val = float(value)
    if math.isnan(val) or math.isinf(val):
        return None
    return Decimal(str(round(val, len(places.split(".")[1]))))


def _to_utc_datetime(value: Any) -> datetime | None:
    if value is None or pd.isna(value):
        return None
    ts = pd.to_datetime(value, errors="coerce")
    if pd.isna(ts):
        return None
    dt = ts.to_pydatetime()
    if dt.tzinfo is None:
        return dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc)


def _sha256_file(path: Path) -> str | None:
    if not path.exists():
        return None
    digest = hashlib.sha256()
    with path.open("rb") as fh:
        for chunk in iter(lambda: fh.read(65536), b""):
            digest.update(chunk)
    return digest.hexdigest()


def _compute_valve_splits(df: pd.DataFrame) -> dict[str, str]:
    """Deterministically assign valves into 70/15/15 TRAIN/VALIDATION/TEST splits."""
    unique_valves = df["valve_id"].drop_duplicates().to_numpy()
    rng_1 = np.random.RandomState(42)
    perm = rng_1.permutation(len(unique_valves))
    n_temp = int(math.ceil(0.30 * len(unique_valves)))
    temp_idx = perm[:n_temp]
    train_idx = perm[n_temp:]

    temp_valves = unique_valves[temp_idx]
    rng_2 = np.random.RandomState(42)
    perm_2 = rng_2.permutation(len(temp_valves))
    n_test = int(math.ceil(0.50 * len(temp_valves)))
    test_valves = temp_valves[perm_2[:n_test]]
    val_valves = temp_valves[perm_2[n_test:]]

    mapping: dict[str, str] = {}
    for v in unique_valves[train_idx]:
        mapping[str(v)] = "TRAIN"
    for v in val_valves:
        mapping[str(v)] = "VALIDATION"
    for v in test_valves:
        mapping[str(v)] = "TEST"
    return mapping


def seed_database(
    session: Session,
    csv_path: Path = DEFAULT_CSV_PATH,
    sklearn_dir: Path = DEFAULT_SKLEARN_DIR,
    jetson_dir: Path = DEFAULT_JETSON_DIR,
) -> dict[str, int]:
    if not csv_path.exists():
        raise FileNotFoundError(f"Cleaned dataset CSV not found at {csv_path}")

    df = pd.read_csv(csv_path)
    now_utc = datetime.now(timezone.utc)

    # 1. Roles
    existing_roles = {
        r.role_name: r for r in session.scalars(select(Role)).all()
    }
    for role_name, description in STANDARD_ROLES:
        if role_name not in existing_roles:
            role = Role(
                role_id=_det_uuid(f"role:{role_name}"),
                role_name=role_name,
                description=description,
            )
            session.add(role)
            existing_roles[role_name] = role

    # 2. Local Jetson Edge Device record
    device_name = "IVLMF-Jetson-Orin-Nano"
    edge_device = session.scalar(
        select(EdgeDevice).where(EdgeDevice.device_name == device_name)
    )
    if edge_device is None:
        edge_device = EdgeDevice(
            device_id=_det_uuid(f"edge_device:{device_name}"),
            device_name=device_name,
            device_type="Edge computer",
            software_version="0.1.0",
            database_version="0001_initial_schema",
            last_seen_at=now_utc,
            device_status="ACTIVE",
        )
        session.add(edge_device)

    # 3. Dataset Registry
    dataset = session.scalar(
        select(Dataset).where(
            Dataset.dataset_name == "IVLMF_TRIXT",
            Dataset.dataset_version == "v2",
        )
    )
    if dataset is None:
        dataset = Dataset(
            dataset_id=_det_uuid("dataset:IVLMF_TRIXT:v2"),
            dataset_name="IVLMF_TRIXT",
            dataset_version="v2",
            purpose="Condition classification, health index, next-visit failure risk, anomaly detection",
            description="Cleaned workshop pressure relief valve bench-test dataset (cleaned_ivlmf_v2.csv)",
            created_at=now_utc,
        )
        session.add(dataset)
    session.flush()

    # 4. Trained AI Models Registry
    metrics_path = sklearn_dir / "metrics.json"
    metrics_data: dict[str, Any] = (
        json.loads(metrics_path.read_text(encoding="utf-8"))
        if metrics_path.exists()
        else {}
    )

    model_specs = [
        {
            "model_name": "valve_health_nano_mlp",
            "model_version": "v1",
            "model_type": "regression",
            "model_purpose": "health index",
            "framework": "onnxruntime",
            "path": jetson_dir / "health_index_nano.onnx",
            "deployment_target": "jetson_orin_nano",
            "metrics": None,
        },
        {
            "model_name": "ivlmf_model_b_condition",
            "model_version": "v1",
            "model_type": "classification",
            "model_purpose": "condition assessment",
            "framework": "scikit-learn",
            "path": sklearn_dir / "model_b.joblib",
            "deployment_target": "jetson_orin_nano",
            "metrics": metrics_data.get("model_b_test"),
        },
        {
            "model_name": "ivlmf_model_c_health_index",
            "model_version": "v1",
            "model_type": "regression",
            "model_purpose": "health index",
            "framework": "scikit-learn",
            "path": sklearn_dir / "model_c.joblib",
            "deployment_target": "jetson_orin_nano",
            "metrics": metrics_data.get("model_c_test"),
        },
        {
            "model_name": "ivlmf_model_d_failure_risk",
            "model_version": "v1",
            "model_type": "classification",
            "model_purpose": "RUL",
            "framework": "scikit-learn",
            "path": sklearn_dir / "model_d.joblib",
            "deployment_target": "jetson_orin_nano",
            "metrics": metrics_data.get("model_d_test"),
        },
        {
            "model_name": "ivlmf_anomaly_iforest",
            "model_version": "v1",
            "model_type": "hybrid",
            "model_purpose": "condition assessment",
            "framework": "scikit-learn",
            "path": sklearn_dir / "anomaly_if.joblib",
            "deployment_target": "jetson_orin_nano",
            "metrics": None,
        },
    ]

    models_registered = 0
    for spec in model_specs:
        existing_model = session.scalar(
            select(AIModel).where(
                AIModel.model_name == spec["model_name"],
                AIModel.model_version == spec["model_version"],
            )
        )
        rel_path = str(spec["path"].relative_to(REPO_ROOT)).replace("\\", "/")
        checksum = _sha256_file(spec["path"])
        if existing_model is None:
            existing_model = AIModel(
                model_id=_det_uuid(f"ai_model:{spec['model_name']}:{spec['model_version']}"),
                model_name=spec["model_name"],
                model_version=spec["model_version"],
                model_type=spec["model_type"],
                model_purpose=spec["model_purpose"],
                framework=spec["framework"],
                training_dataset_id=dataset.dataset_id,
                training_date=now_utc,
                model_file_path=rel_path,
                model_checksum=checksum,
                deployment_target=spec["deployment_target"],
                validation_metrics=spec["metrics"],
                model_status="DEPLOYED" if checksum else "EXPERIMENTAL",
            )
            session.add(existing_model)
            models_registered += 1
        else:
            existing_model.model_checksum = checksum
            existing_model.validation_metrics = spec["metrics"]
            existing_model.model_file_path = rel_path

    # 5. Valves, Passports, Visits, Bench Tests, Splits, Failures, and Digital Twin State
    split_map = _compute_valve_splits(df)

    existing_valves = {
        v.valve_tag: v for v in session.scalars(select(Valve)).all()
    }
    existing_valves_by_id = {v.valve_id: v for v in existing_valves.values()}
    claimed_serials: set[str] = {
        v.serial_number for v in existing_valves.values() if v.serial_number
    }
    existing_passports = {
        p.valve_id: p for p in session.scalars(select(DigitalValvePassport)).all()
    }
    existing_splits = {
        (s.dataset_id, s.valve_id): s
        for s in session.scalars(select(DatasetValveSplit)).all()
    }
    existing_visits = {
        (w.valve_id, w.visit_number): w
        for w in session.scalars(select(WorkshopVisit)).all()
    }
    existing_tests_by_visit = {
        t.visit_id: t.test_id
        for t in session.scalars(select(ValveTestRecord)).all()
    }
    existing_twins = {
        t.valve_id: t for t in session.scalars(select(DigitalTwinState)).all()
    }

    counts = {
        "valves_created": 0,
        "passports_created": 0,
        "visits_created": 0,
        "tests_created": 0,
        "failures_created": 0,
        "twins_upserted": 0,
        "models_registered": models_registered,
    }

    df_sorted = df.sort_values(["valve_id", "visit_number"]).reset_index(drop=True)

    new_valves: list[Valve] = []
    new_passports: list[DigitalValvePassport] = []
    new_splits: list[DatasetValveSplit] = []
    new_visits: list[WorkshopVisit] = []
    new_tests: list[ValveTestRecord] = []
    new_dataset_items: list[DatasetItem] = []
    new_failures: list[FailureRecord] = []
    new_twins: list[DigitalTwinState] = []

    for seq_idx, (legacy_tag, group) in enumerate(df_sorted.groupby("valve_id", sort=False), start=1):
        secondary_ref = str(legacy_tag)
        valve_tag_str = f"IVLMF-{seq_idx:06d}"
        latest_row = group.iloc[-1]

        # Extract representative valve attributes from most recent non-null values
        raw_make = _clean_str(latest_row.get("Make")) or _clean_str(latest_row.get("make_norm"))
        raw_model = _clean_str(latest_row.get("Type/style"))
        raw_size = _clean_str(latest_row.get("Size"))
        orifice = _clean_str(latest_row.get("orifice_code"))
        location = _clean_str(latest_row.get("Tag Location"))
        set_pressure_dec = _to_decimal(latest_row.get("set_pressure"))

        raw_serial = None
        for sn_candidate in reversed(group["Serial Number"].tolist()):
            cleaned_sn = _clean_str(sn_candidate)
            if cleaned_sn:
                raw_serial = cleaned_sn
                break

        deduped_serial_note: str | None = None
        assigned_serial = raw_serial
        if assigned_serial and assigned_serial in claimed_serials:
            deduped_serial_note = (
                f"Source Serial Number '{assigned_serial}' already claimed by another valve; "
                "omitted from unique column."
            )
            assigned_serial = None
        elif assigned_serial:
            claimed_serials.add(assigned_serial)

        latest_cond = str(latest_row.get("target_condition", "OK")).upper()
        op_status = "OUT_OF_SERVICE" if latest_cond == "FAILED" else "IN_SERVICE"

        det_valve_id = _det_uuid(f"valve:{secondary_ref}")
        valve = existing_valves.get(valve_tag_str) or existing_valves_by_id.get(det_valve_id)
        if valve is None:
            valve = Valve(
                valve_id=det_valve_id,
                valve_tag=valve_tag_str,
                secondary_reference=secondary_ref,
                manufacturer=raw_make,
                model_number=raw_model,
                serial_number=assigned_serial,
                valve_type="Pressure Relief Valve",
                valve_size=raw_size,
                orifice_designation=orifice,
                set_pressure=set_pressure_dec,
                pressure_unit="barg",
                installation_location=location,
                operational_status=op_status,
                created_at=now_utc,
                updated_at=now_utc,
            )
            new_valves.append(valve)
            existing_valves[valve_tag_str] = valve
            existing_valves_by_id[det_valve_id] = valve
            counts["valves_created"] += 1
        elif valve.valve_tag != valve_tag_str or valve.secondary_reference != secondary_ref:
            valve.valve_tag = valve_tag_str
            valve.secondary_reference = secondary_ref
            valve.updated_at = now_utc

        # Digital Valve Passport (1-to-1)
        passport_num = f"DVP-{valve_tag_str}"
        existing_pp = existing_passports.get(valve.valve_id)
        if existing_pp is None:
            passport = DigitalValvePassport(
                passport_id=_det_uuid(f"passport:{secondary_ref}"),
                valve_id=valve.valve_id,
                passport_number=passport_num,
                qr_code_value=f"ivlmf://passport/{passport_num}",
                passport_status="ACTIVE",
                created_at=now_utc,
                passport_version=1,
            )
            new_passports.append(passport)
            existing_passports[valve.valve_id] = passport
            counts["passports_created"] += 1
        elif existing_pp.passport_number != passport_num:
            existing_pp.passport_number = passport_num
            existing_pp.qr_code_value = f"ivlmf://passport/{passport_num}"

        # Dataset split assignment
        split_key = (dataset.dataset_id, valve.valve_id)
        if split_key not in existing_splits:
            split_row = DatasetValveSplit(
                dataset_id=dataset.dataset_id,
                valve_id=valve.valve_id,
                split=split_map.get(secondary_ref, "TRAIN"),
            )
            new_splits.append(split_row)
            existing_splits[split_key] = split_row

        last_visit_id: UUID | None = None
        last_test_id: UUID | None = None
        last_visit_ts: datetime = now_utc

        for _, row in group.iterrows():
            visit_num = int(row["visit_number"])
            actual_test_dt = _to_utc_datetime(row.get("test_date"))
            fallback_dt = _to_utc_datetime(row.get("sort_date")) or datetime(
                2014, 1, 1, tzinfo=timezone.utc
            )
            received_dt = actual_test_dt or fallback_dt
            last_visit_ts = received_dt

            cond = str(row.get("target_condition", "OK")).upper()
            disposition = "REJECTED" if cond == "FAILED" else "RELEASED_TO_SERVICE"
            remark_str = _clean_str(row.get("status/remark"))

            note_parts = [p for p in (remark_str, deduped_serial_note if visit_num == 1 else None) if p]
            if actual_test_dt is None:
                note_parts.append("Exact test date missing in historical log; date_received uses sort_date.")
            visit_notes = " | ".join(note_parts) if note_parts else None

            visit_key = (valve.valve_id, visit_num)
            visit = existing_visits.get(visit_key)
            if visit is None:
                visit = WorkshopVisit(
                    visit_id=_det_uuid(f"visit:{secondary_ref}:{visit_num}"),
                    valve_id=valve.valve_id,
                    visit_number=visit_num,
                    date_received=received_dt,
                    date_completed=actual_test_dt,
                    date_returned_to_service=actual_test_dt if disposition == "RELEASED_TO_SERVICE" else None,
                    disposition=disposition,
                    notes=visit_notes,
                    created_at=now_utc,
                )
                new_visits.append(visit)
                existing_visits[visit_key] = visit
                counts["visits_created"] += 1

                # Bench Test Record
                pop_1_dec = _to_decimal(row.get("pop_1"))
                if cond == "FAILED":
                    test_result = "FAIL"
                elif cond == "SERVICE_OR_DRIFT":
                    test_result = "INDETERMINATE"
                else:
                    test_result = "PASS"

                test_rec = ValveTestRecord(
                    test_id=_det_uuid(f"test:{secondary_ref}:{visit_num}"),
                    visit_id=visit.visit_id,
                    test_stage="AS_FOUND",
                    test_type="SET_PRESSURE",
                    test_date=actual_test_dt,
                    required_set_pressure=_to_decimal(row.get("set_pressure")),
                    measured_set_pressure=pop_1_dec,
                    pop_1_pressure=pop_1_dec,
                    pop_2_pressure=_to_decimal(row.get("pop_2")),
                    reseat_pressure=_to_decimal(row.get("reseat_pressure")),
                    height_1_mm=_to_decimal(row.get("hgt_1")),
                    height_2_mm=_to_decimal(row.get("hgt_2")),
                    pop_1_text_fail_flag=bool(int(row.get("pop_1_text_fail_flag", 0))),
                    pop_2_text_fail_flag=bool(int(row.get("pop_2_text_fail_flag", 0))),
                    hgt_2_text_fail_flag=bool(int(row.get("hgt_2_text_fail_flag", 0))),
                    remarks=remark_str,
                    test_result=test_result,
                    data_origin="REAL",
                )
                new_tests.append(test_rec)
                existing_tests_by_visit[visit.visit_id] = test_rec.test_id
                counts["tests_created"] += 1

                new_dataset_items.append(
                    DatasetItem(
                        item_id=_det_uuid(f"dataset_item:test:{secondary_ref}:{visit_num}"),
                        dataset_id=dataset.dataset_id,
                        valve_id=valve.valve_id,
                        item_type="TEST",
                        item_ref_id=test_rec.test_id,
                        label_source="EXPERT",
                    )
                )

                if cond == "FAILED":
                    new_failures.append(
                        FailureRecord(
                            failure_id=_det_uuid(f"failure:{secondary_ref}:{visit_num}"),
                            valve_id=valve.valve_id,
                            visit_id=visit.visit_id,
                            test_id=test_rec.test_id,
                            failure_mode="BENCH_TEST_FAILURE",
                            failure_criterion=remark_str or "Failed workshop pop/lift bench test",
                            detected_at=actual_test_dt or received_dt,
                            censoring="EVENT_OBSERVED",
                            notes=remark_str,
                            data_origin="REAL",
                        )
                    )
                    counts["failures_created"] += 1

                last_visit_id = visit.visit_id
                last_test_id = test_rec.test_id
            else:
                last_visit_id = visit.visit_id
                last_test_id = existing_tests_by_visit.get(visit.visit_id)

        # Digital Twin State initialized from latest visit
        health_dec = _to_decimal(latest_row.get("target_health_index"), places="0.001")
        twin = existing_twins.get(valve.valve_id)
        if twin is None:
            twin = DigitalTwinState(
                twin_state_id=_det_uuid(f"twin:{secondary_ref}"),
                valve_id=valve.valve_id,
                state_timestamp=last_visit_ts,
                operational_status=op_status,
                health_score=health_dec,
                last_visit_id=last_visit_id,
                last_test_id=last_test_id,
                state_version=1,
                state_source="MEASURED",
                updated_at=now_utc,
            )
            new_twins.append(twin)
            existing_twins[valve.valve_id] = twin
            counts["twins_upserted"] += 1
        else:
            twin.health_score = health_dec
            twin.operational_status = op_status
            twin.last_visit_id = last_visit_id
            twin.last_test_id = last_test_id
            twin.updated_at = now_utc

    # Flush strictly in parent -> child topological order for PostgreSQL foreign keys
    if new_valves:
        session.add_all(new_valves)
        session.flush()
    if new_passports or new_splits or new_visits:
        session.add_all(new_passports)
        session.add_all(new_splits)
        session.add_all(new_visits)
        session.flush()
    if new_tests:
        session.add_all(new_tests)
        session.flush()
    if new_dataset_items or new_failures or new_twins:
        session.add_all(new_dataset_items)
        session.add_all(new_failures)
        session.add_all(new_twins)
        session.flush()

    session.commit()
    return counts


def _run_sqlite_verification(csv_path: Path) -> dict[str, int]:
    """Verify full ORM schema + dataset seeding in-memory using SQLite dialect shims."""

    @compiles(JSONB, "sqlite")
    def _compile_jsonb_sqlite(type_: Any, compiler: Any, **kw: Any) -> str:
        return compiler.visit_JSON(JSON(), **kw)

    @compiles(PostgreSQLUUID, "sqlite")
    def _compile_uuid_sqlite(type_: Any, compiler: Any, **kw: Any) -> str:
        return compiler.visit_VARCHAR(String(36), **kw)

    engine = create_engine("sqlite+pysqlite:///:memory:")
    # Strip PostgreSQL-only gen_random_uuid() server defaults on SQLite since seed supplies deterministic UUIDs
    for table in Base.metadata.tables.values():
        for col in table.columns:
            if col.server_default is not None and "gen_random_uuid" in str(col.server_default.arg):
                col.server_default = None

    Base.metadata.create_all(engine)
    factory = sessionmaker(bind=engine, autoflush=False, expire_on_commit=False)
    with factory() as session:
        counts = seed_database(session, csv_path=csv_path)
        # Re-run a second time to verify idempotency!
        second_counts = seed_database(session, csv_path=csv_path)
        assert second_counts["valves_created"] == 0, "Idempotency check failed on valves!"
        assert second_counts["visits_created"] == 0, "Idempotency check failed on visits!"
    return counts


def main() -> None:
    parser = argparse.ArgumentParser(description="Seed IVLMF PostgreSQL database from cleaned CSV.")
    parser.add_argument(
        "--csv",
        type=Path,
        default=DEFAULT_CSV_PATH,
        help="Path to cleaned_ivlmf_v2.csv",
    )
    parser.add_argument(
        "--database-url",
        type=str,
        default=None,
        help="Optional DATABASE_URL override",
    )
    parser.add_argument(
        "--verify-sqlite",
        action="store_true",
        help="Dry-run and verify schema + idempotent seeding in an in-memory SQLite DB.",
    )
    args = parser.parse_args()

    if args.verify_sqlite:
        counts = _run_sqlite_verification(args.csv)
        print("SQLite in-memory verification & idempotency check PASSED:", json.dumps(counts, indent=2))
        return

    engine = create_database_engine(args.database_url)
    session_factory = create_session_factory(engine)
    with session_factory() as session:
        counts = seed_database(session, csv_path=args.csv)
    print("PostgreSQL seed completed:", json.dumps(counts, indent=2))


if __name__ == "__main__":
    main()
