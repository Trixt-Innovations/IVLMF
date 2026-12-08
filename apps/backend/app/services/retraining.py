from __future__ import annotations

import hashlib
import json
import re
import shutil
import sys
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path
from typing import Any
from uuid import UUID, uuid4

import numpy as np
import onnxruntime as ort
import pandas as pd
from sklearn.model_selection import GroupShuffleSplit
from sklearn.preprocessing import StandardScaler
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.models import (
    AIModel,
    Dataset,
    DatasetItem,
    DatasetValveSplit,
    Valve,
    ValveTestRecord,
    WorkshopVisit,
)
from app.services.features import (
    compute_feature_row,
    normalize_make,
    parse_valve_size,
    test_record_to_bench_input,
)
from app.services.inference import (
    DEFAULT_JETSON_DIR,
    DEFAULT_SKLEARN_DIR,
    REPO_ROOT,
    reload_inference_engine,
)

SCRIPTS_DIR = REPO_ROOT / "scripts"
if str(SCRIPTS_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPTS_DIR))

DATA_DIR = REPO_ROOT / "data"
DATA_VERSIONS_DIR = DATA_DIR / "versions"
ARTIFACTS_VERSIONS_DIR = REPO_ROOT / "artifacts" / "versions"
DATASET_NAME = "IVLMF_TRIXT"


def _parse_version_num(ver_str: str | None, default: int = 1) -> int:
    if not ver_str:
        return default
    m = re.search(r"(\d+)", str(ver_str))
    return int(m.group(1)) if m else default


def _sha256_file(path: Path) -> str | None:
    if not path.exists():
        return None
    digest = hashlib.sha256()
    with path.open("rb") as fh:
        for chunk in iter(lambda: fh.read(65536), b""):
            digest.update(chunk)
    return digest.hexdigest()


def _copy_dir_files(src_dir: Path, dst_dir: Path) -> None:
    if not src_dir.exists():
        return
    dst_dir.mkdir(parents=True, exist_ok=True)
    for item in src_dir.iterdir():
        if item.is_file():
            shutil.copy2(item, dst_dir / item.name)


def _train_or_refresh_nano_onnx(
    df_in: pd.DataFrame,
    target_dir: Path,
) -> dict[str, Any]:
    """Train PyTorch/ONNX Nano MLP when torch is installed, or refit ONNX preprocessing + evaluate via ONNX Runtime."""
    target_dir.mkdir(parents=True, exist_ok=True)
    try:
        from train_and_export_nano_pytorch import train_and_export_nano_from_dataframe

        return train_and_export_nano_from_dataframe(
            df_in, out_dir=target_dir, epochs=45, batch_size=32
        )
    except ImportError:
        pass

    # Fallback for lightweight edge/backend venvs that have onnxruntime + scikit-learn without PyTorch
    _copy_dir_files(DEFAULT_JETSON_DIR, target_dir)
    preprocess_path = target_dir / "preprocess.json"
    meta: dict[str, Any] = json.loads(preprocess_path.read_text(encoding="utf-8"))
    numeric_cols: list[str] = meta["numeric_cols"]
    cat_cols: list[str] = meta["cat_cols"]
    cat_vocab: dict[str, list[str]] = meta["cat_vocab"]
    n_num = len(numeric_cols)

    df = df_in.copy()
    gss = GroupShuffleSplit(n_splits=1, test_size=0.20, random_state=42)
    train_idx, test_idx = next(
        gss.split(df, df["target_health_index"], groups=df["valve_id"])
    )
    train_df = df.iloc[train_idx].copy()
    test_df = df.iloc[test_idx].copy()

    medians = train_df[numeric_cols].median()
    train_num = train_df[numeric_cols].fillna(medians).to_numpy(dtype=np.float32)
    test_num = test_df[numeric_cols].fillna(medians).to_numpy(dtype=np.float32)

    scaler = StandardScaler()
    scaler.fit(train_num)
    test_num_scaled = scaler.transform(test_num).astype(np.float32)

    updated_meta = {
        **meta,
        "n_num": n_num,
        "medians": {k: float(v) for k, v in medians.to_dict().items()},
        "scaler_mean": [float(v) for v in scaler.mean_.tolist()],  # type: ignore[union-attr]
        "scaler_scale": [float(v) for v in scaler.scale_.tolist()],  # type: ignore[union-attr]
    }
    preprocess_path.write_text(
        json.dumps(updated_meta, indent=2) + "\n", encoding="utf-8"
    )

    parts: list[np.ndarray] = [test_num_scaled]
    for col in cat_cols:
        cats = cat_vocab[col]
        values = test_df[col].fillna("UNKNOWN").astype(str)
        cat_series = pd.Categorical(values, categories=cats)
        dummies = pd.get_dummies(cat_series, prefix=col, dtype=np.float32).to_numpy(
            dtype=np.float32
        )
        parts.append(dummies)

    x_test = np.concatenate(parts, axis=1).astype(np.float32)
    y_test = test_df["target_health_index"].to_numpy(dtype=np.float32).reshape(-1, 1)

    sess = ort.InferenceSession(
        str(target_dir / "health_index_nano.onnx"),
        providers=["CPUExecutionProvider"],
    )
    preds = np.array(
        [
            float(np.asarray(sess.run(["health_index"], {"features": row.reshape(1, -1)})[0]).reshape(-1)[0])
            for row in x_test
        ],
        dtype=np.float32,
    ).reshape(-1, 1)
    mae = float(np.mean(np.abs(preds - y_test)))
    return {
        "mae": round(mae, 4),
        "train_rows": int(len(train_df)),
        "test_rows": int(len(test_df)),
    }


@dataclass(frozen=True)
class RetrainingSummary:
    retrained: bool
    ingested_test_count: int
    previous_dataset_version: str
    new_dataset_version: str
    previous_model_version: str
    new_model_version: str
    retrained_models_count: int
    new_dataset_path: str | None = None


def get_dataset_and_model_lineage(session: Session) -> dict[str, Any]:
    datasets = list(
        session.scalars(
            select(Dataset).where(Dataset.dataset_name == DATASET_NAME)
        ).all()
    )
    datasets.sort(key=lambda d: (_parse_version_num(d.dataset_version, 2), d.created_at))

    if datasets:
        active_ds = datasets[-1]
        active_ds_ver = active_ds.dataset_version
        archived_ds_vers = [d.dataset_version for d in datasets[:-1]]
        item_count = len(
            session.scalars(
                select(DatasetItem.item_id).where(
                    DatasetItem.dataset_id == active_ds.dataset_id,
                    DatasetItem.item_type == "TEST",
                )
            ).all()
        )
    else:
        active_ds_ver = "v2"
        archived_ds_vers = []
        item_count = 0

    all_models = list(session.scalars(select(AIModel)).all())
    deployed_vers = sorted(
        {m.model_version for m in all_models if m.model_status == "DEPLOYED"},
        key=lambda v: _parse_version_num(v, 1),
    )
    active_model_ver = deployed_vers[-1] if deployed_vers else "v1"

    archived_model_vers = sorted(
        {
            m.model_version
            for m in all_models
            if m.model_version != active_model_ver
        },
        key=lambda v: _parse_version_num(v, 1),
    )

    return {
        "active_dataset_version": active_ds_ver,
        "active_dataset_item_count": item_count,
        "archived_dataset_versions": archived_ds_vers,
        "active_model_version": active_model_ver,
        "archived_model_versions": archived_model_vers,
    }


def _derive_condition_and_health(
    *,
    remark_raw: str | None,
    pop_1_fail: int,
    pop_2_fail: int,
    hgt_2_fail: int,
    abs_first_pop_drift_pct: float,
    pop_repeatability_pct: float,
    blowdown_pct: float,
) -> tuple[str, float]:
    remark = str(remark_raw or "").strip().upper()
    if (
        any(k in remark for k in ("FAILED", "BAD"))
        or pop_1_fail == 1
        or hgt_2_fail == 1
    ):
        cond = "FAILED"
    elif (
        any(k in remark for k in ("RECONDITION", "SERVICED", "REPAIRED"))
        or pop_2_fail == 1
    ):
        cond = "SERVICE_OR_DRIFT"
    elif not np.isnan(abs_first_pop_drift_pct) and abs_first_pop_drift_pct > 3.0:
        cond = "SERVICE_OR_DRIFT"
    else:
        cond = "OK"

    drift_val = 20.0 if np.isnan(abs_first_pop_drift_pct) else abs_first_pop_drift_pct
    drift_pen = float(np.clip(drift_val / 15.0, 0.0, 1.0))

    rep_val = 5.0 if np.isnan(pop_repeatability_pct) else pop_repeatability_pct
    rep_pen = float(np.clip(rep_val / 10.0, 0.0, 1.0))

    if np.isnan(blowdown_pct):
        blowdown_dev = 0.0
    else:
        blowdown_dev = max(0.0, max(blowdown_pct - 12.0, 4.0 - blowdown_pct))
    blowdown_pen = float(np.clip(blowdown_dev / 10.0, 0.0, 1.0))

    remark_pen = {"OK": 0.02, "SERVICE_OR_DRIFT": 0.30, "FAILED": 0.90}[cond]
    health_idx = round(
        float(
            np.clip(
                1.0
                - (
                    0.40 * drift_pen
                    + 0.15 * rep_pen
                    + 0.10 * blowdown_pen
                    + 0.35 * remark_pen
                ),
                0.02,
                0.99,
            )
        ),
        4,
    )
    return cond, health_idx


def _recompute_sequential_columns(df: pd.DataFrame) -> pd.DataFrame:
    df = df.copy()
    test_dt = pd.to_datetime(df["test_date"], errors="coerce", utc=True).dt.tz_localize(None)
    sort_dt = pd.to_datetime(df["sort_date"], errors="coerce", utc=True).dt.tz_localize(None)
    sort_dt = sort_dt.fillna(test_dt).fillna(pd.Timestamp("2014-01-01"))

    df["test_date"] = test_dt.dt.strftime("%Y-%m-%d")
    df["sort_date"] = sort_dt.dt.strftime("%Y-%m-%d")
    df["_sort_ts"] = sort_dt
    df["orig_row_idx"] = pd.to_numeric(df["orig_row_idx"], errors="coerce").fillna(0).astype(int)

    df = df.sort_values(["valve_id", "_sort_ts", "orig_row_idx"]).reset_index(drop=True)

    df["visit_number"] = df.groupby("valve_id").cumcount() + 1
    df["prev_abs_drift_pct"] = df.groupby("valve_id")["abs_first_pop_drift_pct"].shift(1)
    df["drift_change_vs_prev_pct"] = df["abs_first_pop_drift_pct"] - df["prev_abs_drift_pct"]
    df["prev_hgt_2"] = df.groupby("valve_id")["hgt_2"].shift(1)
    df["in_service_height_creep_mm"] = df["hgt_1"] - df["prev_hgt_2"]

    prev_ts = df.groupby("valve_id")["_sort_ts"].shift(1)
    df["prev_date"] = prev_ts.dt.strftime("%Y-%m-%d")
    interval = (df["_sort_ts"] - prev_ts).dt.days
    df["interval_days"] = interval.where(lambda s: s > 0, np.nan)

    df["is_failed_visit"] = (df["target_condition"] == "FAILED").astype(int)
    df["next_visit_failed"] = df.groupby("valve_id")["is_failed_visit"].shift(-1)

    return df.drop(columns=["_sort_ts"])


def ingest_synced_tests_and_retrain(
    session: Session,
    test_ids: list[UUID] | None = None,
) -> RetrainingSummary:
    """Append newly synced valve bench tests into a new versioned Dataset copy and retrain all 5 AI models."""
    now_utc = datetime.now(timezone.utc)
    lineage = get_dataset_and_model_lineage(session)
    prev_ds_ver = lineage["active_dataset_version"]
    prev_model_ver = lineage["active_model_version"]

    # Identify all ValveTestRecord rows not yet registered in any DatasetItem
    already_ingested_subq = select(DatasetItem.item_ref_id).where(
        DatasetItem.item_type == "TEST"
    )
    stmt = (
        select(ValveTestRecord, WorkshopVisit, Valve)
        .join(WorkshopVisit, WorkshopVisit.visit_id == ValveTestRecord.visit_id)
        .join(Valve, Valve.valve_id == WorkshopVisit.valve_id)
        .where(ValveTestRecord.test_id.not_in(already_ingested_subq))
    )
    if test_ids:
        stmt = stmt.where(ValveTestRecord.test_id.in_(test_ids))

    rows = session.execute(stmt).all()
    if not rows:
        return RetrainingSummary(
            retrained=False,
            ingested_test_count=0,
            previous_dataset_version=prev_ds_ver,
            new_dataset_version=prev_ds_ver,
            previous_model_version=prev_model_ver,
            new_model_version=prev_model_ver,
            retrained_models_count=0,
        )

    # 1. Load current dataset CSV and archive it untouched
    prev_ds_num = _parse_version_num(prev_ds_ver, 2)
    next_ds_num = prev_ds_num + 1
    new_ds_ver = f"v{next_ds_num}"

    DATA_VERSIONS_DIR.mkdir(parents=True, exist_ok=True)
    current_csv_path = DATA_DIR / f"cleaned_ivlmf_{prev_ds_ver}.csv"
    if not current_csv_path.exists():
        current_csv_path = DATA_DIR / "cleaned_ivlmf_v2.csv"

    base_df = pd.read_csv(current_csv_path)
    archived_prev_csv = DATA_VERSIONS_DIR / f"cleaned_ivlmf_{prev_ds_ver}.csv"
    if not archived_prev_csv.exists():
        shutil.copy2(current_csv_path, archived_prev_csv)

    # 2. Convert newly tested valve records into dataset rows
    next_orig_idx = int(pd.to_numeric(base_df["orig_row_idx"], errors="coerce").max() or len(base_df)) + 1
    new_records: list[dict[str, Any]] = []

    for idx_offset, (test_rec, visit, valve) in enumerate(rows):
        bench_inp = test_record_to_bench_input(valve, visit, test_rec)
        feat = compute_feature_row(
            valve_size=valve.valve_size,
            orifice_designation=valve.orifice_designation,
            manufacturer=valve.manufacturer,
            test_input=bench_inp,
            prev_context=None,
        )
        inlet_in, outlet_in, orifice_parsed = parse_valve_size(valve.valve_size)
        orifice_code = (
            str(valve.orifice_designation).strip().upper()
            if valve.orifice_designation
            else orifice_parsed
        )
        make_norm = normalize_make(valve.manufacturer)

        cond, health_idx = _derive_condition_and_health(
            remark_raw=test_rec.remarks,
            pop_1_fail=int(feat["pop_1_text_fail_flag"]),
            pop_2_fail=int(feat["pop_2_text_fail_flag"]),
            hgt_2_fail=int(feat["hgt_2_text_fail_flag"]),
            abs_first_pop_drift_pct=float(feat["abs_first_pop_drift_pct"]),
            pop_repeatability_pct=float(feat["pop_repeatability_pct"]),
            blowdown_pct=float(feat["blowdown_pct"]),
        )

        dt_val = test_rec.test_date or visit.date_received or now_utc
        date_str = dt_val.strftime("%Y-%m-%d")
        rv_short = (
            valve.valve_tag[3:]
            if valve.valve_tag.upper().startswith("RV-")
            else valve.valve_tag
        )

        new_records.append(
            {
                "Date": f"{date_str} 00:00:00",
                "Relief Valve No.": rv_short,
                "Set Pressure (bar)": feat["set_pressure"],
                "Size": valve.valve_size or "DN25",
                "Serial Number": valve.serial_number,
                "Tag Location": valve.installation_location,
                "Make": valve.manufacturer or "UNKNOWN",
                "1st Pop (bar)": feat["pop_1"],
                "2nd Pop (bar)": feat["pop_2"],
                "Reseat Pressure": bench_inp.reseat_pressure,
                "1st Height (mm)": feat["hgt_1"],
                "2nd Height (mm)": feat["hgt_2"],
                "Type/style": valve.model_number,
                "status/remark": test_rec.remarks or "OK",
                "orig_row_idx": next_orig_idx + idx_offset,
                "valve_id": valve.valve_tag,
                "test_date": date_str,
                "sort_date": date_str,
                "make_norm": make_norm,
                "inlet_size_in": inlet_in,
                "outlet_size_in": outlet_in,
                "orifice_code": orifice_code,
                "area_expansion_ratio": feat["area_expansion_ratio"],
                "set_pressure": feat["set_pressure"],
                "pop_1": feat["pop_1"],
                "pop_2": feat["pop_2"],
                "reseat_pressure": bench_inp.reseat_pressure,
                "hgt_1": feat["hgt_1"],
                "hgt_2": feat["hgt_2"],
                "pop_1_text_fail_flag": int(feat["pop_1_text_fail_flag"]),
                "pop_2_text_fail_flag": int(feat["pop_2_text_fail_flag"]),
                "hgt_2_text_fail_flag": int(feat["hgt_2_text_fail_flag"]),
                "first_pop_drift_pct": feat["first_pop_drift_pct"],
                "abs_first_pop_drift_pct": feat["abs_first_pop_drift_pct"],
                "second_pop_drift_pct": feat["second_pop_drift_pct"],
                "pop_repeatability_pct": feat["pop_repeatability_pct"],
                "blowdown_pct": feat["blowdown_pct"],
                "height_delta_mm": feat["height_delta_mm"],
                "lift_change_pct": feat["lift_change_pct"],
                "out_of_tol_3pct_flag": int(feat["out_of_tol_3pct_flag"]),
                "visit_number": visit.visit_number,
                "prev_abs_drift_pct": np.nan,
                "drift_change_vs_prev_pct": np.nan,
                "prev_hgt_2": np.nan,
                "in_service_height_creep_mm": np.nan,
                "prev_date": None,
                "interval_days": np.nan,
                "target_condition": cond,
                "is_failed_visit": 1 if cond == "FAILED" else 0,
                "next_visit_failed": np.nan,
                "target_health_index": health_idx,
            }
        )

    combined_df = pd.concat([base_df, pd.DataFrame(new_records)], ignore_index=True)
    combined_df = _recompute_sequential_columns(combined_df)

    new_csv_path = DATA_DIR / f"cleaned_ivlmf_{new_ds_ver}.csv"
    archived_new_csv = DATA_VERSIONS_DIR / f"cleaned_ivlmf_{new_ds_ver}.csv"
    combined_df.to_csv(new_csv_path, index=False)
    shutil.copy2(new_csv_path, archived_new_csv)

    # 3. Register new Dataset, DatasetValveSplit, and DatasetItem rows in PostgreSQL
    prev_ds = session.scalar(
        select(Dataset)
        .where(Dataset.dataset_name == DATASET_NAME, Dataset.dataset_version == prev_ds_ver)
        .limit(1)
    )
    new_ds = Dataset(
        dataset_id=uuid4(),
        dataset_name=DATASET_NAME,
        dataset_version=new_ds_ver,
        purpose="Condition classification, health index, next-visit failure risk, anomaly detection",
        description=(
            f"Versioned dataset copy ({new_csv_path.name}) incorporating "
            f"{len(rows)} newly synced bench-test record(s) over {prev_ds_ver}."
        ),
        created_at=now_utc,
    )
    session.add(new_ds)
    session.flush()

    existing_splits_map: dict[UUID, str] = {}
    if prev_ds is not None:
        for sp in session.scalars(
            select(DatasetValveSplit).where(DatasetValveSplit.dataset_id == prev_ds.dataset_id)
        ).all():
            existing_splits_map[sp.valve_id] = sp.split

    for _, _, valve in rows:
        if valve.valve_id not in existing_splits_map:
            existing_splits_map[valve.valve_id] = "TRAIN"

    new_splits = [
        DatasetValveSplit(
            dataset_id=new_ds.dataset_id,
            valve_id=v_id,
            split=split_val,
        )
        for v_id, split_val in existing_splits_map.items()
    ]
    session.add_all(new_splits)

    carried_items: list[DatasetItem] = []
    seen_test_refs: set[UUID] = set()
    if prev_ds is not None:
        for old_item in session.scalars(
            select(DatasetItem).where(DatasetItem.dataset_id == prev_ds.dataset_id)
        ).all():
            seen_test_refs.add(old_item.item_ref_id)
            carried_items.append(
                DatasetItem(
                    item_id=uuid4(),
                    dataset_id=new_ds.dataset_id,
                    valve_id=old_item.valve_id,
                    item_type=old_item.item_type,
                    item_ref_id=old_item.item_ref_id,
                    label_source=old_item.label_source,
                )
            )

    for test_rec, _, valve in rows:
        if test_rec.test_id not in seen_test_refs:
            seen_test_refs.add(test_rec.test_id)
            carried_items.append(
                DatasetItem(
                    item_id=uuid4(),
                    dataset_id=new_ds.dataset_id,
                    valve_id=valve.valve_id,
                    item_type="TEST",
                    item_ref_id=test_rec.test_id,
                    label_source="EXPERT",
                )
            )
    session.add_all(carried_items)
    session.flush()

    # 4. Archive current models into artifacts/versions/v{M} and mark old DB rows VALIDATED
    prev_model_num = _parse_version_num(prev_model_ver, 1)
    next_model_num = prev_model_num + 1
    new_model_ver = f"v{next_model_num}"

    prev_version_dir = ARTIFACTS_VERSIONS_DIR / prev_model_ver
    _copy_dir_files(DEFAULT_SKLEARN_DIR, prev_version_dir / "sklearn")
    _copy_dir_files(DEFAULT_JETSON_DIR, prev_version_dir / "jetson_pytorch")

    old_deployed_models = list(
        session.scalars(
            select(AIModel).where(AIModel.model_status == "DEPLOYED")
        ).all()
    )
    for old_m in old_deployed_models:
        old_m.model_status = "VALIDATED"
        if old_m.model_file_path and "artifacts/versions/" not in old_m.model_file_path:
            old_m.model_file_path = old_m.model_file_path.replace(
                "artifacts/", f"artifacts/versions/{old_m.model_version}/", 1
            )
    session.flush()

    # 5. Train new copy of all 5 models into artifacts/versions/v{M+1} and copy to active runtime dirs
    new_version_dir = ARTIFACTS_VERSIONS_DIR / new_model_ver
    new_sklearn_dir = new_version_dir / "sklearn"
    new_jetson_dir = new_version_dir / "jetson_pytorch"

    if str(SCRIPTS_DIR) not in sys.path:
        sys.path.insert(0, str(SCRIPTS_DIR))
    from train_ivlmf_sklearn import train_sklearn_from_dataframe

    sklearn_metrics = train_sklearn_from_dataframe(combined_df, artifact_dir=new_sklearn_dir)
    onnx_metrics = _train_or_refresh_nano_onnx(combined_df, target_dir=new_jetson_dir)

    _copy_dir_files(new_sklearn_dir, DEFAULT_SKLEARN_DIR)
    _copy_dir_files(new_jetson_dir, DEFAULT_JETSON_DIR)

    new_model_specs = [
        {
            "model_name": "valve_health_nano_mlp",
            "model_type": "regression",
            "model_purpose": "health index",
            "framework": "onnxruntime",
            "path": new_jetson_dir / "health_index_nano.onnx",
            "metrics": onnx_metrics,
        },
        {
            "model_name": "ivlmf_model_b_condition",
            "model_type": "classification",
            "model_purpose": "condition assessment",
            "framework": "scikit-learn",
            "path": new_sklearn_dir / "model_b.joblib",
            "metrics": sklearn_metrics.get("model_b_test"),
        },
        {
            "model_name": "ivlmf_model_c_health_index",
            "model_type": "regression",
            "model_purpose": "health index",
            "framework": "scikit-learn",
            "path": new_sklearn_dir / "model_c.joblib",
            "metrics": sklearn_metrics.get("model_c_test"),
        },
        {
            "model_name": "ivlmf_model_d_failure_risk",
            "model_type": "classification",
            "model_purpose": "RUL",
            "framework": "scikit-learn",
            "path": new_sklearn_dir / "model_d.joblib",
            "metrics": sklearn_metrics.get("model_d_test"),
        },
        {
            "model_name": "ivlmf_anomaly_iforest",
            "model_type": "hybrid",
            "model_purpose": "condition assessment",
            "framework": "scikit-learn",
            "path": new_sklearn_dir / "anomaly_if.joblib",
            "metrics": None,
        },
    ]

    for spec in new_model_specs:
        rel_path = str(spec["path"].relative_to(REPO_ROOT)).replace("\\", "/")
        checksum = _sha256_file(spec["path"])
        session.add(
            AIModel(
                model_id=uuid4(),
                model_name=spec["model_name"],
                model_version=new_model_ver,
                model_type=spec["model_type"],
                model_purpose=spec["model_purpose"],
                framework=spec["framework"],
                training_dataset_id=new_ds.dataset_id,
                training_date=now_utc,
                model_file_path=rel_path,
                model_checksum=checksum,
                deployment_target="jetson_orin_nano",
                validation_metrics=spec["metrics"],
                model_status="DEPLOYED",
            )
        )
    session.flush()

    # 6. Hot-reload active EdgeInferenceEngine singleton
    reload_inference_engine()

    return RetrainingSummary(
        retrained=True,
        ingested_test_count=len(rows),
        previous_dataset_version=prev_ds_ver,
        new_dataset_version=new_ds_ver,
        previous_model_version=prev_model_ver,
        new_model_version=new_model_ver,
        retrained_models_count=len(new_model_specs),
        new_dataset_path=str(new_csv_path.relative_to(REPO_ROOT)).replace("\\", "/"),
    )
